/**
 * 达客可成长员工记忆系统 —— 公共 API
 *
 * 对齐 Claude Code 的 memdir 架构（~/claude-code-opensource/src/memdir/
 * + src/services/extractMemories/），核心区别：
 *
 *   1. 每个员工一个独立记忆目录（CC 是每项目一个）
 *   2. 结构化 JSON 提取，不走 forked agent（国内模型 + 无 prompt cache）
 *   3. 两段式召回：scan frontmatter → sideQuery 选择 → 读全文
 *
 * 使用方式（见 runtime.ts）：
 *   - `recallRelevantMemories(empId, query, llmConfig)` → 在 buildSystemPrompt
 *     里调用，拿到 systemPromptBlock 拼进去
 *   - `extractMemoriesFromTurn({ employeeId, recentMessages, llmConfig })`
 *     → turn 结束后 fire-and-forget，后台跑
 */

export { recallRelevantMemories } from './recall';
export { extractMemoriesFromTurn, writeSingleMemory } from './extract';
export type {
  ExtractOptions,
  ExtractOutcome,
} from './extract';
export { scanMemoryHeaders, formatMemoryManifest } from './scan';
export {
  memoryDirForEmployee,
  memoryIndexPath,
  memoryFilePath,
  toMemoryFilename,
} from './paths';
export { memoryAge, memoryAgeDays, memoryFreshnessText } from './age';
export { parseFrontmatter, serializeFrontmatter } from './frontmatter';
export type {
  Memory,
  MemoryHeader,
  MemoryType,
  ExtractedMemory,
  ExtractionResult,
  RecallResult,
} from './types';
export { MEMORY_TYPES } from './types';
