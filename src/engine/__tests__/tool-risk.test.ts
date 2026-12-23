import { describe, it, expect } from 'vitest';
import { isAutoEditSilent, AUTO_EDIT_SILENT_TOOLS } from '../tool-risk';

describe('tool-risk: auto-edit 静默放行集合', () => {
  it('安全只读类工具静默放行', () => {
    for (const t of [
      'read_file',
      'list_directory',
      'glob_files',
      'grep_content',
      'web_search',
      'web_fetch',
      'current_datetime',
      'calculator',
      'search_product_kb',
      'screen_capture',
      'list_windows',
      'get_active_window',
    ]) {
      expect(isAutoEditSilent(t), `${t} 应静默`).toBe(true);
    }
  });

  it('不可逆 / 外发 / 控屏类工具仍需弹窗（不静默）', () => {
    for (const t of [
      'write_file',
      'edit_file',
      'run_command',
      'run_command_bg',
      'save_note',
      'delegate_to_employee',
      'spawn_subagent',
      'mcp_invoke_tool',
      'schedule_wakeup',
      'mouse_click',
      'keyboard_type',
      'focus_window',
    ]) {
      expect(isAutoEditSilent(t), `${t} 不应静默`).toBe(false);
    }
  });

  it('未知工具默认不静默（保守）', () => {
    expect(isAutoEditSilent('some_unknown_tool')).toBe(false);
  });

  it('集合非空且不含写控工具', () => {
    expect(AUTO_EDIT_SILENT_TOOLS.size).toBeGreaterThan(8);
    expect(AUTO_EDIT_SILENT_TOOLS.has('write_file')).toBe(false);
    expect(AUTO_EDIT_SILENT_TOOLS.has('run_command')).toBe(false);
  });
});
