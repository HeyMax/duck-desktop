import { describe, it, expect } from 'vitest';
import { supportsVision } from '../llm';
import type { LLMConfig } from '../types';

/**
 * cu screen_capture 注入 image_url part 前，runtime 必须按 supportsVision(config)
 * 判断当前模型能不能吃 multimodal。文本模型（DS V4 / DS R1 等）收到 image_url 会被
 * serde 拒：unknown variant `image_url`, expected `text`。
 *
 * 这个测试集只覆盖 supportsVision 本身的决策语义。runtime 端的 fallback 渲染逻辑
 * 由 e2e / 集成测试覆盖（vitest 跑 runtime 需要 mock Tauri invoke，超出本测试范围）。
 */

const cfg = (provider: string, model: string): LLMConfig => ({
  provider,
  baseUrl: 'https://example.test',
  model,
  apiKey: 'sk-test',
});

describe('supportsVision — 决定 cu 截图能不能注入 image_url', () => {
  describe('DeepSeek 纯文本模型 → false（曾撞 unknown variant image_url）', () => {
    it('deepseek-v4-pro', () => {
      expect(supportsVision(cfg('deepseek', 'deepseek-v4-pro'))).toBe(false);
    });
    it('deepseek-v4-flash', () => {
      expect(supportsVision(cfg('deepseek', 'deepseek-v4-flash'))).toBe(false);
    });
    it('deepseek-reasoner', () => {
      expect(supportsVision(cfg('deepseek', 'deepseek-reasoner'))).toBe(false);
    });
  });

  describe('Kimi K2 系列 → true（原生 vision）', () => {
    it('kimi-k2.6', () => {
      expect(supportsVision(cfg('kimi', 'kimi-k2.6'))).toBe(true);
    });
    it('kimi-k2.5', () => {
      expect(supportsVision(cfg('kimi', 'kimi-k2.5'))).toBe(true);
    });
  });

  describe('未知 model id（用户改了 model 字段乱填）→ false（保守）', () => {
    it('返回 false 而不是抛错', () => {
      expect(supportsVision(cfg('deepseek', 'totally-made-up-model'))).toBe(false);
    });
  });

  describe('custom provider → true（用户自负责）', () => {
    it('custom 不查 preset，默认放行', () => {
      expect(supportsVision(cfg('custom', 'whatever-i-want'))).toBe(true);
    });
  });
});
