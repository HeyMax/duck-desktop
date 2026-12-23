/**
 * v0.5-γ Dynamic Workflows 单测（聚焦 pure 逻辑：Semaphore + presets）
 *
 * executeWorkflow 端到端调真 DuckRuntime + LLM stream，留给 dogfood + agent 触发实测。
 * 本测试覆盖：
 *   - Semaphore 并发控制 (acquire/release / FIFO / over-limit 排队)
 *   - WF_SUBAGENT_PRESETS 5 类型存在 + 模式正确
 */
import { describe, it, expect } from 'vitest';
import { Semaphore, WF_SUBAGENT_PRESETS, executeWorkflow } from '../workflow';
import type { Role, Employee, LLMConfig } from '../types';

describe('v0.5-γ Semaphore', () => {
  it('initial 容量内立即 acquire', async () => {
    const s = new Semaphore(3);
    await s.acquire();
    await s.acquire();
    await s.acquire();
    expect(true).toBe(true); // 没卡住即过
  });

  it('容量满后 acquire 阻塞直到 release', async () => {
    const s = new Semaphore(1);
    await s.acquire();
    let resolved = false;
    const p = s.acquire().then(() => { resolved = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(resolved).toBe(false);
    s.release();
    await p;
    expect(resolved).toBe(true);
  });

  it('FIFO 顺序 release 给最早 waiter', async () => {
    const s = new Semaphore(1);
    await s.acquire();
    const order: string[] = [];
    const p1 = s.acquire().then(() => order.push('a'));
    const p2 = s.acquire().then(() => order.push('b'));
    const p3 = s.acquire().then(() => order.push('c'));
    s.release();
    await new Promise((r) => setTimeout(r, 5));
    expect(order).toEqual(['a']);
    s.release();
    await new Promise((r) => setTimeout(r, 5));
    expect(order).toEqual(['a', 'b']);
    s.release();
    await Promise.all([p1, p2, p3]);
    expect(order).toEqual(['a', 'b', 'c']);
  });

  it('release 超过 acquire 时 available 继续累加', async () => {
    const s = new Semaphore(1);
    await s.acquire();
    s.release();
    s.release(); // 多余 release
    s.release(); // 再多余
    // 现在 available = 3（虽然超 initial）
    await s.acquire();
    await s.acquire();
    await s.acquire();
    // 应该全部立即 acquire 成功
    expect(true).toBe(true);
  });

  it('混合 acquire/release 并发', async () => {
    const s = new Semaphore(3);
    const tasks: Promise<void>[] = [];
    for (let i = 0; i < 10; i++) {
      tasks.push((async () => {
        await s.acquire();
        await new Promise((r) => setTimeout(r, 5));
        s.release();
      })());
    }
    await Promise.all(tasks);
    expect(true).toBe(true);
  });
});

describe('v0.5-γ WF_SUBAGENT_PRESETS', () => {
  it('包含 5 个 type', () => {
    expect(Object.keys(WF_SUBAGENT_PRESETS).sort()).toEqual(
      ['code-reviewer', 'explore', 'general', 'planner', 'researcher'],
    );
  });

  it('explore / researcher / code-reviewer / planner 都强制 plan 模式', () => {
    expect(WF_SUBAGENT_PRESETS.explore.mode).toBe('plan');
    expect(WF_SUBAGENT_PRESETS.researcher.mode).toBe('plan');
    expect(WF_SUBAGENT_PRESETS['code-reviewer'].mode).toBe('plan');
    expect(WF_SUBAGENT_PRESETS.planner.mode).toBe('plan');
  });

  it('general 继承父模式', () => {
    expect(WF_SUBAGENT_PRESETS.general.mode).toBe('inherit');
  });

  it('non-general 类型有 systemAddendum', () => {
    expect(WF_SUBAGENT_PRESETS.explore.addendum).toContain('explore');
    expect(WF_SUBAGENT_PRESETS.researcher.addendum).toContain('researcher');
    expect(WF_SUBAGENT_PRESETS['code-reviewer'].addendum).toContain('code-reviewer');
    expect(WF_SUBAGENT_PRESETS.planner.addendum).toContain('planner');
  });

  it('general type 无 addendum', () => {
    expect(WF_SUBAGENT_PRESETS.general.addendum).toBe('');
  });
});

/** v0.5.1-K：executeWorkflow sandbox 路径分发测试。
 *  happy-dom 无 Worker → sandbox='worker' 自动回退 inline，结果应与 'inline' 等价。
 *  脚本不调 wf.spawnAgent 时 Employee/Role 仅用于 closure 构造，不实际访问。 */
describe('v0.5.1-K executeWorkflow sandbox dispatch', () => {
  const mockEmp = { id: 'e1', name: 'Test', roleId: 'r1' } as unknown as Employee;
  const mockRole = { id: 'r1', name: 'Role' } as unknown as Role;
  const mockLLM = { provider: 'claude', baseUrl: 'https://x', apiKey: 'k', model: 'm' } as unknown as LLMConfig;

  it('sandbox=inline + 纯计算 script 立即 resolve', async () => {
    const result = await executeWorkflow({
      script: 'return wf.input ? Number(wf.input) * 2 : 42;',
      employee: mockEmp,
      role: mockRole,
      llmConfig: mockLLM,
      sandbox: 'inline',
      input: '7',
    });
    expect(result.result).toBe(14);
    expect(result.error).toBeUndefined();
  });

  it('sandbox=worker 在 happy-dom 无 Worker → 自动回退 inline，结果一致', async () => {
    const result = await executeWorkflow({
      script: 'wf.checkpoint("test"); return "ok";',
      employee: mockEmp,
      role: mockRole,
      llmConfig: mockLLM,
      sandbox: 'worker', // 在 happy-dom 无 Worker → fallback
    });
    expect(result.result).toBe('ok');
    expect(result.error).toBeUndefined();
    // checkpoint 应该被 inline 路径捕获到 transcript
    expect(result.transcript.some((e) => e.message.includes('test'))).toBe(true);
  });

  it('sandbox 未指定 → 走 inline（默认）', async () => {
    const result = await executeWorkflow({
      script: 'return wf.maxConcurrent;',
      employee: mockEmp,
      role: mockRole,
      llmConfig: mockLLM,
    });
    expect(result.result).toBe(16);
  });

  it('inline 脚本 throw → error 字段填写不 reject', async () => {
    const result = await executeWorkflow({
      script: 'throw new Error("boom");',
      employee: mockEmp,
      role: mockRole,
      llmConfig: mockLLM,
      sandbox: 'inline',
    });
    expect(result.error).toContain('boom');
    expect(result.result).toBeUndefined();
  });
});
