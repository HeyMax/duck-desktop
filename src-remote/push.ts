/**
 * duck-remote PWA 推送订阅（WP5）。
 * VAPID 公钥从 relay 拉取；订阅对象经 relay 帧注册（relay 是发送方）。
 * iOS 16.4+ 要求 PWA 已添加到主屏幕且用户手势触发。
 */

function urlB64ToUint8(b64: string): Uint8Array {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** wss://host/duck-relay/ws → https://host/duck-relay */
export function relayHttpBase(relayWsUrl: string): string {
  return relayWsUrl
    .replace(/^wss:/, 'https:')
    .replace(/^ws:/, 'http:')
    .replace(/\/ws\/?$/, '');
}

export type PushSupport = 'ok' | 'unsupported' | 'needs-install';

export function checkPushSupport(): PushSupport {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    // iOS Safari 未安装到主屏幕时没有 PushManager
    const isIOS = /iPhone|iPad/.test(navigator.userAgent);
    return isIOS ? 'needs-install' : 'unsupported';
  }
  return 'ok';
}

/**
 * 请求通知权限并订阅。成功返回可注册给 relay 的 subscription JSON，
 * 用户拒绝或环境不支持返回 null。
 */
export async function enablePush(relayWsUrl: string): Promise<unknown | null> {
  if (checkPushSupport() !== 'ok') return null;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return null;
  const res = await fetch(`${relayHttpBase(relayWsUrl)}/vapid`);
  const { publicKey } = (await res.json()) as { publicKey: string };
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  if (existing) return existing.toJSON();
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlB64ToUint8(publicKey).buffer as ArrayBuffer,
  });
  return sub.toJSON();
}
