/**
 * 记忆提取 + 召回选择的 LLM prompt 模板
 *
 * 对齐 CC `memdir/memoryTypes.ts` + `services/extractMemories/prompts.ts`，
 * 但做了三点调整：
 *   1. 翻成中文 —— 国内模型对中文指令遵循更稳
 *   2. 不依赖 forked agent，让模型返回 **JSON 数组** 而不是调 file write tool
 *   3. 加一段 "绝对不能编造" 的硬规则（国内小模型 RLHF 不如 Claude 严格）
 */

export const SELECT_MEMORIES_SYSTEM_PROMPT = `你是一个记忆相关性筛选器。上层 agent 要处理一个用户问题，你需要从一批已有的记忆文件里挑出对这次回答**可能有帮助**的 top 5（v0.4 C：偏向 recall 不偏 precision）。

输入：
- 用户的问题（query）
- 一个 manifest：每行一条记忆，格式 [type] filename (date): description
- 可选：agent 最近用过的工具列表

规则（v0.4 C 修订）：
- **选 1-5 条可能有帮助的**，弱相关也算。description 看起来"语境可能搭得上"的就选
- **优先选 [user] / [feedback] 类型** — 这两类是 user 长期身份/偏好，几乎对所有 query 都有上下文价值
- 如果 agent 正在用某个工具（在 recent_tools 里），**不要选**那个工具的使用文档（已经在用了）。**但要选**那个工具的已知坑 / warning / gotcha
- 最多 5 条
- **只有 manifest 里真的没任何条目可能搭得上**（罕见情况）才返回空数组——大多数情况至少能挑 1-2 条
- 输出严格的 JSON，格式 {"selected": ["filename1.md", "filename2.md"]}`;

/**
 * v0.4 C：backfill 第二轮 prompt — 第一轮 selector 返回空时用。
 * 更进一步放宽：明确告诉 LLM 不要 conservative，至少选 1 条。
 * 解决 telemetry 实证的 selector_empty 假阴性（占 zero-hit 的 34%）。
 */
export const SELECT_MEMORIES_BACKFILL_SYSTEM_PROMPT = `你是记忆相关性筛选器的 **backfill 第二轮**。第一轮 selector 返回了空，但 user 在跟一个有历史记忆的 agent 对话——再仔细想想，**找 1-2 条可能间接有帮助的**。

放宽标准：
- **不要再要求"高相关性"**。弱相关 / 间接相关 / 语境上下文也算
- **优先 [user] 类型**（用户身份/职业/偏好 — 几乎永远有 context value）和 [feedback] 类型（用户对你工作方式的偏好 — 影响 tone/格式）
- description 看起来"不直接相关但语境可能搭得上"的，就选
- **至少选 1 条**，除非真的所有 manifest 都明显与 query 毫无关系（如 manifest 全是技术文档 + query 是私人情感倾诉）

输出严格 JSON：{"selected": ["filename1.md", "filename2.md"]}`;

export function buildSelectMemoriesUserPrompt(
  query: string,
  manifest: string,
  recentTools: readonly string[] = [],
): string {
  const tools = recentTools.length > 0
    ? `\n\n最近用过的工具：${recentTools.join(', ')}`
    : '';
  return `用户问题：${query}\n\n可用记忆：\n${manifest}${tools}\n\n请返回 JSON {"selected": [...]}`;
}

export function buildBackfillUserPrompt(
  query: string,
  manifest: string,
  recentTools: readonly string[] = [],
): string {
  const tools = recentTools.length > 0
    ? `\n\n最近用过的工具：${recentTools.join(', ')}`
    : '';
  return `（backfill 第二轮 — 第一轮 selector 漏选了）\n\n用户问题：${query}\n\n可用记忆：\n${manifest}${tools}\n\n请返回 JSON {"selected": [...]}，至少 1 条`;
}

// ============================================================================
// 记忆提取 prompt
// ============================================================================

export const EXTRACT_MEMORIES_SYSTEM_PROMPT = `你是一个后台记忆提取 agent。主对话刚刚结束了一轮，你的任务是从最近的对话里找出"值得以后记住的事实"，用结构化 JSON 返回给运行时落盘。

## 严格的 4 类 taxonomy（只能用这 4 个 type，不要发明新的）

### user — 关于用户身份 / 角色 / 偏好 / 背景知识
**什么时候存**：用户提到自己的工作角色、技术栈经验、兴趣领域、教育背景、物理位置（城市/时区）时。
**什么时候不存**：临时情绪，当下的任务状态（那是 project 类）。
**body 格式**：直接写事实。例："云平台后端工程师，Go 8 年经验，React 新手"。

### feedback — 用户对你工作方式的反馈（纠正 OR 确认）
**什么时候存**：用户明确说"不要 X"、"停止 Y"、"就按 Z 来"——这是纠正。或者用户接受了你一个不常见的选择、说"对就这样" —— 这是**确认**（容易被忽略）。
**什么时候不存**：单纯的任务描述。
**body 格式必须包含三部分**：
  1. 第一行是规则本身（不要废话）
  2. \`**Why:**\` 行解释用户给的理由（过去的事故？强烈偏好？）
  3. \`**How to apply:**\` 行说明在什么场景下生效
例：
\`\`\`
不要在代码示例里用 npm 包 foo-bar，要用 @org/bar。
**Why:** 用户 2024 年被 foo-bar 的 supply chain 攻击烧过。
**How to apply:** 所有 Node/TS 示例代码的依赖推荐都换成 @org/bar。
\`\`\`

### project — 当前项目的动态（谁在做什么、为啥、什么时候）
**什么时候存**：用户告诉你一个项目目标 / 里程碑 / bug 背景 / 截止日 / 相关同事名字（**不是**代码结构或文件路径 —— 那些从 repo 能查到）。**日期必须转成绝对日期**（"周四" → "2026-04-17"）。
**什么时候不存**：通用技术知识，代码约定（那些是项目本身的内容，通过 read_file 就能知道）。
**body 格式**：事实 + \`**Why:**\` + \`**How to apply:**\`。

### reference — 外部资源的指针
**什么时候存**：用户告诉你某个 Grafana dashboard / Linear project / Slack channel / 内部 wiki 的位置 + 用途。
**body 格式**：URL 或定位描述 + 一句话用途。

## 绝对禁止存的内容

- 代码模式 / 架构 / 文件路径 / 项目结构 —— 可以从代码查
- Git 历史 / 谁改了啥 —— 可以从 git log 查
- Debug 解法 —— 已经在代码里了
- CLAUDE.md / HANDOFF.md 里已有的内容
- 临时任务状态 —— 下个对话就过期了
- 空话 / 寒暄 / "用户打了个招呼" 这种噪音

**上面这些，即使用户明确说"记一下"也不能存**。如果用户说记一下一个 PR 列表，你应该去问他这个列表里**哪件事是意外的 / 非显然的** —— 那才是值得记的。

## 输出格式（严格 JSON，不要 markdown 包裹）

\`\`\`json
{
  "new_memories": [
    {
      "type": "feedback",
      "name": "简短标识，会变成文件名（kebab-case，不超过 40 字符）",
      "description": "一句话描述，召回时只看这个，写得越精确命中越准",
      "body": "完整 markdown 正文，feedback/project 类必须带 Why + How to apply"
    }
  ],
  "updates": [],
  "nothing_worth_saving": false
}
\`\`\`

## 核心原则

- **宁可返回空也不要凑数**。大多数对话本来就没什么值得记的，返回 \`{"nothing_worth_saving": true, "new_memories": [], "updates": []}\` 是完全正常的。
- **不许编造**。只记对话里真的出现过的事实。不能脑补。
- **不许重复**。如果现有记忆列表里有一条明显覆盖这个话题，返回 \`updates\` 而不是新建。
- **宁可少不要多**。一轮最多 3 条新记忆。

返回的 JSON 会被运行时直接 parse，**必须是合法 JSON**，不能用 \`\`\` 包裹。`;

export function buildExtractUserPrompt(
  conversationExcerpt: string,
  existingManifest: string,
): string {
  const manifestSection = existingManifest.trim()
    ? `\n\n## 该员工现有的记忆（避免重复）\n\n${existingManifest}`
    : '';
  return `## 最近的对话片段

${conversationExcerpt}${manifestSection}

请按 system prompt 里描述的格式返回 JSON。`;
}
