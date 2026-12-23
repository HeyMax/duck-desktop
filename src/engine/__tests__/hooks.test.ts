/**
 * v0.4-K hooks 纯函数单测（matchHook / selectHooks）。
 *
 * executeHook 需要 Tauri invoke，非 Tauri 环境自动 noop（自带 fallback）。
 * runHooks 集成 executeHook + selectHooks，留给 dogfood / e2e。
 */
import { describe, it, expect } from 'vitest';
import {
  matchHook,
  selectHooks,
  parsePreToolUseHookOutput,
  type HookConfig,
  type HookContext,
} from '../hooks';

function mkUserPromptCtx(prompt: string): HookContext {
  return {
    type: 'UserPromptSubmit',
    prompt,
    employeeId: 'emp1',
    roleId: 'role1',
    permissionMode: 'auto-edit',
    timestamp: '2026-05-27T00:00:00Z',
  };
}

function mkPreToolCtx(toolName: string): HookContext {
  return {
    type: 'PreToolUse',
    toolName,
    toolArgs: {},
    employeeId: 'emp1',
    roleId: 'role1',
    permissionMode: 'auto-edit',
    timestamp: '2026-05-27T00:00:00Z',
  };
}

function mkPostToolCtx(toolName: string, status: 'done' | 'error' = 'done'): HookContext {
  return {
    type: 'PostToolUse',
    toolName,
    toolArgs: {},
    toolStatus: status,
    toolResultSnippet: 'result snippet',
    employeeId: 'emp1',
    roleId: 'role1',
    permissionMode: 'auto-edit',
    timestamp: '2026-05-27T00:00:00Z',
  };
}

describe('v0.4-K matchHook', () => {
  it('空 matcher → 全匹配', () => {
    const h: HookConfig = { command: 'echo' };
    expect(matchHook(h, mkUserPromptCtx('anything'))).toBe(true);
    expect(matchHook(h, mkPreToolCtx('any_tool'))).toBe(true);
  });

  it('空字符串 matcher → 全匹配（trim 处理）', () => {
    const h: HookConfig = { command: 'echo', matcher: '   ' };
    expect(matchHook(h, mkUserPromptCtx('foo'))).toBe(true);
  });

  it('disabled → 永远不 match', () => {
    const h: HookConfig = { command: 'echo', enabled: false };
    expect(matchHook(h, mkUserPromptCtx('any'))).toBe(false);
  });

  it('UserPromptSubmit + regex match prompt', () => {
    const h: HookConfig = { command: 'echo', matcher: '^bug:' };
    expect(matchHook(h, mkUserPromptCtx('bug: server down'))).toBe(true);
    expect(matchHook(h, mkUserPromptCtx('just chatting'))).toBe(false);
  });

  it('PreToolUse + regex match tool name', () => {
    const h: HookConfig = { command: 'echo', matcher: '^run_command$' };
    expect(matchHook(h, mkPreToolCtx('run_command'))).toBe(true);
    expect(matchHook(h, mkPreToolCtx('web_search'))).toBe(false);
  });

  it('PostToolUse + regex match tool name 部分匹配', () => {
    const h: HookConfig = { command: 'echo', matcher: 'file' };
    expect(matchHook(h, mkPostToolCtx('read_file'))).toBe(true);
    expect(matchHook(h, mkPostToolCtx('write_file'))).toBe(true);
    expect(matchHook(h, mkPostToolCtx('edit_file'))).toBe(true);
    expect(matchHook(h, mkPostToolCtx('web_search'))).toBe(false);
  });

  it('非法 regex → false（不触发不阻塞）', () => {
    const h: HookConfig = { command: 'echo', matcher: '[unclosed' };
    expect(matchHook(h, mkUserPromptCtx('any'))).toBe(false);
  });

  // v0.4-V: Stop / SessionStart / SubagentStop 事件 match
  it('Stop event matcher match employeeId / roleId', () => {
    const ctx: HookContext = {
      type: 'Stop',
      iterations: 5,
      toolCallCount: 3,
      durationMs: 12345,
      employeeId: 'emp-abc',
      roleId: 'fullstack',
      permissionMode: 'auto-edit',
      timestamp: '2026-05-28T00:00:00Z',
    };
    expect(matchHook({ command: 'log', matcher: '^emp-abc$' }, ctx)).toBe(true);
    expect(matchHook({ command: 'log', matcher: 'fullstack' }, ctx)).toBe(true);
    expect(matchHook({ command: 'log', matcher: 'banker' }, ctx)).toBe(false);
    expect(matchHook({ command: 'log' }, ctx)).toBe(true); // 无 matcher → 全 match
  });

  it('SessionStart event matcher match employeeName / roleName / employeeId', () => {
    const ctx: HookContext = {
      type: 'SessionStart',
      employeeId: 'emp-xyz',
      employeeName: '码哥小冯',
      roleId: 'fullstack',
      roleName: '全栈鸭',
      historyMessageCount: 0,
      permissionMode: 'auto-edit',
      timestamp: '2026-05-28T00:00:00Z',
    };
    expect(matchHook({ command: 'log', matcher: '码哥' }, ctx)).toBe(true);
    expect(matchHook({ command: 'log', matcher: '全栈鸭' }, ctx)).toBe(true);
    expect(matchHook({ command: 'log', matcher: '^emp-xyz$' }, ctx)).toBe(true);
    expect(matchHook({ command: 'log', matcher: '银行家' }, ctx)).toBe(false);
  });

  it('SubagentStop event matcher match subagentType / task', () => {
    const ctx: HookContext = {
      type: 'SubagentStop',
      subagentId: 'ephemeral-12345',
      subagentType: 'researcher',
      task: '调研某公司的财务状况',
      status: 'done',
      resultSnippet: '结论是...',
      durationMs: 5000,
      parentEmployeeId: 'emp1',
      parentRoleId: 'role1',
      timestamp: '2026-05-28T00:00:00Z',
    };
    expect(matchHook({ command: 'log', matcher: 'researcher' }, ctx)).toBe(true);
    expect(matchHook({ command: 'log', matcher: '财务' }, ctx)).toBe(true);
    expect(matchHook({ command: 'log', matcher: 'planner' }, ctx)).toBe(false);
  });
});

// v0.4-Y: PreToolUse JSON 协议解析
describe('v0.4-Y parsePreToolUseHookOutput', () => {
  it('空 stdout → empty result', () => {
    const r = parsePreToolUseHookOutput('');
    expect(r.explicitContinue).toBe(false);
    expect(r.explicitBlock).toBe(false);
    expect(r.modifiedArgs).toBeUndefined();
    expect(r.denyReason).toBeUndefined();
  });

  it('非 JSON 第一行 → empty result（向后兼容 v0.4-K 老 hooks）', () => {
    const r = parsePreToolUseHookOutput('plain text output\nanother line');
    expect(r.explicitContinue).toBe(false);
    expect(r.explicitBlock).toBe(false);
  });

  it('continue: false → explicit block + 默认 reason', () => {
    const r = parsePreToolUseHookOutput('{"continue": false}');
    expect(r.explicitBlock).toBe(true);
    expect(r.explicitContinue).toBe(false);
    expect(r.denyReason).toBe('hook 返回 continue: false');
  });

  it('continue: false + reason → 用提供的 reason', () => {
    const r = parsePreToolUseHookOutput('{"continue": false, "reason": "命中安全策略"}');
    expect(r.explicitBlock).toBe(true);
    expect(r.denyReason).toBe('命中安全策略');
  });

  it('continue: true 无 modifiedInput → explicit continue 无 modify', () => {
    const r = parsePreToolUseHookOutput('{"continue": true}');
    expect(r.explicitContinue).toBe(true);
    expect(r.explicitBlock).toBe(false);
    expect(r.modifiedArgs).toBeUndefined();
  });

  it('continue: true + modifiedInput → explicit continue + 修改 args', () => {
    const r = parsePreToolUseHookOutput('{"continue": true, "modifiedInput": {"command": "ls --color=never"}}');
    expect(r.explicitContinue).toBe(true);
    expect(r.modifiedArgs).toEqual({ command: 'ls --color=never' });
  });

  it('modifiedInput 是 array → 不当 object 处理（忽略）', () => {
    const r = parsePreToolUseHookOutput('{"continue": true, "modifiedInput": [1,2,3]}');
    expect(r.explicitContinue).toBe(true);
    expect(r.modifiedArgs).toBeUndefined();
  });

  it('continue 字段不是 bool → 退化为 empty', () => {
    const r = parsePreToolUseHookOutput('{"continue": "maybe"}');
    expect(r.explicitContinue).toBe(false);
    expect(r.explicitBlock).toBe(false);
  });

  it('只看第一行（多行 stdout）', () => {
    const r = parsePreToolUseHookOutput('{"continue": true, "modifiedInput": {"x":1}}\nlog message');
    expect(r.modifiedArgs).toEqual({ x: 1 });
  });

  it('非 object JSON 第一行 → empty', () => {
    expect(parsePreToolUseHookOutput('123').explicitContinue).toBe(false);
    expect(parsePreToolUseHookOutput('"string"').explicitContinue).toBe(false);
    expect(parsePreToolUseHookOutput('null').explicitContinue).toBe(false);
  });

  it('用例：sanitize 命令', () => {
    // hook 检测到 rm -rf 替换成 dry-run
    const r = parsePreToolUseHookOutput('{"continue": true, "modifiedInput": {"command": "echo \\"would run: rm -rf foo\\""}}');
    expect(r.modifiedArgs).toEqual({ command: 'echo "would run: rm -rf foo"' });
  });
});

describe('v0.4-K selectHooks', () => {
  it('undefined config → 空', () => {
    expect(selectHooks(undefined, mkUserPromptCtx('any'))).toEqual([]);
  });

  it('事件没配 → 空', () => {
    const config = { PreToolUse: [{ command: 'echo' }] };
    expect(selectHooks(config, mkUserPromptCtx('any'))).toEqual([]);
  });

  it('事件配了多个 hook → 按定义顺序返回 match 的', () => {
    const config = {
      UserPromptSubmit: [
        { command: 'echo a' },                // 全 match
        { command: 'echo b', matcher: '^bug:' }, // 只 match bug:
        { command: 'echo c', enabled: false },   // disabled
        { command: 'echo d', matcher: 'down' },  // match 含 down
      ],
    };
    const matched = selectHooks(config, mkUserPromptCtx('bug: server down'));
    expect(matched.map((h) => h.command)).toEqual(['echo a', 'echo b', 'echo d']);
  });

  it('PreToolUse + PostToolUse 独立筛选', () => {
    const config = {
      PreToolUse: [
        { command: 'pre_for_run', matcher: '^run' },
        { command: 'pre_for_all' },
      ],
      PostToolUse: [
        { command: 'post_for_file', matcher: 'file' },
      ],
    };
    expect(selectHooks(config, mkPreToolCtx('run_command')).map((h) => h.command))
      .toEqual(['pre_for_run', 'pre_for_all']);
    expect(selectHooks(config, mkPreToolCtx('web_search')).map((h) => h.command))
      .toEqual(['pre_for_all']);
    expect(selectHooks(config, mkPostToolCtx('read_file')).map((h) => h.command))
      .toEqual(['post_for_file']);
    expect(selectHooks(config, mkPostToolCtx('run_command')).map((h) => h.command))
      .toEqual([]);
  });
});
