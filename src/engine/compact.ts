/**
 * 上下文自动压缩（autocompact）
 *
 * 对齐 Claude Code `services/compact/autoCompact.ts` 的核心思想，但精简到
 * Duck MVP 的规模：
 *
 *   1. 估算当前 llmMessages 的 token 占用
 *   2. 超过阈值（默认 context window 的 80%）→ 触发压缩
 *   3. 保留最后 N 条消息 + 把前面的历史用 sideQuery 压缩成一段摘要
 *   4. 插入一个 <compact_boundary> 标记，下次再压缩时从这个标记后算起
 *   5. 返回新的 llmMessages 数组，runtime 直接替换即可
 *
 * CC 的版本有 ~1700 行，包含 circuit breaker / prompt cache 重建 /
 * microcompact / session memory compact 等。Duck 的版本只解决最关键的
 * 需求："长对话不要直接炸，能继续聊下去"。
 *
 * 使用：在 runtime.send() 构造 llmMessages 之后、streamOnce 之前调用。
 *
 *   llmMessages = await autoCompactIfNeeded(llmMessages, this.llmConfig)
 */

import type { LLMConfig } from './types';
import { chat } from './llm';

// ============================================================================
// Token 估算
// ============================================================================

/**
 * 粗略估算一段文本的 token 数。
 *
 * 不走真实 tokenizer（tiktoken / qwen-tokenizer 都要额外依赖、都不准确覆盖
 * 国内模型），用一个保守的 **混合语言启发式**：
 *   - ASCII 字符：~4 char / token
 *   - CJK 字符：~1.5 char / token（1 汉字 ≈ 1.5-2 token 给国内模型）
 *   - 空白字符：几乎不占 token
 *
 * 这个估算**偏高**是故意的 —— 宁可早压缩一次，也不要晚压缩一次导致
 * LLM 返回 context_length_exceeded。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) || 0;
    if (code < 128) {
      if (ch !== ' ' && ch !== '\t' && ch !== '\n') ascii++;
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      cjk++;
    } else {
      other++;
    }
  }
  // ascii / 4 + cjk / 1.5 + other / 2，向上取整
  return Math.ceil(ascii / 4 + cjk / 1.5 + other / 2);
}

/**
 * 估算一组 OpenAI-format 消息的总 token 数。
 * 每条消息带 ~4 token 的结构化开销（role、delimiters）。
 */
export function estimateMessagesTokens(
  messages: Array<{ role: string; content: unknown }>,
): number {
  let total = 0;
  for (const m of messages) {
    total += 4; // per-message overhead
    total += estimateTokens(String(m.role));
    if (typeof m.content === 'string') {
      total += estimateTokens(m.content);
    } else if (Array.isArray(m.content)) {
      // multimodal parts
      for (const part of m.content) {
        if (typeof part === 'object' && part !== null) {
          const p = part as { type?: string; text?: string; image_url?: unknown };
          if (p.type === 'text' && typeof p.text === 'string') {
            total += estimateTokens(p.text);
          } else if (p.type === 'image_url') {
            total += 1000; // 保守假设一张 image 占 1000 token
          }
        }
      }
    }
  }
  return total;
}

// ============================================================================
// Context window 表
// ============================================================================

/**
 * 按 model id 猜 context window（token 数）。遇到未知 model 时回退到 32K
 * —— 保守估计，不会让我们错过一次压缩时机。
 *
 * 常见模型的 context window（2026-04 时点，最新值见各家官网）：
 *   - Claude 3.5/4 Sonnet: 200K
 *   - GPT-4o / 4.1: 128K-1M
 *   - DeepSeek-V3: 64K
 *   - Qwen3 Coder Plus: 256K
 *   - Qwen3 Max: 32K-128K
 *   - GLM-4.6: 128K
 *   - Kimi K2: 200K
 *   - MiniMax M2.7: 200K
 *   - Ollama（本地）: 取决于模型，保守给 8K
 */
export function getContextWindowForModel(model: string): number {
  const m = model.toLowerCase();
  // Claude
  if (m.includes('claude-3-5') || m.includes('claude-4') || m.includes('claude-3.5') || m.includes('claude-3.7')) {
    return 200_000;
  }
  if (m.includes('claude')) return 200_000;
  // GPT
  if (m.includes('gpt-4o') || m.includes('gpt-4.1') || m.includes('gpt-4-turbo')) return 128_000;
  if (m.includes('gpt-4')) return 32_000;
  if (m.includes('gpt-3.5')) return 16_000;
  // DeepSeek
  if (m.includes('deepseek-v3') || m.includes('deepseek-v2')) return 64_000;
  if (m.includes('deepseek')) return 32_000;
  // Qwen
  if (m.includes('qwen3-coder') || m.includes('qwen2.5-coder')) return 256_000;
  if (m.includes('qwen3-max') || m.includes('qwen-max')) return 32_000;
  if (m.includes('qwen3') || m.includes('qwen2')) return 128_000;
  // GLM
  if (m.includes('glm-4.6') || m.includes('glm-4-plus')) return 128_000;
  if (m.includes('glm-4')) return 128_000;
  if (m.includes('glm')) return 32_000;
  // MiniMax
  if (m.includes('minimax-m') || m.includes('minimax-text') || m.includes('abab')) return 200_000;
  // Kimi / Moonshot
  if (m.includes('kimi') || m.includes('moonshot')) return 128_000;
  // Ollama 本地
  if (m.includes('llama') || m.includes('mistral') || m.includes('phi')) return 8_000;
  // 未知 → 保守
  return 32_000;
}

// ============================================================================
// 压缩逻辑
// ============================================================================

/** 保留最后多少条消息不压缩。保底 6 条就能留住最近 2-3 轮对话 */
const KEEP_TAIL_MESSAGES = 6;

/** 触发阈值：当 token 占用超过 context window 的这个比例时压缩 */
const COMPACT_THRESHOLD_RATIO = 0.7;

/** 压缩后的摘要最多多长（token），超过这个值说明 sideQuery 没起作用 */
const MAX_SUMMARY_TOKENS = 1500;

/** compact boundary 标记，runtime / UI 可以识别这个 pattern 来显示"已压缩" */
export const COMPACT_BOUNDARY_PREFIX = '[compact boundary: ';

// ============================================================================
// Circuit breaker
// ============================================================================
//
// 防止 summarizer 连续失败时每轮都白跑一次 LLM 调用。模式：
//   - 连续 N 次失败 → 进入 cooldown，之后的 autoCompactIfNeeded 直接跳过
//   - cooldown 结束或者有一次成功 → 重置计数
//
// 状态是 module-level 的 —— 所有 DuckRuntime 实例共享。考虑到同一个用户
// 的所有员工用的是同一个 LLM endpoint，一个失败基本预示着别的员工也会
// 失败，共享 circuit breaker 更合理。

const MAX_CONSECUTIVE_FAILS = 3;
const COOLDOWN_MS = 10 * 60 * 1000; // 10 分钟

let consecutiveFails = 0;
let cooldownUntil = 0;

function isInCooldown(): boolean {
  return Date.now() < cooldownUntil;
}

function recordFailure(): void {
  consecutiveFails += 1;
  if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
    cooldownUntil = Date.now() + COOLDOWN_MS;
    console.warn(
      `[compact] circuit breaker tripped: ${consecutiveFails} consecutive fails, cooldown until ${new Date(cooldownUntil).toISOString()}`,
    );
  }
}

function recordSuccess(): void {
  consecutiveFails = 0;
  cooldownUntil = 0;
}

const SUMMARY_SYSTEM_PROMPT = `你是一个对话摘要器。用户会给你一段 AI 员工和用户的历史对话（已经太长了需要压缩）。
你的任务是生成一份**简洁但信息充分**的摘要，要保留：

1. **用户说过的关键偏好和纠正**（比如"不要用 npm 要用 pnpm"、"文件命名用 kebab-case"）
2. **已经做过的重要决策和结论**（比如"选定用 PostgreSQL 不用 MySQL 的原因"）
3. **未完成的工作 / 遗留问题**（比如"还差 X 单元测试"）
4. **用户的核心目标和约束**（整个对话想解决的事）

**不要保留**：
- 寒暄 / 打招呼 / 确认收到
- 具体的代码片段（可以说"讨论了 foo.ts 的 auth 实现"但不要贴代码）
- 工具调用的细节（可以说"查了 A/B/C 三个文件"但不要贴内容）

**输出格式**：直接用 markdown 写摘要，不要加"这是摘要"之类的元解释，不要超过 1000 字。`;

export interface CompactOptions {
  /** 强制压缩（无视阈值）。用户手动触发 /compact 时传 true */
  force?: boolean;
  /** 自定义阈值比例，默认 0.7 */
  thresholdRatio?: number;
  /** 保留最后多少条不压缩，默认 6 */
  keepTail?: number;
  /** 可选的调用链 id，telemetry 会带上 */
  chainId?: string;
  /** 可选的 chain depth */
  chainDepth?: number;
}

export interface CompactResult {
  /** 是否真的跑了压缩 */
  compacted: boolean;
  /** 压缩前的估算 token 数 */
  tokensBefore: number;
  /** 压缩后的估算 token 数 */
  tokensAfter: number;
  /** 压缩后的新 messages 数组，替换原 llmMessages 直接用 */
  messages: Array<{ role: string; content: unknown }>;
  /** 原因 / 错误（debug 用） */
  reason?: string;
}

/**
 * 主入口：检查是否需要压缩，要压就压。
 *
 * 失败策略：任何错误都返回 `compacted: false, messages: 原 messages`，
 * 让对话继续进行（哪怕上游会因为超长报错，也不该被压缩逻辑卡住）。
 */
export async function autoCompactIfNeeded(
  messages: Array<{ role: string; content: unknown }>,
  llmConfig: LLMConfig,
  options: CompactOptions = {},
): Promise<CompactResult> {
  const startedAt = Date.now();
  const trackEvent = (result: CompactResult) => {
    import('./telemetry')
      .then(({ track }) =>
        track('autocompact', {
          compacted: result.compacted,
          tokensBefore: result.tokensBefore,
          tokensAfter: result.tokensAfter,
          reason: result.reason || 'ok',
          latencyMs: Date.now() - startedAt,
          chainId: options.chainId || '',
          chainDepth: options.chainDepth ?? 0,
        }),
      )
      .catch(() => {});
    return result;
  };
  const threshold = options.thresholdRatio ?? COMPACT_THRESHOLD_RATIO;
  const keepTail = options.keepTail ?? KEEP_TAIL_MESSAGES;

  const tokensBefore = estimateMessagesTokens(messages);
  const ctxWindow = getContextWindowForModel(llmConfig.model);
  const triggerAt = Math.floor(ctxWindow * threshold);

  const shouldCompact = options.force || tokensBefore >= triggerAt;

  if (!shouldCompact) {
    return trackEvent({
      compacted: false,
      tokensBefore,
      tokensAfter: tokensBefore,
      messages,
      reason: `under threshold (${tokensBefore} / ${triggerAt})`,
    });
  }

  // Circuit breaker：连续失败多次时跳过，不白跑 LLM
  if (isInCooldown()) {
    const remainingMs = cooldownUntil - Date.now();
    return trackEvent({
      compacted: false,
      tokensBefore,
      tokensAfter: tokensBefore,
      messages,
      reason: `circuit breaker cooldown (${Math.ceil(remainingMs / 1000)}s left)`,
    });
  }

  // 至少要有 KEEP_TAIL + 2 条才值得压缩 —— 消息太少压也省不了多少
  if (messages.length < keepTail + 2) {
    return trackEvent({
      compacted: false,
      tokensBefore,
      tokensAfter: tokensBefore,
      messages,
      reason: `too few messages (${messages.length})`,
    });
  }

  // 找到第一个非 system 的消息作为压缩起点
  // system prompt 永远保留，不压
  let systemEnd = 0;
  while (systemEnd < messages.length && messages[systemEnd].role === 'system') {
    systemEnd++;
  }

  // 如果已经有 compact boundary，从 boundary 之后算起（不重复压已经压过的部分）
  let compactStart = systemEnd;
  for (let i = messages.length - 1; i >= systemEnd; i--) {
    const m = messages[i];
    if (
      m.role === 'user'
      && typeof m.content === 'string'
      && m.content.startsWith(COMPACT_BOUNDARY_PREFIX)
    ) {
      compactStart = i + 1;
      break;
    }
  }

  const head = messages.slice(0, systemEnd); // system messages
  const previousBoundaryAndBefore = messages.slice(systemEnd, compactStart);

  // tail 起点不能是孤儿 `tool` 消息：它的 `assistant.tool_calls` 配对如果留在
  // compressRange 里被压成 summary，拼回来的对话会出现「tool 前面没 tool_calls」
  // 让 API 直接拒。把 tailStart 往前推到非 tool 位置，自然把整块
  // `assistant.tool_calls + 后续 tool` 一起带进 tail。
  let tailStart = messages.length - keepTail;
  if (tailStart < compactStart) tailStart = compactStart;
  while (tailStart > compactStart && messages[tailStart].role === 'tool') {
    tailStart--;
  }

  const compressRange = messages.slice(compactStart, tailStart);
  const tail = messages.slice(tailStart);

  if (compressRange.length === 0) {
    return trackEvent({
      compacted: false,
      tokensBefore,
      tokensAfter: tokensBefore,
      messages,
      reason: 'nothing new to compress past boundary',
    });
  }

  // ===== FIX 1: 工具结果裁剪 (pre-pass，学自 Hermes _prune_old_tool_results) =====
  // 把 compressRange 里的 tool 消息替换成一行摘要，纯字符串操作不调 LLM。
  // 效果：一个 5K 字符的 web_search 结果 → "[web_search] query='...' (5,200 chars)"
  // 这步在 summarizer 之前跑，让 summarizer 看到的是精简后的对话，不会被
  // 垃圾工具输出淹没真正的用户/助手交流。
  const prunedRange = compressRange.map((m) => {
    if (m.role === 'tool' && typeof m.content === 'string') {
      const content = m.content;
      if (content.length > 500) {
        // 截取前 200 字符作为预览 + 标注总长度
        const preview = content.slice(0, 200).replace(/\n/g, ' ');
        return { ...m, content: `[工具输出已裁剪] ${preview}… (原文 ${content.length} 字符)` };
      }
    }
    return m;
  });

  // 把 prunedRange 展平成文本，喂给 summarizer
  const excerpt = prunedRange
    .map((m) => {
      const roleLabel =
        m.role === 'user' ? '用户' : m.role === 'assistant' ? '员工' : m.role;
      const text =
        typeof m.content === 'string'
          ? m.content
          : Array.isArray(m.content)
          ? m.content
              .filter((p): p is { type: string; text?: string } => {
                return typeof p === 'object' && p !== null && 'type' in p;
              })
              .map((p) => (p.type === 'text' ? p.text || '' : '[图片]'))
              .join('\n')
          : '';
      // 单条消息最多截 3000 字符，避免个别长消息撑爆 summarizer input
      const truncated = text.slice(0, 3000);
      return `${roleLabel}: ${truncated}`;
    })
    .join('\n\n');

  // ===== FIX 3: 迭代式压缩 =====
  // 如果 previousBoundaryAndBefore 里有上次的 compact boundary（即已经压过一次），
  // 把那次摘要作为"前情提要"喂给 summarizer，让它在上次基础上增量合并，
  // 而不是每次从零开始导致早期关键信息被多次压缩丢失。
  let previousSummary = '';
  for (const m of previousBoundaryAndBefore) {
    if (
      m.role === 'user'
      && typeof m.content === 'string'
      && m.content.startsWith(COMPACT_BOUNDARY_PREFIX)
    ) {
      // 提取上次的摘要正文（跳过 boundary 标记行）
      const lines = m.content.split('\n');
      const bodyStart = lines.findIndex((l) => l.startsWith('---') || l === '') + 1;
      previousSummary = lines.slice(bodyStart || 2).join('\n').trim();
    }
  }

  const iterativeHint = previousSummary
    ? `\n\n## 上次压缩的摘要（在此基础上增量更新，不要丢掉里面的关键信息）\n\n${previousSummary.slice(0, 2000)}`
    : '';

  let summary: string;
  try {
    summary = await chat(llmConfig, [
      { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
      { role: 'user', content: excerpt + iterativeHint },
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordFailure();
    return trackEvent({
      compacted: false,
      tokensBefore,
      tokensAfter: tokensBefore,
      messages,
      reason: `summarizer failed: ${msg}`,
    });
  }

  if (!summary || !summary.trim()) {
    recordFailure();
    return trackEvent({
      compacted: false,
      tokensBefore,
      tokensAfter: tokensBefore,
      messages,
      reason: 'empty summary',
    });
  }

  // 超长保险：如果 summary 自己就快赶上原文，说明压缩失败，回退
  const summaryTokens = estimateTokens(summary);
  if (summaryTokens > MAX_SUMMARY_TOKENS) {
    recordFailure();
    return trackEvent({
      compacted: false,
      tokensBefore,
      tokensAfter: tokensBefore,
      messages,
      reason: `summary too long: ${summaryTokens} tokens`,
    });
  }

  // ===== FIX 2: 压缩摘要 handoff 前缀（学自 Hermes SUMMARY_PREFIX）=====
  // 明确告诉模型"这是旧对话的摘要，不是新的用户请求"。
  // 防止模型把摘要里提到的旧问题当成新问题重新回答。
  const boundaryMsg = {
    role: 'user' as const,
    content:
      `${COMPACT_BOUNDARY_PREFIX}${new Date().toISOString()}]\n\n`
      + `[上下文压缩 — 仅供参考] 下面是前面 ${compressRange.length} 条对话的摘要。`
      + `这些对话已经完成，不要重新回答里面提到的问题。只回应这段摘要之后的最新消息。\n\n---\n\n`
      + summary.trim(),
  };

  const newMessages = [
    ...head,
    ...previousBoundaryAndBefore,
    boundaryMsg,
    ...tail,
  ];

  const tokensAfter = estimateMessagesTokens(newMessages);

  // 成功一次 → 重置 circuit breaker
  recordSuccess();

  return trackEvent({
    compacted: true,
    tokensBefore,
    tokensAfter,
    messages: newMessages,
    reason: `compacted ${compressRange.length} messages, saved ${tokensBefore - tokensAfter} tokens`,
  });
}
