/**
 * duck-remote PWA 会话状态 hook：包 RemoteDeviceClient，
 * 把业务帧 reduce 成 UI 可渲染的 state。
 */
import { useEffect, useMemo, useReducer, useRef } from 'react';
import { RemoteDeviceClient, type DeviceCredentials, type RemoteDeviceStatus } from '../src/engine/remote/device';
import type { RemoteFrame, FrameState } from '../src/engine/remote/protocol';
import type { Message } from '../src/engine/types';

export interface PermissionItem {
  id: string;
  toolName: string;
  summary: string;
  employeeName: string;
  requestedAt: number;
}

export interface SessionState {
  status: RemoteDeviceStatus;
  messages: Message[];
  /** 流式中的 assistant 文本（host 250ms 节流推全量） */
  liveText: string | null;
  hostState: Omit<FrameState, 't'> | null;
  permissions: PermissionItem[];
}

const INITIAL: SessionState = {
  status: 'idle',
  messages: [],
  liveText: null,
  hostState: null,
  permissions: [],
};

type Action = { type: 'status'; status: RemoteDeviceStatus } | { type: 'frame'; frame: RemoteFrame };

function upsertMessage(list: Message[], msg: Message): Message[] {
  const idx = list.findIndex((m) => m.id === msg.id);
  if (idx === -1) return [...list, msg];
  const next = list.slice();
  next[idx] = msg;
  return next;
}

function reduce(state: SessionState, action: Action): SessionState {
  if (action.type === 'status') {
    // 断线/重握手时清掉 live 文本，消息保留（重连后 snapshot 覆盖）
    return { ...state, status: action.status, liveText: action.status === 'connected' ? state.liveText : null };
  }
  const f = action.frame;
  switch (f.t) {
    case 'snapshot':
      return {
        ...state,
        hostState: f.state,
        messages: f.messages,
        liveText: null,
        permissions: f.pendingPermissions.map((p) => ({ ...p })),
      };
    case 'state': {
      const { t: _t, ...rest } = f;
      return {
        ...state,
        hostState: rest,
        // streaming 结束 → live 文本由最终 message 接管
        liveText: f.streaming ? state.liveText : null,
      };
    }
    case 'message':
      return { ...state, messages: upsertMessage(state.messages, f.message) };
    case 'token':
      return { ...state, liveText: f.content };
    case 'perm-req':
      if (state.permissions.some((p) => p.id === f.id)) return state;
      return {
        ...state,
        permissions: [
          ...state.permissions,
          { id: f.id, toolName: f.toolName, summary: f.summary, employeeName: f.employeeName, requestedAt: f.requestedAt },
        ],
      };
    case 'perm-resolved':
      return { ...state, permissions: state.permissions.filter((p) => p.id !== f.id) };
    default:
      return state;
  }
}

export function useRemoteSession(creds: DeviceCredentials | null) {
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const clientRef = useRef<RemoteDeviceClient | null>(null);

  useEffect(() => {
    if (!creds) return;
    const client = new RemoteDeviceClient({
      onStatus: (status) => dispatch({ type: 'status', status }),
      onFrame: (frame) => dispatch({ type: 'frame', frame }),
    });
    clientRef.current = client;
    client.startWithCredentials(creds);
    return () => {
      client.stop();
      clientRef.current = null;
    };
  }, [creds]);

  return useMemo(
    () => ({
      state,
      send: (content: string) => clientRef.current?.sendMessage(content) ?? false,
      stopTurn: () => clientRef.current?.stopTurn() ?? false,
      respondPermission: (id: string, s: 'allow-once' | 'allow-always' | 'deny-once' | 'deny-always') =>
        clientRef.current?.respondPermission(id, s) ?? false,
      registerPush: (subscription: unknown) => clientRef.current?.registerPush(subscription),
    }),
    [state],
  );
}
