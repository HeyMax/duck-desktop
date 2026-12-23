import { describe, it, expect } from 'vitest';
import { truncateUserMessage } from '../SpeechBubble';

describe('truncateUserMessage', () => {
  it('null/undefined/空白 → null', () => {
    expect(truncateUserMessage(null)).toBeNull();
    expect(truncateUserMessage(undefined)).toBeNull();
    expect(truncateUserMessage('')).toBeNull();
    expect(truncateUserMessage('   ')).toBeNull();
    expect(truncateUserMessage('\n\t\n')).toBeNull();
  });

  it('短消息原样返回（trimmed）', () => {
    expect(truncateUserMessage('hello')).toBe('hello');
    expect(truncateUserMessage('  hello  ')).toBe('hello');
    expect(truncateUserMessage('今天天气怎么样')).toBe('今天天气怎么样');
  });

  it('换行 / 多空白折叠为单空格（顶栏只能单行展示）', () => {
    expect(truncateUserMessage('a\nb\nc')).toBe('a b c');
    expect(truncateUserMessage('a   b\t\tc')).toBe('a b c');
    expect(truncateUserMessage('first line\n\nsecond line')).toBe('first line second line');
  });

  it('超长消息截到 maxLen + "…"', () => {
    const long = 'a'.repeat(100);
    const out = truncateUserMessage(long, 60);
    expect(out).not.toBeNull();
    expect(out!.endsWith('…')).toBe(true);
    expect(out!.length).toBe(61); // 60 字符 + 1 省略号
  });

  it('恰好 maxLen 不截', () => {
    const exact = 'x'.repeat(60);
    expect(truncateUserMessage(exact, 60)).toBe(exact);
    expect(truncateUserMessage(exact, 60)!.endsWith('…')).toBe(false);
  });

  it('默认 maxLen=60', () => {
    const sixty = 'b'.repeat(60);
    const sixtyOne = 'b'.repeat(61);
    expect(truncateUserMessage(sixty)).toBe(sixty);
    expect(truncateUserMessage(sixtyOne)!.length).toBe(61); // 60 b + …
  });

  it('自定义 maxLen', () => {
    expect(truncateUserMessage('abcdefghij', 5)).toBe('abcde…');
    expect(truncateUserMessage('abcd', 5)).toBe('abcd');
  });

  it('中文字符按字符数算（不是字节数）', () => {
    const cn = '今'.repeat(80);
    const out = truncateUserMessage(cn, 60);
    expect(out!.length).toBe(61); // 60 中文 + 省略号
    expect([...out!].slice(0, 60).every((c) => c === '今')).toBe(true);
  });

  it('用户长输入折叠空白后再截短', () => {
    const messy = '   今天\n天气\n\n怎么样   '.repeat(20);
    const out = truncateUserMessage(messy, 30);
    expect(out!.endsWith('…')).toBe(true);
    expect(out).not.toContain('\n');
    expect(out).not.toContain('  '); // 不连续两个空格
  });
});
