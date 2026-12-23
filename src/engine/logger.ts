/**
 * Duck persistent logger
 *
 * Writes structured JSONL logs to $APPDATA/duck/logs/<employeeId>/<date>.jsonl
 * Each line is a JSON object with { ts, level, tag, msg, data? }
 *
 * In browser dev mode, falls back to console-only (no file persistence).
 */

const LOG_DIR = 'duck/logs';
const MAX_DATA_LEN = 5000;
const MAX_LOG_DAYS = 7; // auto-delete logs older than 7 days

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

interface LogEntry {
  ts: string;
  level: LogLevel;
  tag: string;
  msg: string;
  data?: unknown;
}

let currentEmployeeId = '';
let writeQueue: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let isTauri: boolean | null = null;

function checkTauri(): boolean {
  if (isTauri === null) {
    isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  }
  return isTauri;
}

function truncate(val: unknown): unknown {
  if (typeof val === 'string' && val.length > MAX_DATA_LEN) {
    return val.slice(0, MAX_DATA_LEN) + `...(truncated, ${val.length} total)`;
  }
  if (typeof val === 'object' && val !== null) {
    const s = JSON.stringify(val);
    if (s.length > MAX_DATA_LEN) {
      // 之前简单截 stringify 后 + '"}' 想 parse 回 object 是错的：截在 value
      // 中间会留半截字符串，'"}' 救不回来，反而抛 SyntaxError 冒到 UI 红框。
      // 改为返回字符串占位，保留长度信息供调试。
      return `[object truncated, ${s.length} chars total]`;
    }
  }
  return val;
}

function formatEntry(entry: LogEntry): string {
  return JSON.stringify(entry);
}

async function flushToFile() {
  if (!checkTauri() || writeQueue.length === 0) return;

  const lines = writeQueue.splice(0);
  const content = lines.join('\n') + '\n';

  try {
    const fs = await import('@tauri-apps/plugin-fs');
    const date = new Date().toISOString().slice(0, 10);
    const dir = currentEmployeeId
      ? `${LOG_DIR}/${currentEmployeeId}`
      : `${LOG_DIR}/_global`;
    const filePath = `${dir}/${date}.jsonl`;

    await fs.mkdir(dir, { baseDir: fs.BaseDirectory.AppData, recursive: true });
    await fs.writeTextFile(filePath, content, {
      baseDir: fs.BaseDirectory.AppData,
      append: true,
    });
  } catch {
    // file write failed — logs stay in console only
  }
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushToFile();
  }, 1000);
}

function log(level: LogLevel, tag: string, msg: string, data?: unknown) {
  const entry: LogEntry = {
    ts: new Date().toISOString(),
    level,
    tag,
    msg,
  };
  if (data !== undefined) {
    entry.data = truncate(data);
  }

  // Always console
  const consoleFn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  consoleFn(`[${tag}] ${msg}`, data !== undefined ? data : '');

  // Queue for file persistence
  if (checkTauri()) {
    writeQueue.push(formatEntry(entry));
    scheduleFlush();
  }
}

// ─── Public API ──────────────────────────────────────────

export function setLogEmployee(employeeId: string) {
  currentEmployeeId = employeeId;
}

export const logger = {
  debug: (tag: string, msg: string, data?: unknown) => log('debug', tag, msg, data),
  info: (tag: string, msg: string, data?: unknown) => log('info', tag, msg, data),
  warn: (tag: string, msg: string, data?: unknown) => log('warn', tag, msg, data),
  error: (tag: string, msg: string, data?: unknown) => log('error', tag, msg, data),

  /** Force flush pending logs to disk (call on app exit or after important events) */
  flush: () => flushToFile(),
};

/** Clean up old log files (call on app startup) */
export async function pruneOldLogs() {
  if (!checkTauri()) return;
  try {
    const fs = await import('@tauri-apps/plugin-fs');
    const cutoff = new Date(Date.now() - MAX_LOG_DAYS * 86400000).toISOString().slice(0, 10);

    const walkDir = async (dir: string) => {
      try {
        const entries = await fs.readDir(dir, { baseDir: fs.BaseDirectory.AppData });
        for (const entry of entries) {
          const fullPath = `${dir}/${entry.name}`;
          if (entry.isDirectory) {
            await walkDir(fullPath);
          } else if (entry.name.endsWith('.jsonl')) {
            const dateMatch = entry.name.match(/^(\d{4}-\d{2}-\d{2})/);
            if (dateMatch && dateMatch[1] < cutoff) {
              await fs.remove(fullPath, { baseDir: fs.BaseDirectory.AppData });
            }
          }
        }
      } catch {
        // directory might not exist
      }
    };

    await walkDir(LOG_DIR);
  } catch {
    // pruning is best-effort
  }
}
