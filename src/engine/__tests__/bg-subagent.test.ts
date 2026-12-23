/**
 * v0.4-T2: bg-subagent registry 纯函数单测
 *
 * 测 createBgSubagentRecord / getBgSubagent / listBgSubagents /
 *    completeBgSubagent / failBgSubagent / killBgSubagent / checkBgCapacity
 *
 * 不测真 sub-runtime（需要 mock 全 runtime + LLM stream）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createBgSubagentRecord,
  getBgSubagent,
  listBgSubagents,
  deleteBgSubagent,
  countActiveBgSubagents,
  checkBgCapacity,
  completeBgSubagent,
  failBgSubagent,
  killBgSubagent,
  type BgSubagentRecord,
} from '../bg-subagent';

// 假 runtime — 只需 stop 方法
const fakeRuntime = {
  stop: () => {},
} as unknown as Parameters<typeof createBgSubagentRecord>[2];

beforeEach(() => {
  // 清空所有 record（test 互相隔离）
  for (const r of listBgSubagents()) {
    deleteBgSubagent(r.id);
  }
});

describe('v0.4-T2 bg-subagent', () => {
  it('create + get round-trip', () => {
    const rec = createBgSubagentRecord('researcher', '调研 X', fakeRuntime);
    expect(rec.subagentType).toBe('researcher');
    expect(rec.task).toBe('调研 X');
    expect(rec.status).toBe('running');
    expect(rec.id).toMatch(/^subagent-\d+-[a-z0-9]+$/);

    const got = getBgSubagent(rec.id);
    expect(got).toBe(rec);
  });

  it('getBgSubagent 不存在 → undefined', () => {
    expect(getBgSubagent('non-existent')).toBeUndefined();
  });

  it('listBgSubagents 含所有 records', () => {
    const r1 = createBgSubagentRecord('explore', 'A', fakeRuntime);
    const r2 = createBgSubagentRecord('planner', 'B', fakeRuntime);
    const all = listBgSubagents();
    expect(all.length).toBe(2);
    expect(all.map((r) => r.id).sort()).toEqual([r1.id, r2.id].sort());
  });

  it('countActiveBgSubagents 只数 running', () => {
    const r1 = createBgSubagentRecord('a', 't1', fakeRuntime);
    const r2 = createBgSubagentRecord('a', 't2', fakeRuntime);
    const r3 = createBgSubagentRecord('a', 't3', fakeRuntime);
    expect(countActiveBgSubagents()).toBe(3);
    completeBgSubagent(r1.id, 'done');
    expect(countActiveBgSubagents()).toBe(2);
    failBgSubagent(r2.id, 'err');
    expect(countActiveBgSubagents()).toBe(1);
    killBgSubagent(r3.id);
    expect(countActiveBgSubagents()).toBe(0);
  });

  it('checkBgCapacity 在 < 8 个 active 时 ok', () => {
    for (let i = 0; i < 7; i++) createBgSubagentRecord('t', `task${i}`, fakeRuntime);
    expect(checkBgCapacity().ok).toBe(true);
  });

  it('checkBgCapacity 在 8 个 active 时拒绝', () => {
    for (let i = 0; i < 8; i++) createBgSubagentRecord('t', `task${i}`, fakeRuntime);
    const r = checkBgCapacity();
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('上限 8');
  });

  it('checkBgCapacity 完成的 record 不算 active', () => {
    for (let i = 0; i < 8; i++) {
      const rec = createBgSubagentRecord('t', `task${i}`, fakeRuntime);
      if (i < 5) completeBgSubagent(rec.id, 'done');
    }
    expect(checkBgCapacity().ok).toBe(true); // 3 active < 8
  });

  it('completeBgSubagent 设 done + result + clear runtime ref', () => {
    const rec = createBgSubagentRecord('t', 'task', fakeRuntime);
    expect(rec.runtime).toBeDefined();
    completeBgSubagent(rec.id, '结果文本');
    expect(rec.status).toBe('done');
    expect(rec.result).toBe('结果文本');
    expect(rec.durationMs).toBeGreaterThanOrEqual(0);
    expect(rec.runtime).toBeUndefined();
  });

  it('failBgSubagent 设 error + error msg + clear runtime ref', () => {
    const rec = createBgSubagentRecord('t', 'task', fakeRuntime);
    failBgSubagent(rec.id, 'timeout error');
    expect(rec.status).toBe('error');
    expect(rec.error).toBe('timeout error');
    expect(rec.runtime).toBeUndefined();
  });

  it('killBgSubagent 在 running 时调 runtime.stop + 设 killed', () => {
    let stopped = false;
    const trackingRuntime = {
      stop: () => { stopped = true; },
    } as unknown as Parameters<typeof createBgSubagentRecord>[2];
    const rec = createBgSubagentRecord('t', 'task', trackingRuntime);
    const ok = killBgSubagent(rec.id);
    expect(ok).toBe(true);
    expect(stopped).toBe(true);
    expect(rec.status).toBe('killed');
    expect(rec.runtime).toBeUndefined();
  });

  it('killBgSubagent 不存在 → false', () => {
    expect(killBgSubagent('no-such-id')).toBe(false);
  });

  it('killBgSubagent done 的 record 不调 stop（runtime 已 undef）', () => {
    let stopped = false;
    const trackingRuntime = {
      stop: () => { stopped = true; },
    } as unknown as Parameters<typeof createBgSubagentRecord>[2];
    const rec = createBgSubagentRecord('t', 'task', trackingRuntime);
    completeBgSubagent(rec.id, 'done');
    killBgSubagent(rec.id);
    expect(stopped).toBe(false); // 没调
    expect(rec.status).toBe('killed'); // 但状态仍标 killed
  });

  it('record 字段类型一致性', () => {
    const rec: BgSubagentRecord = createBgSubagentRecord('explore', 'task', fakeRuntime);
    expect(typeof rec.id).toBe('string');
    expect(typeof rec.subagentType).toBe('string');
    expect(typeof rec.task).toBe('string');
    expect(typeof rec.startedAtMs).toBe('number');
    expect(['running', 'done', 'error', 'killed']).toContain(rec.status);
  });

  // v0.4-T3: notify parent
  it('notifyParent 在 complete 时被调一次（含 sub id + type + 结果 preview）', () => {
    const notifications: string[] = [];
    const rec = createBgSubagentRecord('researcher', 'task', fakeRuntime, (msg) => notifications.push(msg));
    completeBgSubagent(rec.id, '这是 sub 的最终答复内容很长很长'.repeat(20));
    expect(notifications.length).toBe(1);
    expect(notifications[0]).toContain(rec.id);
    expect(notifications[0]).toContain('researcher');
    expect(notifications[0]).toContain('完成');
    expect(notifications[0]).toContain('read_subagent_status');
    // preview 截到 200 字
    expect(notifications[0].length).toBeLessThan(500);
  });

  it('notifyParent 在 fail 时被调一次（含 error msg）', () => {
    const notifications: string[] = [];
    const rec = createBgSubagentRecord('explore', 'task', fakeRuntime, (msg) => notifications.push(msg));
    failBgSubagent(rec.id, 'LLM timeout');
    expect(notifications.length).toBe(1);
    expect(notifications[0]).toContain('失败');
    expect(notifications[0]).toContain('LLM timeout');
  });

  it('未传 notifyParent → complete/fail 不抛错', () => {
    const rec = createBgSubagentRecord('t', 'task', fakeRuntime);
    expect(() => completeBgSubagent(rec.id, 'done')).not.toThrow();
  });

  it('notifyParent 抛错被吞 + 不影响 record 状态更新', () => {
    const rec = createBgSubagentRecord('t', 'task', fakeRuntime, () => { throw new Error('boom'); });
    expect(() => completeBgSubagent(rec.id, 'done')).not.toThrow();
    expect(rec.status).toBe('done');
    expect(rec.result).toBe('done');
  });

  it('killBgSubagent 不调 notifyParent（仅 complete/fail 通知）', () => {
    const notifications: string[] = [];
    const rec = createBgSubagentRecord('t', 'task', fakeRuntime, (msg) => notifications.push(msg));
    killBgSubagent(rec.id);
    expect(notifications.length).toBe(0); // killed 不 notify（kill 是 user/agent 主动行为，他们已知）
  });
});
