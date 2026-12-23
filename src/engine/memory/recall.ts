/**
 * 两段式记忆召回
 *
 * Stage 1: scanMemoryHeaders() 扫 frontmatter 得到轻量 manifest
 * Stage 2: sideQuery(selector LLM) 从 manifest 里挑 top 5
 * Stage 3: 读被选中文件的完整内容 → 格式化成可注入 system prompt 的 block
 *
 * 对齐 CC `findRelevantMemories.ts`。Duck 的区别：
 *   - 没有独立的 "便宜 side model"，用同一个 LLMConfig
 *     （反正就是多一次小 API 调用，上游模型是用户自己买单的）
 *   - 用 prompt-based JSON 提取，不依赖 response_format.json_schema
 *     （国内模型支持度不一致）
 */

import type { LLMConfig } from '../types';
import { chat } from '../llm';
import { storageBackend } from '../storage';
import { memoryDirForEmployee } from './paths';
import { scanMemoryHeaders, formatMemoryManifest } from './scan';
import { parseFrontmatter } from './frontmatter';
import { memoryAge, memoryFreshnessText } from './age';
import {
  SELECT_MEMORIES_SYSTEM_PROMPT,
  SELECT_MEMORIES_BACKFILL_SYSTEM_PROMPT,
  buildSelectMemoriesUserPrompt,
  buildBackfillUserPrompt,
} from './prompts';
import type { Memory, MemoryHeader, MemoryType, RecallResult } from './types';

const MAX_RECALLED = 5;

/**
 * 从 LLM 返回的可能带 markdown 的文本里挖出 JSON 对象。
 * 尝试直接 parse → 尝试剥 ```json ... ``` → 找第一个 { 到对应 }
 */
function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {}
  // 剥 markdown code fence
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) {
    try { return JSON.parse(fence[1]); } catch {}
  }
  // 找第一个 { 到最后一个 }
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(trimmed.slice(first, last + 1)); } catch {}
  }
  return null;
}

async function selectRelevantMemories(
  query: string,
  headers: MemoryHeader[],
  llmConfig: LLMConfig,
  recentTools: readonly string[],
): Promise<string[]> {
  if (headers.length === 0) return [];
  const manifest = formatMemoryManifest(headers);
  const userPrompt = buildSelectMemoriesUserPrompt(query, manifest, recentTools);
  try {
    const response = await chat(llmConfig, [
      { role: 'system', content: SELECT_MEMORIES_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ]);
    const parsed = extractJson(response) as { selected?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.selected)) return [];
    const valid = new Set(headers.map((h) => h.filename));
    return parsed.selected
      .filter((x): x is string => typeof x === 'string')
      .filter((f) => valid.has(f))
      .slice(0, MAX_RECALLED);
  } catch (err) {
    console.warn('[memdir] selectRelevantMemories failed:', err);
    return [];
  }
}

/**
 * v0.4 C：backfill 第二轮 selector — 第一轮返回空时用更宽松的 prompt 再试。
 * 解决 telemetry 实证的 selector_empty 假阴性（占总 zero-hit 的 34%）。
 */
async function selectRelevantMemoriesBackfill(
  query: string,
  headers: MemoryHeader[],
  llmConfig: LLMConfig,
  recentTools: readonly string[],
): Promise<string[]> {
  if (headers.length === 0) return [];
  const manifest = formatMemoryManifest(headers);
  const userPrompt = buildBackfillUserPrompt(query, manifest, recentTools);
  try {
    const response = await chat(llmConfig, [
      { role: 'system', content: SELECT_MEMORIES_BACKFILL_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ]);
    const parsed = extractJson(response) as { selected?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.selected)) return [];
    const valid = new Set(headers.map((h) => h.filename));
    return parsed.selected
      .filter((x): x is string => typeof x === 'string')
      .filter((f) => valid.has(f))
      .slice(0, MAX_RECALLED);
  } catch (err) {
    console.warn('[memdir] backfill failed:', err);
    return [];
  }
}

async function readFullMemory(
  filePath: string,
): Promise<Memory | null> {
  try {
    const raw = await storageBackend.readFile(filePath);
    if (!raw) return null;
    const { frontmatter, body } = parseFrontmatter(raw);
    const filename = filePath.split('/').pop() || filePath;
    const mtimeIso = frontmatter.updated || frontmatter.created || '';
    const mtimeMs = Date.parse(mtimeIso) || 0;
    const type = frontmatter.type as MemoryType | undefined;
    return {
      filename,
      filePath,
      mtimeMs,
      description: frontmatter.description || null,
      name: frontmatter.name || null,
      type,
      frontmatter,
      body,
      raw,
    };
  } catch {
    return null;
  }
}

/**
 * 格式化召回的记忆为可注入 system prompt 的 `<relevant_memories>` 块。
 * 每条记忆带年龄 + （>1 天时）staleness warning。
 */
function formatForSystemPrompt(memories: Memory[]): string {
  if (memories.length === 0) return '';
  const blocks = memories.map((m) => {
    const stale = memoryFreshnessText(m.mtimeMs);
    const age = m.mtimeMs ? memoryAge(m.mtimeMs) : '';
    const header =
      `[${m.type || '?'}] ${m.name || m.filename}` +
      (age ? `（${age}记录）` : '');
    const staleLine = stale ? `\n> [!] ${stale}\n` : '';
    return `### ${header}${staleLine}\n${m.body}`;
  });
  return [
    '<relevant_memories>',
    '下面是你之前记住的、可能和当前问题相关的信息。每条都有年龄标记——',
    '旧的记忆要跟当前事实对照，不要当铁律。',
    '',
    blocks.join('\n\n---\n\n'),
    '</relevant_memories>',
  ].join('\n');
}

/**
 * 主入口。返回的 RecallResult 直接塞到 runtime.buildSystemPrompt 的一段即可。
 *
 * 失败策略：任何一步出错都返回空结果，不阻塞主流程。
 */
export interface RecallOptions {
  recentTools?: readonly string[];
  /** 可选：telemetry 事件的调用链 id */
  chainId?: string;
  chainDepth?: number;
}

export async function recallRelevantMemories(
  employeeId: string,
  query: string,
  llmConfig: LLMConfig,
  options: RecallOptions = {},
): Promise<RecallResult> {
  const recentTools = options.recentTools || [];
  const startedAt = Date.now();
  const trackEvent = (hits: number, totalScanned: number, reason?: string) => {
    import('../telemetry')
      .then(({ track }) =>
        track('memdir_recall', {
          hits,
          totalScanned,
          latencyMs: Date.now() - startedAt,
          reason: reason || 'ok',
          chainId: options.chainId || '',
          chainDepth: options.chainDepth ?? 0,
        }),
      )
      .catch(() => {});
  };
  try {
    const headers = await scanMemoryHeaders(employeeId);
    if (headers.length === 0) {
      trackEvent(0, 0, 'no_memdir');
      return { memories: [], systemPromptBlock: '' };
    }
    // 如果记忆总数 ≤ 3，直接全读全注入，省一次 LLM 调用
    let selected: MemoryHeader[];
    let finalReason = 'ok';
    if (headers.length <= 3) {
      selected = headers;
    } else {
      const filenames = await selectRelevantMemories(
        query,
        headers,
        llmConfig,
        recentTools,
      );
      if (filenames.length > 0) {
        const byName = new Map(headers.map((h) => [h.filename, h]));
        selected = filenames
          .map((f) => byName.get(f))
          .filter((h): h is MemoryHeader => !!h);
      } else {
        // v0.4 C：第一轮 selector 空 → backfill 第二轮（loosen prompt 再试）
        const backfillFilenames = await selectRelevantMemoriesBackfill(
          query,
          headers,
          llmConfig,
          recentTools,
        );
        if (backfillFilenames.length > 0) {
          const byName = new Map(headers.map((h) => [h.filename, h]));
          selected = backfillFilenames
            .map((f) => byName.get(f))
            .filter((h): h is MemoryHeader => !!h);
          finalReason = 'backfill_recovered';
        } else {
          // 两轮都空 = 真的没相关 → 记 selector_empty 但不强行 fallback 污染上下文
          trackEvent(0, headers.length, 'selector_empty');
          return { memories: [], systemPromptBlock: '' };
        }
      }
    }
    const dir = memoryDirForEmployee(employeeId);
    const memories = (
      await Promise.all(
        selected.map((h) => readFullMemory(`${dir}/${h.filename}`)),
      )
    ).filter((m): m is Memory => m !== null);
    trackEvent(memories.length, headers.length, finalReason);
    return {
      memories,
      systemPromptBlock: formatForSystemPrompt(memories),
    };
  } catch (err) {
    console.warn('[memdir] recall failed:', err);
    trackEvent(0, 0, 'error');
    return { memories: [], systemPromptBlock: '' };
  }
}
