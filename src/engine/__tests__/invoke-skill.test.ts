/**
 * v0.3.0 task #21: invoke_skill 内置工具单测。
 *
 * 覆盖 3 个 acceptance case：
 *   - 正常调用：模型 emit invoke_skill 触发某 skill → tool result 含渲染后的 promptTemplate
 *   - disableModelInvocation 拒：模型尝试调被禁的 skill → 返回 denied 错误
 *   - sideEffects=high emit confirm：登记 pendingSkillConfirms 让 UI 弹卡片
 *
 * 复用 v0.2.6 引入的 vi.mock 模式（runtime-live-inject.test.ts）让 runtime 纯内存跑。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ===== mocks（跟 runtime-live-inject 同套，但加 role.skills 注入） =====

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

vi.mock('../telemetry', () => ({ track: vi.fn() }));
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
          handlers.onError(new DOMException('aborted', 'AbortError'));
        });
        return new Promise<void>(() => {});
      },
    ),
  };
});

vi.mock('../../presets/grounding-preamble.md?raw', () => ({ default: 'PREAMBLE' }));

// ===== imports (after mocks) =====
import { DuckRuntime } from '../runtime';
import type { Role, Employee, LLMConfig, Skill } from '../types';

function mkSkill(overrides: Partial<Skill>): Skill {
  const now = '2026-05-25T00:00:00.000Z';
  return {
    id: overrides.id || 's',
    name: overrides.name || 'S',
    slug: overrides.slug || 's',
    description: overrides.description || '',
    promptTemplate: overrides.promptTemplate || '',
    parameters: overrides.parameters ?? [],
    whenToUse: overrides.whenToUse,
    disableModelInvocation: overrides.disableModelInvocation,
    userInvocable: overrides.userInvocable,
    sideEffects: overrides.sideEffects,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeRuntime(skills: Skill[]): DuckRuntime {
  const role: Role = {
    id: 'r',
    name: 'R',
    icon: '',
    description: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    prompt: { system: '', fewShot: [] },
    memory: {},
    skills,
    output: {},
  } as unknown as Role;
  const emp: Employee = {
    id: 'e',
    name: 'E',
    roleId: 'r',
    avatar: '',
    note: '',
    createdAt: '2026-01-01T00:00:00.000Z',
  } as unknown as Employee;
  const cfg: LLMConfig = {
    provider: 'kimi',
    model: 'k2.6',
    apiKey: 'k',
    baseURL: 'https://example.com/v1',
  } as unknown as LLMConfig;
  return new DuckRuntime(role, emp, cfg);
}

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

describe('v0.3.0 invoke_skill 内置工具', () => {
  beforeEach(() => {
    streamHandlers.current = null;
    vi.clearAllMocks();
  });

  it('case 1: 正常调用 → tool result 含渲染后的 promptTemplate', async () => {
    const skill = mkSkill({
      slug: 'tour',
      name: '功能导览',
      description: '带用户了解达客',
      promptTemplate: '请向 {{user_type}} 介绍达客核心功能',
      parameters: [{ name: 'user_type', label: '用户类型', type: 'text' }],
      whenToUse: '用户问怎么用',
      sideEffects: 'none',
    });
    const rt = makeRuntime([skill]);
    await rt.init();

    const sendPromise = rt.send('教我用达客');
    await flush();
    const stream = streamHandlers.current!;

    // 模型 emit invoke_skill tool_call
    stream.onDone('', [{
      id: 'tc1',
      name: 'invoke_skill',
      arguments: JSON.stringify({ slug: 'tour', params: { user_type: '新手' } }),
    }]);
    await flush();
    await flush();

    // 检查 activeToolCalls 里第一条 invoke_skill 的 result 含渲染后内容
    const ui = rt.getUIState();
    const invokeRecord = ui.activeToolCalls.find((t) => t.name === 'invoke_skill');
    expect(invokeRecord).toBeDefined();
    expect(invokeRecord!.status).toBe('done');
    expect(invokeRecord!.result).toContain('请向 新手 介绍达客核心功能');
    expect(invokeRecord!.result).toContain('[skill /tour 已触发');

    rt.stop();
    await sendPromise.catch(() => {});
  });

  it('case 2: disableModelInvocation=true → 返回 denied', async () => {
    const skill = mkSkill({
      slug: 'deploy',
      name: '部署',
      description: '一键部署生产',
      promptTemplate: '部署到 prod',
      parameters: [],
      whenToUse: '用户说部署',
      disableModelInvocation: true, // 禁止模型调
      sideEffects: 'high',
    });
    const rt = makeRuntime([skill]);
    await rt.init();

    const sendPromise = rt.send('部署吧');
    await flush();
    const stream = streamHandlers.current!;

    stream.onDone('', [{
      id: 'tc1',
      name: 'invoke_skill',
      arguments: JSON.stringify({ slug: 'deploy' }),
    }]);
    await flush();
    await flush();

    const ui = rt.getUIState();
    const invokeRecord = ui.activeToolCalls.find((t) => t.name === 'invoke_skill');
    expect(invokeRecord).toBeDefined();
    expect(invokeRecord!.status).toBe('denied');
    expect(invokeRecord!.result).toContain('禁止模型自调');
    expect(invokeRecord!.result).toContain('/deploy');
    // pendingSkillConfirms 不应被登记
    expect(ui.pendingSkillConfirms).toHaveLength(0);

    rt.stop();
    await sendPromise.catch(() => {});
  });

  it('case 3: sideEffects=high → 登记 pendingSkillConfirms 等用户确认', async () => {
    const skill = mkSkill({
      slug: 'write-test',
      name: '写单测',
      description: '为某文件生成测试',
      promptTemplate: '为 {{file}} 生成测试',
      parameters: [{ name: 'file', label: '文件', type: 'text' }],
      whenToUse: '用户要测试',
      sideEffects: 'high', // 强副作用 → 必走 confirm
    });
    const rt = makeRuntime([skill]);
    await rt.init();

    const sendPromise = rt.send('给 foo.ts 写测试');
    await flush();
    const stream = streamHandlers.current!;

    stream.onDone('', [{
      id: 'tc1',
      name: 'invoke_skill',
      arguments: JSON.stringify({ slug: 'write-test', params: { file: 'foo.ts' } }),
    }]);
    await flush();
    await flush();

    const ui = rt.getUIState();
    // tool result 应该 done 状态（"已请求确认"是正常返回），不是 error
    const invokeRecord = ui.activeToolCalls.find((t) => t.name === 'invoke_skill');
    expect(invokeRecord).toBeDefined();
    expect(invokeRecord!.status).toBe('done');
    expect(invokeRecord!.result).toContain('已请求用户确认');
    // pendingSkillConfirms 应有 1 条
    expect(ui.pendingSkillConfirms).toHaveLength(1);
    const pending = ui.pendingSkillConfirms[0];
    expect(pending.tcId).toBe('tc1');
    expect(pending.slug).toBe('write-test');
    expect(pending.name).toBe('写单测');
    expect(pending.params.file).toBe('foo.ts');

    rt.stop();
    await sendPromise.catch(() => {});
  });

  it('case 4: 找不到 slug → 返回 error 列出可用 skill', async () => {
    const skill = mkSkill({ slug: 'tour', whenToUse: '用户问' });
    const rt = makeRuntime([skill]);
    await rt.init();

    const sendPromise = rt.send('x');
    await flush();
    const stream = streamHandlers.current!;

    stream.onDone('', [{
      id: 'tc1',
      name: 'invoke_skill',
      arguments: JSON.stringify({ slug: 'nonexistent' }),
    }]);
    await flush();
    await flush();

    const ui = rt.getUIState();
    const invokeRecord = ui.activeToolCalls.find((t) => t.name === 'invoke_skill');
    expect(invokeRecord).toBeDefined();
    expect(invokeRecord!.status).toBe('error');
    expect(invokeRecord!.result).toContain('找不到 skill "nonexistent"');
    expect(invokeRecord!.result).toContain('/tour'); // 列出当前可调

    rt.stop();
    await sendPromise.catch(() => {});
  });

  it('case 5: slug 为空 → 返回 error 提示不要带 / 前缀', async () => {
    const rt = makeRuntime([]);
    await rt.init();

    const sendPromise = rt.send('x');
    await flush();
    const stream = streamHandlers.current!;

    stream.onDone('', [{
      id: 'tc1',
      name: 'invoke_skill',
      arguments: JSON.stringify({ slug: '' }),
    }]);
    await flush();
    await flush();

    const ui = rt.getUIState();
    const invokeRecord = ui.activeToolCalls.find((t) => t.name === 'invoke_skill');
    expect(invokeRecord).toBeDefined();
    expect(invokeRecord!.status).toBe('error');
    expect(invokeRecord!.result).toContain('slug 不能为空');

    rt.stop();
    await sendPromise.catch(() => {});
  });
});
