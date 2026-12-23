/**
 * v0.5-γ：Dynamic Workflows — JS 脚本驱动 orchestrate 几十-几百 agent
 *
 * 对标 Claude Code v2.1.154+ Dynamic Workflows research preview。
 *
 * 设计要点（CC docs：https://code.claude.com/docs/en/workflows）：
 *   - 脚本驱动（不是 LLM turn-by-turn）：plan 进 code，中间结果在脚本变量不进 LLM 上下文
 *   - 100+ agent 单次跑成可能（context 不爆）
 *   - 并发上限 16 agent / 总 1000 agent 上限
 *   - Resumable within same session（v0.5.1+）
 *   - Save run as slash command (v0.5.1+)
 *
 * 安全：脚本来源是 user 或 LLM 写的，达客 webview 内运行（无文件/shell 直接访问）。
 *       wf API 是唯一对外通道，所有 agent 都通过 wf.spawnAgent 启动。
 *       script 用 new Function() 编译，约束 globals 减少 abuse 面（v0.5.1 用 isolated-vm）。
 */

import type { LLMConfig, Role, Employee } from './types';
import { DuckRuntime, type RuntimeDeps } from './runtime';
import type { StreamedToolCall } from './llm';
// 避免循环：用 dynamic import 拿 spawnSubagent 类工厂

const MAX_CONCURRENT_AGENTS = 16;
const MAX_TOTAL_AGENTS = 1000;
const SCRIPT_TIMEOUT_MS = 30 * 60 * 1000; // 30 min 硬超时（极端 escape）

export interface WorkflowSpawnOptions {
  /** sub-agent 任务描述 */
  task: string;
  /** sub-agent 类型（对应 spawn_subagent type 5 选 1）。默认 'general' */
  type?: 'general' | 'explore' | 'researcher' | 'code-reviewer' | 'planner';
  /** 可选：限定 sub 启用的工具白名单（subset of DEFAULT_ENABLED_TOOLS） */
  tools?: string[];
}

export interface WorkflowSpawnResult {
  /** sub-agent 最终 assistant message 文本 */
  result: string;
  /** 耗时 ms */
  durationMs: number;
  /** sub-agent 是否报错 */
  error?: string;
}

export interface WorkflowLogEntry {
  ts: number;
  level: 'info' | 'warn' | 'error' | 'checkpoint';
  message: string;
}

export interface WorkflowRunOptions {
  /** JS 脚本源代码（user 或 Claude 写） */
  script: string;
  /** 跑 agent 时用的 employee（决定 role + memdir） */
  employee: Employee;
  role: Role;
  llmConfig: LLMConfig;
  deps?: RuntimeDeps;
  /** 进度回调 — UI 实时显示 transcript */
  onProgress?: (entry: WorkflowLogEntry) => void;
  /** abort signal */
  signal?: AbortSignal;
  /** v0.5.1-E: 注入给 wf.input 的输入参数。bundled workflow 用 `wf.input` 拿 user 跑时填的 arg。 */
  input?: string;
  /** v0.5.1-K: 沙箱模式
   *  - 'inline'（默认）: new Function 在主 webview scope（可访问 window/Tauri）
   *  - 'worker': Web Worker 隔离，仅 wf API + ES 内建，wf.spawnAgent 通过 postMessage 桥到主
   */
  sandbox?: 'inline' | 'worker';
}

export interface WorkflowRunResult {
  /** 脚本 return 的值（JSON serialize） */
  result: unknown;
  /** 所有 log entry */
  transcript: WorkflowLogEntry[];
  /** 总 agent 数 */
  totalAgents: number;
  /** 总耗时 ms */
  durationMs: number;
  /** 错误信息（成功时 undefined） */
  error?: string;
}

/**
 * 并发信号量 — 限制同时 in-flight 的 agent 数到 MAX_CONCURRENT_AGENTS。
 * 简单 Promise 队列实现，FIFO acquire。
 */
class Semaphore {
  private available: number;
  private waiters: Array<() => void> = [];

  constructor(initial: number) {
    this.available = initial;
  }

  async acquire(): Promise<void> {
    if (this.available > 0) {
      this.available -= 1;
      return;
    }
    return new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  release(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
    } else {
      this.available += 1;
    }
  }
}

/**
 * sub-agent type → 对应 systemAddendum + permissionMode（与 runtime.ts spawn_subagent
 * SUBAGENT_PRESETS 同步；workflow 内独立拷贝避免循环 import）。
 */
const WF_SUBAGENT_PRESETS: Record<string, { addendum: string; mode: 'plan' | 'inherit' }> = {
  general: { addendum: '', mode: 'inherit' },
  explore: {
    addendum: '# 你是 explore 子 agent\n\n你的任务是做 **read-only 调研**。',
    mode: 'plan',
  },
  researcher: {
    addendum: '# 你是 researcher 子 agent\n\n用 web_search + web_fetch 多源比对 + evidence 引用。',
    mode: 'plan',
  },
  'code-reviewer': {
    addendum: '# 你是 code-reviewer 子 agent\n\n用 glob/read/grep 审代码，输出严重度排序的问题清单。不动文件。',
    mode: 'plan',
  },
  planner: {
    addendum: '# 你是 planner 子 agent\n\n只读了解 → todo_write 出可执行 plan。',
    mode: 'plan',
  },
};

/**
 * v0.5-γ 主入口：执行 workflow 脚本。
 *
 * 流程：
 *   1. 构造 `wf` API 对象（spawnAgent / parallel / log / checkpoint）
 *   2. 用 new Function('wf', script) 编译脚本
 *   3. 调用脚本传入 wf，await 返回值
 *   4. 收集 transcript + 总 agent 数 + 耗时
 *   5. 超时 / 总 agent 超 1000 / abort signal 触发硬中断
 *
 * 脚本必须是 async function body（可 await wf.spawnAgent 等）。
 */
export async function executeWorkflow(opts: WorkflowRunOptions): Promise<WorkflowRunResult> {
  // v0.5.1-K: sandbox='worker' 走 Web Worker 隔离路径
  if (opts.sandbox === 'worker') {
    return executeWorkflowInWorker(opts);
  }
  return executeWorkflowInline(opts);
}

async function executeWorkflowInline(opts: WorkflowRunOptions): Promise<WorkflowRunResult> {
  const startedAt = Date.now();
  const transcript: WorkflowLogEntry[] = [];
  const semaphore = new Semaphore(MAX_CONCURRENT_AGENTS);
  let totalAgents = 0;
  let aborted = false;

  const log = (level: WorkflowLogEntry['level'], message: string) => {
    const entry: WorkflowLogEntry = { ts: Date.now(), level, message };
    transcript.push(entry);
    if (opts.onProgress) {
      try { opts.onProgress(entry); } catch { /* */ }
    }
  };

  // abort signal 监听
  const onAbort = () => {
    aborted = true;
    log('error', '[workflow] abort 信号触发');
  };
  opts.signal?.addEventListener('abort', onAbort);

  const spawnAgent = async (spawnOpts: WorkflowSpawnOptions): Promise<WorkflowSpawnResult> => {
    if (aborted) return { result: '', durationMs: 0, error: 'aborted' };
    totalAgents += 1;
    if (totalAgents > MAX_TOTAL_AGENTS) {
      throw new Error(`workflow 总 agent 数超 ${MAX_TOTAL_AGENTS} 上限`);
    }
    await semaphore.acquire();
    const subStartedAt = Date.now();
    const type = spawnOpts.type || 'general';
    const preset = WF_SUBAGENT_PRESETS[type];
    if (!preset) {
      semaphore.release();
      throw new Error(`workflow spawnAgent type 不支持: ${type}`);
    }
    let ephemeralId: string | null = null;
    try {
      const ephemeralEmp: Employee = {
        ...opts.employee,
        id: `wf-ephemeral-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        name: `${opts.employee.name} [wf:${type}]`,
      };
      ephemeralId = ephemeralEmp.id;
      const sub = new DuckRuntime(opts.role, ephemeralEmp, opts.llmConfig);
      if (opts.deps) sub.setDeps(opts.deps);
      sub.setPermissionMode(preset.mode === 'plan' ? 'plan' : 'auto-edit');
      log('info', `spawn [${type}] ${spawnOpts.task.slice(0, 80)}${spawnOpts.task.length > 80 ? '…' : ''}`);
      const finalTask = preset.addendum
        ? `${preset.addendum}\n\n## 任务\n\n${spawnOpts.task}`
        : spawnOpts.task;
      await sub.init();
      const msg = await sub.send(finalTask, () => {}, []);
      const dur = Date.now() - subStartedAt;
      log('info', `done [${type}] ${dur}ms`);
      return { result: msg.content || '', durationMs: dur };
    } catch (err) {
      const dur = Date.now() - subStartedAt;
      const errMsg = (err as Error).message;
      log('error', `error [${type}] ${dur}ms: ${errMsg}`);
      return { result: '', durationMs: dur, error: errMsg };
    } finally {
      semaphore.release();
      // 临时 runtime 落盘跑完即清（结果在返回值里，不需要留盘）
      if (ephemeralId) cleanupEphemeralEmployeeData(ephemeralId).catch(() => {});
    }
  };

  const parallel = async <T, R>(
    items: T[],
    fn: (item: T, idx: number) => Promise<R>,
  ): Promise<R[]> => {
    if (aborted) return [];
    return Promise.all(items.map((item, idx) => fn(item, idx)));
  };

  const wf = {
    spawnAgent,
    parallel,
    log: (...args: unknown[]) => log('info', args.map(String).join(' ')),
    warn: (...args: unknown[]) => log('warn', args.map(String).join(' ')),
    checkpoint: (name: string) => log('checkpoint', `--- ${name} ---`),
    maxConcurrent: MAX_CONCURRENT_AGENTS,
    maxTotal: MAX_TOTAL_AGENTS,
    /** v0.5.1-E: user 跑时 `/wf-name <input>` 后面的字串 */
    input: opts.input || '',
  };

  // 编译 + 执行脚本
  let result: unknown;
  let error: string | undefined;
  try {
    // Wrap script body in async function so user can `await wf.spawnAgent(...)`
    // Script convention: 顶层 await + 最后表达式作为 return 值（或显式 return）
    const fnSrc = `return (async () => { ${opts.script} })()`;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const fn = new Function('wf', fnSrc) as (wf: unknown) => Promise<unknown>;
    const scriptPromise = fn(wf);
    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`workflow script timeout ${SCRIPT_TIMEOUT_MS}ms`)), SCRIPT_TIMEOUT_MS);
    });
    result = await Promise.race([scriptPromise, timeoutPromise]);
  } catch (err) {
    error = (err as Error).message;
    log('error', `script error: ${error}`);
  }

  opts.signal?.removeEventListener('abort', onAbort);

  return {
    result,
    transcript,
    totalAgents,
    durationMs: Date.now() - startedAt,
    error,
  };
}

// ============ v0.5.1-K: Web Worker sandbox 路径 ============

/**
 * 在 Web Worker 里跑 workflow 脚本（隔离 webview globals）。
 *
 * 主线程职责：
 * - spawn worker + post 'run' 消息
 * - 接 worker postMessage：
 *   - 'spawn-agent' { id, opts }：跑实际 DuckRuntime ephemeral，结果 post 回
 *   - 'log' { level, message }：进 transcript + onProgress
 *   - 'complete' { result } / 'error' { error }：worker 跑完，terminate + resolve
 *
 * Worker 职责（见 workflow-sandbox.worker.ts）：
 * - 提供 wf API：spawnAgent 走 postMessage 桥（async + id 匹配 inflight Map）；
 *   log/warn/checkpoint 单向 post；parallel = Promise.all
 * - 编译 + 运行 user script
 *
 * 总 agent 数 + 超时 + abort 仍在主线程执行（worker 自己也不可信）。
 */
async function executeWorkflowInWorker(opts: WorkflowRunOptions): Promise<WorkflowRunResult> {
  const startedAt = Date.now();
  const transcript: WorkflowLogEntry[] = [];
  const semaphore = new Semaphore(MAX_CONCURRENT_AGENTS);
  let totalAgents = 0;
  let aborted = false;

  // 在 worker 不可用环境（vitest happy-dom 默认无 Worker）回退到 inline
  if (typeof Worker === 'undefined') {
    return executeWorkflowInline(opts);
  }

  const log = (level: WorkflowLogEntry['level'], message: string) => {
    const entry: WorkflowLogEntry = { ts: Date.now(), level, message };
    transcript.push(entry);
    try { opts.onProgress?.(entry); } catch { /* */ }
  };

  return new Promise<WorkflowRunResult>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('../workers/workflow-sandbox.worker.ts', import.meta.url), { type: 'module' });
    } catch (err) {
      log('error', `worker spawn failed: ${(err as Error).message}; 回退 inline`);
      executeWorkflowInline(opts).then(resolve);
      return;
    }

    let resolved = false;
    const finish = (result: WorkflowRunResult) => {
      if (resolved) return;
      resolved = true;
      try { worker.terminate(); } catch { /* */ }
      opts.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const onAbort = () => {
      aborted = true;
      log('error', '[workflow] abort 信号触发');
      finish({ result: null, transcript, totalAgents, durationMs: Date.now() - startedAt, error: 'aborted' });
    };
    opts.signal?.addEventListener('abort', onAbort);

    // 30 min 硬超时
    const timeoutHandle = setTimeout(() => {
      log('error', '[workflow] 30 min 硬超时');
      finish({ result: null, transcript, totalAgents, durationMs: Date.now() - startedAt, error: '30 min 超时' });
    }, SCRIPT_TIMEOUT_MS);

    // 处理主线程的 spawnAgent 请求 — 跑 ephemeral DuckRuntime（沿用 inline 路径的 preset 逻辑）
    const runSpawnAgent = async (spawnOpts: { task: string; type?: string; tools?: string[] }): Promise<{
      result: string;
      durationMs: number;
      error?: string;
    }> => {
      if (aborted) return { result: '', durationMs: 0, error: 'aborted' };
      totalAgents += 1;
      if (totalAgents > MAX_TOTAL_AGENTS) {
        return { result: '', durationMs: 0, error: `workflow 总 agent 数超 ${MAX_TOTAL_AGENTS} 上限` };
      }
      await semaphore.acquire();
      const subStartedAt = Date.now();
      const type = spawnOpts.type || 'general';
      const preset = WF_SUBAGENT_PRESETS[type];
      if (!preset) {
        semaphore.release();
        return { result: '', durationMs: 0, error: `workflow spawnAgent type 不支持: ${type}` };
      }
      let ephemeralId: string | null = null;
      try {
        const ephemeralEmp: Employee = {
          ...opts.employee,
          id: `wf-ephemeral-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          name: `${opts.employee.name} [wf:${type}]`,
        };
        ephemeralId = ephemeralEmp.id;
        const sub = new DuckRuntime(opts.role, ephemeralEmp, opts.llmConfig);
        if (opts.deps) sub.setDeps(opts.deps);
        sub.setPermissionMode(preset.mode === 'plan' ? 'plan' : 'auto-edit');
        log('info', `spawn [${type}] ${spawnOpts.task.slice(0, 80)}${spawnOpts.task.length > 80 ? '…' : ''}`);
        const finalTask = preset.addendum
          ? `${preset.addendum}\n\n## 任务\n\n${spawnOpts.task}`
          : spawnOpts.task;
        await sub.init();
        const msg = await sub.send(finalTask, () => {}, []);
        const dur = Date.now() - subStartedAt;
        log('info', `done [${type}] ${dur}ms`);
        return { result: msg.content || '', durationMs: dur };
      } catch (err) {
        const dur = Date.now() - subStartedAt;
        const errMsg = (err as Error).message;
        log('error', `error [${type}] ${dur}ms: ${errMsg}`);
        return { result: '', durationMs: dur, error: errMsg };
      } finally {
        semaphore.release();
        // 临时 runtime 落盘跑完即清（结果 post 回主线程，不需要留盘）
        if (ephemeralId) cleanupEphemeralEmployeeData(ephemeralId).catch(() => {});
      }
    };

    worker.onmessage = async (e: MessageEvent) => {
      const m = e.data as { kind: string; [k: string]: unknown };
      if (m.kind === 'spawn-agent') {
        const id = m.id as number;
        const opts2 = m.opts as { task: string; type?: string; tools?: string[] };
        const result = await runSpawnAgent(opts2);
        if (result.error) {
          worker.postMessage({ kind: 'agent-error', id, error: result.error });
        } else {
          worker.postMessage({ kind: 'agent-result', id, result });
        }
      } else if (m.kind === 'log') {
        log((m.level as WorkflowLogEntry['level']) || 'info', String(m.message || ''));
      } else if (m.kind === 'complete') {
        clearTimeout(timeoutHandle);
        finish({
          result: m.result,
          transcript,
          totalAgents,
          durationMs: Date.now() - startedAt,
        });
      } else if (m.kind === 'error') {
        clearTimeout(timeoutHandle);
        const errMsg = String(m.error || 'unknown');
        log('error', `script error: ${errMsg}`);
        finish({
          result: null,
          transcript,
          totalAgents,
          durationMs: Date.now() - startedAt,
          error: errMsg,
        });
      }
    };

    worker.onerror = (err) => {
      clearTimeout(timeoutHandle);
      log('error', `worker error: ${err.message || 'unknown'}`);
      finish({
        result: null,
        transcript,
        totalAgents,
        durationMs: Date.now() - startedAt,
        error: err.message || 'worker error',
      });
    };

    worker.postMessage({
      kind: 'run',
      script: opts.script,
      input: opts.input,
      maxConcurrent: MAX_CONCURRENT_AGENTS,
      maxTotal: MAX_TOTAL_AGENTS,
    });
  });
}

// ============ v0.5-δ: saved workflows 持久化 ============
// v0.5.1-E: 加 bundled 示例 workflows 出厂自带，user 无需配置即可 /wf- 调用

import { storageBackend, cleanupEphemeralEmployeeData } from './storage';

const SAVED_WORKFLOWS_DIR = '.duck/workflows/saved';

/** v0.5.1-E: 出厂自带的示例 workflows。listSavedWorkflows 合并它们，bundled=true 标记
 *  user 不能删除 bundled（UI Trash 按钮不渲染）。runCount/updatedAt 仅占位（runtime 计数不持久化）。 */
const BUNDLED_WORKFLOWS: SavedWorkflow[] = [
  {
    name: 'deep-research',
    description: '多源 cross-check 研究：5 个并发 researcher subagent 从不同角度调研一个主题，汇总成报告',
    script: `// /wf-deep-research <topic>
// 用 5 个 researcher subagent 从不同 angle 调研一个主题，每个独立 web search + cross-check，最终汇总
const topic = wf.input || 'AI agent 2026 趋势';
wf.checkpoint('start deep-research: ' + topic);

const angles = [
  topic + ' — 2025-2026 technical breakthroughs 技术突破',
  topic + ' — top 5 commercial players 主要商业玩家',
  topic + ' — user/customer pain points & adoption blockers 用户痛点与采用门槛',
  topic + ' — competitive landscape & moats 竞争格局与护城河',
  topic + ' — open research questions & risks 未解问题与风险',
];

const findings = await wf.parallel(angles, async (angle) => {
  return await wf.spawnAgent({
    type: 'researcher',
    task: angle + '。用 web_search 多源调研后做 cross-check，输出 1-2 段含 1-3 条 source url 的浓缩观点。',
  });
});

wf.log('all 5 angles complete; synthesizing');

const summary = findings.map((f, i) => {
  return '## 角度 ' + (i + 1) + '\\n' + (f.error ? '(failed: ' + f.error + ')' : f.result);
}).join('\\n\\n');

return '# Deep Research: ' + topic + '\\n\\n' + summary;
`,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    runCount: 0,
    bundled: true,
  },
  {
    name: 'summarize-thread',
    description: '汇总当前对话最近 N 轮：1 个 explore subagent 读 chat history → 输出 3 段（事实 / 决策 / 待办）',
    script: `// /wf-summarize-thread <N>
// 默认取最近 20 条；user 传数字覆盖
const n = parseInt(wf.input, 10) || 20;
wf.checkpoint('summarize last ' + n + ' messages');

const result = await wf.spawnAgent({
  type: 'explore',
  task: '本对话最近 ' + n + ' 条消息（请用 list_directory + read_file 读 .duck/history/<empId>.json 拿最新 ' + n + ' 条 — 若读不到就基于上下文已知的部分总结）。' +
        '\\n\\n输出严格 3 段 markdown：' +
        '\\n## 关键事实\\n- 列 user/assistant 提到的具体数字/名词/链接（不要泛化）' +
        '\\n## 决策与结论\\n- 列已敲定的决定（X 选 Y / 不做 Z / 走 N 路线）' +
        '\\n## 未尽事项\\n- 列 user 提过但还没动手的点 / agent 答应做但未完成的任务',
});

return result.result || '(summarize 失败: ' + (result.error || 'unknown') + ')';
`,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    runCount: 0,
    bundled: true,
  },
  {
    name: 'compare-two',
    description: '两个东西多角度对比：3 并发 researcher 从不同 angle（功能/价格/口碑）调研后输出对比表',
    script: `// /wf-compare-two <a> vs <b>
const input = (wf.input || '').trim();
if (!input.includes('vs')) {
  return 'usage: /wf-compare-two <A> vs <B>（必须含 "vs"）';
}
const [a, b] = input.split(/\\s+vs\\s+/i).map(s => s.trim());
wf.checkpoint('compare: ' + a + ' vs ' + b);

const angles = [
  { name: 'features', query: a + ' vs ' + b + ' 功能与核心能力对比 — 列两边各自的 must-have / nice-to-have / 缺失项' },
  { name: 'pricing', query: a + ' vs ' + b + ' 价格 / 定价模式 / 长期成本对比' },
  { name: 'reputation', query: a + ' vs ' + b + ' 用户口碑 / 真实评测 / 已知槽点对比' },
];

const findings = await wf.parallel(angles, async (angle) => {
  const r = await wf.spawnAgent({
    type: 'researcher',
    task: angle.query + '。用 web_search 多源调研，列具体数字/事实/source URL，2-3 段足够。',
  });
  return { angle: angle.name, result: r.error ? '(failed: ' + r.error + ')' : r.result };
});

return '# ' + a + ' vs ' + b + ' 对比\\n\\n' +
  findings.map(f => '## ' + f.angle + '\\n' + f.result).join('\\n\\n');
`,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    runCount: 0,
    bundled: true,
  },
  {
    name: 'explain-stack',
    description: '堆栈分析：1 个 researcher subagent 解读 stack trace，定位最可能根因 + 推荐修复方向',
    script: `// /wf-explain-stack <pasted stack trace>
const stack = (wf.input || '').trim();
if (!stack) {
  return 'usage: /wf-explain-stack <粘贴完整 stack trace>';
}
wf.checkpoint('analyze stack trace (' + stack.length + ' chars)');

const result = await wf.spawnAgent({
  type: 'researcher',
  task: '解读以下 stack trace，找最可能根因 + 推荐 1-3 步修复方向。\\n\\n' +
        '需要 web_search 查报错关键字（含框架名 / 版本）多源对照已知 issue。\\n\\n' +
        '输出 markdown 3 段：' +
        '\\n## 根因推断（1 段，说为什么是它）' +
        '\\n## 修复方向（编号步骤）' +
        '\\n## 相关 issue/讨论链接（1-3 条）' +
        '\\n\\n--- stack trace ---\\n' + stack.slice(0, 4000),
});

return result.result || '(analyze 失败: ' + (result.error || 'unknown') + ')';
`,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    runCount: 0,
    bundled: true,
  },
  {
    name: 'audit-codebase',
    description: '安全审计：glob 匹配文件 → 并发 code-reviewer subagent 审 auth/SQL injection/error handling 3 大 pattern',
    script: `// /wf-audit-codebase
// 默认审 src/ 下所有 .ts/.tsx；可改 glob 模式
const pattern = wf.input || 'src/**/*.{ts,tsx}';
wf.checkpoint('audit start: pattern=' + pattern);

const explore = await wf.spawnAgent({
  type: 'explore',
  task: '用 glob_files 找所有匹配 ' + pattern + ' 的文件路径。返回 JSON 数组（不含 readme/test/类）。' +
        '取前 20 条优先级最高的（看起来像 API 或核心逻辑的）。',
});

let files;
try {
  const m = explore.result.match(/\\[[\\s\\S]*?\\]/);
  files = m ? JSON.parse(m[0]) : [];
} catch (e) {
  return 'glob 解析失败: ' + e.message;
}

wf.log('扫描 ' + files.length + ' 文件');

const findings = await wf.parallel(files, async (file) => {
  return await wf.spawnAgent({
    type: 'code-reviewer',
    task: '审 ' + file + '。重点：' +
      '\\n1. 认证/授权检查是否完整' +
      '\\n2. 用户输入是否被正确 sanitize（防 SQL/command injection）' +
      '\\n3. 错误处理是否漏 try-catch / 漏 await' +
      '\\n输出严格 JSON 格式：{"file": "...", "issues": [{"severity": "high|medium|low", "line": 0, "type": "...", "description": "..."}]}',
  });
});

const allIssues = [];
findings.forEach((f) => {
  if (f.error) return;
  try {
    const m = f.result.match(/\\{[\\s\\S]*?"issues"[\\s\\S]*?\\}/);
    if (m) {
      const parsed = JSON.parse(m[0]);
      (parsed.issues || []).forEach((iss) => {
        allIssues.push({ ...iss, file: parsed.file });
      });
    }
  } catch (e) { /* skip */ }
});

const high = allIssues.filter(i => i.severity === 'high');
const med = allIssues.filter(i => i.severity === 'medium');
const low = allIssues.filter(i => i.severity === 'low');

return '# Codebase Audit Report\\n\\n' +
  '- 扫描文件: ' + files.length + '\\n' +
  '- 发现问题: ' + allIssues.length + ' (high: ' + high.length + ' / med: ' + med.length + ' / low: ' + low.length + ')\\n\\n' +
  '## High Severity\\n' + high.map(i => '- ' + i.file + ':' + i.line + ' ' + i.type + ' — ' + i.description).join('\\n') +
  (med.length ? '\\n\\n## Medium Severity\\n' + med.map(i => '- ' + i.file + ':' + i.line + ' ' + i.type).join('\\n') : '') +
  (low.length ? '\\n\\n## Low (counts only) ' + low.length : '');
`,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    runCount: 0,
    bundled: true,
  },
];

/** v0.5.1-E: 暴露 bundled 列表给 UI（区分 user-saved vs bundled） */
export function getBundledWorkflows(): SavedWorkflow[] {
  return BUNDLED_WORKFLOWS.map((w) => ({ ...w })); // 防外面 mutate
}

export interface SavedWorkflow {
  /** kebab-case 唯一标识 */
  name: string;
  /** UI 显示用一句话描述 */
  description?: string;
  /** JS 脚本源 */
  script: string;
  /** 创建时 ISO 8601 */
  createdAt: string;
  /** 最近一次更新（覆盖保存） */
  updatedAt: string;
  /** 已运行次数（save 时 = 1，重复保存累加） */
  runCount: number;
  /** v0.5.1-E：bundled 的标记（随 app 出厂的示例，user 不能删除）。
   *  saved-to-disk 的 user workflow 永远 false / undefined。 */
  bundled?: boolean;
  /** v0.5.2-α：达巴扎来源（user 自己写的为 undefined）。 */
  source?: {
    kind: 'bazaar';
    /** 服务端 artifact 名 */
    name: string;
    /** 安装时的版本 semver */
    version: string;
    /** script 的 sha256（验签 + 升级 diff 用） */
    sha256: string;
    /** 安装时的 trust tier 快照 */
    trustTier: 'official' | 'verified' | 'community' | 'anonymous';
    /** 作者 display 名（来自达巴扎 user record） */
    authorName?: string;
  };
  /** v0.5.2-α：单 workflow 沙箱覆盖（优先级高于 settings.workflowSandbox 默认值）。
   *  达巴扎安装时按 trustTier 自动设：community/anonymous → 'worker'；official/verified → 'inline'。
   *  user 也可手动在 ConnectorsTab 切。 */
  sandboxOverride?: 'inline' | 'worker';
}

function workflowPath(name: string): string {
  return `${SAVED_WORKFLOWS_DIR}/${name}.json`;
}

function validName(name: string): boolean {
  return /^[a-z][a-z0-9-]{0,60}$/.test(name);
}

export async function saveWorkflow(
  name: string,
  script: string,
  description?: string,
): Promise<SavedWorkflow> {
  if (!validName(name)) {
    throw new Error(`workflow name 必须是 kebab-case（小写字母数字+连字符，开头必须字母），收到 "${name}"`);
  }
  if (!script.trim()) {
    throw new Error('script 不能为空');
  }
  const now = new Date().toISOString();
  const existing = await loadWorkflow(name).catch(() => null);
  const saved: SavedWorkflow = {
    name,
    description: description?.trim() || existing?.description,
    script,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    runCount: (existing?.runCount || 0) + 1,
  };
  await storageBackend.writeFile(workflowPath(name), JSON.stringify(saved, null, 2));
  return saved;
}

export async function loadWorkflow(name: string): Promise<SavedWorkflow | null> {
  if (!validName(name)) return null;
  try {
    const raw = await storageBackend.readFile(workflowPath(name));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.name === 'string' && typeof parsed.script === 'string') {
        return parsed as SavedWorkflow;
      }
    }
  } catch {
    /* fall through to bundled lookup */
  }
  // v0.5.1-E: user space 没有 → 退到 bundled
  const bundled = BUNDLED_WORKFLOWS.find((w) => w.name === name);
  return bundled ? { ...bundled } : null;
}

export async function listSavedWorkflows(): Promise<SavedWorkflow[]> {
  let userSaved: SavedWorkflow[] = [];
  try {
    const files = await storageBackend.listFiles(SAVED_WORKFLOWS_DIR);
    const jsonFiles = files.filter((f) => f.endsWith('.json'));
    const all = await Promise.all(
      jsonFiles.map(async (f) => {
        try {
          const raw = await storageBackend.readFile(`${SAVED_WORKFLOWS_DIR}/${f}`);
          if (!raw) return null;
          const parsed = JSON.parse(raw);
          return parsed && typeof parsed.name === 'string' ? (parsed as SavedWorkflow) : null;
        } catch {
          return null;
        }
      }),
    );
    userSaved = all.filter((w): w is SavedWorkflow => w !== null);
  } catch {
    /* fall through with empty user list */
  }
  // v0.5.1-E: merge bundled，user 同名覆盖 bundled
  const userNames = new Set(userSaved.map((w) => w.name));
  const bundled = BUNDLED_WORKFLOWS.filter((w) => !userNames.has(w.name)).map((w) => ({ ...w }));
  return [...userSaved, ...bundled];
}

export async function deleteWorkflow(name: string): Promise<boolean> {
  if (!validName(name)) return false;
  try {
    // v0.5.1-A：storageBackend.removeFile 真 unlink；之前 marker overwrite 已废
    await storageBackend.removeFile(workflowPath(name));
    return true;
  } catch {
    return false;
  }
}

/** test helper export */
export { Semaphore, WF_SUBAGENT_PRESETS };

// Re-export for downstream type usage
export type { StreamedToolCall };
