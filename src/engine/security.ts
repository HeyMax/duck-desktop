/**
 * 本地安全密码系统
 *
 * 用途：保护敏感操作（删除员工 / 编辑保存角色 / 导出角色 / 删除角色）不被
 * 坐在同一台电脑前的他人恶意破坏。
 *
 * 存储：settings.securityPasswordHash (PBKDF2 / SHA-256 后的哈希) +
 *      settings.securityPasswordSalt (每用户随机)
 *
 * 会话：解锁后 5 分钟内不再提示；5 分钟后或 app 重启后再次提示。
 *
 * 不是什么：
 * - 不是加密 API Key / 聊天记录。那些仍然明文存在本地 JSON 里。
 *   这个密码只是操作门禁，不改变磁盘上的数据格式。
 * - 不是账号系统。不上传、不可恢复。忘了密码只能在 Settings 里重置（需要
 *   当前密码），或者直接改 settings.json 文件把 hash 字段清掉。
 */

import type { DuckSettings } from './types';

const UNLOCK_DURATION_MS = 5 * 60 * 1000; // 5 分钟

// 模块级会话状态：app 重启即清空
let unlockedUntil = 0;

/** 是否启用了安全密码 */
export function isSecurityEnabled(settings: DuckSettings | null): boolean {
  return !!(settings?.securityPasswordHash && settings?.securityPasswordSalt);
}

/** 当前会话是否处于解锁状态 */
export function isUnlocked(): boolean {
  return Date.now() < unlockedUntil;
}

/** 还剩多少毫秒解锁 */
export function unlockRemainingMs(): number {
  return Math.max(0, unlockedUntil - Date.now());
}

/** 强制锁定（切换用户 / 用户主动锁定） */
export function lock(): void {
  unlockedUntil = 0;
}

/** 生成 16 字节随机 salt，hex 字符串 */
function generateSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * PBKDF2-SHA256，100k iterations。输出 hex 字符串（32 字节 = 64 hex chars）
 */
async function deriveHash(password: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const saltBytes = new Uint8Array(
    saltHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)),
  );
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return Array.from(new Uint8Array(derived))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * 设置一个新密码。返回待持久化的 { hash, salt }，调用方负责写回 settings。
 */
export async function createPasswordHash(
  password: string,
): Promise<{ hash: string; salt: string }> {
  if (password.length < 4) {
    throw new Error('密码至少 4 位');
  }
  const salt = generateSalt();
  const hash = await deriveHash(password, salt);
  return { hash, salt };
}

/**
 * 校验用户输入的密码是否正确。正确时自动解锁（session 5 分钟）。
 */
export async function verifyPassword(
  settings: DuckSettings,
  password: string,
): Promise<boolean> {
  if (!settings.securityPasswordHash || !settings.securityPasswordSalt) return false;
  const hash = await deriveHash(password, settings.securityPasswordSalt);
  const ok = hash === settings.securityPasswordHash;
  if (ok) {
    unlockedUntil = Date.now() + UNLOCK_DURATION_MS;
  }
  return ok;
}
