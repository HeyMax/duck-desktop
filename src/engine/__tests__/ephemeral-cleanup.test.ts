/**
 * 临时 runtime 落盘清理（v0.4 起已知 leak 的修复）
 *
 * 真实用户数据里实测到的堆积：history/todos/memory/memdir 下的
 * ephemeral-* / critic-*（+ workflow 的 wf-ephemeral-*）孤儿文件。
 * 覆盖：
 *   - sweepEphemeralData 清掉三类前缀的文件 + memdir 子目录，不碰真实员工
 *   - cleanupEphemeralEmployeeData 按 id 清（含 {id}__{conv} 变体）
 *   - 非 ephemeral 前缀 id 直接拒绝（防误删真实员工）
 *
 * 走 localStorage backend（测试环境无 Tauri），文件语义由 backend 抽象保证。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// 本环境 happy-dom 的 localStorage 缺 setItem/clear（近乎不可用），stub 一个真的。
// 用 Proxy 让数据 key 成为可枚举 own property —— storage 的 localBackend.listFiles
// 靠 Object.keys(localStorage) 列文件，普通对象 stub 会把方法名当文件名。
function makeLocalStorageStub() {
  const store = new Map<string, string>();
  const methods: Record<string, unknown> = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  return new Proxy({} as Storage, {
    get: (_, prop: string) => methods[prop] ?? store.get(prop),
    ownKeys: () => [...store.keys()],
    getOwnPropertyDescriptor: (_, prop: string) =>
      store.has(prop) ? { enumerable: true, configurable: true, value: store.get(prop) } : undefined,
  });
}
vi.stubGlobal('localStorage', makeLocalStorageStub());

import {
  storageBackend,
  sweepEphemeralData,
  cleanupEphemeralEmployeeData,
  isEphemeralEmployeeId,
} from '../storage';

const write = (path: string) => storageBackend.writeFile(path, '{}');
const exists = async (path: string) => (await storageBackend.readFile(path)) !== null;

beforeEach(() => {
  localStorage.clear();
});

describe('isEphemeralEmployeeId', () => {
  it('识别三类前缀，拒绝真实 id', () => {
    expect(isEphemeralEmployeeId('ephemeral-123-ab')).toBe(true);
    expect(isEphemeralEmployeeId('critic-123-ab')).toBe(true);
    expect(isEphemeralEmployeeId('wf-ephemeral-123-ab')).toBe(true);
    expect(isEphemeralEmployeeId('64189fdd-real-employee')).toBe(false);
    expect(isEphemeralEmployeeId('')).toBe(false);
  });
});

describe('sweepEphemeralData', () => {
  it('清三类前缀文件 + memdir 目录，真实员工数据不动', async () => {
    await write('.duck/history/ephemeral-1-aa.json');
    await write('.duck/history/critic-2-bb.json');
    await write('.duck/todos/wf-ephemeral-3-cc.json');
    await write('.duck/memory/critic-2-bb.json');
    await write('.duck/memdir/critic-2-bb/MEMORY.md');
    await write('.duck/memdir/critic-2-bb/user_x.md');
    // 真实员工的同目录文件
    await write('.duck/history/real-emp.json');
    await write('.duck/memdir/real-emp/MEMORY.md');

    const n = await sweepEphemeralData();
    expect(n).toBeGreaterThanOrEqual(5);

    expect(await exists('.duck/history/ephemeral-1-aa.json')).toBe(false);
    expect(await exists('.duck/history/critic-2-bb.json')).toBe(false);
    expect(await exists('.duck/todos/wf-ephemeral-3-cc.json')).toBe(false);
    expect(await exists('.duck/memory/critic-2-bb.json')).toBe(false);
    expect(await exists('.duck/memdir/critic-2-bb/MEMORY.md')).toBe(false);
    // 真实员工不受影响
    expect(await exists('.duck/history/real-emp.json')).toBe(true);
    expect(await exists('.duck/memdir/real-emp/MEMORY.md')).toBe(true);
  });

  it('空盘时返回 0 不报错', async () => {
    expect(await sweepEphemeralData()).toBe(0);
  });
});

describe('cleanupEphemeralEmployeeData', () => {
  it('按 id 清所有目录（含会话变体文件）', async () => {
    const id = 'ephemeral-9-zz';
    await write(`.duck/history/${id}.json`);
    await write(`.duck/history/${id}__conv1.json`);
    await write(`.duck/todos/${id}.json`);
    await write(`.duck/goals/${id}.json`);
    await write(`.duck/memdir/${id}/MEMORY.md`);
    // 另一个 ephemeral 不在本次清理范围
    await write('.duck/history/ephemeral-8-yy.json');

    await cleanupEphemeralEmployeeData(id);

    expect(await exists(`.duck/history/${id}.json`)).toBe(false);
    expect(await exists(`.duck/history/${id}__conv1.json`)).toBe(false);
    expect(await exists(`.duck/todos/${id}.json`)).toBe(false);
    expect(await exists(`.duck/goals/${id}.json`)).toBe(false);
    expect(await exists(`.duck/memdir/${id}/MEMORY.md`)).toBe(false);
    expect(await exists('.duck/history/ephemeral-8-yy.json')).toBe(true);
  });

  it('非 ephemeral 前缀 id 拒绝执行（防误删真实员工）', async () => {
    await write('.duck/history/real-emp.json');
    await cleanupEphemeralEmployeeData('real-emp');
    expect(await exists('.duck/history/real-emp.json')).toBe(true);
  });
});
