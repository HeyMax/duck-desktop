/**
 * 扫描员工记忆目录 → 得到一份轻量 MemoryHeader 列表
 *
 * 对齐 CC `memoryScan.ts` 的 fast-path 原则：只读 frontmatter，不读 body。
 * Duck 的区别：
 *   - 没有 fs stat 接口（localStorage 回退模式下也没 mtime），
 *     所以用 frontmatter.updated 的 ISO 字符串当 mtime
 *   - readDir 通过 storage.ts 的 listFiles 走双后端（Tauri / localStorage）
 */

import { storageBackend } from '../storage';
import { memoryDirForEmployee } from './paths';
import { parseFrontmatterFromHead } from './frontmatter';
import type { MemoryHeader, MemoryType } from './types';
import { MEMORY_TYPES } from './types';

const INDEX_FILENAME = 'MEMORY.md';
const MAX_FILES = 200;

function parseType(raw: unknown): MemoryType | undefined {
  if (typeof raw !== 'string') return undefined;
  return (MEMORY_TYPES as readonly string[]).includes(raw)
    ? (raw as MemoryType)
    : undefined;
}

function mtimeFromFrontmatter(fm: Record<string, string>): number {
  const iso = fm.updated || fm.created;
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

/**
 * 扫一个员工记忆目录下所有 .md（排除 MEMORY.md 索引），读 frontmatter，
 * 按 mtime 倒序，截取 top 200。
 *
 * 错误处理：单个文件解析失败就 skip，不让整个 scan 失败。目录不存在就返回 []。
 */
export async function scanMemoryHeaders(
  employeeId: string,
): Promise<MemoryHeader[]> {
  const dir = memoryDirForEmployee(employeeId);
  let names: string[];
  try {
    names = await storageBackend.listFiles(dir);
  } catch {
    return [];
  }
  const mdFiles = names.filter(
    (n) => n.endsWith('.md') && n !== INDEX_FILENAME,
  );
  if (mdFiles.length === 0) return [];

  const results = await Promise.all(
    mdFiles.map(async (filename) => {
      const filePath = `${dir}/${filename}`;
      try {
        const raw = await storageBackend.readFile(filePath);
        if (!raw) return null;
        // 只看前 ~30 行足够 frontmatter
        const head = raw.split('\n').slice(0, 30).join('\n');
        const { frontmatter, terminated } = parseFrontmatterFromHead(head);
        if (!terminated) {
          // 没有规范的 frontmatter，不参与召回（避免污染 selector）
          return null;
        }
        const header: MemoryHeader = {
          filename,
          filePath,
          mtimeMs: mtimeFromFrontmatter(frontmatter),
          description: frontmatter.description || null,
          type: parseType(frontmatter.type),
          name: frontmatter.name || null,
        };
        return header;
      } catch {
        return null;
      }
    }),
  );

  const valid = results.filter((h): h is MemoryHeader => h !== null);
  valid.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return valid.slice(0, MAX_FILES);
}

/**
 * 把 MemoryHeader 列表格式化成 selector 看的 manifest 字符串。
 * 对齐 CC `formatMemoryManifest`。
 *
 * 输出形如：
 *   - [feedback] feedback_concise.md (2026-04-15): 用户希望简洁回复
 *   - [user] user_role.md (2026-04-14): 云平台后端工程师，Go/Java 背景
 */
export function formatMemoryManifest(headers: MemoryHeader[]): string {
  return headers
    .map((h) => {
      const tag = h.type ? `[${h.type}] ` : '';
      const ts = h.mtimeMs
        ? new Date(h.mtimeMs).toISOString().slice(0, 10)
        : '?';
      return h.description
        ? `- ${tag}${h.filename} (${ts}): ${h.description}`
        : `- ${tag}${h.filename} (${ts})`;
    })
    .join('\n');
}
