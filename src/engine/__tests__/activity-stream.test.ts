/**
 * v0.8 工作台动作流测试。
 *
 * 两部分：
 * 1) 纯函数：summarizeToolCall / toolFilePath / toolPersonaProposal / touchedFileFromActivity
 *    —— 动作流摘要、文件路径抽取、角色飞轮提案、TouchedFile 派生的确定性验证。
 * 2) 集成：用可控的 mock LLM 驱动真实 DuckRuntime，断言一次工具调用会把动作
 *    （带 persona 归属 + 人话摘要 + 路径）注入 uiState.activity —— 这是浏览器测不到、
 *    需要「agent 真的跑一轮」才能验的行为。
 *
 * mock 范式沿用 runtime-live-inject.test.ts：storage/llm/pet/telemetry/... 全 mock，
 * streamChat 用 module-level handler 暴露，测试手动 emit LLM 返回。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
  autoCompactIfNeeded: vi.fn(async (msgs: unknown) => ({ compacted: false, messages: msgs, tokensBefore: 0, tokensAfter: 0 })),
}));
vi.mock('../telemetry', () => ({ track: vi.fn() }));
vi.mock('../logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }, setLogEmployee: vi.fn() }));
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
vi.mock('../todos', () => ({ addTodo: vi.fn(), updateTodo: vi.fn(), loadTodos: vi.fn(async () => []) }));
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
        handlers: { onToken: (t: string) => void; onDone: (f: string, tc?: unknown[]) => void; onError: (e: Error) => void },
        signal: AbortSignal,
      ) => {
        streamHandlers.current = { ...handlers, signal };
        signal?.addEventListener('abort', () => handlers.onError(new DOMException('aborted', 'AbortError')));
        return new Promise<void>(() => {});
      },
    ),
  };
});
vi.mock('../../presets/grounding-preamble.md?raw', () => ({ default: 'PREAMBLE' }));

import {
  DuckRuntime,
  summarizeToolCall,
  toolFilePath,
  toolPersonaProposal,
  touchedFileFromActivity,
  extractWrittenPaths,
} from '../runtime';
import type { Role, Employee, LLMConfig, ToolCallRecord, ActivityEntry } from '../types';

const tc = (over: Partial<ToolCallRecord>): ToolCallRecord => ({
  id: 't1',
  name: 'read_file',
  arguments: {},
  status: 'done',
  ...over,
});

// ============ 1) 纯函数 ============
describe('动作流纯函数', () => {
  it('summarizeToolCall：常见工具压成人话一行', () => {
    expect(summarizeToolCall(tc({ name: 'read_file', arguments: { path: '~/a.txt' } }))).toBe('读取 ~/a.txt');
    expect(summarizeToolCall(tc({ name: 'write_file', arguments: { path: '~/b.md' } }))).toBe('写入 ~/b.md');
    expect(summarizeToolCall(tc({ name: 'edit_file', arguments: { path: '~/c.ts' } }))).toBe('编辑 ~/c.ts');
    expect(summarizeToolCall(tc({ name: 'web_search', arguments: { query: '光模块' } }))).toBe('联网搜索 光模块');
    expect(summarizeToolCall(tc({ name: 'delegate_to_employee', arguments: { employee_name: '银行经理' } }))).toBe('委派给 银行经理');
    expect(summarizeToolCall(tc({ name: 'spawn_subagent', arguments: { subagent_type: 'researcher' } }))).toBe('启动子 agent（researcher）');
    expect(summarizeToolCall(tc({ name: 'spawn_subagent', arguments: { persona_name: '财报分析师' } }))).toBe('组建临时成员「财报分析师」');
  });

  it('toolFilePath：只在文件类工具上抽路径', () => {
    expect(toolFilePath(tc({ name: 'read_file', arguments: { path: '~/a.txt' } }))).toBe('~/a.txt');
    expect(toolFilePath(tc({ name: 'web_search', arguments: { query: 'x' } }))).toBeUndefined();
    expect(toolFilePath(tc({ name: 'read_file', arguments: {} }))).toBeUndefined();
  });

  it('toolPersonaProposal：name+prompt 齐才出提案', () => {
    expect(toolPersonaProposal(tc({ name: 'spawn_subagent', arguments: { persona_name: 'X', persona_prompt: 'p' } }))).toEqual({ name: 'X', prompt: 'p' });
    expect(toolPersonaProposal(tc({ name: 'spawn_subagent', arguments: { persona_name: 'X' } }))).toBeUndefined();
    expect(toolPersonaProposal(tc({ name: 'read_file', arguments: { persona_name: 'X', persona_prompt: 'p' } }))).toBeUndefined();
  });

  it('extractWrittenPaths：从 run_command 脚本里扫出产出的可交付文件', () => {
    // 真实场景：cat 一段 python-docx 脚本，里面 doc.save 到桌面
    const cmd = `cat << 'PYEOF' > /tmp/gen.py\nfrom docx import Document\ndoc.save('/Users/x/Desktop/中国石油2025年各板块业务分析.docx')\nPYEOF\npython3 /tmp/gen.py`;
    expect(extractWrittenPaths(tc({ name: 'run_command', arguments: { command: cmd } }))).toContain(
      '/Users/x/Desktop/中国石油2025年各板块业务分析.docx',
    );
    // 从结果 stdout 里也能扫（脚本 print 了路径）
    expect(
      extractWrittenPaths(tc({ name: 'run_command', arguments: { command: 'python3 a.py' }, result: 'SAVED ~/Desktop/report.xlsx' })),
    ).toContain('~/Desktop/report.xlsx');
    // 非 run_command / 无可交付路径 → 空
    expect(extractWrittenPaths(tc({ name: 'read_file', arguments: { path: '~/a.docx' } }))).toEqual([]);
    expect(extractWrittenPaths(tc({ name: 'run_command', arguments: { command: 'ls -la' } }))).toEqual([]);
  });

  it('touchedFileFromActivity：done 的文件工具派生 TouchedFile，op 正确', () => {
    const base: ActivityEntry = { id: 'a', ts: 1, agentId: 'e', agentName: '小测', kind: 'tool', summary: '', status: 'done' };
    expect(touchedFileFromActivity({ ...base, toolName: 'write_file', path: '~/b' })?.op).toBe('write');
    expect(touchedFileFromActivity({ ...base, toolName: 'edit_file', path: '~/c' })?.op).toBe('edit');
    expect(touchedFileFromActivity({ ...base, toolName: 'read_file', path: '~/a' })?.op).toBe('read');
    // running / 非文件工具 / 无 path → 不派生
    expect(touchedFileFromActivity({ ...base, toolName: 'read_file', path: '~/a', status: 'running' })).toBeUndefined();
    expect(touchedFileFromActivity({ ...base, toolName: 'web_search', path: undefined })).toBeUndefined();
  });
});

// ============ 2) 集成：mock LLM 驱动真实 runtime ============
function makeRuntime(): DuckRuntime {
  const role = {
    id: 'r', name: '测试角色', icon: 't', description: 'd',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    prompt: { system: 'sys', fewShot: [] }, memory: {}, tools: [], skills: [], output: {},
  } as unknown as Role;
  const emp = { id: 'emp-1', name: '小测', roleId: 'r', avatar: '鸭', note: '', createdAt: '2026-01-01T00:00:00.000Z' } as unknown as Employee;
  const cfg = { provider: 'kimi', model: 'k2.6', apiKey: 'k', baseURL: 'https://x/v1' } as unknown as LLMConfig;
  return new DuckRuntime(role, emp, cfg);
}
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); };

describe('集成：工具调用注入 activity 流', () => {
  beforeEach(() => {
    streamHandlers.current = null;
    vi.clearAllMocks();
  });

  it('一次工具调用 → activity 出现带摘要+归属+路径的条目', async () => {
    const rt = makeRuntime();
    await rt.init();

    const send = rt.send('帮我看下文件');
    await flush();
    // 第一轮 LLM 返回一个 read_file 工具调用
    streamHandlers.current!.onDone('', [{ id: 'tc1', name: 'read_file', arguments: '{"path":"~/a.txt"}' }]);
    await flush();
    await flush();

    const act = rt.getUIState().activity;
    const entry = act.find((e) => e.toolName === 'read_file');
    expect(entry, 'activity 里应有 read_file 条目').toBeTruthy();
    expect(entry!.summary).toBe('读取 ~/a.txt');
    expect(entry!.agentName).toBe('小测'); // persona 归属：主 agent 用自己的名字
    expect(entry!.path).toBe('~/a.txt');
    expect(entry!.kind).toBe('tool');

    rt.stop();
    await send.catch(() => {});
  });
});
