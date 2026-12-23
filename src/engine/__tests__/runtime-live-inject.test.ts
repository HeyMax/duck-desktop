/**
 * v0.2.6 live-injection 单元测试。
 *
 * 测什么：runtime.ts 的 send() / stop() / clearHistory() 在 streaming 中
 * 期间被二次调用时，走 inject path 而不是 sequential 开新 turn。
 *
 * 怎么测：mock 全部 storage / llm / pet-emit / telemetry / memory / tools /
 * todos / learning / compact / logger，让 DuckRuntime 可以纯内存跑。给
 * streamChat 一个手动 controllable promise，控制"何时 LLM 返回"。这样能精准
 * 观察 "streaming=true 期间 inject → drain → 下次 streamOnce 收到 pending"
 * 的整个时序。
 *
 * 这是仓库里第一次用 vi.mock，所以注释多一点。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ===== mocks =====
//
// 顺序很重要：vi.mock 必须在 import DuckRuntime 之前 hoist。vitest 会自动
// hoist 所有 vi.mock 到文件顶部，但模块工厂内不能引用外部变量（除非用
// vi.hoisted 包起来）。这里我们把 streamChat 的 resolver 用 module-level
// 变量暴露出来，让测试可以手动 trigger LLM 返回。

const streamHandlers: {
  current: {
    onToken: (t: string) => void;
    onDone: (fullText: string, toolCalls?: unknown[], reasoning?: string) => void;
    onError: (err: Error) => void;
    signal?: AbortSignal;
  } | null;
} = { current: null };

vi.mock('../storage', () => ({
  loadHistory: vi.fn(async () => []),
  saveHistory: vi.fn(async () => {}),
  loadMemory: vi.fn(async () => ({})),
  saveMemory: vi.fn(async () => {}),
}));

vi.mock('../learning', () => ({
  loadLearningState: vi.fn(async () => ({ taskCount: 0, lastFeedbackAt: 0, feedbackLog: [] })),
  saveLearningState: vi.fn(async () => {}),
  shouldAskFeedback: () => false,
  stripReserved: (m: Record<string, string>) => m,
  distillFeedback: vi.fn(async () => {}),
}));

vi.mock('../memory', () => ({
  recallRelevantMemories: vi.fn(async () => ({ systemPromptBlock: '' })),
  extractMemoriesFromTurn: vi.fn(async () => ({ writtenFiles: [] })),
  writeSingleMemory: vi.fn(async () => {}),
}));

vi.mock('../compact', () => ({
  autoCompactIfNeeded: vi.fn(async (msgs: unknown) => ({
    compacted: false,
    messages: msgs,
    tokensBefore: 0,
    tokensAfter: 0,
  })),
}));

vi.mock('../telemetry', () => ({
  track: vi.fn(),
}));

vi.mock('../logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
  setLogEmployee: vi.fn(),
}));

vi.mock('../pet-emit', () => ({
  emitPetState: vi.fn(),
  petStateForTool: () => 'tool-thinking',
  emitPetAssistantStart: vi.fn(),
  emitPetAssistantStream: vi.fn(),
  emitPetAssistantDone: vi.fn(),
}));

vi.mock('../tools', () => ({
  BUILTIN_TOOLS: {},
  resolveEnabledTools: () => [],
  SCREENSHOT_INLINE_MARKER: '__SHOT__',
  toOpenAITools: () => [],
  getToolDef: () => null,
}));

vi.mock('../todos', () => ({
  addTodo: vi.fn(),
  updateTodo: vi.fn(),
  loadTodos: vi.fn(async () => []),
}));

vi.mock('../llm', () => {
  class DuckLLMError extends Error {
    code: string;
    constructor(code: string, msg: string) {
      super(msg);
      this.code = code;
    }
  }
  return {
    DuckLLMError,
    supportsVision: () => true,
    streamChat: vi.fn(
      (
        _config: unknown,
        _msgs: unknown,
        handlers: {
          onToken: (t: string) => void;
          onDone: (fullText: string, toolCalls?: unknown[], reasoning?: string) => void;
          onError: (err: Error) => void;
        },
        signal: AbortSignal,
      ) => {
        streamHandlers.current = { ...handlers, signal };
        signal?.addEventListener('abort', () => {
          const err = new DOMException('aborted', 'AbortError');
          handlers.onError(err);
        });
        // 真的不 resolve —— 让测试手动 emit
        return new Promise<void>(() => {});
      },
    ),
  };
});

vi.mock('../../presets/grounding-preamble.md?raw', () => ({ default: 'PREAMBLE' }));

// ===== imports (after mocks) =====
import { DuckRuntime } from '../runtime';
import type { Role, Employee, LLMConfig } from '../types';

function makeRuntime(): DuckRuntime {
  const role: Role = {
    id: 'test-role',
    name: '测试角色',
    icon: 'test',
    description: 'unit test role',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    prompt: { system: 'you are a test', fewShot: [] },
    memory: {},
    tools: [],
    skills: [],
    output: {},
  } as unknown as Role;
  const emp: Employee = {
    id: 'emp-1',
    name: '小测',
    roleId: 'test-role',
    avatar: '',
    note: '',
    createdAt: '2026-01-01T00:00:00.000Z',
  } as unknown as Employee;
  const cfg: LLMConfig = {
    provider: 'kimi',
    model: 'k2.6',
    apiKey: 'test-key',
    baseURL: 'https://example.com/v1',
  } as unknown as LLMConfig;
  return new DuckRuntime(role, emp, cfg);
}

/** 等所有微任务跑完 */
async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

/** 解锁等待 recall 的 2 秒超时（recall mock 已经 resolve 空 block，
 * 但 send() 内部 if (!recallSettled) await Promise.race([..., setTimeout(2000)])，
 * recall settled 后就跳过 setTimeout，所以一般不需要 fake timer） */

describe('v0.2.6 runtime live-injection', () => {
  beforeEach(() => {
    streamHandlers.current = null;
    vi.clearAllMocks();
  });

  it('case 1: streaming 期间 send → 走 inject path（user msg 落 messages + pendingInjectCount++）', async () => {
    const rt = makeRuntime();
    await rt.init();

    // 主 send 启动 LLM stream（streamChat 永远 pending）
    const mainSend = rt.send('第一句');
    await flush();
    // 此时主 send 已经 push userMsg + 设 streaming=true，停在 await streamOnce
    expect(rt.getUIState().streaming).toBe(true);
    expect(rt.getUIState().messages.length).toBe(1);
    expect(rt.getUIState().pendingInjectCount).toBe(0);

    // 二次 send 应进 inject path
    const injected = await rt.send('补一句');
    expect(injected.content).toBe('补一句');
    expect(rt.getUIState().messages.length).toBe(2);
    expect(rt.getUIState().messages[1].role).toBe('user');
    expect(rt.getUIState().messages[1].content).toBe('补一句');
    expect(rt.getUIState().pendingInjectCount).toBe(1);

    // 第三次 inject
    await rt.send('再补');
    expect(rt.getUIState().pendingInjectCount).toBe(2);
    expect(rt.getUIState().messages.length).toBe(3);

    // cleanup：避免 mainSend 永远 pending 让 vitest 卡
    rt.stop();
    // 期待 mainSend reject (abort)
    // mainSend abort 后 send() catch AbortError 返回 null（不 throw），await 它结束 Promise
    await mainSend.catch(() => {});
  });

  it('case 2: drain 时机 —— streamOnce 完成后下次调用前 pending 归零', async () => {
    const rt = makeRuntime();
    await rt.init();

    const mainSend = rt.send('q1');
    await flush();
    const firstStreamCall = streamHandlers.current;
    expect(firstStreamCall).not.toBeNull();

    // inject 一条
    await rt.send('q1-补');
    expect(rt.getUIState().pendingInjectCount).toBe(1);

    // 让第一次 streamOnce 返回 —— 带 tool_calls 才会进下一轮 iter
    firstStreamCall!.onDone('部分回答', [
      { id: 'tc1', name: 'unknown_tool', arguments: '{}' },
    ]);
    await flush();
    // unknown_tool → executeTool 返回 error；进下一轮 iter
    // 等更多微任务让 drain 执行
    await flush();
    await flush();

    // 第二次 streamOnce 调用前的 drain 应该跑过了
    expect(rt.getUIState().pendingInjectCount).toBe(0);

    rt.stop();
    // mainSend abort 后 send() catch AbortError 返回 null（不 throw），await 它结束 Promise
    await mainSend.catch(() => {});
  });

  it('case 3: stop() 清空 pending injects 并归零 count', async () => {
    const rt = makeRuntime();
    await rt.init();

    const mainSend = rt.send('q');
    await flush();

    await rt.send('inj1');
    await rt.send('inj2');
    expect(rt.getUIState().pendingInjectCount).toBe(2);

    rt.stop();
    expect(rt.getUIState().pendingInjectCount).toBe(0);
    expect(rt.getUIState().streaming).toBe(false);

    // mainSend abort 后 send() catch AbortError 返回 null（不 throw），await 它结束 Promise
    await mainSend.catch(() => {});
  });

  it('case 4: clearHistory() 清空 pending 并清空 messages', async () => {
    const rt = makeRuntime();
    await rt.init();

    const mainSend = rt.send('q');
    await flush();
    await rt.send('inj');
    expect(rt.getUIState().pendingInjectCount).toBe(1);
    expect(rt.getUIState().messages.length).toBe(2);

    await rt.clearHistory();
    expect(rt.getUIState().pendingInjectCount).toBe(0);
    expect(rt.getUIState().messages.length).toBe(0);

    rt.stop();
    // mainSend abort 后 send() catch AbortError 返回 null（不 throw），await 它结束 Promise
    await mainSend.catch(() => {});
  });

  it('case 5: 非 streaming 时 send 走主路径（不走 inject）', async () => {
    const rt = makeRuntime();
    await rt.init();

    // 没启动主 send，直接 send → 主路径
    const sendPromise = rt.send('only');
    await flush();
    expect(rt.getUIState().streaming).toBe(true); // 进了主路径
    expect(rt.getUIState().pendingInjectCount).toBe(0); // 没用 inject
    expect(rt.getUIState().messages.length).toBe(1);

    rt.stop();
    await sendPromise.catch(() => {});
  });

  it('case 6: no-tool 兜底 —— 当前 stream done 但 pending 非空 → 再调一次 LLM 而不是 break', async () => {
    const rt = makeRuntime();
    await rt.init();

    const { streamChat } = await import('../llm');
    const streamChatMock = streamChat as ReturnType<typeof vi.fn>;

    const mainSend = rt.send('q');
    await flush();
    expect(streamChatMock).toHaveBeenCalledTimes(1);
    const firstCall = streamHandlers.current;

    // inject 一条
    await rt.send('补');
    expect(rt.getUIState().pendingInjectCount).toBe(1);

    // 第一次 stream done，无 tool calls
    // → no-tool path：因 pending 非空，应 push partial assistant + continue 再调 streamOnce
    firstCall!.onDone('回答 A', []);
    await flush();
    await flush();
    await flush();

    // streamChat 应被调用第二次（drain 后的新调用）
    expect(streamChatMock).toHaveBeenCalledTimes(2);
    // partial assistant msg 已落 messages
    const msgs = rt.getUIState().messages;
    expect(msgs.some((m) => m.role === 'assistant' && m.content === '回答 A')).toBe(true);
    // pending 已 drain
    expect(rt.getUIState().pendingInjectCount).toBe(0);

    rt.stop();
    // mainSend abort 后 send() catch AbortError 返回 null（不 throw），await 它结束 Promise
    await mainSend.catch(() => {});
  });
});
