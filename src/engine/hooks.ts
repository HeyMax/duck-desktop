/**
 * v0.4-K：用户自定义 shell 钩子系统（对标 Claude Code settings.hooks）
 *
 * 让 user 在 settings 定义 shell 命令钩子，绑定 agent 事件触发。
 *
 * MVP 3 个事件：
 *   - UserPromptSubmit：user 提交 prompt 后，agent 启动 LLM call 前
 *   - PreToolUse：tool 调用前。exit≠0 可 block 工具
 *   - PostToolUse：tool 调用后。stdout 可注入 system-reminder 给下轮 LLM
 *
 * 配置 schema (DuckSettings.hooks)：
 *   { UserPromptSubmit: [{ command, matcher?, timeout? }], PreToolUse: [...], ... }
 *
 * 执行：spawn shell via Tauri run_command，传 JSON context via stdin，
 * 读 stdout/stderr/exitCode。matcher 是 regex（match tool name 或 prompt 文本）。
 *
 * 安全：hooks 是 user 主动配置的，假定 trusted。不弹 PermissionDialog（user 已授权）。
 * timeout 默认 5s 防卡死。
 */

import type { ToolCallRecord } from './types';

export type HookEvent =
  | 'UserPromptSubmit'
  | 'PreToolUse'
  | 'PostToolUse'
  // v0.4-V: 3 个新事件（对标 CC settings.hooks 事件清单）
  | 'Stop'           // agent turn 结束（streaming 从 true → false）
  | 'SessionStart'   // employee runtime 首次创建 + init 完成
  | 'SubagentStop';  // spawn_subagent 完成（含 bg / 同步两种）

export interface HookConfig {
  /** 给 user 看的描述（UI 列表识别） */
  description?: string;
  /** 触发 shell 命令；通过 stdin 接收 JSON context */
  command: string;
  /** 可选；regex 字符串，匹配 tool name (PreToolUse/PostToolUse) 或 prompt 文本 (UserPromptSubmit)。空则全匹配 */
  matcher?: string;
  /** 超时 ms，默认 5000，clamp [500, 30000] */
  timeoutMs?: number;
  /** 暂时禁用不删配置 */
  enabled?: boolean;
}

export interface UserPromptSubmitContext {
  type: 'UserPromptSubmit';
  prompt: string;
  employeeId: string;
  roleId: string;
  /** 当前权限模式 */
  permissionMode: string;
  /** ISO timestamp */
  timestamp: string;
}

export interface PreToolUseContext {
  type: 'PreToolUse';
  toolName: string;
  toolArgs: Record<string, unknown>;
  employeeId: string;
  roleId: string;
  permissionMode: string;
  timestamp: string;
}

export interface PostToolUseContext {
  type: 'PostToolUse';
  toolName: string;
  toolArgs: Record<string, unknown>;
  toolStatus: ToolCallRecord['status'];
  toolResultSnippet: string; // 截断的 result 前 500 字符（避免 stdin 爆）
  toolDurationMs?: number;
  employeeId: string;
  roleId: string;
  permissionMode: string;
  timestamp: string;
}

export interface StopContext {
  type: 'Stop';
  /** turn 内总迭代次数（含 tool calls） */
  iterations: number;
  /** turn 内 tool 调用总次数 */
  toolCallCount: number;
  /** turn 持续时间 ms */
  durationMs: number;
  employeeId: string;
  roleId: string;
  permissionMode: string;
  timestamp: string;
}

export interface SessionStartContext {
  type: 'SessionStart';
  employeeId: string;
  employeeName: string;
  roleId: string;
  roleName: string;
  /** 历史消息数（恢复 / 新会话） */
  historyMessageCount: number;
  permissionMode: string;
  timestamp: string;
}

export interface SubagentStopContext {
  type: 'SubagentStop';
  /** subagent 的临时 id (ephemeral-*) 或 bg-subagent 的 subagent_id */
  subagentId: string;
  subagentType: string;
  task: string;
  status: 'done' | 'error' | 'killed';
  /** done 时为 sub 最终输出；error/killed 时为简短描述 */
  resultSnippet: string;
  durationMs: number;
  parentEmployeeId: string;
  parentRoleId: string;
  timestamp: string;
}

export type HookContext =
  | UserPromptSubmitContext
  | PreToolUseContext
  | PostToolUseContext
  | StopContext
  | SessionStartContext
  | SubagentStopContext;

export interface HookResult {
  /** 是否 block（PreToolUse 用 exit≠0 表示 block，运行时映射到此） */
  blocked: boolean;
  /** 钩子 stdout 输出 — 调用方可决定是否注入下轮 LLM 上下文 */
  stdout: string;
  /** 钩子 stderr 输出 */
  stderr: string;
  /** 退出码 */
  exitCode: number | null;
  /** 实际执行耗时 ms */
  durationMs: number;
  /** 钩子配置（用于 UI 显示是哪条钩子触发） */
  hook: HookConfig;
  /**
   * v0.4-Y: PreToolUse hook 通过 stdout 第一行 JSON 可返回修改后的 args。
   * 协议：`{ "continue": true, "modifiedInput": {...} }` → 继续执行 tool 但用 modifiedInput 代替原 args；
   * `{ "continue": false, "reason": "..." }` → block + 用 reason 作为拒绝理由；
   * 非 JSON 或缺字段 → 按 exit code allow/block（向后兼容 v0.4-K 老 hooks）。
   *
   * 只有 PreToolUse 用 modifiedArgs；其他事件 hook 即使返回也忽略。
   */
  modifiedArgs?: Record<string, unknown>;
  /** v0.4-Y: hook 显式 block 时附带的 reason（覆盖 stderr 作为给 LLM 的拒绝理由） */
  denyReason?: string;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 30_000;
const MAX_STDIN_BYTES = 64 * 1024; // 64KB JSON context cap

/**
 * 检查 hook 是否 match 当前 context。
 * matcher 是 regex 字符串；空 matcher = 全匹配。
 */
export function matchHook(hook: HookConfig, ctx: HookContext): boolean {
  if (hook.enabled === false) return false;
  if (!hook.matcher || hook.matcher.trim() === '') return true;
  let re: RegExp;
  try {
    re = new RegExp(hook.matcher);
  } catch {
    return false; // 非法 regex 当 false（不触发 + 不阻塞）
  }
  // 按 ctx type 选 match 字段：
  switch (ctx.type) {
    case 'UserPromptSubmit':
      return re.test(ctx.prompt);
    case 'PreToolUse':
    case 'PostToolUse':
      return re.test(ctx.toolName);
    case 'Stop':
      // 没特别可匹配的字段；matcher 留作"看 employeeId/roleId"用
      return re.test(ctx.employeeId) || re.test(ctx.roleId);
    case 'SessionStart':
      return re.test(ctx.employeeName) || re.test(ctx.roleName) || re.test(ctx.employeeId);
    case 'SubagentStop':
      return re.test(ctx.subagentType) || re.test(ctx.task);
  }
}

/**
 * 选出 settings.hooks 中给定事件的 hooks，过滤 disabled + matcher 不匹配的。
 */
export function selectHooks(
  hooksConfig: { [K in HookEvent]?: HookConfig[] } | undefined,
  ctx: HookContext,
): HookConfig[] {
  if (!hooksConfig) return [];
  const list = hooksConfig[ctx.type] || [];
  return list.filter((h) => matchHook(h, ctx));
}

/**
 * v0.4-Y: 解析 PreToolUse hook stdout 第一行 JSON 协议（纯函数，便于单测）。
 *
 * 协议：
 *   `{ "continue": false, "reason": "..." }` → block + 用 reason
 *   `{ "continue": true, "modifiedInput": {...} }` → 允许 + 修改 args
 *   `{ "continue": true }` → 允许（不改 args）
 *   其他 / 非 JSON → 退化到 exit code 判断（v0.4-K 向后兼容）
 */
export interface PreToolUseParseResult {
  modifiedArgs?: Record<string, unknown>;
  denyReason?: string;
  explicitContinue: boolean;
  explicitBlock: boolean;
}
export function parsePreToolUseHookOutput(stdout: string): PreToolUseParseResult {
  const empty: PreToolUseParseResult = { explicitContinue: false, explicitBlock: false };
  if (!stdout.trim()) return empty;
  const firstLine = stdout.split('\n')[0].trim();
  if (!firstLine) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(firstLine);
  } catch {
    return empty; // 非 JSON 退化到 exit code 判断
  }
  if (!parsed || typeof parsed !== 'object') return empty;
  const p = parsed as { continue?: unknown; modifiedInput?: unknown; reason?: unknown };
  if (p.continue === false) {
    return {
      explicitContinue: false,
      explicitBlock: true,
      denyReason: typeof p.reason === 'string' ? p.reason : 'hook 返回 continue: false',
    };
  }
  if (p.continue === true) {
    const modifiedArgs =
      p.modifiedInput && typeof p.modifiedInput === 'object' && !Array.isArray(p.modifiedInput)
        ? (p.modifiedInput as Record<string, unknown>)
        : undefined;
    return { explicitContinue: true, explicitBlock: false, modifiedArgs };
  }
  return empty; // continue 字段不是 bool
}

/**
 * 执行单个 hook：spawn shell + stdin 喂 JSON context + 等 stdout/stderr + exitCode。
 *
 * 用 Tauri run_command (Rust 端)。如果不在 Tauri 环境直接返回 noop result。
 */
export async function executeHook(
  hook: HookConfig,
  ctx: HookContext,
): Promise<HookResult> {
  const startedAt = Date.now();
  const timeoutMs = Math.min(
    MAX_TIMEOUT_MS,
    Math.max(MIN_TIMEOUT_MS, hook.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  );

  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (!isTauri) {
    return {
      blocked: false,
      stdout: '',
      stderr: 'hook skipped (non-Tauri environment)',
      exitCode: null,
      durationMs: Date.now() - startedAt,
      hook,
    };
  }

  const ctxJson = JSON.stringify(ctx);
  if (ctxJson.length > MAX_STDIN_BYTES) {
    return {
      blocked: false,
      stdout: '',
      stderr: `hook context too large (${ctxJson.length} bytes > ${MAX_STDIN_BYTES})`,
      exitCode: null,
      durationMs: Date.now() - startedAt,
      hook,
    };
  }

  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke<{
      stdout: string;
      stderr: string;
      exit_code: number | null;
      duration_ms: number;
      truncated: boolean;
    }>('run_hook', {
      command: hook.command,
      stdin: ctxJson,
      timeoutMs,
    });

    // v0.4-Y: 解析 stdout 第一行 JSON 协议
    const parsed = ctx.type === 'PreToolUse' ? parsePreToolUseHookOutput(result.stdout) : null;
    const exitBlocked = result.exit_code !== 0;
    const blocked = ctx.type === 'PreToolUse' && parsed
      ? (parsed.explicitBlock || (!parsed.explicitContinue && exitBlocked))
      : false;

    return {
      blocked,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exit_code,
      durationMs: result.duration_ms,
      hook,
      modifiedArgs: parsed?.modifiedArgs,
      denyReason: parsed?.denyReason,
    };
  } catch (err) {
    return {
      blocked: false, // hook 自己崩了不 block 工具（避免破 user 体验）
      stdout: '',
      stderr: `hook execution failed: ${(err as Error).message}`,
      exitCode: null,
      durationMs: Date.now() - startedAt,
      hook,
    };
  }
}

/**
 * 跑事件 → 执行所有 match 的 hooks → 聚合结果。
 * 多个 hook 串行执行（同事件多 hook 用例少；并行风险大）。
 *
 * 返回：
 *   - blocked: 任一 PreToolUse hook exit≠0 即 true（短路后续 hooks）
 *   - injections: 所有 hook 的 non-empty stdout 数组（供调用方注入下轮 LLM）
 *   - results: 每条 hook 的完整结果（telemetry / UI 展示）
 */
export async function runHooks(
  hooksConfig: { [K in HookEvent]?: HookConfig[] } | undefined,
  ctx: HookContext,
): Promise<{
  blocked: boolean;
  injections: string[];
  results: HookResult[];
  /** v0.4-Y: 最后一个返回 modifiedArgs 的 PreToolUse hook 的修改 args（让 runtime 用它代替原 args） */
  modifiedArgs?: Record<string, unknown>;
  /** v0.4-Y: 触发 block 的 hook 的 denyReason */
  denyReason?: string;
}> {
  const matched = selectHooks(hooksConfig, ctx);
  if (matched.length === 0) {
    return { blocked: false, injections: [], results: [] };
  }
  const results: HookResult[] = [];
  const injections: string[] = [];
  let modifiedArgs: Record<string, unknown> | undefined;
  for (const hook of matched) {
    const result = await executeHook(hook, ctx);
    results.push(result);
    if (result.stdout.trim()) {
      injections.push(result.stdout.trim());
    }
    // v0.4-Y: 累积 modifiedArgs（后一个 hook 覆盖前一个；hooks 按顺序串行，意味着最后一个 modify 有效）
    if (result.modifiedArgs) {
      modifiedArgs = result.modifiedArgs;
    }
    if (result.blocked) {
      return { blocked: true, injections, results, modifiedArgs, denyReason: result.denyReason };
    }
  }
  return { blocked: false, injections, results, modifiedArgs };
}
