import { useState, useEffect, useRef } from 'react';
import { X, LogIn, UserPlus, AlertCircle, Mail, Loader2 } from 'lucide-react';
import type { Account } from '../engine/types';
import { registerAccount, loginAccount, sendVerificationCode } from '../engine/auth';
import { useT } from '../i18n';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface AuthDialogProps {
  defaultTab?: 'login' | 'register';
  onSuccess: (account: Account) => void;
  onClose: () => void;
}

export function AuthDialog({ defaultTab = 'login', onSuccess, onClose }: AuthDialogProps) {
  const t = useT();
  useEscapeKey(onClose);
  const [tab, setTab] = useState<'login' | 'register'>(defaultTab);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => { if (countdownRef.current) clearInterval(countdownRef.current); };
  }, []);

  const startCountdown = () => {
    setCountdown(60);
    if (countdownRef.current) clearInterval(countdownRef.current);
    countdownRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(countdownRef.current!);
          countdownRef.current = null;
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const handleSendCode = async () => {
    if (!email.trim() || !email.includes('@')) {
      setError(t('auth.invalidEmail'));
      return;
    }
    setError(null);
    setSendingCode(true);
    try {
      await sendVerificationCode(email);
      setCodeSent(true);
      startCountdown();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.sendCodeFailed'));
    } finally {
      setSendingCode(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const acc =
        tab === 'register'
          ? await registerAccount({ name, email, password, code })
          : await loginAccount(email, password);
      onSuccess(acc);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.failed'));
    } finally {
      setBusy(false);
    }
  };

  const switchTab = (next: 'login' | 'register') => {
    setTab(next);
    setError(null);
    setCode('');
    setCodeSent(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-scale-in w-full max-w-[420px] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-1 p-1 rounded-[10px] bg-[color:var(--color-line-soft)]">
            <TabBtn active={tab === 'login'} onClick={() => switchTab('login')}>
              <LogIn size={12} />
              {t('auth.login')}
            </TabBtn>
            <TabBtn active={tab === 'register'} onClick={() => switchTab('register')}>
              <UserPlus size={12} />
              {t('auth.register')}
            </TabBtn>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={submit} className="px-6 py-5">
          <div className="mb-4 text-[12px] text-[color:var(--color-ink-300)] leading-[1.7]">
            {tab === 'register' ? t('auth.registerDesc') : t('auth.loginDesc')}
          </div>

          {/* Email */}
          <div className="mb-3">
            <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
              {t('auth.emailLabel')}
            </label>
            {tab === 'register' ? (
              <div className="flex gap-2">
                <input
                  type="email"
                  className="duck-input flex-1"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  disabled={codeSent}
                  autoFocus
                  required
                />
                <button
                  type="button"
                  onClick={handleSendCode}
                  disabled={sendingCode || countdown > 0 || !email.trim()}
                  className="duck-btn-ghost h-10 text-[12px] px-3 shrink-0 disabled:opacity-50"
                >
                  {sendingCode ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : countdown > 0 ? (
                    `${countdown}s`
                  ) : codeSent ? (
                    t('auth.resend')
                  ) : (
                    <>
                      <Mail size={13} />
                      {t('auth.sendCode')}
                    </>
                  )}
                </button>
              </div>
            ) : (
              <input
                type="email"
                className="duck-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoFocus
                required
              />
            )}
          </div>

          {/* Verification code (register only, after code sent) */}
          {tab === 'register' && codeSent && (
            <div className="mb-3 animate-fade-up">
              <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
                {t('auth.codeLabel')}
              </label>
              <input
                type="text"
                className="duck-input text-center text-[20px] font-mono tracking-[6px]"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                maxLength={6}
                inputMode="numeric"
                autoFocus
                required
              />
              <p className="mt-1 text-[11px] text-[color:var(--color-ink-300)]">
                {t('auth.codeHint')}
              </p>
            </div>
          )}

          {/* Nickname (register only) */}
          {tab === 'register' && codeSent && (
            <div className="mb-3 animate-fade-up">
              <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
                {t('auth.nicknameLabel')}
              </label>
              <input
                type="text"
                className="duck-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('auth.nicknamePlaceholder')}
                required
              />
            </div>
          )}

          {/* Password */}
          {(tab === 'login' || (tab === 'register' && codeSent)) && (
            <div className="mb-4 animate-fade-up">
              <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
                {t('auth.passwordLabel')}
              </label>
              <input
                type="password"
                className="duck-input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={tab === 'register' ? t('auth.minLength') : t('auth.yourPassword')}
                required
              />
            </div>
          )}

          {error && (
            <div className="mb-3 rounded-[10px] border border-[color:var(--color-danger)]/30 bg-[color:var(--color-danger)]/5 px-3 py-2 flex items-start gap-2">
              <AlertCircle size={13} className="text-[color:var(--color-danger)] shrink-0 mt-0.5" />
              <div className="text-[12px] text-[color:var(--color-ink-700)]">{error}</div>
            </div>
          )}

          {/* Submit: login always shows; register only after code sent */}
          {(tab === 'login' || codeSent) && (
            <button
              type="submit"
              disabled={busy || (tab === 'register' && code.length !== 6)}
              className="duck-btn-primary w-full h-11 text-[13px] disabled:opacity-50"
            >
              {busy ? t('settings.processing') : tab === 'register' ? t('auth.register') : t('auth.login')}
            </button>
          )}
        </form>
      </div>
    </div>
  );
}

function TabBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1.5 px-3.5 h-7 rounded-lg text-[12px] transition-all ${
        active
          ? 'bg-[color:var(--color-surface)] text-[color:var(--color-ink-900)] font-semibold shadow-[var(--shadow-card)]'
          : 'text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)]'
      }`}
    >
      {children}
    </button>
  );
}
