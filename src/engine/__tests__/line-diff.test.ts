/**
 * 行级 diff 纯函数测试 —— 工作台预览「版本对比」的确定性验证。
 */
import { describe, it, expect } from 'vitest';
import { lineDiff, diffStats, MAX_DIFF_LINES, type DiffLine } from '../line-diff';

/** 便捷断言：把 diff 压成 "±行文本" 序列，方便比对 */
function shape(lines: DiffLine[]): string[] {
  return lines.map((l) => (l.op === 'add' ? '+' : l.op === 'del' ? '-' : ' ') + l.text);
}

describe('lineDiff', () => {
  it('两个空串 → 空 diff', () => {
    expect(lineDiff('', '')).toEqual([]);
  });

  it('内容完全相同 → 全 context，无增删', () => {
    const d = lineDiff('a\nb\nc', 'a\nb\nc');
    expect(d.every((l) => l.op === 'context')).toBe(true);
    expect(diffStats(d)).toEqual({ added: 0, removed: 0 });
  });

  it('从空 → 有内容 = 全新增', () => {
    const d = lineDiff('', 'x\ny');
    expect(shape(d)).toEqual(['+x', '+y']);
    expect(diffStats(d)).toEqual({ added: 2, removed: 0 });
  });

  it('有内容 → 空 = 全删除', () => {
    const d = lineDiff('x\ny', '');
    expect(shape(d)).toEqual(['-x', '-y']);
    expect(diffStats(d)).toEqual({ added: 0, removed: 2 });
  });

  it('中间插入一行', () => {
    const d = lineDiff('a\nc', 'a\nb\nc');
    expect(shape(d)).toEqual([' a', '+b', ' c']);
    expect(diffStats(d)).toEqual({ added: 1, removed: 0 });
  });

  it('中间删除一行', () => {
    const d = lineDiff('a\nb\nc', 'a\nc');
    expect(shape(d)).toEqual([' a', '-b', ' c']);
    expect(diffStats(d)).toEqual({ added: 0, removed: 1 });
  });

  it('一行被替换 = 删旧 + 增新', () => {
    const d = lineDiff('a\nOLD\nc', 'a\nNEW\nc');
    expect(shape(d)).toEqual([' a', '-OLD', '+NEW', ' c']);
    expect(diffStats(d)).toEqual({ added: 1, removed: 1 });
  });

  it('行号正确标注（1-based，context 双号 / add 只有 bLine / del 只有 aLine）', () => {
    const d = lineDiff('a\nb', 'a\nX\nb');
    const ctxA = d.find((l) => l.op === 'context' && l.text === 'a')!;
    expect(ctxA.aLine).toBe(1);
    expect(ctxA.bLine).toBe(1);
    const add = d.find((l) => l.op === 'add')!;
    expect(add.bLine).toBe(2);
    expect(add.aLine).toBeUndefined();
    const ctxB = d.find((l) => l.op === 'context' && l.text === 'b')!;
    expect(ctxB.aLine).toBe(2);
    expect(ctxB.bLine).toBe(3);
  });

  it('末尾换行不产生噪声空行', () => {
    const d = lineDiff('a\nb\n', 'a\nb\n');
    expect(d.every((l) => l.op === 'context')).toBe(true);
    expect(d.length).toBe(2);
  });

  it('保留空行为有意义的上下文', () => {
    const d = lineDiff('a\n\nb', 'a\n\nb');
    expect(d.length).toBe(3); // a, 空行, b
  });

  it('复杂交错场景（LCS 最优对齐）', () => {
    const d = lineDiff('1\n2\n3\n4\n5', '1\n3\n4\n6');
    // 2 删、5 删、6 增；1/3/4 保留
    expect(diffStats(d)).toEqual({ added: 1, removed: 2 });
    const kept = d.filter((l) => l.op === 'context').map((l) => l.text);
    expect(kept).toEqual(['1', '3', '4']);
  });

  it('超大输入走兜底路径（全删 + 全增）', () => {
    const big = Array.from({ length: MAX_DIFF_LINES + 1 }, (_, i) => `L${i}`).join('\n');
    const d = lineDiff(big, big);
    // 兜底：不做 LCS，全部当删+增
    const stats = diffStats(d);
    expect(stats.removed).toBe(MAX_DIFF_LINES + 1);
    expect(stats.added).toBe(MAX_DIFF_LINES + 1);
  });
});
