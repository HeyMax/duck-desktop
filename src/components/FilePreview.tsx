/**
 * 实时预览画布（v0.8）—— 工作台「文件」页点开 / agent 写产物时自动弹出
 *
 * 对标 Anthropic Cowork Live Artifacts / Codex artifact 画布，内嵌工作台、随 agent 写文件实时刷新：
 * - html/htm  → sandbox iframe 渲染（allow-scripts，可跑图表/图纸的内联 JS），可切源码
 * - md        → 复用聊天区 MarkdownContent 渲染
 * - 图片      → data URL 内联
 * - svg       → data URL 内联（历史版本渲染源码）
 * - docx/xlsx → 格式化 HTML 渲染（保留标题/表格/加粗/列表；细边框克制美观）
 * - pdf       → 抽取文本预览
 * - 其它      → 纯文本 <pre>
 *
 * reloadToken 变化即重读（agent 每次改这个文件时父级 +1，实现「实时」）。
 *
 * v0.8 版本历史 + 对比：文本类文件（html/md/svg/text）带历史版本时，头部出现「版本选择器」+「对比」。
 * 版本快照由 runtime 在 write/edit 时捕获（RuntimeUIState.fileVersions），本组件只消费。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Code2,
  Eye,
  ExternalLink,
  History,
  GitCompare,
  Check,
  Maximize2,
  Minimize2,
  FileText,
  FileCode2,
  Image as ImageIcon,
  FileType2,
  FileX2,
} from 'lucide-react';
import { MarkdownContent } from './MarkdownContent';
import { SkeletonDoc } from './Skeleton';
import { previewKind, type PreviewKind } from '../engine/preview-kind';
import { lineDiff, diffStats } from '../engine/line-diff';
import type { FileVersionSnapshot } from '../engine/types';
import {
  expandPath,
  existsPath,
  readTextFileAbs,
  readBytesAbs,
  readImageDataUrl,
  renderDocumentBytes,
} from '../engine/fs-local';

const MAX_TEXT_BYTES = 2_000_000; // 2MB 文本/文档上限
const MAX_IMAGE_BYTES = 8_000_000; // 8MB 图片上限

function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

interface Loaded {
  kind: PreviewKind;
  text?: string; // html 源码 / markdown / 文档纯文本 / 纯文本 / svg 源码
  dataUrl?: string; // 图片/svg
  docHtml?: string; // docx/xlsx 格式化 HTML
  error?: string;
  /** 文件在磁盘上已不存在（多为生成过程的中间/临时产物）——与「真读取报错」区分开做优雅降级 */
  notFound?: boolean;
}

interface FilePreviewProps {
  path: string;
  /** 变化即重读（agent 改动此文件时父级自增，实现实时刷新） */
  reloadToken?: number;
  /** v0.8：该文件的历史版本快照（时间升序），由 runtime.fileVersions 传入。无则不显示版本 UI。 */
  versions?: FileVersionSnapshot[];
  onClose: () => void;
  /** v0.8.2：画布最大化 —— 铺满主区大 overlay（对标 Cowork/Codex artifact pane）。可选，守铁律 #2。 */
  maximized?: boolean;
  onToggleMaximize?: () => void;
}

/** 按文件类型给标题栏一枚小图标（画布质感） */
function kindIcon(kind: PreviewKind) {
  if (kind === 'html' || kind === 'svg') return FileCode2;
  if (kind === 'image') return ImageIcon;
  if (kind === 'document') return FileType2;
  return FileText;
}

export function FilePreview({ path, reloadToken, versions, onClose, maximized, onToggleMaximize }: FilePreviewProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [htmlSource, setHtmlSource] = useState(false); // html：渲染 / 源码
  // 版本选择：-1 = 当前（实时磁盘）；>=0 = versions[] 里的下标（升序原始下标）
  const [selectedIdx, setSelectedIdx] = useState(-1);
  const [diffMode, setDiffMode] = useState(false);
  const [verMenuOpen, setVerMenuOpen] = useState(false);
  // 保留上一份内容，重读期间不闪白（实时刷新体验）
  const lastRef = useRef<Loaded | null>(null);

  useEffect(() => {
    let alive = true;
    const kind = previewKind(path);
    (async () => {
      // 有旧内容就不显 loading 转圈（避免实时刷新时闪烁）
      if (!lastRef.current) setLoading(true);
      try {
        const abs = await expandPath(path);
        if (kind === 'image') {
          const bytes = await readBytesAbs(abs);
          if (bytes.length > MAX_IMAGE_BYTES) {
            if (alive) commit({ kind, error: '图片过大（>8MB），可在访达中打开。' });
            return;
          }
          const dataUrl = await readImageDataUrl(abs);
          if (alive) commit({ kind, dataUrl });
          return;
        }
        if (kind === 'svg') {
          // svg：dataUrl 供当前视图 <img> 渲染；同时读源码文本供版本/对比使用
          const bytes = await readBytesAbs(abs);
          if (bytes.length > MAX_IMAGE_BYTES) {
            if (alive) commit({ kind, error: '图片过大（>8MB），可在访达中打开。' });
            return;
          }
          const dataUrl = await readImageDataUrl(abs);
          let text: string | undefined;
          try {
            text = await readTextFileAbs(abs);
          } catch {
            /* 拿不到源码不影响当前视图 */
          }
          if (alive) commit({ kind, dataUrl, text });
          return;
        }
        if (kind === 'document') {
          const bytes = await readBytesAbs(abs);
          if (bytes.length > MAX_TEXT_BYTES) {
            if (alive) commit({ kind, error: '文档过大（>2MB），可在访达中打开。' });
            return;
          }
          const rendered = await renderDocumentBytes(abs, bytes);
          if (rendered.html) {
            if (alive) commit({ kind, docHtml: rendered.html });
          } else {
            if (alive) commit({ kind, text: rendered.text || '（未抽取到文本内容）' });
          }
          return;
        }
        // html / markdown / text
        const text = await readTextFileAbs(abs);
        const clipped =
          text.length > MAX_TEXT_BYTES
            ? text.slice(0, MAX_TEXT_BYTES) + '\n\n…（已截断，仅预览前 2MB）'
            : text;
        if (alive) commit({ kind, text: clipped });
      } catch (e) {
        // 优雅降级：先判断文件是否还在磁盘上。
        // 不存在 → 多半是生成过程的中间/临时产物（脚本写完就删），给友好提示而非冷冰冰「读取失败」。
        // 真读取报错（存在但读不了）→ 才显示错误详情。
        let notFound = false;
        try {
          const abs = await expandPath(path);
          notFound = !(await existsPath(abs));
        } catch {
          /* 存在性判断本身失败（多为非 Tauri）→ 按普通错误处理 */
        }
        if (alive) {
          commit(
            notFound
              ? { kind, notFound: true }
              : { kind, error: e instanceof Error ? e.message : '读取失败' },
          );
        }
      }
    })();

    function commit(next: Loaded) {
      lastRef.current = next;
      setLoaded(next);
      setLoading(false);
    }

    return () => {
      alive = false;
    };
    // reloadToken 进依赖：agent 改动此文件时重读
  }, [path, reloadToken]);

  // 切换预览的文件时，清掉上一份 + 复位所有开关
  useEffect(() => {
    lastRef.current = null;
    setLoaded(null);
    setHtmlSource(false);
    setSelectedIdx(-1);
    setDiffMode(false);
    setVerMenuOpen(false);
  }, [path]);

  // 文件实时刷新到新版本时，若用户正停在「当前」，让选择跟着回到当前
  useEffect(() => {
    if (selectedIdx === -1) setVerMenuOpen(false);
  }, [reloadToken, selectedIdx]);

  const openExternal = async () => {
    try {
      const abs = await expandPath(path);
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
      await revealItemInDir(abs);
    } catch {
      /* ignore */
    }
  };

  const kind = loaded?.kind ?? previewKind(path);
  const isHtml = kind === 'html';
  const versionable = kind === 'html' || kind === 'markdown' || kind === 'svg' || kind === 'text';
  const vers = versions ?? [];
  const hasVersions = versionable && vers.length >= 1;

  // 当前实时内容（用于「当前」这一档的对比基线）
  const currentContent = loaded?.text ?? '';
  // 选中版本（-1 = 当前）
  const selectedVersion = selectedIdx >= 0 && selectedIdx < vers.length ? vers[selectedIdx] : null;

  // 对比：目标 = 选中版本内容；基线 = 更老一版
  const diff = useMemo(() => {
    if (!diffMode || !hasVersions) return null;
    const targetContent = selectedVersion ? selectedVersion.content : currentContent;
    const baseContent =
      selectedIdx === -1
        ? (vers.length ? vers[vers.length - 1].content : '')
        : (selectedIdx > 0 ? vers[selectedIdx - 1].content : '');
    const lines = lineDiff(baseContent, targetContent);
    return { lines, stats: diffStats(lines) };
  }, [diffMode, hasVersions, selectedVersion, selectedIdx, currentContent, vers]);

  const toggleDiff = () => {
    setDiffMode((on) => {
      const next = !on;
      // 打开对比且当前停在「当前」→ 自动跳到最新快照，展示「最近一次改动」的 diff
      if (next && selectedIdx === -1 && vers.length >= 1) setSelectedIdx(vers.length - 1);
      return next;
    });
    setVerMenuOpen(false);
  };

  const selectorLabel = selectedVersion
    ? `${fmtTime(selectedVersion.ts)}`
    : '当前';

  const KindIcon = kindIcon(kind);

  return (
    <div className="h-full flex flex-col bg-[color:var(--color-canvas)]">
      {/* 画布工具栏 */}
      <div className="shrink-0 flex items-center gap-1 px-2.5 h-11 border-b border-[color:var(--color-line)] bg-[color:var(--color-surface)]">
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 p-1.5 rounded-[8px] text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface-alt)] hover:text-[color:var(--color-ink-700)] transition-colors"
          title="返回列表"
        >
          <ArrowLeft size={15} />
        </button>
        <div className="shrink-0 w-6 h-6 rounded-[8px] bg-[color:var(--color-surface-alt)] flex items-center justify-center text-[color:var(--color-ink-500)]">
          <KindIcon size={13} />
        </div>
        <div
          className="flex-1 min-w-0 text-[13px] font-semibold text-[color:var(--color-ink-900)] truncate"
          title={path}
        >
          {baseName(path)}
        </div>

        {/* 版本选择器（文本类且有历史版本时） */}
        {hasVersions && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setVerMenuOpen((v) => !v)}
              className={`flex items-center gap-1 h-6 px-1.5 rounded text-[11px] font-medium transition-colors ${
                selectedIdx !== -1
                  ? 'text-[color:var(--color-duck-600)] bg-[color:var(--color-surface)]'
                  : 'text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface)] hover:text-[color:var(--color-ink-700)]'
              }`}
              title="历史版本"
            >
              <History size={12} />
              <span className="max-w-[64px] truncate">{selectorLabel}</span>
            </button>
            {verMenuOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setVerMenuOpen(false)} />
                <div className="absolute right-0 top-7 z-20 w-[168px] max-h-[280px] overflow-y-auto rounded-[8px] border border-[color:var(--color-line)] bg-[color:var(--color-surface)] shadow-[var(--shadow-float)] py-1">
                  <VerOption
                    label="当前（实时）"
                    active={selectedIdx === -1}
                    onClick={() => {
                      setSelectedIdx(-1);
                      setVerMenuOpen(false);
                    }}
                  />
                  {vers
                    .map((v, i) => ({ v, i }))
                    .reverse()
                    .map(({ v, i }) => (
                      <VerOption
                        key={i}
                        label={`${fmtTime(v.ts)} · ${v.op === 'write' ? '写入' : '编辑'}`}
                        active={selectedIdx === i}
                        onClick={() => {
                          setSelectedIdx(i);
                          setVerMenuOpen(false);
                        }}
                      />
                    ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* 对比按钮 */}
        {hasVersions && (
          <button
            type="button"
            onClick={toggleDiff}
            className={`p-1 rounded transition-colors ${
              diffMode
                ? 'text-[color:var(--color-duck-600)] bg-[color:var(--color-surface)]'
                : 'text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface)] hover:text-[color:var(--color-ink-700)]'
            }`}
            title={diffMode ? '退出对比' : '与上一版对比'}
          >
            <GitCompare size={13} />
          </button>
        )}

        {isHtml && !loaded?.error && !diffMode && (
          <button
            type="button"
            onClick={() => setHtmlSource((v) => !v)}
            className="p-1.5 rounded-[8px] text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface-alt)] hover:text-[color:var(--color-ink-700)] transition-colors"
            title={htmlSource ? '看渲染效果' : '看源码'}
          >
            {htmlSource ? <Eye size={13} /> : <Code2 size={13} />}
          </button>
        )}
        <span className="mx-0.5 w-px h-4 bg-[color:var(--color-line)]" />
        {onToggleMaximize && (
          <button
            type="button"
            onClick={onToggleMaximize}
            className="p-1.5 rounded-[8px] text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface-alt)] hover:text-[color:var(--color-ink-700)] transition-colors"
            title={maximized ? '还原画布' : '展开画布'}
          >
            {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        )}
        <button
          type="button"
          onClick={openExternal}
          className="p-1.5 rounded-[8px] text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface-alt)] hover:text-[color:var(--color-ink-700)] transition-colors"
          title="在访达中显示"
        >
          <ExternalLink size={13} />
        </button>
      </div>

      {/* 对比模式子标题：基线 → 目标 + 增删统计 */}
      {diffMode && diff && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[color:var(--color-line)] text-[11px] text-[color:var(--color-ink-300)]">
          <GitCompare size={11} />
          <span className="truncate">
            {selectedIdx === -1
              ? '最新快照 → 当前'
              : selectedIdx > 0
                ? '上一版 → 选中版本'
                : '初始 → 选中版本'}
          </span>
          <span className="ml-auto shrink-0 tabular-nums">
            <span className="text-[color:var(--color-success)]">+{diff.stats.added}</span>{' '}
            <span className="text-[color:var(--color-danger)]">-{diff.stats.removed}</span>
          </span>
        </div>
      )}

      {/* 内容 */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {loading && !loaded ? (
          <SkeletonDoc lines={7} />
        ) : loaded?.notFound ? (
          <NotFoundState onReveal={openExternal} />
        ) : loaded?.error ? (
          <div className="text-[11px] text-[color:var(--color-ink-300)] leading-relaxed py-4 px-3">{loaded.error}</div>
        ) : diffMode && diff ? (
          <DiffView lines={diff.lines} />
        ) : (
          <PreviewBody loaded={loaded!} htmlSource={htmlSource} version={selectedVersion} />
        )}
      </div>
    </div>
  );
}

/** 文件已不存在（多为生成过程中间产物）的优雅降级视图 —— 友好提示 + 在访达中显示 */
function NotFoundState({ onReveal }: { onReveal: () => void }) {
  return (
    <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="w-11 h-11 rounded-[14px] bg-[color:var(--color-surface-alt)] flex items-center justify-center text-[color:var(--color-ink-300)]">
        <FileX2 size={20} />
      </div>
      <div className="text-[12px] text-[color:var(--color-ink-500)] leading-relaxed max-w-[280px]">
        该文件已不存在或被移动
        <br />
        <span className="text-[11px] text-[color:var(--color-ink-300)]">
          可能是生成过程的中间文件（脚本临时产物），最终交付物请在文件列表里查看。
        </span>
      </div>
      <button
        type="button"
        onClick={onReveal}
        className="flex items-center gap-1.5 h-7 px-2.5 rounded-[8px] text-[11px] font-medium text-[color:var(--color-ink-500)] bg-[color:var(--color-surface-alt)] hover:text-[color:var(--color-ink-700)] transition-colors"
      >
        <ExternalLink size={12} /> 在访达中显示
      </button>
    </div>
  );
}

function VerOption({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full flex items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] transition-colors ${
        active
          ? 'text-[color:var(--color-duck-600)] font-medium'
          : 'text-[color:var(--color-ink-700)] hover:bg-[color:var(--color-surface-alt)]'
      }`}
    >
      <span className="shrink-0 w-3">{active && <Check size={11} />}</span>
      <span className="truncate">{label}</span>
    </button>
  );
}

function PreviewBody({
  loaded,
  htmlSource,
  version,
}: {
  loaded: Loaded;
  htmlSource: boolean;
  version: FileVersionSnapshot | null;
}) {
  const { kind } = loaded;

  // 选中历史版本时，用该版本内容渲染（html/md/svg/text）
  if (version) {
    if (kind === 'html' && !htmlSource) {
      return (
        <iframe
          title="预览（历史版本）"
          className="w-full h-full border-0 bg-white"
          sandbox="allow-scripts allow-popups"
          srcDoc={version.content}
        />
      );
    }
    if (kind === 'svg') {
      return (
        <iframe
          title="预览（历史版本）"
          className="w-full h-full border-0 bg-white"
          sandbox="allow-popups"
          srcDoc={version.content}
        />
      );
    }
    if (kind === 'markdown') {
      return (
        <div className="h-full overflow-auto px-4 py-5">
          <div className="max-w-[760px] mx-auto">
            <MarkdownContent content={version.content} className="text-[13px] leading-[1.7]" />
          </div>
        </div>
      );
    }
    // html 源码 / text
    return (
      <div className="h-full overflow-auto px-4 py-4">
        <pre className="max-w-[900px] mx-auto text-[12px] leading-[1.6] text-[color:var(--color-ink-700)] whitespace-pre-wrap break-words font-mono">
          {version.content}
        </pre>
      </div>
    );
  }

  // ===== 当前（实时磁盘）视图 =====
  if (kind === 'html' && !htmlSource) {
    return (
      <iframe
        title="预览"
        className="w-full h-full border-0 bg-white"
        // allow-scripts 让图表/图纸的内联 JS 能跑；不给 allow-same-origin，与主应用隔离
        sandbox="allow-scripts allow-popups"
        srcDoc={loaded.text || ''}
      />
    );
  }

  if ((kind === 'image' || kind === 'svg') && loaded.dataUrl) {
    return (
      <div className="h-full overflow-auto p-6 flex items-start justify-center">
        <img
          src={loaded.dataUrl}
          alt="预览"
          className="max-w-full h-auto rounded-[10px] shadow-[var(--shadow-float)]"
        />
      </div>
    );
  }

  if (kind === 'markdown') {
    return (
      <div className="h-full overflow-auto px-4 py-5">
        <div className="max-w-[760px] mx-auto">
          <MarkdownContent content={loaded.text || ''} className="text-[13px] leading-[1.7]" />
        </div>
      </div>
    );
  }

  // docx / xlsx 格式化 HTML（本地产物、无脚本；样式见 global.css .duck-doc-html）
  // 画布上居中成「一页纸」：白面板 + 边框 + 阴影，两侧留白，不再顶格挤。
  if (kind === 'document' && loaded.docHtml) {
    return (
      <div className="h-full overflow-auto px-4 py-5">
        <div className="max-w-[800px] mx-auto bg-[color:var(--color-surface)] border border-[color:var(--color-line)] rounded-[14px] shadow-[var(--shadow-card)] px-7 py-7">
          <div className="duck-doc-html" dangerouslySetInnerHTML={{ __html: loaded.docHtml }} />
        </div>
      </div>
    );
  }

  // html 源码 / pdf 文本 / text → 纯文本
  return (
    <div className="h-full overflow-auto px-4 py-4">
      <pre className="max-w-[900px] mx-auto text-[12px] leading-[1.6] text-[color:var(--color-ink-700)] whitespace-pre-wrap break-words font-mono">
        {loaded.text || ''}
      </pre>
    </div>
  );
}

/** 统一 diff 视图：+/- 着色的行级对比 */
function DiffView({ lines }: { lines: import('../engine/line-diff').DiffLine[] }) {
  if (lines.length === 0) {
    return (
      <div className="px-4 py-8 text-center text-[11px] text-[color:var(--color-ink-300)] leading-relaxed">
        两个版本内容相同
        <br />
        没有可对比的差异
      </div>
    );
  }
  return (
    <div className="h-full overflow-auto py-1 font-mono text-[11px] leading-[1.55]">
      {lines.map((l, i) => {
        const cls =
          l.op === 'add'
            ? 'bg-[color:var(--color-success)]/12 text-[color:var(--color-ink-900)]'
            : l.op === 'del'
              ? 'bg-[color:var(--color-danger)]/12 text-[color:var(--color-ink-900)]'
              : 'text-[color:var(--color-ink-500)]';
        const sign = l.op === 'add' ? '+' : l.op === 'del' ? '-' : ' ';
        const signCls =
          l.op === 'add'
            ? 'text-[color:var(--color-success)]'
            : l.op === 'del'
              ? 'text-[color:var(--color-danger)]'
              : 'text-[color:var(--color-ink-200)]';
        return (
          <div key={i} className={`flex px-2 ${cls}`}>
            <span className={`shrink-0 w-3 select-none ${signCls}`}>{sign}</span>
            <span className="whitespace-pre-wrap break-words flex-1 min-w-0">{l.text || ' '}</span>
          </div>
        );
      })}
    </div>
  );
}
