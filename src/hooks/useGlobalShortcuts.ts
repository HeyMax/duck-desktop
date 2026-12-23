import { useEffect } from 'react';

export interface ShortcutHandlers {
  /** ⌘K / Ctrl+K — 快速切换员工 */
  onQuickSwitch?: () => void;
  /** ⌘N / Ctrl+N — 新建员工 */
  onNewEmployee?: () => void;
  /** ⌘, / Ctrl+, — 打开设置 */
  onSettings?: () => void;
  /** ⌘/ / Ctrl+/ — 显示快捷键帮助 */
  onShowHelp?: () => void;
  /** Esc — 关闭最顶层弹窗（由 App 决定关谁） */
  onEscape?: () => void;
  /** ⌘1-9 / Ctrl+1-9 — 切到第 N 位员工（从 0 开始） */
  onSwitchEmployee?: (index: number) => void;
  /** ⌘D / Ctrl+D — 复制当前员工 */
  onDuplicateEmployee?: () => void;
  /** ⌘Shift+E / Ctrl+Shift+E — 导出当前对话 */
  onExportConversation?: () => void;
}

/**
 * 全局键盘快捷键监听
 * 注意：在 input/textarea 里也响应 ⌘K（quick switch 是核心交互），但不响应 ⌘N（避免和浏览器/系统冲突时打断输入）
 */
export function useGlobalShortcuts(handlers: ShortcutHandlers) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const inEditable =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      // ⌘K — 快速切换（在输入框里也响应，因为这是最常用的）
      if (meta && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        handlers.onQuickSwitch?.();
        return;
      }

      // ⌘N — 新建员工（输入框里跳过，避免抢焦点）
      if (meta && (e.key === 'n' || e.key === 'N') && !inEditable) {
        e.preventDefault();
        handlers.onNewEmployee?.();
        return;
      }

      // ⌘, — 设置（macOS 标准）
      if (meta && e.key === ',') {
        e.preventDefault();
        handlers.onSettings?.();
        return;
      }

      // ⌘/ — 帮助
      if (meta && e.key === '/') {
        e.preventDefault();
        handlers.onShowHelp?.();
        return;
      }

      // ⌘D — 复制当前员工（输入框里跳过，让系统/浏览器 bookmark 兜底无效是 OK 的）
      if (meta && !e.shiftKey && (e.key === 'd' || e.key === 'D') && !inEditable) {
        e.preventDefault();
        handlers.onDuplicateEmployee?.();
        return;
      }

      // ⌘Shift+E — 导出当前对话
      if (meta && e.shiftKey && (e.key === 'e' || e.key === 'E' || e.code === 'KeyE')) {
        e.preventDefault();
        handlers.onExportConversation?.();
        return;
      }

      // ⌘1-9 — 切到第 N 位员工（输入框里跳过避免跟 textarea 编辑冲突）
      if (meta && !e.shiftKey && /^[1-9]$/.test(e.key) && !inEditable) {
        e.preventDefault();
        handlers.onSwitchEmployee?.(parseInt(e.key, 10) - 1);
        return;
      }

      // Esc — 关闭最顶层弹窗
      if (e.key === 'Escape') {
        handlers.onEscape?.();
        return;
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    handlers.onQuickSwitch,
    handlers.onNewEmployee,
    handlers.onSettings,
    handlers.onShowHelp,
    handlers.onEscape,
    handlers.onSwitchEmployee,
    handlers.onDuplicateEmployee,
    handlers.onExportConversation,
  ]);
}

/** 平台感知：mac 显示 ⌘，其它显示 Ctrl */
export function shortcutKey(key: string): string {
  const isMac =
    typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad/.test(navigator.platform);
  return isMac ? `⌘${key}` : `Ctrl+${key}`;
}
