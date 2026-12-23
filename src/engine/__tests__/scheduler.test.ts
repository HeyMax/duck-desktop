/**
 * v0.4 I: scheduler 纯函数单测（findDue / advanceAfterFire / processTick）。
 *
 * 不测持久化（loadSchedules / saveSchedules / addSchedule）— 需 mock storage，复杂
 * 度高，留给 dogfood。pure 逻辑覆盖核心节奏 + 边界。
 */
import { describe, it, expect } from 'vitest';
import {
  findDue,
  advanceAfterFire,
  processTick,
  type ScheduledWakeup,
} from '../scheduler';

const NOW = 1_800_000_000_000; // 2027 某时刻

function mkSched(overrides: Partial<ScheduledWakeup> = {}): ScheduledWakeup {
  return {
    id: overrides.id || `s-${Math.random()}`,
    employeeId: overrides.employeeId || 'emp-1',
    prompt: overrides.prompt || 'wake up',
    fireAt: overrides.fireAt ?? NOW + 60_000,
    recurrence: overrides.recurrence ?? null,
    description: overrides.description,
    enabled: overrides.enabled ?? true,
    createdAt: overrides.createdAt ?? NOW - 1000,
    lastFiredAt: overrides.lastFiredAt,
    lastError: overrides.lastError,
  };
}

describe('v0.4 I scheduler.findDue', () => {
  it('空 list → 空 due + 空 rest', () => {
    const r = findDue([], NOW);
    expect(r.due).toEqual([]);
    expect(r.rest).toEqual([]);
  });

  it('未来 fireAt → rest', () => {
    const s = mkSched({ fireAt: NOW + 60_000 });
    const r = findDue([s], NOW);
    expect(r.due).toEqual([]);
    expect(r.rest).toEqual([s]);
  });

  it('过去 fireAt + enabled → due', () => {
    const s = mkSched({ fireAt: NOW - 1000 });
    const r = findDue([s], NOW);
    expect(r.due).toEqual([s]);
    expect(r.rest).toEqual([]);
  });

  it('过去 fireAt 但 disabled → rest（不 fire）', () => {
    const s = mkSched({ fireAt: NOW - 1000, enabled: false });
    const r = findDue([s], NOW);
    expect(r.due).toEqual([]);
    expect(r.rest).toEqual([s]);
  });

  it('fireAt === now → due（边界 inclusive）', () => {
    const s = mkSched({ fireAt: NOW });
    const r = findDue([s], NOW);
    expect(r.due).toEqual([s]);
  });

  it('混合 → 正确分类', () => {
    const past = mkSched({ id: 'past', fireAt: NOW - 1000 });
    const future = mkSched({ id: 'future', fireAt: NOW + 1000 });
    const disabled = mkSched({ id: 'disabled', fireAt: NOW - 1000, enabled: false });
    const r = findDue([past, future, disabled], NOW);
    expect(r.due.map((s) => s.id)).toEqual(['past']);
    expect(r.rest.map((s) => s.id).sort()).toEqual(['disabled', 'future']);
  });
});

describe('v0.4 I scheduler.advanceAfterFire', () => {
  it('一次性（无 recurrence）→ null', () => {
    const s = mkSched({ recurrence: null });
    expect(advanceAfterFire(s, NOW)).toBe(null);
  });

  it('一次性（undefined recurrence）→ null', () => {
    const s = mkSched({ recurrence: undefined });
    expect(advanceAfterFire(s, NOW)).toBe(null);
  });

  it('一次性（recurrence.everyMs ≤ 0）→ null', () => {
    const s = mkSched({ recurrence: { everyMs: 0 } });
    expect(advanceAfterFire(s, NOW)).toBe(null);
  });

  it('重复 → fireAt += everyMs（保持节奏不漂）', () => {
    const s = mkSched({ fireAt: NOW, recurrence: { everyMs: 60_000 } });
    const next = advanceAfterFire(s, NOW);
    expect(next).not.toBe(null);
    expect(next!.fireAt).toBe(NOW + 60_000);
    expect(next!.lastFiredAt).toBe(NOW);
  });

  it('重复 + 周期 < 60s → clamp 到 60_000', () => {
    const s = mkSched({ fireAt: NOW, recurrence: { everyMs: 1000 } });
    const next = advanceAfterFire(s, NOW);
    expect(next!.fireAt).toBe(NOW + 60_000);
  });

  it('重复 + 大周期 → 按原 everyMs', () => {
    const s = mkSched({ fireAt: NOW, recurrence: { everyMs: 86_400_000 } }); // 1 day
    const next = advanceAfterFire(s, NOW);
    expect(next!.fireAt).toBe(NOW + 86_400_000);
  });

  it('lastFiredAt 准确反映 now', () => {
    const customNow = NOW + 12345;
    const s = mkSched({ fireAt: NOW, recurrence: { everyMs: 60_000 } });
    const next = advanceAfterFire(s, customNow);
    expect(next!.lastFiredAt).toBe(customNow);
  });
});

describe('v0.4 I scheduler.processTick', () => {
  it('空 list → 空 fireList + 原 list', () => {
    const r = processTick([], NOW);
    expect(r.fireList).toEqual([]);
    expect(r.nextList).toEqual([]);
  });

  it('无 due → 空 fireList + 原 list 不变', () => {
    const list = [mkSched({ fireAt: NOW + 1000 })];
    const r = processTick(list, NOW);
    expect(r.fireList).toEqual([]);
    expect(r.nextList).toEqual(list);
  });

  it('一次性 due → fire 后从 nextList 移除', () => {
    const due = mkSched({ id: 'once', fireAt: NOW - 1, recurrence: null });
    const future = mkSched({ id: 'future', fireAt: NOW + 60_000 });
    const r = processTick([due, future], NOW);
    expect(r.fireList.map((s) => s.id)).toEqual(['once']);
    expect(r.nextList.map((s) => s.id)).toEqual(['future']);
  });

  it('重复 due → fire 后留在 nextList，fireAt 前进', () => {
    const recurring = mkSched({
      id: 'rec',
      fireAt: NOW - 1,
      recurrence: { everyMs: 60_000 },
    });
    const r = processTick([recurring], NOW);
    expect(r.fireList.map((s) => s.id)).toEqual(['rec']);
    expect(r.nextList.length).toBe(1);
    expect(r.nextList[0].fireAt).toBe(NOW - 1 + 60_000);
    expect(r.nextList[0].lastFiredAt).toBe(NOW);
  });

  it('混合 due + future → 正确处理', () => {
    const onceDue = mkSched({ id: 'once', fireAt: NOW - 100 });
    const recDue = mkSched({ id: 'rec', fireAt: NOW - 50, recurrence: { everyMs: 60_000 } });
    const future = mkSched({ id: 'future', fireAt: NOW + 1000 });
    const disabled = mkSched({ id: 'disabled', fireAt: NOW - 200, enabled: false });
    const r = processTick([onceDue, recDue, future, disabled], NOW);
    expect(r.fireList.map((s) => s.id).sort()).toEqual(['once', 'rec']);
    expect(r.nextList.map((s) => s.id).sort()).toEqual(['disabled', 'future', 'rec']);
  });

  it('多次 tick 节奏稳定（每分钟一次跑 3 次）', () => {
    let list: ScheduledWakeup[] = [
      mkSched({ id: 'r', fireAt: NOW, recurrence: { everyMs: 60_000 } }),
    ];
    const fired: number[] = [];
    let now = NOW;
    for (let i = 0; i < 3; i++) {
      const r = processTick(list, now);
      r.fireList.forEach(() => fired.push(now));
      list = r.nextList;
      now += 60_000;
    }
    expect(fired.length).toBe(3);
    // fireAt 节奏：第 3 次跑完后 nextList[0].fireAt = NOW + 3 * 60_000
    expect(list[0].fireAt).toBe(NOW + 3 * 60_000);
  });
});
