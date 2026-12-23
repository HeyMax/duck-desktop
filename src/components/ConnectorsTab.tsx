/**
 * v0.4-R: Connectors & Automation Settings Tab
 *
 * 3 个 section：
 *   - MCP Servers (v0.4-R1) — CRUD MCP server 配置（stdio + HTTP transport）
 *   - Schedules (v0.4-R2) — view scheduled wakeups + delete/toggle（不支持 add，agent 用 schedule_wakeup tool）
 *   - Hooks (v0.4-R3) — CRUD 3 个事件的 shell 钩子
 *
 * 所有编辑都直接修改 settings/schedules，立刻持久化。Settings 顶层 onSave 处理 settings；
 * schedules 走自己的 saveSchedules（独立文件 .duck/schedules.json）。
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Plug, Plus, Trash2, X, Power, Globe, Terminal, ChevronDown, ChevronRight, AlertCircle,
  Clock, Webhook, RefreshCw, ShieldCheck, Activity, Square,
} from 'lucide-react';
import type { DuckSettings, McpServerConfig } from '../engine/types';
import type { ScheduledWakeup } from '../engine/scheduler';
import type { HookConfig, HookEvent } from '../engine/hooks';
import type { PermissionRule, PermissionAction } from '../engine/permission-rules';
import { listMcpServers, listMcpTools, getMcpServerHealth, type McpServerHealth } from '../engine/mcp';
import { loadSchedules, deleteSchedule as deleteSchedFn, updateSchedule } from '../engine/scheduler';
import { listBgSubagents, killBgSubagent } from '../engine/bg-subagent';
import { listSavedWorkflows, deleteWorkflow, type SavedWorkflow } from '../engine/workflow';
import { listInstalledBazaarArtifacts, checkBazaarUpdates, upgradeBazaarArtifact, type UpdateCheckResult } from '../engine/bazaar';
import { BazaarBrowser } from './BazaarBrowser';

interface ConnectorsTabProps {
  draft: DuckSettings;
  setDraft: (s: DuckSettings) => void;
  /** v0.5.2-κ「立即使用」：达巴扎装完角色一键雇员工，App 负责切到该员工对话 */
  onUseRole?: (employee: import('../engine/types').Employee) => void;
}

export function ConnectorsTab({ draft, setDraft, onUseRole }: ConnectorsTabProps) {
  return (
    <div className="flex flex-col gap-6">
      <McpServersSection draft={draft} setDraft={setDraft} />
      <SchedulesSection />
      <HooksSection draft={draft} setDraft={setDraft} />
      <PermissionRulesSection draft={draft} setDraft={setDraft} />
      <BackgroundTasksSection />
      <WorkflowsSection draft={draft} setDraft={setDraft} onUseRole={onUseRole} />
    </div>
  );
}

// ============ v0.5.1-B: Saved Workflows viewer ============

function WorkflowsSection({ draft, setDraft, onUseRole }: ConnectorsTabProps) {
  const [list, setList] = useState<SavedWorkflow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedSource, setExpandedSource] = useState<string | null>(null);
  // v0.5.2-α: 达巴扎 browser modal 开关
  const [bazaarOpen, setBazaarOpen] = useState(false);
  // v0.5.2-η: 升级检测结果
  const [updates, setUpdates] = useState<UpdateCheckResult[]>([]);
  const [updatesChecked, setUpdatesChecked] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setList(await listSavedWorkflows());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // v0.5.2-η: list 刷新后异步查升级
  useEffect(() => {
    if (!list.length) return;
    (async () => {
      try {
        const installed = await listInstalledBazaarArtifacts();
        if (installed.length === 0) {
          setUpdates([]);
          setUpdatesChecked(true);
          return;
        }
        const results = await checkBazaarUpdates(installed);
        setUpdates(results);
        setUpdatesChecked(true);
      } catch { /* ignore */ }
    })();
  }, [list]);

  const pendingUpdates = useMemo(() => updates.filter((u) => u.hasUpdate), [updates]);

  const handleUpgrade = useCallback(async (kind: 'workflow' | 'pet' | 'role', sourceName: string, latest: string) => {
    const warn = kind === 'role'
      ? '角色定义会被服务端最新版本覆盖（你对该角色的本地改动会丢失；雇的员工与记忆不受影响）。'
      : '本地脚本会被服务端最新版本覆盖（runCount 重置为 0）。';
    if (!confirm(`升级 ${kind} "${sourceName}" 到 v${latest}？\n${warn}`)) return;
    try {
      await upgradeBazaarArtifact(kind, sourceName);
      await refresh();
      alert(`已升级到 v${latest}`);
    } catch (e) {
      alert(`升级失败: ${(e as Error).message}`);
    }
  }, [refresh]);

  const handleDelete = useCallback(async (name: string) => {
    if (!confirm(`删除 saved workflow "${name}"？此操作不可撤销。`)) return;
    try {
      await deleteWorkflow(name);
      await refresh();
    } catch (e) {
      alert(`删除失败: ${(e as Error).message}`);
    }
  }, [refresh]);

  return (
    <section className="rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-surface)] p-4">
      <header className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Activity size={14} className="text-[color:var(--color-ink-500)]" />
          <h3 className="text-[13px] font-medium text-[color:var(--color-ink-800)]">Saved Workflows</h3>
          <span className="text-[11px] text-[color:var(--color-ink-300)]">{list.length}</span>
        </div>
        <div className="flex items-center gap-2">
          {/* v0.5.2-α: 浏览达巴扎入口 */}
          <button
            type="button"
            onClick={() => setBazaarOpen(true)}
            className="text-[11px] px-2 py-1 rounded-md bg-[color:var(--color-duck-100)] text-[color:var(--color-duck-700)] hover:bg-[color:var(--color-duck-200)] flex items-center gap-1"
            title="浏览达巴扎 · 装第三方 workflow"
          >
            浏览达巴扎
          </button>
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="p-1 rounded hover:bg-[color:var(--color-line-soft)] transition-colors disabled:opacity-40"
            title="刷新"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>
      {/* v0.5.2-α: bazaar modal */}
      <BazaarBrowser
        open={bazaarOpen}
        onClose={() => setBazaarOpen(false)}
        onInstalled={() => refresh()}
        onUseRole={onUseRole}
      />
      {/* v0.5.2-η: 升级提示 */}
      {updatesChecked && pendingUpdates.length > 0 && (
        <div className="mb-3 p-3 rounded-md bg-[color:var(--color-duck-50)] border border-[color:var(--color-duck-200)]">
          <div className="text-[11px] text-[color:var(--color-duck-700)] font-medium mb-2 flex items-center gap-1">
            ⬆ {pendingUpdates.length} 个 artifact 有更新
          </div>
          <div className="flex flex-col gap-1">
            {pendingUpdates.map((u) => (
              <div key={`${u.kind}-${u.localName}`} className="flex items-center gap-2 text-[11px]">
                <code className="font-mono text-[11px] text-[color:var(--color-duck-600)]">
                  {u.kind === 'workflow' ? '/wf-' : u.kind === 'pet' ? 'pet:' : '角色:'}{u.localName}
                </code>
                <span className="text-[color:var(--color-ink-500)]">
                  v{u.currentVersion} → <strong>v{u.latestVersion}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => handleUpgrade(u.kind, u.localName, u.latestVersion || '')}
                  className="ml-auto text-[11px] px-2 py-0.5 rounded bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] hover:bg-[color:var(--color-duck-600)]"
                >
                  升级
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="text-[11px] text-[color:var(--color-ink-300)] mb-3 leading-relaxed">
        用 <code className="font-mono">/wf-&lt;name&gt;</code> 直接跑保存过的 workflow。Agent 也可调 <code className="font-mono">save_workflow_script</code> 把跑过的脚本保存到此。
      </p>
      {/* v0.5.1-K: workflow sandbox toggle */}
      <label className="flex items-center gap-2 text-[11px] text-[color:var(--color-ink-700)] py-1.5 px-2 mb-2 rounded-md bg-[color:var(--color-line-soft)]">
        <input
          type="checkbox"
          checked={draft.workflowSandbox === 'worker'}
          onChange={(e) => setDraft({ ...draft, workflowSandbox: e.target.checked ? 'worker' : 'inline' })}
          className="rounded"
        />
        <span className="flex-1">
          <strong>Sandbox user workflows in Web Worker</strong>{' '}
          <span className="text-[color:var(--color-ink-500)]">— user-saved workflow 跑在隔离 worker（无 window/Tauri 访问）。bundled 出厂示例不受影响。共享自第三方时建议开启。</span>
        </span>
      </label>
      {/* v0.5.2-θ: 达巴扎 mock mode toggle（debug 用） */}
      <label className="flex items-center gap-2 text-[11px] text-[color:var(--color-ink-700)] py-1.5 px-2 mb-3 rounded-md bg-[color:var(--color-line-soft)]">
        <input
          type="checkbox"
          checked={!!draft.bazaarMockMode}
          onChange={(e) => setDraft({ ...draft, bazaarMockMode: e.target.checked || undefined })}
          className="rounded"
        />
        <span className="flex-1">
          <strong>达巴扎 mock mode</strong>{' '}
          <span className="text-[color:var(--color-ink-500)]">— 不勾走真 server（dairadar.cn/dabazaar/api/v1/，8 wf + 2 bundle 已上线）；勾上看 2 个本地 demo（dev / 离线测试 / server down 时切）。</span>
        </span>
      </label>
      {error && (
        <div className="mb-3 p-2 rounded bg-red-50 text-[11px] text-red-700">
          {error}
        </div>
      )}
      {list.length === 0 && !loading && !error && (
        <div className="text-[11px] text-[color:var(--color-ink-300)] py-4 text-center">
          暂无 saved workflow。让 agent 跑过 workflow 后用 save_workflow_script 保存即可。
        </div>
      )}
      {list.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {list.map((wf) => (
            <div
              key={wf.name}
              className="rounded-[10px] border border-[color:var(--color-line-soft)] bg-[color:var(--color-surface)] overflow-hidden"
            >
              <div className="flex items-center gap-2 px-3 py-2">
                <button
                  type="button"
                  onClick={() => setExpandedSource(expandedSource === wf.name ? null : wf.name)}
                  className="p-0.5 rounded hover:bg-[color:var(--color-line-soft)] transition-colors"
                  title={expandedSource === wf.name ? '收起源码' : '展开源码'}
                >
                  {expandedSource === wf.name ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
                <code className="font-mono text-[11px] text-[color:var(--color-duck-600)] shrink-0">
                  /wf-{wf.name}
                </code>
                {wf.bundled && (
                  <span
                    className="text-[11px] px-1 py-0.5 rounded bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-500)] shrink-0 uppercase tracking-wide"
                    title="出厂自带示例 workflow（不可删除；user 保存同名即可覆盖）"
                  >
                    bundled
                  </span>
                )}
                <span className="text-[12px] text-[color:var(--color-ink-700)] truncate flex-1">
                  {wf.description || '(no description)'}
                </span>
                {!wf.bundled && (
                  <span className="text-[11px] text-[color:var(--color-ink-300)] shrink-0" title={`updated ${wf.updatedAt}`}>
                    {wf.runCount}× · {wf.updatedAt.slice(0, 10)}
                  </span>
                )}
                {!wf.bundled && (
                  <button
                    type="button"
                    onClick={() => handleDelete(wf.name)}
                    className="p-1 rounded hover:bg-red-50 text-red-600 transition-colors"
                    title="删除"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
              {expandedSource === wf.name && (
                <pre className="text-[11px] font-mono bg-[color:var(--color-line-soft)] px-3 py-2 overflow-x-auto whitespace-pre-wrap max-h-60">
                  {wf.script}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ============ v0.4-X: Background Tasks viewer ============

interface BgBashItem {
  bg_id: string;
  command: string;
  status: 'running' | 'done' | 'killed';
  started_at_ms: number;
  duration_ms: number | null;
  exit_code: number | null;
}

function BackgroundTasksSection() {
  const [bashList, setBashList] = useState<BgBashItem[]>([]);
  const [subList, setSubList] = useState(listBgSubagents());
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      // bg bash
      const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
      if (isTauri) {
        const { invoke } = await import('@tauri-apps/api/core');
        const list = await invoke<BgBashItem[]>('bg_list');
        setBashList(list.sort((a, b) => b.started_at_ms - a.started_at_ms));
      }
      // bg subagents (module-level state，同步读)
      setSubList(listBgSubagents().sort((a, b) => b.startedAtMs - a.startedAtMs));
    } catch (err) {
      console.warn('[bg viewer] refresh failed', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (expanded) refresh();
  }, [expanded, refresh]);

  // expanded 时自动每 5s 刷新一次
  useEffect(() => {
    if (!expanded) return;
    const interval = setInterval(refresh, 5_000);
    return () => clearInterval(interval);
  }, [expanded, refresh]);

  const killBash = async (bgId: string) => {
    if (!confirm(`kill bg bash 命令 ${bgId.slice(0, 16)}…？`)) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('bg_kill', { bgId });
      refresh();
    } catch (err) {
      alert(`kill 失败: ${(err as Error).message}`);
    }
  };

  const killSub = (id: string) => {
    if (!confirm(`kill bg sub-agent ${id.slice(0, 20)}…？`)) return;
    killBgSubagent(id);
    refresh();
  };

  const totalRunning = bashList.filter((b) => b.status === 'running').length
    + subList.filter((s) => s.status === 'running').length;

  return (
    <section className="flex flex-col gap-3">
      <header
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center justify-between cursor-pointer"
      >
        <h3 className="text-[13px] font-medium text-[color:var(--color-ink-900)] flex items-center gap-1.5">
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Activity size={14} className="text-[color:var(--color-ink-500)]" />
          Background Tasks
          <span className="text-[11px] text-[color:var(--color-ink-300)] font-normal ml-1">
            ({totalRunning} 个运行中 / {bashList.length + subList.length} 总)
          </span>
        </h3>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); refresh(); }}
          disabled={loading}
          className="text-[11px] px-2 py-1 rounded-md text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)] flex items-center gap-1"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : ''} /> 刷新
        </button>
      </header>

      {expanded && (
        <>
          <p className="text-[11px] text-[color:var(--color-ink-500)]">
            agent 跑的后台命令 + sub-agent 实时状态。展开时每 5s 自动刷新。这里能 kill 跑死的任务。
          </p>

          {/* Bash bg */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-[color:var(--color-ink-700)]">
              Bash 命令 <span className="text-[color:var(--color-ink-300)]">({bashList.length})</span>
            </span>
            {bashList.length === 0 ? (
              <div className="text-[11px] text-[color:var(--color-ink-300)] text-center py-2">暂无 bg bash 命令</div>
            ) : (
              bashList.map((b) => (
                <BgBashRow key={b.bg_id} item={b} onKill={() => killBash(b.bg_id)} />
              ))
            )}
          </div>

          {/* Sub-agent bg */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-[color:var(--color-ink-700)]">
              Sub-agents <span className="text-[color:var(--color-ink-300)]">({subList.length})</span>
            </span>
            {subList.length === 0 ? (
              <div className="text-[11px] text-[color:var(--color-ink-300)] text-center py-2">暂无 bg sub-agent</div>
            ) : (
              subList.map((s) => (
                <BgSubRow key={s.id} sub={s} onKill={() => killSub(s.id)} />
              ))
            )}
          </div>
        </>
      )}
    </section>
  );
}

function BgBashRow({ item, onKill }: { item: BgBashItem; onKill: () => void }) {
  const statusColor = item.status === 'running' ? 'text-[color:var(--color-duck-600)]'
    : item.status === 'done' ? 'text-[color:var(--color-ink-500)]'
    : 'text-[color:var(--color-danger)]';
  const durTag = item.duration_ms !== null ? ` ${item.duration_ms}ms` : '';
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 rounded border bg-[color:var(--color-canvas)] border-[color:var(--color-line)]">
      <span className={`text-[11px] font-bold uppercase w-12 ${statusColor}`}>{item.status}</span>
      <div className="flex flex-col flex-1 min-w-0">
        <div className="text-[11px] font-mono text-[color:var(--color-ink-900)] truncate">{item.command}</div>
        <div className="text-[11px] text-[color:var(--color-ink-500)]">
          {item.bg_id.slice(0, 20)}…{durTag}
          {item.exit_code !== null && ` · exit=${item.exit_code}`}
        </div>
      </div>
      {item.status === 'running' && (
        <button
          type="button"
          onClick={onKill}
          title="kill"
          className="p-1 rounded text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] hover:bg-[color:var(--color-line-soft)]"
        >
          <Square size={11} />
        </button>
      )}
    </div>
  );
}

function BgSubRow({ sub, onKill }: { sub: ReturnType<typeof listBgSubagents>[number]; onKill: () => void }) {
  const statusColor = sub.status === 'running' ? 'text-[color:var(--color-duck-600)]'
    : sub.status === 'done' ? 'text-[color:var(--color-ink-500)]'
    : 'text-[color:var(--color-danger)]';
  const durTag = sub.durationMs !== undefined ? ` ${sub.durationMs}ms` : '';
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 rounded border bg-[color:var(--color-canvas)] border-[color:var(--color-line)]">
      <span className={`text-[11px] font-bold uppercase w-12 ${statusColor}`}>{sub.status}</span>
      <div className="flex flex-col flex-1 min-w-0">
        <div className="text-[11px] text-[color:var(--color-ink-900)] truncate">
          [{sub.subagentType}] {sub.task.slice(0, 80)}{sub.task.length > 80 ? '…' : ''}
        </div>
        <div className="text-[11px] text-[color:var(--color-ink-500)]">
          {sub.id.slice(0, 30)}…{durTag}
        </div>
      </div>
      {sub.status === 'running' && (
        <button
          type="button"
          onClick={onKill}
          title="kill"
          className="p-1 rounded text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] hover:bg-[color:var(--color-line-soft)]"
        >
          <Square size={11} />
        </button>
      )}
    </div>
  );
}

// ============ R1: MCP Servers ============

function McpServersSection({ draft, setDraft }: ConnectorsTabProps) {
  const servers = draft.mcpServers || [];
  const [adding, setAdding] = useState(false);
  const [runningStatus, setRunningStatus] = useState<Record<string, { tools: number } | 'error'>>({});
  /** v0.5.1-C: health snapshot per server */
  const [healthMap, setHealthMap] = useState<Record<string, McpServerHealth>>({});

  // 刷一次当前运行状态（spawned + tools 数 + health）
  const refreshStatus = useCallback(async () => {
    try {
      const running = await listMcpServers();
      const status: Record<string, { tools: number } | 'error'> = {};
      const health: Record<string, McpServerHealth> = {};
      for (const name of running) {
        try {
          const tools = await listMcpTools(name);
          status[name] = { tools: tools.length };
        } catch {
          status[name] = 'error';
        }
        const h = await getMcpServerHealth(name);
        if (h) health[name] = h;
      }
      setRunningStatus(status);
      setHealthMap(health);
    } catch {
      /* ignore — non-Tauri env */
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  const updateAt = (idx: number, patch: Partial<McpServerConfig>) => {
    const next = [...servers];
    next[idx] = { ...next[idx], ...patch };
    setDraft({ ...draft, mcpServers: next });
  };
  const removeAt = (idx: number) => {
    if (!confirm(`删除 MCP server "${servers[idx].name}"？`)) return;
    setDraft({ ...draft, mcpServers: servers.filter((_, i) => i !== idx) });
  };
  const addNew = (cfg: McpServerConfig) => {
    setDraft({ ...draft, mcpServers: [...servers, cfg] });
    setAdding(false);
  };

  return (
    <section className="flex flex-col gap-3">
      <header className="flex items-center justify-between">
        <h3 className="text-[13px] font-medium text-[color:var(--color-ink-900)] flex items-center gap-1.5">
          <Plug size={14} className="text-[color:var(--color-ink-500)]" />
          MCP Servers
          <span className="text-[11px] text-[color:var(--color-ink-300)] font-normal ml-1">
            ({servers.length} 配置 / {Object.keys(runningStatus).length} 运行中)
          </span>
        </h3>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={refreshStatus}
            className="text-[11px] px-2 py-1 rounded-md text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)] flex items-center gap-1"
            title="刷新运行状态"
          >
            <RefreshCw size={11} /> 刷新
          </button>
          {!adding && (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="text-[11px] px-2 py-1 rounded-md bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] hover:bg-[color:var(--color-duck-600)] flex items-center gap-1"
            >
              <Plus size={11} /> 添加
            </button>
          )}
        </div>
      </header>

      <p className="text-[11px] text-[color:var(--color-ink-500)]">
        MCP server 暴露的 tools / resources / prompts 自动加入 agent 工具集。stdio 走 spawn 子进程；HTTP 走 POST JSON-RPC。**修改即时生效**（diff: stop removed / spawn new）。
      </p>
      {/* v0.5.1-I: Lazy MCP toggle — 多 server 多 tool 时省 system prompt token */}
      <label className="flex items-center gap-2 text-[11px] text-[color:var(--color-ink-700)] py-1.5 px-2 rounded-md bg-[color:var(--color-line-soft)]">
        <input
          type="checkbox"
          checked={!!draft.mcpLazyLoad}
          onChange={(e) => setDraft({ ...draft, mcpLazyLoad: e.target.checked })}
          className="rounded"
        />
        <span className="flex-1">
          <strong>Lazy load MCP tools</strong>{' '}
          <span className="text-[color:var(--color-ink-500)]">— agent 只见 mcp_search_tools + mcp_invoke_tool 2 个 meta-tool；多 server (3+) 时省 30k+ token</span>
        </span>
      </label>

      {servers.length === 0 && !adding && (
        <div className="text-[12px] text-[color:var(--color-ink-300)] text-center py-6 border border-dashed border-[color:var(--color-line)] rounded-lg">
          还没配置 MCP server。点上方 + 添加。
        </div>
      )}

      {servers.map((cfg, idx) => (
        <McpServerRow
          key={`${cfg.name}-${idx}`}
          cfg={cfg}
          status={runningStatus[cfg.name]}
          health={healthMap[cfg.name]}
          onUpdate={(patch) => updateAt(idx, patch)}
          onRemove={() => removeAt(idx)}
        />
      ))}

      {adding && <McpServerForm onSubmit={addNew} onCancel={() => setAdding(false)} />}
    </section>
  );
}

function McpServerRow({
  cfg, status, health, onUpdate, onRemove,
}: {
  cfg: McpServerConfig;
  status?: { tools: number } | 'error';
  health?: McpServerHealth;
  onUpdate: (patch: Partial<McpServerConfig>) => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const enabled = cfg.enabled !== false;
  const transport = cfg.url ? 'HTTP' : 'stdio';
  /** v0.5.1-C: 显示 health 圈点
   *  - 灰 = 未启动
   *  - 绿 = stdio 活 / http+sse 已连
   *  - 黄 = http 配了 sseUrl 但未连
   *  - 红 = lastError 非空
   */
  const healthDot = (() => {
    if (!health) return { color: 'bg-gray-300', title: '未启动' };
    if (health.lastError) {
      return { color: 'bg-red-500', title: `错误: ${health.lastError}` };
    }
    if (cfg.url && cfg.sseUrl) {
      // HTTP+SSE: 关注 sseConnected
      if (health.sseConnected) {
        const lastN = health.lastNotificationAtMs > 0
          ? ` · 最近 notification ${new Date(health.lastNotificationAtMs).toLocaleTimeString()}`
          : '';
        return { color: 'bg-green-500', title: `SSE 已连${lastN} · ${health.notificationsBuffered} 待 drain` };
      }
      return { color: 'bg-yellow-500', title: 'SSE 未连接（重试中）' };
    }
    // stdio 或 HTTP without SSE：connected 即活
    return health.connected
      ? { color: 'bg-green-500', title: `${transport} 活跃 · ${health.toolsCount} tools` }
      : { color: 'bg-gray-300', title: '未运行' };
  })();

  if (editing) {
    return (
      <McpServerForm
        initial={cfg}
        onSubmit={(next) => { onUpdate(next); setEditing(false); }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  return (
    <div className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${enabled ? 'bg-[color:var(--color-canvas)] border-[color:var(--color-line)]' : 'bg-[color:var(--color-line-soft)] border-[color:var(--color-line)] opacity-60'}`}>
      <button
        type="button"
        onClick={() => onUpdate({ enabled: !enabled })}
        title={enabled ? '禁用' : '启用'}
        className={`p-1 rounded ${enabled ? 'text-[color:var(--color-duck-600)]' : 'text-[color:var(--color-ink-300)]'} hover:bg-[color:var(--color-line-soft)]`}
      >
        <Power size={13} />
      </button>
      <div className="flex flex-col flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          {/* v0.5.1-C: health indicator dot */}
          <span
            className={`inline-block w-2 h-2 rounded-full ${healthDot.color} shrink-0`}
            title={healthDot.title}
          />
          <span className="text-[12px] font-medium text-[color:var(--color-ink-900)] truncate">{cfg.name}</span>
          <span className="text-[11px] text-[color:var(--color-ink-300)] flex items-center gap-0.5">
            {transport === 'HTTP' ? <Globe size={9} /> : <Terminal size={9} />} {transport}
          </span>
          {status === 'error' && (
            <span className="text-[11px] text-[color:var(--color-danger)] flex items-center gap-0.5">
              <AlertCircle size={9} /> error
            </span>
          )}
          {status && status !== 'error' && (
            <span className="text-[11px] text-[color:var(--color-duck-600)]">{status.tools} tools</span>
          )}
          {health && health.notificationsBuffered > 0 && (
            <span
              className="text-[11px] text-[color:var(--color-duck-600)]"
              title={`${health.notificationsBuffered} SSE notification 待 drain（agent 调 mcp_drain_notifications 拉）`}
            >
              · {health.notificationsBuffered}↓
            </span>
          )}
        </div>
        <div className="text-[11px] text-[color:var(--color-ink-500)] truncate font-mono">
          {transport === 'HTTP' ? cfg.url : `${cfg.command || '?'} ${(cfg.args || []).join(' ')}`}
        </div>
      </div>
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="text-[11px] text-[color:var(--color-ink-500)] hover:text-[color:var(--color-ink-900)] px-2"
      >
        编辑
      </button>
      <button
        type="button"
        onClick={onRemove}
        title="删除"
        className="p-1 rounded text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] hover:bg-[color:var(--color-line-soft)]"
      >
        <Trash2 size={13} />
      </button>
    </div>
  );
}

function McpServerForm({
  initial, onSubmit, onCancel,
}: {
  initial?: McpServerConfig;
  onSubmit: (cfg: McpServerConfig) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name || '');
  const [transport, setTransport] = useState<'stdio' | 'http'>(initial?.url ? 'http' : 'stdio');
  const [command, setCommand] = useState(initial?.command || '');
  const [argsStr, setArgsStr] = useState((initial?.args || []).join(' '));
  const [envStr, setEnvStr] = useState(
    Object.entries(initial?.env || {}).map(([k, v]) => `${k}=${v}`).join('\n'),
  );
  const [url, setUrl] = useState(initial?.url || '');
  const [headersStr, setHeadersStr] = useState(
    Object.entries(initial?.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n'),
  );
  const [sseUrl, setSseUrl] = useState(initial?.sseUrl || '');
  // v0.5.1-M: Streamable HTTP 单端点（2025-03 spec）
  const [streamable, setStreamable] = useState<boolean>(!!initial?.streamable);

  const submit = () => {
    const trimmedName = name.trim();
    if (!trimmedName) { alert('name 必填'); return; }
    if (transport === 'stdio' && !command.trim()) { alert('stdio transport 需要 command'); return; }
    if (transport === 'http' && !url.trim()) { alert('http transport 需要 url'); return; }
    const args = argsStr.trim() ? argsStr.split(/\s+/) : undefined;
    const env: Record<string, string> = {};
    for (const line of envStr.split('\n')) {
      const m = line.match(/^\s*([^=]+?)\s*=\s*(.*)$/);
      if (m) env[m[1]] = m[2];
    }
    const headers: Record<string, string> = {};
    for (const line of headersStr.split('\n')) {
      const m = line.match(/^\s*([^:]+?)\s*:\s*(.*)$/);
      if (m) headers[m[1]] = m[2];
    }
    const cfg: McpServerConfig = transport === 'http'
      ? {
          name: trimmedName,
          url: url.trim(),
          headers: Object.keys(headers).length ? headers : undefined,
          sseUrl: sseUrl.trim() || undefined, // v0.5-α
          streamable: streamable || undefined, // v0.5.1-M
          enabled: initial?.enabled !== false,
        }
      : { name: trimmedName, command: command.trim(), args, env: Object.keys(env).length ? env : undefined, enabled: initial?.enabled !== false };
    onSubmit(cfg);
  };

  return (
    <div className="flex flex-col gap-2 p-3 rounded-lg border border-[color:var(--color-duck-300)] bg-[color:var(--color-canvas)]">
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="server 名（也是工具命名空间，如 github / fs-local）"
          className="flex-1 text-[12px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)]"
        />
        <div className="flex items-center gap-1 text-[11px]">
          <label className="flex items-center gap-1 cursor-pointer">
            <input type="radio" checked={transport === 'stdio'} onChange={() => setTransport('stdio')} /> stdio
          </label>
          <label className="flex items-center gap-1 cursor-pointer">
            <input type="radio" checked={transport === 'http'} onChange={() => setTransport('http')} /> http
          </label>
        </div>
      </div>

      {transport === 'stdio' && (
        <>
          <input
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="command (npx / python3 / /usr/local/bin/xxx)"
            className="text-[12px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
          />
          <input
            type="text"
            value={argsStr}
            onChange={(e) => setArgsStr(e.target.value)}
            placeholder="args (空格分隔，如 -y @modelcontextprotocol/server-github)"
            className="text-[12px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
          />
          <textarea
            value={envStr}
            onChange={(e) => setEnvStr(e.target.value)}
            placeholder="env (一行一个 KEY=VALUE，如 GITHUB_TOKEN=ghp_xxx)"
            className="text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
            rows={3}
          />
        </>
      )}

      {transport === 'http' && (
        <>
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="url (https://api.example.com/mcp)"
            className="text-[12px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
          />
          <textarea
            value={headersStr}
            onChange={(e) => setHeadersStr(e.target.value)}
            placeholder="headers (一行一个 Key: Value，如 Authorization: Bearer xxx)"
            className="text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
            rows={3}
          />
          <input
            type="text"
            value={sseUrl}
            onChange={(e) => setSseUrl(e.target.value)}
            placeholder="sse url 可选 (https://api.example.com/sse) — server→client notifications"
            className="text-[12px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
          />
          {/* v0.5.1-M: Streamable HTTP toggle */}
          <label className="flex items-center gap-2 text-[11px] text-[color:var(--color-ink-700)] py-1.5 px-2 rounded bg-[color:var(--color-line-soft)]">
            <input
              type="checkbox"
              checked={streamable}
              onChange={(e) => setStreamable(e.target.checked)}
              className="rounded"
            />
            <span className="flex-1">
              <strong>Streamable HTTP（MCP 2025-03 spec）</strong>{' '}
              <span className="text-[color:var(--color-ink-500)]">— POST 单端点 Accept 协商；新版 MCP server 选这个</span>
            </span>
          </label>
        </>
      )}

      <div className="flex items-center justify-end gap-2">
        <button type="button" onClick={onCancel} className="text-[11px] px-3 py-1 rounded text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)]">
          取消
        </button>
        <button type="button" onClick={submit} className="text-[11px] px-3 py-1 rounded bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] hover:bg-[color:var(--color-duck-600)]">
          保存
        </button>
      </div>
    </div>
  );
}

// ============ R2: Schedules ============

function SchedulesSection() {
  const [list, setList] = useState<ScheduledWakeup[]>([]);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const items = await loadSchedules();
      setList(items.sort((a, b) => a.fireAt - b.fireAt));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const onDelete = async (id: string, name: string) => {
    if (!confirm(`删除定时任务 "${name}"？`)) return;
    await deleteSchedFn(id);
    refresh();
  };
  const onToggle = async (s: ScheduledWakeup) => {
    await updateSchedule(s.id, { enabled: !s.enabled });
    refresh();
  };

  return (
    <section className="flex flex-col gap-3">
      <header
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center justify-between cursor-pointer"
      >
        <h3 className="text-[13px] font-medium text-[color:var(--color-ink-900)] flex items-center gap-1.5">
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Clock size={14} className="text-[color:var(--color-ink-500)]" />
          Scheduled Wakeups
          <span className="text-[11px] text-[color:var(--color-ink-300)] font-normal ml-1">
            ({list.length} 个)
          </span>
        </h3>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); refresh(); }}
          disabled={loading}
          className="text-[11px] px-2 py-1 rounded-md text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)] flex items-center gap-1"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : ''} /> 刷新
        </button>
      </header>

      {expanded && (
        <>
          <p className="text-[11px] text-[color:var(--color-ink-500)]">
            定时任务由 agent 通过 <code className="text-[11px] bg-[color:var(--color-line-soft)] px-1 rounded">schedule_wakeup</code> 工具创建（不支持手动添加）。这里可暂停 / 删除。
          </p>

          {list.length === 0 ? (
            <div className="text-[12px] text-[color:var(--color-ink-300)] text-center py-4">
              暂无定时任务
            </div>
          ) : (
            list.map((s) => (
              <div key={s.id} className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${s.enabled ? 'bg-[color:var(--color-canvas)] border-[color:var(--color-line)]' : 'bg-[color:var(--color-line-soft)] border-[color:var(--color-line)] opacity-60'}`}>
                <button
                  type="button"
                  onClick={() => onToggle(s)}
                  title={s.enabled ? '禁用' : '启用'}
                  className={`p-1 rounded ${s.enabled ? 'text-[color:var(--color-duck-600)]' : 'text-[color:var(--color-ink-300)]'} hover:bg-[color:var(--color-line-soft)]`}
                >
                  <Power size={13} />
                </button>
                <div className="flex flex-col flex-1 min-w-0">
                  <div className="text-[12px] text-[color:var(--color-ink-900)] truncate">
                    {s.description || s.prompt.slice(0, 60)}
                  </div>
                  <div className="text-[11px] text-[color:var(--color-ink-500)] flex items-center gap-2">
                    <span>下次 {new Date(s.fireAt).toLocaleString('zh-CN')}</span>
                    {s.recurrence && 'everyMs' in s.recurrence && (
                      <span className="text-[color:var(--color-duck-600)]">每 {Math.round(s.recurrence.everyMs / 1000)}s</span>
                    )}
                    {s.recurrence && 'cron' in s.recurrence && (
                      <span className="text-[color:var(--color-duck-600)] font-mono">cron: {s.recurrence.cron}</span>
                    )}
                    <span className="text-[color:var(--color-ink-300)] truncate">emp: {s.employeeId.slice(0, 12)}…</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onDelete(s.id, s.description || s.prompt.slice(0, 20))}
                  className="p-1 rounded text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] hover:bg-[color:var(--color-line-soft)]"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))
          )}
        </>
      )}
    </section>
  );
}

// ============ R3: Hooks ============

const HOOK_EVENTS: HookEvent[] = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse'];

function HooksSection({ draft, setDraft }: ConnectorsTabProps) {
  const hooks = draft.hooks || {};
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState<HookEvent | null>(null);

  const updateEvent = (event: HookEvent, list: HookConfig[]) => {
    setDraft({ ...draft, hooks: { ...hooks, [event]: list.length ? list : undefined } });
  };

  return (
    <section className="flex flex-col gap-3">
      <header
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center justify-between cursor-pointer"
      >
        <h3 className="text-[13px] font-medium text-[color:var(--color-ink-900)] flex items-center gap-1.5">
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Webhook size={14} className="text-[color:var(--color-ink-500)]" />
          Hooks
          <span className="text-[11px] text-[color:var(--color-ink-300)] font-normal ml-1">
            ({Object.values(hooks).reduce((sum, list) => sum + (list?.length || 0), 0)} 个)
          </span>
        </h3>
      </header>

      {expanded && (
        <>
          <p className="text-[11px] text-[color:var(--color-ink-500)]">
            shell 命令在 agent 事件触发时执行。通过 stdin 收到 JSON context。PreToolUse 退出码 ≠ 0 可阻塞工具。
          </p>
          {HOOK_EVENTS.map((event) => {
            const list = hooks[event] || [];
            return (
              <div key={event} className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[color:var(--color-ink-700)]">
                    {event} <span className="text-[color:var(--color-ink-300)]">({list.length})</span>
                  </span>
                  {adding !== event && (
                    <button
                      type="button"
                      onClick={() => setAdding(event)}
                      className="text-[11px] px-1.5 py-0.5 rounded bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] hover:bg-[color:var(--color-duck-600)] flex items-center gap-1"
                    >
                      <Plus size={9} /> 添加
                    </button>
                  )}
                </div>
                {list.map((h, idx) => (
                  <HookRow
                    key={idx}
                    hook={h}
                    onUpdate={(patch) => {
                      const next = [...list];
                      next[idx] = { ...h, ...patch };
                      updateEvent(event, next);
                    }}
                    onRemove={() => updateEvent(event, list.filter((_, i) => i !== idx))}
                  />
                ))}
                {adding === event && (
                  <HookForm
                    onSubmit={(h) => {
                      updateEvent(event, [...list, h]);
                      setAdding(null);
                    }}
                    onCancel={() => setAdding(null)}
                  />
                )}
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}

function HookRow({
  hook, onUpdate, onRemove,
}: {
  hook: HookConfig;
  onUpdate: (patch: Partial<HookConfig>) => void;
  onRemove: () => void;
}) {
  const enabled = hook.enabled !== false;
  return (
    <div className={`flex items-center gap-2 px-2 py-1.5 rounded border ${enabled ? 'bg-[color:var(--color-canvas)] border-[color:var(--color-line)]' : 'bg-[color:var(--color-line-soft)] border-[color:var(--color-line)] opacity-60'}`}>
      <button
        type="button"
        onClick={() => onUpdate({ enabled: !enabled })}
        title={enabled ? '禁用' : '启用'}
        className={`p-1 rounded ${enabled ? 'text-[color:var(--color-duck-600)]' : 'text-[color:var(--color-ink-300)]'} hover:bg-[color:var(--color-line-soft)]`}
      >
        <Power size={11} />
      </button>
      <div className="flex flex-col flex-1 min-w-0">
        <div className="text-[11px] font-mono text-[color:var(--color-ink-900)] truncate">{hook.command}</div>
        {(hook.matcher || hook.description) && (
          <div className="text-[11px] text-[color:var(--color-ink-500)] truncate">
            {hook.matcher && <span className="font-mono">matcher: /{hook.matcher}/</span>}
            {hook.description && <span> · {hook.description}</span>}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={() => { if (confirm('删除此 hook？')) onRemove(); }}
        className="p-1 rounded text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] hover:bg-[color:var(--color-line-soft)]"
      >
        <X size={11} />
      </button>
    </div>
  );
}

// ============ v0.4-U: Permission Rules ============

const ACTION_COLORS: Record<PermissionAction, string> = {
  allow: 'text-[color:var(--color-duck-600)]',
  deny: 'text-[color:var(--color-danger)]',
  ask: 'text-[color:var(--color-ink-500)]',
};

function PermissionRulesSection({ draft, setDraft }: ConnectorsTabProps) {
  const rules = draft.permissionRules || [];
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState(false);

  const updateAt = (idx: number, patch: Partial<PermissionRule>) => {
    const next = [...rules];
    next[idx] = { ...next[idx], ...patch };
    setDraft({ ...draft, permissionRules: next });
  };
  const removeAt = (idx: number) => {
    if (!confirm(`删除规则 #${idx + 1}？`)) return;
    setDraft({ ...draft, permissionRules: rules.filter((_, i) => i !== idx) });
  };
  const addNew = (rule: PermissionRule) => {
    setDraft({ ...draft, permissionRules: [...rules, rule] });
    setAdding(false);
  };
  const moveUp = (idx: number) => {
    if (idx === 0) return;
    const next = [...rules];
    [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
    setDraft({ ...draft, permissionRules: next });
  };

  return (
    <section className="flex flex-col gap-3">
      <header
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center justify-between cursor-pointer"
      >
        <h3 className="text-[13px] font-medium text-[color:var(--color-ink-900)] flex items-center gap-1.5">
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <ShieldCheck size={14} className="text-[color:var(--color-ink-500)]" />
          Permission Rules
          <span className="text-[11px] text-[color:var(--color-ink-300)] font-normal ml-1">
            ({rules.length} 条)
          </span>
        </h3>
        {expanded && !adding && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setAdding(true); }}
            className="text-[11px] px-2 py-1 rounded-md bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] hover:bg-[color:var(--color-duck-600)] flex items-center gap-1"
          >
            <Plus size={11} /> 添加
          </button>
        )}
      </header>

      {expanded && (
        <>
          <p className="text-[11px] text-[color:var(--color-ink-500)]">
            按 tool 名 + 可选 args regex 匹配；first match wins。<strong className="text-[color:var(--color-duck-600)]">allow</strong> 立即放行 / <strong className="text-[color:var(--color-danger)]">deny</strong> 立即拒绝 / <strong>ask</strong> 走原 dialog 流程。在 dialog cache 之前 evaluate。
          </p>
          {rules.length === 0 && !adding && (
            <div className="text-[12px] text-[color:var(--color-ink-300)] text-center py-4">
              暂无规则
            </div>
          )}
          {rules.map((r, idx) => (
            <PermissionRuleRow
              key={idx}
              rule={r}
              idx={idx}
              total={rules.length}
              onUpdate={(patch) => updateAt(idx, patch)}
              onRemove={() => removeAt(idx)}
              onMoveUp={() => moveUp(idx)}
            />
          ))}
          {adding && <PermissionRuleForm onSubmit={addNew} onCancel={() => setAdding(false)} />}
        </>
      )}
    </section>
  );
}

function PermissionRuleRow({
  rule, idx, total, onUpdate, onRemove, onMoveUp,
}: {
  rule: PermissionRule;
  idx: number;
  total: number;
  onUpdate: (patch: Partial<PermissionRule>) => void;
  onRemove: () => void;
  onMoveUp: () => void;
}) {
  const enabled = rule.enabled !== false;
  return (
    <div className={`flex items-center gap-2 px-2 py-1.5 rounded border ${enabled ? 'bg-[color:var(--color-canvas)] border-[color:var(--color-line)]' : 'bg-[color:var(--color-line-soft)] border-[color:var(--color-line)] opacity-60'}`}>
      <span className="text-[11px] text-[color:var(--color-ink-300)] w-4 text-center">#{idx + 1}</span>
      <button
        type="button"
        onClick={() => onUpdate({ enabled: !enabled })}
        title={enabled ? '禁用' : '启用'}
        className={`p-1 rounded ${enabled ? 'text-[color:var(--color-duck-600)]' : 'text-[color:var(--color-ink-300)]'} hover:bg-[color:var(--color-line-soft)]`}
      >
        <Power size={11} />
      </button>
      <span className={`text-[11px] font-bold uppercase ${ACTION_COLORS[rule.action]} w-10`}>
        {rule.action}
      </span>
      <div className="flex flex-col flex-1 min-w-0">
        <div className="text-[11px] text-[color:var(--color-ink-900)] font-mono truncate">
          {rule.toolName}{rule.argPattern ? ` / ${rule.argPattern}` : ''}
        </div>
        {rule.description && (
          <div className="text-[11px] text-[color:var(--color-ink-500)] truncate">{rule.description}</div>
        )}
      </div>
      {total > 1 && idx > 0 && (
        <button
          type="button"
          onClick={onMoveUp}
          title="上移（first match wins）"
          className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-900)] px-1"
        >
          ↑
        </button>
      )}
      <button
        type="button"
        onClick={onRemove}
        className="p-1 rounded text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] hover:bg-[color:var(--color-line-soft)]"
      >
        <X size={11} />
      </button>
    </div>
  );
}

function PermissionRuleForm({
  onSubmit, onCancel,
}: {
  onSubmit: (r: PermissionRule) => void;
  onCancel: () => void;
}) {
  const [toolName, setToolName] = useState('');
  const [argPattern, setArgPattern] = useState('');
  const [action, setAction] = useState<PermissionAction>('allow');
  const [description, setDescription] = useState('');

  const submit = () => {
    if (!toolName.trim()) { alert('toolName 必填'); return; }
    if (argPattern.trim()) {
      try { new RegExp(argPattern); } catch { alert('argPattern 不是合法 regex'); return; }
    }
    onSubmit({
      toolName: toolName.trim(),
      argPattern: argPattern.trim() || undefined,
      action,
      description: description.trim() || undefined,
      enabled: true,
    });
  };

  return (
    <div className="flex flex-col gap-1.5 p-2 rounded border border-[color:var(--color-duck-300)] bg-[color:var(--color-canvas)]">
      <div className="flex items-center gap-1.5">
        <select
          value={action}
          onChange={(e) => setAction(e.target.value as PermissionAction)}
          className={`text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] font-bold uppercase ${ACTION_COLORS[action]}`}
        >
          <option value="allow">ALLOW</option>
          <option value="deny">DENY</option>
          <option value="ask">ASK</option>
        </select>
        <input
          type="text"
          value={toolName}
          onChange={(e) => setToolName(e.target.value)}
          placeholder="tool 名 (run_command / web_search / mcp:github:create_issue / ...)"
          className="flex-1 text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
        />
      </div>
      <input
        type="text"
        value={argPattern}
        onChange={(e) => setArgPattern(e.target.value)}
        placeholder='args regex (可选；如 "command":"(ls|cat|grep)\\b")'
        className="text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
      />
      <input
        type="text"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="description (可选)"
        className="text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)]"
      />
      <div className="flex items-center justify-end gap-2">
        <button type="button" onClick={onCancel} className="text-[11px] px-2 py-0.5 rounded text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)]">
          取消
        </button>
        <button type="button" onClick={submit} className="text-[11px] px-2 py-0.5 rounded bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] hover:bg-[color:var(--color-duck-600)]">
          保存
        </button>
      </div>
    </div>
  );
}

function HookForm({
  onSubmit, onCancel,
}: {
  onSubmit: (h: HookConfig) => void;
  onCancel: () => void;
}) {
  const [command, setCommand] = useState('');
  const [matcher, setMatcher] = useState('');
  const [timeoutMs, setTimeoutMs] = useState('5000');
  const [description, setDescription] = useState('');

  const submit = () => {
    if (!command.trim()) { alert('command 必填'); return; }
    onSubmit({
      command: command.trim(),
      matcher: matcher.trim() || undefined,
      timeoutMs: parseInt(timeoutMs, 10) || 5000,
      description: description.trim() || undefined,
      enabled: true,
    });
  };

  return (
    <div className="flex flex-col gap-1.5 p-2 rounded border border-[color:var(--color-duck-300)] bg-[color:var(--color-canvas)]">
      <input
        type="text"
        value={command}
        onChange={(e) => setCommand(e.target.value)}
        placeholder="shell command (stdin 收 JSON context)"
        className="text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
      />
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={matcher}
          onChange={(e) => setMatcher(e.target.value)}
          placeholder="matcher regex (可选)"
          className="flex-1 text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)] font-mono"
        />
        <input
          type="number"
          value={timeoutMs}
          onChange={(e) => setTimeoutMs(e.target.value)}
          placeholder="timeout ms"
          className="w-20 text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)]"
        />
      </div>
      <input
        type="text"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="description (可选)"
        className="text-[11px] px-2 py-1 rounded border border-[color:var(--color-line)] focus:outline-none focus:border-[color:var(--color-duck-500)]"
      />
      <div className="flex items-center justify-end gap-2">
        <button type="button" onClick={onCancel} className="text-[11px] px-2 py-0.5 rounded text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)]">
          取消
        </button>
        <button type="button" onClick={submit} className="text-[11px] px-2 py-0.5 rounded bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] hover:bg-[color:var(--color-duck-600)]">
          保存
        </button>
      </div>
    </div>
  );
}
