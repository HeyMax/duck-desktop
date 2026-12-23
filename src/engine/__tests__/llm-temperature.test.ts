import { describe, it, expect } from 'vitest';
import { temperatureForModel } from '../llm';

/**
 * Moonshot Kimi K2 系列硬限制 temperature=1，其他值 400。实测错误信息：
 *   {"error":{"message":"invalid temperature: only 1 is allowed for this model"}}
 *
 * 用户报：选 kimi-k2.6 / kimi-k2.5 都炸（达客原本送 0.7 / 0.3）。
 */
describe('temperatureForModel', () => {
  it('普通模型用调用方默认值', () => {
    expect(temperatureForModel('gpt-4o', 0.7)).toBe(0.7);
    expect(temperatureForModel('claude-sonnet-4-6', 0.3)).toBe(0.3);
    expect(temperatureForModel('qwen-plus', 0.5)).toBe(0.5);
  });

  it('Kimi K2 系列强制 = 1（覆盖整个 K2 generation）', () => {
    expect(temperatureForModel('kimi-k2.6', 0.7)).toBe(1);
    expect(temperatureForModel('kimi-k2.5', 0.7)).toBe(1);
    expect(temperatureForModel('kimi-k2-turbo-preview', 0.7)).toBe(1);
    expect(temperatureForModel('kimi-k2-thinking', 0.3)).toBe(1);
    expect(temperatureForModel('kimi-k2-thinking-turbo', 0.3)).toBe(1);
    expect(temperatureForModel('kimi-k2-0905-preview', 0.3)).toBe(1);
  });

  it('大小写不敏感（防用户在 Settings 手填 KIMI-K2.6）', () => {
    expect(temperatureForModel('KIMI-K2.6', 0.7)).toBe(1);
    expect(temperatureForModel('Kimi-K2-Thinking', 0.3)).toBe(1);
  });

  it('Kimi 老款（K1 / 128k 等）不受影响', () => {
    expect(temperatureForModel('moonshot-v1-32k', 0.7)).toBe(0.7);
    expect(temperatureForModel('kimi-128k', 0.5)).toBe(0.5);
  });

  it('空 modelId / undefined 安全降级用默认值', () => {
    expect(temperatureForModel('', 0.6)).toBe(0.6);
    expect(temperatureForModel(undefined as unknown as string, 0.4)).toBe(0.4);
  });
});
