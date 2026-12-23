/**
 * v0.4-C：memdir recall backfill 单测
 *
 * 覆盖 4 层 recall 流程：
 *   1. no_memdir: 员工没记忆文件 → 空结果
 *   2. ≤ 3 headers: 全读全注入，不走 selector
 *   3. L1 selector 返回非空 → 直接用，无 backfill
 *   4. L1 selector 空 → L2 backfill 救场（finalReason='backfill_recovered'）
 *   5. L1 + L2 都空 → selector_empty，无 fallback 污染
 *
 * 验证 telemetry reason 字段精确反映各分支，方便线上观测改善效果。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ===== mock storage：内存 + 可控 =====
const memdirFiles = new Map<string, string>();

vi.mock('../storage', () => ({
  storageBackend: {
    listFiles: vi.fn(async (dir: string) => {
      const prefix = dir.endsWith('/') ? dir : dir + '/';
      return [...memdirFiles.keys()]
        .filter((p) => p.startsWith(prefix))
        .map((p) => p.slice(prefix.length))
        .filter((n) => !n.includes('/')); // 只列直接子项
    }),
    readFile: vi.fn(async (path: string) => memdirFiles.get(path) ?? null),
  },
}));

// ===== mock chat（顺序返回 L1 / L2 不同 response）=====
let chatResponses: string[] = [];
let chatCallLog: Array<{ systemMention: string }> = [];

vi.mock('../llm', () => ({
  chat: vi.fn(async (_config, messages: Array<{ role: string; content: string }>) => {
    const sys = messages.find((m) => m.role === 'system')?.content || '';
    chatCallLog.push({
      systemMention: sys.includes('backfill') ? 'backfill' : 'primary',
    });
    if (chatResponses.length === 0) {
      throw new Error('test setup: 没准备 chat response 但 chat 被调');
    }
    return chatResponses.shift()!;
  }),
}));

// ===== mock telemetry：捕获 reason / hits 用于断言 =====
const trackLog: Array<{ event: string; props: Record<string, unknown> }> = [];
vi.mock('../telemetry', () => ({
  track: vi.fn((event: string, props: Record<string, unknown>) => {
    trackLog.push({ event, props });
  }),
}));

import { recallRelevantMemories } from '../memory/recall';
import { memoryDirForEmployee } from '../memory/paths';

const EMP_ID = 'test-employee-x';
const DIR = memoryDirForEmployee(EMP_ID);

function fmHeader(name: string, type: string, desc: string, dateIso: string): string {
  return `---
name: ${name}
description: ${desc}
metadata:
  type: ${type}
updated: ${dateIso}
---

# ${name}

Memory body here.`;
}

function seedMemory(filename: string, content: string): void {
  memdirFiles.set(`${DIR}/${filename}`, content);
}

const DUMMY_LLM_CONFIG = {
  provider: 'deepseek' as const,
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-chat',
};

beforeEach(() => {
  memdirFiles.clear();
  chatResponses = [];
  chatCallLog = [];
  trackLog.length = 0;
});

describe('v0.4-C memdir recall backfill', () => {
  it('no_memdir: 没记忆文件 → 空结果 + reason=no_memdir', async () => {
    const r = await recallRelevantMemories(EMP_ID, '随便一个 query', DUMMY_LLM_CONFIG);
    expect(r.memories).toEqual([]);
    expect(r.systemPromptBlock).toBe('');
    // 等 telemetry 异步 track 完成
    await new Promise((res) => setTimeout(res, 10));
    expect(trackLog.length).toBe(1);
    expect(trackLog[0].props.reason).toBe('no_memdir');
    expect(trackLog[0].props.hits).toBe(0);
    expect(chatCallLog).toEqual([]); // 没记忆完全不调 LLM
  });

  it('≤ 3 headers: 全读全注入，不走 selector', async () => {
    seedMemory('a.md', fmHeader('a', 'user', 'user role', '2026-05-01T00:00:00Z'));
    seedMemory('b.md', fmHeader('b', 'feedback', 'pref', '2026-05-02T00:00:00Z'));
    const r = await recallRelevantMemories(EMP_ID, 'query', DUMMY_LLM_CONFIG);
    expect(r.memories.length).toBe(2);
    await new Promise((res) => setTimeout(res, 10));
    expect(trackLog[0].props.hits).toBe(2);
    expect(trackLog[0].props.reason).toBe('ok');
    expect(chatCallLog).toEqual([]); // <= 3 跳过 selector
  });

  it('L1 selector 返回非空 → 直接用，不走 backfill', async () => {
    for (let i = 1; i <= 5; i++) {
      seedMemory(`m${i}.md`, fmHeader(`m${i}`, 'user', `desc ${i}`, `2026-05-0${i}T00:00:00Z`));
    }
    chatResponses = ['{"selected": ["m1.md", "m2.md"]}'];
    const r = await recallRelevantMemories(EMP_ID, 'query', DUMMY_LLM_CONFIG);
    expect(r.memories.length).toBe(2);
    expect(r.memories.map((m) => m.filename).sort()).toEqual(['m1.md', 'm2.md']);
    await new Promise((res) => setTimeout(res, 10));
    expect(trackLog[0].props.reason).toBe('ok');
    expect(trackLog[0].props.hits).toBe(2);
    expect(chatCallLog.length).toBe(1);
    expect(chatCallLog[0].systemMention).toBe('primary');
  });

  it('L1 空 → L2 backfill 救场 → reason=backfill_recovered', async () => {
    for (let i = 1; i <= 5; i++) {
      seedMemory(`m${i}.md`, fmHeader(`m${i}`, 'user', `desc ${i}`, `2026-05-0${i}T00:00:00Z`));
    }
    chatResponses = [
      '{"selected": []}', // L1 selector 空
      '{"selected": ["m3.md"]}', // L2 backfill 救场
    ];
    const r = await recallRelevantMemories(EMP_ID, 'query', DUMMY_LLM_CONFIG);
    expect(r.memories.length).toBe(1);
    expect(r.memories[0].filename).toBe('m3.md');
    await new Promise((res) => setTimeout(res, 10));
    expect(trackLog[0].props.reason).toBe('backfill_recovered');
    expect(trackLog[0].props.hits).toBe(1);
    expect(chatCallLog.length).toBe(2);
    expect(chatCallLog[0].systemMention).toBe('primary');
    expect(chatCallLog[1].systemMention).toBe('backfill');
  });

  it('L1 + L2 都空 → 空结果 + reason=selector_empty（不污染上下文）', async () => {
    for (let i = 1; i <= 5; i++) {
      seedMemory(`m${i}.md`, fmHeader(`m${i}`, 'user', `desc ${i}`, `2026-05-0${i}T00:00:00Z`));
    }
    chatResponses = ['{"selected": []}', '{"selected": []}'];
    const r = await recallRelevantMemories(EMP_ID, 'query', DUMMY_LLM_CONFIG);
    expect(r.memories).toEqual([]);
    expect(r.systemPromptBlock).toBe('');
    await new Promise((res) => setTimeout(res, 10));
    expect(trackLog[0].props.reason).toBe('selector_empty');
    expect(trackLog[0].props.hits).toBe(0);
    expect(chatCallLog.length).toBe(2);
  });

  it('L1 返回无效 JSON → backfill 触发救场', async () => {
    for (let i = 1; i <= 5; i++) {
      seedMemory(`m${i}.md`, fmHeader(`m${i}`, 'user', `desc ${i}`, `2026-05-0${i}T00:00:00Z`));
    }
    chatResponses = [
      'totally garbage not json',
      '{"selected": ["m1.md", "m2.md"]}',
    ];
    const r = await recallRelevantMemories(EMP_ID, 'query', DUMMY_LLM_CONFIG);
    expect(r.memories.length).toBe(2);
    await new Promise((res) => setTimeout(res, 10));
    expect(trackLog[0].props.reason).toBe('backfill_recovered');
    expect(chatCallLog.length).toBe(2);
  });

  it('L1 返回 filename 全部不在 manifest → backfill 触发', async () => {
    for (let i = 1; i <= 5; i++) {
      seedMemory(`m${i}.md`, fmHeader(`m${i}`, 'user', `desc ${i}`, `2026-05-0${i}T00:00:00Z`));
    }
    chatResponses = [
      '{"selected": ["non-existent.md", "fake.md"]}', // 都被 valid set 过滤掉
      '{"selected": ["m1.md"]}',
    ];
    const r = await recallRelevantMemories(EMP_ID, 'query', DUMMY_LLM_CONFIG);
    expect(r.memories.length).toBe(1);
    expect(r.memories[0].filename).toBe('m1.md');
    await new Promise((res) => setTimeout(res, 10));
    expect(trackLog[0].props.reason).toBe('backfill_recovered');
  });
});
