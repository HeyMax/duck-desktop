/**
 * v0.3.0 task #26 端到端测试 — Skill 渐进式披露完整流程。
 *
 * 跟其他单测文件 (skill-hydration / skill-index-budget / invoke-skill /
 * skill-preferences) 互补不重复 — 这里跑**完整流程**确保各模块串起来工作正常。
 *
 * 覆盖 v0.3.0 验收标准里 vitest 可测的 6 个场景（场景 a "dada 主动建议 /tour"
 * 依赖真实 LLM 模型行为，留给 task #29 真机 dogfood 验）：
 *
 *   - 场景 b: sideEffects=none skill 自调走 silent path → recordSkillRun
 *   - 场景 c: sideEffects=low 默认 confirm 模式 → 登记 pendingSkillConfirms
 *   - 场景 d: skill 数 = 0 时 system prompt 无 skill 段
 *   - 场景 e: budget 截断（已被 skill-index-budget 重测，这里 sanity check）
 *   - 场景 f: 跑全套 vitest 不破（这个文件本身就是验证之一）
 *   - 场景 g: 老 v0.2.x 角色（无 v0.3 字段）升级零回归
 *
 * 场景 h（额外）: sideEffects=high 完整 confirm→execute 流程（人工调
 * confirmSkillInvocation 模拟用户点同意）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ===== mocks =====

const streamHandlers: {
  current: {
    onToken: (t: string) => void;
    onDone: (fullText: string, toolCalls?: unknown[], reasoning?: string) => void;
    onError: (err: Error) => void;
    signal?: AbortSignal;
  } | null;
} = { current: null };

// In-memory skill-preferences storage (跟 skill-preferences.test.ts 同套)
const skillPrefStore: Record<string, string> = {};

vi.mock('../storage', () => ({
  loadHistory: vi.fn(async () => []),
  saveHistory: vi.fn(async () => {}),
  loadMemory: vi.fn(async () => ({})),
  saveMemory: vi.fn(async () => {}),
  loadSkillPreferencesRaw: vi.fn(async (empId: string) => skillPrefStore[empId] ?? null),
  saveSkillPreferencesRaw: vi.fn(async (empId: string, content: string) => {
    skillPrefStore[empId] = content;
  }),
  // 给 mergeSkill / mergeScene 用（场景 g 老角色升级测试需要）
  DEFAULT_SCENE: {
    id: '', name: '', icon: '', description: '',
    createdAt: '', updatedAt: '',
    prompt: { system: '', fewShot: [] },
    output: { format: 'markdown', exportFormats: ['clipboard'] },
    memory: {},
    model: 'auto',
  },
  DEFAULT_SKILL: {
    parameters: [],
    whenToUse: undefined,
    disableModelInvocation: false,
    userInvocable: true,
    sideEffects: 'low' as const,
  },
  mergeSkill: vi.fn((parsed: any) => ({
    id: parsed.id || '',
    name: parsed.name || '',
    slug: parsed.slug || '',
    description: parsed.description || '',
    promptTemplate: parsed.promptTemplate || '',
    createdAt: parsed.createdAt || '1970-01-01T00:00:00.000Z',
    updatedAt: parsed.updatedAt || '1970-01-01T00:00:00.000Z',
    parameters: parsed.parameters ?? [],
    allowedTools: parsed.allowedTools,
    outputFormat: parsed.outputFormat,
    whenToUse: parsed.whenToUse,
    disableModelInvocation: parsed.disableModelInvocation ?? false,
    userInvocable: parsed.userInvocable ?? true,
    sideEffects: parsed.sideEffects ?? 'low',
  })),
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
  writeSingleMemory: vi.fn(async () => 'feedback_skill-rejection.md'),
}));

vi.mock('../compact', () => ({
  autoCompactIfNeeded: vi.fn(async (msgs: unknown) => ({
    compacted: false, messages: msgs, tokensBefore: 0, tokensAfter: 0,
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
  addTodo: vi.fn(), updateTodo: vi.fn(), loadTodos: vi.fn(async () => []),
}));

vi.mock('../llm', () => {
  class DuckLLMError extends Error {
    code: string;
    constructor(code: string, msg: string) { super(msg); this.code = code; }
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

import { DuckRuntime } from '../runtime';
import { buildSkillIndexBlock } from '../runtime';
import { loadSkillPreferences } from '../skill-preferences';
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

function makeRuntime(skills: Skill[], empId = 'e2e-emp'): DuckRuntime {
  const role: Role = {
    id: 'r', name: 'R', icon: '', description: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    prompt: { system: 'you are R', fewShot: [] },
    memory: {}, skills,
    output: {},
  } as unknown as Role;
  const emp: Employee = {
    id: empId, name: 'E', roleId: 'r', avatar: '', note: '',
    createdAt: '2026-01-01T00:00:00.000Z',
  } as unknown as Employee;
  const cfg: LLMConfig = {
    provider: 'kimi', model: 'k2.6', apiKey: 'k',
    baseURL: 'https://example.com/v1',
  } as unknown as LLMConfig;
  return new DuckRuntime(role, emp, cfg);
}

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

describe('v0.3.0 端到端 — skill 渐进式披露完整流程', () => {
  beforeEach(() => {
    streamHandlers.current = null;
    for (const k of Object.keys(skillPrefStore)) delete skillPrefStore[k];
    vi.clearAllMocks();
  });

  it('场景 b: sideEffects=none 自调走 silent 直接执行 + recordSkillRun', async () => {
    const skill = mkSkill({
      slug: 'tour', description: '导览', whenToUse: '用户问怎么用时',
      promptTemplate: 'Tour content', parameters: [],
      sideEffects: 'none',
    });
    const rt = makeRuntime([skill], 'emp-b');
    await rt.init();
    const sendPromise = rt.send('教我用');
    await flush();
    streamHandlers.current!.onDone('', [{
      id: 'tc-b1', name: 'invoke_skill',
      arguments: JSON.stringify({ slug: 'tour' }),
    }]);
    await flush();
    await flush();

    const ui = rt.getUIState();
    const inv = ui.activeToolCalls.find((t) => t.name === 'invoke_skill');
    expect(inv!.status).toBe('done');
    expect(inv!.result).toContain('Tour content');
    expect(ui.pendingSkillConfirms).toHaveLength(0); // 不走 confirm

    // 等一下让 fire-and-forget recordSkillRun 落盘
    await flush(); await flush();
    const prefs = await loadSkillPreferences('emp-b');
    expect(prefs.tour?.runCount).toBe(1);

    rt.stop();
    await sendPromise.catch(() => {});
  });

  it('场景 c: sideEffects=low 默认 confirm → 登记 pendingSkillConfirms', async () => {
    const skill = mkSkill({
      slug: 'code-review', description: '代码审查', whenToUse: '用户粘代码',
      promptTemplate: 'Review {{code}}',
      parameters: [{ name: 'code', label: '代码', type: 'textarea' }],
      sideEffects: 'low',
    });
    const rt = makeRuntime([skill], 'emp-c');
    await rt.init();
    const sendPromise = rt.send('帮看下');
    await flush();
    streamHandlers.current!.onDone('', [{
      id: 'tc-c1', name: 'invoke_skill',
      arguments: JSON.stringify({ slug: 'code-review', params: { code: 'foo()' } }),
    }]);
    await flush(); await flush();

    const ui = rt.getUIState();
    // low + 无 preferences → 默认 mode='confirm' → 登记 pendingSkillConfirms
    expect(ui.pendingSkillConfirms).toHaveLength(1);
    expect(ui.pendingSkillConfirms[0].slug).toBe('code-review');
    expect(ui.pendingSkillConfirms[0].params.code).toBe('foo()');

    rt.stop();
    await sendPromise.catch(() => {});
  });

  it('场景 d: skill 数 = 0 时 system prompt 无 skill 段（buildSkillIndexBlock 返回空）', () => {
    // 直接验 helper（已被 skill-index-budget 测过；这里做端到端 sanity）
    expect(buildSkillIndexBlock([])).toBe('');
    expect(buildSkillIndexBlock(undefined)).toBe('');
  });

  it('场景 e: budget 截断行为 sanity（详细边界由 skill-index-budget 覆盖）', () => {
    const skills: Skill[] = [];
    for (let i = 0; i < 60; i += 1) {
      skills.push(mkSkill({
        slug: `skill-${i}`, description: '描述 X 长一点占字符',
        whenToUse: `场景 ${i} 的详细触发条件描述`.repeat(8),
      }));
    }
    const block = buildSkillIndexBlock(skills);
    // 60 skill × 长 entry 必然超 4500 char → 截断
    expect(block.length).toBeLessThanOrEqual(5000);
    expect(block).toContain('因 token budget 截断');
  });

  it('场景 g: 老 v0.2.x 角色 skill 缺 v0.3 字段 → 行为零回归（不自调）', async () => {
    // 老 skill 无 whenToUse → 不进 L1 索引 → 模型不会自调
    const legacy = mkSkill({
      slug: 'old', description: '老 skill',
      // 无 whenToUse / sideEffects / disableModelInvocation
      whenToUse: undefined,
      sideEffects: undefined,
    });
    const block = buildSkillIndexBlock([legacy]);
    expect(block).toBe(''); // 没 whenToUse → 不入选
    // 行为等同 v0.2.x：模型完全不知道 skill 存在，用户仍可 /<slug> 显式调
  });

  it('场景 h: sideEffects=high 完整 confirm 流程 → 用户同意 → 执行', async () => {
    const skill = mkSkill({
      slug: 'deploy', name: '部署', description: '生产部署',
      whenToUse: '用户说部署',
      promptTemplate: 'Deploy to {{env}}',
      parameters: [{ name: 'env', label: '环境', type: 'text', defaultValue: 'prod' }],
      sideEffects: 'high',
    });
    const rt = makeRuntime([skill], 'emp-h');
    await rt.init();
    const sendPromise = rt.send('上线');
    await flush();

    // 模型 emit invoke_skill
    streamHandlers.current!.onDone('', [{
      id: 'tc-h1', name: 'invoke_skill',
      arguments: JSON.stringify({ slug: 'deploy', params: { env: 'prod' } }),
    }]);
    await flush(); await flush();

    // pendingSkillConfirms 应有 1 条
    expect(rt.getUIState().pendingSkillConfirms).toHaveLength(1);

    // 模拟用户点 "跑" → confirmSkillInvocation
    // 注意：confirmSkillInvocation 会调 invokeSkill → send() 开新 turn，
    // 这会再次进入 streamChat mock 永远 pending；我们检查的是状态转移而非完整 send 结果
    const confirmPromise = rt.confirmSkillInvocation('tc-h1');
    await flush();

    // pendingSkillConfirms 已被移除
    expect(rt.getUIState().pendingSkillConfirms).toHaveLength(0);

    // 偏好记 runCount=1
    await flush(); await flush();
    const prefs = await loadSkillPreferences('emp-h');
    expect(prefs.deploy?.runCount).toBe(1);

    rt.stop();
    await confirmPromise.catch(() => {});
    await sendPromise.catch(() => {});
  });

  it('场景 c-extension: sideEffects=low + 偏好升 silent 后 → 直接执行', async () => {
    // 先手动写偏好让该 skill 升 silent
    const { recordSkillRun } = await import('../skill-preferences');
    await recordSkillRun('emp-cs', 'review');
    await recordSkillRun('emp-cs', 'review');
    await recordSkillRun('emp-cs', 'review');

    const skill = mkSkill({
      slug: 'review', description: '审查', whenToUse: '审查时',
      promptTemplate: 'Review content',
      sideEffects: 'low',
    });
    const rt = makeRuntime([skill], 'emp-cs');
    await rt.init();
    const sendPromise = rt.send('帮看');
    await flush();
    streamHandlers.current!.onDone('', [{
      id: 'tc-cs1', name: 'invoke_skill',
      arguments: JSON.stringify({ slug: 'review' }),
    }]);
    await flush(); await flush();

    const ui = rt.getUIState();
    // low + preferences silent → silent path → 直接执行
    expect(ui.pendingSkillConfirms).toHaveLength(0);
    const inv = ui.activeToolCalls.find((t) => t.name === 'invoke_skill');
    expect(inv!.status).toBe('done');
    expect(inv!.result).toContain('Review content');

    // runCount 应该 +1（从 3 升到 4）
    await flush(); await flush();
    const prefs = await loadSkillPreferences('emp-cs');
    expect(prefs.review?.runCount).toBe(4);

    rt.stop();
    await sendPromise.catch(() => {});
  });
});
