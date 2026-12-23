import { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Trash2,
  Star,
  ChevronRight,
  Users,
  Layers,
  List,
  Boxes,
  LayoutGrid,
  Minus,
  MessageSquare,
  Plus,
  X,
  FileText,
  Settings as SettingsIcon,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import type { Role, Employee, Team, Conversation } from '../engine/types';
import { LEVEL_LABELS } from '../engine/types';
import { Avatar } from './Avatar';
import { useT } from '../i18n';

export type GroupMode = 'none' | 'team' | 'level';

interface SidebarProps {
  employees: Employee[];
  roles: Role[];
  teams: Team[];
  activeEmployeeId: string | null;
  groupMode: GroupMode;
  onGroupModeChange: (mode: GroupMode) => void;
  onSelectEmployee: (id: string) => void;
  onCreateEmployee: () => void;
  onDeleteEmployee: (id: string) => void;
  onCreateTeam: () => void;
  onEditTeam: (team: Team) => void;
  onDeleteTeam: (id: string) => void;
  onManageTeamMembers: (team: Team) => void;
  /** 二级对话：当前 active 员工的会话列表 + 活跃会话 + 操作 */
  conversations: Conversation[];
  activeConversationId: string;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (id: string) => void;
  /** 拖拽：员工移动到目标 index（groupMode='none' 下排序）或目标 teamId（'team' 下加入团队） */
  onMoveEmployee: (payload: {
    employeeId: string;
    targetIndex?: number;
    targetTeamId?: string | null;
  }) => void;
}

export function Sidebar({
  employees,
  roles,
  teams,
  activeEmployeeId,
  groupMode,
  onGroupModeChange,
  onSelectEmployee,
  onCreateEmployee,
  onDeleteEmployee,
  onCreateTeam,
  onEditTeam,
  onDeleteTeam,
  onManageTeamMembers,
  conversations,
  activeConversationId,
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  onMoveEmployee,
}: SidebarProps) {
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [pendingTeamDelete, setPendingTeamDelete] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragGhostPos, setDragGhostPos] = useState<{ x: number; y: number } | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ type: 'index'; idx: number; teamId: string | null } | { type: 'team'; teamId: string | null } | null>(null);
  const t = useT();
  const [expandedTeams, setExpandedTeams] = useState<Set<string>>(
    () => new Set(['__ungrouped__', 'level-5', 'level-4', 'level-3', 'level-2', 'level-1']),
  );

  // 切模式时保证未分组始终展开
  useEffect(() => {
    setExpandedTeams((prev) => {
      const next = new Set(prev);
      next.add('__ungrouped__');
      for (const t of teams) next.add(t.id);
      return next;
    });
  }, [teams]);

  const roleById = useMemo(() => {
    const m = new Map<string, Role>();
    for (const r of roles) m.set(r.id, r);
    return m;
  }, [roles]);

  // 按 sortIndex 排序的扁平员工列表（用于 none 模式和 team 模式的分组）
  const sortedEmployees = useMemo(() => {
    return employees.slice().sort((a, b) => {
      const ai = a.sortIndex ?? 1e9;
      const bi = b.sortIndex ?? 1e9;
      if (ai !== bi) return ai - bi;
      return a.createdAt > b.createdAt ? 1 : -1;
    });
  }, [employees]);

  // 团队模式下：按 teamId 分组
  const teamBuckets = useMemo(() => {
    if (groupMode !== 'team') return null;
    const map = new Map<string, Employee[]>();
    for (const t of teams) map.set(t.id, []);
    const ungrouped: Employee[] = [];
    for (const e of sortedEmployees) {
      if (e.teamId && map.has(e.teamId)) {
        map.get(e.teamId)!.push(e);
      } else {
        ungrouped.push(e);
      }
    }
    return { map, ungrouped };
  }, [groupMode, teams, sortedEmployees]);

  // 职级模式下：按 level 分组
  const levelBuckets = useMemo(() => {
    if (groupMode !== 'level') return null;
    const levels: (1 | 2 | 3 | 4 | 5)[] = [5, 4, 3, 2, 1];
    return levels
      .map((lv) => ({
        level: lv,
        list: sortedEmployees.filter((e) => (e.level || 1) === lv),
      }))
      .filter((b) => b.list.length > 0);
  }, [groupMode, sortedEmployees]);

  const handleDelete = (e: React.MouseEvent, emp: Employee) => {
    e.stopPropagation();
    if (pendingDelete === emp.id) {
      onDeleteEmployee(emp.id);
      setPendingDelete(null);
    } else {
      setPendingDelete(emp.id);
      setTimeout(() => setPendingDelete((id) => (id === emp.id ? null : id)), 3000);
    }
  };

  const toggleTeam = (id: string) => {
    setExpandedTeams((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // ========== 拖拽 handlers（pointer events 版本） ==========
  // 不用 HTML5 drag-and-drop API：在 macOS wkwebview 里和 framer-motion 配合非常不可靠，
  // dragstart 经常被 motion.div 的 pointer-events 监听吞掉。改用 pointer events 自己实现。

  // 拖动状态用 ref 保存，避免 state 异步导致 pointermove 拿到旧值
  const dragStateRef = useRef<{
    empId: string;
    startX: number;
    startY: number;
    activated: boolean;
  } | null>(null);

  const dropIndicatorRef = useRef<typeof dropIndicator>(null);
  const justDraggedAtRef = useRef<number>(0);
  // 同步 ref，给 pointerup 用
  useEffect(() => {
    dropIndicatorRef.current = dropIndicator;
  }, [dropIndicator]);

  const cleanupDrag = useCallback(() => {
    dragStateRef.current = null;
    setDraggingId(null);
    setDragGhostPos(null);
    setDropIndicator(null);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.body.style.webkitUserSelect = '';
  }, []);

  const handlePointerDown = useCallback((e: React.PointerEvent, emp: Employee) => {
    // 只响应主键
    if (e.button !== 0) return;
    // 解雇按钮等子元素 click 不要触发拖拽
    const target = e.target as HTMLElement;
    if (target.closest('button')) return;
    dragStateRef.current = {
      empId: emp.id,
      startX: e.clientX,
      startY: e.clientY,
      activated: false,
    };
    // 立即禁掉文本选择，避免 5px 阈值之前 selectstart 触发选词
    document.body.style.userSelect = 'none';
    document.body.style.webkitUserSelect = 'none';
  }, []);

  // 全局 pointermove / pointerup —— 只在有 dragState 时绑定
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const ds = dragStateRef.current;
      if (!ds) return;

      // 阈值激活，避免误触
      if (!ds.activated) {
        const dx = e.clientX - ds.startX;
        const dy = e.clientY - ds.startY;
        if (Math.hypot(dx, dy) < 5) return;
        ds.activated = true;
        setDraggingId(ds.empId);
        document.body.style.cursor = 'grabbing';
      }
      // 跟手：每次 move 更新浮层坐标
      setDragGhostPos({ x: e.clientX, y: e.clientY });

      // 找到鼠标下方的元素，沿 DOM 向上找最近的 drop target
      const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      if (!el) {
        setDropIndicator(null);
        return;
      }

      // 1. 先看是不是命中员工卡（用于排序）
      const empCard = el.closest<HTMLElement>('[data-drop-emp]');
      if (empCard) {
        const idx = Number(empCard.getAttribute('data-drop-emp-idx'));
        const teamAttr = empCard.getAttribute('data-drop-emp-team');
        const teamId = teamAttr === '' || teamAttr === null ? null : teamAttr;
        const rect = empCard.getBoundingClientRect();
        const insertBefore = e.clientY - rect.top < rect.height / 2;
        setDropIndicator({
          type: 'index',
          idx: insertBefore ? idx : idx + 1,
          teamId,
        });
        return;
      }

      // 2. 命中团队头 / 空团队 placeholder / 未分组头（用于加入团队）
      const teamZone = el.closest<HTMLElement>('[data-drop-team]');
      if (teamZone) {
        const teamAttr = teamZone.getAttribute('data-drop-team');
        const teamId = teamAttr === '__null__' ? null : teamAttr;
        setDropIndicator({ type: 'team', teamId });
        return;
      }

      setDropIndicator(null);
    };

    const onUp = () => {
      const ds = dragStateRef.current;
      if (!ds) return;
      if (ds.activated) {
        justDraggedAtRef.current = Date.now();
        const indicator = dropIndicatorRef.current;
        if (indicator?.type === 'index') {
          onMoveEmployee({
            employeeId: ds.empId,
            targetIndex: indicator.idx,
            targetTeamId: indicator.teamId,
          });
        } else if (indicator?.type === 'team') {
          onMoveEmployee({
            employeeId: ds.empId,
            targetTeamId: indicator.teamId,
          });
        }
      }
      cleanupDrag();
    };

    const onCancel = () => cleanupDrag();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cleanupDrag();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
    };
  }, [cleanupDrag, onMoveEmployee]);

  // ========== 子组件：员工卡 ==========

  const renderEmployee = (emp: Employee, idx: number, teamId: string | null, indent = false) => {
    const role = roleById.get(emp.roleId);
    const isActive = activeEmployeeId === emp.id;
    const isPending = pendingDelete === emp.id;
    const isDragging = draggingId === emp.id;

    return (
      <div
        key={emp.id}
        data-drop-emp={emp.id}
        data-drop-emp-idx={idx}
        data-drop-emp-team={teamId ?? ''}
        onPointerDown={(e) => handlePointerDown(e, emp)}
        className="select-none"
        style={{ touchAction: 'none', WebkitUserSelect: 'none' }}
      >
        {/* 拖拽插入指示线（上半） */}
        {dropIndicator?.type === 'index' &&
          dropIndicator.teamId === teamId &&
          dropIndicator.idx === idx && (
            <div className="h-0.5 bg-[color:var(--color-duck-500)] rounded-full mx-2 mb-0.5" />
          )}
        <motion.div
          layout
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: isDragging ? 0.4 : 1, y: 0 }}
          exit={{ opacity: 0, x: -12 }}
          transition={{ type: 'spring', stiffness: 420, damping: 32 }}
          whileHover={{ scale: isActive || isDragging ? 1 : 1.015 }}
          whileTap={{ scale: 0.985 }}
          onClick={() => {
            if (Date.now() - justDraggedAtRef.current < 200) return;
            onSelectEmployee(emp.id);
          }}
          className={`group relative flex items-center gap-3 h-14 rounded-[14px] cursor-pointer mb-0.5 ${
            indent ? 'pl-5 pr-3 ml-2' : 'px-3'
          } ${isActive ? 'bg-[color:var(--color-surface)] border border-[color:var(--color-line)]' : 'border border-transparent hover:bg-[color:var(--color-surface)]/60'}`}
        >
          {isActive && (
            <motion.span
              layoutId="employee-active-indicator"
              className="absolute left-0 top-3 bottom-3 w-[2px] rounded-r-full bg-[color:var(--color-duck-500)]"
            />
          )}
          <Avatar
            src={emp.avatar}
            size={36}
            bgClassName="bg-[color:var(--color-surface)]"
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5">
              <div
                className={`text-[13px] truncate ${
                  isActive
                    ? 'font-semibold text-[color:var(--color-ink-900)]'
                    : 'text-[color:var(--color-ink-700)]'
                }`}
              >
                {emp.name}
              </div>
              <LevelStars level={emp.level || 1} />
            </div>
            {role && (
              <div className="text-[11px] text-[color:var(--color-ink-300)] truncate">
                {role.name}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={(e) => handleDelete(e, emp)}
            title={isPending ? t('sidebarExtra.confirmFire') : t('sidebarExtra.fireEmployee')}
            className={`shrink-0 p-1 rounded transition-all ${
              isPending
                ? 'text-white bg-[color:var(--color-danger)] opacity-100'
                : 'text-[color:var(--color-ink-300)] opacity-0 group-hover:opacity-100 hover:bg-[color:var(--color-line)] hover:text-[color:var(--color-ink-700)]'
            }`}
          >
            <Trash2 size={13} />
          </button>
        </motion.div>

        {/* 二级对话：仅在 active 员工下展开，左竖线表达层级 */}
        {isActive && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 0.72, 0.24, 1] }}
            className="overflow-hidden ml-[26px] mb-1 pl-3 flex flex-col gap-0.5 border-l border-[color:var(--color-line-soft)]"
          >
            {conversations.map((c) => {
              const convActive = activeConversationId === c.id;
              return (
                <div
                  key={c.id}
                  onClick={() => onSelectConversation(c.id)}
                  title={c.title}
                  className={`group/conv flex items-center gap-1.5 h-8 px-2.5 rounded-[8px] cursor-pointer transition-colors ${
                    convActive
                      ? 'bg-[color:var(--color-surface)] text-[color:var(--color-ink-900)] font-medium'
                      : 'text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-surface)]/60'
                  }`}
                >
                  <MessageSquare size={12} className="shrink-0 text-[color:var(--color-ink-300)]" />
                  <span className="flex-1 truncate text-[12px] text-left">{c.title}</span>
                  {(c.artifactCount ?? 0) > 0 && (
                    <span
                      title={`产出 ${c.artifactCount} 个产物`}
                      className="shrink-0 inline-flex items-center gap-0.5 text-[10px] text-[color:var(--color-ink-300)] group-hover/conv:hidden"
                    >
                      <FileText size={10} />
                      {c.artifactCount}
                    </span>
                  )}
                  {c.id !== 'default' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteConversation(c.id);
                      }}
                      title="删除对话"
                      className="shrink-0 p-0.5 rounded text-[color:var(--color-ink-300)] opacity-0 group-hover/conv:opacity-100 hover:text-[color:var(--color-danger)] transition-all"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              onClick={onNewConversation}
              className="flex items-center gap-1.5 h-8 px-2.5 rounded-[8px] text-[12px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)] hover:bg-[color:var(--color-surface)]/60 transition-colors"
            >
              <Plus size={12} />
              新对话
            </button>
          </motion.div>
        )}
      </div>
    );
  };

  // ========== 子组件：团队卡 ==========

  const renderTeamHeader = (opts: {
    teamId: string | null;
    title: string;
    count: number;
    team?: Team;
  }) => {
    const { teamId, title, count, team } = opts;
    const id = teamId || '__ungrouped__';
    const expanded = expandedTeams.has(id);
    const isDropTarget = dropIndicator?.type === 'team' && dropIndicator.teamId === teamId;

    return (
      <div
        data-drop-team={teamId ?? '__null__'}
        onClick={() => toggleTeam(id)}
        className={`group flex items-center gap-2 px-3 h-9 rounded-[10px] cursor-pointer transition-colors ${
          isDropTarget
            ? 'bg-[color:var(--color-duck-50)] ring-2 ring-[color:var(--color-duck-500)]'
            : 'hover:bg-[color:var(--color-surface)]/60'
        }`}
      >
        <ChevronRight
          size={12}
          className={`shrink-0 text-[color:var(--color-ink-300)] transition-transform ${
            expanded ? 'rotate-90' : ''
          }`}
        />
        <div className="flex-1 min-w-0 text-[12px] font-medium text-[color:var(--color-ink-700)] truncate">
          {title}
        </div>
        <div className="shrink-0 text-[11px] text-[color:var(--color-ink-300)] tabular-nums">
          {count}
        </div>
        {team && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onManageTeamMembers(team);
            }}
            className="shrink-0 p-0.5 rounded opacity-0 group-hover:opacity-100 text-[color:var(--color-ink-300)] hover:text-[color:var(--color-duck-700)] transition-all"
            title={t('sidebarExtra.batchManage')}
          >
            <Users size={11} />
          </button>
        )}
        {team && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onEditTeam(team);
            }}
            className="shrink-0 p-0.5 rounded opacity-0 group-hover:opacity-100 text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)] transition-all"
            title={t('sidebarExtra.editTeam')}
          >
            <SettingsIcon size={11} />
          </button>
        )}
        {team && (() => {
          const isPendingTeamDel = pendingTeamDelete === team.id;
          return (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (isPendingTeamDel) {
                  onDeleteTeam(team.id);
                  setPendingTeamDelete(null);
                } else {
                  setPendingTeamDelete(team.id);
                  setTimeout(() => {
                    setPendingTeamDelete((id) => (id === team.id ? null : id));
                  }, 3000);
                }
              }}
              title={isPendingTeamDel ? t('sidebarExtra.confirmDisband') : t('sidebarExtra.disbandTeam')}
              className={`shrink-0 p-1 rounded transition-all ${
                isPendingTeamDel
                  ? 'text-white bg-[color:var(--color-danger)] opacity-100'
                  : 'text-[color:var(--color-ink-300)] opacity-0 group-hover:opacity-100 hover:bg-[color:var(--color-line)] hover:text-[color:var(--color-danger)]'
              }`}
            >
              <Trash2 size={11} />
            </button>
          );
        })()}
      </div>
    );
  };

  // ========== 渲染 ==========

  return (
    <aside className="flex flex-col flex-1 min-h-0 overflow-hidden w-full bg-[color:var(--color-sidebar)]">
      {/* 顶部：标题 + 分组切换 */}
      <div className="px-3 pt-3 pb-2 space-y-2">
        <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-300)]">
          {t('sidebar.myEmployees')}
        </div>
        <div className="flex items-center gap-0.5 p-0.5 rounded-[8px] bg-[color:var(--color-surface)]/60">
          <GroupBtn active={groupMode === 'none'} onClick={() => onGroupModeChange('none')} icon={<List size={14} />} label={t('sidebar.flat')} />
          <GroupBtn active={groupMode === 'team'} onClick={() => onGroupModeChange('team')} icon={<Boxes size={14} />} label={t('sidebar.team')} />
          <GroupBtn active={groupMode === 'level'} onClick={() => onGroupModeChange('level')} icon={<Layers size={14} />} label={t('sidebar.level')} />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {employees.length === 0 && (
          <div className="px-3 py-8 text-center text-[12px] text-[color:var(--color-ink-300)] leading-relaxed">
            {t('sidebarExtra.emptyHint').split('\n').map((line, i, arr) => (
              <span key={i}>{line}{i < arr.length - 1 && <br />}</span>
            ))}
          </div>
        )}

        {/* 扁平模式 */}
        {groupMode === 'none' && (
          <AnimatePresence initial={false}>
            {sortedEmployees.map((emp, idx) => renderEmployee(emp, idx, null))}
          </AnimatePresence>
        )}
        {groupMode === 'none' &&
          dropIndicator?.type === 'index' &&
          dropIndicator.teamId === null &&
          dropIndicator.idx === sortedEmployees.length && (
            <div className="h-0.5 bg-[color:var(--color-duck-500)] rounded-full mx-2" />
          )}

        {/* 团队模式 */}
        {groupMode === 'team' && teamBuckets && (
          <>
            {teams.map((team) => {
              const list = teamBuckets.map.get(team.id) || [];
              const expanded = expandedTeams.has(team.id);
              return (
                <div key={team.id} className="mb-1">
                  {renderTeamHeader({
                    teamId: team.id,
                    title: team.name,
                    count: list.length,
                    team,
                  })}
                  {expanded && (
                    <div className="mt-0.5">
                      <AnimatePresence initial={false}>
                        {list.map((emp, idx) => renderEmployee(emp, idx, team.id, true))}
                      </AnimatePresence>
                      {dropIndicator?.type === 'index' &&
                        dropIndicator.teamId === team.id &&
                        dropIndicator.idx === list.length && (
                          <div className="h-0.5 bg-[color:var(--color-duck-500)] rounded-full mx-2 ml-4" />
                        )}
                      {list.length === 0 && (
                        <div
                          data-drop-team={team.id}
                          className={`mx-2 ml-4 h-9 flex items-center justify-center text-[11px] rounded-[8px] border border-dashed transition-colors ${
                            dropIndicator?.type === 'team' && dropIndicator.teamId === team.id
                              ? 'border-[color:var(--color-duck-500)] bg-[color:var(--color-duck-50)] text-[color:var(--color-duck-700)]'
                              : 'border-[color:var(--color-line)] text-[color:var(--color-ink-300)]'
                          }`}
                        >
                          {t('sidebarExtra.dropToTeam')}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {/* 未分组分区 */}
            <div className="mb-1 mt-2">
              {renderTeamHeader({
                teamId: null,
                title: t('sidebar.unassigned'),
                count: teamBuckets.ungrouped.length,
              })}
              {expandedTeams.has('__ungrouped__') && (
                <div className="mt-0.5">
                  <AnimatePresence initial={false}>
                    {teamBuckets.ungrouped.map((emp, idx) => renderEmployee(emp, idx, null, true))}
                  </AnimatePresence>
                  {dropIndicator?.type === 'index' &&
                    dropIndicator.teamId === null &&
                    dropIndicator.idx === teamBuckets.ungrouped.length && (
                      <div className="h-0.5 bg-[color:var(--color-duck-500)] rounded-full mx-2 ml-4" />
                    )}
                </div>
              )}
            </div>
          </>
        )}

        {/* 职级模式（虚拟分组，不参与拖拽） */}
        {groupMode === 'level' &&
          levelBuckets &&
          levelBuckets.map((bucket) => {
            const key = `level-${bucket.level}`;
            const expanded = expandedTeams.has(key);
            return (
              <div key={key} className="mb-1">
                <div
                  onClick={() => toggleTeam(key)}
                  className="flex items-center gap-2 px-3 h-9 rounded-[10px] cursor-pointer hover:bg-[color:var(--color-surface)]/60"
                >
                  <ChevronRight
                    size={12}
                    className={`shrink-0 text-[color:var(--color-ink-300)] transition-transform ${
                      expanded ? 'rotate-90' : ''
                    }`}
                  />
                  <div className="flex-1 flex items-center gap-1.5">
                    <span className="text-[12px] font-medium text-[color:var(--color-ink-700)]">
                      {LEVEL_LABELS[bucket.level]}
                    </span>
                    <div className="flex shrink-0">
                      {Array.from({ length: bucket.level }).map((_, i) => (
                        <Star
                          key={i}
                          size={9}
                          className="text-[color:var(--color-duck-500)] fill-[color:var(--color-duck-500)]"
                        />
                      ))}
                    </div>
                  </div>
                  <div className="shrink-0 text-[11px] text-[color:var(--color-ink-300)] tabular-nums">
                    {bucket.list.length}
                  </div>
                </div>
                {expanded && (
                  <div className="mt-0.5">
                    {bucket.list.map((emp, idx) => renderEmployee(emp, idx, null, true))}
                  </div>
                )}
              </div>
            );
          })}
      </div>

      {/* 拖拽中 + 拖的是有团队的员工 → 弹出"离开团队" drop 区
          点 'team' + teamId null 复用现有 pointermove 逻辑 */}
      {(() => {
        if (groupMode !== 'team') return null;
        if (!draggingId) return null;
        const draggingEmp = employees.find((e) => e.id === draggingId);
        if (!draggingEmp || !draggingEmp.teamId) return null;
        const isHover = dropIndicator?.type === 'team' && dropIndicator.teamId === null;
        return (
          <div className="px-3 pb-2 shrink-0">
            <div
              data-drop-team="__null__"
              className={`flex items-center justify-center gap-2 h-11 rounded-[10px] border-2 border-dashed transition-all ${
                isHover
                  ? 'border-[color:var(--color-danger)] bg-[color:var(--color-danger)]/10 text-[color:var(--color-danger)]'
                  : 'border-[color:var(--color-ink-300)] bg-[color:var(--color-surface)]/40 text-[color:var(--color-ink-500)]'
              }`}
            >
              <Minus size={14} />
              <span className="text-[12px] font-medium">{t('sidebarExtra.dropToLeave')}</span>
            </div>
          </div>
        );
      })()}

      {/* 拖拽浮层：跟手显示头像 + 名字（portal 到 body 避免被 sidebar overflow 截断） */}
      {draggingId && dragGhostPos && (() => {
        const draggingEmp = employees.find((e) => e.id === draggingId);
        if (!draggingEmp) return null;
        const draggingRole = roleById.get(draggingEmp.roleId);
        return createPortal(
          <div
            style={{
              position: 'fixed',
              left: dragGhostPos.x + 14,
              top: dragGhostPos.y + 8,
              pointerEvents: 'none',
              zIndex: 9999,
            }}
            className="flex items-center gap-2 px-3 h-12 rounded-[14px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] border border-[color:var(--color-line)] select-none"
          >
            <Avatar src={draggingEmp.avatar} size={28} bgClassName="bg-[color:var(--color-canvas)]" />
            <div className="min-w-0 max-w-[160px]">
              <div className="text-[12px] font-medium text-[color:var(--color-ink-900)] truncate">
                {draggingEmp.name}
              </div>
              {draggingRole && (
                <div className="text-[11px] text-[color:var(--color-ink-300)] truncate">
                  {draggingRole.name}
                </div>
              )}
            </div>
          </div>,
          document.body,
        );
      })()}

      {/* 底部：新建员工 + 团队模式下额外的{t('sidebar.newTeam')} */}
      <div className="p-3 shrink-0 space-y-2">
        <button
          type="button"
          onClick={onCreateEmployee}
          className="w-full flex items-center justify-center gap-1.5 h-9 rounded-[10px] text-[13px] font-medium text-[color:var(--color-ink-700)] bg-[color:var(--color-surface)] hover:text-[color:var(--color-ink-900)] transition-colors"
        >
          <LayoutGrid size={15} />
          {t('sidebar.roleGallery')}
        </button>
        {groupMode === 'team' && (
          <button
            type="button"
            onClick={onCreateTeam}
            className="w-full flex items-center justify-center gap-1.5 h-9 rounded-[10px] text-[12px] font-medium text-[color:var(--color-ink-500)] bg-[color:var(--color-surface)] hover:bg-[color:var(--color-line-soft)] transition-colors"
          >
            <Boxes size={13} />
            {t('sidebar.newTeam')}
          </button>
        )}
      </div>
    </aside>
  );
}

function LevelStars({ level }: { level: number }) {
  return (
    <div className="flex shrink-0">
      {Array.from({ length: level }).map((_, i) => (
        <Star
          key={i}
          size={9}
          className="text-[color:var(--color-duck-500)] fill-[color:var(--color-duck-500)]"
        />
      ))}
    </div>
  );
}

function GroupBtn({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon?: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`flex-1 flex items-center justify-center h-7 rounded-[8px] transition-all ${
        active
          ? 'bg-[color:var(--color-surface)] text-[color:var(--color-ink-900)] shadow-[var(--shadow-card)]'
          : 'text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-900)]'
      }`}
    >
      {icon}
    </button>
  );
}
