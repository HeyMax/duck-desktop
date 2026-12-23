import { useSyncExternalStore } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';
import { getToasts, subscribeToasts, dismissToast } from '../engine/toast';
import type { ToastKind } from '../engine/toast';

function iconFor(kind: ToastKind) {
  if (kind === 'success') return <CheckCircle2 size={16} className="text-[color:var(--color-success)]" />;
  if (kind === 'error') return <AlertCircle size={16} className="text-[color:var(--color-danger)]" />;
  return <Info size={16} className="text-[color:var(--color-duck-600)]" />;
}

function colorFor(kind: ToastKind) {
  if (kind === 'success') return 'border-[color:var(--color-success)]/30 bg-[color:var(--color-success)]/5';
  if (kind === 'error') return 'border-[color:var(--color-danger)]/30 bg-[color:var(--color-danger)]/5';
  return 'border-[color:var(--color-duck-500)]/30 bg-[color:var(--color-duck-50)]';
}

export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-6 right-6 z-[1000] flex flex-col gap-2.5 max-w-[360px] pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto animate-fade-up rounded-[14px] border ${colorFor(t.kind)} bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] px-4 py-3 flex items-start gap-3`}
        >
          <div className="shrink-0 mt-0.5">{iconFor(t.kind)}</div>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold text-[color:var(--color-ink-900)]">
              {t.title}
            </div>
            {t.description && (
              <div className="text-[11px] text-[color:var(--color-ink-500)] mt-1 leading-[1.5] break-all">
                {t.description}
              </div>
            )}
            {t.action && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await t.action!.onClick();
                  } finally {
                    dismissToast(t.id);
                  }
                }}
                className="mt-2 text-[11px] font-medium text-[color:var(--color-duck-700)] hover:text-[color:var(--color-duck-900)] underline underline-offset-2"
              >
                {t.action.label}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            className="shrink-0 p-0.5 rounded text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
