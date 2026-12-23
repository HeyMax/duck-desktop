/**
 * 轻量行级 diff（纯函数，无第三方依赖，便于单测）—— 工作台预览画布「版本对比」用。
 *
 * 基于最长公共子序列（LCS）动态规划，产出统一 diff 序列：
 *   - context：两版都有的行（灰）
 *   - del：base 有、target 没有的行（红，前缀 -）
 *   - add：target 有、base 没有的行（绿，前缀 +）
 *
 * 设计取舍：
 *   - 按「整行」为最小单位比较（不做行内字符级 diff），足够渲染 +/- 着色的统一视图。
 *   - LCS 表为 O(n·m)，对预览级文本（已在上游截断到 2MB）足够；超大输入见 MAX_DIFF_LINES 兜底。
 */

export type DiffOp = 'context' | 'add' | 'del';

export interface DiffLine {
  op: DiffOp;
  /** 行文本（不含换行符，也不含 +/- 前缀，前缀由 UI 层加） */
  text: string;
  /** 在 base（旧版）中的行号（1-based），add 行为 undefined */
  aLine?: number;
  /** 在 target（新版）中的行号（1-based），del 行为 undefined */
  bLine?: number;
}

export interface DiffStats {
  added: number;
  removed: number;
}

/** 超过此行数不做 O(n·m) LCS（防病态内存），退化成「全删 + 全增」的粗粒度 diff。 */
export const MAX_DIFF_LINES = 4000;

/** 把文本切成行数组。空串 → 单个空行会造成噪声，这里统一按 \n split 并去掉末尾空行。 */
function toLines(s: string): string[] {
  if (s === '') return [];
  const lines = s.split('\n');
  // 末尾换行会产出一个多余空行，去掉它（大多数编辑器末尾有换行）
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * 计算 base → target 的行级统一 diff。
 * @param base 旧版内容（上一版 / 更老的版本）
 * @param target 新版内容（选中的版本 / 当前）
 */
export function lineDiff(base: string, target: string): DiffLine[] {
  const a = toLines(base);
  const b = toLines(target);
  const n = a.length;
  const m = b.length;

  if (n === 0 && m === 0) return [];

  // 病态大文件兜底：直接全删旧 + 全增新，不建 LCS 表。
  if (n > MAX_DIFF_LINES || m > MAX_DIFF_LINES) {
    const out: DiffLine[] = [];
    for (let i = 0; i < n; i += 1) out.push({ op: 'del', text: a[i], aLine: i + 1 });
    for (let j = 0; j < m; j += 1) out.push({ op: 'add', text: b[j], bLine: j + 1 });
    return out;
  }

  // LCS DP 表：dp[i][j] = a[i..] 与 b[j..] 的最长公共子序列长度
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  // 回溯出统一序列
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: 'context', text: a[i], aLine: i + 1, bLine: j + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ op: 'del', text: a[i], aLine: i + 1 });
      i += 1;
    } else {
      out.push({ op: 'add', text: b[j], bLine: j + 1 });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ op: 'del', text: a[i], aLine: i + 1 });
    i += 1;
  }
  while (j < m) {
    out.push({ op: 'add', text: b[j], bLine: j + 1 });
    j += 1;
  }
  return out;
}

/** 统计新增/删除行数（UI 头部展示 +N -M） */
export function diffStats(lines: DiffLine[]): DiffStats {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.op === 'add') added += 1;
    else if (l.op === 'del') removed += 1;
  }
  return { added, removed };
}
