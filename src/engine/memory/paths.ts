/**
 * 达客记忆路径工具
 *
 * 目录布局：
 *   $APPDATA/duck/memdir/<employee-id>/
 *     MEMORY.md              ← 索引文件（≤200 行，一行一条 pointer）
 *     user_<slug>.md         ← user 类记忆
 *     feedback_<slug>.md     ← feedback 类记忆
 *     project_<slug>.md      ← project 类记忆
 *     reference_<slug>.md    ← reference 类记忆
 *
 * 注意：老的扁平 KV 记忆是 `duck/memory/<empId>.json`（单文件），
 * 新的结构化记忆走 `duck/memdir/<empId>/*.md`。两个系统并存，老的保留
 * 兼容性直到 runtime 切换完成。
 *
 * 每个员工独立目录的理由：员工切换时记忆天然隔离，符合 landing 的
 * "每个员工有独立的记忆和等级" 卖点。
 */

import type { MemoryType } from './types';

const MEMORY_ROOT = 'duck/memdir';

export function memoryDirForEmployee(employeeId: string): string {
  // storage-tauri 的 resolve() 会去掉前导点，这里直接给 "duck/memory/..."
  return `${MEMORY_ROOT}/${employeeId}`;
}

export function memoryIndexPath(employeeId: string): string {
  return `${memoryDirForEmployee(employeeId)}/MEMORY.md`;
}

export function memoryFilePath(employeeId: string, filename: string): string {
  return `${memoryDirForEmployee(employeeId)}/${filename}`;
}

/**
 * 把 `(type, name)` 转成文件名。强制小写 + kebab-case，前缀带 type
 * 是为了目录里 `ls` 一眼能按类型分组。
 *
 * 例：`('feedback', '简洁回复')` → `feedback_jian-jie-hui-fu.md`
 */
export function toMemoryFilename(type: MemoryType, name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  const safe = slug || `m-${Date.now().toString(36)}`;
  return `${type}_${safe}.md`.slice(0, 80);
}
