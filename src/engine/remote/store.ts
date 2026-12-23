/**
 * duck-remote 桌面端持久化（v0.7）
 *
 * - `duck/remote/identity.json`：host 的 x25519 静态密钥 + ed25519 签名密钥。
 *   首次开启远程访问时生成，之后不变（变了所有已配对设备全部失效）。
 * - `duck/remote/devices.json`：已配对设备清单（公钥、名字、配对时间）。
 *
 * 遵守发版铁律 #8：loadXxx 全部 `{ ...DEFAULTS, ...parsed }` 兜底。
 * 路径走 storageBackend，自动适配 Tauri FS / localStorage 双后端。
 */
import { storageBackend } from '../storage';
import {
  generateKeyPair,
  generateSigningKeyPair,
  deriveHostId,
  deriveDeviceId,
  toB64,
  fromB64,
  type KeyPair,
} from './crypto';

const IDENTITY_PATH = '.duck/remote/identity.json';
const DEVICES_PATH = '.duck/remote/devices.json';

export interface RemoteIdentity {
  /** x25519 静态密钥（E2E 用），base64 */
  staticSecret: string;
  staticPublic: string;
  /** ed25519 签名密钥（向 relay 证明 hostId 用），base64 */
  signingSecret: string;
  signingPublic: string;
  createdAt: string;
}

export interface PairedDevice {
  /** deriveDeviceId(staticPub) */
  deviceId: string;
  /** device x25519 静态公钥，base64 */
  publicKey: string;
  name: string;
  pairedAt: string;
  lastSeenAt?: string;
  /** WP5: web push subscription（E2E 收到后存这里） */
  pushSubscription?: unknown;
}

const DEVICES_DEFAULTS: { devices: PairedDevice[] } = { devices: [] };

/** 读取 host 身份；不存在时返回 null（由 ensureRemoteIdentity 创建） */
export async function loadRemoteIdentity(): Promise<RemoteIdentity | null> {
  try {
    const raw = await storageBackend.readFile(IDENTITY_PATH);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RemoteIdentity>;
    if (!parsed.staticSecret || !parsed.staticPublic || !parsed.signingSecret || !parsed.signingPublic) {
      return null;
    }
    return parsed as RemoteIdentity;
  } catch {
    return null;
  }
}

/** 首次开启远程访问时生成并落盘身份；已存在则原样返回 */
export async function ensureRemoteIdentity(): Promise<RemoteIdentity> {
  const existing = await loadRemoteIdentity();
  if (existing) return existing;
  const stat = generateKeyPair();
  const signing = generateSigningKeyPair();
  const identity: RemoteIdentity = {
    staticSecret: toB64(stat.secretKey),
    staticPublic: toB64(stat.publicKey),
    signingSecret: toB64(signing.secretKey),
    signingPublic: toB64(signing.publicKey),
    createdAt: new Date().toISOString(),
  };
  await storageBackend.writeFile(IDENTITY_PATH, JSON.stringify(identity, null, 2));
  return identity;
}

export function identityStaticKeyPair(identity: RemoteIdentity): KeyPair {
  return { secretKey: fromB64(identity.staticSecret), publicKey: fromB64(identity.staticPublic) };
}

export function identitySigningKeyPair(identity: RemoteIdentity): KeyPair {
  return { secretKey: fromB64(identity.signingSecret), publicKey: fromB64(identity.signingPublic) };
}

export function identityHostId(identity: RemoteIdentity): string {
  return deriveHostId(fromB64(identity.signingPublic));
}

export async function loadPairedDevices(): Promise<PairedDevice[]> {
  try {
    const raw = await storageBackend.readFile(DEVICES_PATH);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<typeof DEVICES_DEFAULTS>;
    const merged = { ...DEVICES_DEFAULTS, ...parsed };
    return Array.isArray(merged.devices) ? merged.devices : [];
  } catch {
    return [];
  }
}

export async function savePairedDevices(devices: PairedDevice[]): Promise<void> {
  await storageBackend.writeFile(DEVICES_PATH, JSON.stringify({ devices }, null, 2));
}

/** 配对成功时登记设备（同 deviceId 覆盖更新，幂等） */
export async function registerPairedDevice(publicKeyB64: string, name: string): Promise<PairedDevice> {
  const devices = await loadPairedDevices();
  const deviceId = deriveDeviceId(fromB64(publicKeyB64));
  const device: PairedDevice = {
    deviceId,
    publicKey: publicKeyB64,
    name: name.trim().slice(0, 60) || '未命名设备',
    pairedAt: new Date().toISOString(),
  };
  const next = devices.filter((d) => d.deviceId !== deviceId);
  next.push(device);
  await savePairedDevices(next);
  return device;
}

export async function revokePairedDevice(deviceId: string): Promise<void> {
  const devices = await loadPairedDevices();
  await savePairedDevices(devices.filter((d) => d.deviceId !== deviceId));
}

export async function touchDeviceLastSeen(deviceId: string): Promise<void> {
  const devices = await loadPairedDevices();
  const target = devices.find((d) => d.deviceId === deviceId);
  if (!target) return;
  target.lastSeenAt = new Date().toISOString();
  await savePairedDevices(devices);
}
