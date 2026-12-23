import { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { X, Star, Trash2, Upload, RotateCcw } from 'lucide-react';
import type { Employee, EmployeeLevel, Role } from '../engine/types';
import { LEVEL_LABELS } from '../engine/types';
import { Avatar, isImageData } from './Avatar';
import { readImageFileAsCompressedDataUrl, IMAGE_ACCEPT_ATTR } from '../engine/image';
import { useT } from '../i18n';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface EmployeeEditorProps {
  employee: Employee;
  role: Role;
  onSave: (employee: Employee) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

const LEVELS: EmployeeLevel[] = [1, 2, 3, 4, 5];

export function EmployeeEditor({ employee, role, onSave, onDelete, onClose }: EmployeeEditorProps) {
  const t = useT();
  useEscapeKey(onClose);
  const [draft, setDraft] = useState<Employee>({ ...employee, level: employee.level || 1 });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleSave = () => {
    onSave({ ...draft, updatedAt: new Date().toISOString() });
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      const dataUrl = await readImageFileAsCompressedDataUrl(file);
      setDraft((p) => ({ ...p, avatar: dataUrl }));
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : t('editor.imageError'));
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const resetAvatar = () => {
    setDraft((p) => ({ ...p, avatar: role.icon }));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in"
    >
      <div
        className="animate-scale-in w-full max-w-[480px] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] max-h-[85vh] overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-3 min-w-0">
            <Avatar src={draft.avatar} size={40} />
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)] truncate">
                员工设置
              </h2>
              <div className="text-[11px] text-[color:var(--color-ink-300)] truncate">
                {role.name}
              </div>
            </div>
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
          {/* 名字 */}
          <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
            名字
          </label>
          <input
            type="text"
            className="duck-input"
            value={draft.name}
            onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
            placeholder="员工的名字"
          />

          {/* 头像 */}
          <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2 mt-4">
            头像
          </label>
          <div className="flex items-center gap-4">
            <Avatar
              src={draft.avatar}
              size={64}
              ringClassName="ring-2 ring-[color:var(--color-line)]"
            />
            <div className="flex-1 flex flex-col gap-2">
              <input
                ref={fileRef}
                type="file"
                accept={IMAGE_ACCEPT_ATTR}
                className="hidden"
                onChange={handleUpload}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="duck-btn-ghost h-9 text-[12px] justify-start px-3"
              >
                <Upload size={13} />
                上传头像图片
              </button>
              {isImageData(draft.avatar) && (
                <button
                  type="button"
                  onClick={resetAvatar}
                  className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)] flex items-center gap-1 px-3"
                >
                  <RotateCcw size={11} />
                  清除，恢复角色头像
                </button>
              )}
              {uploadError && (
                <div className="text-[11px] text-[color:var(--color-danger)]">{uploadError}</div>
              )}
            </div>
          </div>
          <p className="mt-2 text-[11px] text-[color:var(--color-ink-300)]">
            建议方形图片，会自动压缩到 256×256 圆形显示
          </p>

          {/* 职级 */}
          <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2 mt-4">
            职级
            <span className="text-[color:var(--color-ink-300)] font-normal ml-1.5">
              （好用就升，刚招的或不顺手就降）
            </span>
          </label>
          <div className="grid grid-cols-5 gap-2">
            {LEVELS.map((lv) => {
              const active = draft.level === lv;
              return (
                <motion.button
                  key={lv}
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, level: lv }))}
                  whileTap={{ scale: 0.92 }}
                  animate={active ? { scale: 1.04 } : { scale: 1 }}
                  transition={{ type: 'spring', stiffness: 500, damping: 22 }}
                  className={`flex flex-col items-center gap-1 py-2.5 rounded-[10px] ${
                    active
                      ? 'bg-[color:var(--color-duck-50)] ring-2 ring-[color:var(--color-duck-500)]'
                      : 'bg-[color:var(--color-canvas)] hover:bg-[color:var(--color-line-soft)]'
                  }`}
                >
                  <div className="flex">
                    {Array.from({ length: lv }).map((_, i) => (
                      <Star
                        key={i}
                        size={11}
                        className="text-[color:var(--color-duck-500)] fill-[color:var(--color-duck-500)]"
                      />
                    ))}
                  </div>
                  <div
                    className={`text-[11px] ${
                      active
                        ? 'font-semibold text-[color:var(--color-ink-900)]'
                        : 'text-[color:var(--color-ink-300)]'
                    }`}
                  >
                    {LEVEL_LABELS[lv]}
                  </div>
                </motion.button>
              );
            })}
          </div>

          {/* 备注 */}
          <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5 mt-4">
            备注
            <span className="text-[color:var(--color-ink-300)] font-normal ml-1.5">
              （他自己也知道，可以写"专门负责 X 项目"之类）
            </span>
          </label>
          <textarea
            className="duck-textarea"
            rows={3}
            value={draft.note || ''}
            onChange={(e) => setDraft((p) => ({ ...p, note: e.target.value }))}
            placeholder="比如：专门处理前端 React 项目；只回中文；对接 X 客户"
          />

          {/* 危险区 */}
          <div className="mt-6 pt-4 border-t border-[color:var(--color-line)]">
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="text-[12px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] transition-colors flex items-center gap-1.5"
              >
                <Trash2 size={12} />
                解雇这个员工
              </button>
            ) : (
              <div className="flex items-center justify-between rounded-[10px] bg-[color:var(--color-danger)]/5 border border-[color:var(--color-danger)]/30 px-3 py-2.5">
                <div className="text-[12px] text-[color:var(--color-ink-700)]">
                  确认解雇？聊天历史会一起删
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="text-[11px] px-2 py-1 rounded text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-surface)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(employee.id)}
                    className="text-[11px] px-2 py-1 rounded text-white bg-[color:var(--color-danger)]"
                  >
                    确认
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button type="button" onClick={handleSave} className="duck-btn-primary flex-1 h-10 text-[13px]">
            保存
          </button>
          <button type="button" onClick={onClose} className="duck-btn-ghost h-10 text-[13px]">
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
