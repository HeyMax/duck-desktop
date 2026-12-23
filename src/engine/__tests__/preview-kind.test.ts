import { describe, it, expect } from 'vitest';
import { previewKind, isPreviewableArtifact } from '../preview-kind';

describe('previewKind', () => {
  it('识别 html', () => {
    expect(previewKind('/x/index.html')).toBe('html');
    expect(previewKind('a.HTM')).toBe('html');
  });
  it('识别 markdown', () => {
    expect(previewKind('~/notes/readme.md')).toBe('markdown');
    expect(previewKind('doc.markdown')).toBe('markdown');
  });
  it('svg 单独归类（可 data URL 内联）', () => {
    expect(previewKind('chart.svg')).toBe('svg');
  });
  it('识别位图', () => {
    for (const p of ['a.png', 'b.jpg', 'c.jpeg', 'd.gif', 'e.webp', 'f.avif']) {
      expect(previewKind(p)).toBe('image');
    }
  });
  it('识别文档（抽取文本）', () => {
    for (const p of ['a.pdf', 'b.docx', 'c.xlsx', 'd.csv']) {
      expect(previewKind(p)).toBe('document');
    }
  });
  it('源码/未知一律 text', () => {
    expect(previewKind('main.ts')).toBe('text');
    expect(previewKind('a.py')).toBe('text');
    expect(previewKind('noext')).toBe('text');
    expect(previewKind('data.json')).toBe('text');
  });
  it('大小写与路径分隔不敏感', () => {
    expect(previewKind('C:\\Users\\x\\Page.HTML')).toBe('html');
  });
});

describe('isPreviewableArtifact', () => {
  it('可渲染产物自动跟随', () => {
    for (const p of ['x.html', 'x.md', 'x.png', 'x.svg', 'x.pdf', 'x.docx']) {
      expect(isPreviewableArtifact(p)).toBe(true);
    }
  });
  it('源码/文本不自动打扰', () => {
    for (const p of ['x.ts', 'x.py', 'x.json', 'x.txt', 'x.log', 'noext']) {
      expect(isPreviewableArtifact(p)).toBe(false);
    }
  });
});
