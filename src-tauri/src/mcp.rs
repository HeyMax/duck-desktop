//! v0.4 E: MCP (Model Context Protocol) 客户端
//!
//! 对标 Claude Code 的核心 differentiation —— 让 user 接外部 MCP server 扩展 agent 能力。
//!
//! Stdio transport + 行分隔 JSON-RPC 2.0（每行一个 message，UTF-8）。生命周期：
//!   1. mcp_spawn(name, command, args, env) → spawn 子进程 + handshake initialize → 缓存 tools
//!   2. mcp_list_tools(name) → 返回缓存的 tools schema 数组（即时，不再 round-trip）
//!   3. mcp_call_tool(name, tool, args) → tools/call JSON-RPC → 返回 content[0].text
//!   4. mcp_stop(name) → kill 子进程 + 清状态
//!   5. mcp_list_servers() → 返回当前活跃 server 名字列表
//!
//! 错误返回结构化 { kind, message } 给前端按 kind 决定 UI 表现。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};
use tokio::time::timeout;

/// v0.4-P: MCP transport — stdio 或 HTTP
/// v0.5.1-M: HTTP 现支持 streamable 标记 — 走 2025-03 spec 单端点 Accept 协商
pub enum McpTransport {
    Stdio {
        stdin: Mutex<ChildStdin>,
        child: Mutex<Child>,
    },
    Http {
        url: String,
        client: reqwest::Client,
        headers: HashMap<String, String>,
        /// v0.5.1-M: MCP 2025-03 Streamable HTTP — POST 同端点 Accept: application/json, text/event-stream
        /// 服务端按需返回 JSON 或 event-stream；event-stream 里 id 匹配则是响应，无 id 是 notification
        streamable: bool,
    },
}

/// 单个 MCP server 的运行时状态
pub struct McpServer {
    #[allow(dead_code)] // 留作 logger / panic 上下文用
    name: String,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    transport: McpTransport,
    /// 缓存的 tools/list 结果（initialize 后 prefetch 一次）
    tools_cache: Mutex<Vec<Value>>,
    /// v0.4-L: resources/list 缓存
    resources_cache: Mutex<Vec<Value>>,
    /// v0.4-L: prompts/list 缓存
    prompts_cache: Mutex<Vec<Value>>,
    /// v0.5-α: SSE 收到的 server→client notifications 缓存（FIFO，cap 防爆）
    notifications: Mutex<Vec<Value>>,
    /// v0.5.1-C: SSE reader_loop 当前连接状态（仅 HTTP+SSE transport 有意义）
    sse_connected: AtomicBool,
    /// v0.5.1-C: 最近一次 SSE/RPC 错误（用于 UI 显示）
    last_error: Mutex<Option<String>>,
    /// v0.5.1-C: 最近一次收到 notification 的时间戳（ms since UNIX epoch）
    last_notification_at: AtomicU64,
}

/// 全局 MCP 注册表（Tauri::State 共享）
#[derive(Default)]
pub struct McpRegistry {
    servers: Mutex<HashMap<String, Arc<McpServer>>>,
}

#[derive(Debug, Serialize)]
pub struct McpError {
    pub kind: String,
    pub message: String,
}

impl McpError {
    fn new(kind: &str, message: impl Into<String>) -> Self {
        Self {
            kind: kind.to_string(),
            message: message.into(),
        }
    }
}

const RPC_TIMEOUT_SECS: u64 = 30;
const PROTOCOL_VERSION: &str = "2024-11-05";
// v0.5-α: SSE notifications buffer cap（FIFO，超出丢最旧的）
const NOTIFICATIONS_CAP: usize = 200;
// v0.5-α: SSE 重连退避（断线 5s 后重试）
const SSE_RECONNECT_BACKOFF_SECS: u64 = 5;

/// 发一个 JSON-RPC 请求并等响应（带 timeout）
/// v0.4-P: 按 transport 类型分发：stdio 走 stdin 写 + oneshot 等 reader_loop 分发；
/// HTTP 走 reqwest POST + 同步等 response（不走 pending map）
async fn send_request(
    server: &Arc<McpServer>,
    method: &str,
    params: Value,
) -> Result<Value, McpError> {
    let id = server.next_id.fetch_add(1, Ordering::SeqCst);
    let msg = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });

    match &server.transport {
        McpTransport::Stdio { stdin, .. } => {
            let (tx, rx) = oneshot::channel::<Value>();
            {
                let mut pending = server.pending.lock().await;
                pending.insert(id, tx);
            }
            let line = format!("{}\n", msg);
            {
                let mut stdin = stdin.lock().await;
                stdin
                    .write_all(line.as_bytes())
                    .await
                    .map_err(|e| McpError::new("STDIN_WRITE", e.to_string()))?;
                stdin
                    .flush()
                    .await
                    .map_err(|e| McpError::new("STDIN_FLUSH", e.to_string()))?;
            }
            let resp = timeout(Duration::from_secs(RPC_TIMEOUT_SECS), rx)
                .await
                .map_err(|_| McpError::new("TIMEOUT", format!("{} timeout {}s", method, RPC_TIMEOUT_SECS)))?
                .map_err(|_| McpError::new("CHANNEL_DROPPED", "response channel dropped"))?;
            extract_result(resp)
        }
        McpTransport::Http { url, client, headers, streamable } => {
            // v0.5.1-M: Streamable HTTP — Accept 协商 application/json + text/event-stream
            let accept = if *streamable {
                "application/json, text/event-stream"
            } else {
                "application/json"
            };
            let mut req = client.post(url).json(&msg).header("Accept", accept);
            for (k, v) in headers {
                req = req.header(k, v);
            }
            let resp = timeout(Duration::from_secs(RPC_TIMEOUT_SECS), req.send())
                .await
                .map_err(|_| McpError::new("TIMEOUT", format!("{} HTTP timeout {}s", method, RPC_TIMEOUT_SECS)))?
                .map_err(|e| McpError::new("HTTP_REQUEST", e.to_string()))?;
            if !resp.status().is_success() {
                return Err(McpError::new(
                    "HTTP_STATUS",
                    format!("MCP HTTP server returned {}", resp.status()),
                ));
            }
            // v0.5.1-M: 根据响应 Content-Type 决定解析方式
            let content_type = resp
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_lowercase();
            if *streamable && content_type.contains("text/event-stream") {
                // Streamable HTTP: 内联 SSE 流，等待 id 匹配的响应
                parse_streamable_response(resp, id, &server).await
            } else {
                // 标准 JSON 响应（含传统 HTTP 路径 + Streamable 但服务端选 JSON 的情况）
                let body: Value = resp
                    .json()
                    .await
                    .map_err(|e| McpError::new("HTTP_DECODE", e.to_string()))?;
                extract_result(body)
            }
        }
    }
}

/// v0.5.1-M: 解析 Streamable HTTP 的 text/event-stream 响应，
/// 等到匹配 id 的 JSON-RPC 响应即返回；过程中遇到无 id 的 notification 推 server.notifications buffer
async fn parse_streamable_response(
    response: reqwest::Response,
    expected_id: u64,
    server: &Arc<McpServer>,
) -> Result<Value, McpError> {
    let mut response = response;
    let mut line_buf = String::new();
    let mut data_buf = String::new();
    let stream_started_at = std::time::Instant::now();

    loop {
        if stream_started_at.elapsed() > Duration::from_secs(RPC_TIMEOUT_SECS) {
            return Err(McpError::new(
                "STREAMABLE_TIMEOUT",
                format!("Streamable HTTP read timeout {}s", RPC_TIMEOUT_SECS),
            ));
        }
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let text = String::from_utf8_lossy(&chunk);
                line_buf.push_str(&text);
                while let Some(newline_pos) = line_buf.find('\n') {
                    let line: String = line_buf.drain(..=newline_pos).collect();
                    let line = line.trim_end_matches('\n').trim_end_matches('\r').to_string();
                    if line.is_empty() {
                        // 事件结束：解析 data_buf
                        if !data_buf.is_empty() {
                            let parsed: Value = match serde_json::from_str(&data_buf) {
                                Ok(v) => v,
                                Err(_) => {
                                    data_buf.clear();
                                    continue;
                                }
                            };
                            // id 匹配 → 这是我们等的响应
                            if let Some(rid) = parsed.get("id").and_then(|v| v.as_u64()) {
                                if rid == expected_id {
                                    return extract_result(parsed);
                                }
                                // 其他 id（理论上 Streamable 单 request 不应有，但兜底）
                                let mut pending = server.pending.lock().await;
                                if let Some(tx) = pending.remove(&rid) {
                                    let _ = tx.send(parsed);
                                }
                            } else if parsed.get("method").is_some() {
                                // notification → 推 buffer
                                let mut buf = server.notifications.lock().await;
                                buf.push(parsed);
                                if buf.len() > NOTIFICATIONS_CAP {
                                    let excess = buf.len() - NOTIFICATIONS_CAP;
                                    buf.drain(..excess);
                                }
                            }
                            data_buf.clear();
                        }
                    } else if let Some(payload) = line.strip_prefix("data: ") {
                        if !data_buf.is_empty() {
                            data_buf.push('\n');
                        }
                        data_buf.push_str(payload);
                    } else if line.starts_with(':') {
                        // SSE keep-alive 注释行
                    }
                    // 其他字段（event:, id:, retry:）暂不处理
                }
            }
            Ok(None) => {
                return Err(McpError::new(
                    "STREAMABLE_EOF",
                    format!("Streamable HTTP stream ended before id={} response", expected_id),
                ));
            }
            Err(e) => {
                return Err(McpError::new("STREAMABLE_READ", e.to_string()));
            }
        }
    }
}

fn extract_result(resp: Value) -> Result<Value, McpError> {
    if let Some(err) = resp.get("error") {
        return Err(McpError::new(
            "RPC_ERROR",
            err.get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown rpc error")
                .to_string(),
        ));
    }
    Ok(resp.get("result").cloned().unwrap_or(Value::Null))
}

/// 发一个 JSON-RPC notification（no id, no response）
async fn send_notification(
    server: &Arc<McpServer>,
    method: &str,
    params: Value,
) -> Result<(), McpError> {
    let msg = json!({
        "jsonrpc": "2.0",
        "method": method,
        "params": params,
    });

    match &server.transport {
        McpTransport::Stdio { stdin, .. } => {
            let line = format!("{}\n", msg);
            let mut stdin = stdin.lock().await;
            stdin
                .write_all(line.as_bytes())
                .await
                .map_err(|e| McpError::new("STDIN_WRITE", e.to_string()))?;
            stdin
                .flush()
                .await
                .map_err(|e| McpError::new("STDIN_FLUSH", e.to_string()))?;
        }
        McpTransport::Http { url, client, headers, streamable: _ } => {
            // HTTP notification — POST 后 fire-and-forget（响应忽略）
            // Streamable HTTP 的 notification 不需 Accept 协商，服务端返 202 Accepted 也无所谓
            let mut req = client.post(url).json(&msg);
            for (k, v) in headers {
                req = req.header(k, v);
            }
            let _ = timeout(Duration::from_secs(RPC_TIMEOUT_SECS), req.send())
                .await
                .map_err(|_| McpError::new("TIMEOUT", "HTTP notification timeout".to_string()))?
                .map_err(|e| McpError::new("HTTP_REQUEST", e.to_string()))?;
        }
    }
    Ok(())
}

/// stdout reader 任务：从子进程 stdout 逐行读 → 分发到 pending[id]
async fn reader_loop(stdout: tokio::process::ChildStdout, server: Arc<McpServer>) {
    let reader = BufReader::new(stdout);
    let mut lines = reader.lines();
    loop {
        match lines.next_line().await {
            Ok(Some(line)) => {
                if line.trim().is_empty() {
                    continue;
                }
                let msg: Value = match serde_json::from_str(&line) {
                    Ok(v) => v,
                    Err(_) => continue, // 非 JSON 行（比如 server 写到 stdout 的日志）丢
                };
                // 响应：必须有 id（数字）
                if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    let mut pending = server.pending.lock().await;
                    if let Some(tx) = pending.remove(&id) {
                        let _ = tx.send(msg);
                    }
                }
                // 通知（notifications/*）暂不处理，server → client 通知用得少
            }
            Ok(None) => break, // EOF：子进程退出
            Err(_) => break,
        }
    }
    // reader 退出 = server 死了，清 pending
    let mut pending = server.pending.lock().await;
    for (_, tx) in pending.drain() {
        let _ = tx.send(json!({"error": {"message": "server stdout closed"}}));
    }
}

/// v0.5-α: SSE reader long-lived task — 收 server→client notifications + 推送到 server.notifications buffer。
/// 断线 5s 后自动重连（MCP server 可能 restart / 网络抖动）。
/// 错误静默 log，不阻塞主程序。
async fn sse_reader_loop(
    url: String,
    client: reqwest::Client,
    headers: HashMap<String, String>,
    server: Arc<McpServer>,
) {
    loop {
        let mut req = client.get(&url).header("Accept", "text/event-stream");
        for (k, v) in &headers {
            req = req.header(k, v);
        }
        let response = match req.send().await {
            Ok(r) if r.status().is_success() => {
                // v0.5.1-C: 连接成功，更新 health 状态
                server.sse_connected.store(true, Ordering::SeqCst);
                {
                    let mut last = server.last_error.lock().await;
                    *last = None;
                }
                r
            }
            Ok(r) => {
                let msg = format!("SSE HTTP {}", r.status());
                eprintln!("[mcp:{}] {}, retrying in {}s", server.name, msg, SSE_RECONNECT_BACKOFF_SECS);
                server.sse_connected.store(false, Ordering::SeqCst);
                {
                    let mut last = server.last_error.lock().await;
                    *last = Some(msg);
                }
                tokio::time::sleep(Duration::from_secs(SSE_RECONNECT_BACKOFF_SECS)).await;
                continue;
            }
            Err(e) => {
                let msg = format!("SSE connect failed: {}", e);
                eprintln!("[mcp:{}] {}, retrying in {}s", server.name, msg, SSE_RECONNECT_BACKOFF_SECS);
                server.sse_connected.store(false, Ordering::SeqCst);
                {
                    let mut last = server.last_error.lock().await;
                    *last = Some(msg);
                }
                tokio::time::sleep(Duration::from_secs(SSE_RECONNECT_BACKOFF_SECS)).await;
                continue;
            }
        };

        let mut data_buf = String::new();
        let mut line_buf = String::new();
        let mut response = response;

        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => {
                    let text = String::from_utf8_lossy(&chunk);
                    line_buf.push_str(&text);

                    while let Some(newline_pos) = line_buf.find('\n') {
                        let line: String = line_buf.drain(..=newline_pos).collect();
                        let line = line.trim_end_matches('\n').trim_end_matches('\r').to_string();

                        if line.is_empty() {
                            // 空行 = 事件结束，emit data_buf 为一个 message
                            if !data_buf.is_empty() {
                                process_sse_event(&data_buf, &server).await;
                                data_buf.clear();
                            }
                        } else if let Some(payload) = line.strip_prefix("data: ") {
                            if !data_buf.is_empty() {
                                data_buf.push('\n');
                            }
                            data_buf.push_str(payload);
                        } else if line.starts_with(':') {
                            // 注释行（SSE keep-alive 等），忽略
                        }
                        // 其他字段（event:, id:, retry:）暂不处理
                    }
                }
                Ok(None) => break, // stream 正常结束
                Err(_) => break,    // 网络错误
            }
        }

        // 走到这里意味着 SSE 连接断了；buffer 残余处理 + 重连
        if !data_buf.is_empty() {
            process_sse_event(&data_buf, &server).await;
        }
        server.sse_connected.store(false, Ordering::SeqCst);
        {
            let mut last = server.last_error.lock().await;
            *last = Some("SSE stream closed".to_string());
        }
        eprintln!("[mcp:{}] SSE stream closed, reconnecting in {}s", server.name, SSE_RECONNECT_BACKOFF_SECS);
        tokio::time::sleep(Duration::from_secs(SSE_RECONNECT_BACKOFF_SECS)).await;
    }
}

/// v0.5-α: 处理 SSE 收到的一个事件 data — JSON parse → 分流：
///   - 有 id 字段 → 是 RPC 响应，dispatch 到 pending HashMap
///   - 无 id → 是 notification，push 到 notifications buffer（cap 200）
async fn process_sse_event(data: &str, server: &Arc<McpServer>) {
    let msg: Value = match serde_json::from_str(data) {
        Ok(v) => v,
        Err(_) => return, // 非 JSON 数据丢
    };
    if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
        let mut pending = server.pending.lock().await;
        if let Some(tx) = pending.remove(&id) {
            let _ = tx.send(msg);
        }
    } else if msg.get("method").is_some() {
        // server→client notification（无 id）
        let mut buf = server.notifications.lock().await;
        buf.push(msg);
        if buf.len() > NOTIFICATIONS_CAP {
            let excess = buf.len() - NOTIFICATIONS_CAP;
            buf.drain(..excess);
        }
        // v0.5.1-C: 更新最近 notification 时间戳
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        server.last_notification_at.store(now_ms, Ordering::SeqCst);
    }
}

#[derive(Debug, Deserialize)]
pub struct SpawnParams {
    pub name: String,
    /// stdio transport：spawn 子进程的 command
    /// http transport：留空，url 字段非空
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    /// v0.4-P: HTTP transport URL（http:// 或 https:// 开头）。
    /// 非空 → 走 HTTP transport；空 → 走 stdio
    #[serde(default)]
    pub url: String,
    /// v0.4-P: HTTP transport 自定义 headers（Authorization / X-API-Key 等）
    #[serde(default)]
    pub headers: HashMap<String, String>,
    /// v0.5-α: SSE notifications endpoint URL（可选）。
    /// 非空 → spawn 一个 SSE long-lived GET task 收 server→client notifications。
    /// 仅 HTTP transport 有意义（stdio 通过 stdin/stdout 双向通信，不需要 SSE）。
    /// 通常 sseUrl = url + "/sse" 或独立 endpoint，按 server 文档配。
    #[serde(default)]
    pub sse_url: String,
    /// v0.5.1-M: MCP 2025-03 Streamable HTTP 单端点模式。
    /// 仅 HTTP transport 有意义。true 时 POST 携 Accept: application/json+text/event-stream
    /// 服务端可选返 JSON（一次性响应）或 text/event-stream（流式：response + 中间 notifications）。
    /// 与 sse_url 互斥但兼容：streamable 处理 inline notifications，独立 sse_url 处理 long-poll subscription。
    #[serde(default)]
    pub streamable: bool,
}

/// 启动一个 MCP server：spawn + initialize handshake + prefetch tools/resources/prompts
/// v0.4-P: 按 SpawnParams 判断 transport — url 非空走 HTTP，否则走 stdio
/// v0.5-α: sse_url 非空时额外 spawn SSE reader task 收 server→client notifications
#[tauri::command]
pub async fn mcp_spawn(
    params: SpawnParams,
    registry: State<'_, McpRegistry>,
) -> Result<Value, McpError> {
    let SpawnParams { name, command, args, env, url, headers, sse_url, streamable } = params;
    if name.trim().is_empty() {
        return Err(McpError::new("INVALID_NAME", "name 不能为空"));
    }
    {
        let servers = registry.servers.lock().await;
        if servers.contains_key(&name) {
            return Err(McpError::new(
                "ALREADY_RUNNING",
                format!("MCP server `{}` 已在运行", name),
            ));
        }
    }

    // 分流：HTTP / stdio。HTTP 不需要 child 进程也没 stdout reader；
    // stdio 走原版 spawn 路径并 take stdout 给 reader_loop。
    let (transport, stdout_for_reader) = if !url.trim().is_empty() {
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err(McpError::new(
                "INVALID_URL",
                format!("url 必须 http:// 或 https:// 开头，收到：{}", url),
            ));
        }
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(RPC_TIMEOUT_SECS))
            .build()
            .map_err(|e| McpError::new("HTTP_CLIENT", e.to_string()))?;
        (
            McpTransport::Http {
                url: url.clone(),
                client,
                headers,
                streamable,
            },
            None,
        )
    } else {
        if command.trim().is_empty() {
            return Err(McpError::new(
                "INVALID_COMMAND",
                "command 不能为空（除非配置了 url 走 HTTP transport）",
            ));
        }
        let mut cmd = Command::new(&command);
        cmd.args(&args)
            .envs(env.iter())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        let mut child = cmd
            .spawn()
            .map_err(|e| McpError::new("SPAWN_FAILED", format!("{}: {}", command, e)))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| McpError::new("NO_STDIN", "无法接到子进程 stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| McpError::new("NO_STDOUT", "无法接到子进程 stdout"))?;
        (
            McpTransport::Stdio {
                stdin: Mutex::new(stdin),
                child: Mutex::new(child),
            },
            Some(stdout),
        )
    };

    let server = Arc::new(McpServer {
        name: name.clone(),
        next_id: AtomicU64::new(1),
        pending: Mutex::new(HashMap::new()),
        transport,
        tools_cache: Mutex::new(Vec::new()),
        resources_cache: Mutex::new(Vec::new()),
        prompts_cache: Mutex::new(Vec::new()),
        notifications: Mutex::new(Vec::new()),
        sse_connected: AtomicBool::new(false),
        last_error: Mutex::new(None),
        last_notification_at: AtomicU64::new(0),
    });

    // stdio 才需要 reader_loop（HTTP 响应直接从 POST 返回，无需后台 reader）
    if let Some(stdout) = stdout_for_reader {
        let server_for_reader = server.clone();
        tauri::async_runtime::spawn(reader_loop(stdout, server_for_reader));
    }

    // v0.5-α: sse_url 非空 → spawn SSE reader task 收 server→client notifications
    // 必须在 HTTP transport 下 + sse_url 给定才启动。stdio 没意义（双向通信走 stdin/stdout）。
    if !sse_url.trim().is_empty() {
        if let McpTransport::Http { client, headers: http_headers, .. } = &server.transport {
            let url_clone = sse_url.clone();
            let client_clone = client.clone();
            let headers_clone = http_headers.clone();
            let server_for_sse = server.clone();
            tauri::async_runtime::spawn(sse_reader_loop(url_clone, client_clone, headers_clone, server_for_sse));
        }
    }

    // initialize handshake
    let init_params = json!({
        "protocolVersion": PROTOCOL_VERSION,
        "capabilities": {
            "roots": { "listChanged": false },
        },
        "clientInfo": {
            "name": "duck",
            "version": env!("CARGO_PKG_VERSION"),
        },
    });
    let init_result = send_request(&server, "initialize", init_params).await?;
    // 完成 init → 发 notifications/initialized
    send_notification(&server, "notifications/initialized", json!({})).await?;

    // prefetch tools/list（initialize 完后立刻拉一次，缓存供后续 mcp_list_tools 即时返回）
    let tools_resp = send_request(&server, "tools/list", json!({})).await?;
    let tools_arr = tools_resp
        .get("tools")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    {
        let mut cache = server.tools_cache.lock().await;
        *cache = tools_arr.clone();
    }

    // v0.4-L: prefetch resources/list 和 prompts/list（server 可能不支持，失败 graceful 设空）
    let resources_arr = match send_request(&server, "resources/list", json!({})).await {
        Ok(v) => v.get("resources").and_then(|x| x.as_array()).cloned().unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    {
        let mut cache = server.resources_cache.lock().await;
        *cache = resources_arr.clone();
    }

    let prompts_arr = match send_request(&server, "prompts/list", json!({})).await {
        Ok(v) => v.get("prompts").and_then(|x| x.as_array()).cloned().unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    {
        let mut cache = server.prompts_cache.lock().await;
        *cache = prompts_arr.clone();
    }

    {
        let mut servers = registry.servers.lock().await;
        servers.insert(name.clone(), server);
    }

    Ok(json!({
        "name": name,
        "initializeResult": init_result,
        "tools": tools_arr,
        "resources": resources_arr,
        "prompts": prompts_arr,
    }))
}

#[derive(Debug, Deserialize)]
pub struct CallToolParams {
    pub server: String,
    pub tool: String,
    #[serde(default)]
    pub args: Value,
}

/// 调用 MCP server 的某个工具
#[tauri::command]
pub async fn mcp_call_tool(
    params: CallToolParams,
    registry: State<'_, McpRegistry>,
) -> Result<Value, McpError> {
    let server = {
        let servers = registry.servers.lock().await;
        servers
            .get(&params.server)
            .cloned()
            .ok_or_else(|| McpError::new("NO_SERVER", format!("MCP server `{}` 没运行", params.server)))?
    };
    let resp = send_request(
        &server,
        "tools/call",
        json!({
            "name": params.tool,
            "arguments": params.args,
        }),
    )
    .await?;
    Ok(resp)
}

/// 返回某 server 缓存的 tools 列表
#[tauri::command]
pub async fn mcp_list_tools(
    name: String,
    registry: State<'_, McpRegistry>,
) -> Result<Vec<Value>, McpError> {
    let server = {
        let servers = registry.servers.lock().await;
        servers
            .get(&name)
            .cloned()
            .ok_or_else(|| McpError::new("NO_SERVER", format!("MCP server `{}` 没运行", name)))?
    };
    let tools = server.tools_cache.lock().await.clone();
    Ok(tools)
}

/// v0.4-L: 返回某 server 缓存的 resources 列表
#[tauri::command]
pub async fn mcp_list_resources(
    name: String,
    registry: State<'_, McpRegistry>,
) -> Result<Vec<Value>, McpError> {
    let server = {
        let servers = registry.servers.lock().await;
        servers
            .get(&name)
            .cloned()
            .ok_or_else(|| McpError::new("NO_SERVER", format!("MCP server `{}` 没运行", name)))?
    };
    let cache = server.resources_cache.lock().await;
    let cloned = cache.clone();
    drop(cache);
    Ok(cloned)
}

#[derive(Debug, Deserialize)]
pub struct ReadResourceParams {
    pub server: String,
    pub uri: String,
}

/// v0.4-L: 读取某 server 某 uri 的 resource。返回 MCP 协议 ReadResourceResult
#[tauri::command]
pub async fn mcp_read_resource(
    params: ReadResourceParams,
    registry: State<'_, McpRegistry>,
) -> Result<Value, McpError> {
    let server = {
        let servers = registry.servers.lock().await;
        servers
            .get(&params.server)
            .cloned()
            .ok_or_else(|| McpError::new("NO_SERVER", format!("MCP server `{}` 没运行", params.server)))?
    };
    send_request(&server, "resources/read", json!({ "uri": params.uri })).await
}

/// v0.5-α: 取出某 server 累积的 SSE notifications（drain + clear）。
/// 每次调返回新累积的，buffer 清空。agent / UI 反复调读最新 push。
#[tauri::command]
pub async fn mcp_drain_notifications(
    name: String,
    registry: State<'_, McpRegistry>,
) -> Result<Vec<Value>, McpError> {
    let server = {
        let servers = registry.servers.lock().await;
        servers
            .get(&name)
            .cloned()
            .ok_or_else(|| McpError::new("NO_SERVER", format!("MCP server `{}` 没运行", name)))?
    };
    let mut buf = server.notifications.lock().await;
    let drained = std::mem::take(&mut *buf);
    Ok(drained)
}

/// v0.4-L: 返回某 server 缓存的 prompts 列表
#[tauri::command]
pub async fn mcp_list_prompts(
    name: String,
    registry: State<'_, McpRegistry>,
) -> Result<Vec<Value>, McpError> {
    let server = {
        let servers = registry.servers.lock().await;
        servers
            .get(&name)
            .cloned()
            .ok_or_else(|| McpError::new("NO_SERVER", format!("MCP server `{}` 没运行", name)))?
    };
    let cache = server.prompts_cache.lock().await;
    let cloned = cache.clone();
    drop(cache);
    Ok(cloned)
}

#[derive(Debug, Deserialize)]
pub struct GetPromptParams {
    pub server: String,
    pub name: String,
    #[serde(default)]
    pub arguments: Value,
}

/// v0.4-L: 获取某 server 某 prompt name 渲染后的 messages
#[tauri::command]
pub async fn mcp_get_prompt(
    params: GetPromptParams,
    registry: State<'_, McpRegistry>,
) -> Result<Value, McpError> {
    let server = {
        let servers = registry.servers.lock().await;
        servers
            .get(&params.server)
            .cloned()
            .ok_or_else(|| McpError::new("NO_SERVER", format!("MCP server `{}` 没运行", params.server)))?
    };
    send_request(
        &server,
        "prompts/get",
        json!({
            "name": params.name,
            "arguments": params.arguments,
        }),
    )
    .await
}

/// 列出所有当前活跃的 server name
#[tauri::command]
pub async fn mcp_list_servers(
    registry: State<'_, McpRegistry>,
) -> Result<Vec<String>, McpError> {
    let servers = registry.servers.lock().await;
    Ok(servers.keys().cloned().collect())
}

/// v0.5.1-C: 单个 server 的健康状况快照（连接 + 最近错误 + notification 活跃度）
#[derive(Serialize)]
pub struct McpServerHealth {
    pub name: String,
    /// "stdio" / "http"
    pub transport: String,
    /// stdio = 总是 true（spawn 后存活）；http+sse = sse_connected 状态
    pub connected: bool,
    /// 仅 http+sse transport 有意义
    pub sse_connected: bool,
    /// 最近一次 SSE 错误（None 表示一切正常）
    pub last_error: Option<String>,
    /// 最近一次 notification 时间戳（ms epoch；0 = 从未收到）
    pub last_notification_at_ms: u64,
    /// notifications buffer 当前长度
    pub notifications_buffered: usize,
    /// tools cache size（initialize 后 prefetch 一次）
    pub tools_count: usize,
}

#[tauri::command]
pub async fn mcp_get_server_health(
    name: String,
    registry: State<'_, McpRegistry>,
) -> Result<McpServerHealth, McpError> {
    let server = {
        let servers = registry.servers.lock().await;
        servers
            .get(&name)
            .cloned()
            .ok_or_else(|| McpError::new("NO_SERVER", format!("MCP server `{}` 没运行", name)))?
    };
    let (transport, connected) = match &server.transport {
        McpTransport::Stdio { .. } => ("stdio".to_string(), true),
        McpTransport::Http { .. } => ("http".to_string(), server.sse_connected.load(Ordering::SeqCst)),
    };
    let sse_connected = server.sse_connected.load(Ordering::SeqCst);
    let last_error = server.last_error.lock().await.clone();
    let last_notification_at_ms = server.last_notification_at.load(Ordering::SeqCst);
    let notifications_buffered = server.notifications.lock().await.len();
    let tools_count = server.tools_cache.lock().await.len();
    Ok(McpServerHealth {
        name,
        transport,
        connected,
        sse_connected,
        last_error,
        last_notification_at_ms,
        notifications_buffered,
        tools_count,
    })
}

/// 停止某 server
#[tauri::command]
pub async fn mcp_stop(
    name: String,
    registry: State<'_, McpRegistry>,
) -> Result<(), McpError> {
    let server = {
        let mut servers = registry.servers.lock().await;
        servers
            .remove(&name)
            .ok_or_else(|| McpError::new("NO_SERVER", format!("MCP server `{}` 没运行", name)))?
    };
    // v0.4-P: 仅 stdio transport 有 child 进程要 kill；HTTP 仅丢 server 引用
    if let McpTransport::Stdio { child, .. } = &server.transport {
        let mut child_guard = child.lock().await;
        let _ = child_guard.kill().await;
    }
    Ok(())
}
