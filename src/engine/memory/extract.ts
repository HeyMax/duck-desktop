/**
 * 结构化记忆提取
 *
 * 对齐 CC `services/extractMemories/extractMemories.ts`，但简化：
 *   - CC 用 forked agent + file write tool；达客用一次 chat() 返回结构化 JSON
 *   - CC 跟主对话共享 prompt cache；达客付全量 input token（国内模型便宜）
 *   - CC 有 cursor / 节流 / 尾随调用 coalescing；达客目前一轮一跑
 *
 * 调用时机：runtime.send() 的 turn 结束后（assistant 给出最终文本后），
 * 后台 fire-and-forget，失败不影响用户体验。
 */

import type { LLMConfig } from '../types';
import { chat } from '../llm';
import { storageBackend } from '../storage';
import { memoryDirForEmployee, toMemoryFilename } from './paths';
import { scanMemoryHeaders, formatMemoryManifest } from './scan';
import { parseFrontmatter, serializeFrontmatter } from './frontmatter';
import {
  EXTRACT_MEMORIES_SYSTEM_PROMPT,
  buildExtractUserPrompt,
} from './prompts';
import type {
  ExtractionResult,
  MemoryType,
} from './types';
import { MEMORY_TYPES } from './types';

const MAX_NEW_PER_TURN = 3;

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {}
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) {
    try { return JSON.parse(fence[1]); } catch {}
  }
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(trimmed.slice(first, last + 1)); } catch {}
  }
  return null;
}

function parseType(raw: unknown): MemoryType | null {
  if (typeof raw !== 'string') return null;
  return (MEMORY_TYPES as readonly string[]).includes(raw)
    ? (raw as MemoryType)
    : null;
}

function sanitizeExtracted(raw: unknown): ExtractionResult {
  const result: ExtractionResult = {
    newMemories: [],
    updates: [],
    nothingWorthSaving: false,
  };
  if (!raw || typeof raw !== 'object') return result;
  const obj = raw as Record<string, unknown>;
  if (obj.nothing_worth_saving === true) {
    result.nothingWorthSaving = true;
  }
  if (Array.isArray(obj.new_memories)) {
    for (const item of obj.new_memories.slice(0, MAX_NEW_PER_TURN)) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const type = parseType(m.type);
      if (!type) continue;
      const name = typeof m.name === 'string' ? m.name.trim() : '';
      const description =
        typeof m.description === 'string' ? m.description.trim() : '';
      const body = typeof m.body === 'string' ? m.body.trim() : '';
      if (!name || !description || !body) continue;
      result.newMemories.push({
        type,
        name: name.slice(0, 80),
        description: description.slice(0, 200),
        body: body.slice(0, 4000),
      });
    }
  }
  if (Array.isArray(obj.updates)) {
    for (const item of obj.updates.slice(0, 3)) {
      if (!item || typeof item !== 'object') continue;
      const u = item as Record<string, unknown>;
      const filename = typeof u.filename === 'string' ? u.filename : '';
      const newBody = typeof u.new_body === 'string' ? u.new_body : '';
      if (!filename || !filename.endsWith('.md')) continue;
      if (!newBody.trim()) continue;
      result.updates.push({ filename, newBody: newBody.slice(0, 4000) });
    }
  }
  return result;
}

/**
 * 把对话转成给 extraction LLM 看的简洁文本。
 * 只保留 role + content（剥 attachments / tool_calls 元数据），
 * 截断超长内容避免 extraction token 费爆。
 */
function formatConversationExcerpt(
  messages: Array<{ role: string; content: string }>,
  maxChars = 6000,
): string {
  const lines: string[] = [];
  let total = 0;
  // 最近的对话在末尾，倒着遍历优先保留最近的
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const role = m.role === 'user' ? '用户' : '员工';
    const content = (m.content || '').slice(0, 1500);
    const line = `${role}: ${content}`;
    if (total + line.length > maxChars) break;
    lines.unshift(line);
    total += line.length;
  }
  return lines.join('\n\n');
}

/**
 * 写一条记忆到磁盘（单条直写，给 distillFeedback 这类不经 LLM 提取
 * 的调用方用）。同一个 (type, name) 会覆盖旧文件。
 *
 * 返回写入的 filename 或 null（失败）。
 */
export async function writeSingleMemory(
  employeeId: string,
  type: MemoryType,
  name: string,
  description: string,
  body: string,
): Promise<string | null> {
  const dir = memoryDirForEmployee(employeeId);
  const filename = toMemoryFilename(type, name);
  const filePath = `${dir}/${filename}`;
  const now = new Date().toISOString();
  // 如果已存在，保留 created 时间戳
  let created = now;
  try {
    const existing = await storageBackend.readFile(filePath);
    if (existing) {
      const { frontmatter } = parseFrontmatter(existing);
      if (frontmatter.created) created = frontmatter.created;
    }
  } catch {
    /* ignore */
  }
  const fm: Record<string, string> = {
    name: name.slice(0, 80),
    description: description.slice(0, 200),
    type,
    created,
    updated: now,
  };
  const content = serializeFrontmatter(fm, body.slice(0, 4000));
  try {
    await storageBackend.writeFile(filePath, content);
    return filename;
  } catch (err) {
    console.warn('[memdir] writeSingleMemory failed:', filename, err);
    return null;
  }
}

/**
 * 把提取出来的结构化记忆落盘。每条一个 .md 文件，带 frontmatter。
 *
 * 返回实际写入的文件列表（filename）供调用方记 telemetry。
 */
async function persistExtracted(
  employeeId: string,
  extracted: ExtractionResult,
): Promise<string[]> {
  const written: string[] = [];
  const dir = memoryDirForEmployee(employeeId);
  const now = new Date().toISOString();

  for (const mem of extracted.newMemories) {
    const filename = toMemoryFilename(mem.type, mem.name);
    const filePath = `${dir}/${filename}`;
    const fm: Record<string, string> = {
      name: mem.name,
      description: mem.description,
      type: mem.type,
      created: now,
      updated: now,
    };
    const content = serializeFrontmatter(fm, mem.body);
    try {
      await storageBackend.writeFile(filePath, content);
      written.push(filename);
    } catch (err) {
      console.warn('[memdir] write new memory failed:', filename, err);
    }
  }

  for (const update of extracted.updates) {
    const filePath = `${dir}/${update.filename}`;
    try {
      const existing = await storageBackend.readFile(filePath);
      if (!existing) continue;
      const { frontmatter } = parseFrontmatter(existing);
      frontmatter.updated = now;
      const content = serializeFrontmatter(frontmatter, update.newBody);
      await storageBackend.writeFile(filePath, content);
      written.push(update.filename);
    } catch (err) {
      console.warn('[memdir] update memory failed:', update.filename, err);
    }
  }

  return written;
}

export interface ExtractOptions {
  /** 员工 id，决定记忆目录 */
  employeeId: string;
  /** 最近一轮的对话（至少要包含 user 最新输入 + assistant 最新回复） */
  recentMessages: Array<{ role: string; content: string }>;
  /** LLM 配置 */
  llmConfig: LLMConfig;
  /** 可选：telemetry 事件的调用链 id */
  chainId?: string;
  chainDepth?: number;
}

export interface ExtractOutcome {
  /** 是否实际跑了（目录下内容/模型错误等 skip 会返回 false） */
  ran: boolean;
  /** 模型返回的 raw JSON（debug 用） */
  rawJson?: unknown;
  /** 实际写盘的文件名列表 */
  writtenFiles: string[];
  /** 模型显式说"没啥值得存" */
  nothingWorthSaving: boolean;
  /** 错误信息（若有） */
  error?: string;
}

/**
 * 主入口：从最近一轮对话里提取记忆，落盘。
 *
 * 设计原则：
 *   - fire-and-forget 友好：调用方 await 或不 await 都行
 *   - 失败不抛：所有错误捕获后返回 ExtractOutcome
 *   - 幂等性：同一对话片段跑两次会生成两个文件（靠 name slug + timestamp 区分）
 */
export async function extractMemoriesFromTurn(
  opts: ExtractOptions,
): Promise<ExtractOutcome> {
  const { employeeId, recentMessages, llmConfig } = opts;
  const startedAt = Date.now();
  const outcome: ExtractOutcome = {
    ran: false,
    writtenFiles: [],
    nothingWorthSaving: false,
  };
  const trackEvent = () => {
    import('../telemetry')
      .then(({ track }) =>
        track('memdir_extract', {
          ran: outcome.ran,
          newCount: outcome.writtenFiles.length,
          nothingWorthSaving: outcome.nothingWorthSaving,
          hasError: !!outcome.error,
          errorKind: outcome.error ? outcome.error.slice(0, 80) : '',
          latencyMs: Date.now() - startedAt,
          chainId: opts.chainId || '',
          chainDepth: opts.chainDepth ?? 0,
        }),
      )
      .catch(() => {});
  };
  if (!recentMessages || recentMessages.length === 0) {
    outcome.error = 'no messages';
    trackEvent();
    return outcome;
  }
  try {
    const existingHeaders = await scanMemoryHeaders(employeeId);
    const manifest = formatMemoryManifest(existingHeaders);
    const excerpt = formatConversationExcerpt(recentMessages);
    if (!excerpt) {
      outcome.error = 'empty excerpt';
      trackEvent();
      return outcome;
    }
    const response = await chat(llmConfig, [
      { role: 'system', content: EXTRACT_MEMORIES_SYSTEM_PROMPT },
      { role: 'user', content: buildExtractUserPrompt(excerpt, manifest) },
    ]);
    outcome.ran = true;
    const parsed = extractJson(response);
    outcome.rawJson = parsed;
    if (!parsed) {
      outcome.error = 'no json in response';
      trackEvent();
      return outcome;
    }
    const extracted = sanitizeExtracted(parsed);
    outcome.nothingWorthSaving = extracted.nothingWorthSaving === true;
    if (extracted.newMemories.length === 0 && extracted.updates.length === 0) {
      trackEvent();
      return outcome;
    }
    const written = await persistExtracted(employeeId, extracted);
    outcome.writtenFiles = written;
    trackEvent();
    return outcome;
  } catch (err) {
    outcome.error = err instanceof Error ? err.message : String(err);
    trackEvent();
    return outcome;
  }
}
