import { useEffect, useRef } from 'react';
import { Users, Sparkles, EyeOff, Settings, Power } from 'lucide-react';

interface MiniMenuProps {
  open: boolean;
  x: number;
  y: number;
  onClose: () => void;
  onSwitchEmployee: () => void;
  onSwitchPet: () => void;
  onDisable: () => void;
  onOpenSettings: () => void;
  onQuitApp: () => void;
}

/**
 * 桌宠右键菜单 —— 4 项快捷操作。
 *
 * 切员工 / 切 pet 通过 emit 通知主窗弹对应选择面板（避免在桌宠窗里塞复杂 UI）。
 */
export function MiniMenu({
  open, x, y,
  onClose,
  onSwitchEmployee,
  onSwitchPet,
  onDisable,
  onOpenSettings,
  onQuitApp,
}: MiniMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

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

  // 注意：菜单总高度受 pet window (240×260) 物理边界限制，超出的部分被 webview 裁切。
  // 项数控制在 5 项以内 + 1 separator → 总高 ~160px，pet 窗装得下。
  // "打开主窗" 删除：双击桌宠 / macOS Dock 重击 / Windows 任务栏图标都能拉起主窗。
  const items: Array<{ icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean; separator?: boolean }> = [
    { icon: <Users size={12} />,    label: '切换员工',  onClick: onSwitchEmployee },
    { icon: <Sparkles size={12} />, label: '换个形象',  onClick: onSwitchPet },
    { icon: <Settings size={12} />, label: '桌宠设置',  onClick: onOpenSettings },
    { icon: <EyeOff size={12} />,   label: '关闭桌宠',  onClick: onDisable, danger: true, separator: true },
    { icon: <Power size={12} />,    label: '完全退出达客', onClick: onQuitApp, danger: true },
  ];
  // 每项 28px + sep 9px + container padding 8 = 5*28 + 9 + 8 = 157px → clamp 留 8px safety
  const MENU_H = 165;

  return (
    <div
      ref={ref}
      data-pet-menu
      style={{
        position: 'fixed',
        left: Math.max(4, Math.min(x, window.innerWidth - 150)),
        top: Math.max(4, Math.min(y, window.innerHeight - MENU_H)),
        zIndex: 10000,
        background: 'rgba(255, 255, 255, 0.98)',
        backdropFilter: 'blur(20px)',
        borderRadius: 10,
        boxShadow: '0 8px 32px rgba(0, 0, 0, 0.20)',
        border: '1px solid rgba(0, 0, 0, 0.08)',
        padding: 4,
        minWidth: 140,
        animation: 'pet-menu-in 120ms ease-out',
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it) => (
        <div key={it.label}>
          {it.separator && (
            <div style={{ height: 1, background: 'rgba(0,0,0,0.06)', margin: '4px 6px' }} />
          )}
          <button
            type="button"
            onClick={() => { it.onClick(); onClose(); }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              width: '100%',
              padding: '6px 10px',
              border: 'none',
              background: 'transparent',
              borderRadius: 6,
              fontSize: 12,
              color: it.danger ? '#C0392B' : '#0f0f0f',
              cursor: 'pointer',
              textAlign: 'left',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(0,0,0,0.05)')}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            <span style={{ color: it.danger ? '#C0392B' : '#888' }}>{it.icon}</span>
            {it.label}
          </button>
        </div>
      ))}
      <style>{`
        @keyframes pet-menu-in {
          from { opacity: 0; transform: scale(0.96); }
          to { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </div>
  );
}
