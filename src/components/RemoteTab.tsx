/**
 * v0.7: 远程访问 Settings Tab（duck-remote）
 *
 * 三个 section：
 *   - 开关 + 连接状态（中继 wss，E2E 加密说明）
 *   - 配对：生成一次性 QR（5 分钟有效），手机 PWA 扫码
 *   - 已配对设备列表（吊销）
 *
 * 开关写 settings.remoteAccess.enabled，由 App 层 useEffect 驱动
 * remoteHost.start/stop；本组件只读 bridge 状态 + 触发配对。
 */
import { useState, useEffect, useCallback, useSyncExternalStore } from 'react';
import { Smartphone, QrCode, Trash2, RefreshCw, ShieldCheck, Wifi, WifiOff } from 'lucide-react';
import type { DuckSettings } from '../engine/types';
import { remoteHost } from '../engine/remote/host';
import { DEFAULT_RELAY_URL } from '../engine/remote/protocol';
import type { PairedDevice } from '../engine/remote/store';
import { useT } from '../i18n';

interface RemoteTabProps {
  draft: DuckSettings;
  setDraft: (s: DuckSettings) => void;
  /** 即时持久化 —— 远程访问开关不走"点保存才生效"的草稿周期 */
  onSave: (s: DuckSettings) => void;
}

const PWA_URL = 'https://dairadar.cn/duck/remote/';

export function RemoteTab({ draft, setDraft, onSave }: RemoteTabProps) {
  const t = useT();
  void t; // 文案当前仅中文（PWA v1 面向已有用户），i18n key 留 v0.7.x
  const enabled = !!draft.remoteAccess?.enabled;
  const status = useSyncExternalStore(remoteHost.subscribe.bind(remoteHost), () =>
    remoteHost.getStatus(),
  );
  const sessionCount = useSyncExternalStore(remoteHost.subscribe.bind(remoteHost), () =>
    remoteHost.getSessionCount(),
  );
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [pairingText, setPairingText] = useState<string | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);

  const refreshDevices = useCallback(async () => {
    try {
      setDevices(await remoteHost.listDevices());
    } catch {
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    // bridge 状态变化（配对成功/吊销）时刷新设备列表
    return remoteHost.subscribe(() => {
      void refreshDevices();
    });
  }, [refreshDevices]);

  const toggle = () => {
    const next = {
      ...draft,
      remoteAccess: { ...(draft.remoteAccess || {}), enabled: !enabled },
    };
    setDraft(next);
    // 即时生效：开关直接持久化，让 App 的 effect 立刻 start/stop host。
    // 不等用户点底部"保存"——否则开了开关 host 没启动，配对/连接全失败。
    onSave(next);
    if (enabled) {
      setQrDataUrl(null);
      setPairingText(null);
    }
  };

  const beginPair = async () => {
    setPairingError(null);
    try {
      const payload = await remoteHost.beginPairing();
      const text = remoteHost.encodePairing(payload);
      const QRCode = (await import('qrcode')).default;
      const url = await QRCode.toDataURL(text, { margin: 1, width: 240 });
      setQrDataUrl(url);
      setPairingText(text);
    } catch (err) {
      setPairingError(err instanceof Error ? err.message : '配对二维码生成失败');
    }
  };

  const statusLabel: Record<string, { text: string; cls: string }> = {
    stopped: { text: '未启用', cls: 'text-neutral-400' },
    connecting: { text: '连接中继中', cls: 'text-amber-500' },
    online: { text: '在线', cls: 'text-emerald-500' },
    error: { text: '中继连接失败，自动重试中', cls: 'text-red-500' },
  };
  const st = statusLabel[status] ?? statusLabel.stopped;

  return (
    <div className="flex flex-col gap-6">
      {/* Section 1: 开关 + 状态 */}
      <section>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Smartphone size={15} className="text-neutral-500" />
            <h3 className="text-sm font-medium">手机遥控</h3>
          </div>
          <button
            onClick={toggle}
            className={`relative h-5 w-9 rounded-full transition-colors ${enabled ? 'bg-emerald-500' : 'bg-neutral-300 dark:bg-neutral-600'}`}
            aria-label="启用手机遥控"
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-4' : 'translate-x-0.5'}`}
            />
          </button>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-neutral-500">
          在手机浏览器里查看任务进度、随时补一句话、远程批准工具权限。
          所有内容端到端加密，中继服务器只转发密文，看不到任何对话内容。
        </p>
        {enabled && (
          <div className="mt-3 flex items-center gap-2 text-xs">
            {status === 'online' ? <Wifi size={13} className={st.cls} /> : <WifiOff size={13} className={st.cls} />}
            <span className={st.cls}>{st.text}</span>
            {status === 'online' && sessionCount > 0 && (
              <span className="text-neutral-400">{sessionCount} 台手机已连接</span>
            )}
            <span className="ml-auto font-mono text-[11px] text-neutral-400">
              {draft.remoteAccess?.relayUrl || DEFAULT_RELAY_URL}
            </span>
          </div>
        )}
      </section>

      {/* Section 2: 配对 */}
      {enabled && (
        <section className="border-t border-neutral-200 pt-4 dark:border-neutral-700">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <QrCode size={15} className="text-neutral-500" />
              <h3 className="text-sm font-medium">配对新手机</h3>
            </div>
            <button
              onClick={beginPair}
              className="rounded-md border border-neutral-300 px-2.5 py-1 text-xs hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-600 dark:hover:bg-neutral-800"
            >
              {qrDataUrl ? '重新生成' : '生成配对二维码'}
            </button>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-neutral-500">
            手机浏览器打开 <span className="select-all font-mono">{PWA_URL}</span>，
            扫描下方二维码完成配对。二维码 5 分钟内有效，配对一次后立即失效。
          </p>
          {status !== 'online' && (
            <p className="mt-2 text-xs text-amber-500">
              {st.text}。二维码可以先生成，手机扫码后会自动等中继连上。
            </p>
          )}
          {pairingError && <p className="mt-2 text-xs text-red-500">{pairingError}</p>}
          {qrDataUrl && (
            <div className="mt-3 flex flex-col items-start gap-2">
              <img src={qrDataUrl} alt="配对二维码" className="rounded-lg border border-neutral-200 dark:border-neutral-700" width={200} height={200} />
              <details className="text-xs text-neutral-400">
                <summary className="cursor-pointer select-none">扫码不方便？复制配对码</summary>
                <textarea
                  readOnly
                  value={pairingText ?? ''}
                  onFocus={(e) => e.currentTarget.select()}
                  className="mt-1 h-20 w-full max-w-md rounded-md border border-neutral-200 bg-neutral-50 p-2 font-mono text-[11px] dark:border-neutral-700 dark:bg-neutral-800"
                />
              </details>
            </div>
          )}
        </section>
      )}

      {/* Section 3: 已配对设备 */}
      {enabled && (
        <section className="border-t border-neutral-200 pt-4 dark:border-neutral-700">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck size={15} className="text-neutral-500" />
              <h3 className="text-sm font-medium">已配对设备</h3>
            </div>
            <button
              onClick={() => void refreshDevices()}
              className="rounded-md p-1 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300"
              aria-label="刷新设备列表"
            >
              <RefreshCw size={13} />
            </button>
          </div>
          {devices.length === 0 ? (
            <p className="mt-2 text-xs text-neutral-400">还没有配对的设备</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1.5">
              {devices.map((d) => (
                <li
                  key={d.deviceId}
                  className="flex items-center justify-between rounded-md border border-neutral-200 px-3 py-2 dark:border-neutral-700"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium">{d.name}</div>
                    <div className="text-[11px] text-neutral-400">
                      配对于 {new Date(d.pairedAt).toLocaleDateString()}
                      {d.lastSeenAt && ` · 最近连接 ${new Date(d.lastSeenAt).toLocaleString()}`}
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      void remoteHost.revokeDevice(d.deviceId).then(refreshDevices);
                    }}
                    className="ml-3 shrink-0 rounded-md p-1.5 text-neutral-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-900/20"
                    aria-label={`吊销 ${d.name}`}
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11px] leading-relaxed text-neutral-400">
            吊销后该手机立即断开，需重新扫码才能再次连接。
          </p>
        </section>
      )}
    </div>
  );
}
