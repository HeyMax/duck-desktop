/**
 * v0.4 D：extractToolHint + formatDuration 单测。
 *
 * 覆盖全 18 内置工具 + 边界（缺 args / 长 string 截断 / 通用 fallback）。
 * 给 UI 跑出"agent 在 grep XXX / read XXX / run command" 这种透明度的硬保障。
 */
import { describe, it, expect } from 'vitest';
import { extractToolHint, formatDuration } from '../tool-hint';
import type { ToolCallRecord } from '../types';

function tc(name: string, args: Record<string, unknown> = {}): ToolCallRecord {
  return { id: 't1', name, arguments: args, status: 'done' };
}

describe('v0.4 D extractToolHint', () => {
  it('web_search / search_product_kb → query', () => {
    expect(extractToolHint(tc('web_search', { query: 'Tauri 2.x changelog' }))).toBe('Tauri 2.x changelog');
    expect(extractToolHint(tc('search_product_kb', { keyword: '桌宠形态' }))).toBe('桌宠形态');
  });

  it('web_fetch → url (truncated 60)', () => {
    const longUrl = 'https://example.com/' + 'a'.repeat(100);
    const hint = extractToolHint(tc('web_fetch', { url: longUrl }));
    expect(hint.endsWith('…')).toBe(true);
    expect(hint.length).toBeLessThanOrEqual(61);
  });

  it('read_file / list_directory / write_file → basename(path)', () => {
    expect(extractToolHint(tc('read_file', { path: '/Users/foo/bar.txt' }))).toBe('bar.txt');
    expect(extractToolHint(tc('list_directory', { path: '/etc/nginx' }))).toBe('nginx');
    expect(extractToolHint(tc('write_file', { path: 'C:\\Users\\foo\\out.json' }))).toBe('out.json');
  });

  it('edit_file → basename + old_string snippet', () => {
    const hint = extractToolHint(tc('edit_file', {
      path: '/a/b/runtime.ts',
      old_string: 'permissionMode: "suggest"',
    }));
    expect(hint).toBe('runtime.ts · "permissionMode: \"suggest\""');
  });

  it('glob_files → pattern in basename(root)', () => {
    expect(extractToolHint(tc('glob_files', { pattern: '**/*.tsx', root: '/Users/foo/duck/src' })))
      .toBe('**/*.tsx in src');
  });

  it('grep_content → "pattern" in basename(root)', () => {
    expect(extractToolHint(tc('grep_content', { pattern: 'TODO', root: '/Users/foo/duck/src' })))
      .toBe('"TODO" in src');
  });

  it('run_command → first line, truncated 80', () => {
    expect(extractToolHint(tc('run_command', { command: 'ls -la\nrm tmp' }))).toBe('ls -la');
    const long = 'find / -name "*.tsx" | xargs wc -l | sort -rn | head -100 | awk \'{print $1, $2}\' | column -t';
    const h = extractToolHint(tc('run_command', { command: long }));
    expect(h.endsWith('…')).toBe(true);
    expect(h.length).toBeLessThanOrEqual(81);
  });

  it('todo_add / todo_update', () => {
    expect(extractToolHint(tc('todo_add', { subject: '修复 vision boundary bug' }))).toBe('修复 vision boundary bug');
    // 11-char id 触发 truncate 到 8 chars + '…'
    expect(extractToolHint(tc('todo_update', { id: 'abc12345xyz', status: 'completed' }))).toBe('abc12345… → completed');
    // 短 id 不截断
    expect(extractToolHint(tc('todo_update', { id: 'abc', status: 'in_progress' }))).toBe('abc → in_progress');
  });

  it('todo_list / current_datetime / list_windows / get_active_window → 空 hint', () => {
    expect(extractToolHint(tc('todo_list'))).toBe('');
    expect(extractToolHint(tc('current_datetime'))).toBe('');
    expect(extractToolHint(tc('list_windows'))).toBe('');
    expect(extractToolHint(tc('get_active_window'))).toBe('');
  });

  it('calculator → expression', () => {
    expect(extractToolHint(tc('calculator', { expression: '(10000 - 1500) * 0.06' }))).toBe('(10000 - 1500) * 0.06');
  });

  it('screen_capture → region 信息', () => {
    expect(extractToolHint(tc('screen_capture', {}))).toBe('full');
    expect(extractToolHint(tc('screen_capture', { region: 'full' }))).toBe('full');
    expect(extractToolHint(tc('screen_capture', { region: 'window', target: 'WeChat' }))).toBe('window WeChat');
  });

  it('mouse_click / mouse_move → 坐标', () => {
    expect(extractToolHint(tc('mouse_click', { x: 100, y: 200 }))).toBe('(100, 200)');
    expect(extractToolHint(tc('mouse_move', { x: 50, y: 60 }))).toBe('(50, 60)');
  });

  it('mouse_drag → from → to', () => {
    expect(extractToolHint(tc('mouse_drag', { from_x: 10, from_y: 20, to_x: 30, to_y: 40 })))
      .toBe('(10, 20) → (30, 40)');
  });

  it('mouse_scroll → direction × amount', () => {
    expect(extractToolHint(tc('mouse_scroll', {}))).toBe('down × 1');
    expect(extractToolHint(tc('mouse_scroll', { direction: 'up', amount: 5 }))).toBe('up × 5');
  });

  it('keyboard_type → text quoted', () => {
    expect(extractToolHint(tc('keyboard_type', { text: 'Hello' }))).toBe('"Hello"');
  });

  it('keyboard_press → key(s)', () => {
    expect(extractToolHint(tc('keyboard_press', { keys: ['meta', 'space'] }))).toBe('meta+space');
    expect(extractToolHint(tc('keyboard_press', { key: 'enter' }))).toBe('enter');
  });

  it('focus_window → app_name 或 window_id', () => {
    expect(extractToolHint(tc('focus_window', { app_name: 'DingTalk' }))).toBe('DingTalk');
    expect(extractToolHint(tc('focus_window', { window_id: 12345 }))).toBe('?'); // 不是 string 走 fallback
  });

  it('delegate_to_employee → target: task', () => {
    expect(extractToolHint(tc('delegate_to_employee', {
      employee_name: '码哥',
      task: '帮我看看这段 React useEffect 哪里有依赖问题',
    }))).toBe('→ 码哥: 帮我看看这段 React useEffect 哪里有依赖问题');
  });

  it('未知 tool → 通用 fallback：第一个 string arg', () => {
    expect(extractToolHint(tc('some_custom_tool', { foo: 123, bar: 'first string', baz: 'second' })))
      .toBe('first string');
    expect(extractToolHint(tc('completely_empty', {}))).toBe('');
  });
});

describe('v0.4 D formatDuration', () => {
  it('undefined / null → 空', () => {
    expect(formatDuration(undefined)).toBe('');
    expect(formatDuration(undefined as unknown as number)).toBe('');
  });

  it('< 1s → ms', () => {
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(500)).toBe('500ms');
    expect(formatDuration(999)).toBe('999ms');
  });

  it('< 1min → s（1 位小数）', () => {
    expect(formatDuration(1000)).toBe('1.0s');
    expect(formatDuration(1500)).toBe('1.5s');
    expect(formatDuration(59999)).toBe('60.0s');
  });

  it('≥ 1min → Xm Ys', () => {
    expect(formatDuration(60000)).toBe('1m0s');
    expect(formatDuration(125000)).toBe('2m5s');
    expect(formatDuration(3661000)).toBe('61m1s');
  });
});
