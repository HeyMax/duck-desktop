import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CheckCircle2,
  Circle,
  Loader2,
  X,
  ChevronRight,
  Activity as ActivityIcon,
  FileText,
  ListTodo,
  AlertCircle,
  FileEdit,
  FilePlus2,
  FileSearch,
  UserPlus,
  PanelRight,
  Folder,
  FolderOpen,
} from 'lucide-react';
import type { DuckRuntime } from '../engine/runtime';
import type { ActivityEntry, TouchedFile } from '../engine/types';
import type { Todo } from '../engine/todos';
import { loadTodos, updateTodo, deleteTodo, clearCompleted, clearAllTodos } from '../engine/todos';
import { Avatar } from './Avatar';
import { FilePreview } from './FilePreview';
import { WorkspaceTree } from './WorkspaceTree';
import { isPreviewableArtifact } from '../engine/preview-kind';

type Tab = 'activity' | 'files' | 'todos';

// ---- 面板宽度：不再固定死 300px，可拖拽调宽 + 打开预览时显著变宽 ----
// 持久化到 localStorage（与 DuckSettings 解耦，无需改接口，天然守发版铁律 #2）。
const LS_LIST = 'duck.workbench.listWidth';
const LS_PREVIEW = 'duck.workbench.previewWidth';
const WB_LIST_MIN = 240;
const WB_LIST_MAX = 460;
const WB_LIST_DEFAULT = 300;
const WB_PREVIEW_MIN = 380;
const WB_PREVIEW_MAX = 860;

function clampW(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** 预览默认宽度 ≈ 窗口 40%，给 docx/html 足够展示空间（对标 Cowork/Codex artifact pane） */
function defaultPreviewWidth(): number {
  const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
  return clampW(Math.round(w * 0.4), 480, 640);
}

function loadWidth(key: string, def: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const n = parseFloat(raw);
      if (Number.isFinite(n)) return clampW(n, min, max);
    }
  } catch {
    /* localStorage 不可用（隐私模式等）→ 用默认 */
  }
  return def;
}

interface WorkbenchProps {
  runtime: DuckRuntime;
  employeeId: string;
  /** runtime 调 todo_* 工具后 +1，让待办刷新 */
  todoVersion: number;
  collapsed?: boolean;
  /** 自增信号：变化时切回「活动」页（任务开始自动展开时用） */
  activityFocusSignal?: number;
  /** v0.8 角色飞轮：把实验区临时成员沉淀为正式角色 */
  onSaveAsRole?: (proposal: { name: string; prompt: string }) => void;
  onToggleCollapsed?: () => void;
  /** 工位：当前会话绑定的工作区文件夹（绝对路径）；undefined = 未绑定 */
  workspaceDir?: string;
  onPickWorkspace?: () => void;
  onClearWorkspace?: () => void;
}

function relTime(ts: number): string {
  const d = Date.now() - ts;
  if (d < 60_000) return '刚刚';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时前`;
  return `${Math.floor(d / 86_400_000)} 天前`;
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export function Workbench({
  runtime,
  employeeId,
  todoVersion,
  collapsed,
  activityFocusSignal,
  onSaveAsRole,
  onToggleCollapsed,
  workspaceDir,
  onPickWorkspace,
  onClearWorkspace,
}: WorkbenchProps) {
  const uiState = useSyncExternalStore(runtime.subscribe, runtime.getUIState, runtime.getUIState);
  const activity = uiState.activity;
  const touchedFiles = uiState.touchedFiles;

  const [tab, setTab] = useState<Tab>('activity');
  const [todos, setTodos] = useState<Todo[]>([]);
  // 实时预览画布：previewPath = 当前激活文件；previewTabs = 打开的多 tab（含激活的）。
  // 读取/刷新由 FilePreview 负责；reloadToken 变化即重读
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewTabs, setPreviewTabs] = useState<string[]>([]);
  const [reloadToken, setReloadToken] = useState(0);
  // 画布最大化：铺满主区大 overlay
  const [maximized, setMaximized] = useState(false);
  const previewPathRef = useRef<string | null>(null);
  previewPathRef.current = previewPath;
  // 用户手动接管预览（点文件 / 关画布）后钉住，停止自动跟随，直到下一次任务开始
  const previewPinnedRef = useRef(false);
  // 已自动跟随到的最新产物 key（path@ts），避免重复触发
  const lastArtKeyRef = useRef<string | null>(null);
  const seededRef = useRef(false);

  // ---- 可拖拽宽度 ----
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [listWidth, setListWidth] = useState(() => loadWidth(LS_LIST, WB_LIST_DEFAULT, WB_LIST_MIN, WB_LIST_MAX));
  const [previewWidth, setPreviewWidth] = useState(() =>
    loadWidth(LS_PREVIEW, defaultPreviewWidth(), WB_PREVIEW_MIN, WB_PREVIEW_MAX),
  );
  const dragWidthRef = useRef(0);

  const openPreview = useCallback((path: string) => {
    previewPinnedRef.current = true; // 手动点开 = 接管，不再自动被拽走
    setPreviewTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setPreviewPath(path);
    setReloadToken((t) => t + 1);
  }, []);

  /** 关整个预览画布（清空全部 tab） */
  const closePreview = useCallback(() => {
    previewPinnedRef.current = true; // 主动关掉 = 本轮任务不再自动弹
    setPreviewPath(null);
    setPreviewTabs([]);
    setMaximized(false);
  }, []);

  /** 关单个 tab：激活 tab 被关时切到右邻（无右邻切左邻）；最后一个关掉即收起画布 */
  const closeTab = useCallback((path: string) => {
    previewPinnedRef.current = true;
    setPreviewTabs((prev) => {
      const idx = prev.indexOf(path);
      const next = prev.filter((p) => p !== path);
      setPreviewPath((cur) => {
        if (cur !== path) return cur;
        if (next.length === 0) return null;
        return next[Math.min(idx, next.length - 1)];
      });
      return next;
    });
  }, []);

  const activateTab = useCallback((path: string) => {
    previewPinnedRef.current = true;
    setPreviewPath(path);
    setReloadToken((t) => t + 1);
  }, []);

  // 预览关闭时（无论手动/自动）复位最大化，避免残留大 overlay
  useEffect(() => {
    if (!previewPath) setMaximized(false);
  }, [previewPath]);

  // 最大化时 Esc 还原
  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMaximized(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximized]);

  // 自动展开时切回「活动」页、退出预览、重新武装自动跟随（首次渲染 signal=0 不触发）
  const lastFocusSignal = useRef(activityFocusSignal);
  useEffect(() => {
    if (activityFocusSignal !== lastFocusSignal.current) {
      lastFocusSignal.current = activityFocusSignal;
      setTab('activity');
      setPreviewPath(null);
      setPreviewTabs([]);
      previewPinnedRef.current = false; // 新任务重新获得一次自动可视化
    }
  }, [activityFocusSignal]);

  // ---- 实时跟随：agent 写/改可渲染产物时自动弹画布并刷新 ----
  useEffect(() => {
    const arts = touchedFiles.filter(
      (f) => (f.op === 'write' || f.op === 'edit') && isPreviewableArtifact(f.path),
    );
    const latest = arts.length ? arts.reduce((a, b) => (b.ts > a.ts ? b : a)) : null;
    const key = latest ? `${latest.path}@${latest.ts}` : null;

    // 首次挂载只播种，不弹（避免切到有历史文件的员工时突然弹旧文件）
    if (!seededRef.current) {
      seededRef.current = true;
      lastArtKeyRef.current = key;
      return;
    }
    if (!key || key === lastArtKeyRef.current) return;
    lastArtKeyRef.current = key;

    if (previewPinnedRef.current) {
      // 已接管：只在用户正看的那个文件被改动时实时刷新，不抢切别的文件
      if (previewPathRef.current === latest!.path) setReloadToken((t) => t + 1);
      return;
    }
    // 未接管：自动跟到最新产物 + 刷新（tab 同步登记）
    setPreviewTabs((prev) => (prev.includes(latest!.path) ? prev : [...prev, latest!.path]));
    setPreviewPath(latest!.path);
    setReloadToken((t) => t + 1);
  }, [touchedFiles]);

  // ---- todos ----
  const refreshTodos = useCallback(async () => {
    try {
      setTodos(await loadTodos(employeeId));
    } catch {
      /* ignore */
    }
  }, [employeeId]);
  useEffect(() => {
    refreshTodos();
  }, [refreshTodos, todoVersion]);

  const pendingTodos = todos.filter((t) => t.status === 'pending').length;
  const inProgressTodos = todos.filter((t) => t.status === 'in_progress').length;
  const completedTodos = todos.filter((t) => t.status === 'completed').length;
  const runningActivity = activity.filter((a) => a.status === 'running').length;
  // 本轮执行进度（对标 Cowork 顶部 Progress）：完成步数 / 总步数
  const doneActivity = activity.filter((a) => a.status === 'done').length;
  const totalActivity = activity.length;
  const progressPct = totalActivity > 0 ? Math.round((doneActivity / totalActivity) * 100) : 0;

  // 折叠条徽章：进行中活动优先，否则未完成待办
  const badge = runningActivity > 0 ? runningActivity : pendingTodos + inProgressTodos;

  // 活动来了自动滚到底
  const activityEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (tab === 'activity' && !previewPath) activityEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activity.length, tab, previewPath]);

  const cycleTodo = async (t: Todo) => {
    const next: Todo['status'] =
      t.status === 'pending' ? 'in_progress' : t.status === 'in_progress' ? 'completed' : 'pending';
    await updateTodo(employeeId, t.id, { status: next });
    refreshTodos();
  };

  // 预览是否内嵌在面板里（最大化时移到 overlay，面板回到列表窄态）
  const previewInline = !!previewPath && !maximized;

  // ---- 拖拽调宽 ----
  const onHandleDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      const isPreview = previewInline;
      const min = isPreview ? WB_PREVIEW_MIN : WB_LIST_MIN;
      const max = isPreview ? WB_PREVIEW_MAX : WB_LIST_MAX;
      const rightEdge = panelRef.current?.getBoundingClientRect().right ?? window.innerWidth;
      const onMove = (ev: PointerEvent) => {
        const w = clampW(rightEdge - ev.clientX, min, max);
        dragWidthRef.current = w;
        if (isPreview) setPreviewWidth(w);
        else setListWidth(w);
      };
      const onUp = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        try {
          localStorage.setItem(isPreview ? LS_PREVIEW : LS_LIST, String(Math.round(dragWidthRef.current)));
        } catch {
          /* 持久化失败不影响本次拖拽 */
        }
      };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    },
    [previewInline],
  );

  // 双击手柄 = 恢复默认宽度
  const onHandleDouble = useCallback(() => {
    if (previewInline) {
      const d = defaultPreviewWidth();
      setPreviewWidth(d);
      try {
        localStorage.setItem(LS_PREVIEW, String(d));
      } catch {
        /* ignore */
      }
    } else {
      setListWidth(WB_LIST_DEFAULT);
      try {
        localStorage.setItem(LS_LIST, String(WB_LIST_DEFAULT));
      } catch {
        /* ignore */
      }
    }
  }, [previewInline]);

  if (collapsed) {
    return (
      <div className="shrink-0 w-8 h-full bg-[color:var(--color-sidebar)] flex flex-col items-center py-3">
        <button
          type="button"
          onClick={onToggleCollapsed}
          title="展开工作台"
          className="p-1.5 rounded text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface)] hover:text-[color:var(--color-ink-700)] transition-colors"
        >
          <ChevronRight size={14} className="rotate-180" />
        </button>
        {badge > 0 && (
          <div className="mt-2 w-5 h-5 rounded-full bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] text-[11px] font-semibold flex items-center justify-center">
            {badge}
          </div>
        )}
      </div>
    );
  }

  const tabs: Array<{ id: Tab; label: string; icon: typeof ActivityIcon; count?: number }> = [
    { id: 'activity', label: '进度', icon: ActivityIcon, count: runningActivity || undefined },
    { id: 'files', label: '产物', icon: FileText, count: touchedFiles.length || undefined },
    { id: 'todos', label: '待办', icon: ListTodo, count: pendingTodos + inProgressTodos || undefined },
  ];

  // 多 tab 条：>1 个文件时显示在预览上方；单文件不占空间
  const tabStrip = previewTabs.length > 1 ? (
    <div className="shrink-0 flex items-center gap-0.5 px-1.5 pt-1.5 overflow-x-auto">
      {previewTabs.map((p) => {
        const active = p === previewPath;
        return (
          <div
            key={p}
            className={`group flex items-center gap-1 pl-2.5 pr-1 h-7 rounded-t-[8px] text-[11px] cursor-pointer transition-colors max-w-[160px] ${
              active
                ? 'bg-[color:var(--color-surface)] text-[color:var(--color-ink-900)] font-medium'
                : 'text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)] hover:bg-[color:var(--color-surface-alt)]'
            }`}
            title={p}
            onClick={() => activateTab(p)}
          >
            <span className="truncate">{baseName(p)}</span>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); closeTab(p); }}
              title="关闭"
              className={`shrink-0 p-0.5 rounded hover:bg-[color:var(--color-line-soft)] transition-opacity ${
                active ? '' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              <X size={10} />
            </button>
          </div>
        );
      })}
    </div>
  ) : null;

  const previewNode = previewPath ? (
    <div className="flex flex-col h-full min-h-0">
      {tabStrip}
      <div className="flex-1 min-h-0">
        <FilePreview
          path={previewPath}
          reloadToken={reloadToken}
          versions={uiState.fileVersions[previewPath]}
          onClose={closePreview}
          maximized={maximized}
          onToggleMaximize={() => setMaximized((m) => !m)}
        />
      </div>
    </div>
  ) : null;

  const width = previewInline ? previewWidth : listWidth;

  return (
    <div
      ref={panelRef}
      className="relative shrink-0 h-full bg-[color:var(--color-sidebar)] flex flex-col overflow-hidden"
      style={{ width }}
    >
      {/* 左边缘拖拽手柄：细线 + 宽命中区 + hover/拖拽高亮；双击恢复默认 */}
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={onHandleDown}
        onDoubleClick={onHandleDouble}
        className="group absolute left-0 top-0 z-20 h-full w-2 -translate-x-1/2 cursor-col-resize"
        title="拖拽调整宽度，双击恢复默认"
      >
        <div className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-transparent group-hover:bg-[color:var(--color-duck-500)] transition-colors" />
      </div>

      {/* 顶部标题栏 + 执行进度 */}
      <div className="shrink-0 px-3.5 pt-3 pb-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[color:var(--color-ink-700)]">
            <PanelRight size={13} className="text-[color:var(--color-ink-300)]" />
            工作台
          </div>
          <div className="flex items-center gap-2">
            {totalActivity > 0 && (
              <span className="text-[11px] tabular-nums text-[color:var(--color-ink-300)]">
                {runningActivity > 0 ? `${doneActivity}/${totalActivity}` : `已完成 ${doneActivity}`}
              </span>
            )}
            <button
              type="button"
              onClick={onToggleCollapsed}
              title="收起"
              className="p-1 rounded-[8px] text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface)] hover:text-[color:var(--color-ink-700)] transition-colors"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
        {/* 进度条：仅在有步骤时出现，运行中动态 */}
        {totalActivity > 0 && (
          <div className="mt-2 h-1 rounded-full bg-[color:var(--color-line-soft)] overflow-hidden">
            <div
              className="h-full rounded-full bg-[color:var(--color-duck-500)] transition-[width] duration-500 ease-out"
              style={{ width: `${runningActivity > 0 ? Math.max(progressPct, 8) : 100}%` }}
            />
          </div>
        )}
      </div>

      {previewInline ? (
        <div className="flex-1 min-h-0">{previewNode}</div>
      ) : (
        <>
          {/* Tab 切换（分段控件）—— 无边框，靠底色区分 */}
          <div className="shrink-0 px-3 pb-1.5">
            <div className="flex gap-0.5 p-0.5 rounded-[10px] bg-[color:var(--color-surface-alt)]">
              {tabs.map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`flex-1 flex items-center justify-center gap-1.5 h-8 rounded-[8px] text-[13px] font-medium transition-colors ${
                      active
                        ? 'bg-[color:var(--color-surface)] text-[color:var(--color-ink-900)] shadow-[var(--shadow-card)]'
                        : 'text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)]'
                    }`}
                  >
                    <Icon size={13} />
                    {t.label}
                    {t.count != null && (
                      <span
                        className={`min-w-[15px] h-[15px] px-1 rounded-full text-[11px] font-semibold flex items-center justify-center ${
                          active
                            ? 'bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)]'
                            : 'bg-[color:var(--color-line)] text-[color:var(--color-ink-500)]'
                        }`}
                      >
                        {t.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto overflow-x-hidden">
            {tab === 'activity' ? (
              <ActivityStream activity={activity} endRef={activityEndRef} onSaveAsRole={onSaveAsRole} />
            ) : tab === 'files' ? (
              <div className="px-1.5 py-2">
                {/* 工位头：已绑定 = 路径 + 换绑/解绑；未绑定 = CTA */}
                {workspaceDir ? (
                  <>
                    <div className="mx-0.5 mb-1.5 px-2 py-1.5 rounded-[10px] bg-[color:var(--color-surface-alt)] flex items-center gap-1.5">
                      <FolderOpen size={12} className="shrink-0 text-[color:var(--color-duck-600)]" />
                      <span
                        className="text-[12px] font-medium text-[color:var(--color-ink-700)] truncate"
                        title={workspaceDir}
                      >
                        {baseName(workspaceDir)}
                      </span>
                      <div className="ml-auto flex items-center gap-1 shrink-0">
                        {onPickWorkspace && (
                          <button
                            type="button"
                            onClick={onPickWorkspace}
                            title="更换工位文件夹"
                            className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)] transition-colors"
                          >
                            换
                          </button>
                        )}
                        {onClearWorkspace && (
                          <button
                            type="button"
                            onClick={onClearWorkspace}
                            title="解绑工位（不删除任何文件）"
                            className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] transition-colors"
                          >
                            解绑
                          </button>
                        )}
                      </div>
                    </div>
                    <WorkspaceTree root={workspaceDir} touchedFiles={touchedFiles} onOpenFile={openPreview} />
                    {touchedFiles.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-[color:var(--color-line-soft)]">
                        <div className="px-2 pb-1 text-[11px] font-medium text-[color:var(--color-ink-300)]">最近改动</div>
                        <AnimatePresence initial={false}>
                          {[...touchedFiles]
                            .sort((a, b) => b.ts - a.ts)
                            .slice(0, 8)
                            .map((f) => (
                              <FileRow key={f.path} file={f} onClick={() => openPreview(f.path)} />
                            ))}
                        </AnimatePresence>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    {onPickWorkspace && (
                      <button
                        type="button"
                        onClick={onPickWorkspace}
                        className="mx-0.5 mb-2 w-[calc(100%-4px)] flex items-center gap-2 px-2.5 py-2 rounded-[10px] border border-dashed border-[color:var(--color-line)] text-left hover:border-[color:var(--color-duck-500)] hover:bg-[color:var(--color-surface)] transition-colors"
                      >
                        <Folder size={13} className="shrink-0 text-[color:var(--color-ink-300)]" />
                        <span className="text-[12px] text-[color:var(--color-ink-500)]">
                          绑定工位文件夹
                          <span className="block text-[11px] text-[color:var(--color-ink-300)] mt-0.5">
                            员工默认在里面干活，这里会显示它的文件树
                          </span>
                        </span>
                      </button>
                    )}
                    {touchedFiles.length === 0 ? (
                      <WBEmpty icon={FileText} title="还没有文件改动" hint="Agent 读写文件时会列在这里，点开即可实时预览。" />
                    ) : (
                      <AnimatePresence initial={false}>
                        {[...touchedFiles]
                          .sort((a, b) => b.ts - a.ts)
                          .map((f) => (
                            <FileRow key={f.path} file={f} onClick={() => openPreview(f.path)} />
                          ))}
                      </AnimatePresence>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="px-1.5 py-2">
                <div className="px-2 pb-2 flex items-center gap-1.5">
                  <StatChip label="待办" value={pendingTodos} tone="ink" />
                  <StatChip label="进行" value={inProgressTodos} tone="duck" />
                  <StatChip label="完成" value={completedTodos} tone="ink" />
                  {todos.length > 0 && (
                    <div className="ml-auto flex items-center gap-2.5">
                      {completedTodos > 0 && (
                        <button
                          type="button"
                          onClick={async () => {
                            const n = await clearCompleted(employeeId);
                            if (n > 0) refreshTodos();
                          }}
                          title="清除已完成"
                          className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)] transition-colors"
                        >
                          清完成
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          const n = await clearAllTodos(employeeId);
                          if (n > 0) refreshTodos();
                        }}
                        title="清空所有待办（含未完成残留）"
                        className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] transition-colors"
                      >
                        清空
                      </button>
                    </div>
                  )}
                </div>
                {todos.length === 0 ? (
                  <WBEmpty icon={ListTodo} title="还没有任务" hint="Agent 干活时会把待办自动记进来，点圆点可切换状态。" />
                ) : (
                  <AnimatePresence initial={false}>
                    {todos.map((todo) => (
                      <motion.div
                        key={todo.id}
                        layout
                        initial={{ opacity: 0, x: -8 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 8 }}
                        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                        className="group mx-1 px-2.5 py-2 rounded-[10px] flex items-start gap-2.5 hover:bg-[color:var(--color-surface)] border border-transparent hover:border-[color:var(--color-line)] transition-colors"
                      >
                        <button type="button" onClick={() => cycleTodo(todo)} className="shrink-0 mt-0.5">
                          {todo.status === 'completed' ? (
                            <CheckCircle2 size={15} className="text-[color:var(--color-duck-500)]" />
                          ) : todo.status === 'in_progress' ? (
                            <Loader2 size={15} className="text-[color:var(--color-duck-500)] animate-spin-slow" />
                          ) : (
                            <Circle size={15} className="text-[color:var(--color-ink-300)]" />
                          )}
                        </button>
                        <div className="flex-1 min-w-0">
                          <div
                            className={`text-[13px] leading-[1.5] ${
                              todo.status === 'completed'
                                ? 'line-through text-[color:var(--color-ink-300)]'
                                : 'text-[color:var(--color-ink-900)]'
                            }`}
                          >
                            {todo.subject}
                          </div>
                          {todo.description && (
                            <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5 truncate">
                              {todo.description}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteTodo(employeeId, todo.id);
                            refreshTodos();
                          }}
                          title="删除"
                          className="shrink-0 p-0.5 rounded text-[color:var(--color-ink-300)] opacity-0 group-hover:opacity-100 hover:text-[color:var(--color-danger)] transition-all"
                        >
                          <X size={11} />
                        </button>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* ============ 最大化画布 overlay（铺满主区）============ */}
      {maximized &&
        previewNode &&
        createPortal(
          <div
            className="fixed inset-0 z-40 flex bg-black/40 animate-fade-in"
            onMouseDown={() => setMaximized(false)}
          >
            <div
              className="m-auto w-[92vw] h-[92vh] max-w-[1440px] rounded-[18px] overflow-hidden border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] shadow-[var(--shadow-pop)] animate-scale-in"
              onMouseDown={(e) => e.stopPropagation()}
            >
              {previewNode}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

// ---- 统计小胶囊 ----
function StatChip({ label, value, tone }: { label: string; value: number; tone: 'ink' | 'duck' }) {
  return (
    <span className="inline-flex items-center gap-1 px-1.5 h-5 rounded-full bg-[color:var(--color-surface-alt)] border border-[color:var(--color-line)] text-[11px] text-[color:var(--color-ink-500)]">
      {label}
      <b className={tone === 'duck' ? 'text-[color:var(--color-duck-600)]' : 'text-[color:var(--color-ink-900)]'}>
        {value}
      </b>
    </span>
  );
}

// ---- 空状态 ----
function WBEmpty({ icon: Icon, title, hint }: { icon: typeof FileText; title: string; hint: string }) {
  return (
    <div className="flex flex-col items-center justify-center text-center px-6 py-14 gap-3">
      <div className="w-12 h-12 rounded-[14px] bg-[color:var(--color-surface-alt)] flex items-center justify-center">
        <Icon size={20} className="text-[color:var(--color-ink-300)]" />
      </div>
      <div>
        <div className="text-[13px] font-medium text-[color:var(--color-ink-700)]">{title}</div>
        <div className="mt-1 text-[12px] text-[color:var(--color-ink-300)] leading-relaxed max-w-[220px] mx-auto">
          {hint}
        </div>
      </div>
    </div>
  );
}

// ---- 文件行 ----
function FileRow({ file, onClick }: { file: TouchedFile; onClick: () => void }) {
  const OpIcon = file.op === 'write' ? FilePlus2 : file.op === 'edit' ? FileEdit : FileSearch;
  const opLabel = file.op === 'write' ? '写入' : file.op === 'edit' ? '编辑' : '读取';
  const opColor =
    file.op === 'write'
      ? 'text-[color:var(--color-success)]'
      : file.op === 'edit'
        ? 'text-[color:var(--color-duck-600)]'
        : 'text-[color:var(--color-ink-300)]';
  return (
    <motion.button
      type="button"
      layout
      initial={{ opacity: 0, x: -8 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 8 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
      onClick={onClick}
      className="w-full text-left group mx-1 mb-1 px-2.5 py-2 rounded-[10px] flex items-center gap-2.5 hover:bg-[color:var(--color-surface)] transition-colors"
    >
      <div className="shrink-0 w-9 h-9 rounded-[10px] bg-[color:var(--color-surface-alt)] flex items-center justify-center">
        <OpIcon size={16} className={opColor} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-[13px] text-[color:var(--color-ink-900)] truncate" title={file.path}>
          {baseName(file.path)}
        </div>
        <div className="text-[11px] text-[color:var(--color-ink-300)] truncate">
          <span className={opColor}>{opLabel}</span>
          {' · '}
          {file.agentName ? `${file.agentName} · ` : ''}
          {relTime(file.ts)}
        </div>
      </div>
      <ChevronRight size={14} className="shrink-0 text-[color:var(--color-ink-200)] opacity-0 group-hover:opacity-100 transition-opacity" />
    </motion.button>
  );
}

// ---- 活动流：按连续同一 agent 分组，卡片 + 时间轴质感 ----
interface ActivityGroup {
  agentId: string;
  agentName: string;
  agentAvatar?: string;
  isSub: boolean;
  items: ActivityEntry[];
}

function ActivityStream({
  activity,
  endRef,
  onSaveAsRole,
}: {
  activity: ActivityEntry[];
  endRef: React.RefObject<HTMLDivElement | null>;
  onSaveAsRole?: (proposal: { name: string; prompt: string }) => void;
}) {
  const [saved, setSaved] = useState<Set<string>>(new Set());

  const groups = useMemo<ActivityGroup[]>(() => {
    const gs: ActivityGroup[] = [];
    for (const e of activity) {
      const last = gs[gs.length - 1];
      if (last && last.agentId === e.agentId && last.isSub === !!e.parentAgentId) {
        last.items.push(e);
      } else {
        gs.push({
          agentId: e.agentId,
          agentName: e.agentName,
          agentAvatar: e.agentAvatar,
          isSub: !!e.parentAgentId,
          items: [e],
        });
      }
    }
    return gs;
  }, [activity]);

  if (activity.length === 0) {
    return (
      <WBEmpty
        icon={ActivityIcon}
        title="还没有动作"
        hint="Agent 执行任务时，每一步都会实时显示在这条时间轴上。"
      />
    );
  }

  return (
    <div className="px-1.5 py-2">
      {groups.map((g, gi) => (
        <div
          key={`${g.agentId}-${gi}`}
          className={`mx-1 mb-2 rounded-[14px] bg-[color:var(--color-surface)] overflow-hidden ${
            g.isSub ? 'ml-4' : ''
          }`}
        >
          {/* 组头：头像 + 名字 */}
          <div className="flex items-center gap-1.5 px-3 h-9">
            <Avatar src={g.agentAvatar || '鸭'} size={18} />
            <span className="text-[12px] font-medium text-[color:var(--color-ink-700)] truncate">
              {g.agentName}
            </span>
            {g.isSub && (
              <span className="text-[11px] px-1 py-0.5 rounded bg-[color:var(--color-surface-alt)] text-[color:var(--color-ink-300)]">
                子
              </span>
            )}
          </div>
          {/* 步骤时间轴 */}
          <div className="relative px-2.5 py-1.5">
            <span className="absolute left-[16px] top-3 bottom-3 w-px bg-[color:var(--color-line)]" />
            {g.items.map((e) => (
              <div key={e.id} className="relative pl-5">
                <div className="flex items-center gap-2 py-1">
                  <span className="absolute left-0 top-1/2 -translate-y-1/2 shrink-0 bg-[color:var(--color-surface)] rounded-full">
                    {e.status === 'running' ? (
                      <Loader2 size={13} className="text-[color:var(--color-duck-500)] animate-spin-slow" />
                    ) : e.status === 'error' ? (
                      <AlertCircle size={13} className="text-[color:var(--color-danger)]" />
                    ) : (
                      <CheckCircle2 size={13} className="text-[color:var(--color-duck-500)]" />
                    )}
                  </span>
                  <span
                    className={`flex-1 min-w-0 truncate text-[13px] ${
                      e.status === 'running'
                        ? 'text-[color:var(--color-ink-900)] font-medium'
                        : 'text-[color:var(--color-ink-700)]'
                    }`}
                    title={e.summary}
                  >
                    {e.summary}
                  </span>
                  {e.durationMs != null && e.status !== 'running' && (
                    <span className="shrink-0 text-[11px] text-[color:var(--color-ink-300)] tabular-nums">
                      {e.durationMs >= 1000 ? `${(e.durationMs / 1000).toFixed(1)}s` : `${e.durationMs}ms`}
                    </span>
                  )}
                </div>
                {/* v0.8 角色飞轮：临时成员可一键沉淀为正式角色 */}
                {e.personaProposal && onSaveAsRole && (
                  <div className="pb-1.5">
                    {saved.has(e.id) ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[color:var(--color-ink-300)]">
                        <CheckCircle2 size={11} className="text-[color:var(--color-duck-500)]" /> 已沉淀为角色
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          onSaveAsRole(e.personaProposal!);
                          setSaved((prev) => new Set(prev).add(e.id));
                        }}
                        className="inline-flex items-center gap-1 px-2 h-6 rounded-[8px] text-[11px] font-medium text-[color:var(--color-duck-600)] border border-[color:var(--color-line)] hover:bg-[color:var(--color-surface)] transition-colors"
                      >
                        <UserPlus size={11} /> 另存为角色
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
      <div ref={endRef} />
    </div>
  );
}
