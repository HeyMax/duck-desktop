import { useState, useEffect, useRef } from 'react';
import { Shield, ShieldCheck, Zap, Check, ChevronUp, Compass } from 'lucide-react';
import { useT } from '../i18n';

export type PermissionMode = 'suggest' | 'auto-edit' | 'yolo' | 'plan';

/**
 * 权限模式切换器 —— 对齐 Codex CLI 的 /approval 三档（suggest / auto-edit / yolo）。
 * 放在 ChatInput 底部工具栏左边，跟 Codex CLI 位置一致；下拉向上展开（避开下方边缘）。
 */
export function PermissionModeSwitcher({
  mode,
  onChange,
}: {
  mode: PermissionMode;
  onChange: (mode: PermissionMode) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const items: Array<{ id: PermissionMode; icon: React.ReactNode; label: string; desc: string }> = [
    { id: 'plan',      icon: <Compass size={13} />,     label: t('topbar.permModePlan'),     desc: t('topbar.permModePlanDesc') },
    { id: 'suggest',   icon: <ShieldCheck size={13} />, label: t('topbar.permModeSuggest'),  desc: t('topbar.permModeSuggestDesc') },
    { id: 'auto-edit', icon: <Shield size={13} />,      label: t('topbar.permModeAutoEdit'), desc: t('topbar.permModeAutoEditDesc') },
    { id: 'yolo',      icon: <Zap size={13} />,         label: t('topbar.permModeYolo'),     desc: t('topbar.permModeYoloDesc') },
  ];
  const current = items.find((it) => it.id === mode) || items[0];

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="h-7 px-2 text-[11px] rounded-md flex items-center gap-1 text-[color:var(--color-ink-500)] hover:text-[color:var(--color-duck-600)] hover:bg-[color:var(--color-line-soft)] transition-colors"
        title={t('topbar.permModeTitle')}
      >
        {current.icon}
        <span className="font-medium">{current.label}</span>
        <ChevronUp size={10} className={`transition-transform ${open ? '' : 'rotate-180'}`} />
      </button>
      {open && (
        <div
          className="absolute left-0 bottom-[calc(100%+4px)] z-50 w-72 rounded-lg border bg-[color:var(--color-surface)] shadow-lg overflow-hidden"
          style={{ borderColor: 'var(--color-line-soft)' }}
        >
          {items.map((it) => {
            const active = it.id === mode;
            return (
              <button
                key={it.id}
                type="button"
                onClick={() => { onChange(it.id); setOpen(false); }}
                className="w-full text-left px-3 py-2.5 flex items-start gap-2 hover:bg-[color:var(--color-line-soft)] transition-colors"
              >
                <span className="mt-0.5 text-[color:var(--color-ink-500)]">{it.icon}</span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px] font-medium text-[color:var(--color-ink-900)]">{it.label}</span>
                  <span className="block text-[11px] text-[color:var(--color-ink-500)] leading-snug mt-0.5">{it.desc}</span>
                </span>
                {active && <Check size={14} className="mt-1 text-[color:var(--color-duck-600)]" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
