import { useMemo, useState } from 'react';
import { X, Users, Check } from 'lucide-react';
import type { Employee, Role, Team } from '../engine/types';
import { Avatar } from './Avatar';
import { useT } from '../i18n';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface TeamMembersDialogProps {
  team: Team;
  employees: Employee[];
  roles: Role[];
  onSave: (next: { added: string[]; removed: string[] }) => void;
  onClose: () => void;
}

export function TeamMembersDialog({
  team,
  employees,
  roles,
  onSave,
  onClose,
}: TeamMembersDialogProps) {
  const t = useT();
  useEscapeKey(onClose);
  const initialSelected = useMemo(
    () => new Set(employees.filter((e) => e.teamId === team.id).map((e) => e.id)),
    [employees, team.id],
  );
  const [selected, setSelected] = useState<Set<string>>(initialSelected);
  const [keyword, setKeyword] = useState('');

  const roleById = useMemo(() => {
    const m = new Map<string, Role>();
    for (const r of roles) m.set(r.id, r);
    return m;
  }, [roles]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return employees;
    return employees.filter((e) => {
      if (e.name.toLowerCase().includes(kw)) return true;
      const r = roleById.get(e.roleId);
      return r ? r.name.toLowerCase().includes(kw) : false;
    });
  }, [employees, keyword, roleById]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(filtered.map((e) => e.id)));
  const clearAll = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const e of filtered) next.delete(e.id);
      return next;
    });
  };

  const handleSave = () => {
    const added: string[] = [];
    const removed: string[] = [];
    for (const id of selected) if (!initialSelected.has(id)) added.push(id);
    for (const id of initialSelected) if (!selected.has(id)) removed.push(id);
    onSave({ added, removed });
  };

  const dirtyCount =
    [...selected].filter((id) => !initialSelected.has(id)).length +
    [...initialSelected].filter((id) => !selected.has(id)).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-scale-in w-full max-w-[460px] max-h-[80vh] flex flex-col rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2 min-w-0">
            <Users size={16} className="text-[color:var(--color-duck-500)] shrink-0" />
            <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)] truncate">
              管理「{team.name}」成员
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

        <div className="px-6 pt-4 pb-3 space-y-3 shrink-0">
          <input
            type="text"
            className="duck-input"
            placeholder="搜索员工名 / 角色名"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <div className="flex items-center justify-between text-[11px] text-[color:var(--color-ink-500)]">
            <span>
              已选 <span className="font-semibold text-[color:var(--color-ink-900)]">{selected.size}</span> / 共{' '}
              {employees.length}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={selectAll}
                className="px-2 py-0.5 rounded hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-700)]"
              >
                全选
              </button>
              <button
                type="button"
                onClick={clearAll}
                className="px-2 py-0.5 rounded hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-700)]"
              >
                全不选
              </button>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-3 pb-3">
          {filtered.length === 0 ? (
            <div className="px-3 py-12 text-center text-[12px] text-[color:var(--color-ink-300)]">
              没有匹配的员工
            </div>
          ) : (
            filtered.map((emp) => {
              const role = roleById.get(emp.roleId);
              const isOn = selected.has(emp.id);
              const inOther = !!emp.teamId && emp.teamId !== team.id;
              return (
                <button
                  key={emp.id}
                  type="button"
                  onClick={() => toggle(emp.id)}
                  className={`w-full flex items-center gap-3 px-3 h-14 rounded-[14px] mb-0.5 text-left transition-colors ${
                    isOn ? 'bg-[color:var(--color-duck-50)]' : 'hover:bg-[color:var(--color-line-soft)]'
                  }`}
                >
                  <span
                    className={`shrink-0 w-4 h-4 rounded-[8px] flex items-center justify-center border ${
                      isOn
                        ? 'bg-[color:var(--color-duck-500)] border-[color:var(--color-duck-500)]'
                        : 'bg-[color:var(--color-surface)] border-[color:var(--color-line)]'
                    }`}
                  >
                    {isOn && <Check size={12} className="text-white" strokeWidth={3} />}
                  </span>
                  <Avatar src={emp.avatar} size={32} bgClassName="bg-[color:var(--color-surface)]" />
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] truncate text-[color:var(--color-ink-900)]">
                      {emp.name}
                    </div>
                    <div className="text-[11px] text-[color:var(--color-ink-300)] truncate">
                      {role?.name || t('teamMembers.unknownRole')}
                      {inOther && (
                        <span className="ml-1 text-[color:var(--color-warn)]">· 其他团队</span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={handleSave}
            disabled={dirtyCount === 0}
            className="duck-btn-primary flex-1 h-10 text-[13px] disabled:opacity-50"
          >
            {dirtyCount === 0 ? t('teamMembers.save') : t('teamMembers.saveCount', dirtyCount)}
          </button>
          <button type="button" onClick={onClose} className="duck-btn-ghost h-10 text-[13px]">
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
