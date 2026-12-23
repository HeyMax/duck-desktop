import { describe, it, expect } from 'vitest';
import {
  resolveEnabledTools,
  DEFAULT_ENABLED_TOOLS,
  CU_READ_TOOLS,
  CU_WRITE_TOOLS,
  PLAN_MODE_READ_ONLY_TOOLS,
} from '../tools';

describe('resolveEnabledTools — cu 三档跟随权限模式', () => {
  describe('role.tools = undefined（新角色走 DEFAULT_ENABLED_TOOLS）', () => {
    it('suggest 模式：DEFAULT ∪ CU_READ，不含 CU_WRITE', () => {
      const got = resolveEnabledTools(undefined, 'suggest');
      for (const n of CU_READ_TOOLS) expect(got).toContain(n);
      for (const n of CU_WRITE_TOOLS) expect(got).not.toContain(n);
      // DEFAULT 里其它工具也都在
      expect(got).toContain('web_search');
      expect(got).toContain('run_command');
    });

    it('auto-edit 模式：再 ∪ CU_WRITE', () => {
      const got = resolveEnabledTools(undefined, 'auto-edit');
      for (const n of CU_READ_TOOLS) expect(got).toContain(n);
      for (const n of CU_WRITE_TOOLS) expect(got).toContain(n);
    });

    it('yolo 模式：全部解锁', () => {
      const got = resolveEnabledTools(undefined, 'yolo');
      for (const n of CU_READ_TOOLS) expect(got).toContain(n);
      for (const n of CU_WRITE_TOOLS) expect(got).toContain(n);
    });
  });

  describe('role.tools 显式列出且不含 cu（如凉子陪聊 6 件套）', () => {
    const liangziTools = [
      'web_search',
      'web_fetch',
      'save_note',
      'current_datetime',
      'calculator',
      'delegate_to_employee',
    ];

    it('suggest 模式：凉子的 6 件套 + CU_READ 三件套（即使凉子 prompt 里没写 cu）', () => {
      const got = resolveEnabledTools(liangziTools, 'suggest');
      // 凉子自带的
      expect(got).toContain('web_search');
      expect(got).toContain('calculator');
      // cu read-only 自动并入
      for (const n of CU_READ_TOOLS) expect(got).toContain(n);
      // 写控不进
      for (const n of CU_WRITE_TOOLS) expect(got).not.toContain(n);
      // role 没列的（如 run_command）不会冒出来
      expect(got).not.toContain('run_command');
      expect(got).not.toContain('write_file');
    });

    it('yolo 模式：凉子 6 件套 + CU_READ + CU_WRITE，仍不会引入 run_command 等 role 没列的', () => {
      const got = resolveEnabledTools(liangziTools, 'yolo');
      for (const n of CU_READ_TOOLS) expect(got).toContain(n);
      for (const n of CU_WRITE_TOOLS) expect(got).toContain(n);
      expect(got).not.toContain('run_command');
      expect(got).not.toContain('write_file');
    });
  });

  describe('role.tools 显式包含 cu（如全职助手 helper）', () => {
    const helperTools = [
      'screen_capture',
      'list_windows',
      'get_active_window',
      'mouse_click',
      'mouse_move',
      'mouse_drag',
      'mouse_scroll',
      'keyboard_type',
      'keyboard_press',
      'focus_window',
      'run_command',
      'save_note',
      'current_datetime',
    ];

    it('suggest 模式：role 已带写控也不剔除（用户授权过了，runtime 不该越过 role 决策）', () => {
      const got = resolveEnabledTools(helperTools, 'suggest');
      // helper 自己列了写控 → 保留（resolveEnabledTools 只加不减）
      expect(got).toContain('mouse_click');
      expect(got).toContain('keyboard_type');
    });

    it('去重：CU_READ 不重复出现', () => {
      const got = resolveEnabledTools(helperTools, 'yolo');
      const screenCaptureCount = got.filter((n) => n === 'screen_capture').length;
      expect(screenCaptureCount).toBe(1);
    });
  });

  describe('返回值是新数组（不污染 DEFAULT_ENABLED_TOOLS）', () => {
    it('suggest 模式下 undefined 不返回 DEFAULT 引用本身', () => {
      const got = resolveEnabledTools(undefined, 'suggest');
      expect(got).not.toBe(DEFAULT_ENABLED_TOOLS);
    });
  });

  // v0.4 F：Plan mode 测试套
  describe('v0.4 F — Plan mode（read-only research）', () => {
    it('DEFAULT_ENABLED_TOOLS + plan：只含 PLAN_MODE_READ_ONLY 子集 + CU_READ', () => {
      const got = resolveEnabledTools(undefined, 'plan');
      // 应该有的（read-only）
      expect(got).toContain('web_search');
      expect(got).toContain('web_fetch');
      expect(got).toContain('read_file');
      expect(got).toContain('list_directory');
      expect(got).toContain('glob_files');
      expect(got).toContain('grep_content');
      expect(got).toContain('todo_add');
      expect(got).toContain('todo_update');
      expect(got).toContain('todo_list');
      expect(got).toContain('calculator');
      expect(got).toContain('current_datetime');
      expect(got).toContain('search_product_kb');
      expect(got).toContain('invoke_skill');
      // CU read 自动并入
      for (const n of CU_READ_TOOLS) expect(got).toContain(n);
      // 绝对不能有的（任何"写/执行/委派"工具）
      expect(got).not.toContain('write_file');
      expect(got).not.toContain('edit_file');
      expect(got).not.toContain('run_command');
      expect(got).not.toContain('save_note');
      expect(got).not.toContain('delegate_to_employee');
      // CU write 永远不能 plan 模式下出现
      for (const n of CU_WRITE_TOOLS) expect(got).not.toContain(n);
    });

    it('role.tools 显式列了 run_command 等写工具 → plan 模式过滤掉', () => {
      const helperLike = [
        'screen_capture', 'list_windows',
        'run_command', 'mouse_click', 'keyboard_type', 'focus_window',
        'web_search', 'read_file',
      ];
      const got = resolveEnabledTools(helperLike, 'plan');
      // role 列了但 read-only 的保留
      expect(got).toContain('web_search');
      expect(got).toContain('read_file');
      expect(got).toContain('screen_capture');
      // role 列了但是写工具的，plan 模式严格过滤掉（即使 role 显式 enable 过）
      expect(got).not.toContain('run_command');
      expect(got).not.toContain('mouse_click');
      expect(got).not.toContain('keyboard_type');
      expect(got).not.toContain('focus_window');
    });

    it('凉子 6 件套 + plan：删 delegate / save_note，保留 web/datetime/calc', () => {
      const liangziTools = [
        'web_search',
        'web_fetch',
        'save_note',
        'current_datetime',
        'calculator',
        'delegate_to_employee',
      ];
      const got = resolveEnabledTools(liangziTools, 'plan');
      expect(got).toContain('web_search');
      expect(got).toContain('web_fetch');
      expect(got).toContain('current_datetime');
      expect(got).toContain('calculator');
      // save_note 是 long-term memory write → plan 模式禁
      expect(got).not.toContain('save_note');
      // delegate 可能让 sub-agent 改东西 → plan 模式禁
      expect(got).not.toContain('delegate_to_employee');
      // cu read 自动并入
      for (const n of CU_READ_TOOLS) expect(got).toContain(n);
    });

    it('PLAN_MODE_READ_ONLY_TOOLS 常量结构正确（含必要全部 read-only 工具）', () => {
      const expected = [
        'web_search', 'web_fetch',
        'read_file', 'list_directory', 'glob_files', 'grep_content',
        'current_datetime', 'calculator', 'search_product_kb',
        'todo_add', 'todo_update', 'todo_list', 'invoke_skill',
      ];
      for (const tool of expected) {
        expect(PLAN_MODE_READ_ONLY_TOOLS).toContain(tool);
      }
      // 必须 NOT 含写工具
      const forbidden = [
        'write_file', 'edit_file', 'run_command', 'save_note',
        'delegate_to_employee', 'mouse_click', 'keyboard_type',
      ];
      for (const tool of forbidden) {
        expect(PLAN_MODE_READ_ONLY_TOOLS).not.toContain(tool);
      }
    });

    it('plan 模式返回值是新数组（不污染常量）', () => {
      const got = resolveEnabledTools(undefined, 'plan');
      expect(got).not.toBe(PLAN_MODE_READ_ONLY_TOOLS);
      expect(got).not.toBe(DEFAULT_ENABLED_TOOLS);
    });
  });
});
