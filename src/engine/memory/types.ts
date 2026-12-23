/**
 * 达客记忆系统类型定义
 *
 * 严格对齐 Claude Code 的 memdir 4 类 taxonomy（~/claude-code-opensource/
 * src/memdir/memoryTypes.ts）：
 *   user / feedback / project / reference
 *
 * 代码模式 / 文件路径 / git 历史 / 项目架构**绝不记忆**（能从代码本身查到）。
 */

export const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference'] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/**
 * 只读前 30 行 frontmatter 得到的记忆头。用于召回时的 manifest —— 不需要
 * 读整个 body，selector 只看 filename + description + type 就能判断相关性。
 */
export interface MemoryHeader {
  /** 文件名（不含路径，含扩展名） */
  filename: string;
  /** 绝对路径，Tauri plugin-fs 用 relative path 管理的话这里是 relative */
  filePath: string;
  /** 修改时间 ms，用于年龄计算 + 排序 */
  mtimeMs: number;
  /** frontmatter.description —— 召回 selector 唯一能看到的内容，必须精确 */
  description: string | null;
  /** frontmatter.type —— 识别不出就 undefined（legacy / 手动写错的文件） */
  type: MemoryType | undefined;
  /** frontmatter.name —— 人类可读标题，UI 展示用 */
  name: string | null;
}

/**
 * 读完整文件后得到的记忆对象，包含 body。用于召回结果注入到 system prompt。
 */
export interface Memory extends MemoryHeader {
  /** 完整 frontmatter（parsed） */
  frontmatter: Record<string, string>;
  /** frontmatter 下面的正文 */
  body: string;
  /** 原始文件内容（frontmatter + body），UI 导出/debug 用 */
  raw: string;
}

/**
 * 提取阶段的结构化输出——让 LLM 返回这个格式，runtime 负责落盘。
 * 不让 LLM 直接写文件的原因：达客没有 forked agent 基础设施，
 * 而且国内模型对 file write tool 的使用不稳定。
 */
export interface ExtractedMemory {
  type: MemoryType;
  /** kebab-case 短名，会被用作文件名 */
  name: string;
  /** 一句话描述，召回 selector 会看 —— 写得越精确命中越准 */
  description: string;
  /** 正文 markdown，feedback/project 类必须含 Why + How to apply */
  body: string;
}

export interface MemoryUpdate {
  /** 要更新的现有文件的 filename（不是完整路径） */
  filename: string;
  /** 新的正文内容，会替换原来的 body（frontmatter 保留） */
  newBody: string;
}

export interface ExtractionResult {
  newMemories: ExtractedMemory[];
  updates: MemoryUpdate[];
  /** 显式表示本轮没什么值得保存的——比编造空条目好 */
  nothingWorthSaving?: boolean;
}

/**
 * 召回结果：原始记忆 + 为 system prompt 准备好的注入文本。
 */
export interface RecallResult {
  memories: Memory[];
  /** 可直接拼进 system prompt 的 `<relevant_memories>` 块；没命中时为 '' */
  systemPromptBlock: string;
}
