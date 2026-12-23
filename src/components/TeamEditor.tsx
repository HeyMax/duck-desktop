import { useState } from 'react';
import { X, Users } from 'lucide-react';
import type { Team } from '../engine/types';
import { useT } from '../i18n';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface TeamEditorProps {
  /** 传入已有 team = 编辑模式；null = 新建模式 */
  team: Team | null;
  onSave: (draft: { id?: string; name: string; note?: string }) => void;
  onClose: () => void;
}

export function TeamEditor({ team, onSave, onClose }: TeamEditorProps) {
  const t = useT();
  useEscapeKey(onClose);
  const [name, setName] = useState(team?.name || '');
  const [note, setNote] = useState(team?.note || '');
  const isEdit = !!team;

  const handleSave = () => {
    if (!name.trim()) return;
    onSave({
      id: team?.id,
      name: name.trim(),
      note: note.trim() || undefined,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in"
    >
      <div
        className="animate-scale-in w-full max-w-[420px] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2">
            <Users size={16} className="text-[color:var(--color-duck-500)]" />
            <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
              {isEdit ? t('teamEditor.editTitle') : t('teamEditor.createTitle')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4">
          <div>
            <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
              {t('teamEditor.nameLabel')}
            </label>
            <input
              type="text"
              className="duck-input"
              placeholder={t('teamEditor.namePlaceholder')}
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && name.trim()) handleSave();
              }}
            />
          </div>
          <div>
            <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
              {t('teamEditor.noteLabel')}
            </label>
            <textarea
              className="duck-textarea"
              rows={3}
              placeholder={t('teamEditor.notePlaceholder')}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>

        <div className="flex gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={handleSave}
            disabled={!name.trim()}
            className="duck-btn-primary flex-1 h-10 text-[13px] disabled:opacity-50"
          >
            {isEdit ? t('common.save') : t('teamEditor.create')}
          </button>
          <button type="button" onClick={onClose} className="duck-btn-ghost h-10 text-[13px]">
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
