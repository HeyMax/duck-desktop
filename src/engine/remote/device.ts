/**
 * duck-remote 手机端 client（v0.7）
 *
 * 跑在手机浏览器（PWA）里，也被集成测试直接 import。
 * 与 host.ts 对偶：连 relay → （首次）配对 → 握手 → SecureChannel 收发。
 *
 * 设备本地状态（localStorage 由调用方注入，模块本身不碰存储——
 * PWA 与测试的持久化方式不同）。
 */
import {
  generateKeyPair,
  beginHandshake,
  SecureChannel,
  sealTo,
  openSealed,
  deriveDeviceId,
  fromB64,
  toB64,
  type KeyPair,
  type InitiatorHandshake,
  type PairingRequestBody,
} from './crypto';
import {
  REMOTE_PROTOCOL_VERSION,
  type RelayFrame,
  type RemotePayload,
  type RemoteFrame,
  type PairingPayload,
  type PairReplyBody,
} from './protocol';

export type RemoteDeviceStatus =
  | 'idle'
  | 'connecting'
  | 'waiting-host'
  | 'pairing'
  | 'handshaking'
  | 'connected'
  | 'denied'
  | 'error';

export interface DeviceCredentials {
  /** device x25519 静态密钥（base64） */
  secretKey: string;
  publicKey: string;
  /** 配对完成后记录的 host 信息 */
  hostId: string;
  hostPub: string;
  relay: string;
  hostName?: string;
}

export interface RemoteDeviceEvents {
  onStatus?: (status: RemoteDeviceStatus) => void;
  onFrame?: (frame: RemoteFrame) => void;
  onPaired?: (creds: DeviceCredentials) => void;
  onPairFailed?: (reason: string) => void;
}

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 15_000;

export class RemoteDeviceClient {
  private ws: WebSocket | null = null;
  private status: RemoteDeviceStatus = 'idle';
  private events: RemoteDeviceEvents;
  private wsFactory: (url: string) => WebSocket;
  private creds: DeviceCredentials | null = null;
  private staticKeys: KeyPair | null = null;
  private channel: SecureChannel | null = null;
  private handshake: InitiatorHandshake | null = null;
  private pendingPairing: { payload: PairingPayload; deviceName: string } | null = null;
  private shouldRun = false;
  private reconnectDelay = RECONNECT_BASE_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private hostOnline = false;

  constructor(events: RemoteDeviceEvents = {}, wsFactory?: (url: string) => WebSocket) {
    this.events = events;
    this.wsFactory = wsFactory ?? ((url: string) => new WebSocket(url));
  }

  getStatus(): RemoteDeviceStatus {
    return this.status;
  }

  isHostOnline(): boolean {
    return this.hostOnline;
  }

  private setStatus(s: RemoteDeviceStatus): void {
    if (this.status !== s) {
      this.status = s;
      this.events.onStatus?.(s);
    }
  }

  /** 首次配对：用 QR payload + 新生成的设备密钥连上去 */
  startPairing(payload: PairingPayload, deviceName: string): void {
    const kp = generateKeyPair();
    this.staticKeys = kp;
    this.creds = {
      secretKey: toB64(kp.secretKey),
      publicKey: toB64(kp.publicKey),
      hostId: payload.hostId,
      hostPub: payload.hostPub,
      relay: payload.relay,
      hostName: payload.hostName,
    };
    this.pendingPairing = { payload, deviceName };
    this.shouldRun = true;
    this.connect();
  }

  /** 已配对设备重连 */
  startWithCredentials(creds: DeviceCredentials): void {
    this.creds = creds;
    this.staticKeys = { secretKey: fromB64(creds.secretKey), publicKey: fromB64(creds.publicKey) };
    this.pendingPairing = null;
    this.shouldRun = true;
    this.connect();
  }

  stop(): void {
    this.shouldRun = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    try {
      this.ws?.close();
    } catch {
      // already closed
    }
    this.ws = null;
    this.channel = null;
    this.setStatus('idle');
  }

  /** 发业务帧（连接后才可用） */
  sendFrame(frame: RemoteFrame): boolean {
    if (!this.channel || !this.creds) return false;
    this.sendRelay({ t: 'fwd', payload: { k: 'enc', c: this.channel.encrypt(frame) } });
    return true;
  }

  sendMessage(content: string): boolean {
    return this.sendFrame({ t: 'send', content });
  }

  respondPermission(id: string, state: 'allow-once' | 'allow-always' | 'deny-once' | 'deny-always'): boolean {
    return this.sendFrame({ t: 'perm-resp', id, state });
  }

  stopTurn(): boolean {
    return this.sendFrame({ t: 'stop' });
  }

  /** 注册 web push 订阅（WP5）。订阅对象直接给 relay（推送发送方） */
  registerPush(subscription: unknown): void {
    this.sendRelay({ t: 'push-register', subscription });
  }

  unregisterPush(): void {
    this.sendRelay({ t: 'push-unregister' });
  }

  // ========== 内部 ==========

  private connect(): void {
    if (!this.shouldRun || !this.creds) return;
    this.setStatus('connecting');
    let ws: WebSocket;
    try {
      ws = this.wsFactory(this.creds.relay);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.sendRelay({
        t: 'hello-device',
        v: REMOTE_PROTOCOL_VERSION,
        hostId: this.creds!.hostId,
        deviceId: deriveDeviceId(this.staticKeys!.publicKey),
      });
    };

    ws.onmessage = (ev: MessageEvent) => {
      let frame: RelayFrame;
      try {
        frame = JSON.parse(String(ev.data)) as RelayFrame;
      } catch {
        return;
      }
      this.handleRelayFrame(frame);
    };

    ws.onclose = () => {
      this.channel = null;
      if (this.shouldRun) this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose 统一处理
    };
  }

  private scheduleReconnect(): void {
    if (!this.shouldRun) return;
    this.setStatus('error');
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
      this.connect();
    }, this.reconnectDelay);
  }

  private sendRelay(frame: RelayFrame): void {
    if (this.ws && this.ws.readyState === 1 /* OPEN */) {
      this.ws.send(JSON.stringify(frame));
    }
  }

  private handleRelayFrame(frame: RelayFrame): void {
    switch (frame.t) {
      case 'ok': {
        this.reconnectDelay = RECONNECT_BASE_MS;
        return;
      }
      case 'presence': {
        this.hostOnline = frame.hostOnline;
        if (!frame.hostOnline) {
          this.channel = null;
          this.setStatus('waiting-host');
          return;
        }
        // host 在线：进入配对或握手
        if (this.pendingPairing) this.sendPairRequest();
        else this.beginSessionHandshake();
        return;
      }
      case 'fwd': {
        this.handlePayload(frame.payload);
        return;
      }
      case 'error': {
        if (frame.code === 'host-offline') {
          this.setStatus('waiting-host');
        }
        return;
      }
      default:
        return;
    }
  }

  private sendPairRequest(): void {
    if (!this.pendingPairing || !this.creds || !this.staticKeys) return;
    this.setStatus('pairing');
    const body: PairingRequestBody = {
      deviceName: this.pendingPairing.deviceName,
      token: this.pendingPairing.payload.token,
      devicePublicKey: this.creds.publicKey,
    };
    const sealed = sealTo(fromB64(this.creds.hostPub), body);
    this.sendRelay({ t: 'fwd', payload: { k: 'pair-req', sealed } });
  }

  private beginSessionHandshake(): void {
    if (!this.staticKeys || !this.creds) return;
    this.setStatus('handshaking');
    this.handshake = beginHandshake(this.staticKeys, fromB64(this.creds.hostPub));
    this.sendRelay({ t: 'fwd', payload: { k: 'hs1', init: this.handshake.frame } });
  }

  private handlePayload(payload: RemotePayload): void {
    switch (payload.k) {
      case 'pair-reply': {
        if (!this.staticKeys || !this.creds) return;
        const body = openSealed<PairReplyBody>(payload.sealed, this.staticKeys.secretKey, this.staticKeys.publicKey);
        if (!body) return;
        if (!body.ok) {
          this.events.onPairFailed?.(body.reason || 'unknown');
          this.stop();
          return;
        }
        this.creds.hostName = body.hostName ?? this.creds.hostName;
        this.pendingPairing = null;
        this.events.onPaired?.(this.creds);
        // 配对完成直接进会话
        this.beginSessionHandshake();
        return;
      }

      case 'hs2': {
        if (!this.handshake) return;
        const keys = this.handshake.finish(payload.reply);
        this.handshake = null;
        if (!keys) {
          this.setStatus('error');
          return;
        }
        this.channel = new SecureChannel(keys, 'device');
        this.setStatus('connected');
        return;
      }

      case 'hs-deny': {
        // 设备被吊销或不在册
        this.channel = null;
        this.setStatus('denied');
        this.shouldRun = false;
        return;
      }

      case 'enc': {
        if (!this.channel) return;
        const frame = this.channel.decrypt<RemoteFrame>(payload.c);
        if (!frame) return;
        if (frame.t === 'ping') {
          this.sendFrame({ t: 'pong' });
          return;
        }
        this.events.onFrame?.(frame);
        return;
      }

      default:
        return;
    }
  }
}
