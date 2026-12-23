import { useEffect, useRef, useState } from 'react';
import { Send, X } from 'lucide-react';

interface MiniPopoverProps {
  open: boolean;
  onSend: (text: string) => Promise<void> | void;
  onClose: () => void;
}

/**
 * Enter 键是否应该发送消息（IME 三重保险）：
 *  1. `isComposing`：现代浏览器（Chrome/Safari/Firefox 现版本）IME 拼写态期间为 true
 *  2. `keyCode === 229`：部分输入法（尤其 macOS 老版/Linux IBus）composition 期间发的兜底键值
 *  3. 调用方还要再叠 `onCompositionStart/End` 跟踪自己的 composing state——上面两个对极个别中文输入法仍漏判
 */
export function shouldSendOnEnter(
  e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number },
  composing: boolean,
): boolean {
  if (e.key !== 'Enter' || e.shiftKey) return false;
  if (e.isComposing) return false;
  if (e.keyCode === 229) return false;
  if (composing) return false;
  return true;
}

/**
 * 桌宠双击触发的 mini 输入框 —— 不弹主窗，直接发消息给当前员工。
 *
 * 通过 emit('pet:user-message', { content }) 通知主窗 runtime 接管处理。
 */
export function MiniPopover({ open, onSend, onClose }: MiniPopoverProps) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      // 短延迟让 transition 跑完再 focus，避免动画中焦点位置抖
      const t = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(t);
    }
    setText('');
    setBusy(false);
    setComposing(false);
  }, [open]);

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onSend(trimmed);
      setText('');
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (
      shouldSendOnEnter(
        {
          key: e.key,
          shiftKey: e.shiftKey,
          isComposing: e.nativeEvent.isComposing,
          keyCode: e.keyCode,
        },
        composing,
      )
    ) {
      e.preventDefault();
      void submit();
    }
  };

  if (!open) return null;

  return (
    <div
      data-pet-popover
      style={{
        position: 'fixed',
        // 浮在桌宠上方
        left: 0,
        top: 0,
        right: 0,
        padding: 8,
        zIndex: 9999,
        animation: 'pet-popover-in 160ms ease-out',
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div
        style={{
          background: 'rgba(255, 255, 255, 0.96)',
          backdropFilter: 'blur(20px)',
          borderRadius: 12,
          boxShadow: '0 8px 32px rgba(0, 0, 0, 0.18)',
          padding: 8,
          display: 'flex',
          alignItems: 'flex-end',
          gap: 6,
          border: '1px solid rgba(0, 0, 0, 0.06)',
        }}
      >
        <textarea
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          disabled={busy}
          placeholder="发一句话给员工…"
          rows={2}
          style={{
            flex: 1,
            border: 'none',
            outline: 'none',
            resize: 'none',
            fontSize: 12,
            background: 'transparent',
            fontFamily: 'inherit',
            color: '#0f0f0f',
            padding: '4px 6px',
          }}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || !text.trim()}
            title="Enter 发送"
            style={{
              background: text.trim() ? '#F5C518' : '#E5E5E5',
              border: 'none',
              borderRadius: 8,
              width: 28,
              height: 28,
              cursor: text.trim() ? 'pointer' : 'not-allowed',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#0f0f0f',
            }}
          >
            <Send size={12} />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Esc 关闭"
            style={{
              background: 'transparent',
              border: 'none',
              borderRadius: 8,
              width: 28,
              height: 22,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#888',
            }}
          >
            <X size={11} />
          </button>
        </div>
      </div>
      <style>{`
        @keyframes pet-popover-in {
          from { opacity: 0; transform: translateY(-4px); }
          to { opacity: 1; transform: translateY(0); }
        }
      `}</style>
    </div>
  );
}
