import { describe, it, expect } from 'vitest';
import { LLM_PRESETS, supportsVision, temperatureForModel, findModelInfo } from '../llm';
import type { LLMConfig } from '../types';

/**
 * B.1 / B.2 模型支持铁律 - schema 自洽 + 老 id 兼容。
 *
 * v0.2.0 模型列表大幅刷新（DS V4 / Kimi K2.6 / Claude Opus 4.7 / GLM 5 / Qwen 3.6 等），
 * 但**老 model id 必须仍能查到 ModelInfo**，否则 v0.1.x 用户 settings 里残留的 model id
 * （如 deepseek-chat / kimi-k2-thinking）启动就 crash。
 */

describe('B.1 模型 preset schema 自洽', () => {
  for (const [providerKey, preset] of Object.entries(LLM_PRESETS)) {
    it(`${providerKey}: default model 在 models 列表里`, () => {
      if (!preset.model) {
        // 允许 custom provider 留空
        expect(providerKey).toBe('custom');
        return;
      }
      const ids = preset.models.map((m) => m.id);
      expect(ids).toContain(preset.model);
    });

    it(`${providerKey}: models 不为空 + 每条有 label`, () => {
      if (providerKey === 'custom') return;
      expect(preset.models.length).toBeGreaterThan(0);
      for (const m of preset.models) {
        expect(m.id).toBeTruthy();
        expect(m.label).toBeTruthy();
      }
    });
  }
});

describe('B.2 老 model id 兼容（v0.1.x 用户 settings 残留）', () => {
  // v0.2.2 精简后 legacy id 不在 preset.models（UI 下拉看不到），
  // 但必须仍能通过 findModelInfo 查到 metadata（看 preset.legacyModels）。
  const legacyIds = [
    // DeepSeek 老 id
    ['deepseek', 'deepseek-chat'],
    ['deepseek', 'deepseek-reasoner'],
    // Kimi K2 老变体
    ['kimi', 'kimi-k2-thinking'],
    ['kimi', 'kimi-k2-thinking-turbo'],
    ['kimi', 'kimi-k2-turbo-preview'],
    ['kimi', 'kimi-k2-0905-preview'],
    // GLM 老 id
    ['glm', 'glm-5'],
    ['glm', 'glm-4.6'],
    ['glm', 'glm-4.5-air'],
    ['glm', 'glm-4v-plus'],
    // Qwen 老 id
    ['qwen', 'qwen3.6-flash'],
    ['qwen', 'qwen3-max'],
    ['qwen', 'qwen-plus'],
    ['qwen', 'qwen-turbo'],
    // OpenAI 老 id
    ['openai', 'gpt-5.4'],
    ['openai', 'gpt-5.4-pro'],
    ['openai', 'gpt-5'],
    // Claude 老 id
    ['claude', 'claude-opus-4-7'],
    ['claude', 'claude-sonnet-4-6'],
    ['claude', 'claude-opus-4-6'],
    ['claude', 'claude-sonnet-4-5'],
    // Ollama 老 id
    ['ollama', 'llama3.3'],
    ['ollama', 'mistral'],
  ];

  for (const [provider, modelId] of legacyIds) {
    it(`${provider}/${modelId} 仍能通过 findModelInfo 查到`, () => {
      const info = findModelInfo(provider, modelId);
      expect(info).toBeTruthy();
      expect(info?.id).toBe(modelId);
    });
  }

  // 上一代主力（如 K2.5）按 v0.2.2 决策仍保留在 preset.models（UI 仍可选）。
  const currentIds = [
    ['deepseek', 'deepseek-v4-pro'],
    ['deepseek', 'deepseek-v4-flash'],
    ['kimi', 'kimi-k3'],
    ['kimi', 'kimi-k2.6'],
    ['kimi', 'kimi-k2.5'],
    ['claude', 'claude-opus-4-8'],
    ['claude', 'claude-sonnet-5'],
    ['claude', 'claude-haiku-4-5'],
  ];
  for (const [provider, modelId] of currentIds) {
    it(`${provider}/${modelId} 在 preset.models（UI 可见）`, () => {
      const ids = LLM_PRESETS[provider].models.map((m) => m.id);
      expect(ids).toContain(modelId);
    });
  }
});

describe('B.x model-aware 行为函数', () => {
  it('temperatureForModel: Kimi K 系列（K2/K3）强制 1', () => {
    expect(temperatureForModel('kimi-k2.6', 0.7)).toBe(1);
    expect(temperatureForModel('kimi-k2.5', 0.3)).toBe(1);
    expect(temperatureForModel('kimi-k2-thinking', 0.5)).toBe(1);
    expect(temperatureForModel('kimi-k3', 0.7)).toBe(1);
    // Kimi Code 订阅端 model id
    expect(temperatureForModel('k3', 0.7)).toBe(1);
    expect(temperatureForModel('kimi-for-coding', 0.5)).toBe(1);
  });

  it('temperatureForModel: 非 K2 使用调用方默认', () => {
    expect(temperatureForModel('deepseek-v4-pro', 0.7)).toBe(0.7);
    expect(temperatureForModel('claude-opus-4-7', 0.3)).toBe(0.3);
  });

  it('supportsVision: Kimi K2.6 (vision: true) → true', () => {
    const cfg: LLMConfig = {
      provider: 'kimi',
      baseUrl: 'https://api.moonshot.cn/v1',
      model: 'kimi-k2.6',
      apiKey: 'sk-test',
    };
    expect(supportsVision(cfg)).toBe(true);
  });

  it('supportsVision: DS V4 Pro (无 vision flag) → false', () => {
    const cfg: LLMConfig = {
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-v4-pro',
      apiKey: 'sk-test',
    };
    expect(supportsVision(cfg)).toBe(false);
  });
});
