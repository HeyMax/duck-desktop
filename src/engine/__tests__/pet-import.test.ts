import { describe, it, expect } from 'vitest';
import { validatePetManifest, validateAtlasDimensions, BUILTIN_PET_IDS, uint8ToBase64 } from '../pet-import';

describe('validatePetManifest (Codex contract 4 字段)', () => {
  it('合法 manifest 通过', () => {
    expect(validatePetManifest({
      id: 'yellow-duckling',
      displayName: '黄鸭仔',
      description: 'a',
      spritesheetPath: 'spritesheet.png',
    })).toBe(true);
  });

  it('description 可以为空字符串', () => {
    expect(validatePetManifest({
      id: 'a',
      displayName: 'A',
      description: '',
      spritesheetPath: 's.png',
    })).toBe(true);
  });

  it('带 duck: 私有扩展也通过（双向兼容）', () => {
    expect(validatePetManifest({
      id: 'cool-fox',
      displayName: '酷狐狸',
      description: 'b',
      spritesheetPath: 'spritesheet.png',
      'duck:author': 'Duck Team',
      'duck:license': 'CC-BY-SA-4.0',
    })).toBe(true);
  });

  it('缺 id 拒绝', () => {
    expect(validatePetManifest({
      displayName: 'A',
      description: '',
      spritesheetPath: 's.png',
    })).toBe(false);
  });

  it('id 是空字符串拒绝', () => {
    expect(validatePetManifest({
      id: '   ',
      displayName: 'A',
      description: '',
      spritesheetPath: 's.png',
    })).toBe(false);
  });

  it('缺 displayName 拒绝', () => {
    expect(validatePetManifest({
      id: 'a',
      description: '',
      spritesheetPath: 's.png',
    })).toBe(false);
  });

  it('缺 spritesheetPath 拒绝', () => {
    expect(validatePetManifest({
      id: 'a',
      displayName: 'A',
      description: '',
    })).toBe(false);
  });

  it('id 含路径穿越拒绝', () => {
    expect(validatePetManifest({
      id: '../malicious',
      displayName: 'A',
      description: '',
      spritesheetPath: 's.png',
    })).toBe(false);
  });

  it('null / 非对象拒绝', () => {
    expect(validatePetManifest(null)).toBe(false);
    expect(validatePetManifest('string')).toBe(false);
    expect(validatePetManifest(123)).toBe(false);
  });
});

describe('validateAtlasDimensions', () => {
  function makePngHeader(width: number, height: number): Uint8Array {
    // PNG signature 8B + IHDR chunk header 8B + width 4B + height 4B
    const buf = new Uint8Array(24);
    // PNG signature
    buf.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 0);
    // IHDR length (13) + 'IHDR'
    buf.set([0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52], 8);
    // width / height big-endian
    const dv = new DataView(buf.buffer);
    dv.setUint32(16, width, false);
    dv.setUint32(20, height, false);
    return buf;
  }

  it('1536×1872 PNG 通过', () => {
    const r = validateAtlasDimensions(makePngHeader(1536, 1872));
    expect(r.ok).toBe(true);
    expect(r.format).toBe('png');
    expect(r.width).toBe(1536);
    expect(r.height).toBe(1872);
  });

  it('错误尺寸 PNG 拒绝', () => {
    const r = validateAtlasDimensions(makePngHeader(800, 600));
    expect(r.ok).toBe(false);
    expect(r.width).toBe(800);
    expect(r.height).toBe(600);
  });

  it('WebP magic 通过 (尺寸校验暂略)', () => {
    const buf = new Uint8Array(24);
    buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    buf.set([0x57, 0x45, 0x42, 0x50], 8);  // WEBP
    const r = validateAtlasDimensions(buf);
    expect(r.ok).toBe(true);
    expect(r.format).toBe('webp');
  });

  it('既不是 PNG 也不是 WebP 拒绝', () => {
    const r = validateAtlasDimensions(new Uint8Array(24).fill(0));
    expect(r.ok).toBe(false);
  });

  it('header 太短拒绝', () => {
    const r = validateAtlasDimensions(new Uint8Array(10));
    expect(r.ok).toBe(false);
  });
});

describe('uint8ToBase64 (regression: Codex pet 导入栈溢出 v0.2.1)', () => {
  it('小数据 roundtrip 正确', () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const b64 = uint8ToBase64(bytes);
    const decoded = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    expect(Array.from(decoded)).toEqual(Array.from(bytes));
  });

  it('1MB Uint8Array 编码不爆栈 (v0.2.1 bug 回归)', () => {
    // 真正的 Codex atlas (1536×1872 PNG/WebP) 几百 KB 起步，老实现 spread 阈值 ~65535 必挂
    const size = 1024 * 1024;
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = i & 0xff;
    const b64 = uint8ToBase64(bytes);
    expect(b64.length).toBeGreaterThan(size); // base64 膨胀 ~33%
    // 抽样 roundtrip 验证编码正确（不全量 atob 省时间）
    const decoded = Uint8Array.from(atob(b64.slice(0, 8)), (c) => c.charCodeAt(0));
    expect(decoded[0]).toBe(0);
    expect(decoded[1]).toBe(1);
    expect(decoded[5]).toBe(5);
  });

  it('chunk 边界数据 (恰好 0x8000 整数倍) 正确', () => {
    const sizes = [0x7fff, 0x8000, 0x8001, 0x10000, 0x10001];
    for (const size of sizes) {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i++) bytes[i] = (i * 7) & 0xff;
      const b64 = uint8ToBase64(bytes);
      const decoded = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      expect(decoded.length).toBe(size);
      expect(decoded[0]).toBe(bytes[0]);
      expect(decoded[size - 1]).toBe(bytes[size - 1]);
    }
  });
});

describe('BUILTIN_PET_IDS', () => {
  it('ships only the three MIT pets', () => {
    expect([...BUILTIN_PET_IDS]).toEqual(['rubber-duck-2-0', 'review-owl', 'terminal-ghost']);
  });
});
