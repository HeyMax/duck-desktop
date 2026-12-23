import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();

vi.mock('../storage', () => ({
  storageBackend: {
    readFile: vi.fn(async (path: string) => files.get(path) ?? null),
    writeFile: vi.fn(async (path: string, content: string) => {
      files.set(path, content);
    }),
    writeBinaryFile: vi.fn(),
    listFiles: vi.fn(async () => []),
    listSubdirs: vi.fn(async () => []),
    removeFile: vi.fn(async (path: string) => {
      files.delete(path);
    }),
  },
}));

import {
  ensureRemoteIdentity,
  loadRemoteIdentity,
  identityHostId,
  identityStaticKeyPair,
  identitySigningKeyPair,
  loadPairedDevices,
  registerPairedDevice,
  revokePairedDevice,
  touchDeviceLastSeen,
} from '../remote/store';
import { generateKeyPair, toB64, deriveDeviceId, fromB64 } from '../remote/crypto';

beforeEach(() => {
  files.clear();
});

describe('duck-remote store: 身份', () => {
  it('ensureRemoteIdentity 首次生成，二次幂等', async () => {
    expect(await loadRemoteIdentity()).toBeNull();
    const id1 = await ensureRemoteIdentity();
    const id2 = await ensureRemoteIdentity();
    expect(id2).toEqual(id1);
    expect(files.has('.duck/remote/identity.json')).toBe(true);
  });

  it('身份字段能还原成可用密钥对', async () => {
    const identity = await ensureRemoteIdentity();
    const stat = identityStaticKeyPair(identity);
    const signing = identitySigningKeyPair(identity);
    expect(stat.secretKey).toHaveLength(32);
    expect(stat.publicKey).toHaveLength(32);
    expect(signing.publicKey).toHaveLength(32);
    expect(identityHostId(identity)).toHaveLength(22);
  });

  it('identity 文件损坏时返回 null 不抛', async () => {
    files.set('.duck/remote/identity.json', '{broken');
    expect(await loadRemoteIdentity()).toBeNull();
  });
});

describe('duck-remote store: 设备清单', () => {
  it('默认空清单（铁律 #8 兜底）', async () => {
    expect(await loadPairedDevices()).toEqual([]);
    files.set('.duck/remote/devices.json', '{"unexpected": true}');
    expect(await loadPairedDevices()).toEqual([]);
  });

  it('注册 → 列出 → 吊销', async () => {
    const kp = generateKeyPair();
    const pub = toB64(kp.publicKey);
    const dev = await registerPairedDevice(pub, 'iPhone 17');
    expect(dev.deviceId).toBe(deriveDeviceId(kp.publicKey));
    expect((await loadPairedDevices()).map((d) => d.name)).toEqual(['iPhone 17']);
    await revokePairedDevice(dev.deviceId);
    expect(await loadPairedDevices()).toEqual([]);
  });

  it('同一设备重复配对覆盖更新不重复', async () => {
    const kp = generateKeyPair();
    const pub = toB64(kp.publicKey);
    await registerPairedDevice(pub, '旧名字');
    await registerPairedDevice(pub, '新名字');
    const devices = await loadPairedDevices();
    expect(devices).toHaveLength(1);
    expect(devices[0].name).toBe('新名字');
  });

  it('设备名超长截断 + 空名兜底', async () => {
    const a = await registerPairedDevice(toB64(generateKeyPair().publicKey), 'x'.repeat(200));
    expect(a.name).toHaveLength(60);
    const b = await registerPairedDevice(toB64(generateKeyPair().publicKey), '   ');
    expect(b.name).toBe('未命名设备');
  });

  it('touchDeviceLastSeen 更新时间戳，未知设备静默', async () => {
    const kp = generateKeyPair();
    const dev = await registerPairedDevice(toB64(kp.publicKey), 'iPad');
    await touchDeviceLastSeen(dev.deviceId);
    const [stored] = await loadPairedDevices();
    expect(stored.lastSeenAt).toBeTruthy();
    await touchDeviceLastSeen('nonexistent');
  });

  it('注册存储的公钥能还原原始字节', async () => {
    const kp = generateKeyPair();
    const dev = await registerPairedDevice(toB64(kp.publicKey), 'test');
    expect(fromB64(dev.publicKey)).toEqual(kp.publicKey);
  });
});
