/**
 * v0.3.0 task #25 渐进解锁机制单测。
 *
 * 覆盖状态转移：
 *   - 初次（无记录）→ mode 'confirm'
 *   - runCount ×3 + 0 cancel → mode 'silent'
 *   - 任何 cancel → mode 立即 'confirm'（信任只降不瞬升）
 *   - cancel 后再 runCount ×3 → 仍 'confirm'（cancelCount>0 是 sticky）
 *   - 持久化 save→load 回环
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// In-memory storage mock
const memoryStore: Record<string, string> = {};

vi.mock('../storage', () => ({
  loadSkillPreferencesRaw: vi.fn(async (empId: string) => memoryStore[empId] ?? null),
  saveSkillPreferencesRaw: vi.fn(async (empId: string, content: string) => {
    memoryStore[empId] = content;
  }),
}));

import {
  deriveMode,
  DEFAULT_PREFERENCE,
  RUN_COUNT_FOR_AUTO_SILENT,
  recordSkillRun,
  recordSkillRejection,
  getSkillMode,
  loadSkillPreferences,
} from '../skill-preferences';

describe('v0.3.0 deriveMode 决策', () => {
  it('全 0 → confirm', () => {
    expect(deriveMode({ runCount: 0, cancelCount: 0, lastRunAt: 0, mode: 'confirm' })).toBe('confirm');
  });

  it('runCount 1/2 → 仍 confirm（未达阈值）', () => {
    expect(deriveMode({ runCount: 1, cancelCount: 0, lastRunAt: 0, mode: 'confirm' })).toBe('confirm');
    expect(deriveMode({ runCount: 2, cancelCount: 0, lastRunAt: 0, mode: 'confirm' })).toBe('confirm');
  });

  it('runCount = 阈值 + 0 cancel → silent', () => {
    expect(deriveMode({ runCount: RUN_COUNT_FOR_AUTO_SILENT, cancelCount: 0, lastRunAt: 0, mode: 'confirm' })).toBe('silent');
  });

  it('runCount > 阈值 但有 cancel → 仍 confirm（信任只降不瞬升）', () => {
    expect(deriveMode({ runCount: 100, cancelCount: 1, lastRunAt: 0, mode: 'silent' })).toBe('confirm');
  });

  it('RUN_COUNT_FOR_AUTO_SILENT 是 3', () => {
    expect(RUN_COUNT_FOR_AUTO_SILENT).toBe(3);
  });

  it('DEFAULT_PREFERENCE 安全默认（confirm + 全 0）', () => {
    expect(DEFAULT_PREFERENCE.mode).toBe('confirm');
    expect(DEFAULT_PREFERENCE.runCount).toBe(0);
    expect(DEFAULT_PREFERENCE.cancelCount).toBe(0);
  });
});

describe('v0.3.0 recordSkillRun → 渐进升 silent', () => {
  beforeEach(() => {
    // 清空 memory store
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
  });

  it('未记录 → getSkillMode 返回 confirm', async () => {
    expect(await getSkillMode('emp1', 'tour')).toBe('confirm');
  });

  it('recordSkillRun ×3 触发升 silent', async () => {
    await recordSkillRun('emp1', 'tour');
    expect(await getSkillMode('emp1', 'tour')).toBe('confirm');
    await recordSkillRun('emp1', 'tour');
    expect(await getSkillMode('emp1', 'tour')).toBe('confirm');
    const pref = await recordSkillRun('emp1', 'tour'); // 3rd
    expect(pref.runCount).toBe(3);
    expect(pref.mode).toBe('silent');
    expect(await getSkillMode('emp1', 'tour')).toBe('silent');
  });

  it('lastRunAt 每次 run 都更新', async () => {
    const before = Date.now();
    const pref = await recordSkillRun('emp1', 'tour');
    expect(pref.lastRunAt).toBeGreaterThanOrEqual(before);
  });

  it('不同 employee / 不同 slug 互不影响', async () => {
    await recordSkillRun('emp1', 'tour');
    await recordSkillRun('emp1', 'tour');
    await recordSkillRun('emp1', 'tour');
    expect(await getSkillMode('emp1', 'tour')).toBe('silent');
    expect(await getSkillMode('emp1', 'troubleshoot')).toBe('confirm'); // 不同 slug
    expect(await getSkillMode('emp2', 'tour')).toBe('confirm'); // 不同 emp
  });
});

describe('v0.3.0 recordSkillRejection → 立即降回 confirm', () => {
  beforeEach(() => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
  });

  it('silent 模式被 reject 一次 → 立即降回 confirm', async () => {
    // 先升到 silent
    await recordSkillRun('emp1', 'tour');
    await recordSkillRun('emp1', 'tour');
    await recordSkillRun('emp1', 'tour');
    expect(await getSkillMode('emp1', 'tour')).toBe('silent');
    // reject
    const pref = await recordSkillRejection('emp1', 'tour');
    expect(pref.cancelCount).toBe(1);
    expect(pref.mode).toBe('confirm');
    expect(await getSkillMode('emp1', 'tour')).toBe('confirm');
  });

  it('reject 后即使再 runCount ×3 也不升 silent（cancelCount sticky）', async () => {
    await recordSkillRejection('emp1', 'tour');
    expect(await getSkillMode('emp1', 'tour')).toBe('confirm');
    await recordSkillRun('emp1', 'tour');
    await recordSkillRun('emp1', 'tour');
    await recordSkillRun('emp1', 'tour');
    // 仍 confirm（cancelCount > 0 永久 sticky）
    expect(await getSkillMode('emp1', 'tour')).toBe('confirm');
  });

  it('reject 多次 cancelCount 累计', async () => {
    await recordSkillRejection('emp1', 'tour');
    await recordSkillRejection('emp1', 'tour');
    const pref = await recordSkillRejection('emp1', 'tour');
    expect(pref.cancelCount).toBe(3);
  });
});

describe('v0.3.0 持久化', () => {
  beforeEach(() => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k];
  });

  it('save→load 回环数据不丢', async () => {
    await recordSkillRun('emp1', 'tour');
    await recordSkillRun('emp1', 'tour');
    await recordSkillRejection('emp1', 'tour');
    const prefs = await loadSkillPreferences('emp1');
    expect(prefs.tour.runCount).toBe(2);
    expect(prefs.tour.cancelCount).toBe(1);
    expect(prefs.tour.mode).toBe('confirm');
  });

  it('无数据返回空对象', async () => {
    expect(await loadSkillPreferences('never-existed')).toEqual({});
  });

  it('损坏 JSON 返回空对象（不 crash）', async () => {
    memoryStore['emp-corrupt'] = '{invalid json';
    expect(await loadSkillPreferences('emp-corrupt')).toEqual({});
  });
});
