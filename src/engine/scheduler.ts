/**
 * v0.4 I: ScheduleWakeup — autonomous 定时唤醒
 *
 * 对标 Claude Code ScheduleWakeup。让 agent 能 schedule 自己将来某时刻给某 employee
 * 发一条 user message 触发唤醒。用例：
 *   1. "30 分钟后提醒做 X" → schedule once
 *   2. "每天早 9 点报告" → schedule recurring
 *   3. 等外部异步完成（部署 / CI）→ 30s 后唤醒自己继续 check
 *
 * 存储：.duck/schedules.json 单文件 JSON。
 *
 * 触发：App.tsx 每 30s 轮询 findDue → 找到匹配 employee 的 cached runtime →
 * runtime.send(prompt)。如果 employee runtime 不在缓存（用户未切到过），fire 跳过
 * + warning（v0.4.1+ 加 warm-spawn dormant runtime）。
 */
import { storageBackend } from './storage';
import { parseCron, nextFireAt } from './cron';

const SCHEDULES_FILE = '.duck/schedules.json';
const MAX_SCHEDULES = 200;
const MIN_RECURRENCE_MS = 60_000; // 1 分钟，防 spam

export interface ScheduledWakeup {
  id: string;
  /** 哪个 employee 处理 */
  employeeId: string;
  /** 触发时发送的 user message */
  prompt: string;
  /** 下次 fire 的绝对 ms timestamp */
  fireAt: number;
  /**
   * 可选；填了表示重复。
   * - `{ everyMs }` simple 周期（v0.4-I 原版），最小 60_000 ms（< 60s 自动 clamp）
   * - `{ cron }` v0.4-J cron 字符串（5-field crontab，"0 9 * * 1-5"）
   * 两种字段只能填一种。
   */
  recurrence?: { everyMs: number } | { cron: string } | null;
  /** UI 列表里给用户看的简短描述 */
  description?: string;
  /** 用户可暂时禁用不删 */
  enabled: boolean;
  /** 创建时 ms */
  createdAt: number;
  /** 最近一次 fire 的 ms（用于排查 / UI 展示） */
  lastFiredAt?: number;
  /** 最近一次 fire 报的错（如 employee 不存在 / runtime 未缓存） */
  lastError?: string;
}

export async function loadSchedules(): Promise<ScheduledWakeup[]> {
  try {
    const raw = await storageBackend.readFile(SCHEDULES_FILE);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((s): s is ScheduledWakeup =>
      !!s && typeof s.id === 'string' && typeof s.employeeId === 'string'
      && typeof s.prompt === 'string' && typeof s.fireAt === 'number'
    );
  } catch {
    return [];
  }
}

export async function saveSchedules(list: ScheduledWakeup[]): Promise<void> {
  await storageBackend.writeFile(SCHEDULES_FILE, JSON.stringify(list.slice(0, MAX_SCHEDULES), null, 2));
}

export async function addSchedule(
  input: Omit<ScheduledWakeup, 'id' | 'createdAt' | 'enabled'>,
): Promise<ScheduledWakeup> {
  const list = await loadSchedules();
  const sched: ScheduledWakeup = {
    ...input,
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    enabled: true,
    recurrence: normalizeRecurrence(input.recurrence),
  };
  list.push(sched);
  await saveSchedules(list);
  return sched;
}

/**
 * 规范化 recurrence：
 * - everyMs clamp 到最小 60s
 * - cron 字符串验证（解析失败抛错）
 * - null/undefined → null
 */
function normalizeRecurrence(
  r: ScheduledWakeup['recurrence'] | undefined,
): ScheduledWakeup['recurrence'] {
  if (!r) return null;
  if ('everyMs' in r) {
    return { everyMs: Math.max(MIN_RECURRENCE_MS, r.everyMs) };
  }
  if ('cron' in r) {
    parseCron(r.cron); // 解析失败抛 — 让调用方知道 cron 字符串非法
    return { cron: r.cron };
  }
  return null;
}

export async function deleteSchedule(id: string): Promise<boolean> {
  const list = await loadSchedules();
  const next = list.filter((s) => s.id !== id);
  if (next.length === list.length) return false;
  await saveSchedules(next);
  return true;
}

export async function updateSchedule(
  id: string,
  patch: Partial<Pick<ScheduledWakeup, 'enabled' | 'prompt' | 'fireAt' | 'recurrence' | 'description'>>,
): Promise<ScheduledWakeup | null> {
  const list = await loadSchedules();
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  const recurrence = patch.recurrence === undefined
    ? list[idx].recurrence
    : normalizeRecurrence(patch.recurrence);
  const next: ScheduledWakeup = {
    ...list[idx],
    ...patch,
    recurrence,
  };
  list[idx] = next;
  await saveSchedules(list);
  return next;
}

/**
 * Pure：在给定 now 下，把列表分成 due（enabled 且 fireAt ≤ now）和 rest。
 */
export function findDue(
  list: ScheduledWakeup[],
  now: number = Date.now(),
): { due: ScheduledWakeup[]; rest: ScheduledWakeup[] } {
  const due: ScheduledWakeup[] = [];
  const rest: ScheduledWakeup[] = [];
  for (const s of list) {
    if (s.enabled && s.fireAt <= now) {
      due.push(s);
    } else {
      rest.push(s);
    }
  }
  return { due, rest };
}

/**
 * Pure：fire 后计算下一状态。
 * - 一次性（无 recurrence）→ null（调用方删除）
 * - 重复 → 新对象 fireAt += everyMs，lastFiredAt = now
 *
 * 注：fireAt 直接 += everyMs（不是 now + everyMs），保持节奏稳定不漂。
 * 如果 fire 拖后（poll interval 跑慢了），新 fireAt 仍是原节奏的下一个点。
 * 但若 due 累积超过 1 个周期（everyMs），fireAt 可能仍小于 now，下轮立刻再 fire —
 * 这也合理：补 fire 让 user 看到任务有运行过。
 */
export function advanceAfterFire(
  s: ScheduledWakeup,
  now: number = Date.now(),
): ScheduledWakeup | null {
  if (!s.recurrence) return null;

  // v0.4-J cron 优先：用 cron 算 next fireAt（从 now 起，无解则 null 删除）
  if ('cron' in s.recurrence && s.recurrence.cron) {
    try {
      const expr = parseCron(s.recurrence.cron);
      const next = nextFireAt(expr, now);
      if (next === null) return null; // cron 无解（如 2/30 不存在）→ 一次性化删除
      return { ...s, fireAt: next, lastFiredAt: now };
    } catch {
      // cron 字符串非法 → 当一次性删除
      return null;
    }
  }

  // everyMs simple 周期（v0.4-I 原版）
  if ('everyMs' in s.recurrence && s.recurrence.everyMs > 0) {
    const everyMs = Math.max(MIN_RECURRENCE_MS, s.recurrence.everyMs);
    return {
      ...s,
      fireAt: s.fireAt + everyMs,
      lastFiredAt: now,
    };
  }

  return null;
}

/**
 * Pure：处理一次完整轮询周期。给定 list + now → 返回 (要 fire 的 schedule 列表,
 * 持久化的新列表)。fire 行为由调用方做（注入 user message）。
 *
 * 这个函数把所有 due 项收集，advance 重复项 fireAt，丢一次性项，剩下 rest 不变。
 */
export function processTick(
  list: ScheduledWakeup[],
  now: number = Date.now(),
): { fireList: ScheduledWakeup[]; nextList: ScheduledWakeup[] } {
  const { due, rest } = findDue(list, now);
  if (due.length === 0) return { fireList: [], nextList: list };
  const advanced: ScheduledWakeup[] = [];
  for (const s of due) {
    const next = advanceAfterFire(s, now);
    if (next) advanced.push(next);
  }
  return { fireList: due, nextList: [...rest, ...advanced] };
}
