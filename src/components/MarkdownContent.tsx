/**
 * 聊天气泡内的 markdown 渲染器
 *
 * 输入：plain markdown 字符串（LLM 返回的 or 用户用富文本编辑器序列化的）
 * 输出：渲染好的 HTML（粗体、斜体、行内代码、链接、列表、标题、代码块、引用）
 *
 * 安全：先 escape HTML 实体再做 markdown → HTML 转换，防止 LLM 输出里
 * 夹带 <script> 或 <img onerror=...> 这类 XSS。
 *
 * 为什么不用 react-markdown / marked：
 *   - 又多一个依赖（marked ~30KB、react-markdown ~50KB）
 *   - 我们只需要 inline marks + 基础 block，手写 ~60 行覆盖完
 *   - 跟 LegalDialog 的 renderMarkdown 类似但更紧凑（聊天气泡不需要 table）
 */

import { useMemo } from 'react';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInline(s: string): string {
  return s
    // 代码（最先处理，内部不做其他转义）
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    // 粗体
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    // 斜体（单 *，不匹配已经被 ** 包的）
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>')
    // 删除线
    .replace(/~~(.+?)~~/g, '<del>$1</del>')
    // 链接
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
}

function markdownToHtml(md: string): string {
  const escaped = escapeHtml(md);
  const lines = escaped.split('\n');
  const out: string[] = [];
  let inCodeBlock = false;
  let codeLang = '';
  let codeLines: string[] = [];
  let inList: 'ul' | 'ol' | '' = '';

  const closeList = () => {
    if (inList) { out.push(`</${inList}>`); inList = ''; }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // 代码块 ```
    if (trimmed.startsWith('```')) {
      if (!inCodeBlock) {
        closeList();
        inCodeBlock = true;
        codeLang = trimmed.slice(3).trim();
        codeLines = [];
      } else {
        out.push(`<pre><code class="lang-${codeLang}">${codeLines.join('\n')}</code></pre>`);
        inCodeBlock = false;
      }
      continue;
    }
    if (inCodeBlock) { codeLines.push(line); continue; }

    // 空行
    if (!trimmed) { closeList(); continue; }

    // 标题
    if (trimmed.startsWith('### ')) { closeList(); out.push(`<h3>${renderInline(trimmed.slice(4))}</h3>`); continue; }
    if (trimmed.startsWith('## ')) { closeList(); out.push(`<h2>${renderInline(trimmed.slice(3))}</h2>`); continue; }
    if (trimmed.startsWith('# ')) { closeList(); out.push(`<h1>${renderInline(trimmed.slice(2))}</h1>`); continue; }

    // 引用
    if (trimmed.startsWith('&gt; ')) {
      closeList();
      out.push(`<blockquote>${renderInline(trimmed.slice(5))}</blockquote>`);
      continue;
    }

    // 分隔线
    if (/^---+$/.test(trimmed)) { closeList(); out.push('<hr />'); continue; }

    // 无序列表
    if (/^[-*]\s/.test(trimmed)) {
      if (inList !== 'ul') { closeList(); out.push('<ul>'); inList = 'ul'; }
      out.push(`<li>${renderInline(trimmed.replace(/^[-*]\s/, ''))}</li>`);
      continue;
    }

    // 有序列表
    if (/^\d+\.\s/.test(trimmed)) {
      if (inList !== 'ol') { closeList(); out.push('<ol>'); inList = 'ol'; }
      out.push(`<li>${renderInline(trimmed.replace(/^\d+\.\s/, ''))}</li>`);
      continue;
    }

    // 普通段落
    closeList();
    out.push(`<p>${renderInline(trimmed)}</p>`);
  }

  // 收尾
  if (inCodeBlock) {
    out.push(`<pre><code>${codeLines.join('\n')}</code></pre>`);
  }
  closeList();

  return out.join('\n');
}

interface MarkdownContentProps {
  content: string;
  className?: string;
}

export function MarkdownContent({ content, className = '' }: MarkdownContentProps) {
  const html = useMemo(() => markdownToHtml(content), [content]);
  return (
    <div
      className={`result-content ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
