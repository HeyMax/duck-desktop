/**
 * v0.4 E：MCP (Model Context Protocol) TS 客户端
 *
 * Wrap Rust 端 Tauri commands (mcp_spawn / mcp_call_tool / mcp_list_tools /
 * mcp_list_servers / mcp_stop) 成 ergonomic TS API。
 *
 * 非 Tauri 环境（vite dev / 浏览器）下所有方法抛错或返回空（graceful degrade）。
 *
 * 工具命名约定：`mcp:<serverName>:<toolName>` 在 runtime 被识别为 MCP 工具，
 * executeTool 转发到 mcp_call_tool 而非走内置 BUILTIN_TOOLS 注册表。
 */

import type { McpServerConfig } from './types';

const isTauri =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export interface McpTool {
  /** 原始 MCP tool 名（不含 mcp:server: 前缀） */
  name: string;
  description?: string;
  inputSchema?: {
    type: string;
    properties?: Record<string, unknown>;
    required?: string[];
  };
}

/** v0.4-L: MCP resource — server 暴露的"文档/知识库"条目 */
export interface McpResource {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

/** v0.4-L: MCP prompt — server 暴露的 templated prompt */
export interface McpPrompt {
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}

export interface McpSpawnResult {
  name: string;
  initializeResult: unknown;
  tools: McpTool[];
  resources?: McpResource[]; // v0.4-L
  prompts?: McpPrompt[]; // v0.4-L
}

export interface McpCallResult {
  /** content 数组，按 MCP 协议每个 item 有 type + text/data */
  content?: Array<{ type: string; text?: string; data?: string }>;
  isError?: boolean;
}

/**
 * 命名空间化的工具名（mcp:<server>:<tool>）— 给 LLM / runtime 用，避免和内置工具冲突
 */
export function mcpToolFullName(server: string, tool: string): string {
  return `mcp:${server}:${tool}`;
}

/** 拆解 mcp:server:tool 回 (server, tool)；不是 mcp 前缀返回 null */
export function parseMcpToolName(fullName: string): { server: string; tool: string } | null {
  if (!fullName.startsWith('mcp:')) return null;
  const rest = fullName.slice('mcp:'.length);
  const sepIdx = rest.indexOf(':');
  if (sepIdx === -1) return null;
  return { server: rest.slice(0, sepIdx), tool: rest.slice(sepIdx + 1) };
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) {
    throw new Error(`MCP only works in Tauri environment (cmd=${cmd})`);
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/**
 * 启动一个 MCP server。返回 server name + initialize result + 已发现的 tools。
 * 同名 server 已运行时返回 ALREADY_RUNNING 错。
 */
export async function spawnMcpServer(config: McpServerConfig): Promise<McpSpawnResult> {
  return tauriInvoke<McpSpawnResult>('mcp_spawn', {
    params: {
      name: config.name,
      command: config.command || '',
      args: config.args || [],
      env: config.env || {},
      // v0.4-P: HTTP transport
      url: config.url || '',
      headers: config.headers || {},
      // v0.5-α: SSE notifications endpoint
      sse_url: config.sseUrl || '',
      // v0.5.1-M: MCP 2025-03 Streamable HTTP 单端点
      streamable: !!config.streamable,
    },
  });
}

/** v0.5-α: 取出 server SSE notifications buffer（drain + clear）。 */
export async function drainMcpNotifications(name: string): Promise<unknown[]> {
  return tauriInvoke<unknown[]>('mcp_drain_notifications', { name });
}

/**
 * 调用某 server 的一个 tool，返回 MCP CallResult。
 * Runtime executeTool 拿到后把 content[0].text 当 tool result 串接给 LLM。
 */
export async function callMcpTool(
  server: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  return tauriInvoke<McpCallResult>('mcp_call_tool', {
    params: { server, tool, args },
  });
}

/** 拿某 server 缓存的 tools 列表（spawn 时 prefetch 过的） */
export async function listMcpTools(name: string): Promise<McpTool[]> {
  return tauriInvoke<McpTool[]>('mcp_list_tools', { name });
}

/** 列出所有活跃 server name */
export async function listMcpServers(): Promise<string[]> {
  if (!isTauri) return [];
  return tauriInvoke<string[]>('mcp_list_servers');
}

/** 停止某 server（kill 子进程 + 清状态） */
export async function stopMcpServer(name: string): Promise<void> {
  await tauriInvoke<null>('mcp_stop', { name });
}

// ============ v0.5.1-C: MCP server health snapshot ============

export interface McpServerHealth {
  name: string;
  /** "stdio" 或 "http" */
  transport: 'stdio' | 'http';
  /** stdio = 总活，http+sse = sseConnected */
  connected: boolean;
  /** 仅 http+sse 有意义 */
  sseConnected: boolean;
  /** 最近一次 SSE 错误（null = 一切正常） */
  lastError: string | null;
  /** 最近一次 notification ms epoch（0 = 从未） */
  lastNotificationAtMs: number;
  /** notifications buffer 当前长度（未 drain） */
  notificationsBuffered: number;
  /** initialize 后 prefetch 的 tools 数 */
  toolsCount: number;
}

export async function getMcpServerHealth(name: string): Promise<McpServerHealth | null> {
  if (!isTauri) return null;
  try {
    // Rust 端返回 snake_case，得手转 camelCase
    type RustHealth = {
      name: string;
      transport: string;
      connected: boolean;
      sse_connected: boolean;
      last_error: string | null;
      last_notification_at_ms: number;
      notifications_buffered: number;
      tools_count: number;
    };
    const raw = await tauriInvoke<RustHealth>('mcp_get_server_health', { name });
    return {
      name: raw.name,
      transport: raw.transport as 'stdio' | 'http',
      connected: raw.connected,
      sseConnected: raw.sse_connected,
      lastError: raw.last_error,
      lastNotificationAtMs: raw.last_notification_at_ms,
      notificationsBuffered: raw.notifications_buffered,
      toolsCount: raw.tools_count,
    };
  } catch {
    return null;
  }
}

// ============ v0.4-L: MCP resources + prompts wrapper ============

export async function listMcpResources(name: string): Promise<McpResource[]> {
  return tauriInvoke<McpResource[]>('mcp_list_resources', { name });
}

export interface McpReadResourceResult {
  /** MCP 协议：contents 数组，每条带 uri + mimeType + text 或 blob (base64) */
  contents?: Array<{ uri: string; mimeType?: string; text?: string; blob?: string }>;
}

export async function readMcpResource(server: string, uri: string): Promise<McpReadResourceResult> {
  return tauriInvoke<McpReadResourceResult>('mcp_read_resource', {
    params: { server, uri },
  });
}

export async function listMcpPrompts(name: string): Promise<McpPrompt[]> {
  return tauriInvoke<McpPrompt[]>('mcp_list_prompts', { name });
}

export interface McpGetPromptResult {
  description?: string;
  messages?: Array<{ role: string; content: { type: string; text?: string } }>;
}

export async function getMcpPrompt(
  server: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<McpGetPromptResult> {
  return tauriInvoke<McpGetPromptResult>('mcp_get_prompt', {
    params: { server, name, arguments: args },
  });
}

/**
 * 把 MCP 工具描述转成 ToolDefinition 兼容格式（给 toOpenAITools 接力）。
 * inputSchema 已经是 JSON Schema，按现有 ToolParameterSchema 大致兼容；
 * 缺失字段补默认值保证向 LLM 发送的 function 定义合法。
 */
export function mcpToolToToolDefinition(
  server: string,
  mcpTool: McpTool,
): {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: 'string' | 'number' | 'boolean' | 'array' | 'object'; description: string }>;
    required: string[];
  };
  sensitive: boolean;
} {
  const fullName = mcpToolFullName(server, mcpTool.name);
  const sch = mcpTool.inputSchema || { type: 'object', properties: {}, required: [] };
  // 把 MCP inputSchema 投影到达客 ToolParameterSchema 子集
  const props: Record<string, { type: 'string' | 'number' | 'boolean' | 'array' | 'object'; description: string }> = {};
  if (sch.properties && typeof sch.properties === 'object') {
    for (const [k, v] of Object.entries(sch.properties)) {
      const vt = (v as { type?: string }).type;
      const vd = (v as { description?: string }).description;
      const allowed = ['string', 'number', 'boolean', 'array', 'object'].includes(vt || '')
        ? (vt as 'string' | 'number' | 'boolean' | 'array' | 'object')
        : 'string';
      props[k] = {
        type: allowed,
        description: vd || `MCP server "${server}" 的 ${mcpTool.name} 参数 ${k}`,
      };
    }
  }
  return {
    name: fullName,
    description: mcpTool.description || `MCP server "${server}" 提供的工具 ${mcpTool.name}`,
    parameters: {
      type: 'object',
      properties: props,
      required: Array.isArray(sch.required) ? sch.required : [],
    },
    sensitive: true, // MCP 工具默认 sensitive — 任何外部能力首次都让用户授权
  };
}

/**
 * 模块级 MCP tools 缓存。App.tsx spawn server 后塞数据进来，
 * runtime 构建给 LLM 的工具列表时读取。stop server 时清掉对应 entry。
 *
 * 用模块单例而非 React state，因为 runtime 不是 React 组件，
 * 也不依赖任何 hook 上下文。
 */
const mcpToolsCache = new Map<string, McpTool[]>();
const mcpResourcesCache = new Map<string, McpResource[]>(); // v0.4-L
const mcpPromptsCache = new Map<string, McpPrompt[]>(); // v0.4-L

export function setCachedMcpTools(server: string, tools: McpTool[]): void {
  mcpToolsCache.set(server, tools);
}

export function setCachedMcpResources(server: string, resources: McpResource[]): void {
  mcpResourcesCache.set(server, resources);
}

export function setCachedMcpPrompts(server: string, prompts: McpPrompt[]): void {
  mcpPromptsCache.set(server, prompts);
}

export function clearCachedMcpTools(server: string): void {
  mcpToolsCache.delete(server);
  mcpResourcesCache.delete(server);
  mcpPromptsCache.delete(server);
}

export function clearAllCachedMcpTools(): void {
  mcpToolsCache.clear();
  mcpResourcesCache.clear();
  mcpPromptsCache.clear();
}

/** v0.4-L: 跨所有 server 拉所有 resources（{server, ...resource}） */
export function getAllCachedMcpResources(): Array<McpResource & { server: string }> {
  const out: Array<McpResource & { server: string }> = [];
  for (const [server, list] of mcpResourcesCache) {
    for (const r of list) out.push({ ...r, server });
  }
  return out;
}

export function getAllCachedMcpPrompts(): Array<McpPrompt & { server: string }> {
  const out: Array<McpPrompt & { server: string }> = [];
  for (const [server, list] of mcpPromptsCache) {
    for (const p of list) out.push({ ...p, server });
  }
  return out;
}

/**
 * 把所有已 spawn 的 MCP server 的 tools 转成 ToolDefinition 数组，
 * 供 runtime 拼到 LLM 工具列表里。
 */
export function getCachedMcpToolDefinitions(): ReturnType<typeof mcpToolToToolDefinition>[] {
  const defs: ReturnType<typeof mcpToolToToolDefinition>[] = [];
  for (const [server, tools] of mcpToolsCache) {
    for (const tool of tools) {
      defs.push(mcpToolToToolDefinition(server, tool));
    }
  }
  return defs;
}

/** debug / UI 展示用：当前缓存的 server → tool name 数组 */
export function snapshotCachedMcpTools(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [server, tools] of mcpToolsCache) {
    out[server] = tools.map((t) => t.name);
  }
  return out;
}

/** v0.5.1-I: lazy 模式用 — 列所有 server 的 (server, tool name, description) tuple。
 *  不返回 inputSchema（schema 仅在 mcp_invoke_tool 时才需要），让 LLM 拿轻量 catalog 决定调哪个。
 *  query 非空时按子串匹配 server/name/description（case-insensitive）。
 */
export function searchMcpToolsCatalog(query?: string): Array<{ server: string; name: string; description: string }> {
  const q = (query || '').toLowerCase().trim();
  const out: Array<{ server: string; name: string; description: string }> = [];
  for (const [server, tools] of mcpToolsCache) {
    for (const tool of tools) {
      const desc = tool.description || '';
      if (!q || server.toLowerCase().includes(q) || tool.name.toLowerCase().includes(q) || desc.toLowerCase().includes(q)) {
        out.push({ server, name: tool.name, description: desc.slice(0, 200) });
      }
    }
  }
  return out;
}

/** v0.5.1-I: 用 server + tool name 拿 cache 里的完整 tool 定义（含 inputSchema），供 mcp_invoke_tool 校验 args */
export function getCachedMcpTool(server: string, toolName: string): McpTool | null {
  const tools = mcpToolsCache.get(server);
  if (!tools) return null;
  return tools.find((t) => t.name === toolName) || null;
}

/**
 * 从 MCP CallResult 抽出纯文本结果（runtime 把它当 tool result 字符串）。
 * MCP 协议 content 可能有 text / image / resource，v0.4 minimal 只处理 text。
 */
export function mcpCallResultToText(result: McpCallResult): string {
  if (!result.content || result.content.length === 0) {
    return result.isError ? '(MCP 工具返回错误且无 content)' : '(MCP 工具无 content)';
  }
  const texts: string[] = [];
  for (const c of result.content) {
    if (c.type === 'text' && c.text) {
      texts.push(c.text);
    } else if (c.type === 'image') {
      texts.push('[image data, 暂不支持注入]');
    } else if (c.type === 'resource') {
      texts.push(`[resource: ${(c as { uri?: string }).uri || '?'}]`);
    }
  }
  const combined = texts.join('\n');
  return result.isError ? `[MCP error] ${combined}` : combined;
}
