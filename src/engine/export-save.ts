/**
 * 导出文件落盘 —— 双后端
 *
 * Tauri:    invoke write_export_file(path, bytes) → 真实绝对路径写入
 * 浏览器/dev: 旧的 blob + a.click() 下载回退（没有路径概念）
 *
 * 导出目录来源：
 *   1. Settings.exportDir（用户自定义）
 *   2. 系统下载目录（Tauri downloadDir()）
 *   3. 家目录 / fallback
 */

import { loadSettings } from './storage';

const isTauri =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export interface SaveExportResult {
  /** Tauri 落盘成功时是绝对路径；浏览器回退时为 null */
  path: string | null;
  /** 浏览器回退为 true */
  fellBack: boolean;
}

async function blobFromContent(content: string | Blob): Promise<Blob> {
  if (content instanceof Blob) return content;
  return new Blob([content], { type: 'text/plain;charset=utf-8' });
}

function browserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 获取当前生效的导出目录，Tauri 下保证返回绝对路径。
 * 浏览器回退返回 null。
 */
export async function resolveExportDir(): Promise<string | null> {
  if (!isTauri) return null;
  try {
    const settings = await loadSettings();
    if (settings.exportDir && settings.exportDir.trim()) {
      return settings.exportDir.trim();
    }
  } catch {
    /* ignore */
  }
  try {
    const { downloadDir } = await import('@tauri-apps/api/path');
    return await downloadDir();
  } catch {
    /* ignore */
  }
  try {
    const { homeDir } = await import('@tauri-apps/api/path');
    return await homeDir();
  } catch {
    return null;
  }
}

function joinPath(dir: string, filename: string): string {
  if (dir.endsWith('/') || dir.endsWith('\\')) return dir + filename;
  // macOS/linux: /，Windows: \
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return dir + sep + filename;
}

/**
 * 把导出内容落盘。
 * Tauri 下写到 resolveExportDir()/filename，返回绝对路径。
 * 浏览器下走 blob download，返回 path: null。
 */
export async function saveExportFile(
  filename: string,
  content: string | Blob,
): Promise<SaveExportResult> {
  const blob = await blobFromContent(content);

  if (!isTauri) {
    browserDownload(blob, filename);
    return { path: null, fellBack: true };
  }

  try {
    const dir = await resolveExportDir();
    if (!dir) throw new Error('找不到导出目录');
    const fullPath = joinPath(dir, filename);
    const buffer = new Uint8Array(await blob.arrayBuffer());
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke<{ path: string; bytes: number }>('write_export_file', {
      path: fullPath,
      content: Array.from(buffer),
    });
    return { path: result.path, fellBack: false };
  } catch (err) {
    console.warn('[export] tauri save failed, falling back to browser download', err);
    browserDownload(blob, filename);
    return { path: null, fellBack: true };
  }
}

/**
 * 在系统文件管理器里高亮显示刚保存的文件。
 */
export async function revealExportedFile(absolutePath: string): Promise<void> {
  if (!isTauri) return;
  try {
    const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
    await revealItemInDir(absolutePath);
  } catch (err) {
    console.warn('[export] revealItemInDir failed', err);
  }
}
