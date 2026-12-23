/**
 * v0.4 D：根据 tool name + arguments 提取"hint"——给用户看的 1 行行动摘要。
 * 对标 Claude Code 桌面版的"看得见 agent 在干啥"。覆盖所有 18 内置工具。
 *
 * 设计原则：
 *   - 优先抽最有信息量的 arg（path / query / command / pattern 等）
 *   - 截断长字符串（path 取 basename，command 取首段等）
 *   - 多 arg 工具用 → 分隔（如 grep "pattern" in path）
 *   - 找不到时返回空，badge 只显示 tool name
 *
 * 拆为独立 module（不在 Workspace.tsx 内联）便于纯函数单测。
 */
import type { ToolCallRecord } from './types';

export function extractToolHint(tc: ToolCallRecord): string {
  const a = tc.arguments || {};
  const s = (v: unknown): string => (typeof v === 'string' ? v : '');
  const basename = (p: string): string => {
    const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
    return idx >= 0 ? p.slice(idx + 1) : p;
  };
  const truncate = (str: string, n: number): string => (str.length > n ? str.slice(0, n) + '…' : str);

  switch (tc.name) {
    case 'web_search':
    case 'search_product_kb':
      return truncate(s(a.query) || s(a.keyword), 60);
    case 'web_fetch':
      return truncate(s(a.url), 60);
    case 'save_note':
      return truncate(s(a.key), 40);
    case 'read_file':
    case 'list_directory':
    case 'write_file':
      return basename(s(a.path)) || s(a.path);
    case 'edit_file': {
      const f = basename(s(a.path));
      const oldStr = s(a.old_string);
      return oldStr ? `${f} · "${truncate(oldStr, 30)}"` : f;
    }
    case 'glob_files':
      return `${s(a.pattern)} in ${basename(s(a.root))}`;
    case 'grep_content':
      return `"${truncate(s(a.pattern), 30)}" in ${basename(s(a.root))}`;
    case 'run_command':
      return truncate(s(a.command).split('\n')[0], 80);
    case 'todo_add':
      return truncate(s(a.subject), 50);
    case 'todo_update':
      return `${truncate(s(a.id), 8)} → ${s(a.status) || '?'}`;
    case 'todo_list':
    case 'current_datetime':
    case 'list_windows':
    case 'get_active_window':
      return '';
    case 'calculator':
      return truncate(s(a.expression), 40);
    case 'screen_capture': {
      const region = s(a.region);
      return region === 'window' ? `window ${s(a.target) || ''}`.trim() : (region || 'full');
    }
    case 'mouse_click':
    case 'mouse_move':
      return `(${a.x}, ${a.y})`;
    case 'mouse_drag':
      return `(${a.from_x}, ${a.from_y}) → (${a.to_x}, ${a.to_y})`;
    case 'mouse_scroll':
      return `${s(a.direction) || 'down'} × ${a.amount ?? 1}`;
    case 'keyboard_type':
      return truncate(`"${s(a.text)}"`, 50);
    case 'keyboard_press': {
      const keys = Array.isArray(a.keys) ? a.keys.join('+') : (s(a.key) || '?');
      return keys;
    }
    case 'focus_window':
      return s(a.app_name) || s(a.window_id) || '?';
    case 'delegate_to_employee': {
      const target = s(a.employee_name) || s(a.employee_id) || '?';
      return `→ ${target}: ${truncate(s(a.task), 40)}`;
    }
    default:
      // 通用 fallback：找第一个 string arg
      for (const v of Object.values(a)) {
        if (typeof v === 'string' && v) return truncate(v, 60);
      }
      return '';
  }
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || ms === null) return '';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m${Math.floor((ms % 60000) / 1000)}s`;
}
