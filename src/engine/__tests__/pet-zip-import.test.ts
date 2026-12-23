import { describe, it, expect } from 'vitest';
import { zipSync } from 'fflate';
import { parseCodexPetZip } from '../pet-zip-import';

function makePngBytes(width: number, height: number): Uint8Array {
  // 24-byte PNG header（足够通过 validateAtlasDimensions）
  const buf = new Uint8Array(24);
  buf.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 0);
  buf.set([0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52], 8);
  const dv = new DataView(buf.buffer);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  return buf;
}

describe('parseCodexPetZip', () => {
  it('合法的根目录 pet 包通过校验', () => {
    const manifest = {
      id: 'test-duck',
      displayName: '测试鸭',
      description: '',
      spritesheetPath: 'spritesheet.png',
    };
    const zip = zipSync({
      'pet.json': new TextEncoder().encode(JSON.stringify(manifest)),
      'spritesheet.png': makePngBytes(1536, 1872),
    });
    const r = parseCodexPetZip(zip);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.manifest.id).toBe('test-duck');
      expect(r.data.manifest.displayName).toBe('测试鸭');
      expect(r.data.atlasBytes.length).toBeGreaterThan(0);
    }
  });

  it('子目录布局也支持', () => {
    const manifest = {
      id: 'sub-pet',
      displayName: 'Sub Pet',
      description: '',
      spritesheetPath: 'spritesheet.png',
    };
    const zip = zipSync({
      'sub-pet/pet.json': new TextEncoder().encode(JSON.stringify(manifest)),
      'sub-pet/spritesheet.png': makePngBytes(1536, 1872),
    });
    const r = parseCodexPetZip(zip);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.manifest.id).toBe('sub-pet');
  });

  it('找不到 pet.json 拒绝', () => {
    const zip = zipSync({
      'random.txt': new TextEncoder().encode('hello'),
    });
    const r = parseCodexPetZip(zip);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/pet\.json/);
  });

  it('atlas 尺寸不对拒绝', () => {
    const manifest = {
      id: 'bad-pet',
      displayName: 'Bad',
      description: '',
      spritesheetPath: 'spritesheet.png',
    };
    const zip = zipSync({
      'pet.json': new TextEncoder().encode(JSON.stringify(manifest)),
      'spritesheet.png': makePngBytes(800, 600),
    });
    const r = parseCodexPetZip(zip);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/尺寸/);
  });

  it('manifest 缺必填字段拒绝', () => {
    const zip = zipSync({
      'pet.json': new TextEncoder().encode(JSON.stringify({ displayName: 'no id' })),
      'spritesheet.png': makePngBytes(1536, 1872),
    });
    const r = parseCodexPetZip(zip);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/Codex 规范|格式/);
  });

  it('atlas 文件路径不对拒绝', () => {
    const manifest = {
      id: 'p',
      displayName: 'p',
      description: '',
      spritesheetPath: 'wrong.png',
    };
    const zip = zipSync({
      'pet.json': new TextEncoder().encode(JSON.stringify(manifest)),
      'spritesheet.png': makePngBytes(1536, 1872),
    });
    const r = parseCodexPetZip(zip);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/atlas|wrong\.png/);
  });
});
