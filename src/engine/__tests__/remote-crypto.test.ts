import { describe, it, expect } from 'vitest';
import {
  generateKeyPair,
  generateSigningKeyPair,
  deriveHostId,
  deriveDeviceId,
  sign,
  verify,
  sealTo,
  openSealed,
  beginHandshake,
  respondHandshake,
  SecureChannel,
  toB64,
  fromB64,
  toB64Url,
  fromB64Url,
  randomBytes,
} from '../remote/crypto';

describe('duck-remote crypto: 编码与身份', () => {
  it('base64 round-trip', () => {
    const data = randomBytes(64);
    expect(fromB64(toB64(data))).toEqual(data);
    expect(fromB64Url(toB64Url(data))).toEqual(data);
  });

  it('b64url 不含 +/= 字符（QR/URL 安全）', () => {
    for (let i = 0; i < 10; i++) {
      const s = toB64Url(randomBytes(33));
      expect(s).not.toMatch(/[+/=]/);
    }
  });

  it('hostId/deviceId 稳定且长度 22', () => {
    const kp = generateSigningKeyPair();
    const id1 = deriveHostId(kp.publicKey);
    const id2 = deriveHostId(kp.publicKey);
    expect(id1).toBe(id2);
    expect(id1).toHaveLength(22);
    const xkp = generateKeyPair();
    expect(deriveDeviceId(xkp.publicKey)).toHaveLength(22);
  });

  it('ed25519 签名验签 + 错误公钥拒绝', () => {
    const kp = generateSigningKeyPair();
    const msg = new TextEncoder().encode('challenge-nonce');
    const sig = sign(msg, kp.secretKey);
    expect(verify(sig, msg, kp.publicKey)).toBe(true);
    const other = generateSigningKeyPair();
    expect(verify(sig, msg, other.publicKey)).toBe(false);
  });
});

describe('duck-remote crypto: sealed box（配对阶段）', () => {
  it('host 能打开 device 发来的 sealed envelope', () => {
    const host = generateKeyPair();
    const body = { deviceName: 'iPhone', token: 'abc', devicePublicKey: 'xxx' };
    const env = sealTo(host.publicKey, body);
    expect(openSealed(env, host.secretKey, host.publicKey)).toEqual(body);
  });

  it('错误私钥打不开', () => {
    const host = generateKeyPair();
    const attacker = generateKeyPair();
    const env = sealTo(host.publicKey, { secret: true });
    expect(openSealed(env, attacker.secretKey, attacker.publicKey)).toBeNull();
  });

  it('密文被篡改返回 null', () => {
    const host = generateKeyPair();
    const env = sealTo(host.publicKey, { secret: true });
    const bytes = fromB64(env.box);
    bytes[0] ^= 0xff;
    expect(openSealed({ ...env, box: toB64(bytes) }, host.secretKey, host.publicKey)).toBeNull();
  });
});

describe('duck-remote crypto: 握手', () => {
  function pairedSides() {
    const device = generateKeyPair();
    const host = generateKeyPair();
    return { device, host };
  }

  it('双方独立推导出相同的会话密钥', () => {
    const { device, host } = pairedSides();
    const hs = beginHandshake(device, host.publicKey);
    const resp = respondHandshake(host, device.publicKey, hs.frame);
    expect(resp).not.toBeNull();
    const devKeys = hs.finish(resp!.reply);
    expect(devKeys).not.toBeNull();
    expect(toB64(devKeys!.c2h)).toBe(toB64(resp!.keys.c2h));
    expect(toB64(devKeys!.h2c)).toBe(toB64(resp!.keys.h2c));
    expect(toB64(devKeys!.c2h)).not.toBe(toB64(devKeys!.h2c));
  });

  it('未配对设备（host 不认识其公钥）的握手被拒', () => {
    const { device, host } = pairedSides();
    const stranger = generateKeyPair();
    const hs = beginHandshake(stranger, host.publicKey);
    // host 误用在册 device 的公钥来验 stranger 的 MAC → 必须失败
    expect(respondHandshake(host, device.publicKey, hs.frame)).toBeNull();
  });

  it('伪造 host（错误静态密钥）的 reply 被 device 拒绝', () => {
    const { device, host } = pairedSides();
    const fakeHost = generateKeyPair();
    const hs = beginHandshake(device, host.publicKey);
    const resp = respondHandshake(fakeHost, device.publicKey, hs.frame);
    // fakeHost 算出的 authKey 不同：要么 MAC 验不过直接 null，
    // 要么 device finish 时 MAC 对不上返回 null
    if (resp) {
      expect(hs.finish(resp.reply)).toBeNull();
    } else {
      expect(resp).toBeNull();
    }
  });

  it('握手帧被篡改时拒绝', () => {
    const { device, host } = pairedSides();
    const hs = beginHandshake(device, host.publicKey);
    const tampered = { ...hs.frame, nonceA: toB64(randomBytes(16)) };
    expect(respondHandshake(host, device.publicKey, tampered)).toBeNull();
  });

  it('两次握手产生不同会话密钥（前向保密基础）', () => {
    const { device, host } = pairedSides();
    const hs1 = beginHandshake(device, host.publicKey);
    const r1 = respondHandshake(host, device.publicKey, hs1.frame)!;
    const hs2 = beginHandshake(device, host.publicKey);
    const r2 = respondHandshake(host, device.publicKey, hs2.frame)!;
    expect(toB64(r1.keys.c2h)).not.toBe(toB64(r2.keys.c2h));
  });
});

describe('duck-remote crypto: SecureChannel', () => {
  function channelPair() {
    const device = generateKeyPair();
    const host = generateKeyPair();
    const hs = beginHandshake(device, host.publicKey);
    const resp = respondHandshake(host, device.publicKey, hs.frame)!;
    const devKeys = hs.finish(resp.reply)!;
    return {
      dev: new SecureChannel(devKeys, 'device'),
      hostCh: new SecureChannel(resp.keys, 'host'),
    };
  }

  it('双向加解密 round-trip', () => {
    const { dev, hostCh } = channelPair();
    const wire = dev.encrypt({ t: 'send', content: '你好' });
    expect(hostCh.decrypt(wire)).toEqual({ t: 'send', content: '你好' });
    const back = hostCh.encrypt({ t: 'state', streaming: true });
    expect(dev.decrypt(back)).toEqual({ t: 'state', streaming: true });
  });

  it('重放同一帧被拒（counter 不回退）', () => {
    const { dev, hostCh } = channelPair();
    const wire = dev.encrypt({ n: 1 });
    expect(hostCh.decrypt(wire)).toEqual({ n: 1 });
    expect(hostCh.decrypt(wire)).toBeNull();
  });

  it('篡改密文被拒', () => {
    const { dev, hostCh } = channelPair();
    const wire = dev.encrypt({ n: 1 });
    const dot = wire.indexOf('.');
    const bytes = fromB64(wire.slice(dot + 1));
    bytes[bytes.length - 1] ^= 0x01;
    expect(hostCh.decrypt(`${wire.slice(0, dot)}.${toB64(bytes)}`)).toBeNull();
  });

  it('方向隔离：device 发的帧 device 自己解不开', () => {
    const { dev } = channelPair();
    const wire = dev.encrypt({ n: 1 });
    expect(dev.decrypt(wire)).toBeNull();
  });

  it('连续多帧顺序解密成功', () => {
    const { dev, hostCh } = channelPair();
    for (let i = 0; i < 50; i++) {
      const wire = dev.encrypt({ i });
      expect(hostCh.decrypt(wire)).toEqual({ i });
    }
  });
});
