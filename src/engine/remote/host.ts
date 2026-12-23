/**
 * duck-remote 桌面端 host bridge（v0.7）
 *
 * 一端挂 relay（wss，断线指数退避重连），一端挂当前 active employee 的
 * runtime（subscribe UI state）。每台已配对手机一条 SecureChannel 会话。
 *
 * 职责：
 * - 配对：响应 pair-req（一次性 token 验证 → 设备入册 → sealed 回执）
 * - 会话：响应 hs1 握手，建 SecureChannel，推 snapshot
 * - 广播：state / message upsert / 流式 token（250ms 节流）/ 工具事件
 * - 远程指令：send（走 runtime.send，streaming 中自动 live-injection）、
 *   stop、perm-resp（解决 App 层挂起的权限请求）
 *
 * 不持有 React 状态：App 通过 deps 回调把 runtime / 权限请求接进来。
 */
import type { Message } from '../types';
import type { DuckRuntime, RuntimeUIState } from '../runtime';
import {
  respondHandshake,
  SecureChannel,
  openSealed,
  sealTo,
  sign,
  fromB64,
  toB64,
  toB64Url,
  randomBytes,
  type KeyPair,
  type PairingRequestBody,
} from './crypto';
import {
  REMOTE_PROTOCOL_VERSION,
  DEFAULT_RELAY_URL,
  encodePairingPayload,
  sanitizeMessageForRemote,
  summarizeToolArgs,
  type RelayFrame,
  type RemotePayload,
  type RemoteFrame,
  type FrameState,
  type PairingPayload,
  type PairReplyBody,
} from './protocol';
import {
  ensureRemoteIdentity,
  identityStaticKeyPair,
  identitySigningKeyPair,
  identityHostId,
  loadPairedDevices,
  registerPairedDevice,
  revokePairedDevice,
  touchDeviceLastSeen,
  type PairedDevice,
  type RemoteIdentity,
} from './store';

const PAIRING_TOKEN_TTL_MS = 5 * 60 * 1000;
const TOKEN_THROTTLE_MS = 250;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30_000;
const SNAPSHOT_MESSAGE_LIMIT = 50;

/** App 层挂起的权限请求（PermissionDialog 同款语义） */
export interface RemotePermissionPending {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  employeeName: string;
  requestedAt: number;
  resolve: (state: 'allow-once' | 'allow-always' | 'deny-once' | 'deny-always') => void;
}

export interface RemoteHostDeps {
  getActiveContext: () => { runtime: DuckRuntime; employeeId: string; employeeName: string; employeeAvatar?: string } | null;
  hostVersion: string;
  hostName: string;
  /** 测试注入用；生产默认 globalThis.WebSocket */
  wsFactory?: (url: string) => WebSocket;
}

export type RemoteHostStatus = 'stopped' | 'connecting' | 'online' | 'error';

interface DeviceSession {
  deviceId: string;
  channel: SecureChannel;
}

interface ActivePairingToken {
  token: string;
  expiresAt: number;
}

type Listener = () => void;

export class RemoteHostBridge {
  private deps: RemoteHostDeps | null = null;
  private identity: RemoteIdentity | null = null;
  private staticKeys: KeyPair | null = null;
  private ws: WebSocket | null = null;
  private status: RemoteHostStatus = 'stopped';
  private relayUrl = DEFAULT_RELAY_URL;
  private reconnectDelay = RECONNECT_BASE_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldRun = false;
  private sessions = new Map<string, DeviceSession>();
  private pairingToken: ActivePairingToken | null = null;
  private listeners = new Set<Listener>();

  // 当前订阅的 runtime
  private attachedRuntime: DuckRuntime | null = null;
  private unsubscribeRuntime: (() => void) | null = null;
  /** 已推送消息指纹：id → fingerprint，变了才重推（upsert 语义） */
  private sentFingerprints = new Map<string, string>();
  private lastState: Omit<FrameState, 't'> | null = null;
  private tokenTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingStreamText: string | null = null;

  private pendingPermission: RemotePermissionPending | null = null;

  // ========== 生命周期 ==========

  init(deps: RemoteHostDeps): void {
    this.deps = deps;
  }

  getStatus(): RemoteHostStatus {
    return this.status;
  }

  getSessionCount(): number {
    return this.sessions.size;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }

  private setStatus(s: RemoteHostStatus): void {
    if (this.status !== s) {
      this.status = s;
      this.notify();
    }
  }

  async start(relayUrl?: string): Promise<void> {
    if (!this.deps) throw new Error('RemoteHostBridge: init(deps) 未调用');
    this.relayUrl = relayUrl || DEFAULT_RELAY_URL;
    this.shouldRun = true;
    this.identity = await ensureRemoteIdentity();
    this.staticKeys = identityStaticKeyPair(this.identity);
    this.connect();
  }

  stop(): void {
    this.shouldRun = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.tokenTimer) clearTimeout(this.tokenTimer);
    this.tokenTimer = null;
    this.sessions.clear();
    this.pairingToken = null;
    try {
      this.ws?.close();
    } catch {
      // already closed
    }
    this.ws = null;
    this.setStatus('stopped');
  }

  // ========== relay 连接 ==========

  private connect(): void {
    if (!this.shouldRun || !this.identity) return;
    this.setStatus('connecting');
    const factory = this.deps?.wsFactory ?? ((url: string) => new WebSocket(url));
    let ws: WebSocket;
    try {
      ws = factory(this.relayUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.sendRelay({
        t: 'hello-host',
        v: REMOTE_PROTOCOL_VERSION,
        hostId: identityHostId(this.identity!),
        signingPub: this.identity!.signingPublic,
      });
    };

    ws.onmessage = (ev: MessageEvent) => {
      let frame: RelayFrame;
      try {
        frame = JSON.parse(String(ev.data)) as RelayFrame;
      } catch {
        return;
      }
      void this.handleRelayFrame(frame);
    };

    ws.onclose = () => {
      this.sessions.clear();
      this.notify();
      if (this.shouldRun) this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose 会跟着触发，重连逻辑统一在那边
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

  private async handleRelayFrame(frame: RelayFrame): Promise<void> {
    switch (frame.t) {
      case 'challenge': {
        if (!this.identity) return;
        const signing = identitySigningKeyPair(this.identity);
        const sig = sign(fromB64(frame.nonce), signing.secretKey);
        this.sendRelay({ t: 'register', sig: toB64(sig) });
        return;
      }
      case 'ok': {
        this.reconnectDelay = RECONNECT_BASE_MS;
        this.setStatus('online');
        return;
      }
      case 'error': {
        if (frame.code === 'signing-key-mismatch') {
          // 身份被占用（理论上只可能是数据损坏）：停止重试，UI 显示错误
          this.shouldRun = false;
          this.setStatus('error');
        }
        return;
      }
      case 'fwd': {
        if (frame.from) await this.handleDevicePayload(frame.from, frame.payload);
        return;
      }
      default:
        // host 不处理 presence 等
        return;
    }
  }

  // ========== 配对 ==========

  /**
   * 生成一次性配对 token + QR payload。再次调用作废旧 token。
   *
   * 纯本地操作：只依赖本机 identity（密钥 + token + relayUrl），不需要中继在线。
   * 因此 identity 在这里独立 ensure —— 即便 start() 还没跑完连上 relay，
   * 用户也能立刻拿到二维码（手机扫码后会自行等中继连上）。
   */
  async beginPairing(): Promise<PairingPayload> {
    if (!this.identity) {
      this.identity = await ensureRemoteIdentity();
      this.staticKeys = identityStaticKeyPair(this.identity);
    }
    const token = toB64Url(randomBytes(24));
    this.pairingToken = { token, expiresAt: Date.now() + PAIRING_TOKEN_TTL_MS };
    return {
      v: REMOTE_PROTOCOL_VERSION,
      relay: this.relayUrl,
      hostId: identityHostId(this.identity),
      hostPub: this.identity.staticPublic,
      token,
      hostName: this.deps?.hostName,
    };
  }

  cancelPairing(): void {
    this.pairingToken = null;
  }

  encodePairing(payload: PairingPayload): string {
    return encodePairingPayload(payload);
  }

  async listDevices(): Promise<PairedDevice[]> {
    return loadPairedDevices();
  }

  async revokeDevice(deviceId: string): Promise<void> {
    await revokePairedDevice(deviceId);
    this.sessions.delete(deviceId);
    this.notify();
  }

  // ========== device payload 处理 ==========

  private async handleDevicePayload(fromDeviceId: string, payload: RemotePayload): Promise<void> {
    if (!this.staticKeys) return;
    switch (payload.k) {
      case 'pair-req': {
        const body = openSealed<PairingRequestBody>(payload.sealed, this.staticKeys.secretKey, this.staticKeys.publicKey);
        if (!body || typeof body.devicePublicKey !== 'string') return;
        const reply = (r: PairReplyBody) => {
          const sealed = sealTo(fromB64(body.devicePublicKey), r);
          this.sendRelay({ t: 'fwd', to: fromDeviceId, payload: { k: 'pair-reply', sealed } });
        };
        const active = this.pairingToken;
        if (!active || body.token !== active.token) {
          reply({ ok: false, reason: 'bad-token' });
          return;
        }
        if (Date.now() > active.expiresAt) {
          this.pairingToken = null;
          reply({ ok: false, reason: 'expired' });
          return;
        }
        // 一次性：成功即作废
        this.pairingToken = null;
        await registerPairedDevice(body.devicePublicKey, body.deviceName || '');
        reply({ ok: true, hostName: this.deps?.hostName });
        this.notify();
        return;
      }

      case 'hs1': {
        const devices = await loadPairedDevices();
        const device = devices.find((d) => d.deviceId === payload.init.deviceId);
        if (!device) {
          this.sendRelay({ t: 'fwd', to: fromDeviceId, payload: { k: 'hs-deny' } });
          return;
        }
        const result = respondHandshake(this.staticKeys, fromB64(device.publicKey), payload.init);
        if (!result) {
          this.sendRelay({ t: 'fwd', to: fromDeviceId, payload: { k: 'hs-deny' } });
          return;
        }
        const channel = new SecureChannel(result.keys, 'host');
        this.sessions.set(device.deviceId, { deviceId: device.deviceId, channel });
        this.sendRelay({ t: 'fwd', to: fromDeviceId, payload: { k: 'hs2', reply: result.reply } });
        void touchDeviceLastSeen(device.deviceId);
        // 握手完成立刻推快照
        this.sendSnapshotTo(device.deviceId);
        this.notify();
        return;
      }

      case 'enc': {
        const session = this.sessions.get(fromDeviceId);
        if (!session) return;
        const frame = session.channel.decrypt<RemoteFrame>(payload.c);
        if (!frame) return;
        await this.handleBusinessFrame(session, frame);
        return;
      }

      default:
        return;
    }
  }

  private async handleBusinessFrame(session: DeviceSession, frame: RemoteFrame): Promise<void> {
    switch (frame.t) {
      case 'send': {
        const ctx = this.deps?.getActiveContext();
        if (!ctx || typeof frame.content !== 'string' || !frame.content.trim()) return;
        // streaming 中 runtime.send 自动走 live-injection（v0.2.6 管道），
        // 空闲时开新 turn —— 跟主窗输入框、桌宠 mini-popover 完全同管道
        void ctx.runtime.send(frame.content).catch(() => {});
        return;
      }
      case 'perm-resp': {
        const pending = this.pendingPermission;
        if (!pending || pending.id !== frame.id) return;
        if (
          frame.state === 'allow-once' ||
          frame.state === 'allow-always' ||
          frame.state === 'deny-once' ||
          frame.state === 'deny-always'
        ) {
          pending.resolve(frame.state);
        }
        return;
      }
      case 'stop': {
        this.deps?.getActiveContext()?.runtime.stop();
        return;
      }
      case 'ping': {
        this.sendTo(session.deviceId, { t: 'pong' });
        return;
      }
      case 'push-sub': {
        // WP5 接：把 subscription 存到设备记录
        const devices = await loadPairedDevices();
        const device = devices.find((d) => d.deviceId === session.deviceId);
        if (device) {
          device.pushSubscription = frame.subscription;
          const { savePairedDevices } = await import('./store');
          await savePairedDevices(devices);
        }
        return;
      }
      default:
        return;
    }
  }

  // ========== 广播 ==========

  private sendTo(deviceId: string, frame: RemoteFrame): void {
    const session = this.sessions.get(deviceId);
    if (!session) return;
    this.sendRelay({ t: 'fwd', to: deviceId, payload: { k: 'enc', c: session.channel.encrypt(frame) } });
  }

  private broadcast(frame: RemoteFrame): void {
    for (const deviceId of this.sessions.keys()) this.sendTo(deviceId, frame);
  }

  /**
   * WP5：向所有已配对设备触发 generic 推送。
   * 在线设备由 relay 自动抑制（它正看着呢）；文案在 relay 端固定映射，
   * host 只能传 kind —— 对话内容进不了推送通道。
   */
  private pushAllDevices(kind: 'turn-done' | 'perm-req'): void {
    void loadPairedDevices().then((devices) => {
      for (const d of devices) this.sendRelay({ t: 'push', to: d.deviceId, kind });
    });
  }

  private buildState(ui: RuntimeUIState): Omit<FrameState, 't'> | null {
    const ctx = this.deps?.getActiveContext();
    if (!ctx) return null;
    return {
      streaming: ui.streaming,
      employeeId: ctx.employeeId,
      employeeName: ctx.employeeName,
      employeeAvatar: ctx.employeeAvatar,
      pendingInjectCount: ui.pendingInjectCount,
      hostVersion: this.deps?.hostVersion,
    };
  }

  private fingerprint(msg: Message): string {
    const toolPart = (msg.toolCalls ?? []).map((tc) => `${tc.id}:${tc.status}`).join(',');
    return `${msg.content.length}|${toolPart}|${msg.usage ? 1 : 0}`;
  }

  private sendSnapshotTo(deviceId: string): void {
    const ctx = this.deps?.getActiveContext();
    if (!ctx) return;
    const ui = ctx.runtime.getUIState();
    const state = this.buildState(ui);
    if (!state) return;
    const messages = ui.messages.slice(-SNAPSHOT_MESSAGE_LIMIT).map(sanitizeMessageForRemote);
    const pendingPermissions = this.pendingPermission
      ? [
          {
            id: this.pendingPermission.id,
            toolName: this.pendingPermission.toolName,
            summary: summarizeToolArgs(this.pendingPermission.toolName, this.pendingPermission.args),
            employeeName: this.pendingPermission.employeeName,
            requestedAt: this.pendingPermission.requestedAt,
          },
        ]
      : [];
    this.sendTo(deviceId, { t: 'snapshot', state, messages, pendingPermissions });
    // 快照之后按指纹增量推
    for (const m of ui.messages.slice(-SNAPSHOT_MESSAGE_LIMIT)) {
      this.sentFingerprints.set(m.id, this.fingerprint(m));
    }
  }

  /** App 在 active employee / runtime 变化时调用 */
  attachRuntime(runtime: DuckRuntime | null): void {
    if (this.attachedRuntime === runtime) return;
    this.unsubscribeRuntime?.();
    this.unsubscribeRuntime = null;
    this.attachedRuntime = runtime;
    this.sentFingerprints.clear();
    this.lastState = null;
    if (!runtime) return;
    this.unsubscribeRuntime = runtime.subscribe(() => this.onRuntimeUpdate());
    // 切员工：所有在线设备重新拿快照
    for (const deviceId of this.sessions.keys()) this.sendSnapshotTo(deviceId);
  }

  private onRuntimeUpdate(): void {
    const runtime = this.attachedRuntime;
    if (!runtime) return;
    const ui = runtime.getUIState();

    // 1. state 帧（字段级 diff）
    const state = this.buildState(ui);
    if (state && JSON.stringify(state) !== JSON.stringify(this.lastState)) {
      const wasStreaming = this.lastState?.streaming ?? false;
      this.lastState = state;
      this.broadcast({ t: 'state', ...state });
      // 长任务跑完：手机不在线也要知道（generic 推送，零内容）
      if (wasStreaming && !state.streaming) this.pushAllDevices('turn-done');
    }

    // 2. 消息 upsert（指纹 diff）
    for (const msg of ui.messages.slice(-SNAPSHOT_MESSAGE_LIMIT)) {
      const fp = this.fingerprint(msg);
      if (this.sentFingerprints.get(msg.id) !== fp) {
        this.sentFingerprints.set(msg.id, fp);
        this.broadcast({ t: 'message', message: sanitizeMessageForRemote(msg) });
      }
    }

    // 3. 流式文本（250ms 节流，发全量 content 丢帧自愈）
    if (ui.streaming && ui.streamText) {
      this.pendingStreamText = ui.streamText;
      if (!this.tokenTimer) {
        this.tokenTimer = setTimeout(() => {
          this.tokenTimer = null;
          if (this.pendingStreamText !== null) {
            this.broadcast({ t: 'token', messageId: 'live', content: this.pendingStreamText });
            this.pendingStreamText = null;
          }
        }, TOKEN_THROTTLE_MS);
      }
    }
  }

  // ========== 权限转发 ==========

  /** App 在 pendingPermission 变化时调用（null = 已解决/关闭） */
  notifyPermission(pending: RemotePermissionPending | null): void {
    const prev = this.pendingPermission;
    this.pendingPermission = pending;
    if (pending) {
      this.broadcast({
        t: 'perm-req',
        id: pending.id,
        toolName: pending.toolName,
        summary: summarizeToolArgs(pending.toolName, pending.args),
        employeeName: pending.employeeName,
        requestedAt: pending.requestedAt,
      });
      this.pushAllDevices('perm-req');
    } else if (prev) {
      this.broadcast({ t: 'perm-resolved', id: prev.id, state: 'superseded' });
    }
  }
}

/** 单例（App 装配；测试 new RemoteHostBridge 自建） */
export const remoteHost = new RemoteHostBridge();
