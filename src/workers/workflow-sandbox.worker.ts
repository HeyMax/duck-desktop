/**
 * v0.5.1-K：Workflow sandbox worker
 *
 * 隔离运行 workflow JS 脚本，worker 上下文里没有 window/Tauri/DOM globals。
 * 用 postMessage bridge 把 wf API 调用 marshal 回主线程：
 *   - wf.spawnAgent → post { kind: 'spawn-agent', id, opts }；主线程跑 ephemeral
 *     DuckRuntime 然后 post { kind: 'agent-result' | 'agent-error', id, ... } 回来
 *   - wf.log/warn/checkpoint → post { kind: 'log', level, message } (fire-and-forget)
 *   - wf.parallel → 仍在 worker 内 Promise.all（item callback 自己产生 spawnAgent 等）
 *
 * 启动 protocol：
 *   主线程 post { kind: 'run', script, input, maxConcurrent, maxTotal }
 *   worker 跑完后 post { kind: 'complete', result } 或 { kind: 'error', error }
 *
 * 安全：worker 默认无 fetch 之外的网络访问；importScripts 已被 Vite ESM worker 禁；
 * Tauri APIs 不在 worker scope（Tauri __TAURI__ 只注入主 webview）。
 *
 * 注意：worker 用的 new Function 编译 user script 仍是合法 JS eval —— 这步无法避免，
 * 但 eval 的 scope 是 worker scope，能拿到的只有 wf API + ES 内建。比主线程 webview
 * scope 安全 100 倍。
 */

/* eslint-disable no-restricted-globals */

declare const self: DedicatedWorkerGlobalScope;

interface SpawnAgentOpts {
  task: string;
  type?: string;
  tools?: string[];
}

interface SpawnAgentResult {
  result: string;
  durationMs: number;
  error?: string;
}

interface WorkerInboundRun {
  kind: 'run';
  script: string;
  input?: string;
  maxConcurrent: number;
  maxTotal: number;
}

interface WorkerInboundAgentResult {
  kind: 'agent-result';
  id: number;
  result: SpawnAgentResult;
}

interface WorkerInboundAgentError {
  kind: 'agent-error';
  id: number;
  error: string;
}

type WorkerInbound = WorkerInboundRun | WorkerInboundAgentResult | WorkerInboundAgentError;

let nextReqId = 1;
const inflight = new Map<number, { resolve: (v: SpawnAgentResult) => void; reject: (e: Error) => void }>();

self.onmessage = async (event: MessageEvent<WorkerInbound>) => {
  const msg = event.data;

  if (msg.kind === 'agent-result') {
    const p = inflight.get(msg.id);
    if (p) {
      p.resolve(msg.result);
      inflight.delete(msg.id);
    }
    return;
  }
  if (msg.kind === 'agent-error') {
    const p = inflight.get(msg.id);
    if (p) {
      p.reject(new Error(msg.error));
      inflight.delete(msg.id);
    }
    return;
  }
  if (msg.kind === 'run') {
    const wf = {
      spawnAgent: async (opts: SpawnAgentOpts): Promise<SpawnAgentResult> => {
        const id = nextReqId++;
        const p = new Promise<SpawnAgentResult>((resolve, reject) => {
          inflight.set(id, { resolve, reject });
        });
        self.postMessage({ kind: 'spawn-agent', id, opts });
        return p;
      },
      parallel: async <T, R>(items: T[], fn: (item: T, idx: number) => Promise<R>): Promise<R[]> => {
        return Promise.all(items.map((item, idx) => fn(item, idx)));
      },
      log: (...args: unknown[]) => {
        self.postMessage({ kind: 'log', level: 'info', message: args.map(String).join(' ') });
      },
      warn: (...args: unknown[]) => {
        self.postMessage({ kind: 'log', level: 'warn', message: args.map(String).join(' ') });
      },
      checkpoint: (name: string) => {
        self.postMessage({ kind: 'log', level: 'checkpoint', message: `--- ${name} ---` });
      },
      maxConcurrent: msg.maxConcurrent,
      maxTotal: msg.maxTotal,
      input: msg.input || '',
    };

    try {
      // 编译 user script 为 async IIFE，await 任意 wf.* 调用
      // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
      const fn = new Function('wf', `return (async () => { ${msg.script} })()`) as (
        wfArg: typeof wf,
      ) => Promise<unknown>;
      const result = await fn(wf);
      self.postMessage({ kind: 'complete', result });
    } catch (err) {
      self.postMessage({ kind: 'error', error: (err as Error).message || String(err) });
    }
  }
};

export {};
