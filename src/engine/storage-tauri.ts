/**
 * Tauri 文件系统存储后端
 *
 * 所有数据写到 $APPDATA/.duck/，macOS 下即
 *   ~/Library/Application Support/com.chenzhaohao.duck/.duck/
 *
 * 对 storage.ts 暴露 4 个底层 helper：readFile/writeFile/listFiles/removeFile，
 * 跟 localStorage 版本接口完全一致。
 */

import {
  BaseDirectory,
  readTextFile,
  writeTextFile,
  writeFile as fsWriteBinaryFile,
  mkdir,
  exists,
  readDir,
  remove,
} from '@tauri-apps/plugin-fs';

const BASE = BaseDirectory.AppData;

/**
 * storage.ts 传进来的逻辑路径都是 `.duck/...`，但 plugin-fs 的 scope glob
 * `$APPDATA/**` 默认不匹配以点开头的目录。这里把前导 `.` 去掉，落盘成 `duck/...`。
 * AppData 本身已经是 app 专属目录，不需要再靠点号隐藏。
 */
function resolve(path: string): string {
  return path.startsWith('.') ? path.slice(1) : path;
}

function parentDir(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

export async function readFile(path: string): Promise<string | null> {
  const p = resolve(path);
  try {
    if (!(await exists(p, { baseDir: BASE }))) return null;
    return await readTextFile(p, { baseDir: BASE });
  } catch {
    return null;
  }
}

export async function writeFile(path: string, content: string): Promise<void> {
  const p = resolve(path);
  const dir = parentDir(p);
  if (dir && !(await exists(dir, { baseDir: BASE }))) {
    await mkdir(dir, { baseDir: BASE, recursive: true });
  }
  await writeTextFile(p, content, { baseDir: BASE });
}

export async function writeBinaryFile(path: string, data: Uint8Array): Promise<void> {
  const p = resolve(path);
  const dir = parentDir(p);
  if (dir && !(await exists(dir, { baseDir: BASE }))) {
    await mkdir(dir, { baseDir: BASE, recursive: true });
  }
  await fsWriteBinaryFile(p, data, { baseDir: BASE });
}

export async function listFiles(dir: string): Promise<string[]> {
  const d = resolve(dir);
  try {
    if (!(await exists(d, { baseDir: BASE }))) return [];
    const entries = await readDir(d, { baseDir: BASE });
    return entries.filter((e) => e.isFile).map((e) => e.name).filter(Boolean) as string[];
  } catch {
    return [];
  }
}

export async function listSubdirs(dir: string): Promise<string[]> {
  const d = resolve(dir);
  try {
    if (!(await exists(d, { baseDir: BASE }))) return [];
    const entries = await readDir(d, { baseDir: BASE });
    return entries.filter((e) => e.isDirectory).map((e) => e.name).filter(Boolean) as string[];
  } catch {
    return [];
  }
}

export async function removeFile(path: string): Promise<void> {
  const p = resolve(path);
  try {
    if (await exists(p, { baseDir: BASE })) {
      await remove(p, { baseDir: BASE });
    }
  } catch {
    /* ignore */
  }
}
