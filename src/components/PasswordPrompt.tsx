/**
 * 安全密码输入弹窗 —— 在执行敏感操作前弹出
 *
 * 用 App.tsx 顶层的 requestPassword 回调驱动：
 *   const ok = await requestPassword(reason)
 *   if (!ok) return  // 用户取消 / 输错太多次
 */

import { useState } from 'react';
import { Lock, X, AlertCircle } from 'lucide-react';
import type { DuckSettings } from '../engine/types';
import { verifyPassword } from '../engine/security';
import { useT } from '../i18n';

interface PasswordPromptProps {
  settings: DuckSettings;
  /** 这次操作想做什么（显示给用户） */
  reason: string;
  onCancel: () => void;
  onSuccess: () => void;
}

export function PasswordPrompt({ settings, reason, onCancel, onSuccess }: PasswordPromptProps) {
  const t = useT();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifying) return;
    if (!password.trim()) {
      setError(t('passwordPrompt.enterPassword'));
      return;
    }
    setVerifying(true);
    setError(null);
    try {
      const ok = await verifyPassword(settings, password);
      if (ok) {
        onSuccess();
      } else {
        setError(t('passwordPrompt.wrongPassword'));
        setPassword('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('passwordPromptExtra.verifyFailed'));
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 animate-fade-in"
      onClick={onCancel}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="animate-scale-in w-full max-w-[400px] rounded-[18px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2">
            <Lock size={14} className="text-[color:var(--color-duck-700)]" />
            <h2 className="text-[14px] font-semibold text-[color:var(--color-ink-900)]">
              {t('passwordPromptExtra.title')}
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

        <div className="px-5 py-4 space-y-3">
          <div className="text-[12px] text-[color:var(--color-ink-500)] leading-[1.6]">
            {t('passwordPromptExtra.actionPrefix')}<span className="font-medium text-[color:var(--color-ink-900)]">{reason}</span>
            <br />
            {t('passwordPromptExtra.actionSuffix')}
          </div>
          <input
            type="password"
            className="duck-input"
            placeholder={t('passwordPromptExtra.placeholder')}
            value={password}
            autoFocus
            onChange={(e) => setPassword(e.target.value)}
            disabled={verifying}
          />
          {error && (
            <div className="flex items-center gap-1.5 text-[11px] text-[color:var(--color-danger)]">
              <AlertCircle size={12} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}
          <div className="text-[11px] text-[color:var(--color-ink-300)] leading-[1.55]">
            {t('passwordPromptExtra.cooldownNote')}
          </div>
        </div>

        <div className="flex gap-2 px-5 py-3 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="submit"
            disabled={!password.trim() || verifying}
            className="duck-btn-primary flex-1 h-9 text-[12px] disabled:opacity-50"
          >
            {verifying ? t('passwordPromptExtra.verifying') : t('common.confirm')}
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={verifying}
            className="duck-btn-ghost h-9 text-[12px]"
          >
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}
