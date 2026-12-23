/**
 * 本地文件系统工具层 — 给 agent tools 用
 *
 * 对 Tauri plugin-fs 的封装，支持用绝对路径读写用户 home 目录下的文件。
 * 非 Tauri 环境（vite dev / 浏览器）下所有接口抛 NotInTauriError。
 *
 * 路径策略：
 * - 接受绝对路径（`/Users/foo/bar.txt`）或 `~/...` 形式
 * - 内部展开 `~` 到系统 home
 * - 不做 base dir 约束（信任 LLM 给的路径；危险操作由 permission dialog 兜底）
 */

import {
  readTextFile,
  writeTextFile,
  readFile as fsReadBytes,
  mkdir,
  exists,
  readDir,
  stat,
  type DirEntry,
} from '@tauri-apps/plugin-fs';
import { homeDir } from '@tauri-apps/api/path';

export class NotInTauriError extends Error {
  constructor() {
    super('当前不在桌面应用里，文件工具不可用');
    this.name = 'NotInTauriError';
  }
}

const isTauri =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

function requireTauri() {
  if (!isTauri) throw new NotInTauriError();
}

let homeCache: string | null = null;
async function getHome(): Promise<string> {
  if (homeCache) return homeCache;
  homeCache = (await homeDir()).replace(/\/$/, '');
  return homeCache;
}

/** 把 `~` 展开成绝对路径，尾随斜杠清理。
 *  可选 baseDir（工位）：相对路径（非 `/` 非 `~` 开头）按它解析成绝对路径；
 *  不给 baseDir 时行为与旧版完全一致（相对路径原样透传）。 */
export async function expandPath(input: string, baseDir?: string): Promise<string> {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('路径不能为空');

  let expanded = trimmed;
  if (expanded === '~') {
    expanded = await getHome();
  } else if (expanded.startsWith('~/')) {
    expanded = (await getHome()) + expanded.slice(1);
  } else if (baseDir && !expanded.startsWith('/')) {
    // 工位锚定：相对路径落在工位下（./a、a/b 都算；baseDir 自身允许含 ~）
    const base = baseDir === '~' || baseDir.startsWith('~/')
      ? (await getHome()) + (baseDir === '~' ? '' : baseDir.slice(1))
      : baseDir;
    expanded = `${base.replace(/\/+$/, '')}/${expanded.replace(/^\.\//, '')}`;
  }

  // macOS: /tmp 是 /private/tmp 的符号链接，Tauri fs scope 需要真实路径
  if (expanded === '/tmp' || expanded.startsWith('/tmp/')) {
    expanded = '/private' + expanded;
  }

  // 规整掉 /./ 和结尾 /
  expanded = expanded.replace(/\/\.\//g, '/').replace(/\/+$/, '') || '/';
  return expanded;
}

function parentDir(absPath: string): string {
  const i = absPath.lastIndexOf('/');
  return i <= 0 ? '/' : absPath.slice(0, i);
}

// ========== 读 ==========

export interface FileStat {
  path: string;
  size: number;
  isFile: boolean;
  isDirectory: boolean;
  modifiedAt: string | null;
}

export async function statPath(path: string): Promise<FileStat> {
  requireTauri();
  const abs = await expandPath(path);
  const s = await stat(abs);
  return {
    path: abs,
    size: s.size,
    isFile: s.isFile,
    isDirectory: s.isDirectory,
    modifiedAt: s.mtime ? new Date(s.mtime).toISOString() : null,
  };
}

export async function readTextFileAbs(path: string): Promise<string> {
  requireTauri();
  const abs = await expandPath(path);
  return readTextFile(abs);
}

/**
 * 文件/目录是否存在。非 Tauri 抛 NotInTauriError（调用方按需 try/catch 降级）。
 * 用于：预览读取失败时区分"文件不存在（中间产物）" vs "真读取报错"；
 * touchedFiles 登记前的存在性校验（降噪掉临时/已删的产物）。
 */
export async function existsPath(path: string): Promise<boolean> {
  requireTauri();
  const abs = await expandPath(path);
  return exists(abs);
}

/** 读二进制，返回 Uint8Array。PDF/Word/Excel 会走这条路径再丢给 extract 函数。 */
export async function readBytesAbs(path: string): Promise<Uint8Array> {
  requireTauri();
  const abs = await expandPath(path);
  return fsReadBytes(abs);
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
};

/**
 * 把本地图片读成 data URL（给工作台实时预览用）。
 * 分块 btoa 避免 String.fromCharCode 爆栈；调用方应先限制文件大小。
 */
export async function readImageDataUrl(path: string): Promise<string> {
  requireTauri();
  const abs = await expandPath(path);
  const ext = (abs.split('.').pop() || '').toLowerCase();
  const mime = IMAGE_MIME_BY_EXT[ext] || 'application/octet-stream';
  const bytes = await fsReadBytes(abs);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

export interface DirListing {
  path: string;
  entries: Array<{
    name: string;
    isDirectory: boolean;
    isFile: boolean;
  }>;
}

export async function listDirAbs(path: string): Promise<DirListing> {
  requireTauri();
  const abs = await expandPath(path);
  const entries = await readDir(abs);
  return {
    path: abs,
    entries: entries
      .filter((e): e is DirEntry & { name: string } => !!e.name)
      .map((e) => ({
        name: e.name,
        isDirectory: !!e.isDirectory,
        isFile: !!e.isFile,
      }))
      .sort((a, b) => {
        // 文件夹在前
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name);
      }),
  };
}

// ========== 写 ==========

export interface WriteOptions {
  /** 'create' = 文件存在就报错；'overwrite' = 覆盖；'append' = 追加 */
  mode?: 'create' | 'overwrite' | 'append';
}

export async function writeTextFileAbs(
  path: string,
  content: string,
  opts: WriteOptions = {},
): Promise<{ path: string; bytes: number; created: boolean }> {
  requireTauri();
  const abs = await expandPath(path);
  const mode = opts.mode || 'overwrite';

  const existed = await exists(abs);

  if (mode === 'create' && existed) {
    throw new Error(`文件已存在：${abs}（想覆盖请用 overwrite 模式）`);
  }

  // 父目录不存在就创建
  const dir = parentDir(abs);
  if (dir && dir !== '/') {
    const parentExists = await exists(dir);
    if (!parentExists) {
      await mkdir(dir, { recursive: true });
    }
  }

  let finalContent = content;
  if (mode === 'append' && existed) {
    const old = await readTextFile(abs);
    finalContent = old + content;
  }

  await writeTextFile(abs, finalContent);

  return {
    path: abs,
    bytes: new TextEncoder().encode(finalContent).length,
    created: !existed,
  };
}

// ========== 搜索 ==========

/**
 * 简化 glob：支持 `*`（单段内的任意字符）、`?`（单个字符）、`**`（跨目录）
 * 不支持复杂的 `{a,b}` 或字符类 `[abc]`，用不着
 */
function globToRegex(pattern: string): RegExp {
  const special = /[.+^${}()|[\]\\]/g;
  let re = '';
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        re += '.*';
        i += 2;
        // 跳过后面的 /
        if (pattern[i] === '/') i += 1;
      } else {
        re += '[^/]*';
        i += 1;
      }
    } else if (c === '?') {
      re += '[^/]';
      i += 1;
    } else if (c === '/') {
      re += '/';
      i += 1;
    } else {
      re += c.replace(special, '\\$&');
      i += 1;
    }
  }
  return new RegExp('^' + re + '$');
}

export interface GlobOptions {
  /** 最大递归深度，防无限遍历 */
  maxDepth?: number;
  /** 最多返回多少个结果 */
  maxResults?: number;
  /** 忽略的目录名列表 */
  ignoreDirs?: string[];
}

const DEFAULT_IGNORE_DIRS = [
  'node_modules',
  '.git',
  'target',
  'dist',
  'build',
  '.next',
  '.cache',
  'venv',
  '.venv',
  '__pycache__',
];

export async function globFiles(
  root: string,
  pattern: string,
  opts: GlobOptions = {},
): Promise<string[]> {
  requireTauri();
  const abs = await expandPath(root);
  const maxDepth = opts.maxDepth ?? 6;
  const maxResults = opts.maxResults ?? 200;
  const ignoreDirs = new Set(opts.ignoreDirs ?? DEFAULT_IGNORE_DIRS);
  const re = globToRegex(pattern);

  const results: string[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    if (results.length >= maxResults) return;
    let entries: DirEntry[];
    try {
      entries = await readDir(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.name) continue;
      if (results.length >= maxResults) return;
      const child = `${dir}/${e.name}`;
      const rel = child.slice(abs.length + 1);
      if (e.isDirectory) {
        if (ignoreDirs.has(e.name)) continue;
        await walk(child, depth + 1);
      } else if (e.isFile) {
        if (re.test(rel) || re.test(e.name)) {
          results.push(child);
        }
      }
    }
  }

  await walk(abs, 0);
  return results;
}

export interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

export interface GrepOptions extends GlobOptions {
  /** 每文件最多几行 match */
  maxPerFile?: number;
  /** 文件名 glob 过滤 */
  glob?: string;
  /** case insensitive */
  ignoreCase?: boolean;
}

export async function grepFiles(
  root: string,
  regex: string,
  opts: GrepOptions = {},
): Promise<GrepMatch[]> {
  requireTauri();
  const abs = await expandPath(root);
  const maxPerFile = opts.maxPerFile ?? 10;
  const maxResults = opts.maxResults ?? 200;
  const ignoreDirs = new Set(opts.ignoreDirs ?? DEFAULT_IGNORE_DIRS);
  const maxDepth = opts.maxDepth ?? 6;

  const flags = opts.ignoreCase ? 'i' : '';
  let re: RegExp;
  try {
    re = new RegExp(regex, flags);
  } catch (err) {
    throw new Error(`正则表达式不合法：${(err as Error).message}`);
  }
  const globRe = opts.glob ? globToRegex(opts.glob) : null;

  const matches: GrepMatch[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth || matches.length >= maxResults) return;
    let entries: DirEntry[];
    try {
      entries = await readDir(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.name) continue;
      if (matches.length >= maxResults) return;
      const child = `${dir}/${e.name}`;
      if (e.isDirectory) {
        if (ignoreDirs.has(e.name)) continue;
        await walk(child, depth + 1);
      } else if (e.isFile) {
        if (globRe) {
          const rel = child.slice(abs.length + 1);
          if (!globRe.test(rel) && !globRe.test(e.name)) continue;
        }
        // 跳过过大的二进制
        try {
          const s = await stat(child);
          if (s.size > 2 * 1024 * 1024) continue;
        } catch {
          continue;
        }
        let content: string;
        try {
          content = await readTextFile(child);
        } catch {
          continue;
        }
        const lines = content.split('\n');
        let hitsInFile = 0;
        for (let i = 0; i < lines.length && hitsInFile < maxPerFile; i += 1) {
          if (re.test(lines[i])) {
            matches.push({ path: child, line: i + 1, text: lines[i].slice(0, 500) });
            hitsInFile += 1;
            if (matches.length >= maxResults) return;
          }
        }
      }
    }
  }

  await walk(abs, 0);
  return matches;
}

// ========== 字节级抽取（PDF/Word/Excel 从本地文件读成字符串）==========

/**
 * 把 PDF/Word/Excel 的二进制读成可读文本。图片不在这里处理。
 * 复用 attachments.ts 的 pdfjs/mammoth/xlsx 依赖。
 */
export async function extractDocumentBytes(
  filename: string,
  bytes: Uint8Array,
): Promise<string> {
  const lower = filename.toLowerCase();

  if (lower.endsWith('.pdf')) {
    const pdfjs = await import('pdfjs-dist');
    const pdfjsWorker = await import('pdfjs-dist/build/pdf.worker.mjs');
    (globalThis as Record<string, unknown>).pdfjsWorker = pdfjsWorker;
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    const parts: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const stream = page.streamTextContent();
      const reader = stream.getReader();
      const items: string[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.items) {
          for (const it of value.items) {
            if ('str' in it && it.str) items.push(it.str);
          }
        }
      }
      const line = items.join(' ').trim();
      if (line) parts.push(`[第 ${i} 页]\n${line}`);
    }
    return parts.join('\n\n');
  }

  if (lower.endsWith('.docx')) {
    const mammoth = await import('mammoth');
    const result = await mammoth.extractRawText({
      arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    });
    return result.value || '';
  }

  if (/\.(xlsx|xls|csv)$/i.test(lower)) {
    const XLSX = await import('xlsx');
    const wb = XLSX.read(bytes, { type: 'array' });
    const parts: string[] = [];
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      if (!sheet) continue;
      const csv = XLSX.utils.sheet_to_csv(sheet);
      if (csv.trim()) parts.push(`[${sheetName}]\n${csv}`);
    }
    return parts.join('\n\n');
  }

  // 其它类型一律当纯文本 utf-8
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * v0.8 预览画布：把文档二进制渲染成**格式化 HTML**（保留标题/表格/加粗/列表），用于预览画布展示。
 * 与 extractDocumentBytes（纯文本，喂 LLM 用）分离：这个给人看，那个给模型看。
 *
 * - docx → mammoth.convertToHtml，保留结构（标题/段落/表格/加粗/列表）
 * - xlsx/xls/csv → XLSX.utils.sheet_to_html，渲染成 HTML 表格（多 sheet 各自带标题）
 * - pdf → 不做 HTML 渲染（成本高），回退纯文本 { text }
 * - 其它 → 纯文本 { text }
 *
 * 返回 { html } 或 { text }，由调用方（FilePreview）择一渲染。HTML 为本地产物、无脚本，
 * 由 FilePreview 加基础表格/标题样式后 inline 渲染（克制美观，对标 Anthropic 文档质感）。
 */
export async function renderDocumentBytes(
  filename: string,
  bytes: Uint8Array,
): Promise<{ html?: string; text?: string }> {
  const lower = filename.toLowerCase();

  if (lower.endsWith('.docx')) {
    try {
      const mammoth = await import('mammoth');
      const result = await mammoth.convertToHtml({
        arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      });
      const html = (result.value || '').trim();
      if (html) return { html };
    } catch {
      /* 转 HTML 失败 → 回退纯文本抽取 */
    }
    return { text: await extractDocumentBytes(filename, bytes) };
  }

  if (/\.(xlsx|xls|csv)$/i.test(lower)) {
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.read(bytes, { type: 'array' });
      const parts: string[] = [];
      for (const sheetName of wb.SheetNames) {
        const sheet = wb.Sheets[sheetName];
        if (!sheet) continue;
        // sheet_to_html 产出 <table>...；多 sheet 时前面加个小标题
        const table = XLSX.utils.sheet_to_html(sheet, { id: '', editable: false });
        if (table && table.includes('<td')) {
          const heading = wb.SheetNames.length > 1 ? `<h3 class="duck-doc-sheet">${escapeHtml(sheetName)}</h3>` : '';
          parts.push(heading + table);
        }
      }
      if (parts.length) return { html: parts.join('\n') };
    } catch {
      /* 转 HTML 失败 → 回退 CSV 文本 */
    }
    return { text: await extractDocumentBytes(filename, bytes) };
  }

  // pdf 及其它：维持纯文本抽取（本轮不渲染 pdf）
  return { text: await extractDocumentBytes(filename, bytes) };
}

/** 极简 HTML 转义（仅用于我们自己拼的 sheet 标题，防特殊字符破坏结构） */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export { isTauri };
