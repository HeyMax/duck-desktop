/**
 * duck-remote 加密核心（v0.7）
 *
 * 手机 PWA 遥控桌面达客的端到端加密层。中继服务器（duck-relay）只见密文，
 * 零知识。桌面端（Tauri webview）与手机端（浏览器）共用本模块，因此
 * 全部用纯 JS 的 @noble 系列，不依赖 WebCrypto 的曲线支持差异。
 *
 * 设计（Noise KK 简化变体）：
 * - 双方各持一对 x25519 静态密钥，配对完成后互知对方公钥
 * - 会话握手：双方再各出一对临时密钥，sessionKey 同时混入
 *   静态-静态 ECDH（身份认证）与 临时-临时 ECDH（前向保密）
 * - 握手消息带 HMAC(K_auth, transcript)，没有对方静态私钥的人
 *   既算不出 MAC 也推不出 sessionKey
 * - 数据帧 chacha20poly1305，方向各自独立 key + 单调计数 nonce，防重放
 * - 配对阶段（host 还不认识 device）用 sealed-box 风格：device 临时键
 *   对 host 静态公钥做 ECDH，密文里携带 device 静态公钥 + 一次性 token
 */
import { x25519, ed25519 } from '@noble/curves/ed25519.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

const PROTO_INFO = 'duck-remote-v1';

// ========== 编码 helpers ==========

export function toB64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function toB64Url(bytes: Uint8Array): string {
  return toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64Url(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
}

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function concatBytes(...arrs: Uint8Array[]): Uint8Array {
  const total = arrs.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ========== 密钥与身份 ==========

export interface KeyPair {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

/** x25519 静态/临时密钥对（ECDH 用） */
export function generateKeyPair(): KeyPair {
  const secretKey = x25519.utils.randomSecretKey();
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

/** ed25519 签名密钥对（仅 host 对 relay 证明 hostId 所有权用，不参与 E2E） */
export function generateSigningKeyPair(): KeyPair {
  const secretKey = ed25519.utils.randomSecretKey();
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}

export function sign(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return ed25519.sign(message, secretKey);
}

export function verify(sig: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    return ed25519.verify(sig, message, publicKey);
  } catch {
    return false;
  }
}

/** hostId = ed25519 签名公钥哈希的 base64url 前 22 字符（128bit），relay 路由用 */
export function deriveHostId(signingPublicKey: Uint8Array): string {
  return toB64Url(sha256(signingPublicKey)).slice(0, 22);
}

/** deviceId = x25519 静态公钥哈希，host 端识别已配对设备用 */
export function deriveDeviceId(staticPublicKey: Uint8Array): string {
  return toB64Url(sha256(staticPublicKey)).slice(0, 22);
}

// ========== AEAD 低层 ==========

function aeadEncrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, aad?: Uint8Array): Uint8Array {
  return chacha20poly1305(key, nonce, aad).encrypt(plaintext);
}

function aeadDecrypt(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, aad?: Uint8Array): Uint8Array {
  return chacha20poly1305(key, nonce, aad).decrypt(ciphertext);
}

/** 12 字节 nonce：4 字节方向标记 + 8 字节 big-endian 计数 */
function counterNonce(direction: number, counter: number): Uint8Array {
  const nonce = new Uint8Array(12);
  nonce[3] = direction & 0xff;
  const view = new DataView(nonce.buffer);
  // JS number 在 2^53 内安全，counter 远到不了
  view.setUint32(4, Math.floor(counter / 0x100000000));
  view.setUint32(8, counter >>> 0);
  return nonce;
}

// ========== 配对（sealed box） ==========

export interface PairingRequestBody {
  deviceName: string;
  /** QR 里的一次性 token（base64url） */
  token: string;
  /** device 的 x25519 静态公钥（base64） */
  devicePublicKey: string;
}

export interface SealedEnvelope {
  /** 发送方临时公钥（base64） */
  eph: string;
  /** 随机 nonce（base64） */
  nonce: string;
  /** AEAD 密文（base64） */
  box: string;
}

function sealedKey(shared: Uint8Array, eph: Uint8Array, recipientPub: Uint8Array, salt: Uint8Array): Uint8Array {
  return hkdf(sha256, concatBytes(shared, eph, recipientPub), salt, utf8(`${PROTO_INFO}/sealed`), 32);
}

/** 向 recipientPub（x25519）匿名加密一个 JSON object */
export function sealTo(recipientPub: Uint8Array, payload: unknown): SealedEnvelope {
  const eph = generateKeyPair();
  const nonce = randomBytes(12);
  const shared = x25519.getSharedSecret(eph.secretKey, recipientPub);
  const key = sealedKey(shared, eph.publicKey, recipientPub, nonce);
  const box = aeadEncrypt(key, nonce, utf8(JSON.stringify(payload)));
  return { eph: toB64(eph.publicKey), nonce: toB64(nonce), box: toB64(box) };
}

/** 用自己的 x25519 静态私钥打开 sealed envelope，失败返回 null */
export function openSealed<T = unknown>(envelope: SealedEnvelope, mySecretKey: Uint8Array, myPublicKey: Uint8Array): T | null {
  try {
    const eph = fromB64(envelope.eph);
    const nonce = fromB64(envelope.nonce);
    const shared = x25519.getSharedSecret(mySecretKey, eph);
    const key = sealedKey(shared, eph, myPublicKey, nonce);
    const plain = aeadDecrypt(key, nonce, fromB64(envelope.box));
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    return null;
  }
}

// ========== 会话握手 ==========
//
// device 是发起方（initiator），host 是响应方（responder）。
// transcript = devEphPub || hostEphPub || nonceA || nonceB
// K_auth     = HKDF(ECDH(static, static))          —— 身份
// K_eph      = ECDH(eph, eph)                       —— 前向保密
// sessionKey = HKDF(K_eph || K_auth, nonceA||nonceB)
// 两个方向各自 HKDF 出独立 key。

export interface HandshakeInit {
  /** deviceId（plaintext，host 用来查找已配对设备的静态公钥） */
  deviceId: string;
  devEph: string; // base64
  nonceA: string; // base64
  /** HMAC(K_auth, "init" || devEph || nonceA)，证明 device 持有静态私钥 */
  mac: string; // base64
}

export interface HandshakeReply {
  hostEph: string; // base64
  nonceB: string; // base64
  /** HMAC(K_auth, "reply" || transcript)，证明 host 持有静态私钥 */
  mac: string; // base64
}

export interface SessionKeys {
  /** device → host 方向 */
  c2h: Uint8Array;
  /** host → device 方向 */
  h2c: Uint8Array;
}

function deriveAuthKey(mySecret: Uint8Array, theirPublic: Uint8Array): Uint8Array {
  const ss = x25519.getSharedSecret(mySecret, theirPublic);
  return hkdf(sha256, ss, undefined, utf8(`${PROTO_INFO}/auth`), 32);
}

function deriveSessionKeys(
  ephShared: Uint8Array,
  authKey: Uint8Array,
  nonceA: Uint8Array,
  nonceB: Uint8Array,
): SessionKeys {
  const salt = concatBytes(nonceA, nonceB);
  const root = hkdf(sha256, concatBytes(ephShared, authKey), salt, utf8(`${PROTO_INFO}/session`), 64);
  return { c2h: root.slice(0, 32), h2c: root.slice(32, 64) };
}

export interface InitiatorHandshake {
  frame: HandshakeInit;
  /** 收到 HandshakeReply 后调用，返回会话密钥；MAC 不对返回 null */
  finish: (reply: HandshakeReply) => SessionKeys | null;
}

/** device 端发起握手 */
export function beginHandshake(
  myStatic: KeyPair,
  hostStaticPub: Uint8Array,
): InitiatorHandshake {
  const eph = generateKeyPair();
  const nonceA = randomBytes(16);
  const authKey = deriveAuthKey(myStatic.secretKey, hostStaticPub);
  const initMac = hmac(sha256, authKey, concatBytes(utf8('init'), eph.publicKey, nonceA));
  const frame: HandshakeInit = {
    deviceId: deriveDeviceId(myStatic.publicKey),
    devEph: toB64(eph.publicKey),
    nonceA: toB64(nonceA),
    mac: toB64(initMac),
  };
  return {
    frame,
    finish(reply: HandshakeReply): SessionKeys | null {
      try {
        const hostEph = fromB64(reply.hostEph);
        const nonceB = fromB64(reply.nonceB);
        const transcript = concatBytes(eph.publicKey, hostEph, nonceA, nonceB);
        const expected = hmac(sha256, authKey, concatBytes(utf8('reply'), transcript));
        if (!constantTimeEqual(expected, fromB64(reply.mac))) return null;
        const ephShared = x25519.getSharedSecret(eph.secretKey, hostEph);
        return deriveSessionKeys(ephShared, authKey, nonceA, nonceB);
      } catch {
        return null;
      }
    },
  };
}

/** host 端响应握手。init 的 MAC 不对（设备不在册或被冒充）返回 null */
export function respondHandshake(
  myStatic: KeyPair,
  deviceStaticPub: Uint8Array,
  init: HandshakeInit,
): { reply: HandshakeReply; keys: SessionKeys } | null {
  try {
    const devEph = fromB64(init.devEph);
    const nonceA = fromB64(init.nonceA);
    const authKey = deriveAuthKey(myStatic.secretKey, deviceStaticPub);
    const expected = hmac(sha256, authKey, concatBytes(utf8('init'), devEph, nonceA));
    if (!constantTimeEqual(expected, fromB64(init.mac))) return null;
    const eph = generateKeyPair();
    const nonceB = randomBytes(16);
    const transcript = concatBytes(devEph, eph.publicKey, nonceA, nonceB);
    const replyMac = hmac(sha256, authKey, concatBytes(utf8('reply'), transcript));
    const ephShared = x25519.getSharedSecret(eph.secretKey, devEph);
    const keys = deriveSessionKeys(ephShared, authKey, nonceA, nonceB);
    return {
      reply: { hostEph: toB64(eph.publicKey), nonceB: toB64(nonceB), mac: toB64(replyMac) },
      keys,
    };
  } catch {
    return null;
  }
}

// ========== 会话数据帧 ==========

const DIR_C2H = 1;
const DIR_H2C = 2;

/**
 * 握手完成后的双向加密通道。每个方向独立 key + 单调计数 nonce。
 * 解密侧要求计数严格递增（防重放/乱序注入；relay 是 TCP 上的 WS，
 * 正常不会乱序，乱序即视为攻击或断连，由上层重新握手）。
 */
export class SecureChannel {
  private sendKey: Uint8Array;
  private recvKey: Uint8Array;
  private sendDir: number;
  private recvDir: number;
  private sendCounter = 0;
  private recvCounter = -1;

  constructor(keys: SessionKeys, role: 'device' | 'host') {
    if (role === 'device') {
      this.sendKey = keys.c2h;
      this.recvKey = keys.h2c;
      this.sendDir = DIR_C2H;
      this.recvDir = DIR_H2C;
    } else {
      this.sendKey = keys.h2c;
      this.recvKey = keys.c2h;
      this.sendDir = DIR_H2C;
      this.recvDir = DIR_C2H;
    }
  }

  /** 加密一个 JSON object → base64 字符串（"<counter>.<ciphertext_b64>"） */
  encrypt(payload: unknown): string {
    const counter = this.sendCounter++;
    const nonce = counterNonce(this.sendDir, counter);
    const ct = aeadEncrypt(this.sendKey, nonce, utf8(JSON.stringify(payload)));
    return `${counter}.${toB64(ct)}`;
  }

  /** 解密，失败（篡改/重放/计数回退）返回 null */
  decrypt<T = unknown>(wire: string): T | null {
    try {
      const dot = wire.indexOf('.');
      if (dot <= 0) return null;
      const counter = Number(wire.slice(0, dot));
      if (!Number.isSafeInteger(counter) || counter <= this.recvCounter) return null;
      const nonce = counterNonce(this.recvDir, counter);
      const plain = aeadDecrypt(this.recvKey, nonce, fromB64(wire.slice(dot + 1)));
      this.recvCounter = counter;
      return JSON.parse(new TextDecoder().decode(plain)) as T;
    } catch {
      return null;
    }
  }
}
