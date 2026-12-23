/**
 * 设置安全密码前的二次确认对话框
 */

import { AlertTriangle, Lock, X } from 'lucide-react';
import { useT } from '../i18n';

interface SecurityConfirmDialogProps {
  passwordLength: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export function SecurityConfirmDialog({
  passwordLength,
  onConfirm,
  onCancel,
}: SecurityConfirmDialogProps) {
  const t = useT();
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 animate-fade-in"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-scale-in w-full max-w-[440px] rounded-[18px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2">
            <AlertTriangle size={15} className="text-[color:var(--color-warn,#f59e0b)]" />
            <h2 className="text-[14px] font-semibold text-[color:var(--color-ink-900)]">
              {t('securityConfirm.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
          >
            <X size={14} />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          <div className="text-[12px] text-[color:var(--color-ink-700)] leading-[1.65]">
            {t('securityConfirm.desc', String(passwordLength))}
          </div>

          <div className="rounded-[14px] border border-[color:var(--color-danger)]/30 bg-[color:var(--color-danger)]/5 px-3.5 py-3">
            <div className="text-[12px] font-semibold text-[color:var(--color-danger)] mb-1 flex items-center gap-1.5">
              {t('securityConfirm.item1Title')}
            </div>
            <div className="text-[11px] text-[color:var(--color-ink-700)] leading-[1.6]">
              {t('securityConfirm.item1Desc')}
            </div>
          </div>

          <div className="rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] px-3.5 py-3">
            <div className="text-[12px] font-semibold text-[color:var(--color-ink-900)] mb-1.5 flex items-center gap-1.5">
              <Lock size={11} className="text-[color:var(--color-duck-700)]" />
              {t('securityConfirm.item2Title')}
            </div>
            <div className="text-[11px] text-[color:var(--color-ink-700)] leading-[1.7] space-y-0.5 ml-1 whitespace-pre-line">
              {t('securityConfirm.item2List')}
            </div>
            <div className="text-[11px] text-[color:var(--color-ink-300)] mt-2 leading-[1.5]">
              {t('securityConfirm.item2Note')}
            </div>
          </div>

          <div className="rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-surface)] px-3.5 py-3">
            <div className="text-[12px] font-semibold text-[color:var(--color-ink-900)] mb-1">
              {t('securityConfirm.item3Title')}
            </div>
            <div className="text-[11px] text-[color:var(--color-ink-500)] leading-[1.6]">
              {t('securityConfirm.item3Desc')}
            </div>
          </div>
        </div>

        <div className="flex gap-2 px-5 py-3 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={onConfirm}
            className="duck-btn-primary flex-1 h-9 text-[12px]"
          >
            {t('securityConfirm.confirmBtn')}
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="duck-btn-ghost h-9 text-[12px] px-3"
          >
            {t('securityConfirm.cancelBtn')}
          </button>
        </div>
      </div>
    </div>
  );
}
