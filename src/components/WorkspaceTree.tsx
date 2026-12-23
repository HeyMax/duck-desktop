/**
 * 工位文件树 — Workbench「产物」tab 在会话绑定工作区后显示的真实目录树。
 *
 * 设计（docs/workspace-desk-design.md Phase 1）：
 * - 惰性展开：只在展开目录时 listDirAbs 该层，不递归扫全树
 * - 隐藏点文件（.git/.DS_Store 等噪音），与 Finder 心智一致
 * - touchedFiles 命中的文件带 op 徽章（写入/编辑/读取），一眼看到员工刚动过什么
 * - fs scope 外/不可读目录：行内明示错误，不静默
 */
import { useState, useEffect, useCallback } from 'react';
import { ChevronRight, Folder, FileText, RefreshCw, AlertTriangle } from 'lucide-react';
import type { TouchedFile } from '../engine/types';

interface TreeEntry {
  name: string;
  isDirectory: boolean;
}

interface WorkspaceTreeProps {
  /** 工位根（绝对路径） */
  root: string;
  /** 员工本轮碰过的文件（path → 最新 op 徽章） */
  touchedFiles: TouchedFile[];
  onOpenFile: (path: string) => void;
}

const OP_LABEL: Record<TouchedFile['op'], string> = { write: '写入', edit: '编辑', read: '读取' };

/** 单层目录内容缓存：path → entries；错误存 string */
type DirCache = Map<string, TreeEntry[] | string>;

async function listDir(path: string): Promise<TreeEntry[] | string> {
  try {
    const { listDirAbs } = await import('../engine/fs-local');
    const listing = await listDirAbs(path);
    return listing.entries
      .filter((e) => !e.name.startsWith('.'))
      .map((e) => ({ name: e.name, isDirectory: e.isDirectory }));
  } catch (err) {
    return (err as Error).message || '读取失败';
  }
}

export function WorkspaceTree({ root, touchedFiles, onOpenFile }: WorkspaceTreeProps) {
  const [cache, setCache] = useState<DirCache>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [refreshToken, setRefreshToken] = useState(0);

  // path → 最新 op（徽章）
  const touchedMap = new Map<string, TouchedFile['op']>();
  for (const f of [...touchedFiles].sort((a, b) => a.ts - b.ts)) touchedMap.set(f.path, f.op);

  const loadInto = useCallback(async (path: string) => {
    const result = await listDir(path);
    setCache((prev) => {
      const next = new Map(prev);
      next.set(path, result);
      return next;
    });
  }, []);

  // 根目录：挂载 / 换根 / 手动刷新时重读；刷新同时重读所有已展开目录（保持树形态）
  useEffect(() => {
    let alive = true;
    (async () => {
      const dirs = [root, ...Array.from(expanded)];
      for (const d of dirs) {
        if (!alive) return;
        await loadInto(d);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, refreshToken]);

  const toggleDir = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
    // 首次展开才拉取
    setCache((prev) => {
      if (!prev.has(path)) loadInto(path).catch(() => {});
      return prev;
    });
  }, [loadInto]);

  const renderLevel = (dirPath: string, depth: number): React.ReactNode => {
    const content = cache.get(dirPath);
    if (content === undefined) {
      return (
        <div className="px-2 py-1 text-[11px] text-[color:var(--color-ink-300)]" style={{ paddingLeft: 10 + depth * 14 }}>
          加载中…
        </div>
      );
    }
    if (typeof content === 'string') {
      return (
        <div
          className="px-2 py-1 flex items-start gap-1.5 text-[11px] text-[color:var(--color-danger)]"
          style={{ paddingLeft: 10 + depth * 14 }}
        >
          <AlertTriangle size={11} className="shrink-0 mt-0.5" />
          <span>读不到这个目录：{content}</span>
        </div>
      );
    }
    if (content.length === 0) {
      return (
        <div className="px-2 py-1 text-[11px] text-[color:var(--color-ink-300)]" style={{ paddingLeft: 10 + depth * 14 }}>
          （空）
        </div>
      );
    }
    return content.map((e) => {
      const full = `${dirPath}/${e.name}`;
      if (e.isDirectory) {
        const open = expanded.has(full);
        return (
          <div key={full}>
            <button
              type="button"
              onClick={() => toggleDir(full)}
              className="w-full flex items-center gap-1.5 px-2 py-[5px] rounded-[8px] text-left hover:bg-[color:var(--color-surface)] transition-colors"
              style={{ paddingLeft: 10 + depth * 14 }}
            >
              <ChevronRight
                size={11}
                className={`shrink-0 text-[color:var(--color-ink-300)] transition-transform ${open ? 'rotate-90' : ''}`}
              />
              <Folder size={12} className="shrink-0 text-[color:var(--color-ink-300)]" />
              <span className="text-[12px] text-[color:var(--color-ink-700)] truncate">{e.name}</span>
            </button>
            {open && renderLevel(full, depth + 1)}
          </div>
        );
      }
      const op = touchedMap.get(full);
      return (
        <button
          key={full}
          type="button"
          onClick={() => onOpenFile(full)}
          title={full}
          className="w-full flex items-center gap-1.5 px-2 py-[5px] rounded-[8px] text-left hover:bg-[color:var(--color-surface)] transition-colors"
          style={{ paddingLeft: 10 + depth * 14 + 15 }}
        >
          <FileText size={12} className="shrink-0 text-[color:var(--color-ink-300)]" />
          <span className="text-[12px] text-[color:var(--color-ink-700)] truncate">{e.name}</span>
          {op && (
            <span className="ml-auto shrink-0 px-1 py-px rounded text-[10px] font-medium bg-[color:var(--color-duck-50)] text-[color:var(--color-duck-700)]">
              {OP_LABEL[op]}
            </span>
          )}
        </button>
      );
    });
  };

  return (
    <div>
      <div className="px-2 pb-1 flex justify-end">
        <button
          type="button"
          onClick={() => setRefreshToken((t) => t + 1)}
          title="刷新文件树"
          className="p-1 rounded text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface)] hover:text-[color:var(--color-ink-700)] transition-colors"
        >
          <RefreshCw size={11} />
        </button>
      </div>
      {renderLevel(root, 0)}
    </div>
  );
}
