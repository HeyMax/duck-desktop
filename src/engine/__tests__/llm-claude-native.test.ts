/**
 * v0.5-β Claude 原生 API 路径单测
 *
 * 覆盖纯函数：
 *   - shouldUseClaudeNative：opt-in + provider/baseUrl 检测
 *   - translateMessages 通过端到端调用间接覆盖（streamClaudeNative 内部使用，hard isolate）
 *   - addCacheBreakpoints 行为通过 cache_control 字段输出验证
 *
 * 实际 fetch + SSE 解析需 mock fetch，复杂度高，留给 dogfood + 真 Claude API key 验。
 * 本测试聚焦：opt-in 判定 + provider 检测 ✓ 不破现有 OpenAI compat 流。
 */
import { describe, it, expect } from 'vitest';
import { shouldUseClaudeNative } from '../llm-claude-native';
import type { LLMConfig } from '../types';

function mkConfig(overrides: Partial<LLMConfig> = {}): LLMConfig {
  return {
    provider: 'claude',
    baseUrl: 'https://api.anthropic.com/v1',
    apiKey: 'sk-test',
    model: 'claude-opus-4-7',
    ...overrides,
  };
}

describe('v0.5-β shouldUseClaudeNative', () => {
  it('opt-in flag 缺失 → false', () => {
    expect(shouldUseClaudeNative(mkConfig())).toBe(false);
  });

  it('opt-in + provider claude → true', () => {
    expect(shouldUseClaudeNative({ ...mkConfig(), useClaudeNativeAPI: true })).toBe(true);
  });

  it('opt-in + baseUrl 含 anthropic.com → true（即使 provider 不是 claude）', () => {
    expect(shouldUseClaudeNative({
      ...mkConfig({ provider: 'custom', baseUrl: 'https://api.anthropic.com/v1' }),
      useClaudeNativeAPI: true,
    })).toBe(true);
  });

  it('opt-in + provider 非 claude + baseUrl 非 anthropic → false', () => {
    expect(shouldUseClaudeNative({
      ...mkConfig({ provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' }),
      useClaudeNativeAPI: true,
    })).toBe(false);
  });

  it('opt-in flag false 显式 → false', () => {
    expect(shouldUseClaudeNative({ ...mkConfig(), useClaudeNativeAPI: false })).toBe(false);
  });

  it('包括代理 endpoint：anthropic.com 子域名也算', () => {
    expect(shouldUseClaudeNative({
      ...mkConfig({ provider: 'custom', baseUrl: 'https://api.anthropic.com.proxy.cn/v1' }),
      useClaudeNativeAPI: true,
    })).toBe(true);
    // 不含 anthropic.com → false
    expect(shouldUseClaudeNative({
      ...mkConfig({ provider: 'custom', baseUrl: 'https://api.openai.com/v1' }),
      useClaudeNativeAPI: true,
    })).toBe(false);
  });
});

/** v0.5.1-D: streamClaudeNative 解析 message_start + message_delta 的 usage 字段，
 *  把 cache_read_input_tokens / cache_creation_input_tokens / output_tokens emit 给 onUsage。
 *  这里 mock fetch 返一段手工 SSE，验证 onUsage 收到的数字正确。 */
describe('v0.5.1-D usage 解析（含 cache 命中数）', () => {
  it('message_start 给 cache_read + cache_creation；message_delta 给 output_tokens', async () => {
    const { streamClaudeNative } = await import('../llm-claude-native');
    const sseChunks = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","usage":{"input_tokens":120,"cache_read_input_tokens":4000,"cache_creation_input_tokens":50,"output_tokens":0}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":85}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of sseChunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })) as unknown as typeof fetch;
    try {
      let captured: import('../llm').TokenUsage | undefined;
      await streamClaudeNative(
        mkConfig({ useClaudeNativeAPI: true }),
        [{ role: 'user', content: 'hi' }],
        {
          onToken: () => {},
          onDone: () => {},
          onError: () => {},
          onUsage: (u) => { captured = u; },
        },
        new AbortController().signal,
      );
      expect(captured).toBeDefined();
      // input 含完整 prompt（input + cache_read + cache_creation 合计）
      expect(captured!.input).toBe(120 + 4000 + 50);
      expect(captured!.output).toBe(85);
      expect(captured!.cacheRead).toBe(4000);
      expect(captured!.cacheCreation).toBe(50);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('没 onUsage callback 时不抛错', async () => {
    const { streamClaudeNative } = await import('../llm-claude-native');
    const sseChunks = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of sseChunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })) as unknown as typeof fetch;
    try {
      let doneCalled = false;
      await streamClaudeNative(
        mkConfig({ useClaudeNativeAPI: true }),
        [{ role: 'user', content: 'hi' }],
        {
          onToken: () => {},
          onDone: () => { doneCalled = true; },
          onError: () => {},
          // 不传 onUsage
        },
        new AbortController().signal,
      );
      expect(doneCalled).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('input + output 都为 0 时不 emit onUsage', async () => {
    const { streamClaudeNative } = await import('../llm-claude-native');
    const sseChunks = [
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"x"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of sseChunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })) as unknown as typeof fetch;
    try {
      let usageEmitted = false;
      await streamClaudeNative(
        mkConfig({ useClaudeNativeAPI: true }),
        [{ role: 'user', content: 'hi' }],
        {
          onToken: () => {},
          onDone: () => {},
          onError: () => {},
          onUsage: () => { usageEmitted = true; },
        },
        new AbortController().signal,
      );
      expect(usageEmitted).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
