/**
 * 达巴扎作者签名 —— ed25519 密钥对本地生成、macOS Keychain / localStorage 持久化，
 * 签 scene_json 原始字节。
 *
 * 协议：
 *   - 私钥：32 字节 raw ed25519 seed，base64 存入 Keychain（账号 "dabazaar:author-signing-key"）
 *   - 公钥：上传给服务端前封装成 SPKI DER（Node crypto.createPublicKey 能直接读）
 *   - 签名：对 scene_json UTF-8 字节直接签（不再 hash 一次——和 contentHash 解耦）
 *
 * 不用 Web Crypto 的 Ed25519：WKWebView（macOS Tauri）不支持。用 @noble/ed25519 纯 JS，
 * 性能对签名够用（签一次约 1-5ms）。
 */

import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha2.js';
import { invoke } from '@tauri-apps/api/core';
import { safeFetch } from '../safe-fetch';
import { getAuthToken } from '../auth';

// @noble/ed25519 v2.x 的同步 API 依赖外部注入 sha512。不注入的话 signAsync/verifyAsync 仍可用，
// 但我们这里也给同步路径预设，防 ESM bundler 把注入漏掉导致运行时报 sha512_not_set。
// 参考：noble-ed25519 README。
(ed.etc as unknown as { sha512Sync?: (...m: Uint8Array[]) => Uint8Array }).sha512Sync =
  (...m: Uint8Array[]) => sha512(ed.etc.concatBytes(...m));

const KEYCHAIN_ACCOUNT = 'dabazaar:author-signing-key';
const LS_FALLBACK = 'duck:dabazaar-author-key';
const HUB_API = 'https://dairadar.cn/dabazaar/api/v1';

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function loadPrivateKeyRaw(): Promise<Uint8Array | null> {
  const b64 = isTauri
    ? (await invoke<string>('keychain_get', { account: KEYCHAIN_ACCOUNT })) || ''
    : localStorage.getItem(LS_FALLBACK) || '';
  if (!b64) return null;
  return base64ToBytes(b64);
}

async function savePrivateKeyRaw(priv: Uint8Array): Promise<void> {
  const b64 = bytesToBase64(priv);
  if (isTauri) {
    await invoke('keychain_set', { account: KEYCHAIN_ACCOUNT, password: b64 });
  } else {
    localStorage.setItem(LS_FALLBACK, b64);
  }
}

/** 把 32 字节 ed25519 raw 公钥包成 SPKI DER，让服务端 Node crypto.createPublicKey 能直接解析。 */
function rawPubKeyToSpki(raw32: Uint8Array): Uint8Array {
  if (raw32.length !== 32) throw new Error(`ed25519 raw pubkey must be 32 bytes, got ${raw32.length}`);
  const prefix = new Uint8Array([
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
  ]);
  const out = new Uint8Array(44);
  out.set(prefix, 0);
  out.set(raw32, 12);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface AuthorKeyInfo {
  /** base64 SPKI DER 公钥，用于发送给服务端 */
  pubkeySpkiBase64: string;
  /** 算法标识，ed25519 固定 */
  algorithm: 'ed25519';
}

let cached: { priv: Uint8Array; pub: Uint8Array } | null = null;

/** 读或生成作者密钥对。首次调用会写 Keychain。 */
export async function ensureAuthorKey(): Promise<AuthorKeyInfo> {
  if (!cached) {
    let priv = await loadPrivateKeyRaw();
    if (!priv) {
      priv = ed.utils.randomPrivateKey();
      await savePrivateKeyRaw(priv);
    }
    const pub = await ed.getPublicKeyAsync(priv);
    cached = { priv, pub };
  }
  return {
    pubkeySpkiBase64: bytesToBase64(rawPubKeyToSpki(cached.pub)),
    algorithm: 'ed25519',
  };
}

/** 对 scene_json UTF-8 字节签名，返回 base64 签名（64 bytes）。 */
export async function signSceneJson(sceneJson: string): Promise<string> {
  if (!cached) await ensureAuthorKey();
  const data = new TextEncoder().encode(sceneJson);
  const sig = await ed.signAsync(data, cached!.priv);
  return bytesToBase64(sig);
}

/**
 * 首次发布前把公钥上传给服务端。返回服务端记录的 uploaded_at。
 * 服务端 upsert（重复上传不报错），所以幂等。
 */
export async function uploadAuthorPubkey(): Promise<{ uploaded_at: number; updated_at: number }> {
  const info = await ensureAuthorKey();
  const token = getAuthToken();
  if (!token) throw new Error('需要登录达客账号');

  const doFetch = await safeFetch();
  const res = await doFetch(`${HUB_API}/authors/me/pubkey`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      pubkey: info.pubkeySpkiBase64,
      algorithm: info.algorithm,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `上传公钥失败 (${res.status})`);
  return data;
}

/** 调试/重置用：丢掉当前密钥对，下次 ensureAuthorKey 会生成新的（现有发布会失效）。 */
export async function __resetAuthorKey(): Promise<void> {
  cached = null;
  if (isTauri) {
    try { await invoke('keychain_delete', { account: KEYCHAIN_ACCOUNT }); } catch {}
  } else {
    localStorage.removeItem(LS_FALLBACK);
  }
}
