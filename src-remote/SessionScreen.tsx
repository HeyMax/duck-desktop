/**
 * duck-remote PWA 会话页：消息流 + 流式气泡 + 权限审批卡 + 输入栏。
 */
import { useEffect, useRef, useState } from 'react';
import type { Message } from '../src/engine/types';
import type { SessionState, PermissionItem } from './useRemoteSession';
import { enablePush, checkPushSupport } from './push';

interface SessionScreenProps {
  session: {
    state: SessionState;
    send: (content: string) => boolean;
    stopTurn: () => boolean;
    respondPermission: (id: string, s: 'allow-once' | 'allow-always' | 'deny-once' | 'deny-always') => boolean;
    registerPush: (subscription: unknown) => void;
  };
  hostName: string;
  relayUrl: string;
  onUnpair: () => void;
}

const STATUS_TEXT: Record<string, string> = {
  idle: '未连接',
  connecting: '连接中',
  'waiting-host': '电脑离线',
  pairing: '配对中',
  handshaking: '安全握手中',
  connected: '已连接',
  denied: '此设备已被吊销',
  error: '连接失败，重试中',
};

function ToolCallRow({ name, status }: { name: string; status: string }) {
  const label =
    status === 'running' || status === 'pending' ? '执行中' : status === 'done' ? '完成' : status === 'denied' ? '已拒绝' : '出错';
  return (
    <div className={`tool-row tool-${status}`}>
      <span className="tool-name">{name}</span>
      <span className="tool-status">{label}</span>
    </div>
  );
}

function MessageBubble({ msg }: { msg: Message }) {
  if (msg.role === 'system' || msg.role === 'tool') return null;
  const mine = msg.role === 'user';
  return (
    <div className={`bubble-wrap ${mine ? 'mine' : 'theirs'}`}>
      <div className="bubble">
        {msg.content && <div className="bubble-text">{msg.content}</div>}
        {(msg.toolCalls ?? []).map((tc) => (
          <ToolCallRow key={tc.id} name={tc.name} status={tc.status} />
        ))}
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="attachment-note">{msg.attachments.length} 个附件（在电脑上查看）</div>
        )}
      </div>
    </div>
  );
}

function PermissionCard({
  perm,
  onRespond,
}: {
  perm: PermissionItem;
  onRespond: (id: string, s: 'allow-once' | 'allow-always' | 'deny-once') => void;
}) {
  return (
    <div className="perm-card">
      <div className="perm-title">{perm.employeeName} 请求使用工具</div>
      <div className="perm-summary">{perm.summary}</div>
      <div className="perm-actions">
        <button className="btn btn-primary btn-sm" onClick={() => onRespond(perm.id, 'allow-once')}>
          允许一次
        </button>
        <button className="btn btn-sm" onClick={() => onRespond(perm.id, 'allow-always')}>
          总是允许
        </button>
        <button className="btn btn-danger btn-sm" onClick={() => onRespond(perm.id, 'deny-once')}>
          拒绝
        </button>
      </div>
    </div>
  );
}

export function SessionScreen({ session, hostName, relayUrl, onUnpair }: SessionScreenProps) {
  const { state } = session;
  const [input, setInput] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [pushState, setPushState] = useState<'idle' | 'on' | 'denied'>(
    () => (typeof Notification !== 'undefined' && Notification.permission === 'granted' ? 'on' : 'idle'),
  );

  const handleEnablePush = async () => {
    setMenuOpen(false);
    const support = checkPushSupport();
    if (support === 'needs-install') {
      alert('iPhone 上需要先把达客遥控添加到主屏幕（分享 → 添加到主屏幕），再从主屏幕打开开启通知。');
      return;
    }
    if (support === 'unsupported') {
      alert('这个浏览器不支持推送通知。');
      return;
    }
    try {
      const sub = await enablePush(relayUrl);
      if (sub) {
        session.registerPush(sub);
        setPushState('on');
      } else {
        setPushState('denied');
      }
    } catch {
      setPushState('denied');
    }
  };
  const scrollRef = useRef<HTMLDivElement>(null);

  const connected = state.status === 'connected';
  const streaming = !!state.hostState?.streaming;

  // 新内容自动滚到底
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.messages.length, state.liveText, state.permissions.length]);

  const doSend = () => {
    const text = input.trim();
    if (!text || !connected) return;
    if (session.send(text)) setInput('');
  };

  return (
    <div className="session-screen">
      <header className="session-header">
        <div className="session-title">
          <span className={`status-dot ${connected ? 'on' : state.status === 'waiting-host' ? 'off' : 'mid'}`} />
          <div>
            <div className="host-name">{hostName}</div>
            <div className="sub-line">
              {state.hostState?.employeeName ? `${state.hostState.employeeName} · ` : ''}
              {STATUS_TEXT[state.status] ?? state.status}
              {state.hostState?.hostVersion ? ` · v${state.hostState.hostVersion}` : ''}
            </div>
          </div>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => setMenuOpen((v) => !v)} aria-label="菜单">
          …
        </button>
        {menuOpen && (
          <div className="menu-pop">
            <button className="menu-item" onClick={handleEnablePush}>
              {pushState === 'on' ? '推送通知已开启' : '开启推送通知'}
            </button>
            <button
              className="menu-item danger"
              onClick={() => {
                setMenuOpen(false);
                if (confirm('解除与这台电脑的配对？')) onUnpair();
              }}
            >
              解除配对
            </button>
          </div>
        )}
      </header>

      {state.status === 'waiting-host' && (
        <div className="banner banner-warn">电脑上的达客不在线。打开电脑并确认达客在运行、远程访问已开启。</div>
      )}
      {state.status === 'denied' && (
        <div className="banner banner-error">这台设备的配对已被吊销，需要在电脑上重新扫码配对。</div>
      )}

      <div className="message-list" ref={scrollRef}>
        {state.messages.map((m) => (
          <MessageBubble key={m.id} msg={m} />
        ))}
        {streaming && (
          <div className="bubble-wrap theirs">
            <div className="bubble streaming">
              {state.liveText ? <div className="bubble-text">{state.liveText}</div> : <div className="typing-dots"><span /><span /><span /></div>}
            </div>
          </div>
        )}
        {state.permissions.map((p) => (
          <PermissionCard key={p.id} perm={p} onRespond={(id, s) => session.respondPermission(id, s)} />
        ))}
      </div>

      <footer className="input-bar">
        {(state.hostState?.pendingInjectCount ?? 0) > 0 && (
          <div className="inject-badge">{state.hostState!.pendingInjectCount} 条等下一轮</div>
        )}
        <div className="input-row">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                doSend();
              }
            }}
            placeholder={streaming ? '任务进行中，可以随时补一句' : '发消息给达客'}
            rows={1}
            disabled={!connected}
          />
          {streaming && (
            <button className="btn btn-danger btn-round" onClick={() => session.stopTurn()} aria-label="停止">
              ■
            </button>
          )}
          <button className="btn btn-primary btn-round" disabled={!connected || !input.trim()} onClick={doSend} aria-label="发送">
            ↑
          </button>
        </div>
      </footer>
    </div>
  );
}
