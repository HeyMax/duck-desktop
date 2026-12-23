import { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';

export interface PickerItem {
  id: string;
  label: string;
  /** 可选缩略图 url（pet 形象用 spritesheet first frame）*/
  thumbnailUrl?: string;
  /** 可选 emoji 头像（员工用）*/
  emoji?: string;
}

interface MiniPickerProps {
  open: boolean;
  title: string;
  loadItems: () => Promise<PickerItem[]>;
  activeId?: string;
  onPick: (id: string) => Promise<void> | void;
  onClose: () => void;
}

/**
 * 通用 mini picker —— 在桌宠窗内弹一个紧凑列表。
 * 用于切换员工 + 切换形象，避免每次都跳到 Settings。
 *
 * 列表懒加载：open 时调 loadItems。
 */
export function MiniPicker({ open, title, loadItems, activeId, onPick, onClose }: MiniPickerProps) {
  const [items, setItems] = useState<PickerItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setItems(null);
      setErr(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const list = await loadItems();
        if (!cancelled) setItems(list);
      } catch (e) {
        if (!cancelled) setErr((e as Error).message);
      }
    })();
    return () => { cancelled = true; };
  }, [open, loadItems]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={ref}
      data-pet-picker
      style={{
        position: 'fixed',
        left: 4,
        top: 4,
        right: 4,
        zIndex: 10001,
        background: 'rgba(255,255,255,0.98)',
        backdropFilter: 'blur(20px)',
        borderRadius: 12,
        boxShadow: '0 8px 32px rgba(0,0,0,0.18)',
        border: '1px solid rgba(0,0,0,0.08)',
        padding: 8,
        animation: 'pet-picker-in 140ms ease-out',
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, padding: '0 4px' }}>
        <span style={{ fontSize: 11, color: '#888', fontWeight: 600 }}>{title}</span>
        <button
          type="button"
          onClick={onClose}
          style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 2, color: '#888' }}
        >
          <X size={11} />
        </button>
      </div>
      <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {items === null && !err && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, color: '#888', fontSize: 11 }}>
            <Loader2 size={11} className="animate-spin" style={{ marginRight: 6 }} />
            加载中…
          </div>
        )}
        {err && (
          <div style={{ padding: 8, color: '#C0392B', fontSize: 10 }}>{err}</div>
        )}
        {items && items.length === 0 && (
          <div style={{ padding: 8, color: '#888', fontSize: 11 }}>没有可选项</div>
        )}
        {items && items.map((it) => {
          const active = it.id === activeId;
          return (
            <button
              key={it.id}
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onPick(it.id);
                  onClose();
                } catch (e) {
                  setErr((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                border: 'none',
                background: active ? 'rgba(245, 197, 24, 0.16)' : 'transparent',
                borderRadius: 6,
                fontSize: 11,
                color: '#0f0f0f',
                cursor: busy ? 'wait' : 'pointer',
                textAlign: 'left',
                fontWeight: active ? 600 : 400,
              }}
              onMouseEnter={(e) => { if (!active) e.currentTarget.style.background = 'rgba(0,0,0,0.04)'; }}
              onMouseLeave={(e) => { if (!active) e.currentTarget.style.background = 'transparent'; }}
            >
              {it.thumbnailUrl ? (
                <div
                  style={{
                    width: 28,
                    height: 30,
                    flexShrink: 0,
                    backgroundImage: `url(${it.thumbnailUrl})`,
                    backgroundSize: '224px 273px', // 1536/192*28 = 224
                    backgroundPosition: '0 0',
                    backgroundRepeat: 'no-repeat',
                    imageRendering: 'pixelated',
                    borderRadius: 4,
                    background: it.thumbnailUrl ? undefined : 'rgba(0,0,0,0.05)',
                  }}
                />
              ) : it.emoji ? (
                <span style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, flexShrink: 0 }}>
                  {it.emoji}
                </span>
              ) : null}
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.label}</span>
            </button>
          );
        })}
      </div>
      <style>{`
        @keyframes pet-picker-in {
          from { opacity: 0; transform: scale(0.96); }
          to { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </div>
  );
}
