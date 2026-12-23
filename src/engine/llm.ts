/**
 * LLM 调用层 — 统一 OpenAI 兼容格式
 * 支持 Claude / GPT / Kimi / Qwen / Ollama / 任意 OpenAI 兼容端点
 *
 * 多模态消息：content 可以是 string，也可以是 parts 数组（text + image_url）
 * Vision 能力由 LLM_PRESETS 的 models[].vision 标记，调用侧自己做能力校验
 */

import type { LLMConfig } from './types';
import { safeFetch as getLLMFetch } from './safe-fetch';
import { createParser, type EventSourceMessage } from 'eventsource-parser';

export interface TextPart {
  type: 'text';
  text: string;
}

export interface ImagePart {
  type: 'image_url';
  image_url: { url: string };
}

export type MessageContent = string | Array<TextPart | ImagePart>;

interface ChatCompletionMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: MessageContent;
  /** assistant 消息可以带 tool_calls；发回给 API 时要带上 */
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  /** tool 消息必须带对应的 tool_call_id */
  tool_call_id?: string;
  /** reasoning model 推理内容 —— K2.6 / o1 / R1 等 follow-up 必须带 */
  reasoning_content?: string;
}

/** 流式过程中积累出的一次完整 tool_call */
export interface StreamedToolCall {
  id: string;
  name: string;
  /** 参数 JSON 字符串；可能积累完整后再 parse */
  arguments: string;
}

/** 发给 API 的 tool 定义（OpenAI function calling 格式） */
export interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: object;
  };
}

export interface ModelInfo {
  /** 发给 API 的 model id */
  id: string;
  /** UI 显示名 */
  label: string;
  /** 是否支持图片输入 */
  vision?: boolean;
  /** 一句话描述，用在下拉提示里 */
  note?: string;
}

export interface LLMPreset {
  provider: string;
  baseUrl: string;
  /** 默认 model id，是 models 列表里的其中之一 */
  model: string;
  models: ModelInfo[];
  /**
   * 老版本残留的 model id（v0.1.x → v0.2.2 升级链路）。
   * 不出现在 UI 下拉，但 findModelInfo 仍能查到，避免老 settings 启动后 metadata 全空。
   * v0.2.2 精简到每厂商 2 代，被精简掉的 id 进这里。
   */
  legacyModels?: ModelInfo[];
  /**
   * 当用户用本 preset 的非 vision 模型 + 上传图片时，推荐切到的 vision 兄弟模型。
   * 走标准 OpenAI compat 调用即可，跟主模型同 baseUrl + 同 key。
   * undefined 表示没有合适推荐（DeepSeek 这种官方 API 没 vision 的）。
   */
  visionFallbackModel?: string;
}

interface StreamCallbacks {
  onToken: (token: string) => void;
  /** 完整响应结束回调。toolCalls 非空时表示这一轮要执行工具；
   * reasoning 是 reasoning model（K2.6 / o1 / R1 等）的推理内容，
   * 必须跟 assistant message 一起持久化 + follow-up 时还原，否则下一轮调用会被服务端拒。
   */
  onDone: (fullText: string, toolCalls?: StreamedToolCall[], reasoning?: string) => void;
  onError: (error: Error) => void;
  /** v0.5.1-D: 可选回调，stream 期间 / 结束时 LLM 报回的 token usage（含 prompt caching 字段）。
   *  - OpenAI compat 路径：仅 input/output（多数 provider 不支持 caching）
   *  - Anthropic 原生路径 (v0.5-β)：含 cacheRead / cacheCreation（5min ephemeral TTL）
   *  实现侧可在 message_delta 收到最终 usage 时一次性回调；累计 usage 由 runtime 自己合并 */
  onUsage?: (usage: TokenUsage) => void;
}

export interface TokenUsage {
  /** 完整 input token 数（含 cache hit 部分） */
  input: number;
  /** output token 数 */
  output: number;
  /** v0.5-β: 命中 prompt cache 的 token 数（Anthropic）；OpenAI 路径 0 */
  cacheRead?: number;
  /** v0.5-β: 此次 turn 写入 prompt cache 的 token 数；OpenAI 路径 0 */
  cacheCreation?: number;
}

export interface StreamOptions {
  tools?: OpenAITool[];
}

/**
 * 流式调用 LLM
 */
export class DuckLLMError extends Error {
  code: 'NO_API_KEY' | 'NETWORK' | 'AUTH' | 'RATE_LIMIT' | 'SERVER' | 'NO_VISION' | 'PARSE' | 'UNKNOWN';
  constructor(code: DuckLLMError['code'], message: string) {
    super(message);
    this.code = code;
    this.name = 'DuckLLMError';
  }
}

/**
 * 部分模型对 temperature 有硬限制（必须等于 1，否则 400）。
 * 实测 Moonshot Kimi K2 系列（k2.6 / k2.5 / k2-thinking* / k2-turbo-preview 等）全是这毛病：
 *   {"error":{"message":"invalid temperature: only 1 is allowed for this model"}}
 * 前缀放宽到 `kimi-k` 覆盖 K3（2026-07 新旗舰，moonshot kimi 系一贯此限制，保守纳入防 400；
 * 待有效 key 实测后如 K3 其实允许自由 temperature 再收窄）。
 *
 * 命中限制时返回 1；否则返回调用方的默认值。
 *
 * 未来如果其他厂商（OpenAI o1/o3 系、Anthropic thinking 等）也来这套，按 modelId 前缀加 case 就行。
 */
export function temperatureForModel(modelId: string, defaultTemp: number): number {
  const m = (modelId || '').toLowerCase();
  // Moonshot 开放平台 kimi-k* + Kimi Code 订阅端（model id 是 k3 / kimi-for-coding*）全系要 temp=1
  if (m.startsWith('kimi-k') || m.startsWith('k3') || m.startsWith('kimi-for-coding')) return 1;
  return defaultTemp;
}

function requireApiKey(config: LLMConfig) {
  if (config.provider === 'ollama') return;
  if (!config.apiKey || !config.apiKey.trim()) {
    throw new DuckLLMError('NO_API_KEY', '还没填 API Key，先去设置里填一下就能开始啦');
  }
}

export async function streamChat(
  config: LLMConfig,
  messages: ChatCompletionMessage[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
  options?: StreamOptions,
): Promise<void> {
  try {
    requireApiKey(config);
  } catch (err) {
    callbacks.onError(err as Error);
    return;
  }

  // v0.5-β: Claude 原生 API 分支（拿 prompt caching）
  const { shouldUseClaudeNative, streamClaudeNative } = await import('./llm-claude-native');
  if (shouldUseClaudeNative(config)) {
    return streamClaudeNative(config, messages, callbacks, signal, options);
  }

  const url = normalizeUrl(config.baseUrl);

  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    stream: true,
    temperature: temperatureForModel(config.model, 0.7),
  };
  if (options?.tools && options.tools.length > 0) {
    body.tools = options.tools;
    body.tool_choice = 'auto';
  }

  try {
    const httpFetch = await getLLMFetch();
    const response = await httpFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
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
      throw new DuckLLMError(code, friendlyError(response.status, errText));
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('无法读取响应流');

    const decoder = new TextDecoder();
    let fullText = '';
    let reasoningText = '';
    const thinkFilter = createThinkFilter();
    // 工具调用累加器：key = index（delta 里用 index 区分多个并发调用）
    const toolCallAcc: Record<number, { id: string; name: string; arguments: string }> = {};
    let finishReason: string | null = null;

    // 用 eventsource-parser 处理 SSE 流，解决：
    // - TCP 分包切在 JSON 中间
    // - 多行 data 字段合并
    // - 国内厂商 SSE 实现差异
    const onEvent = (event: EventSourceMessage) => {
      if (event.data === '[DONE]') return;
      try {
        const json = JSON.parse(event.data);
        const choice = json.choices?.[0];
        if (!choice) return;
        const delta = choice.delta || {};

        // 文本内容
        const rawToken: string = delta.content || '';
        if (rawToken) {
          const cleaned = thinkFilter.push(rawToken);
          if (cleaned) {
            fullText += cleaned;
            callbacks.onToken(cleaned);
          }
        }

        // reasoning_content（K2.6 / o1 / DeepSeek R1 等推理模型的思考块）
        // 不送给 UI，但要累积并回传——服务端 follow-up 校验 assistant tool call 必须带它
        const rawReasoning: string = delta.reasoning_content || '';
        if (rawReasoning) reasoningText += rawReasoning;

        // 工具调用累加
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx: number = typeof tc.index === 'number' ? tc.index : 0;
            if (!toolCallAcc[idx]) {
              toolCallAcc[idx] = { id: '', name: '', arguments: '' };
            }
            if (tc.id) toolCallAcc[idx].id = tc.id;
            if (tc.function?.name) toolCallAcc[idx].name = tc.function.name;
            if (typeof tc.function?.arguments === 'string') {
              toolCallAcc[idx].arguments += tc.function.arguments;
            }
          }
        }

        if (choice.finish_reason) finishReason = choice.finish_reason;
      } catch {
        // 真正的格式错误（非分包问题），静默跳过
      }
    };

    const parser = createParser({ onEvent });

    let streamBroken = false;
    try {
      while (true) {
        let readResult: ReadableStreamReadResult<Uint8Array>;
        try {
          readResult = await reader.read();
        } catch (readErr) {
          console.warn('[llm] reader.read() threw:', readErr);
          streamBroken = true;
          break;
        }
        if (readResult.done) break;
        parser.feed(decoder.decode(readResult.value, { stream: true }));
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }

    // flush 剩余（极端情况下 think 没关但流已结束，保底送出）
    const tail = thinkFilter.flush();
    if (tail) {
      fullText += tail;
      callbacks.onToken(tail);
    }

    // 流中断：保留已收到的文本，追加截断提示
    if (streamBroken && fullText) {
      fullText += '\n\n---\n*[响应被截断 — 模型输出中断，以上为已接收内容]*';
      callbacks.onToken('\n\n---\n*[响应被截断 — 模型输出中断，以上为已接收内容]*');
    } else if (streamBroken && !fullText) {
      throw new DuckLLMError('PARSE', '模型响应中断，未收到任何内容。可以点重新执行再试一次。');
    }

    const toolCalls = Object.values(toolCallAcc).filter((tc) => tc.id && tc.name);
    const hasToolCalls = toolCalls.length > 0 && finishReason === 'tool_calls';
    callbacks.onDone(fullText, hasToolCalls ? toolCalls : undefined, reasoningText || undefined);
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') return;
    if (err instanceof DuckLLMError) {
      callbacks.onError(err);
      return;
    }
    // JSON 解析错误 → 模型返回了不完整的响应，不是网络问题
    const msg = err instanceof Error ? err.message : String(err);
    if (/JSON|parse|Expected/i.test(msg)) {
      callbacks.onError(new DuckLLMError('PARSE', `模型返回了不完整的响应（${msg}）。可以点重新执行再试一次。`));
      return;
    }
    // fetch 层的失败（网络不通、CORS、DNS）
    callbacks.onError(new DuckLLMError('NETWORK', `连不上模型服务：${msg}。检查一下 API 地址和网络？`));
  }
}

/**
 * 非流式调用（用于后台任务如 memory 提取）
 */
export async function chat(
  config: LLMConfig,
  messages: ChatCompletionMessage[]
): Promise<string> {
  requireApiKey(config);
  const url = normalizeUrl(config.baseUrl);

  const httpFetch = await getLLMFetch();
  const response = await httpFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages,
      max_tokens: 4096,
      temperature: temperatureForModel(config.model, 0.3),
    }),
  });

  if (!response.ok) {
    throw new Error(`LLM 调用失败: ${response.status}`);
  }

  const text = await response.text();
  let data: { choices?: Array<{ message?: { content?: string } }> };
  try {
    data = JSON.parse(text);
  } catch {
    throw new DuckLLMError('PARSE', `模型返回了不完整的响应，无法解析 JSON。响应前 200 字：${text.slice(0, 200)}`);
  }
  let content = data.choices?.[0]?.message?.content || '';
  // 清理 thinking 标签
  content = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  return content;
}

function normalizeUrl(baseUrl: string): string {
  const url = baseUrl.replace(/\/+$/, '');
  if (url.endsWith('/chat/completions')) return url;
  return url + '/chat/completions';
}

/**
 * Stateful `<think>...</think>` 过滤器 —— reasoning model 的推理块会跨
 * 多个 SSE chunk 到达，单次 regex replace 无效。这个 filter 维护一个
 * 小 buffer，跨 chunk 识别 thinking 区间并整段丢弃。
 *
 * 行为：
 *  - 遇到 `<think>` → 进入 thinking 模式，到 `</think>` 为止全部丢弃
 *  - 普通文本直接放行
 *  - 半个标签（比如尾巴是 `<thi`）buffer 起来等下次
 */
function createThinkFilter() {
  const OPEN = '<think>';
  const CLOSE = '</think>';
  let carry = '';
  let inThink = false;

  function process(chunk: string): string {
    let out = '';
    let buf = carry + chunk;
    carry = '';

    while (buf.length > 0) {
      if (inThink) {
        const ci = buf.indexOf(CLOSE);
        if (ci === -1) {
          // thinking 还没结束，丢掉整条，但保留尾部可能的半个 `</think>`
          const tailCandidate = findPartialSuffix(buf, CLOSE);
          carry = tailCandidate;
          buf = '';
        } else {
          buf = buf.slice(ci + CLOSE.length);
          inThink = false;
        }
      } else {
        const oi = buf.indexOf(OPEN);
        if (oi === -1) {
          // 没有 <think>，但尾巴可能是半个 `<thi` 等，要 carry
          const tailCandidate = findPartialSuffix(buf, OPEN);
          if (tailCandidate) {
            out += buf.slice(0, buf.length - tailCandidate.length);
            carry = tailCandidate;
          } else {
            out += buf;
          }
          buf = '';
        } else {
          out += buf.slice(0, oi);
          buf = buf.slice(oi + OPEN.length);
          inThink = true;
        }
      }
    }
    return out;
  }

  return {
    push: process,
    flush(): string {
      // 流结束时：如果还在 thinking 里，丢掉；否则把 carry 吐出来
      if (inThink) {
        carry = '';
        return '';
      }
      const out = carry;
      carry = '';
      return out;
    },
  };
}

/** 返回 s 的尾部中是 target 前缀的最长那一段（比如 s 结尾是 `<thi`，target=`<think>` → 返回 `<thi`） */
function findPartialSuffix(s: string, target: string): string {
  const maxLen = Math.min(s.length, target.length - 1);
  for (let len = maxLen; len > 0; len -= 1) {
    const suf = s.slice(s.length - len);
    if (target.startsWith(suf)) return suf;
  }
  return '';
}

function friendlyError(status: number, body: string): string {
  if (status === 401 || status === 403) return 'API Key 无效，请在设置中检查';
  if (status === 429) return '请求太频繁了，稍等一下再试';
  if (status === 500) return '模型服务暂时不可用';
  if (body.length > 200) return body.slice(0, 200) + '...';
  return body || '未知错误';
}

/** 预设的 LLM 配置模板（OpenAI 兼容协议） */
/**
 * LLM 厂商预置 — 2026-04 版本，核验来源：各家官方发布新闻 + API docs + HuggingFace。
 *
 * 策略（激进）：
 * 1. 默认值优先选当前最新旗舰（宁可有 404 风险也要最新）
 * 2. 列表里同时包括最新 + 上一代稳定版，让用户降级可用
 * 3. vision flag 只在明确支持图片输入的模型上标 true
 */
/**
 * v0.2.2 精简：每厂商最新 2 代主流 + 1 个 vision 端点（主流不识图时）。
 * 老 id 不删，进 legacyModels —— UI 下拉看不到，但 v0.1.x 残留 settings 仍能 load metadata。
 */
export const LLM_PRESETS: Record<string, LLMPreset> = {
  deepseek: {
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-v4-pro',
    // DS 至今没官方 vision 端点（V4 系是纯文本），cu 任务用 helper 时切到 Claude/Kimi
    models: [
      {
        id: 'deepseek-v4-pro',
        label: 'DeepSeek V4 Pro',
        note: '2026-04 旗舰，1M 上下文 / 384K 输出，agent + 编码顶级，默认',
      },
      {
        id: 'deepseek-v4-flash',
        label: 'DeepSeek V4 Flash',
        note: '2026-04 性价比版，1M 上下文，工具调用 + JSON 输出',
      },
    ],
    legacyModels: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat (Legacy)', note: '官方已弃用，等价 V4 Flash 非思考' },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner (Legacy)', note: '官方已弃用，等价 V4 Flash 思考' },
    ],
  },
  kimi: {
    // 国际版 api.moonshot.ai（Kimi K3 所在；platform.kimi.ai 签发的 sk- key 也走这里）。
    // 中国区 api.moonshot.cn 的老 K2 系仍可用但暂无 K3，需要走 .cn 请在"自定义"里改 baseUrl。
    provider: 'kimi',
    baseUrl: 'https://api.moonshot.ai/v1',
    model: 'kimi-k3',
    visionFallbackModel: 'kimi-k2.6',
    models: [
      {
        id: 'kimi-k3',
        label: 'Kimi K3',
        note: '2026-07-16 最新旗舰，2.8T MoE / 1M 上下文，独立评测已超 Claude Opus 4.8，默认',
      },
      {
        id: 'kimi-k2.6',
        label: 'Kimi K2.6',
        vision: true,
        note: '上一代旗舰，256K 上下文，原生多模态，发图/回退用',
      },
      {
        id: 'kimi-k2.7-code',
        label: 'Kimi K2.7 Code',
        note: '2026 编码特化版，256K 上下文，跑代码任务',
      },
      {
        id: 'kimi-k2.5',
        label: 'Kimi K2.5',
        vision: true,
        note: '再上一代，256K 上下文，多模态，稳定可回退',
      },
    ],
    legacyModels: [
      { id: 'kimi-k2-turbo-preview', label: 'Kimi K2 Turbo Preview (Legacy)', note: '2026-05 下线' },
      { id: 'kimi-k2-thinking-turbo', label: 'Kimi K2 Thinking Turbo (Legacy)', note: '2026-05 下线' },
      { id: 'kimi-k2-thinking', label: 'Kimi K2 Thinking (Legacy)', note: '2026-05 下线' },
      { id: 'kimi-k2-0905-preview', label: 'Kimi K2 0905 (Legacy)', note: '2026-05 下线' },
    ],
  },
  'kimi-code': {
    // Kimi Code 订阅端（会员制，区别于 moonshot 开放平台按量付费）。OpenAI 兼容。
    // 端点 api.kimi.com/coding/v1，model id 是 k3 / kimi-for-coding*（不是 kimi-k3）。
    // key 从 kimi.com/code/console 拿（sk-kimi-…）。全系要 temperature=1（见 temperatureForModel）。
    provider: 'kimi-code',
    baseUrl: 'https://api.kimi.com/coding/v1',
    model: 'k3',
    models: [
      {
        id: 'k3',
        label: 'Kimi K3 (Code)',
        note: '2026-07 旗舰，thinking，1M 上下文（Allegretto+ 会员），擅长编程/游戏3D/知识，默认',
      },
      {
        id: 'kimi-for-coding',
        label: 'Kimi K2.7 Code',
        note: 'K2.7 编码版，全会员可用',
      },
      {
        id: 'kimi-for-coding-highspeed',
        label: 'Kimi K2.7 Code HighSpeed',
        note: 'K2.7 高速版（Allegretto+ 会员）',
      },
    ],
  },
  glm: {
    provider: 'glm',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.2',
    visionFallbackModel: 'glm-4v-flash',
    models: [
      {
        id: 'glm-5.2',
        label: 'GLM-5.2',
        note: '2026-07 旗舰，744B MoE，开源前沿最强，GPQA Diamond 91.2 / SWE-Bench Pro 62.1，默认',
      },
      {
        id: 'glm-5.1',
        label: 'GLM-5.1',
        note: '上一代主力，agentic 强项',
      },
      {
        id: 'glm-4v-flash',
        label: 'GLM-4V Flash',
        vision: true,
        note: '视觉端点，免费，并发 10，cu 任务用',
      },
    ],
    legacyModels: [
      { id: 'glm-5', label: 'GLM-5 (Legacy)', note: '744B MoE coding' },
      { id: 'glm-4.7', label: 'GLM-4.7 (Legacy)', note: '204K 上下文' },
      { id: 'glm-4.6', label: 'GLM-4.6 (Legacy)' },
      { id: 'glm-4.5-air', label: 'GLM-4.5 Air (Legacy)', note: '轻量便宜' },
      { id: 'glm-4v-plus', label: 'GLM-4V Plus (Legacy)', vision: true },
      { id: 'glm-4.1v-thinking-flashx', label: 'GLM-4.1V Thinking FlashX (Legacy)', vision: true },
    ],
  },
  qwen: {
    // 阿里云百炼 OpenAI 兼容端点（北京区）；国际区（新加坡/弗吉尼亚）base url 不同，需要走"自定义"
    provider: 'qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.6-max-preview',
    visionFallbackModel: 'qwen-vl-max',
    models: [
      {
        id: 'qwen3.6-max-preview',
        label: 'Qwen3.6 Max Preview',
        note: '2026-04 旗舰预览版，默认',
      },
      {
        id: 'qwen3.6-plus',
        label: 'Qwen3.6 Plus',
        note: '主力变体，性价比平衡',
      },
      {
        id: 'qwen-vl-max',
        label: 'Qwen VL Max',
        vision: true,
        note: '视觉旗舰端点，cu 任务用',
      },
    ],
    legacyModels: [
      { id: 'qwen3.6-flash', label: 'Qwen3.6 Flash (Legacy)' },
      { id: 'qwen3-max', label: 'Qwen3 Max (Legacy)' },
      { id: 'qwen3.5-omni-plus', label: 'Qwen3.5 Omni Plus (Legacy)', vision: true },
      { id: 'qwen-plus', label: 'Qwen Plus (Legacy)' },
      { id: 'qwen-flash', label: 'Qwen Flash (Legacy)' },
      { id: 'qwen-turbo', label: 'Qwen Turbo (Legacy)' },
    ],
  },
  minimax: {
    // MiniMax model ID 大小写敏感（官方用 PascalCase MiniMax-M2.7）
    // 注：M2 系列是推理/工具模型，未确认 vision 能力，故均不标 vision: true
    // 如需图片输入，请用 OpenAI / Claude / Kimi vision / GLM-4V 等已验证的 vision 模型
    provider: 'minimax',
    baseUrl: 'https://api.minimax.chat/v1',
    model: 'MiniMax-M2.7',
    models: [
      {
        id: 'MiniMax-M2.7',
        label: 'MiniMax M2.7',
        note: '2026-03 最新，230B MoE，205K 上下文，推理+工具，默认',
      },
      {
        id: 'MiniMax-M2.5',
        label: 'MiniMax M2.5',
        note: '上一代稳定版',
      },
    ],
    legacyModels: [
      { id: 'MiniMax-M2.7-highspeed', label: 'MiniMax M2.7 HighSpeed (Legacy)', note: '~100 TPS' },
      { id: 'MiniMax-M2', label: 'MiniMax M2 (Legacy)' },
    ],
  },
  openai: {
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5.6-sol',
    visionFallbackModel: 'gpt-5.6-luna',
    models: [
      {
        id: 'gpt-5.6-sol',
        label: 'GPT-5.6 Sol',
        vision: true,
        note: '2026-07-09 旗舰，复杂推理/代码/agent 最强（gpt-5.6 是它的别名），默认',
      },
      {
        id: 'gpt-5.6-terra',
        label: 'GPT-5.6 Terra',
        vision: true,
        note: '平衡版，更低成本，日常主力',
      },
      {
        id: 'gpt-5.6-luna',
        label: 'GPT-5.6 Luna',
        vision: true,
        note: '快速便宜，高并发/识图，cu 推荐',
      },
    ],
    legacyModels: [
      { id: 'gpt-5.4', label: 'GPT-5.4 Thinking (Legacy)', vision: true },
      { id: 'gpt-5.4-mini', label: 'GPT-5.4 mini (Legacy)', vision: true },
      { id: 'gpt-5.4-pro', label: 'GPT-5.4 Pro (Legacy)', vision: true },
      { id: 'gpt-5.3-instant', label: 'GPT-5.3 Instant (Legacy)', vision: true },
      { id: 'gpt-5', label: 'GPT-5 (Legacy)', vision: true },
    ],
  },
  claude: {
    provider: 'claude',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-opus-4-8',
    visionFallbackModel: 'claude-haiku-4-5',
    models: [
      {
        id: 'claude-opus-4-8',
        label: 'Claude Opus 4.8',
        vision: true,
        note: '2026-05 旗舰，Artificial Analysis 智能指数榜首，agentic coding + computer_use 最强，1M 上下文，默认',
      },
      {
        id: 'claude-sonnet-5',
        label: 'Claude Sonnet 5',
        vision: true,
        note: 'Claude 5 代主力，1M 上下文，性价比最佳',
      },
      {
        id: 'claude-haiku-4-5',
        label: 'Claude Haiku 4.5',
        vision: true,
        note: '最便宜最快，200K 上下文，cu 任务用',
      },
    ],
    legacyModels: [
      { id: 'claude-opus-4-7', label: 'Claude Opus 4.7 (Legacy)', vision: true },
      { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (Legacy)', vision: true },
      { id: 'claude-opus-4-6', label: 'Claude Opus 4.6 (Legacy)', vision: true },
      { id: 'claude-opus-4-5', label: 'Claude Opus 4.5 (Legacy)', vision: true },
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5 (Legacy)', vision: true },
    ],
  },
  ollama: {
    provider: 'ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen3',
    visionFallbackModel: 'gemma4',
    models: [
      {
        id: 'qwen3',
        label: 'Qwen3',
        note: '中文最强开源本地，推荐 8B/14B/32B，默认',
      },
      {
        id: 'gemma4',
        label: 'Gemma 4',
        vision: true,
        note: '2026-04 Google 最新开源，多模态，cu 任务用',
      },
    ],
    legacyModels: [
      { id: 'llama3.3', label: 'Llama 3.3 (Legacy)', note: 'Meta 70B' },
      { id: 'deepseek-r1', label: 'DeepSeek R1 (Legacy)', note: '推理模型' },
      { id: 'gemma3', label: 'Gemma 3 (Legacy)', vision: true },
      { id: 'phi4', label: 'Phi-4 (Legacy)', note: '微软 14B' },
      { id: 'mistral', label: 'Mistral (Legacy)', note: '7B 通用' },
    ],
  },
  custom: {
    provider: 'custom',
    baseUrl: '',
    model: '',
    models: [],
  },
};

/** 查找某 provider 下 model 的元信息（找不到返回 undefined）。
 * 先查 models（UI 在用的），再查 legacyModels（v0.1.x 残留兼容），都没就 undefined。 */
export function findModelInfo(provider: string, modelId: string): ModelInfo | undefined {
  const preset = Object.values(LLM_PRESETS).find((p) => p.provider === provider);
  if (!preset) return undefined;
  return preset.models.find((m) => m.id === modelId) ?? preset.legacyModels?.find((m) => m.id === modelId);
}

/** 判断当前 LLMConfig 是否支持图片输入（custom 默认 true，由用户自行负责） */
export function supportsVision(config: LLMConfig): boolean {
  if (config.provider === 'custom') return true;
  const info = findModelInfo(config.provider, config.model);
  return !!info?.vision;
}
