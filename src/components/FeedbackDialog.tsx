import { useState } from 'react';
import { X, Send, Loader2 } from 'lucide-react';
import { useT } from '../i18n';
import { track, flushTelemetry } from '../engine/telemetry';
import { showToast } from '../engine/toast';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface FeedbackDialogProps {
  open: boolean;
  onClose: () => void;
}

const MAX_TEXT = 2000;
const MAX_CONTACT = 80;

export function FeedbackDialog({ open, onClose }: FeedbackDialogProps) {
  const t = useT();
  useEscapeKey(onClose, open);
  const [text, setText] = useState('');
  const [contact, setContact] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const reset = () => {
    setText('');
    setContact('');
    setSubmitting(false);
  };

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      track('feedback_sent', {
        text: trimmed,
        contact: contact.trim() || '',
      });
      await flushTelemetry();
      showToast({
        kind: 'success',
        title: t('feedbackDialogExtra.successTitle'),
        description: t('feedbackDialogExtra.successDesc'),
      });
      reset();
      onClose();
    } catch (err) {
      showToast({
        kind: 'error',
        title: t('feedbackDialogExtra.errorTitle'),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const charCount = text.length;
  const overLimit = charCount > MAX_TEXT;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 animate-fade-in"
    >
      <div
        className="animate-scale-in w-full max-w-[520px] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden flex flex-col max-h-[86vh]"
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div>
            <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
              {t('feedbackDialog.title')}
            </h2>
            <p className="mt-0.5 text-[11px] text-[color:var(--color-ink-300)]">
              {t('feedbackDialog.subtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2">
            {t('feedbackDialog.label')}<span className="text-[color:var(--color-danger)] ml-0.5">*</span>
          </label>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            autoFocus
            placeholder={t('feedbackDialog.placeholder')}
            className="duck-input min-h-[180px] resize-y leading-[1.6]"
          />
          <div className={`mt-1 text-[11px] text-right ${overLimit ? 'text-[color:var(--color-danger)]' : 'text-[color:var(--color-ink-300)]'}`}>
            {charCount} / {MAX_TEXT}
          </div>

          <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2 mt-4">
            {t('feedbackDialog.contactLabel')}
          </label>
          <input
            type="text"
            value={contact}
            onChange={(e) => setContact(e.target.value.slice(0, MAX_CONTACT))}
            placeholder={t('feedbackDialog.contactPlaceholder')}
            className="duck-input"
          />
          <p className="mt-1.5 text-[11px] text-[color:var(--color-ink-300)] leading-[1.6]">
            {t('feedbackDialog.contactNote')}
          </p>

          <div className="mt-4 rounded-[10px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] px-3 py-2.5">
            <div className="text-[11px] text-[color:var(--color-ink-500)] leading-[1.7]">
              {t('feedbackDialog.privacyNote')}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={submit}
            disabled={!text.trim() || overLimit || submitting}
            className="duck-btn-primary h-10 text-[13px] px-4 disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                {t('feedbackDialog.sending')}
              </>
            ) : (
              <>
                <Send size={14} />
                {t('feedbackDialog.send')}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
