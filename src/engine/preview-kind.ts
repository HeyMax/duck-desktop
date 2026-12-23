/**
 * 工作台实时预览 —— 文件类型判定（纯函数，独立成模块便于单测）
 *
 * previewKind：决定预览面板用哪种渲染器
 * isPreviewableArtifact：决定 agent 写文件时是否值得「自动弹出画布」
 *   —— 只对可渲染的产物（网页/文档/图/图纸）自动跟随，源码类不打扰
 */

export type PreviewKind = 'html' | 'markdown' | 'image' | 'svg' | 'document' | 'text';

function ext(path: string): string {
  const base = path.split(/[\\/]/).pop() || path;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);
const DOC_EXTS = new Set(['pdf', 'docx', 'doc', 'xlsx', 'xls', 'csv', 'pptx', 'ppt']);

export function previewKind(path: string): PreviewKind {
  const e = ext(path);
  if (e === 'html' || e === 'htm') return 'html';
  if (e === 'svg') return 'svg';
  if (e === 'md' || e === 'markdown') return 'markdown';
  if (IMAGE_EXTS.has(e)) return 'image';
  if (DOC_EXTS.has(e)) return 'document';
  return 'text';
}

/**
 * 是否是「值得自动弹画布」的可渲染产物。
 * agent 写 html/md/图/图纸/文档时自动跟随预览；写 .ts/.py/.json 等源码不自动打扰。
 */
export function isPreviewableArtifact(path: string): boolean {
  const kind = previewKind(path);
  return kind === 'html' || kind === 'markdown' || kind === 'image' || kind === 'svg' || kind === 'document';
}
