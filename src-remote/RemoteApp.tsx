/**
 * duck-remote PWA 根组件：凭据有无决定 配对页 / 会话页。
 * 配对流程用一个临时 RemoteDeviceClient 跑完（onPaired 落凭据），
 * 然后切换到 useRemoteSession 的正式连接。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { RemoteDeviceClient, type DeviceCredentials } from '../src/engine/remote/device';
import type { PairingPayload } from '../src/engine/remote/protocol';
import { PairScreen } from './PairScreen';
import { SessionScreen } from './SessionScreen';
import { useRemoteSession } from './useRemoteSession';
import { loadCredentials, saveCredentials, clearCredentials, loadDeviceName, saveDeviceName } from './storage';

export function RemoteApp() {
  const [creds, setCreds] = useState<DeviceCredentials | null>(() => loadCredentials());
  const [deviceName, setDeviceName] = useState(() => loadDeviceName());
  const [pairFailReason, setPairFailReason] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const pairingClientRef = useRef<RemoteDeviceClient | null>(null);

  const session = useRemoteSession(creds);

  const handleDeviceName = useCallback((name: string) => {
    setDeviceName(name);
    saveDeviceName(name);
  }, []);

  const handlePair = useCallback(
    (payload: PairingPayload) => {
      setPairFailReason(null);
      setPairingBusy(true);
      pairingClientRef.current?.stop();
      const client = new RemoteDeviceClient({
        onPaired: (newCreds) => {
          saveCredentials(newCreds);
          // 配对 client 退场，正式会话由 useRemoteSession 接管
          client.stop();
          pairingClientRef.current = null;
          setPairingBusy(false);
          setCreds(newCreds);
        },
        onPairFailed: (reason) => {
          pairingClientRef.current = null;
          setPairingBusy(false);
          setPairFailReason(reason);
        },
      });
      pairingClientRef.current = client;
      client.startPairing(payload, deviceName.trim() || '我的手机');
    },
    [deviceName],
  );

  const handleUnpair = useCallback(() => {
    clearCredentials();
    setCreds(null);
  }, []);

  // 卸载时清理配对中的临时连接
  useEffect(() => () => pairingClientRef.current?.stop(), []);

  if (!creds) {
    return (
      <>
        {pairingBusy && (
          <div className="overlay">
            <div className="overlay-card">正在配对…</div>
          </div>
        )}
        <PairScreen
          deviceName={deviceName}
          onDeviceName={handleDeviceName}
          onPair={handlePair}
          failReason={pairFailReason}
        />
      </>
    );
  }

  return <SessionScreen session={session} hostName={creds.hostName || '我的电脑'} relayUrl={creds.relay} onUnpair={handleUnpair} />;
}
