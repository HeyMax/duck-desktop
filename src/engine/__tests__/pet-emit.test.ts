import { describe, it, expect } from 'vitest';
import {
  petStateForTool,
  emitPetState,
  emitPetAssistantStart,
  emitPetAssistantStream,
  emitPetAssistantDone,
} from '../pet-emit';

describe('petStateForTool', () => {
  it('鼠标类工具 → tool-clicking', () => {
    expect(petStateForTool('mouse_click')).toBe('tool-clicking');
    expect(petStateForTool('mouse_drag')).toBe('tool-clicking');
    expect(petStateForTool('mouse_move')).toBe('tool-clicking');
    expect(petStateForTool('mouse_scroll')).toBe('tool-clicking');
    expect(petStateForTool('focus_window')).toBe('tool-clicking');
  });

  it('键盘类工具 → tool-typing', () => {
    expect(petStateForTool('keyboard_type')).toBe('tool-typing');
    expect(petStateForTool('keyboard_press')).toBe('tool-typing');
  });

  it('屏幕/视觉类工具 → tool-screen', () => {
    expect(petStateForTool('screen_capture')).toBe('tool-screen');
    expect(petStateForTool('screen_describe')).toBe('tool-screen');
    expect(petStateForTool('list_windows')).toBe('tool-screen');
    expect(petStateForTool('get_active_window')).toBe('tool-screen');
  });

  it('其他工具默认 → tool-thinking', () => {
    expect(petStateForTool('web_search')).toBe('tool-thinking');
    expect(petStateForTool('web_fetch')).toBe('tool-thinking');
    expect(petStateForTool('read_file')).toBe('tool-thinking');
    expect(petStateForTool('run_command')).toBe('tool-thinking');
    expect(petStateForTool('save_note')).toBe('tool-thinking');
    expect(petStateForTool('todo_add')).toBe('tool-thinking');
    expect(petStateForTool('某个未知未来工具')).toBe('tool-thinking');
  });
});

describe('emitPetState 浏览器降级', () => {
  it('在非 Tauri 环境下不抛异常（fire-and-forget）', () => {
    // happy-dom 没 __TAURI_INTERNALS__，应该是 silent no-op
    expect(() => emitPetState('idle')).not.toThrow();
    expect(() => emitPetState('streaming')).not.toThrow();
    expect(() => emitPetState('aborted')).not.toThrow();
  });
});

describe('emitPetAssistant* 浏览器降级 + 签名容错', () => {
  it('start 接受 userMessage 也接受 undefined（向后兼容）', () => {
    expect(() => emitPetAssistantStart()).not.toThrow();
    expect(() => emitPetAssistantStart(undefined)).not.toThrow();
    expect(() => emitPetAssistantStart('')).not.toThrow();
    expect(() => emitPetAssistantStart('今天天气怎么样')).not.toThrow();
    // 大段文本 / 含换行 / 异常字符 都不该让 emit 抛
    expect(() => emitPetAssistantStart('a'.repeat(10000))).not.toThrow();
    expect(() => emitPetAssistantStart('line1\nline2\n\nline3')).not.toThrow();
  });

  it('stream / done 在非 Tauri 下也是 silent no-op', () => {
    expect(() => emitPetAssistantStream('partial token...')).not.toThrow();
    expect(() => emitPetAssistantStream('')).not.toThrow();
    expect(() => emitPetAssistantDone('完整回复内容')).not.toThrow();
    expect(() => emitPetAssistantDone('')).not.toThrow();
  });
});
