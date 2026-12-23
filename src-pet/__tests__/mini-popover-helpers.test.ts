import { describe, it, expect } from 'vitest';
import { shouldSendOnEnter } from '../MiniPopover';

/**
 * IME 三重保险：
 *  1. nativeEvent.isComposing（现代浏览器标准）
 *  2. keyCode === 229（部分输入法的兜底键值）
 *  3. 调用方维护的 composing state（onCompositionStart/End）
 *
 * 任意一个为 true 都不能 send。
 */
describe('shouldSendOnEnter — IME 三重保险', () => {
  it('普通 Enter（无 IME）→ 发送', () => {
    expect(shouldSendOnEnter({ key: 'Enter', shiftKey: false }, false)).toBe(true);
  });

  it('Shift+Enter → 不发送（换行）', () => {
    expect(shouldSendOnEnter({ key: 'Enter', shiftKey: true }, false)).toBe(false);
  });

  it('非 Enter 键 → 不发送', () => {
    expect(shouldSendOnEnter({ key: 'a', shiftKey: false }, false)).toBe(false);
    expect(shouldSendOnEnter({ key: 'Tab', shiftKey: false }, false)).toBe(false);
  });

  it('Enter + isComposing=true（中文输入法选词中） → 不发送', () => {
    expect(
      shouldSendOnEnter({ key: 'Enter', shiftKey: false, isComposing: true }, false),
    ).toBe(false);
  });

  it('Enter + keyCode=229（IME composition 兜底信号） → 不发送', () => {
    expect(
      shouldSendOnEnter({ key: 'Enter', shiftKey: false, keyCode: 229 }, false),
    ).toBe(false);
  });

  it('Enter + composing state=true（onCompositionStart 已触发） → 不发送', () => {
    expect(shouldSendOnEnter({ key: 'Enter', shiftKey: false }, true)).toBe(false);
  });

  it('Enter + 三个 IME 信号都 false → 发送', () => {
    expect(
      shouldSendOnEnter(
        { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 },
        false,
      ),
    ).toBe(true);
  });

  it('Shift+Enter + 即使 composing → 仍不发送（shift 优先短路）', () => {
    expect(
      shouldSendOnEnter({ key: 'Enter', shiftKey: true, isComposing: true }, true),
    ).toBe(false);
  });
});
