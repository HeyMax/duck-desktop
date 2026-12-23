/**
 * duck-remote 协议定义（v0.7）
 *
 * 三层：
 * 1. relay envelope（明文）—— duck-relay 只看得到这一层：路由 + presence。
 * 2. E2E 帧（密文内 JSON）—— host 与 device 间真正的业务语义。
 * 3. 配对 payload —— 桌面端 QR 码里的内容。
 *
 * 兼容性约定（对齐达客发版铁律 #2 精神）：所有接口只加可选字段，
 * 不改名、不改类型、不加必填。未知 t 的帧接收侧静默忽略。
 */
import type { Message, ToolCallRecord, PermissionState } from '../types';
import type { SealedEnvelope, HandshakeInit, HandshakeReply } from './crypto';

export const REMOTE_PROTOCOL_VERSION = 1;

/** 生产 relay 地址。Settings 可覆盖（自托管场景）。 */
export const DEFAULT_RELAY_URL = 'wss://dairadar.cn/duck-relay/ws';

// ========== 1. relay envelope（明文层） ==========

/** host 上线：先 hello，relay 回 challenge，host 签名后 register */
export interface RelayHelloHost {
  t: 'hello-host';
  v: number;
  hostId: string;
  /** ed25519 签名公钥（base64），首次注册 TOFU 落库，之后必须匹配 */
  signingPub: string;
}

export interface RelayChallenge {
  t: 'challenge';
  nonce: string; // base64
}

export interface RelayRegister {
  t: 'register';
  /** sign(nonce, hostSigningKey)，base64 */
  sig: string;
}

/** device 上线：声明要连哪个 host。无需向 relay 证明身份（E2E 层负责认证） */
export interface RelayHelloDevice {
  t: 'hello-device';
  v: number;
  hostId: string;
  deviceId: string;
}

/** 双向密文转发。from 由 relay 填充，伪造无效（E2E 解密会失败） */
export interface RelayForward {
  t: 'fwd';
  /** 目标：host 发出时是 deviceId，device 发出时省略（只可能去 host） */
  to?: string;
  /** relay 填充的来源 deviceId（host 收到时用） */
  from?: string;
  /** E2E 负载：握手帧 / SecureChannel 密文 / 配对 sealed envelope */
  payload: RemotePayload;
}

export interface RelayPresence {
  t: 'presence';
  hostOnline: boolean;
}

export interface RelayError {
  t: 'error';
  code: 'host-offline' | 'bad-signature' | 'signing-key-mismatch' | 'rate-limited' | 'bad-frame';
  message?: string;
}

export interface RelayOk {
  t: 'ok';
}

/** device → relay：注册 web push 订阅（明文给 relay，relay 是推送发送方；
 *  对话内容仍零知识 —— 推送文案由 relay 固定映射，host 只能传 kind） */
export interface RelayPushRegister {
  t: 'push-register';
  subscription: unknown;
}

export interface RelayPushUnregister {
  t: 'push-unregister';
}

/** host → relay：触发 generic 推送。设备在线时 relay 自动抑制 */
export interface RelayPush {
  t: 'push';
  to: string;
  kind: 'turn-done' | 'perm-req';
}

export type RelayFrame =
  | RelayHelloHost
  | RelayChallenge
  | RelayRegister
  | RelayHelloDevice
  | RelayForward
  | RelayPresence
  | RelayError
  | RelayOk
  | RelayPushRegister
  | RelayPushUnregister
  | RelayPush;

// ========== 2. E2E payload（fwd.payload 的判别联合） ==========

/** 配对请求：device 还不在册，sealed box 到 host 静态公钥 */
export interface PayloadPairRequest {
  k: 'pair-req';
  sealed: SealedEnvelope;
}

/** 配对答复：host sealed 回 device 静态公钥（成功时含 host 信息） */
export interface PayloadPairReply {
  k: 'pair-reply';
  sealed: SealedEnvelope;
}

export interface PayloadHandshakeInit {
  k: 'hs1';
  init: HandshakeInit;
}

export interface PayloadHandshakeReply {
  k: 'hs2';
  reply: HandshakeReply;
}

/** 握手失败（设备不在册/已吊销/MAC 错） */
export interface PayloadHandshakeDeny {
  k: 'hs-deny';
}

/** SecureChannel 密文帧 */
export interface PayloadCipher {
  k: 'enc';
  c: string;
}

export type RemotePayload =
  | PayloadPairRequest
  | PayloadPairReply
  | PayloadHandshakeInit
  | PayloadHandshakeReply
  | PayloadHandshakeDeny
  | PayloadCipher;

// ========== 3. 业务帧（SecureChannel 解密后的 JSON） ==========

/** host → device：运行时状态快照（轻量，状态变化即推） */
export interface FrameState {
  t: 'state';
  streaming: boolean;
  employeeId: string;
  employeeName: string;
  employeeAvatar?: string;
  pendingInjectCount: number;
  permissionMode?: string;
  /** host 达客版本号，device 显示用 */
  hostVersion?: string;
}

/** host → device：连接建立后的会话快照 */
export interface FrameSnapshot {
  t: 'snapshot';
  state: Omit<FrameState, 't'>;
  /** 当前 employee 最近的消息（裁剪 attachments.data 后） */
  messages: Message[];
  /** 未决权限请求（连上就能看到等待中的审批） */
  pendingPermissions: Array<Omit<FramePermissionRequest, 't'>>;
}

/** host → device：消息新增或更新（按 message.id upsert） */
export interface FrameMessage {
  t: 'message';
  message: Message;
}

/** host → device：assistant 流式增量（节流 ~200ms 合并） */
export interface FrameToken {
  t: 'token';
  messageId: string;
  /** 截至目前的完整 content（不是 delta，丢帧也能自愈） */
  content: string;
}

/** host → device：工具调用状态变化 */
export interface FrameTool {
  t: 'tool';
  messageId: string;
  record: ToolCallRecord;
}

/** host → device：权限审批请求 */
export interface FramePermissionRequest {
  t: 'perm-req';
  id: string;
  toolName: string;
  /** 人类可读摘要（如 bash 的 command 截断） */
  summary: string;
  employeeName: string;
  requestedAt: number;
}

/** host → device：审批已被解决（本机或其他设备处理了） */
export interface FramePermissionResolved {
  t: 'perm-resolved';
  id: string;
  state: PermissionState | 'superseded';
}

/** device → host：发消息（走 live-injection 管道，streaming 中也能发） */
export interface FrameSend {
  t: 'send';
  content: string;
}

/** device → host：审批答复 */
export interface FramePermissionResponse {
  t: 'perm-resp';
  id: string;
  state: PermissionState;
}

/** device → host：停止当前 turn */
export interface FrameStop {
  t: 'stop';
}

/** device → host：注册 web push subscription（WP5） */
export interface FramePushSubscribe {
  t: 'push-sub';
  subscription: unknown;
}

/** 双向心跳 */
export interface FramePing {
  t: 'ping';
}

export interface FramePong {
  t: 'pong';
}

export type RemoteFrame =
  | FrameState
  | FrameSnapshot
  | FrameMessage
  | FrameToken
  | FrameTool
  | FramePermissionRequest
  | FramePermissionResolved
  | FrameSend
  | FramePermissionResponse
  | FrameStop
  | FramePushSubscribe
  | FramePing
  | FramePong;

// ========== 配对 payload（QR 码内容） ==========

export interface PairingPayload {
  v: number;
  relay: string;
  hostId: string;
  /** host x25519 静态公钥（base64） */
  hostPub: string;
  /** 一次性配对 token（base64url），5 分钟有效 */
  token: string;
  /** host 显示名（"chan 的 MacBook"），手机端展示用 */
  hostName?: string;
}

/** 配对成功后 host sealed 回给 device 的内容 */
export interface PairReplyBody {
  ok: boolean;
  reason?: 'bad-token' | 'expired' | 'rate-limited';
  hostName?: string;
}

export function encodePairingPayload(p: PairingPayload): string {
  return JSON.stringify(p);
}

/** 解析 QR / 粘贴文本。容忍 duckremote:// 前缀与裸 JSON 两种形态 */
export function parsePairingPayload(raw: string): PairingPayload | null {
  try {
    let text = raw.trim();
    if (text.startsWith('duckremote://pair?d=')) {
      const b64 = text.slice('duckremote://pair?d='.length);
      const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
      text = decodeURIComponent(escape(bin));
    }
    const parsed = JSON.parse(text) as Partial<PairingPayload>;
    if (
      typeof parsed.v !== 'number' ||
      typeof parsed.relay !== 'string' ||
      typeof parsed.hostId !== 'string' ||
      typeof parsed.hostPub !== 'string' ||
      typeof parsed.token !== 'string'
    ) {
      return null;
    }
    return parsed as PairingPayload;
  } catch {
    return null;
  }
}

// ========== 工具 ==========

/** 推给手机前裁剪 Message：附件 data（可能是几 MB 的 dataURL）不过中继 */
export function sanitizeMessageForRemote(msg: Message): Message {
  if (!msg.attachments || msg.attachments.length === 0) return msg;
  return {
    ...msg,
    attachments: msg.attachments.map((a) => ({ ...a, data: '' })),
  };
}

/** 给权限请求生成一行人类可读摘要 */
export function summarizeToolArgs(toolName: string, args: Record<string, unknown>): string {
  const interesting =
    (args.command as string) ??
    (args.path as string) ??
    (args.file_path as string) ??
    (args.url as string) ??
    (args.name as string) ??
    '';
  const text = String(interesting);
  const oneLine = text.replace(/\s+/g, ' ').trim();
  const clipped = oneLine.length > 120 ? `${oneLine.slice(0, 117)}...` : oneLine;
  return clipped ? `${toolName}: ${clipped}` : toolName;
}
