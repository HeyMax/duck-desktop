/**
 * YAML-subset frontmatter parser + serializer
 *
 * 记忆文件只用 key: value 单行字段，不支持嵌套 / 列表 / 多行。
 * 这就够了——我们存的所有字段都是 string（name/description/type/created/updated）。
 *
 * 格式：
 *   ---
 *   key: value
 *   key2: value2
 *   ---
 *   body...
 */

export interface ParsedFrontmatter {
  /** 解析出来的 key-value（全都是 string） */
  frontmatter: Record<string, string>;
  /** frontmatter 下面的正文（已 trim 前后空白） */
  body: string;
}

/**
 * 解析 markdown 文件。没有 frontmatter 或格式不对就返回空对象 + 完整原文。
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  if (!raw.startsWith('---')) {
    return { frontmatter: {}, body: raw.trim() };
  }
  // 找第二个 --- （第一行是开头 ---，至少第二行开始找结束）
  const lines = raw.split(/\r?\n/);
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    // 没找到结束标志，当成没 frontmatter
    return { frontmatter: {}, body: raw.trim() };
  }
  const fmLines = lines.slice(1, endIdx);
  const bodyLines = lines.slice(endIdx + 1);
  const frontmatter: Record<string, string> = {};
  for (const line of fmLines) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    let value = m[2].trim();
    // 去掉外层引号 "..." 或 '...'
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    frontmatter[key] = value;
  }
  return { frontmatter, body: bodyLines.join('\n').trim() };
}

/**
 * 序列化成 markdown 文件。frontmatter key 按传入顺序写入（不排序）。
 * value 含特殊字符时用双引号包起来。
 */
export function serializeFrontmatter(
  frontmatter: Record<string, string>,
  body: string,
): string {
  const lines: string[] = ['---'];
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value == null) continue;
    const needsQuote = /[:"'\n#]/.test(value) || value !== value.trim();
    const quoted = needsQuote
      ? `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
      : value;
    lines.push(`${key}: ${quoted}`);
  }
  lines.push('---');
  lines.push('');
  lines.push(body.trim());
  lines.push('');
  return lines.join('\n');
}

/**
 * 只读前 N 行 frontmatter，不处理 body。用于 scan 阶段的 fast path
 * —— 200 个文件 × 30 行 的 I/O 代价比全量读小一个数量级。
 */
export function parseFrontmatterFromHead(
  head: string,
): { frontmatter: Record<string, string>; terminated: boolean } {
  if (!head.startsWith('---')) {
    return { frontmatter: {}, terminated: false };
  }
  const lines = head.split(/\r?\n/);
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    return { frontmatter: {}, terminated: false };
  }
  const fm: Record<string, string> = {};
  for (const line of lines.slice(1, endIdx)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    fm[m[1]] = v;
  }
  return { frontmatter: fm, terminated: true };
}
