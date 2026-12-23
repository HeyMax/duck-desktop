/**
 * v0.4-T2: 后台 sub-agent registry
 *
 * 配合 spawn_subagent 的 run_in_background: true 模式 — 立即返回 subId 不 await。
 * sub 在后台跑，结果存到这里；后续 agent / user 用 read_subagent_status /
 * kill_subagent / list_subagents 查询。
 *
 * 模块级 Map<subId, BgSubagentRecord>；最多 8 个并发 bg sub 防爆。
 * 完成后 record 保留供后续读 result，但不自动清理（v0.4.1 加 TTL）。
 */

import type { DuckRuntime } from './runtime';

export interface BgSubagentRecord {
  id: string;
  subagentType: string;
  task: string;
  startedAtMs: number;
  status: 'running' | 'done' | 'error' | 'killed';
  result?: string;
  error?: string;
  durationMs?: number;
  /** runtime ref 给 kill 用；done/error/killed 后置 undefined 释放引用 */
  runtime?: DuckRuntime;
  /**
   * v0.4-T3：parent runtime ref + notify callback。
   * sub 完成/失败时调 parent.pushHint(...) 让 parent 下轮 iteration 看到 notification。
   * 用 callback 形式避免 import 循环 + 解耦（parent 不必是 DuckRuntime 类型，只要有 pushHint 方法）。
   */
  notifyParent?: (message: string) => void;
}

const MAX_BG_SUBAGENTS = 8;

const records = new Map<string, BgSubagentRecord>();

export function createBgSubagentRecord(
  subagentType: string,
  task: string,
  runtime: DuckRuntime,
  notifyParent?: (message: string) => void,
): BgSubagentRecord {
  const id = `subagent-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const record: BgSubagentRecord = {
    id,
    subagentType,
    task,
    startedAtMs: Date.now(),
    status: 'running',
    runtime,
    notifyParent,
  };
  records.set(id, record);
  return record;
}

export function getBgSubagent(id: string): BgSubagentRecord | undefined {
  return records.get(id);
}

export function listBgSubagents(): BgSubagentRecord[] {
  return [...records.values()];
}

export function deleteBgSubagent(id: string): boolean {
  return records.delete(id);
}

export function countActiveBgSubagents(): number {
  let active = 0;
  for (const r of records.values()) {
    if (r.status === 'running') active += 1;
  }
  return active;
}

export function checkBgCapacity(): { ok: boolean; reason?: string } {
  const active = countActiveBgSubagents();
  if (active >= MAX_BG_SUBAGENTS) {
    return { ok: false, reason: `后台 sub-agent 已到上限 ${MAX_BG_SUBAGENTS}，先 kill / 等其完成` };
  }
  return { ok: true };
}

/** sub 完成后调；标 done + record result + 清 runtime ref + 通知 parent */
export function completeBgSubagent(id: string, result: string): void {
  const r = records.get(id);
  if (!r) return;
  r.status = 'done';
  r.result = result;
  r.durationMs = Date.now() - r.startedAtMs;
  r.runtime = undefined;
  // v0.4-T3: 通知 parent
  if (r.notifyParent) {
    try {
      const preview = result.length > 200 ? result.slice(0, 200) + '…' : result;
      r.notifyParent(
        `[bg sub-agent ${r.id} (${r.subagentType}) 完成 ${r.durationMs}ms] ${preview}`
        + `\n用 read_subagent_status("${r.id}") 看完整结果。`,
      );
    } catch (err) {
      console.warn('[bg-subagent] notifyParent on complete failed:', err);
    }
  }
}

export function failBgSubagent(id: string, err: string): void {
  const r = records.get(id);
  if (!r) return;
  r.status = 'error';
  r.error = err;
  r.durationMs = Date.now() - r.startedAtMs;
  r.runtime = undefined;
  // v0.4-T3: 通知 parent error
  if (r.notifyParent) {
    try {
      r.notifyParent(
        `[bg sub-agent ${r.id} (${r.subagentType}) 失败 ${r.durationMs}ms] ${err.slice(0, 200)}`
        + `\n用 read_subagent_status("${r.id}") 看错误详情。`,
      );
    } catch (cbErr) {
      console.warn('[bg-subagent] notifyParent on fail failed:', cbErr);
    }
  }
}

export function killBgSubagent(id: string): boolean {
  const r = records.get(id);
  if (!r) return false;
  if (r.status === 'running' && r.runtime) {
    r.runtime.stop();
  }
  r.status = 'killed';
  r.durationMs = Date.now() - r.startedAtMs;
  r.runtime = undefined;
  return true;
}
