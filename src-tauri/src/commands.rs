//! 达客后端命令：Bash 执行 + 其他受限系统操作
//!
//! 安全策略：
//! 1. 工具级别权限由前端 permission dialog 控制（首次调用弹授权）
//! 2. 命令级别有 DANGEROUS_PATTERNS 黑名单：明显危险的 rm -rf / mkfs / dd 等直接拒绝
//! 3. sudo 一律拒绝（需要交互 + 提权风险）
//! 4. 超时 30 秒强杀进程
//! 5. stdout+stderr 合并截断到 50k 字符
//! 6. 工作目录默认家目录，可以通过参数指定

use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncReadExt;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::time::timeout;

const TIMEOUT_SECS: u64 = 120;
const MAX_OUTPUT_BYTES: usize = 50_000;
const HOOK_MAX_OUTPUT_BYTES: usize = 32_000;
// v0.4-T1: 后台 bash output cap (per channel)
const BG_BUFFER_CAP_BYTES: usize = 256_000;
const BG_MAX_PROCESSES: usize = 16;

/// 明显危险的子串，命中就直接拒绝。不做完整 shell 解析，只挡最常见的灾难。
const DANGEROUS_PATTERNS: &[&str] = &[
    "rm -rf /",
    "rm -rf ~",
    "rm -rf $HOME",
    "rm -rf /*",
    ":(){ :|:& };:",   // fork bomb
    "mkfs.",
    "dd if=/dev/random",
    "dd if=/dev/zero of=/",
    "dd if=/dev/urandom",
    "> /dev/sda",
    "> /dev/sdb",
    "> /dev/nvme",
    "chmod -R 777 /",
    "chown -R",
    "shutdown",
    "reboot",
    "halt",
    "poweroff",
    "init 0",
    "init 6",
    "kill -9 1",
    "killall -9",
    "> /etc/",
    "> /System/",
    "> /Library/LaunchDaemons/",
];

#[derive(Debug, Serialize)]
pub struct RunCommandResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    pub truncated: bool,
    pub work_dir: String,
}

// ============ v0.4-T1: bash 后台执行 ============
//
// 与 run_command 区别：spawn 后**立即返回 bg_id**，不等结束。stdout/stderr 在后台
// drain 到 in-memory buffer（cap 256KB/channel，超出尾部截断）。用户/agent 后续：
//   - bg_output(id) — 读累计 stdout/stderr + 状态（running/done/killed）
//   - bg_kill(id) — kill child
//   - bg_list() — 列所有 bg 进程
//
// Registry 全局 Mutex<HashMap<bg_id, Arc<BgProcess>>>。MAX_BG_PROCESSES=16 防爆。

pub struct BgProcess {
    pub id: String,
    pub command: String,
    pub work_dir: String,
    pub started_at_ms: u64,
    pub child: Mutex<Option<Child>>,
    pub stdout_buf: Mutex<Vec<u8>>,
    pub stderr_buf: Mutex<Vec<u8>>,
    pub exit_code: Mutex<Option<i32>>,
    pub duration_ms: Mutex<Option<u64>>,
    /// 标记 user 显式 kill 过（区分自然结束 vs killed）
    pub killed: Mutex<bool>,
}

#[derive(Default)]
pub struct BgRegistry {
    pub processes: Mutex<HashMap<String, Arc<BgProcess>>>,
}

#[derive(Debug, Serialize)]
pub struct BgSpawnInfo {
    pub bg_id: String,
    pub command: String,
    pub work_dir: String,
    pub started_at_ms: u64,
}

#[derive(Debug, Serialize)]
pub struct BgOutputInfo {
    pub bg_id: String,
    pub command: String,
    pub work_dir: String,
    pub started_at_ms: u64,
    pub status: String, // "running" | "done" | "killed"
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: Option<u64>,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 把字节追加到 buffer，超 cap 时尾部截断（保留最旧的，丢新的）
/// 反向选择：CC 的 BashOutput 通常用户想看新输出，所以保留最新的。
/// 这里改为保留最新：超 cap 时从头丢一段。
async fn append_to_buf(buf: &Mutex<Vec<u8>>, chunk: &[u8]) {
    let mut b = buf.lock().await;
    b.extend_from_slice(chunk);
    if b.len() > BG_BUFFER_CAP_BYTES {
        let excess = b.len() - BG_BUFFER_CAP_BYTES;
        b.drain(..excess);
    }
}

/// v0.4-T1: spawn 后台命令。立即返回 bg_id。
#[tauri::command]
pub async fn run_command_bg(
    command: String,
    work_dir: Option<String>,
    registry: tauri::State<'_, BgRegistry>,
) -> Result<BgSpawnInfo, RunCommandError> {
    if command.trim().is_empty() {
        return Err(RunCommandError {
            kind: "EMPTY_COMMAND".to_string(),
            message: "命令不能为空".to_string(),
        });
    }

    if let Some(pat) = check_dangerous(&command) {
        return Err(RunCommandError {
            kind: "DANGEROUS_COMMAND".to_string(),
            message: format!("命令命中危险规则（{}），已拒绝", pat),
        });
    }

    {
        let procs = registry.processes.lock().await;
        if procs.len() >= BG_MAX_PROCESSES {
            return Err(RunCommandError {
                kind: "BG_LIMIT".to_string(),
                message: format!("后台进程已到上限 {}，请先 bg_kill 一些再 spawn", BG_MAX_PROCESSES),
            });
        }
    }

    let resolved_wd = resolve_work_dir(work_dir)?;

    #[cfg(windows)]
    let mut shell = {
        let mut c = Command::new("cmd");
        c.arg("/C").arg(&command);
        c
    };
    #[cfg(not(windows))]
    let mut shell = {
        let mut c = Command::new("sh");
        c.arg("-c").arg(&command);
        c
    };

    shell
        .current_dir(&resolved_wd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = shell.spawn().map_err(|e| RunCommandError {
        kind: "SPAWN_FAILED".to_string(),
        message: format!("spawn 失败：{}", e),
    })?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let bg_id = format!("bg-{}-{}", now_ms(), uuid_short());
    let start = Instant::now();
    let process = Arc::new(BgProcess {
        id: bg_id.clone(),
        command: command.clone(),
        work_dir: resolved_wd.clone(),
        started_at_ms: now_ms(),
        child: Mutex::new(Some(child)),
        stdout_buf: Mutex::new(Vec::new()),
        stderr_buf: Mutex::new(Vec::new()),
        exit_code: Mutex::new(None),
        duration_ms: Mutex::new(None),
        killed: Mutex::new(false),
    });

    {
        let mut procs = registry.processes.lock().await;
        procs.insert(bg_id.clone(), process.clone());
    }

    // 后台 reader 任务：drain stdout
    if let Some(mut out) = stdout {
        let p = process.clone();
        tauri::async_runtime::spawn(async move {
            let mut buf = [0u8; 4096];
            loop {
                match out.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => append_to_buf(&p.stdout_buf, &buf[..n]).await,
                    Err(_) => break,
                }
            }
        });
    }
    if let Some(mut err) = stderr {
        let p = process.clone();
        tauri::async_runtime::spawn(async move {
            let mut buf = [0u8; 4096];
            loop {
                match err.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => append_to_buf(&p.stderr_buf, &buf[..n]).await,
                    Err(_) => break,
                }
            }
        });
    }

    // wait 任务：等 child 结束，更新 exit_code + duration_ms
    {
        let p = process.clone();
        tauri::async_runtime::spawn(async move {
            // take child out so wait owns it
            let child_opt = {
                let mut guard = p.child.lock().await;
                guard.take()
            };
            if let Some(mut child) = child_opt {
                match child.wait().await {
                    Ok(status) => {
                        let mut ec = p.exit_code.lock().await;
                        *ec = status.code();
                    }
                    Err(_) => {
                        let mut ec = p.exit_code.lock().await;
                        *ec = None;
                    }
                }
                let mut dur = p.duration_ms.lock().await;
                *dur = Some(start.elapsed().as_millis() as u64);
            }
        });
    }

    Ok(BgSpawnInfo {
        bg_id,
        command,
        work_dir: resolved_wd,
        started_at_ms: process.started_at_ms,
    })
}

fn uuid_short() -> String {
    use std::time::SystemTime;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    format!("{:08x}", nanos)
}

#[tauri::command]
pub async fn bg_output(
    bg_id: String,
    registry: tauri::State<'_, BgRegistry>,
) -> Result<BgOutputInfo, RunCommandError> {
    let process = {
        let procs = registry.processes.lock().await;
        procs
            .get(&bg_id)
            .cloned()
            .ok_or_else(|| RunCommandError {
                kind: "NO_BG".to_string(),
                message: format!("bg 进程 {} 不存在", bg_id),
            })?
    };

    let stdout = {
        let b = process.stdout_buf.lock().await;
        String::from_utf8_lossy(&b).into_owned()
    };
    let stderr = {
        let b = process.stderr_buf.lock().await;
        String::from_utf8_lossy(&b).into_owned()
    };
    let exit_code = *process.exit_code.lock().await;
    let duration_ms = *process.duration_ms.lock().await;
    let killed = *process.killed.lock().await;

    let status = if duration_ms.is_some() {
        if killed { "killed" } else { "done" }
    } else {
        "running"
    };

    Ok(BgOutputInfo {
        bg_id: process.id.clone(),
        command: process.command.clone(),
        work_dir: process.work_dir.clone(),
        started_at_ms: process.started_at_ms,
        status: status.to_string(),
        exit_code,
        stdout: stdout.clone(),
        stderr: stderr.clone(),
        duration_ms,
        stdout_truncated: stdout.len() >= BG_BUFFER_CAP_BYTES,
        stderr_truncated: stderr.len() >= BG_BUFFER_CAP_BYTES,
    })
}

#[tauri::command]
pub async fn bg_kill(
    bg_id: String,
    registry: tauri::State<'_, BgRegistry>,
) -> Result<(), RunCommandError> {
    let process = {
        let procs = registry.processes.lock().await;
        procs
            .get(&bg_id)
            .cloned()
            .ok_or_else(|| RunCommandError {
                kind: "NO_BG".to_string(),
                message: format!("bg 进程 {} 不存在", bg_id),
            })?
    };
    {
        let mut killed = process.killed.lock().await;
        *killed = true;
    }
    let mut child_opt = process.child.lock().await;
    if let Some(child) = child_opt.as_mut() {
        let _ = child.kill().await;
    }
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct BgListItem {
    pub bg_id: String,
    pub command: String,
    pub status: String,
    pub started_at_ms: u64,
    pub duration_ms: Option<u64>,
    pub exit_code: Option<i32>,
}

#[tauri::command]
pub async fn bg_list(
    registry: tauri::State<'_, BgRegistry>,
) -> Result<Vec<BgListItem>, RunCommandError> {
    let procs = registry.processes.lock().await;
    let mut out = Vec::new();
    for p in procs.values() {
        let exit_code = *p.exit_code.lock().await;
        let duration_ms = *p.duration_ms.lock().await;
        let killed = *p.killed.lock().await;
        let status = if duration_ms.is_some() {
            if killed { "killed" } else { "done" }
        } else {
            "running"
        };
        out.push(BgListItem {
            bg_id: p.id.clone(),
            command: p.command.clone(),
            status: status.to_string(),
            started_at_ms: p.started_at_ms,
            duration_ms,
            exit_code,
        });
    }
    Ok(out)
}

// （BgRegistry / BgProcess 定义供 tauri::State 用；上面的字段 / 函数
// 在 Tauri command 调用时通过 State injection 拿到）

#[derive(Debug, Serialize)]
pub struct RunCommandError {
    pub kind: String,
    pub message: String,
}

fn check_dangerous(cmd: &str) -> Option<&'static str> {
    let trimmed = cmd.trim();
    // sudo 一律拒绝，无论子命令是啥
    if trimmed.starts_with("sudo ") || trimmed == "sudo" {
        return Some("sudo 命令不允许，避免提权风险");
    }
    for pat in DANGEROUS_PATTERNS {
        // "rm -rf /" 类规则需要特殊处理：
        // "rm -rf /tmp/foo" 是安全的，不应该被拦
        // 只拦 "rm -rf /" 后面紧跟空格、行尾、或 * 的情况
        if pat.starts_with("rm -rf /") && pat.len() <= 9 {
            // pat = "rm -rf /" or "rm -rf /*"
            if let Some(idx) = trimmed.find(pat) {
                let after = &trimmed[idx + pat.len()..];
                // "rm -rf /" 后面是空、换行、分号、管道 → 危险（删根目录）
                // "rm -rf /tmp" → 安全（有具体路径）
                if *pat == "rm -rf /" && (after.is_empty() || after.starts_with(' ') || after.starts_with(';') || after.starts_with('|') || after.starts_with('&')) {
                    return Some(pat);
                }
                if *pat == "rm -rf /*" && trimmed.contains(*pat) {
                    return Some(pat);
                }
                continue;
            }
        } else if trimmed.contains(pat) {
            return Some(pat);
        }
    }
    None
}

fn resolve_work_dir(raw: Option<String>) -> Result<String, RunCommandError> {
    let input = raw.unwrap_or_else(|| "~".to_string());
    match shellexpand::full(&input) {
        Ok(expanded) => {
            let path = expanded.into_owned();
            // 存在性检查
            if !std::path::Path::new(&path).is_dir() {
                return Err(RunCommandError {
                    kind: "WORKDIR_NOT_FOUND".to_string(),
                    message: format!("工作目录不存在：{}", path),
                });
            }
            Ok(path)
        }
        Err(e) => Err(RunCommandError {
            kind: "WORKDIR_EXPAND_ERROR".to_string(),
            message: format!("工作目录展开失败：{}", e),
        }),
    }
}

async fn read_limited(
    child: tokio::process::Child,
) -> Result<RunCommandResult, RunCommandError> {
    read_limited_with_cap(child, MAX_OUTPUT_BYTES).await
}

async fn read_limited_with_cap(
    mut child: tokio::process::Child,
    max_bytes: usize,
) -> Result<RunCommandResult, RunCommandError> {
    let start = Instant::now();

    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();

    let stdout_task = async {
        let mut buf = Vec::new();
        if let Some(s) = stdout.as_mut() {
            let mut reader = [0u8; 4096];
            // 读到 cap 就 drop reader 让 child 收到 SIGPIPE 退出
            while buf.len() < max_bytes {
                match s.read(&mut reader).await {
                    Ok(0) => break,
                    Ok(n) => buf.extend_from_slice(&reader[..n]),
                    Err(_) => break,
                }
            }
        }
        // drop stdout reader → child 写 stdout 时会收到 SIGPIPE 自然退出
        drop(stdout);
        buf
    };
    let stderr_task = async {
        let mut buf = Vec::new();
        if let Some(s) = stderr.as_mut() {
            let mut reader = [0u8; 4096];
            while buf.len() < max_bytes {
                match s.read(&mut reader).await {
                    Ok(0) => break,
                    Ok(n) => buf.extend_from_slice(&reader[..n]),
                    Err(_) => break,
                }
            }
        }
        drop(stderr);
        buf
    };

    // 并行读 stdout/stderr，同时等进程结束
    let (out_buf, err_buf, wait_result) =
        tokio::join!(stdout_task, stderr_task, child.wait());

    let exit_code = wait_result.ok().and_then(|s| s.code());

    let stdout_s = String::from_utf8_lossy(&out_buf).into_owned();
    let stderr_s = String::from_utf8_lossy(&err_buf).into_owned();
    let truncated = out_buf.len() >= MAX_OUTPUT_BYTES || err_buf.len() >= MAX_OUTPUT_BYTES;

    Ok(RunCommandResult {
        stdout: stdout_s,
        stderr: stderr_s,
        exit_code,
        duration_ms: start.elapsed().as_millis() as u64,
        truncated,
        work_dir: String::new(), // 由调用方补
    })
}

// ============ http_get：用系统 curl 抓 URL，绕开 plugin-http 的 reqwest proxy bug ============
//
// 背景：tauri-plugin-http 内部用 reqwest::Client::builder().build()，默认配置在
// 某些代理环境（HTTP_PROXY=http://127.0.0.1:xxxx）下会失败 ("error sending request")，
// 而同一个进程里 system curl 完全正常。为避免 reqwest 配置兼容问题，这里直接 spawn curl。
//
// 输入：url + headers (可选)
// 输出：{ status, content_type, body, truncated }

#[derive(Serialize)]
pub struct HttpGetResult {
    pub status: u16,
    pub content_type: String,
    pub body: String,
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct HttpGetError {
    pub kind: String,
    pub message: String,
}

const HTTP_TIMEOUT_SECS: u64 = 15;
const HTTP_MAX_BYTES: usize = 2_000_000;  // 2MB，覆盖大部分搜索结果页（如 360 ~330KB）

#[tauri::command]
pub async fn http_get(
    url: String,
    headers: Option<Vec<(String, String)>>,
) -> Result<HttpGetResult, HttpGetError> {
    if url.trim().is_empty() {
        return Err(HttpGetError {
            kind: "EMPTY_URL".to_string(),
            message: "URL 不能为空".to_string(),
        });
    }
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(HttpGetError {
            kind: "BAD_SCHEME".to_string(),
            message: "只支持 http/https".to_string(),
        });
    }

    // 用 curl 调一个特殊分隔符把 status/content-type/body 一起输出
    // 格式：<body>\n--CURL-META--\nstatus=200\ncontent_type=text/html
    let mut cmd = Command::new("curl");
    // Windows: GUI 父进程 spawn console 子进程会自动建 console host 弹黑窗，
    // 必须传 CREATE_NO_WINDOW (0x08000000) 隐藏。
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.arg("-sS")
        .arg("--max-time").arg(HTTP_TIMEOUT_SECS.to_string())
        .arg("-L")  // follow redirects
        .arg("--max-redirs").arg("5")
        .arg("--compressed")  // 关键：自动 gzip/br 解压 + 发 Accept-Encoding，避免被 anti-bot 当机器人
        .arg("-w").arg("\n--CURL-META--\nstatus=%{http_code}\ncontent_type=%{content_type}\n");

    if let Some(hs) = headers {
        for (k, v) in hs {
            // 防止 header 注入：拒绝包含 \r\n 的
            if k.contains('\n') || k.contains('\r') || v.contains('\n') || v.contains('\r') {
                return Err(HttpGetError {
                    kind: "BAD_HEADER".to_string(),
                    message: "header 含非法换行".to_string(),
                });
            }
            cmd.arg("-H").arg(format!("{}: {}", k, v));
        }
    }

    cmd.arg(&url)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    let child = cmd.spawn().map_err(|e| HttpGetError {
        kind: "SPAWN".to_string(),
        message: format!("启动 curl 失败：{}", e),
    })?;

    let result = timeout(
        Duration::from_secs(HTTP_TIMEOUT_SECS + 5),
        read_limited_with_cap(child, HTTP_MAX_BYTES),
    )
    .await
    .map_err(|_| HttpGetError {
        kind: "TIMEOUT".to_string(),
        message: format!("超过 {} 秒未返回", HTTP_TIMEOUT_SECS),
    })?
    .map_err(|e| HttpGetError {
        kind: e.kind,
        message: e.message,
    })?;

    // exit 0 = OK，exit 23 = WRITE_ERROR（我们主动 drop pipe 让 curl 提前退出，正常情况）
    // 其他 exit code 才算真失败
    if result.exit_code != Some(0) && result.exit_code != Some(23) {
        return Err(HttpGetError {
            kind: "CURL_FAIL".to_string(),
            message: format!(
                "curl 退出码 {:?}，stderr: {}",
                result.exit_code,
                result.stderr.chars().take(300).collect::<String>()
            ),
        });
    }

    // 解析 stdout：找 --CURL-META-- 分隔符
    let raw = result.stdout;
    let (body, status, content_type) = if let Some(idx) = raw.rfind("\n--CURL-META--\n") {
        let (b, meta) = raw.split_at(idx);
        let mut status = 0u16;
        let mut ct = String::new();
        for line in meta.lines() {
            if let Some(s) = line.strip_prefix("status=") {
                status = s.trim().parse().unwrap_or(0);
            } else if let Some(s) = line.strip_prefix("content_type=") {
                ct = s.trim().to_string();
            }
        }
        (b.to_string(), status, ct)
    } else {
        (raw, 0u16, String::new())
    };

    Ok(HttpGetResult {
        status,
        content_type,
        body,
        truncated: result.truncated,
    })
}

// ============ Keychain: 安全存储 API Key ============

const KEYCHAIN_SERVICE: &str = "com.chenzhaohao.duck";

#[tauri::command]
pub async fn keychain_set(account: String, password: String) -> Result<String, RunCommandError> {
    if account.is_empty() || password.is_empty() {
        return Err(RunCommandError {
            kind: "BAD_INPUT".to_string(),
            message: "account and password cannot be empty".to_string(),
        });
    }

    // Delete existing entry first (ignore errors if not found)
    let _ = Command::new("security")
        .args(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", &account])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;

    let status = Command::new("security")
        .args([
            "add-generic-password",
            "-s", KEYCHAIN_SERVICE,
            "-a", &account,
            "-w", &password,
            "-U", // update if exists
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .status()
        .await
        .map_err(|e| RunCommandError {
            kind: "KEYCHAIN_ERROR".to_string(),
            message: format!("Failed to store in keychain: {}", e),
        })?;

    if status.success() {
        Ok("stored".to_string())
    } else {
        Err(RunCommandError {
            kind: "KEYCHAIN_ERROR".to_string(),
            message: "Failed to store in keychain".to_string(),
        })
    }
}

#[tauri::command]
pub async fn keychain_get(account: String) -> Result<String, RunCommandError> {
    if account.is_empty() {
        return Err(RunCommandError {
            kind: "BAD_INPUT".to_string(),
            message: "account cannot be empty".to_string(),
        });
    }

    let output = Command::new("security")
        .args([
            "find-generic-password",
            "-s", KEYCHAIN_SERVICE,
            "-a", &account,
            "-w", // output password only
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| RunCommandError {
            kind: "KEYCHAIN_ERROR".to_string(),
            message: format!("Failed to read from keychain: {}", e),
        })?;

    if output.status.success() {
        let pw = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok(pw)
    } else {
        // Not found is normal (first launch, or key was deleted)
        Ok(String::new())
    }
}

#[tauri::command]
pub async fn keychain_delete(account: String) -> Result<String, RunCommandError> {
    if account.is_empty() {
        return Err(RunCommandError {
            kind: "BAD_INPUT".to_string(),
            message: "account cannot be empty".to_string(),
        });
    }

    let _ = Command::new("security")
        .args(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", &account])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;

    Ok("deleted".to_string())
}

// ============ v0.4-K：run_hook — 执行 user 定义的 shell 钩子 ============
//
// 与 run_command 区别：
//   - 接受 stdin 字符串（agent context JSON）喂给钩子
//   - 不走 DANGEROUS_PATTERNS 黑名单（user 主动定义的钩子假定 trusted）
//   - 短超时（默认 5s，最长 30s）防卡死 agent
//   - 输出截断 32K（钩子注入回 LLM 上下文，不该太大）

#[tauri::command]
pub async fn run_hook(
    command: String,
    stdin: String,
    timeout_ms: Option<u64>,
) -> Result<RunCommandResult, RunCommandError> {
    if command.trim().is_empty() {
        return Err(RunCommandError {
            kind: "EMPTY_COMMAND".to_string(),
            message: "hook command 不能为空".to_string(),
        });
    }

    let timeout_ms = timeout_ms.unwrap_or(5_000).clamp(500, 30_000);
    let start = Instant::now();

    let mut child = Command::new("sh")
        .arg("-c")
        .arg(&command)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| RunCommandError {
            kind: "SPAWN_FAILED".to_string(),
            message: format!("hook spawn 失败：{}", e),
        })?;

    // 喂 stdin（异步写避免阻塞）
    if let Some(mut child_stdin) = child.stdin.take() {
        use tokio::io::AsyncWriteExt;
        let _ = child_stdin.write_all(stdin.as_bytes()).await;
        let _ = child_stdin.shutdown().await;
        drop(child_stdin);
    }

    // 读 stdout/stderr 同时等进程结束（带 timeout）
    let read_with_timeout = timeout(
        Duration::from_millis(timeout_ms),
        read_limited_with_cap(child, HOOK_MAX_OUTPUT_BYTES),
    )
    .await;

    let mut result = match read_with_timeout {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => return Err(e),
        Err(_) => {
            return Err(RunCommandError {
                kind: "TIMEOUT".to_string(),
                message: format!("hook 超时 {}ms", timeout_ms),
            });
        }
    };
    result.duration_ms = start.elapsed().as_millis() as u64;
    result.work_dir = String::new();
    Ok(result)
}

#[tauri::command]
pub async fn run_command(
    command: String,
    work_dir: Option<String>,
) -> Result<RunCommandResult, RunCommandError> {
    if command.trim().is_empty() {
        return Err(RunCommandError {
            kind: "EMPTY_COMMAND".to_string(),
            message: "命令不能为空".to_string(),
        });
    }

    if let Some(pat) = check_dangerous(&command) {
        return Err(RunCommandError {
            kind: "DANGEROUS_COMMAND".to_string(),
            message: format!("命令命中危险规则（{}），已拒绝", pat),
        });
    }

    let resolved_wd = resolve_work_dir(work_dir)?;

    // 用 shell 处理管道 / 重定向 / 变量展开
    #[cfg(windows)]
    let mut shell = {
        let mut c = Command::new("cmd");
        c.arg("/C").arg(&command);
        c
    };
    #[cfg(not(windows))]
    let mut shell = {
        let mut c = Command::new("sh");
        c.arg("-c").arg(&command);
        c
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        shell.creation_flags(0x08000000); // CREATE_NO_WINDOW，避免弹黑窗
    }
    let child = shell
        .current_dir(&resolved_wd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null())
        .spawn()
        .map_err(|e| RunCommandError {
            kind: "SPAWN_ERROR".to_string(),
            message: format!("启动子进程失败：{}", e),
        })?;

    let result = timeout(Duration::from_secs(TIMEOUT_SECS), read_limited(child)).await;

    match result {
        Ok(Ok(mut r)) => {
            r.work_dir = resolved_wd;
            Ok(r)
        }
        Ok(Err(e)) => Err(e),
        Err(_) => Err(RunCommandError {
            kind: "TIMEOUT".to_string(),
            message: format!("命令超过 {} 秒未返回，已强杀", TIMEOUT_SECS),
        }),
    }
}

// ============ write_export_file：把导出文件写到用户选定的目录 ============
//
// 绕开 plugin-fs 的 scope 限制：导出操作是用户主动发起且路径由 Settings 里
// 的「导出目录」配合由前端生成的安全文件名拼成的，不会被前端构造任意路径。
// Rust 侧只做最低限度的硬校验：
//   - 目标必须是绝对路径
//   - 父目录必须存在（不帮用户创建陌生目录，避免误写）
//   - 拒绝 NUL 字节等异常字符
//   - 不允许覆盖非文件（符号链接/目录）

#[derive(Debug, Serialize)]
pub struct WriteExportFileResult {
    pub path: String,
    pub bytes: usize,
}

#[derive(Debug, Serialize)]
pub struct WriteExportFileError {
    pub kind: String,
    pub message: String,
}

#[tauri::command]
pub async fn write_export_file(
    path: String,
    content: Vec<u8>,
) -> Result<WriteExportFileResult, WriteExportFileError> {
    if path.is_empty() || path.contains('\0') {
        return Err(WriteExportFileError {
            kind: "BAD_PATH".to_string(),
            message: "路径为空或含非法字符".to_string(),
        });
    }
    let pb = PathBuf::from(&path);
    if !pb.is_absolute() {
        return Err(WriteExportFileError {
            kind: "NOT_ABSOLUTE".to_string(),
            message: format!("必须是绝对路径：{}", path),
        });
    }
    let parent = pb.parent().ok_or(WriteExportFileError {
        kind: "NO_PARENT".to_string(),
        message: "目标路径没有父目录".to_string(),
    })?;
    if !parent.exists() {
        return Err(WriteExportFileError {
            kind: "PARENT_MISSING".to_string(),
            message: format!("导出目录不存在：{}", parent.display()),
        });
    }
    // 如果目标存在但不是普通文件就拒绝（避免覆盖符号链接 / 目录）
    if pb.exists() {
        let meta = std::fs::symlink_metadata(&pb).map_err(|e| WriteExportFileError {
            kind: "STAT_FAIL".to_string(),
            message: format!("读取文件元数据失败：{}", e),
        })?;
        if !meta.file_type().is_file() {
            return Err(WriteExportFileError {
                kind: "NOT_REGULAR_FILE".to_string(),
                message: "目标已存在且不是普通文件，拒绝覆盖".to_string(),
            });
        }
    }
    let bytes = content.len();
    std::fs::write(&pb, &content).map_err(|e| WriteExportFileError {
        kind: "WRITE_FAIL".to_string(),
        message: format!("写入失败：{}", e),
    })?;
    Ok(WriteExportFileResult {
        path: pb.to_string_lossy().into_owned(),
        bytes,
    })
}
