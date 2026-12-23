/**
 * duck-remote PWA 本地持久化：设备凭据 + 设备名。
 * localStorage 即可 —— 凭据里的 x25519 私钥只解锁"指挥你自己的电脑"，
 * 与浏览器同源隔离配合足够 v1；后续如需更强可迁 WebCrypto non-extractable。
 */
import type { DeviceCredentials } from '../src/engine/remote/device';

const CREDS_KEY = 'duck-remote:credentials';
const NAME_KEY = 'duck-remote:device-name';

export function loadCredentials(): DeviceCredentials | null {
  try {
    const raw = localStorage.getItem(CREDS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DeviceCredentials>;
    if (!parsed.secretKey || !parsed.publicKey || !parsed.hostId || !parsed.hostPub || !parsed.relay) {
      return null;
    }
    return parsed as DeviceCredentials;
  } catch {
    return null;
  }
}

export function saveCredentials(creds: DeviceCredentials): void {
  localStorage.setItem(CREDS_KEY, JSON.stringify(creds));
}

export function clearCredentials(): void {
  localStorage.removeItem(CREDS_KEY);
}

export function loadDeviceName(): string {
  const saved = localStorage.getItem(NAME_KEY);
  if (saved) return saved;
  // 从 UA 猜一个友好默认名
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android 手机';
  return '我的手机';
}

export function saveDeviceName(name: string): void {
  localStorage.setItem(NAME_KEY, name);
}
