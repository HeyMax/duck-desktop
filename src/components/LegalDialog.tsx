import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useT } from '../i18n';
import { useEscapeKey } from '../hooks/useEscapeKey';
import privacyMd from '../legal/privacy.md?raw';
import termsMd from '../legal/terms.md?raw';
import disclaimerMd from '../legal/disclaimer.md?raw';

export type LegalDoc = 'privacy' | 'terms' | 'disclaimer';

const DOC_RAW: Record<LegalDoc, string> = {
  privacy: privacyMd,
  terms: termsMd,
  disclaimer: disclaimerMd,
};

/**
 * 极简 markdown 渲染：只认 #/##/###、段落、粗体、斜体、列表、表格、链接。
 * 法律文本不需要图片、代码块，保持零依赖。
 */
function renderMarkdown(raw: string): string {
  const lines = raw.split('\n');
  const out: string[] = [];
  let inList = false;
  let inTable = false;
  let tableHeader = false;

  const inline = (s: string): string => {
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="#$2" class="text-[color:var(--color-duck-700)] underline">$1</a>');
  };

  const closeList = () => {
    if (inList) { out.push('</ul>'); inList = false; }
  };
  const closeTable = () => {
    if (inTable) { out.push('</tbody></table>'); inTable = false; tableHeader = false; }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      closeList();
      closeTable();
      continue;
    }

    // 标题
    if (trimmed.startsWith('### ')) {
      closeList(); closeTable();
      out.push(`<h3 class="text-[13px] font-semibold text-[color:var(--color-ink-900)] mt-5 mb-2">${inline(trimmed.slice(4))}</h3>`);
      continue;
    }
    if (trimmed.startsWith('## ')) {
      closeList(); closeTable();
      out.push(`<h2 class="text-[16px] font-semibold text-[color:var(--color-ink-900)] mt-6 mb-3 pb-1 border-b border-[color:var(--color-line)]">${inline(trimmed.slice(3))}</h2>`);
      continue;
    }
    if (trimmed.startsWith('# ')) {
      closeList(); closeTable();
      out.push(`<h1 class="text-[20px] font-bold text-[color:var(--color-ink-900)] mt-1 mb-4">${inline(trimmed.slice(2))}</h1>`);
      continue;
    }

    // 分隔线
    if (trimmed === '---') {
      closeList(); closeTable();
      out.push('<hr class="my-4 border-[color:var(--color-line)]" />');
      continue;
    }

    // 引用
    if (trimmed.startsWith('> ')) {
      closeList(); closeTable();
      out.push(`<blockquote class="border-l-2 border-[color:var(--color-duck-500)] pl-3 my-3 text-[12px] text-[color:var(--color-ink-500)] italic">${inline(trimmed.slice(2))}</blockquote>`);
      continue;
    }

    // 表格：| a | b |
    if (trimmed.startsWith('|')) {
      const cells = trimmed.split('|').slice(1, -1).map((c) => c.trim());
      // 分隔行 ---
      if (cells.every((c) => /^:?-+:?$/.test(c))) {
        if (inTable) {
          out.push('</thead><tbody>');
          tableHeader = false;
        }
        continue;
      }
      if (!inTable) {
        closeList();
        out.push('<table class="w-full text-[12px] my-3 border-collapse"><thead>');
        inTable = true;
        tableHeader = true;
      }
      const tag = tableHeader ? 'th' : 'td';
      const cls = tableHeader
        ? 'text-left font-semibold text-[color:var(--color-ink-700)] border-b border-[color:var(--color-line)] px-2 py-1.5'
        : 'text-[color:var(--color-ink-700)] border-b border-[color:var(--color-line-soft)] px-2 py-1.5 align-top';
      out.push(`<tr>${cells.map((c) => `<${tag} class="${cls}">${inline(c)}</${tag}>`).join('')}</tr>`);
      continue;
    }

    // 有序/无序列表
    if (/^[-*]\s/.test(trimmed) || /^\d+\.\s/.test(trimmed)) {
      closeTable();
      if (!inList) {
        out.push('<ul class="list-disc pl-5 my-2 space-y-1">');
        inList = true;
      }
      const content = trimmed.replace(/^[-*]\s/, '').replace(/^\d+\.\s/, '');
      out.push(`<li class="text-[12px] text-[color:var(--color-ink-700)] leading-[1.75]">${inline(content)}</li>`);
      continue;
    }

    // 普通段落
    closeList(); closeTable();
    out.push(`<p class="text-[12px] text-[color:var(--color-ink-700)] leading-[1.75] my-2">${inline(trimmed)}</p>`);
  }
  closeList();
  closeTable();
  return out.join('\n');
}

export function LegalDialog({ doc, onClose }: { doc: LegalDoc | null; onClose: () => void }) {
  const t = useT();
  useEscapeKey(onClose, doc !== null);
  const [html, setHtml] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);

  const DOC_TITLES: Record<LegalDoc, string> = {
    privacy: t('settings.privacy'),
    terms: t('settings.terms'),
    disclaimer: t('settings.disclaimer'),
  };

  useEffect(() => {
    if (doc) setHtml(renderMarkdown(DOC_RAW[doc]));
  }, [doc]);

  // 切换 doc 或 html 填充完成后，保证滚到顶部（防止复用 DOM 带老 scroll）
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [doc, html]);

  if (!doc) return null;
  const title = DOC_TITLES[doc];

  // 用 portal 直接挂到 body 下，避免被祖先的 transform 坑住 fixed 定位
  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 animate-fade-in p-6"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-scale-in w-full max-w-[640px] max-h-[86vh] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden flex flex-col"
      >
        <div className="shrink-0 flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
          >
            <X size={16} />
          </button>
        </div>
        <div
          ref={bodyRef}
          className="flex-1 min-h-0 overflow-y-auto px-6 py-5"
          dangerouslySetInnerHTML={{ __html: html }}
        />
        <div className="shrink-0 flex gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={onClose}
            className="duck-btn-primary flex-1 h-10 text-[13px]"
          >
            我读完了
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
