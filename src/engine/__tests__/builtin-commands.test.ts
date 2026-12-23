import { describe, it, expect } from 'vitest';
import { BUILTIN_COMMANDS, matchBuiltinCommands } from '../builtin-commands';

describe('内置命令注册表', () => {
  it('包含 agent 常用前 5 命令 + 已有 compact/clear', () => {
    const names = BUILTIN_COMMANDS.map((c) => c.name);
    for (const n of ['/goal', '/model', '/plan', '/review', '/compact', '/clear', '/help']) {
      expect(names).toContain(n);
    }
  });

  it('每条都有非空 hint；带参命令才有 arg', () => {
    for (const c of BUILTIN_COMMANDS) {
      expect(c.name.startsWith('/')).toBe(true);
      expect(c.hint.trim().length).toBeGreaterThan(0);
    }
    // /goal /model 带参，/plan /help 无参
    expect(BUILTIN_COMMANDS.find((c) => c.name === '/goal')?.arg).toBeTruthy();
    expect(BUILTIN_COMMANDS.find((c) => c.name === '/model')?.arg).toBeTruthy();
    expect(BUILTIN_COMMANDS.find((c) => c.name === '/plan')?.arg).toBeUndefined();
    expect(BUILTIN_COMMANDS.find((c) => c.name === '/help')?.arg).toBeUndefined();
  });

  it('matchBuiltinCommands 前缀匹配', () => {
    // 单斜杠列全部
    expect(matchBuiltinCommands('/')).toHaveLength(BUILTIN_COMMANDS.length);
    // /go 只命中 /goal
    expect(matchBuiltinCommands('/go').map((c) => c.name)).toEqual(['/goal']);
    // 大小写不敏感
    expect(matchBuiltinCommands('/GOAL').map((c) => c.name)).toEqual(['/goal']);
    // /c 命中 /compact + /clear
    expect(matchBuiltinCommands('/c').map((c) => c.name).sort()).toEqual(['/clear', '/compact']);
    // 无匹配
    expect(matchBuiltinCommands('/zzz')).toHaveLength(0);
  });
});
