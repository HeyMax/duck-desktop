/**
 * 附件解析 — 用户给员工发文件
 *
 * 图片：canvas 压缩到长边 1600px，JPEG q=0.85，base64 data URL
 * PDF：pdfjs-dist 抽文本（多页 join）
 * Word (.docx)：mammoth extractRawText
 * Excel (.xlsx/.xls/.csv)：SheetJS 每个 sheet → csv
 * 文本 / 代码：FileReader.readAsText
 *
 * 发给 LLM 时：
 *   - 图片 → OpenAI 兼容 image_url part
 *   - 文档 → 抽出的文本拼进消息正文（带文件名标记）
 */

import type { Attachment } from './types';

export const MAX_IMAGE_DIMENSION = 1600;
export const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024; // 单文件 20MB
export const MAX_ATTACHMENT_CHARS = 60_000; // 单文档抽出来后最多保留字数，避免把 prompt 撑爆

/** 允许上传的 MIME 类型白名单（用在 <input accept>） */
export const ACCEPT_ATTRIBUTE = [
  'image/*',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.csv',
  '.txt',
  '.md',
  '.json',
  '.yaml',
  '.yml',
  '.xml',
  '.log',
  '.js',
  '.ts',
  '.jsx',
  '.tsx',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.css',
  '.html',
  // 下面这些**让 picker 看得见**，但 parseFile 会返回明确错误而不是静默丢
  '.xmind',
  '.mm',
  '.opml',
  '.ppt',
  '.pptx',
].join(',');

// ========== 分类 ==========

function isImage(file: File): boolean {
  return file.type.startsWith('image/');
}

function isPdf(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

function isDocx(file: File): boolean {
  return (
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    /\.docx$/i.test(file.name)
  );
}

function isExcel(file: File): boolean {
  return (
    /\.(xlsx|xls|csv)$/i.test(file.name) ||
    file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    file.type === 'application/vnd.ms-excel' ||
    file.type === 'text/csv'
  );
}

function isTextLike(file: File): boolean {
  if (file.type.startsWith('text/')) return true;
  return /\.(txt|md|json|ya?ml|xml|log|js|ts|jsx|tsx|py|go|rs|java|c|cpp|h|css|html)$/i.test(
    file.name,
  );
}

// ========== 图片：canvas 压缩 ==========

async function compressImage(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onerror = () => reject(new Error('图片解析失败'));
    el.onload = () => resolve(el);
    el.src = dataUrl;
  });

  const longEdge = Math.max(img.naturalWidth, img.naturalHeight);
  if (longEdge <= MAX_IMAGE_DIMENSION) {
    // 已经够小，但仍然转 JPEG 统一格式（除了 PNG 透明图保留原样）
    if (file.type === 'image/png') return dataUrl;
  }
  const scale = Math.min(1, MAX_IMAGE_DIMENSION / longEdge);
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 不可用');
  ctx.drawImage(img, 0, 0, w, h);

  const outputMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  return canvas.toDataURL(outputMime, 0.85);
}

// ========== PDF ==========

let pdfjsLoaded: Promise<typeof import('pdfjs-dist')> | null = null;
async function loadPdfJs(): Promise<typeof import('pdfjs-dist')> {
  if (!pdfjsLoaded) {
    pdfjsLoaded = (async () => {
      const pdfjs = await import('pdfjs-dist');
      // 把 worker 打包进主线程 — 避免 Tauri webview 中 worker 文件路径不可靠
      const pdfjsWorker = await import('pdfjs-dist/build/pdf.worker.mjs');
      (globalThis as Record<string, unknown>).pdfjsWorker = pdfjsWorker;
      return pdfjs;
    })();
  }
  return pdfjsLoaded;
}

async function extractPdfText(file: File): Promise<string> {
  const pdfjs = await loadPdfJs();
  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buf }).promise;
  const parts: string[] = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const page = await doc.getPage(i);
    // 不用 getTextContent() — 它内部 for-await-of ReadableStream，Tauri WebKit 不支持
    // 改用 streamTextContent() + getReader() 手动读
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
    if (line) {
      parts.push(`[第 ${i} 页]\n${line}`);
    }
  }
  return parts.join('\n\n');
}

// ========== Word (.docx) ==========

async function extractDocxText(file: File): Promise<string> {
  const mammoth = await import('mammoth');
  const buf = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer: buf });
  return result.value || '';
}

// ========== Excel (.xlsx/.csv) ==========

async function extractExcelText(file: File): Promise<string> {
  const XLSX = await import('xlsx');
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const parts: string[] = [];
  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;
    const csv = XLSX.utils.sheet_to_csv(sheet);
    if (csv.trim()) {
      parts.push(`[${sheetName}]\n${csv}`);
    }
  }
  return parts.join('\n\n');
}

// ========== 纯文本 / 代码 ==========

async function extractPlainText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.onload = () => resolve((reader.result as string) || '');
    reader.readAsText(file, 'utf-8');
  });
}

// ========== 主入口 ==========

export class AttachmentError extends Error {
  filename: string;
  constructor(filename: string, message: string) {
    super(message);
    this.filename = filename;
    this.name = 'AttachmentError';
  }
}

/**
 * 把一个 File 解析成 Attachment。解析失败抛 AttachmentError。
 * 不支持的类型（包括 PPT）返回 null。
 */
export async function parseFile(file: File): Promise<Attachment | null> {
  if (file.size > MAX_FILE_SIZE_BYTES) {
    throw new AttachmentError(file.name, `文件超过 ${MAX_FILE_SIZE_BYTES / 1024 / 1024}MB 上限`);
  }

  // 已知"无法直接读"的类型，给明确错误而不是静默 null
  if (/\.xmind$/i.test(file.name)) {
    throw new AttachmentError(
      file.name,
      'xmind 文件是压缩包，无法直接读取。请在 XMind 里导出成 PNG / Markdown 后再上传',
    );
  }
  if (/\.(mm|opml)$/i.test(file.name)) {
    throw new AttachmentError(
      file.name,
      '思维导图源文件无法直接读取，请导出成 PNG / 文本 / OPML 文本后上传',
    );
  }
  if (/\.pptx?$/i.test(file.name)) {
    throw new AttachmentError(
      file.name,
      'PPT 暂不支持直接解析。请导出成 PDF 或截图每页后上传',
    );
  }

  if (isImage(file)) {
    const data = await compressImage(file);
    return {
      id: crypto.randomUUID(),
      kind: 'image',
      filename: file.name,
      mimeType: file.type || 'image/jpeg',
      sizeBytes: file.size,
      data,
    };
  }

  let text = '';
  if (isPdf(file)) {
    text = await extractPdfText(file);
  } else if (isDocx(file)) {
    text = await extractDocxText(file);
  } else if (isExcel(file)) {
    text = await extractExcelText(file);
  } else if (isTextLike(file)) {
    text = await extractPlainText(file);
  } else {
    return null;
  }

  if (!text.trim()) {
    throw new AttachmentError(file.name, '没能从这个文件里抽到文字，可能是扫描件或加密 PDF');
  }

  const trimmed =
    text.length > MAX_ATTACHMENT_CHARS
      ? text.slice(0, MAX_ATTACHMENT_CHARS) + `\n\n[... 内容过长已截断，共 ${text.length} 字，保留前 ${MAX_ATTACHMENT_CHARS} 字]`
      : text;

  return {
    id: crypto.randomUUID(),
    kind: 'document',
    filename: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
    data: trimmed,
    charCount: text.length,
  };
}

/**
 * 批量解析文件。单个失败不影响其他，失败项通过 onError 上报。
 */
export async function parseFiles(
  files: File[] | FileList,
  onError?: (err: AttachmentError) => void,
): Promise<Attachment[]> {
  const list = Array.from(files);
  const out: Attachment[] = [];
  for (const f of list) {
    try {
      const att = await parseFile(f);
      if (att) out.push(att);
      else onError?.(new AttachmentError(f.name, `不支持的文件类型：${f.name}`));
    } catch (err) {
      const ae = err instanceof AttachmentError ? err : new AttachmentError(f.name, (err as Error).message || '解析失败');
      onError?.(ae);
    }
  }
  return out;
}

/** UI 辅助：字节大小格式化 */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
