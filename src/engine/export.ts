/**
 * 对话导出：markdown / docx / 文本 / 浏览器打印 PDF
 *
 * 输入是单条消息内容或整条对话历史，输出是可下载的 Blob 或触发系统弹窗
 */

import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
} from 'docx';
import type { Message, Employee, Role } from './types';
import { track } from './telemetry';
import { saveExportFile, revealExportedFile } from './export-save';
import { showToast } from './toast';

// ========== 文件名工具 ==========

function safeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
}

function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/**
 * 导出落盘 + 成功/失败 toast
 *
 * Tauri 下写入真实路径，toast 显示完整路径 + "在文件管理器中显示"；
 * 浏览器下走 blob download，toast 只说"已下载"。
 */
async function saveAndNotify(
  filename: string,
  blob: Blob,
  label: string,
): Promise<void> {
  try {
    const result = await saveExportFile(filename, blob);
    if (result.path) {
      showToast({
        kind: 'success',
        title: `${label}已保存`,
        description: result.path,
        action: {
          label: '在文件管理器中显示',
          onClick: () => revealExportedFile(result.path!),
        },
      });
    } else {
      // 浏览器 dev 回退
      showToast({
        kind: 'success',
        title: `${label}已下载`,
        description: `文件名：${filename}（走的浏览器下载，实际路径由浏览器决定）`,
      });
    }
  } catch (err) {
    showToast({
      kind: 'error',
      title: `${label}失败`,
      description: err instanceof Error ? err.message : String(err),
    });
  }
}

// ========== Markdown 生成 ==========

export function messageToMarkdown(content: string): string {
  return content;
}

export function conversationToMarkdown(
  employee: Employee,
  role: Role,
  messages: Message[]
): string {
  const lines: string[] = [];
  lines.push(`# ${employee.name} 的对话`);
  lines.push('');
  lines.push(`> 角色：${role.name}　|　导出时间：${new Date().toLocaleString('zh-CN')}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const msg of messages) {
    if (msg.role === 'system') continue;
    const who = msg.role === 'user' ? '我' : employee.name;
    lines.push(`### ${who}`);
    lines.push('');
    lines.push(msg.content);
    lines.push('');
  }

  return lines.join('\n');
}

// ========== docx 生成 ==========

/**
 * 把一段 markdown-ish 文本转成 docx Paragraph 列表
 * 简化处理：识别 # 标题、空行、其他都当普通段落
 */
function markdownTextToParagraphs(text: string): Paragraph[] {
  const blocks: Paragraph[] = [];
  const lines = text.split('\n');
  for (const line of lines) {
    if (line.trim() === '') {
      blocks.push(new Paragraph({ children: [new TextRun('')] }));
      continue;
    }
    const h1 = /^#\s+(.+)$/.exec(line);
    const h2 = /^##\s+(.+)$/.exec(line);
    const h3 = /^###\s+(.+)$/.exec(line);
    if (h1) {
      blocks.push(new Paragraph({ text: h1[1], heading: HeadingLevel.HEADING_1 }));
    } else if (h2) {
      blocks.push(new Paragraph({ text: h2[1], heading: HeadingLevel.HEADING_2 }));
    } else if (h3) {
      blocks.push(new Paragraph({ text: h3[1], heading: HeadingLevel.HEADING_3 }));
    } else {
      blocks.push(new Paragraph({ children: [new TextRun(line)] }));
    }
  }
  return blocks;
}

export async function singleMessageToDocxBlob(content: string, title: string): Promise<Blob> {
  const doc = new Document({
    sections: [
      {
        properties: {},
        children: [
          new Paragraph({
            text: title,
            heading: HeadingLevel.HEADING_1,
            alignment: AlignmentType.LEFT,
          }),
          new Paragraph({ children: [new TextRun('')] }),
          ...markdownTextToParagraphs(content),
        ],
      },
    ],
  });
  return Packer.toBlob(doc);
}

export async function conversationToDocxBlob(
  employee: Employee,
  role: Role,
  messages: Message[]
): Promise<Blob> {
  const children: Paragraph[] = [
    new Paragraph({
      text: `${employee.name} 的对话`,
      heading: HeadingLevel.HEADING_1,
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `角色：${role.name}　导出时间：${new Date().toLocaleString('zh-CN')}`,
          italics: true,
          color: '888888',
        }),
      ],
    }),
    new Paragraph({ children: [new TextRun('')] }),
  ];

  for (const msg of messages) {
    if (msg.role === 'system') continue;
    const who = msg.role === 'user' ? '我' : employee.name;
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: who,
            bold: true,
            color: msg.role === 'user' ? 'D4891A' : '1A1A1A',
          }),
        ],
      })
    );
    children.push(...markdownTextToParagraphs(msg.content));
    children.push(new Paragraph({ children: [new TextRun('')] }));
  }

  const doc = new Document({
    sections: [{ properties: {}, children }],
  });
  return Packer.toBlob(doc);
}

// ========== 高层导出 API ==========

export async function downloadMessageAsMarkdown(content: string, employeeName: string) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  await saveAndNotify(`${safeFilename(employeeName)}-${timestamp()}.md`, blob, '消息');
}

export async function downloadMessageAsDocx(content: string, employeeName: string) {
  const blob = await singleMessageToDocxBlob(content, `${employeeName} 的输出`);
  await saveAndNotify(`${safeFilename(employeeName)}-${timestamp()}.docx`, blob, '消息');
}

export async function downloadConversationAsMarkdown(
  employee: Employee,
  role: Role,
  messages: Message[]
) {
  const md = conversationToMarkdown(employee, role, messages);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  await saveAndNotify(`${safeFilename(employee.name)}-对话-${timestamp()}.md`, blob, '对话');
  track('export_chat', { fmt: 'md', turns: messages.length });
}

export async function downloadConversationAsDocx(
  employee: Employee,
  role: Role,
  messages: Message[]
) {
  const blob = await conversationToDocxBlob(employee, role, messages);
  await saveAndNotify(`${safeFilename(employee.name)}-对话-${timestamp()}.docx`, blob, '对话');
  track('export_chat', { fmt: 'docx', turns: messages.length });
}

/**
 * 用浏览器原生 print 把消息送到打印机或 PDF
 * 打开新窗口写入打印友好的 HTML，自动触发 print
 */
export function printContent(title: string, content: string) {
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; padding: 32px 48px; color: #1A1A1A; line-height: 1.7; max-width: 720px; margin: 0 auto; }
    h1 { font-size: 22px; font-weight: 600; margin: 0 0 16px; }
    pre { white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 14px; }
    .meta { font-size: 12px; color: #888; margin-bottom: 24px; }
    @media print {
      body { padding: 0; }
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <div class="meta">导出时间 ${escapeHtml(new Date().toLocaleString('zh-CN'))}　|　达客</div>
  <pre>${escapeHtml(content)}</pre>
  <script>window.onload = () => { window.print(); }</script>
</body>
</html>`;
  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const w = window.open(url, '_blank', 'width=820,height=900');
  if (!w) {
    alert('打印窗口被浏览器拦截了，允许弹窗后再试');
  }
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
