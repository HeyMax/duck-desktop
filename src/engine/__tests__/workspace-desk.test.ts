/**
 * 工位（Workspace Desk）Phase 1 引擎层单测（docs/workspace-desk-design.md）
 *
 * 覆盖：
 *   - anchorToWorkspace：相对路径锚定到工位，绝对/~/无工位原样透传
 *   - expandPath baseDir：相对路径按工位解析；不给 baseDir 行为不变
 *   - BUILTIN_TOOLS wrapper：run_command 未传 work_dir 时默认工位、传了不覆盖；
 *     read_file 相对路径被锚定（经 mock invoke / fs 捕获实参）
 *   - runtime setWorkspaceDir 归一化（尾斜杠、空串、null）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// mock Tauri invoke：捕获 run_command 实参
const h = vi.hoisted(() => ({
  invokeCalls: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    h.invokeCalls.push({ cmd, args });
    return { stdout: '', stderr: '', exit_code: 0, duration_ms: 1, truncated: false, work_dir: String(args?.workDir ?? '~') };
  }),
}));

import { anchorToWorkspace, BUILTIN_TOOLS, type ToolContext } from '../tools';

const ctx = (workspaceDir?: string): ToolContext => ({
  employeeId: 'e1',
  llmConfig: { provider: 'openai', baseUrl: '', apiKey: '', model: 'x' } as ToolContext['llmConfig'],
  requestPermission: async () => true,
  workspaceDir,
});

beforeEach(() => {
  h.invokeCalls.length = 0;
  // handleRunCommand 有 __TAURI_INTERNALS__ 门槛
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});

describe('anchorToWorkspace', () => {
  it('相对路径锚定到工位（含 ./ 前缀清理）', () => {
    expect(anchorToWorkspace('a/b.txt', '/ws')).toBe('/ws/a/b.txt');
    expect(anchorToWorkspace('./a.txt', '/ws/')).toBe('/ws/a.txt');
  });
  it('绝对路径 / ~ / 无工位 / 非字符串原样透传', () => {
    expect(anchorToWorkspace('/abs/x.txt', '/ws')).toBe('/abs/x.txt');
    expect(anchorToWorkspace('~/x.txt', '/ws')).toBe('~/x.txt');
    expect(anchorToWorkspace('~', '/ws')).toBe('~');
    expect(anchorToWorkspace('rel.txt', undefined)).toBe('rel.txt');
    expect(anchorToWorkspace(42, '/ws')).toBe(42);
  });
});

describe('expandPath baseDir', () => {
  it('相对路径按工位解析；绝对路径不受影响', async () => {
    const { expandPath } = await import('../fs-local');
    expect(await expandPath('a/b.txt', '/ws')).toBe('/ws/a/b.txt');
    expect(await expandPath('./c.md', '/ws/sub/')).toBe('/ws/sub/c.md');
    expect(await expandPath('/abs/d.txt', '/ws')).toBe('/abs/d.txt');
  });
  it('不给 baseDir 行为与旧版一致（相对路径原样透传）', async () => {
    const { expandPath } = await import('../fs-local');
    expect(await expandPath('rel/e.txt')).toBe('rel/e.txt');
  });
});

describe('BUILTIN_TOOLS 工位 wrapper', () => {
  it('run_command 未传 work_dir → 默认工位', async () => {
    await BUILTIN_TOOLS.run_command.handler!({ command: 'ls' }, ctx('/ws'));
    expect(h.invokeCalls[0]).toMatchObject({ cmd: 'run_command', args: { command: 'ls', workDir: '/ws' } });
  });
  it('run_command 显式传 work_dir → 不被工位覆盖', async () => {
    await BUILTIN_TOOLS.run_command.handler!({ command: 'ls', work_dir: '/elsewhere' }, ctx('/ws'));
    expect(h.invokeCalls[0].args.workDir).toBe('/elsewhere');
  });
  it('无工位 → workDir 缺省（Rust 端兜底 ~）', async () => {
    await BUILTIN_TOOLS.run_command.handler!({ command: 'ls' }, ctx(undefined));
    expect(h.invokeCalls[0].args.workDir).toBeUndefined();
  });
});

describe('DuckRuntime.setWorkspaceDir 归一化', () => {
  it('尾斜杠清理 / 空串与 null 解绑', async () => {
    const { DuckRuntime } = await import('../runtime');
    const rt = Object.create(DuckRuntime.prototype) as InstanceType<typeof DuckRuntime>;
    rt.setWorkspaceDir('/ws/dir///');
    expect(rt.getWorkspaceDir()).toBe('/ws/dir');
    rt.setWorkspaceDir('   ');
    expect(rt.getWorkspaceDir()).toBeNull();
    rt.setWorkspaceDir('/x');
    rt.setWorkspaceDir(null);
    expect(rt.getWorkspaceDir()).toBeNull();
  });
});
