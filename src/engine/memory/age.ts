/**
 * 记忆年龄 + 保质期 warning
 *
 * 直接翻自 CC `memdir/memoryAge.ts`。核心洞察：
 *   - LLM 对 ISO 时间戳无感，对 "47 天前" 会主动触发 staleness 推理
 *   - warning 只对 >1 天的记忆生效（今天 / 昨天是新鲜的，打扰反而是噪音）
 */

export function memoryAgeDays(mtimeMs: number): number {
  return Math.max(0, Math.floor((Date.now() - mtimeMs) / 86_400_000));
}

/**
 * 人类可读的年龄字符串，注入到 system prompt 给模型看。
 */
export function memoryAge(mtimeMs: number): string {
  const d = memoryAgeDays(mtimeMs);
  if (d === 0) return '今天';
  if (d === 1) return '昨天';
  if (d < 7) return `${d} 天前`;
  if (d < 30) return `${Math.floor(d / 7)} 周前`;
  if (d < 365) return `${Math.floor(d / 30)} 个月前`;
  return `${Math.floor(d / 365)} 年前`;
}

/**
 * 对 >1 天的记忆生成一段 staleness warning。跟 CC 的措辞对齐，
 * 但翻成中文 + 去掉 "file:line citations" 这种 CC-specific 的词
 * —— 达客的使用场景里记忆大多是偏好 / 项目状态，不是代码引用。
 *
 * 翻译回原版的价值：这段话的措辞在 CC 侧是 eval-validated 过的
 * （motivation 是用户把 47 天前的 stale 记忆当成事实打了差评）。
 */
export function memoryFreshnessText(mtimeMs: number): string {
  const d = memoryAgeDays(mtimeMs);
  if (d <= 1) return '';
  return (
    `这条记忆已经 ${d} 天没更新了。记忆是过去某一时刻的观察，不是实时状态——` +
    `里面关于用户偏好、项目进度、技术栈版本的说法可能已经变了。` +
    `在基于这条记忆下结论之前，先跟用户当前的说法或当前的代码对照一下。`
  );
}
