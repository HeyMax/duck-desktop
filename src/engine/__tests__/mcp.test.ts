/**
 * v0.4 E：MCP 客户端模块的纯函数单测。
 *
 * 不测 Tauri invoke（需 mock @tauri-apps/api/core，集成测留给 dogfood）。
 * 重点覆盖：
 *   - mcpToolFullName / parseMcpToolName 命名空间编解码
 *   - mcpToolToToolDefinition schema 投影（property types 限定）
 *   - mcpCallResultToText 各 content 类型处理
 *   - 缓存 set/clear/snapshot 行为
 *   - getCachedMcpToolDefinitions 多 server 聚合
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  mcpToolFullName,
  parseMcpToolName,
  mcpToolToToolDefinition,
  mcpCallResultToText,
  setCachedMcpTools,
  clearCachedMcpTools,
  clearAllCachedMcpTools,
  getCachedMcpToolDefinitions,
  snapshotCachedMcpTools,
  // v0.4-L
  setCachedMcpResources,
  setCachedMcpPrompts,
  getAllCachedMcpResources,
  getAllCachedMcpPrompts,
} from '../mcp';

beforeEach(() => {
  clearAllCachedMcpTools();
});

describe('v0.4 E mcpToolFullName / parseMcpToolName', () => {
  it('round-trip 基本', () => {
    const full = mcpToolFullName('github', 'create_issue');
    expect(full).toBe('mcp:github:create_issue');
    expect(parseMcpToolName(full)).toEqual({ server: 'github', tool: 'create_issue' });
  });

  it('tool name 含冒号 → 还原原 tool name（含冒号）', () => {
    const full = mcpToolFullName('weird', 'a:b:c');
    expect(full).toBe('mcp:weird:a:b:c');
    expect(parseMcpToolName(full)).toEqual({ server: 'weird', tool: 'a:b:c' });
  });

  it('不是 mcp 前缀 → null', () => {
    expect(parseMcpToolName('read_file')).toBeNull();
    expect(parseMcpToolName('mcp_call_tool')).toBeNull();
    expect(parseMcpToolName('')).toBeNull();
  });

  it('mcp 前缀但无 server 分隔符 → null', () => {
    expect(parseMcpToolName('mcp:onlyone')).toBeNull();
  });

  it('mcp:server: 空 tool name → server="server" tool=""', () => {
    // edge case：兼容 → 不抛错，调用方需自行验
    expect(parseMcpToolName('mcp:server:')).toEqual({ server: 'server', tool: '' });
  });
});

describe('v0.4 E mcpToolToToolDefinition', () => {
  it('基本投影：tool 含 description + inputSchema', () => {
    const def = mcpToolToToolDefinition('fs', {
      name: 'read_file',
      description: 'Read a file from filesystem',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path' },
        },
        required: ['path'],
      },
    });
    expect(def.name).toBe('mcp:fs:read_file');
    expect(def.description).toBe('Read a file from filesystem');
    expect(def.parameters.properties.path).toEqual({
      type: 'string',
      description: 'File path',
    });
    expect(def.parameters.required).toEqual(['path']);
    expect(def.sensitive).toBe(true);
  });

  it('未识别 property type 默认 fallback 到 string', () => {
    const def = mcpToolToToolDefinition('weird', {
      name: 'x',
      inputSchema: {
        type: 'object',
        properties: {
          // 故意传非法 type（MCP server 可能给任意 schema，达客投影到子集）
          weird_arg: { type: 'integer', description: 'integer not in allowed set' },
        },
        required: [],
      },
    });
    expect(def.parameters.properties.weird_arg.type).toBe('string');
  });

  it('缺 description → 自动 fallback', () => {
    const def = mcpToolToToolDefinition('s', {
      name: 't',
      inputSchema: {
        type: 'object',
        properties: { p: { type: 'string' } as { type: 'string'; description?: string } },
        required: [],
      },
    });
    expect(def.parameters.properties.p.description).toContain('MCP server "s"');
    expect(def.description).toContain('MCP server "s"');
  });

  it('缺 inputSchema 完全 → 空 parameters', () => {
    const def = mcpToolToToolDefinition('s', { name: 't' });
    expect(def.parameters.properties).toEqual({});
    expect(def.parameters.required).toEqual([]);
  });
});

describe('v0.4 E mcpCallResultToText', () => {
  it('单个 text content', () => {
    expect(mcpCallResultToText({ content: [{ type: 'text', text: 'hello' }] })).toBe('hello');
  });

  it('多个 text content 用 \\n 拼', () => {
    expect(mcpCallResultToText({
      content: [
        { type: 'text', text: 'line1' },
        { type: 'text', text: 'line2' },
      ],
    })).toBe('line1\nline2');
  });

  it('isError=true 加前缀', () => {
    expect(mcpCallResultToText({
      isError: true,
      content: [{ type: 'text', text: 'tool failed' }],
    })).toBe('[MCP error] tool failed');
  });

  it('image content 提示不支持', () => {
    expect(mcpCallResultToText({ content: [{ type: 'image', data: 'base64...' }] }))
      .toContain('image data');
  });

  it('resource content', () => {
    expect(mcpCallResultToText({
      content: [{ type: 'resource' } as { type: 'resource'; uri?: string }],
    })).toContain('resource:');
  });

  it('空 content + error → 错误提示', () => {
    expect(mcpCallResultToText({ isError: true })).toContain('返回错误');
  });

  it('空 content 无 error → 正常空提示', () => {
    expect(mcpCallResultToText({})).toContain('无 content');
  });
});

describe('v0.4 E cache 管理', () => {
  it('set + get + clear', () => {
    setCachedMcpTools('s1', [{ name: 't1' }, { name: 't2' }]);
    const snap = snapshotCachedMcpTools();
    expect(snap).toEqual({ s1: ['t1', 't2'] });
    const defs = getCachedMcpToolDefinitions();
    expect(defs.length).toBe(2);
    expect(defs.map((d) => d.name).sort()).toEqual(['mcp:s1:t1', 'mcp:s1:t2']);

    clearCachedMcpTools('s1');
    expect(snapshotCachedMcpTools()).toEqual({});
  });

  it('多 server 聚合', () => {
    setCachedMcpTools('github', [{ name: 'create_issue' }, { name: 'list_repos' }]);
    setCachedMcpTools('fs', [{ name: 'read_file' }]);
    const defs = getCachedMcpToolDefinitions();
    expect(defs.length).toBe(3);
    expect(defs.map((d) => d.name).sort()).toEqual([
      'mcp:fs:read_file',
      'mcp:github:create_issue',
      'mcp:github:list_repos',
    ]);
  });

  it('clearAll 清空所有', () => {
    setCachedMcpTools('a', [{ name: 'x' }]);
    setCachedMcpTools('b', [{ name: 'y' }]);
    clearAllCachedMcpTools();
    expect(snapshotCachedMcpTools()).toEqual({});
    expect(getCachedMcpToolDefinitions()).toEqual([]);
  });

  it('overwrite 同 server', () => {
    setCachedMcpTools('s', [{ name: 'a' }]);
    setCachedMcpTools('s', [{ name: 'b' }, { name: 'c' }]);
    expect(snapshotCachedMcpTools()).toEqual({ s: ['b', 'c'] });
  });
});

describe('v0.4-L MCP resources + prompts 缓存', () => {
  it('setCachedMcpResources + getAllCachedMcpResources 聚合多 server', () => {
    setCachedMcpResources('github', [
      { uri: 'github://repos', name: 'Repos', mimeType: 'application/json' },
      { uri: 'github://issues', name: 'Issues' },
    ]);
    setCachedMcpResources('fs', [
      { uri: 'file:///home/foo.txt', mimeType: 'text/plain' },
    ]);
    const all = getAllCachedMcpResources();
    expect(all.length).toBe(3);
    expect(all.map((r) => `${r.server}:${r.uri}`).sort()).toEqual([
      'fs:file:///home/foo.txt',
      'github:github://issues',
      'github:github://repos',
    ]);
  });

  it('setCachedMcpPrompts + getAllCachedMcpPrompts 聚合', () => {
    setCachedMcpPrompts('s1', [
      { name: 'review-pr', description: 'Review a PR' },
      { name: 'summarize', arguments: [{ name: 'text', required: true }] },
    ]);
    const all = getAllCachedMcpPrompts();
    expect(all.length).toBe(2);
    expect(all.map((p) => `${p.server}:${p.name}`).sort()).toEqual(['s1:review-pr', 's1:summarize']);
  });

  it('clearCachedMcpTools 一并清掉 resources + prompts', () => {
    setCachedMcpTools('s1', [{ name: 't' }]);
    setCachedMcpResources('s1', [{ uri: 'a' }]);
    setCachedMcpPrompts('s1', [{ name: 'p' }]);
    clearCachedMcpTools('s1');
    expect(snapshotCachedMcpTools()).toEqual({});
    expect(getAllCachedMcpResources()).toEqual([]);
    expect(getAllCachedMcpPrompts()).toEqual([]);
  });

  it('clearAllCachedMcpTools 清所有 server 的 tools + resources + prompts', () => {
    setCachedMcpTools('s1', [{ name: 't' }]);
    setCachedMcpResources('s2', [{ uri: 'r' }]);
    setCachedMcpPrompts('s3', [{ name: 'p' }]);
    clearAllCachedMcpTools();
    expect(snapshotCachedMcpTools()).toEqual({});
    expect(getAllCachedMcpResources()).toEqual([]);
    expect(getAllCachedMcpPrompts()).toEqual([]);
  });
});
