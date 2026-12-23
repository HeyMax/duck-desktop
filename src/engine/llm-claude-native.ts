/**
 * v0.5-β：Anthropic Messages API 原生路径
 *
 * 达客所有 provider 默认走 OpenAI compat (/v1/chat/completions)。
 * Claude provider 的 OpenAI compat endpoint 不支持 prompt caching。
 * 本模块走 Anthropic 原生 /v1/messages endpoint 拿 cache_control + 未来更多 Anthropic-only features。
 *
 * Opt-in：settings.llm.useClaudeNativeAPI = true 时启用（默认 false 不影响现有用户）。
 *
 * Cache 策略：
 *   - system 末尾加 cache_control: { type: 'ephemeral' } breakpoint
 *   - 倒数第 4 条 message 末尾再加一个 breakpoint（捕获稳定的对话历史）
 *   - 每条 message 命中 cache 时 Anthropic 返回 cache_read_input_tokens > 0
 *   - TTL: 5min ephemeral（默认） / 1h beta（需要 beta header）
 *
 * 协议:
 *   POST {baseUrl}/messages
 *   Headers: x-api-key / anthropic-version: 2023-06-01 / anthropic-beta: prompt-caching-2024-07-31
 *   Body: { model, max_tokens, system, messages, tools?, stream: true }
 *   Response: SSE events
 *     - message_start: 初始 message obj
 *     - content_block_start: 新 block (text / tool_use / thinking)
 *     - content_block_delta: 增量 (text_delta / input_json_delta / thinking_delta)
 *     - content_block_stop
 *     - message_delta: 末次 usage 等
 *     - message_stop
 *     - error: 错误事件
 */

import { createParser, type EventSourceMessage } from 'eventsource-parser';
import type { LLMConfig } from './types';
import {
  DuckLLMError,
  type StreamedToolCall,
  type MessageContent,
} from './llm';

// 与 llm.ts ChatCompletionMessage 同构（不直接 import 避免循环）
interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: MessageContent;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  reasoning_content?: string;
}

interface ClaudeStreamCallbacks {
  onToken: (token: string) => void;
  onDone: (fullText: string, toolCalls?: StreamedToolCall[], reasoning?: string) => void;
  onError: (error: Error) => void;
  /** v0.5.1-D: 可选 — message_start/message_delta 解析出的 usage（含 cache 命中数）*/
  onUsage?: (usage: import('./llm').TokenUsage) => void;
}

interface ClaudeStreamOptions {
  tools?: Array<{
    type: 'function';
    function: { name: string; description: string; parameters: object };
  }>;
}

// Anthropic content block types
type AnthropicTextBlock = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } };
type AnthropicToolUseBlock = { type: 'tool_use'; id: string; name: string; input: unknown };
type AnthropicToolResultBlock = {
  type: 'tool_result';
  tool_use_id: string;
  content: string | Array<AnthropicTextBlock>;
  is_error?: boolean;
};
type AnthropicImageBlock = { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };
type AnthropicBlock = AnthropicTextBlock | AnthropicToolUseBlock | AnthropicToolResultBlock | AnthropicImageBlock;

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicBlock[];
}

interface AnthropicTool {
  name: string;
  description: string;
  input_schema: object;
  cache_control?: { type: 'ephemeral' };
}

/**
 * 把达客 ChatMessage[] 翻译成 Anthropic Messages 格式（system 顶层 + user/assistant alternating）。
 *
 * 处理细节：
 *   - role: 'system' → 抽出来合并到顶层 systemBlocks
 *   - role: 'tool' → 转成 user message with tool_result block（Anthropic 把 tool result 算 user 消息）
 *   - role: 'assistant' + tool_calls → assistant message with text + tool_use blocks
 *   - 多模态 image → image block with base64 source
 */
function translateMessages(messages: ChatMessage[]): {
  system: AnthropicTextBlock[];
  conversation: AnthropicMessage[];
} {
  const systemBlocks: AnthropicTextBlock[] = [];
  const conversation: AnthropicMessage[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      const text = contentToText(msg.content);
      if (text) systemBlocks.push({ type: 'text', text });
      continue;
    }
    if (msg.role === 'tool') {
      // tool result → user message with single tool_result block
      const text = contentToText(msg.content);
      const block: AnthropicToolResultBlock = {
        type: 'tool_result',
        tool_use_id: msg.tool_call_id || '',
        content: text,
      };
      conversation.push({ role: 'user', content: [block] });
      continue;
    }
    if (msg.role === 'assistant') {
      const blocks: AnthropicBlock[] = [];
      const text = contentToText(msg.content);
      if (text) blocks.push({ type: 'text', text });
      for (const tc of msg.tool_calls || []) {
        let inputObj: unknown = {};
        try { inputObj = JSON.parse(tc.function.arguments || '{}'); } catch { inputObj = {}; }
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.function.name,
          input: inputObj,
        });
      }
      conversation.push({ role: 'assistant', content: blocks.length > 0 ? blocks : '' });
      continue;
    }
    // user
    conversation.push({
      role: 'user',
      content: translateUserContent(msg.content),
    });
  }

  return { system: systemBlocks, conversation };
}

function contentToText(content: MessageContent): string {
  if (typeof content === 'string') return content;
  return content.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n');
}

function translateUserContent(content: MessageContent): string | AnthropicBlock[] {
  if (typeof content === 'string') return content;
  const blocks: AnthropicBlock[] = [];
  for (const part of content) {
    if (part.type === 'text') {
      blocks.push({ type: 'text', text: part.text });
    } else if (part.type === 'image_url') {
      // 达客的 image_url 是 OpenAI 格式 data URL 或 https://
      // 转 Anthropic base64 image block
      const url = part.image_url.url;
      const dataUrlMatch = url.match(/^data:([^;]+);base64,(.+)$/);
      if (dataUrlMatch) {
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: dataUrlMatch[1], data: dataUrlMatch[2] },
        });
      }
      // https:// 网络 URL Anthropic 暂不直接支持，跳过
    }
  }
  return blocks.length > 0 ? blocks : '';
}

/**
 * v0.5-β 关键：给 system 末尾 + 倒数第 4 message 加 cache_control breakpoint。
 *
 * 策略：
 *   - system 块最后一个加 cache_control = ephemeral（系统提示通常稳定）
 *   - conversation 中倒数第 4 个 message 末尾加（捕获稳定的历史对话上下文）
 *   - Anthropic 最多 4 个 breakpoint
 *
 * 这是简单启发式。后续可优化：基于 hash 检测真稳定段。
 */
function addCacheBreakpoints(
  system: AnthropicTextBlock[],
  conversation: AnthropicMessage[],
  tools: AnthropicTool[],
): void {
  // breakpoint 1: tools 最后一个
  if (tools.length > 0) {
    tools[tools.length - 1].cache_control = { type: 'ephemeral' };
  }
  // breakpoint 2: system 最后一个
  if (system.length > 0) {
    system[system.length - 1].cache_control = { type: 'ephemeral' };
  }
  // breakpoint 3: 倒数第 4 message 末尾的 text block（如果有）
  if (conversation.length >= 4) {
    const target = conversation[conversation.length - 4];
    if (Array.isArray(target.content)) {
      const textBlock = [...target.content].reverse().find((b) => b.type === 'text') as AnthropicTextBlock | undefined;
      if (textBlock) textBlock.cache_control = { type: 'ephemeral' };
    }
  }
}

function translateTools(tools: ClaudeStreamOptions['tools']): AnthropicTool[] {
  if (!tools) return [];
  return tools.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters,
  }));
}

function normalizeAnthropicUrl(baseUrl: string): string {
  let u = baseUrl.trim().replace(/\/+$/, '');
  // 兼容 user 把 /v1/chat/completions 配进去的情况，回退到 /v1
  if (u.endsWith('/chat/completions')) u = u.slice(0, -'/chat/completions'.length);
  if (u.endsWith('/messages')) return u; // 已经是完整 endpoint
  if (!u.endsWith('/v1')) u = u + '/v1';
  return `${u}/messages`;
}

/**
 * v0.5-β 主入口：流式调 Anthropic 原生 Messages API。
 */
export async function streamClaudeNative(
  config: LLMConfig,
  messages: ChatMessage[],
  callbacks: ClaudeStreamCallbacks,
  signal?: AbortSignal,
  options?: ClaudeStreamOptions,
): Promise<void> {
  if (!config.apiKey || !config.apiKey.trim()) {
    callbacks.onError(new DuckLLMError('NO_API_KEY', '没填 Claude API Key'));
    return;
  }

  const url = normalizeAnthropicUrl(config.baseUrl);
  const { system, conversation } = translateMessages(messages);
  const anthropicTools = translateTools(options?.tools);
  addCacheBreakpoints(system, conversation, anthropicTools);

  const body: Record<string, unknown> = {
    model: config.model,
    max_tokens: 4096,
    system: system.length > 0 ? system : undefined,
    messages: conversation,
    stream: true,
  };
  if (anthropicTools.length > 0) {
    body.tools = anthropicTools;
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'prompt-caching-2024-07-31',
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      const code: DuckLLMError['code'] =
        response.status === 401 || response.status === 403 ? 'AUTH'
        : response.status === 429 ? 'RATE_LIMIT'
        : response.status >= 500 ? 'SERVER' : 'UNKNOWN';
      throw new DuckLLMError(code, `Claude API ${response.status}: ${errText.slice(0, 300)}`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new DuckLLMError('PARSE', '无法读取 Claude 响应流');

    const decoder = new TextDecoder();
    let fullText = '';
    let reasoningText = '';
    // tool_calls 累加器：key = content_block index
    const toolCallAcc: Record<number, { id: string; name: string; arguments: string }> = {};

    let sseError: DuckLLMError | null = null;
    // v0.5.1-D: usage 累计（message_start 给 input + cache stats，message_delta 给 output）
    const usageAcc: { input: number; output: number; cacheRead: number; cacheCreation: number } = {
      input: 0, output: 0, cacheRead: 0, cacheCreation: 0,
    };

    const onEvent = (ev: EventSourceMessage) => {
      const eventName = ev.event || 'message';
      try {
        const data = JSON.parse(ev.data || '{}');
        if (eventName === 'content_block_start') {
          const idx: number = data.index;
          const block = data.content_block || {};
          if (block.type === 'tool_use') {
            toolCallAcc[idx] = { id: block.id || '', name: block.name || '', arguments: '' };
          }
        } else if (eventName === 'content_block_delta') {
          const idx: number = data.index;
          const delta = data.delta || {};
          if (delta.type === 'text_delta' && typeof delta.text === 'string') {
            fullText += delta.text;
            callbacks.onToken(delta.text);
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            if (toolCallAcc[idx]) {
              toolCallAcc[idx].arguments += delta.partial_json;
            }
          } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            reasoningText += delta.thinking;
          }
        } else if (eventName === 'error') {
          sseError = new DuckLLMError('UNKNOWN', `Claude SSE error: ${ev.data}`);
        } else if (eventName === 'message_start') {
          // v0.5.1-D: 初始 usage（input + cache_read + cache_creation）在 message.usage
          const u = data.message?.usage;
          if (u) {
            usageAcc.input = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
            usageAcc.cacheRead = u.cache_read_input_tokens || 0;
            usageAcc.cacheCreation = u.cache_creation_input_tokens || 0;
          }
        } else if (eventName === 'message_delta') {
          // v0.5.1-D: 最终 usage 在 data.usage（output_tokens 累计）
          const u = data.usage;
          if (u && typeof u.output_tokens === 'number') {
            usageAcc.output = u.output_tokens;
          }
        }
        // content_block_stop / message_stop / ping 不需特殊处理
      } catch {
        // JSON parse 失败静默跳过单 event（分包还没收齐等情况）
      }
    };

    const parser = createParser({ onEvent });

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.feed(decoder.decode(value, { stream: true }));
        if (sseError) throw sseError;
      }
    } finally {
      try { reader.releaseLock(); } catch { /* */ }
    }

    if (sseError) throw sseError;

    const toolCalls = Object.values(toolCallAcc).map((tc) => ({
      id: tc.id,
      name: tc.name,
      arguments: tc.arguments || '{}',
    }));

    // v0.5.1-D: 在 onDone 前 emit 一次最终 usage（让 UI/runtime 拿到 cache 命中数）
    if (callbacks.onUsage && (usageAcc.input + usageAcc.output) > 0) {
      callbacks.onUsage({
        input: usageAcc.input,
        output: usageAcc.output,
        cacheRead: usageAcc.cacheRead,
        cacheCreation: usageAcc.cacheCreation,
      });
    }

    callbacks.onDone(
      fullText,
      toolCalls.length > 0 ? toolCalls : undefined,
      reasoningText || undefined,
    );
  } catch (err) {
    if (err instanceof DuckLLMError) {
      callbacks.onError(err);
    } else if (err instanceof DOMException && err.name === 'AbortError') {
      callbacks.onError(err);
    } else {
      callbacks.onError(new DuckLLMError('NETWORK', (err as Error).message || String(err)));
    }
  }
}

/**
 * v0.5-β: 是否应当走 Claude 原生 API。判断：
 *   - settings.llm.useClaudeNativeAPI = true (opt-in flag)
 *   - provider === 'claude' OR baseUrl 含 anthropic.com
 *
 * 调用方在 streamChat 顶部 dispatch。
 */
export function shouldUseClaudeNative(config: LLMConfig): boolean {
  const cfg = config as LLMConfig & { useClaudeNativeAPI?: boolean };
  if (!cfg.useClaudeNativeAPI) return false;
  if (config.provider === 'claude') return true;
  if (config.baseUrl && config.baseUrl.includes('anthropic.com')) return true;
  return false;
}
