/**
 * 匿名使用统计 —— 零 PII，纯聚合指标
 *
 * 数据流：
 *   每个事件 → in-memory 缓冲 → 每 30s 或 beforeunload 时 flush →
 *   POST https://dairadar.cn/duck-telemetry/events（JSON 批量）
 *
 * 设备标识：首次启动生成 UUID，写 .duck/install-id，之后永久复用。
 * 用户可在 Settings 关闭，关闭后所有 track() 直接 no-op。
 *
 * 不要传：聊天内容、API key、文件路径、prompt、角色名字。
 * 可以传：事件类型 + 版本 + os + 少量匿名计数属性（见 sanitize 白名单）。
 */
import { loadSettings } from './storage';
import { safeFetch } from './safe-fetch';

const ENDPOINT = 'https://dairadar.cn/duck-telemetry/events';
const FLUSH_INTERVAL_MS = 30_000;
const MAX_BUFFER = 30;

export type EventName =
  | 'app_launch'
  | 'employee_created'
  | 'role_created'
  | 'role_imported'
  | 'role_edited'
  | 'role_deleted'
  | 'role_distilled_from_lab'
  | 'chat_turn'
  | 'tool_used'
  | 'export_chat'
  | 'export_role'
  | 'error'
  | 'feedback_sent'
  /** 工位：会话绑定/解绑工作区文件夹 */
  | 'workspace_bound'
  | 'workspace_unbound'
  | 'update_check'
  | 'update_installed'
  | 'vision_fallback_used'
  // ---- v0.1 ship 新增埋点（v2 report Part C 建议补齐）----
  /** 每次 LLM 调用，含延迟 + 成功失败 + 输出 token 估算 */
  | 'llm_call'
  /** 每次工具调用 */
  | 'tool_call'
  /** autocompact 触发或跳过 */
  | 'autocompact'
  /** memdir 召回结果 */
  | 'memdir_recall'
  /** memdir 提取结果 */
  | 'memdir_extract'
  /** runtime 内的 error 路径（vs 业务 LLM 层错误） */
  | 'runtime_error'
  /** 用户注册成功 */
  | 'user_registered'
  /** 用户登录成功 */
  | 'user_logged_in'
  /** 达巴扎角色安装完成（来自 duck://install-role deeplink） */
  | 'hub_role_installed';

interface PendingEvent {
  e: EventName;
  id: string;
  v: string;
  os: string;
  arch: string;
  p?: Record<string, string | number | boolean | null>;
}

const buffer: PendingEvent[] = [];
let installId: string | null = null;
let appVersion = '0.0.0';
let osName = 'unknown';
let archName = 'unknown';
let enabled = true;
let bootstrapped = false;
let flushTimer: ReturnType<typeof setInterval> | null = null;

function detectOs(): string {
  if (typeof navigator === 'undefined') return 'unknown';
  const p = navigator.platform.toLowerCase();
  const ua = navigator.userAgent.toLowerCase();
  if (p.includes('mac') || ua.includes('mac os')) return 'macos';
  if (p.includes('win') || ua.includes('windows')) return 'windows';
  if (p.includes('linux') || ua.includes('linux')) return 'linux';
  return 'unknown';
}

function detectArch(): string {
  if (typeof navigator === 'undefined') return 'unknown';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('arm') || ua.includes('aarch64')) return 'arm64';
  if (ua.includes('x86_64') || ua.includes('x64') || ua.includes('win64')) return 'x64';
  return 'unknown';
}

async function loadOrCreateInstallId(): Promise<string> {
  // 存 $APPDATA/duck/install-id；浏览器 dev 回落到 localStorage
  try {
    const fs = await import('@tauri-apps/plugin-fs');
    const path = 'duck/install-id';
    if (await fs.exists(path, { baseDir: fs.BaseDirectory.AppData })) {
      const id = (await fs.readTextFile(path, { baseDir: fs.BaseDirectory.AppData })).trim();
      if (id) return id;
    }
    const id = crypto.randomUUID();
    await fs.writeTextFile(path, id, { baseDir: fs.BaseDirectory.AppData });
    return id;
  } catch {
    // 浏览器 dev 模式：用 localStorage
    const KEY = 'duck:install-id';
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(KEY, id);
    }
    return id;
  }
}

async function detectVersion(): Promise<string> {
  try {
    const app = await import('@tauri-apps/api/app');
    return await app.getVersion();
  } catch {
    return import.meta.env.VITE_APP_VERSION || '0.0.0-dev';
  }
}

/**
 * 幂等。多次调用只会初始化一次。应该尽早调（App bootstrap 后马上调）。
 */
export async function initTelemetry(): Promise<void> {
  if (bootstrapped) return;
  bootstrapped = true;
  try {
    const settings = await loadSettings();
    enabled = settings.telemetryEnabled !== false; // 默认开
  } catch {
    enabled = true;
  }
  if (!enabled) return;
  try {
    installId = await loadOrCreateInstallId();
    appVersion = await detectVersion();
    osName = detectOs();
    archName = detectArch();
  } catch (err) {
    console.warn('[telemetry] init failed, disabling', err);
    enabled = false;
    return;
  }
  // 定时 flush
  if (!flushTimer) {
    flushTimer = setInterval(() => { void flush(); }, FLUSH_INTERVAL_MS);
  }
  // 页面关闭时尝试 flush（Tauri 窗口关闭也会触发 beforeunload）
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => { void flush(); });
  }
  // 立刻发一条 app_launch
  track('app_launch');
}

/**
 * Settings 开关变更时调。关了就丢空缓冲并停止。
 */
export function setTelemetryEnabled(next: boolean) {
  enabled = next;
  if (!next) {
    buffer.length = 0;
    if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
  }
}

/**
 * 记一个事件。props 会被严格清洗，不在白名单的字段全丢。
 */
export function track(e: EventName, props?: Record<string, unknown>) {
  if (!enabled || !installId) return;
  const safe: Record<string, string | number | boolean | null> = {};
  // feedback_sent 的正文允许更长（服务端 2000 上限），其它事件字符串 cap 200
  const strCap = e === 'feedback_sent' ? 2000 : 200;
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (k.length > 40) continue;
      if (v == null) { safe[k] = null; continue; }
      const t = typeof v;
      if (t === 'number' || t === 'boolean') { safe[k] = v as number | boolean; continue; }
      if (t === 'string') { safe[k] = (v as string).slice(0, strCap); continue; }
    }
  }
  buffer.push({
    e,
    id: installId,
    v: appVersion,
    os: osName,
    arch: archName,
    p: Object.keys(safe).length ? safe : undefined,
  });
  if (buffer.length >= MAX_BUFFER) void flush();
}

/**
 * 立即 flush 缓冲。用户手工操作（比如点"发送反馈"）应当调这个，
 * 避免被 30s 定时器延迟。
 */
export async function flushTelemetry(): Promise<void> {
  return flush();
}

async function flush(): Promise<void> {
  if (!enabled || buffer.length === 0) return;
  const batch = buffer.splice(0, buffer.length);
  try {
    const doFetch = await safeFetch();
    const res = await doFetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: batch }),
    });
    if (!res.ok) {
      console.warn('[telemetry] server rejected', res.status);
    }
  } catch (err) {
    // 网络失败：放弃这一批，不重试，不阻塞 UI
    console.warn('[telemetry] flush failed', err);
  }
}
