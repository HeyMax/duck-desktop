import { describe, it, expect } from 'vitest';
import {
  encodePairingPayload,
  parsePairingPayload,
  sanitizeMessageForRemote,
  summarizeToolArgs,
  type PairingPayload,
} from '../remote/protocol';
import type { Message } from '../types';

const SAMPLE: PairingPayload = {
  v: 1,
  relay: 'wss://dairadar.cn/duck-relay/ws',
  hostId: 'AbCdEfGhIjKlMnOpQrStUv',
  hostPub: 'aGVsbG8=',
  token: 'one-time-token',
  hostName: 'chan 的 MacBook',
};

describe('duck-remote protocol: 配对 payload', () => {
  it('encode → parse round-trip', () => {
    expect(parsePairingPayload(encodePairingPayload(SAMPLE))).toEqual(SAMPLE);
  });

  it('容忍前后空白', () => {
    expect(parsePairingPayload(`  ${encodePairingPayload(SAMPLE)}\n`)).toEqual(SAMPLE);
  });

  it('缺必填字段返回 null', () => {
    const { token: _token, ...withoutToken } = SAMPLE;
    expect(parsePairingPayload(JSON.stringify(withoutToken))).toBeNull();
  });

  it('非 JSON 垃圾输入返回 null 不抛异常', () => {
    expect(parsePairingPayload('hello world')).toBeNull();
    expect(parsePairingPayload('')).toBeNull();
    expect(parsePairingPayload('{broken')).toBeNull();
  });
});

describe('duck-remote protocol: 消息裁剪', () => {
  it('附件 data 被清空，其余字段保留', () => {
    const msg: Message = {
      id: 'm1',
      role: 'user',
      content: '看这张图',
      timestamp: 1,
      attachments: [
        {
          id: 'a1',
          kind: 'image',
          filename: 'big.png',
          mimeType: 'image/png',
          sizeBytes: 5_000_000,
          data: 'data:image/png;base64,AAAA...',
        },
      ],
    };
    const out = sanitizeMessageForRemote(msg);
    expect(out.attachments![0].data).toBe('');
    expect(out.attachments![0].filename).toBe('big.png');
    expect(out.content).toBe('看这张图');
    // 原对象不被改动
    expect(msg.attachments![0].data).not.toBe('');
  });

  it('无附件消息原样返回（同一引用，零开销）', () => {
    const msg: Message = { id: 'm2', role: 'assistant', content: 'hi', timestamp: 2 };
    expect(sanitizeMessageForRemote(msg)).toBe(msg);
  });
});

describe('duck-remote protocol: 权限摘要', () => {
  it('bash command 摘要', () => {
    expect(summarizeToolArgs('bash', { command: 'rm -rf /tmp/x' })).toBe('bash: rm -rf /tmp/x');
  });

  it('超长参数截断到 120 字符', () => {
    const long = 'x'.repeat(500);
    const out = summarizeToolArgs('write_file', { path: long });
    expect(out.length).toBeLessThanOrEqual('write_file: '.length + 120);
    expect(out.endsWith('...')).toBe(true);
  });

  it('多行命令折叠成单行', () => {
    expect(summarizeToolArgs('bash', { command: 'echo a\n  echo b' })).toBe('bash: echo a echo b');
  });

  it('无可读参数时只显示工具名', () => {
    expect(summarizeToolArgs('list_employees', {})).toBe('list_employees');
  });
});
