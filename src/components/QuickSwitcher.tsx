import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, ArrowDown, ArrowUp, CornerDownLeft, Users, Plus } from 'lucide-react';
import type { Role, Employee } from '../engine/types';
import { Avatar } from './Avatar';
import { useT } from '../i18n';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface QuickSwitcherProps {
  employees: Employee[];
  roles: Role[];
  onSelectEmployee: (id: string) => void;
  /** 选中一个角色后打开角色库的招聘流程 */
  onHireFromRole: (roleId: string) => void;
  onClose: () => void;
}

interface Item {
  kind: 'employee' | 'role';
  id: string;
  name: string;
  avatar: string;
  subtitle: string;
}

export function QuickSwitcher({
  employees,
  roles,
  onSelectEmployee,
  onHireFromRole,
  onClose,
}: QuickSwitcherProps) {
  const t = useT();
  useEscapeKey(onClose);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // 自动 focus 输入框
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const items = useMemo<Item[]>(() => {
    const roleById = new Map(roles.map((r) => [r.id, r]));
    const empItems: Item[] = employees.map((e) => ({
      kind: 'employee',
      id: e.id,
      name: e.name,
      avatar: e.avatar,
      subtitle: roleById.get(e.roleId)?.name || t('quickSwitcher.employee'),
    }));
    const roleItems: Item[] = roles.map((r) => ({
      kind: 'role',
      id: r.id,
      name: r.name,
      avatar: r.icon,
      subtitle: r.description || t('quickSwitcher.hireFromRole'),
    }));

    const all = [...empItems, ...roleItems];
    if (!query.trim()) return all;

    const q = query.trim().toLowerCase();
    return all.filter(
      (it) => it.name.toLowerCase().includes(q) || it.subtitle.toLowerCase().includes(q)
    );
  }, [employees, roles, query]);

  // query 变化时重置选中
  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  // 选中项滚动到可视区
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const active = list.querySelector(`[data-idx="${activeIdx}"]`) as HTMLElement | null;
    if (active) {
      active.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIdx]);

  const select = (idx: number) => {
    const item = items[idx];
    if (!item) return;
    if (item.kind === 'employee') {
      onSelectEmployee(item.id);
    } else {
      onHireFromRole(item.id);
    }
    onClose();
  };

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((p) => Math.min(items.length - 1, p + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((p) => Math.max(0, p - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      select(activeIdx);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/30 animate-fade-in pt-[15vh]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-scale-in w-full max-w-[560px] rounded-[18px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden flex flex-col"
      >
        {/* 搜索框 */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[color:var(--color-line)]">
          <Search size={16} className="text-[color:var(--color-ink-300)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKey}
            placeholder="搜索员工 / 角色，回车切换或招聘..."
            className="flex-1 bg-transparent outline-none text-[14px] text-[color:var(--color-ink-900)] placeholder-[color:var(--color-ink-300)]"
          />
          <kbd className="px-1.5 py-0.5 rounded text-[11px] text-[color:var(--color-ink-300)] bg-[color:var(--color-line-soft)] border border-[color:var(--color-line)]">
            Esc
          </kbd>
        </div>

        {/* 列表 */}
        <div ref={listRef} className="max-h-[400px] overflow-y-auto py-2">
          {items.length === 0 && (
            <div className="px-4 py-8 text-center text-[12px] text-[color:var(--color-ink-300)]">
              没找到匹配的员工或角色
            </div>
          )}
          {items.map((item, idx) => {
            const active = idx === activeIdx;
            return (
              <div
                key={`${item.kind}-${item.id}`}
                data-idx={idx}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => select(idx)}
                className={`mx-2 px-3 py-2 rounded-[10px] flex items-center gap-3 cursor-pointer transition-colors ${
                  active ? 'bg-[color:var(--color-duck-50)]' : 'hover:bg-[color:var(--color-line-soft)]'
                }`}
              >
                <Avatar src={item.avatar} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-medium text-[color:var(--color-ink-900)] truncate">
                      {item.name}
                    </span>
                    {item.kind === 'role' && (
                      <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[color:var(--color-duck-50)] text-[color:var(--color-duck-700)] border border-[color:var(--color-duck-200)]">
                        角色
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[color:var(--color-ink-300)] truncate">
                    {item.subtitle}
                  </div>
                </div>
                {active && (
                  <div className="text-[11px] text-[color:var(--color-ink-300)] flex items-center gap-1">
                    {item.kind === 'employee' ? (
                      <>
                        切换
                        <CornerDownLeft size={10} />
                      </>
                    ) : (
                      <>
                        招聘
                        <Plus size={10} />
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* 底部 hint */}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)] text-[11px] text-[color:var(--color-ink-300)]">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <Users size={11} />
              员工 {employees.length} · 角色 {roles.length}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <ArrowUp size={10} />
              <ArrowDown size={10} />
              选择
            </span>
            <span className="flex items-center gap-1">
              <CornerDownLeft size={10} />
              确认
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
