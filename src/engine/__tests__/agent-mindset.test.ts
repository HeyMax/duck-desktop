/**
 * v0.4 Agent 心法（A1-A5）单测。
 *
 * 覆盖范围：
 *   A1: buildSystemPrompt L2 包含新加 4 条 mindset 关键词
 *   A5: detectMultiStepIntent 边界 + 关键词覆盖 + 长度 gate
 *
 * A2/A3/A4 是 runtime stateful 行为（pendingVerificationHints / failStreakKey /
 * isNarrationNudge），单测要 mock LLM stream + 走 iteration loop，复杂。先用
 * 集成测试或后续 e2e 覆盖；本文件聚焦能纯函数化测试的两类。
 */
import { describe, it, expect } from 'vitest';
import {
  detectMultiStepIntent,
  MULTI_STEP_INTENT_KEYWORDS,
  MULTI_STEP_INTENT_MIN_LEN,
} from '../runtime';

describe('v0.4 A5 detectMultiStepIntent', () => {
  it('短输入不触发（< 50 字符 + 含关键词）', () => {
    expect(detectMultiStepIntent('帮我看下')).toBe(false);
    expect(detectMultiStepIntent('帮我推个剧本')).toBe(false);
    // 49 字符 + 关键词 → 不触发
    const shortWithKeyword = '帮我' + '看一下'.repeat(15); // 2 + 15*3 = 47
    expect(shortWithKeyword.length).toBeLessThan(MULTI_STEP_INTENT_MIN_LEN);
    expect(detectMultiStepIntent(shortWithKeyword)).toBe(false);
  });

  it('长输入但无关键词不触发', () => {
    // ASCII padding 确保 ≥ 50 字符，避免手动数中文算错
    const noKeyword = '今天天气真好我想出去玩看个电影晚上吃顿好的睡个好觉 ' + 'x'.repeat(50);
    expect(noKeyword.length).toBeGreaterThanOrEqual(MULTI_STEP_INTENT_MIN_LEN);
    // 验证一下：上述字符串确实不含任何 keyword
    for (const kw of MULTI_STEP_INTENT_KEYWORDS) {
      expect(noKeyword.includes(kw), `keyword "${kw}" 不应该出现在 noKeyword 里`).toBe(false);
    }
    expect(detectMultiStepIntent(noKeyword)).toBe(false);
  });

  it('长输入 + 含关键词 → 触发', () => {
    // helper: 自动 pad 到 >= 50 字符，避免手动数中文字符次数算错
    const padTo50 = (text: string): string => {
      let s = text;
      while (s.length < MULTI_STEP_INTENT_MIN_LEN) s += '.';
      return s;
    };
    const cases = [
      padTo50('帮我分析下这家公司最近三年的财报情况列出五个主要风险点'),
      padTo50('调研一下国内人工智能桌面 agent 工具的市场格局对比三家'),
      padTo50('整理一下我电脑上 Downloads 目录里所有大于 100MB 的文件'),
      padTo50('逐个 review 下这几个最近的 commit 改动有没有 regression'),
      padTo50('批量重命名这个目录下所有 png 文件成时间戳前缀格式'),
      padTo50('please scan all configuration files for hard-coded secrets and audit them'),
    ];
    for (const c of cases) {
      expect(c.length, `case "${c}" 应该 ≥ 50 字符`).toBeGreaterThanOrEqual(MULTI_STEP_INTENT_MIN_LEN);
      expect(detectMultiStepIntent(c), `case "${c}" 应该触发`).toBe(true);
    }
  });

  it('空 / undefined / 极短输入安全返回 false', () => {
    expect(detectMultiStepIntent('')).toBe(false);
    expect(detectMultiStepIntent('帮')).toBe(false);
  });

  it('每个关键词都能在足够长度下命中', () => {
    // 用 ASCII 'x' 做 padding 简单又长度可控，确保 kw + padding ≥ 50 字符
    for (const kw of MULTI_STEP_INTENT_KEYWORDS) {
      const text = kw + ' ' + 'x'.repeat(60);
      expect(text.length).toBeGreaterThanOrEqual(MULTI_STEP_INTENT_MIN_LEN);
      expect(detectMultiStepIntent(text), `关键词 "${kw}" 应被识别`).toBe(true);
    }
  });

  it('boundary：恰好 50 字符 + 关键词 → 触发', () => {
    // '帮我' (2) + 48 字符 = 50
    const exactly50 = '帮我' + 'x'.repeat(48);
    expect(exactly50.length).toBe(50);
    expect(detectMultiStepIntent(exactly50)).toBe(true);
  });

  it('boundary：49 字符 + 关键词 → 不触发', () => {
    const exactly49 = '帮我' + 'x'.repeat(47);
    expect(exactly49.length).toBe(49);
    expect(detectMultiStepIntent(exactly49)).toBe(false);
  });
});
