/**
 * v0.4-U: evaluatePermissionRules 纯函数单测。
 *
 * 覆盖：
 *   - 空 rules / 无 match
 *   - toolName 精确匹配 + 不匹配
 *   - argPattern regex match / no-match / 非法 regex 跳过
 *   - disabled rule 跳过
 *   - first match wins（顺序敏感）
 *   - 三种 action: allow / deny / ask
 */
import { describe, it, expect } from 'vitest';
import {
  evaluatePermissionRules,
  type PermissionRule,
} from '../permission-rules';

describe('v0.4-U evaluatePermissionRules', () => {
  it('空 rules / undefined → matched: false', () => {
    expect(evaluatePermissionRules(undefined, 'run_command', {}).matched).toBe(false);
    expect(evaluatePermissionRules([], 'run_command', {}).matched).toBe(false);
  });

  it('toolName 不匹配 → matched: false', () => {
    const rules: PermissionRule[] = [{ toolName: 'web_search', action: 'allow' }];
    expect(evaluatePermissionRules(rules, 'run_command', {}).matched).toBe(false);
  });

  it('toolName 精确匹配 + 无 argPattern → match action=allow', () => {
    const rules: PermissionRule[] = [{ toolName: 'web_search', action: 'allow' }];
    const r = evaluatePermissionRules(rules, 'web_search', { query: 'x' });
    expect(r.matched).toBe(true);
    expect(r.action).toBe('allow');
  });

  it('argPattern regex 匹配 → match', () => {
    const rules: PermissionRule[] = [
      { toolName: 'run_command', argPattern: '"command":"(ls|cat|grep|wc)\\b', action: 'allow' },
    ];
    expect(evaluatePermissionRules(rules, 'run_command', { command: 'ls -la' }).matched).toBe(true);
    expect(evaluatePermissionRules(rules, 'run_command', { command: 'cat foo' }).matched).toBe(true);
    expect(evaluatePermissionRules(rules, 'run_command', { command: 'grep x' }).matched).toBe(true);
  });

  it('argPattern 不匹配 + 仅一条 rule → matched: false', () => {
    const rules: PermissionRule[] = [
      { toolName: 'run_command', argPattern: '"command":"ls\\b', action: 'allow' },
    ];
    expect(evaluatePermissionRules(rules, 'run_command', { command: 'rm -rf' }).matched).toBe(false);
  });

  it('disabled rule 跳过', () => {
    const rules: PermissionRule[] = [
      { toolName: 'run_command', action: 'allow', enabled: false },
    ];
    expect(evaluatePermissionRules(rules, 'run_command', {}).matched).toBe(false);
  });

  it('非法 regex 跳过（不抛 + 不阻塞 next rule）', () => {
    const rules: PermissionRule[] = [
      { toolName: 'run_command', argPattern: '[unclosed', action: 'deny' },
      { toolName: 'run_command', action: 'allow' }, // 这条命中
    ];
    const r = evaluatePermissionRules(rules, 'run_command', {});
    expect(r.matched).toBe(true);
    expect(r.action).toBe('allow');
  });

  it('first match wins（顺序敏感）', () => {
    const rules: PermissionRule[] = [
      { toolName: 'run_command', argPattern: '"command":"rm', action: 'deny', description: 'no rm' },
      { toolName: 'run_command', action: 'allow', description: 'rest allowed' },
    ];
    const deny = evaluatePermissionRules(rules, 'run_command', { command: 'rm -rf' });
    expect(deny.action).toBe('deny');
    expect(deny.reason).toContain('no rm');
    const allow = evaluatePermissionRules(rules, 'run_command', { command: 'ls' });
    expect(allow.action).toBe('allow');
    expect(allow.reason).toContain('rest allowed');
  });

  it('action: deny → action 字段返回 deny', () => {
    const rules: PermissionRule[] = [{ toolName: 'run_command', action: 'deny' }];
    const r = evaluatePermissionRules(rules, 'run_command', {});
    expect(r.action).toBe('deny');
  });

  it('action: ask → action 字段返回 ask（调用方 fall through）', () => {
    const rules: PermissionRule[] = [{ toolName: 'run_command', action: 'ask' }];
    const r = evaluatePermissionRules(rules, 'run_command', {});
    expect(r.matched).toBe(true);
    expect(r.action).toBe('ask');
  });

  it('实际用例：禁危险 + 允许只读', () => {
    const rules: PermissionRule[] = [
      { toolName: 'run_command', argPattern: '"command":"(rm|chmod|chown|mv)\\b', action: 'deny', description: '禁文件破坏类' },
      { toolName: 'run_command', argPattern: '"command":"(ls|cat|grep|find|wc|head|tail|stat)\\b', action: 'allow', description: '只读命令自动通过' },
    ];
    // ls → allow
    expect(evaluatePermissionRules(rules, 'run_command', { command: 'ls -la' }).action).toBe('allow');
    // rm → deny
    expect(evaluatePermissionRules(rules, 'run_command', { command: 'rm tmp' }).action).toBe('deny');
    // chmod → deny
    expect(evaluatePermissionRules(rules, 'run_command', { command: 'chmod 755 x' }).action).toBe('deny');
    // 其他（npm install）→ no match → fall through
    expect(evaluatePermissionRules(rules, 'run_command', { command: 'npm install' }).matched).toBe(false);
  });

  it('MCP 工具名命名空间正常工作', () => {
    const rules: PermissionRule[] = [
      { toolName: 'mcp:github:create_issue', action: 'allow' },
    ];
    expect(evaluatePermissionRules(rules, 'mcp:github:create_issue', {}).action).toBe('allow');
    expect(evaluatePermissionRules(rules, 'mcp:github:list_repos', {}).matched).toBe(false);
  });
});
