/**
 * duck-remote PWA 配对页：摄像头扫码（jsQR）+ 粘贴配对码兜底。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { parsePairingPayload, type PairingPayload } from '../src/engine/remote/protocol';

interface PairScreenProps {
  deviceName: string;
  onDeviceName: (name: string) => void;
  onPair: (payload: PairingPayload) => void;
  /** 上一次配对失败原因（bad-token / expired 等） */
  failReason: string | null;
}

const FAIL_TEXT: Record<string, string> = {
  'bad-token': '配对码无效或已被使用，请在电脑上重新生成',
  expired: '配对码已过期（5 分钟有效），请在电脑上重新生成',
  'rate-limited': '尝试太频繁，请稍后再试',
};

export function PairScreen({ deviceName, onDeviceName, onPair, failReason }: PairScreenProps) {
  const [mode, setMode] = useState<'menu' | 'scan' | 'paste'>('menu');
  const [pasteText, setPasteText] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stopScanRef = useRef<(() => void) | null>(null);

  const accept = useCallback(
    (raw: string) => {
      const payload = parsePairingPayload(raw);
      if (!payload) {
        setParseError('内容不是有效的达客配对码');
        return false;
      }
      setParseError(null);
      onPair(payload);
      return true;
    },
    [onPair],
  );

  // 扫码模式：getUserMedia + jsQR 采样循环
  useEffect(() => {
    if (mode !== 'scan') return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let raf = 0;

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
      } catch {
        setCameraError('无法打开摄像头，请改用粘贴配对码');
        setMode('paste');
        return;
      }
      if (cancelled || !videoRef.current) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }
      const video = videoRef.current;
      video.srcObject = stream;
      await video.play().catch(() => {});

      const { default: jsQR } = await import('jsqr');
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const tick = () => {
        if (cancelled) return;
        if (video.readyState >= 2 && ctx) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (code?.data && accept(code.data)) return; // 配对发起，停止循环
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    })();

    stopScanRef.current = () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
    return () => stopScanRef.current?.();
  }, [mode, accept]);

  return (
    <div className="pair-screen">
      <header className="pair-hero">
        <img src="icons/icon-192.png" alt="" width={56} height={56} className="pair-logo" />
        <h1>达客遥控</h1>
        <p>随时随地指挥电脑上的达客</p>
      </header>

      {failReason && <div className="banner banner-error">{FAIL_TEXT[failReason] ?? `配对失败：${failReason}`}</div>}
      {cameraError && <div className="banner banner-error">{cameraError}</div>}

      <div className="pair-body">
        <label className="field">
          <span>这台设备的名字</span>
          <input
            value={deviceName}
            onChange={(e) => onDeviceName(e.target.value)}
            maxLength={30}
            placeholder="iPhone"
          />
        </label>

        {mode === 'menu' && (
          <div className="pair-actions">
            <button className="btn btn-primary" onClick={() => setMode('scan')}>
              扫描配对二维码
            </button>
            <button className="btn" onClick={() => setMode('paste')}>
              粘贴配对码
            </button>
            <p className="hint">
              在电脑上打开 达客 → 设置 → 手机遥控，生成配对二维码后用这里扫描。
            </p>
          </div>
        )}

        {mode === 'scan' && (
          <div className="scan-box">
            <video ref={videoRef} playsInline muted />
            <div className="scan-frame" />
            <button className="btn btn-ghost" onClick={() => setMode('menu')}>
              取消
            </button>
          </div>
        )}

        {mode === 'paste' && (
          <div className="pair-actions">
            <textarea
              className="paste-area"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="把电脑上复制的配对码粘贴到这里"
              rows={5}
            />
            {parseError && <p className="error-text">{parseError}</p>}
            <button className="btn btn-primary" disabled={!pasteText.trim()} onClick={() => accept(pasteText)}>
              配对
            </button>
            <button className="btn btn-ghost" onClick={() => setMode('menu')}>
              返回
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
