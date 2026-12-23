import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

/**
 * 把用户原始消息截短到 N 字以内，超长加省略号。
 * 拆出独立函数便于单测；同时 SpeechBubble 顶栏只展示 1 行所以约束在 60 字。
 *
 * - null / undefined / 空白串 → null（让上层判断"没用户消息"）
 * - 含换行 → 用空格替换避免顶栏多行（顶栏白名单只允许单行）
 */
export function truncateUserMessage(raw: string | null | undefined, maxLen = 60): string | null {
  if (raw == null) return null;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen) + '…';
}

interface SpeechBubbleProps {
  /** 回复内容，null = 不显示 */
  content: string | null;
  /** 触发本轮回复的用户消息（顶栏灰色小字展示，让用户记起问的什么）*/
  userMessage?: string | null;
  /** 是否还在流式（显示打字光标）*/
  streaming: boolean;
  /** 自动消失毫秒（仅 streaming=false 后开始计时；hover 中暂停）*/
  autoDismissMs?: number;
  onDismiss: () => void;
}

/**
 * 桌宠头顶的回复气泡 —— 打破"桌宠不回话"的反直觉。
 *
 * 行为剧本（v0.2.0 第二轮迭代）：
 *  - content 非空 → 显示气泡（位置：贴 pet window 顶部）
 *  - userMessage 非空 → 顶栏灰色小字"你: ..."（截短到 1 行）
 *  - streaming=true → 主体末尾显示 ▍ 光标 + 自动粘底滚动
 *  - streaming=false → 启动 N 秒自动消失计时器
 *  - 内容超出 maxHeight → 主体内部滚动条（scroll）
 *  - 鼠标进入气泡 → 暂停自动消失 + 暂停粘底滚动（用户在看回历史）
 *  - 用户点右上角 X → 立即关闭
 *  - 不再"点气泡内任意位置关闭"——选中文字、滚动、链接点击都会被误触发
 *
 * UI：圆润字体（SF Pro Rounded / PingFang）、大圆角 18、柔和多层阴影、
 *      白底（保留可读性）+ 顶部内嵌淡黄色 accent line（鸭子配色呼应）。
 */
export function SpeechBubble({
  content,
  userMessage,
  streaming,
  autoDismissMs = 12000,
  onDismiss,
}: SpeechBubbleProps) {
  const [hovered, setHovered] = useState(false);
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [stuckToBottom, setStuckToBottom] = useState(true);

  // 自动消失：streaming=false 且没 hover 才启动；任一变化 reset
  useEffect(() => {
    if (dismissTimer.current) {
      clearTimeout(dismissTimer.current);
      dismissTimer.current = null;
    }
    if (content && !streaming && !hovered) {
      dismissTimer.current = setTimeout(() => onDismiss(), autoDismissMs);
    }
    return () => {
      if (dismissTimer.current) clearTimeout(dismissTimer.current);
    };
  }, [content, streaming, hovered, autoDismissMs, onDismiss]);

  // 自动粘底滚动：流式期间或用户在底部 → 跟随新 token；用户上滚后 → 不再强拉回去
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (hovered) return; // hover 中尊重用户当前滚动位置
    if (stuckToBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [content, hovered, stuckToBottom]);

  // 手动滚动监听：用户上滚 → 取消粘底；滚回底部 → 恢复粘底
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setStuckToBottom(distance < 8);
  };

  if (!content) return null;

  const truncatedUserMsg = truncateUserMessage(userMessage);

  return (
    <div
      data-pet-bubble
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        // 自然流定位：父容器 flex column + justifyContent: flex-end 把气泡和 sprite
        // 一起压到底部，气泡自动紧贴 sprite 上方（不再贴窗口顶部留出大空白）。
        position: 'relative',
        width: 'calc(100% - 12px)',
        marginLeft: 6,
        marginRight: 6,
        marginBottom: 4,
        zIndex: 9998,
        animation: 'pet-bubble-in 220ms cubic-bezier(0.34, 1.56, 0.64, 1)',
        pointerEvents: 'auto',
        flexShrink: 0,
      }}
    >
      <div
        style={{
          background: 'rgba(255, 252, 245, 0.98)',
          backdropFilter: 'blur(24px)',
          borderRadius: 18,
          padding: 0,
          fontFamily:
            '-apple-system-ui-rounded, "SF Pro Rounded", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif',
          fontSize: 13,
          lineHeight: 1.6,
          color: '#1a1a1a',
          // 多层柔和阴影，模仿 Apple Notification Center
          boxShadow:
            '0 1px 2px rgba(0, 0, 0, 0.04), 0 4px 12px rgba(0, 0, 0, 0.08), 0 16px 40px rgba(255, 200, 50, 0.10)',
          border: '1px solid rgba(245, 197, 24, 0.22)',
          maxHeight: 220,
          textAlign: 'left',
          whiteSpace: 'normal',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* 顶栏：用户消息 + 关闭按钮（永久可见，不依赖 hover） */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '7px 8px 5px 12px',
            borderBottom: truncatedUserMsg ? '1px solid rgba(0, 0, 0, 0.06)' : 'none',
            background:
              truncatedUserMsg
                ? 'linear-gradient(180deg, rgba(245, 197, 24, 0.06), rgba(245, 197, 24, 0))'
                : 'transparent',
            flexShrink: 0,
          }}
        >
          {truncatedUserMsg ? (
            <div
              title={userMessage ?? undefined}
              style={{
                flex: 1,
                fontSize: 11,
                color: '#7a7a7a',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontWeight: 500,
              }}
            >
              <span style={{ color: '#a8a8a8' }}>你: </span>
              {truncatedUserMsg}
            </div>
          ) : (
            <div style={{ flex: 1 }} />
          )}
          <button
            type="button"
            onClick={onDismiss}
            aria-label="关闭气泡"
            title="关闭"
            style={{
              flexShrink: 0,
              background: 'transparent',
              border: 'none',
              borderRadius: 6,
              width: 22,
              height: 22,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#9a9a9a',
              padding: 0,
              transition: 'background 120ms, color 120ms',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = 'rgba(0, 0, 0, 0.06)';
              e.currentTarget.style.color = '#1a1a1a';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent';
              e.currentTarget.style.color = '#9a9a9a';
            }}
          >
            <X size={13} strokeWidth={2.4} />
          </button>
        </div>

        {/* 主体：可滚动 + 自动粘底 */}
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="pet-bubble-scroll"
          style={{
            padding: '8px 12px 10px 12px',
            overflowY: 'auto',
            overflowX: 'hidden',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            flex: '1 1 auto',
            minHeight: 0,
          }}
        >
          {content}
          {streaming && (
            <span
              aria-hidden
              style={{
                display: 'inline-block',
                width: 7,
                height: 14,
                background: '#F5C518',
                borderRadius: 1.5,
                marginLeft: 3,
                verticalAlign: 'text-bottom',
                animation: 'pet-bubble-cursor 800ms infinite',
              }}
            />
          )}
        </div>
      </div>
      {/* 小尾巴指向 pet（圆润三角，跟气泡圆角呼应） */}
      <div
        style={{
          width: 0,
          height: 0,
          borderLeft: '8px solid transparent',
          borderRight: '8px solid transparent',
          borderTop: '8px solid rgba(255, 252, 245, 0.98)',
          marginLeft: 28,
          marginTop: -1,
          filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.06))',
        }}
      />
      <style>{`
        @keyframes pet-bubble-in {
          from { opacity: 0; transform: translateY(6px) scale(0.96); }
          to   { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes pet-bubble-cursor {
          0%, 50% { opacity: 1; }
          51%, 100% { opacity: 0; }
        }
        /* 气泡内部滚动条做细圆轨样式，跟整体可爱风格一致 */
        .pet-bubble-scroll::-webkit-scrollbar {
          width: 6px;
        }
        .pet-bubble-scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .pet-bubble-scroll::-webkit-scrollbar-thumb {
          background: rgba(0, 0, 0, 0.18);
          border-radius: 3px;
        }
        .pet-bubble-scroll::-webkit-scrollbar-thumb:hover {
          background: rgba(0, 0, 0, 0.32);
        }
      `}</style>
    </div>
  );
}
