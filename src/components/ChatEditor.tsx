/**
 * 富文本聊天编辑器 —— TipTap / ProseMirror 基底
 *
 * 为什么不用 textarea：
 *   - 用户看到 `**粗体**` 字面量而不是渲染后的粗体
 *   - 格式按钮只能插入 markdown 源码，没有 "所见即所得" 体验
 *
 * 为什么不用 contenteditable 手搓：
 *   - macOS webview 的 contenteditable + 中文 IME 有已知 bug（中文
 *     组字时 React state 被打断）
 *   - 选区 / 粘贴 / Enter / 撤销 / 表情 / 图片这些边缘 case 非常多
 *   - ProseMirror 已经把这些全解决过一遍
 *
 * 为什么用 TipTap 而不是直接 ProseMirror：
 *   - TipTap 提供 React hooks + Extension 系统，代码量少 5 倍
 *   - @tiptap/starter-kit 自带 bold / italic / code / paragraph /
 *     hardBreak / history，刚好覆盖聊天输入需要
 *
 * 数据流：
 *   - 用户在 UI 上看到渲染后的粗体 / 斜体 / 行内代码 / 链接
 *   - 内部存 ProseMirror 文档树
 *   - 提交时调用 `serializeToMarkdown()` 转换成 **纯 markdown 字符串**
 *     发给 LLM —— LLM 收到的还是 plain text，后端完全不变
 *
 * 暴露的 ref API 给父组件用：
 *   - focus()
 *   - clear()
 *   - getMarkdown()
 *   - isEmpty()
 *   - formatBold / formatItalic / formatCode / formatLink
 */

import {
  forwardRef,
  useImperativeHandle,
  useEffect,
  useRef,
} from 'react';
import { useEditor, EditorContent, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';

export interface ChatEditorHandle {
  focus: () => void;
  clear: () => void;
  /** 覆盖输入框内容为纯文本并聚焦到末尾（用于 slash 命令补全填入）。 */
  setText: (text: string) => void;
  getMarkdown: () => string;
  isEmpty: () => boolean;
  formatBold: () => void;
  formatItalic: () => void;
  formatCode: () => void;
  formatLink: () => void;
}

export interface ChatEditorProps {
  placeholder: string;
  disabled?: boolean;
  /** 内容变化时触发，value = 当前 markdown 字符串，用于父组件控制 submit 按钮 enabled 状态 */
  onChange?: (markdown: string) => void;
  /** 回车发送（Shift+Enter 换行）。undefined 时默认 Enter 插入硬换行 */
  onSubmit?: () => void;
  /** 粘贴了 File（图片等）时触发。接收 file 列表，父组件走 attachment 流程 */
  onPasteFiles?: (files: File[]) => void;
  /** 初始高度 px，父组件用 state 控制 */
  height: number;
  /** 挂载时填入的初始内容（markdown 字符串）。用于切换员工时恢复草稿。
   *  仅 mount 时读一次；后续不响应。富文本格式（**粗体** 等）会以 plain text 形式回显。 */
  initialMarkdown?: string;
  /** 父级先于 editor 处理 keydown 的 hook。返回 true 表示已处理，editor 不再走默认逻辑（Enter 发送等）。
   *  用于实现 SlashMenu 这种「菜单可见时拦截 ↑↓/Enter/Esc」的需求。 */
  onKeyDownIntercept?: (event: KeyboardEvent) => boolean;
}

// ============================================================================
// ProseMirror JSON → Markdown 序列化
// ============================================================================
//
// TipTap 没有官方 markdown 序列化器（有第三方 tiptap-markdown 但依赖多）。
// 对我们的场景只需要支持 starter-kit 里的基础 mark/node，手写一个 ~40 行的
// serializer 更可控。
//
// 支持的 mark：bold **...** / italic *...* / code `...` / link [text](url)
// 支持的 node：paragraph / text / hardBreak / bulletList / orderedList /
//              listItem / codeBlock / blockquote / heading
//
// 不支持的节点降级成 plain text。

function applyMarks(text: string, marks?: Array<{ type: string; attrs?: Record<string, unknown> }>): string {
  if (!marks || marks.length === 0) return text;
  // 顺序很重要：link 最外，bold/italic 里层
  let out = text;
  const sortedMarks = [...marks].sort((a, b) => {
    // link 最后套（变成最外层），其他按优先级：code > bold > italic
    if (a.type === 'link') return 1;
    if (b.type === 'link') return -1;
    return 0;
  });
  for (const m of sortedMarks) {
    if (m.type === 'bold') out = `**${out}**`;
    else if (m.type === 'italic') out = `*${out}*`;
    else if (m.type === 'code') out = `\`${out}\``;
    else if (m.type === 'strike') out = `~~${out}~~`;
    else if (m.type === 'link') {
      const href = (m.attrs?.href as string) || '';
      out = `[${out}](${href})`;
    }
  }
  return out;
}

function nodeToMarkdown(node: JSONContent, depth: number = 0): string {
  if (!node) return '';
  const t = node.type;

  // text 节点
  if (t === 'text') {
    return applyMarks(node.text || '', node.marks);
  }

  // hardBreak = Shift+Enter
  if (t === 'hardBreak') return '\n';

  // 递归子节点
  const children = (node.content || []).map((c) => nodeToMarkdown(c, depth + 1)).join('');

  if (t === 'paragraph') {
    return children + '\n\n';
  }
  if (t === 'heading') {
    const level = (node.attrs?.level as number) || 1;
    return '#'.repeat(level) + ' ' + children + '\n\n';
  }
  if (t === 'bulletList') {
    return (node.content || [])
      .map((li) => '- ' + nodeToMarkdown(li, depth + 1).trimEnd())
      .join('\n') + '\n\n';
  }
  if (t === 'orderedList') {
    return (node.content || [])
      .map((li, i) => `${i + 1}. ` + nodeToMarkdown(li, depth + 1).trimEnd())
      .join('\n') + '\n\n';
  }
  if (t === 'listItem') {
    return children.trimEnd();
  }
  if (t === 'blockquote') {
    return children
      .split('\n')
      .map((line) => (line ? '> ' + line : line))
      .join('\n') + '\n\n';
  }
  if (t === 'codeBlock') {
    const lang = (node.attrs?.language as string) || '';
    return '```' + lang + '\n' + children + '\n```\n\n';
  }
  if (t === 'doc') {
    return children;
  }

  // 未知节点降级
  return children;
}

export function serializeToMarkdown(doc: JSONContent): string {
  return nodeToMarkdown(doc).replace(/\n{3,}/g, '\n\n').trim();
}

// ============================================================================
// 组件主体
// ============================================================================

export const ChatEditor = forwardRef<ChatEditorHandle, ChatEditorProps>(
  function ChatEditor({ placeholder, disabled, onChange, onSubmit, onPasteFiles, height, initialMarkdown, onKeyDownIntercept }, ref) {
    // 用 ref 存 onSubmit，避免 editor 的 keymap 闭包捕获旧版本
    const onSubmitRef = useRef(onSubmit);
    onSubmitRef.current = onSubmit;
    const onPasteFilesRef = useRef(onPasteFiles);
    onPasteFilesRef.current = onPasteFiles;
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onKeyDownInterceptRef = useRef(onKeyDownIntercept);
    onKeyDownInterceptRef.current = onKeyDownIntercept;

    const editor = useEditor({
      content: initialMarkdown || undefined,
      extensions: [
        StarterKit.configure({
          // 默认开启：bold / italic / code / paragraph / hardBreak /
          // history / bulletList / orderedList / listItem / blockquote /
          // codeBlock / heading / strike
        }),
        Link.configure({
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
          HTMLAttributes: {
            class: 'text-[color:var(--color-duck-700)] underline underline-offset-2',
          },
        }),
        Placeholder.configure({
          placeholder,
          emptyEditorClass: 'is-editor-empty',
        }),
      ],
      editable: !disabled,
      editorProps: {
        attributes: {
          class: 'chat-editor-content focus:outline-none',
        },
        handleKeyDown: (_view, event) => {
          // 父级先拦：SlashMenu 可见时 ↑↓/Enter/Esc 给菜单
          if (onKeyDownInterceptRef.current?.(event)) return true;
          // ⌘/Ctrl + Enter → 发送
          if (
            event.key === 'Enter'
            && (event.metaKey || event.ctrlKey)
            && !event.isComposing
          ) {
            event.preventDefault();
            onSubmitRef.current?.();
            return true;
          }
          // 纯 Enter → 发送
          // Shift+Enter → 插入 hardBreak（TipTap 默认行为，让它继续走）
          if (
            event.key === 'Enter'
            && !event.shiftKey
            && !event.metaKey
            && !event.ctrlKey
            && !event.altKey
            && !event.isComposing
          ) {
            event.preventDefault();
            onSubmitRef.current?.();
            return true;
          }
          return false;
        },
        handlePaste: (_view, event) => {
          const items = event.clipboardData?.items;
          if (!items) return false;
          const files: File[] = [];
          for (const it of items) {
            if (it.kind === 'file') {
              const f = it.getAsFile();
              if (f) files.push(f);
            }
          }
          if (files.length > 0) {
            event.preventDefault();
            onPasteFilesRef.current?.(files);
            return true; // 告诉 ProseMirror 已经处理了
          }
          return false;
        },
      },
      onUpdate: ({ editor: ed }) => {
        const md = serializeToMarkdown(ed.getJSON() as JSONContent);
        onChangeRef.current?.(md);
      },
    });

    // 暴露命令式 API 给父组件（格式化按钮、清空、focus 等）
    useImperativeHandle(
      ref,
      () => ({
        focus: () => editor?.chain().focus().run(),
        clear: () => editor?.chain().focus().clearContent().run(),
        setText: (text: string) => editor?.chain().focus().setContent(text).run(),
        getMarkdown: () =>
          editor ? serializeToMarkdown(editor.getJSON() as JSONContent) : '',
        isEmpty: () => editor?.isEmpty ?? true,
        formatBold: () => editor?.chain().focus().toggleBold().run(),
        formatItalic: () => editor?.chain().focus().toggleItalic().run(),
        formatCode: () => editor?.chain().focus().toggleCode().run(),
        formatLink: () => {
          if (!editor) return;
          // toggle：已经是链接 → 取消
          if (editor.isActive('link')) {
            editor.chain().focus().unsetLink().run();
            return;
          }
          const { from, to } = editor.state.selection;
          const hasSelection = from !== to;
          if (hasSelection) {
            // 有选区：把选区文字变成链接
            const selected = editor.state.doc.textBetween(from, to);
            const href = /^https?:\/\//i.test(selected.trim())
              ? selected.trim()
              : 'https://';
            editor.chain().focus().setLink({ href }).run();
          } else {
            // 没选区：插入一个占位文字 + 链接 mark，选中它方便用户改
            const placeholder = 'link';
            editor
              .chain()
              .focus()
              .insertContent({
                type: 'text',
                text: placeholder,
                marks: [{ type: 'link', attrs: { href: 'https://' } }],
              })
              .setTextSelection({ from, to: from + placeholder.length })
              .run();
          }
        },
      }),
      [editor],
    );

    // 监控 disabled 变化
    useEffect(() => {
      if (editor) editor.setEditable(!disabled);
    }, [editor, disabled]);

    // placeholder 变化时（语言切换等）更新 TipTap extension
    useEffect(() => {
      if (!editor) return;
      const placeholderExt = editor.extensionManager.extensions.find(
        (ext) => ext.name === 'placeholder',
      );
      if (placeholderExt) {
        (placeholderExt.options as { placeholder: string }).placeholder = placeholder;
        editor.view.dispatch(editor.state.tr);
      }
    }, [editor, placeholder]);

    if (!editor) {
      // 首次 mount，editor 还没初始化完
      return <div style={{ height: `${height}px` }} />;
    }

    return (
      <div
        style={{ height: `${height}px` }}
        className="overflow-y-auto px-4 pt-3 pb-2 cursor-text"
        onClick={() => {
          if (editor && !editor.isFocused) {
            editor.commands.focus('end');
          }
        }}
      >
        <EditorContent editor={editor} />
      </div>
    );
  },
);
