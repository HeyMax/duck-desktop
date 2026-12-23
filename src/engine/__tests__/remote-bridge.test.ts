/**
 * duck-remote host bridge + device client 集成测试。
 * 用内存 fake relay（复刻 relay/server.js 路由语义）串起两端，
 * 不走网络，验证完整链路：配对 → 握手 → snapshot → 远程消息 →
 * 权限审批 → stop → 吊销后拒绝。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();

vi.mock('../storage', () => ({
  storageBackend: {
    readFile: vi.fn(async (path: string) => files.get(path) ?? null),
    writeFile: vi.fn(async (path: string, content: string) => {
      files.set(path, content);
    }),
    writeBinaryFile: vi.fn(),
    listFiles: vi.fn(async () => []),
    listSubdirs: vi.fn(async () => []),
    removeFile: vi.fn(async (path: string) => {
      files.delete(path);
    }),
  },
}));

import { RemoteHostBridge, type RemotePermissionPending } from '../remote/host';
import { RemoteDeviceClient, type DeviceCredentials } from '../remote/device';
import type { RemoteFrame, PairingPayload } from '../remote/protocol';
import type { Message } from '../types';

// ========== fake relay（内存路由，语义对齐 relay/server.js） ==========

type Handler = ((ev: { data: string }) => void) | null;

class FakeWebSocket {
  static relay: FakeRelay | null = null;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: Handler = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  conn: { role: string | null; hostId: string | null; deviceId: string | null } = {
    role: null,
    hostId: null,
    deviceId: null,
  };

  constructor(public url: string) {
    queueMicrotask(() => {
      this.readyState = 1;
      FakeWebSocket.relay?.register(this);
      this.onopen?.();
    });
  }

  send(raw: string): void {
    FakeWebSocket.relay?.handle(this, JSON.parse(raw));
  }

  close(): void {
    this.readyState = 3;
    FakeWebSocket.relay?.drop(this);
    this.onclose?.();
  }

  deliver(frame: unknown): void {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }));
  }
}

class FakeRelay {
  hosts = new Map<string, FakeWebSocket>();
  devices = new Map<string, Map<string, FakeWebSocket>>();

  register(_ws: FakeWebSocket): void {
    // 连接建立本身无状态；hello 时登记
  }

  drop(ws: FakeWebSocket): void {
    if (ws.conn.role === 'host' && ws.conn.hostId) {
      if (this.hosts.get(ws.conn.hostId) === ws) {
        this.hosts.delete(ws.conn.hostId);
        const m = this.devices.get(ws.conn.hostId);
        if (m) for (const d of m.values()) d.deliver({ t: 'presence', hostOnline: false });
      }
    }
    if (ws.conn.role === 'device' && ws.conn.hostId && ws.conn.deviceId) {
      this.devices.get(ws.conn.hostId)?.delete(ws.conn.deviceId);
    }
  }

  handle(ws: FakeWebSocket, frame: Record<string, unknown>): void {
    switch (frame.t) {
      case 'hello-host': {
        ws.conn = { role: 'host', hostId: frame.hostId as string, deviceId: null };
        // 测试 relay 跳过签名校验（签名逻辑由 relay/server.test.js 覆盖）
        ws.deliver({ t: 'challenge', nonce: 'AAAA' });
        return;
      }
      case 'register': {
        this.hosts.set(ws.conn.hostId!, ws);
        ws.deliver({ t: 'ok' });
        const m = this.devices.get(ws.conn.hostId!);
        if (m) for (const d of m.values()) d.deliver({ t: 'presence', hostOnline: true });
        return;
      }
      case 'hello-device': {
        ws.conn = { role: 'device', hostId: frame.hostId as string, deviceId: frame.deviceId as string };
        let m = this.devices.get(ws.conn.hostId!);
        if (!m) {
          m = new Map();
          this.devices.set(ws.conn.hostId!, m);
        }
        m.set(ws.conn.deviceId!, ws);
        ws.deliver({ t: 'ok' });
        ws.deliver({ t: 'presence', hostOnline: this.hosts.has(ws.conn.hostId!) });
        return;
      }
      case 'fwd': {
        if (ws.conn.role === 'device') {
          const hostWs = this.hosts.get(ws.conn.hostId!);
          hostWs?.deliver({ t: 'fwd', from: ws.conn.deviceId, payload: frame.payload });
        } else {
          const target = this.devices.get(ws.conn.hostId!)?.get(frame.to as string);
          target?.deliver({ t: 'fwd', payload: frame.payload });
        }
        return;
      }
    }
  }
}

// ========== mock runtime ==========

function makeMockRuntime() {
  const listeners = new Set<() => void>();
  let ui = {
    messages: [] as Message[],
    streaming: false,
    streamText: '',
    activeToolCalls: [],
    error: null,
    feedbackPrompt: null,
    ready: true,
    pendingInjectCount: 0,
    pendingSkillConfirms: [],
    workflowProgress: null,
  };
  const sent: string[] = [];
  return {
    sent,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getUIState() {
      return ui;
    },
    getMessages() {
      return ui.messages;
    },
    async send(content: string) {
      sent.push(content);
      return { id: 'reply', role: 'assistant', content: 'ok', timestamp: 1 } as Message;
    },
    stop: vi.fn(),
    // 测试驱动：改 state + 通知
    update(patch: Partial<typeof ui>) {
      ui = { ...ui, ...patch };
      for (const fn of listeners) fn();
    },
  };
}

async function flush(times = 20) {
  for (let i = 0; i < times; i++) await new Promise((r) => queueMicrotask(() => r(null)));
}

// ========== 装配 ==========

async function setupPairedLink() {
  FakeWebSocket.relay = new FakeRelay();
  const runtime = makeMockRuntime();
  const host = new RemoteHostBridge();
  host.init({
    getActiveContext: () => ({
      runtime: runtime as never,
      employeeId: 'emp-1',
      employeeName: '达达',
      employeeAvatar: 'duck',
    }),
    hostVersion: '0.7.0-test',
    hostName: 'test 的 Mac',
    wsFactory: (url) => new FakeWebSocket(url) as unknown as WebSocket,
  });
  await host.start('wss://fake/relay');
  await flush();
  host.attachRuntime(runtime as never);

  const deviceFrames: RemoteFrame[] = [];
  let pairedCreds: DeviceCredentials | null = null;
  let pairFailReason: string | null = null;
  const device = new RemoteDeviceClient(
    {
      onFrame: (f) => deviceFrames.push(f),
      onPaired: (c) => {
        pairedCreds = c;
      },
      onPairFailed: (r) => {
        pairFailReason = r;
      },
    },
    (url) => new FakeWebSocket(url) as unknown as WebSocket,
  );

  const payload = await host.beginPairing();
  device.startPairing(payload, 'iPhone 测试机');
  await flush(40);

  return {
    host,
    device,
    runtime,
    deviceFrames,
    getPairedCreds: () => pairedCreds,
    getPairFailReason: () => pairFailReason,
    payload,
  };
}

beforeEach(() => {
  files.clear();
  FakeWebSocket.relay = new FakeRelay();
});

describe('duck-remote 集成：配对与会话', () => {
  it('扫码配对 → 握手 → 收到 snapshot', async () => {
    const { device, deviceFrames, getPairedCreds, host } = await setupPairedLink();
    expect(getPairedCreds()).not.toBeNull();
    expect(device.getStatus()).toBe('connected');
    expect(host.getSessionCount()).toBe(1);
    const snapshot = deviceFrames.find((f) => f.t === 'snapshot');
    expect(snapshot).toBeTruthy();
    if (snapshot?.t === 'snapshot') {
      expect(snapshot.state.employeeName).toBe('达达');
      expect(snapshot.state.hostVersion).toBe('0.7.0-test');
    }
  });

  it('错误 token 配对被拒', async () => {
    const { host } = await setupPairedLink();
    // 第二台设备拿过期 payload（token 已被第一台用掉）
    let failReason: string | null = null;
    const dev2 = new RemoteDeviceClient(
      { onPairFailed: (r) => (failReason = r) },
      (url) => new FakeWebSocket(url) as unknown as WebSocket,
    );
    const stale: PairingPayload = {
      ...(await host.beginPairing()),
      token: 'forged-token-zzzz',
    };
    dev2.startPairing(stale, '坏设备');
    await flush(40);
    expect(failReason).toBe('bad-token');
  });

  it('配对 token 一次性：用过即作废', async () => {
    const { payload } = await setupPairedLink();
    let failReason: string | null = null;
    const dev2 = new RemoteDeviceClient(
      { onPairFailed: (r) => (failReason = r) },
      (url) => new FakeWebSocket(url) as unknown as WebSocket,
    );
    dev2.startPairing(payload, '重放设备');
    await flush(40);
    expect(failReason).toBe('bad-token');
  });

  it('已配对设备凭据重连（不再要 token）', async () => {
    const { device, getPairedCreds } = await setupPairedLink();
    device.stop();
    await flush();
    const frames: RemoteFrame[] = [];
    const again = new RemoteDeviceClient(
      { onFrame: (f) => frames.push(f) },
      (url) => new FakeWebSocket(url) as unknown as WebSocket,
    );
    again.startWithCredentials(getPairedCreds()!);
    await flush(40);
    expect(again.getStatus()).toBe('connected');
    expect(frames.some((f) => f.t === 'snapshot')).toBe(true);
  });

  it('吊销设备后重连被 hs-deny', async () => {
    const { host, device, getPairedCreds } = await setupPairedLink();
    const [dev] = await host.listDevices();
    await host.revokeDevice(dev.deviceId);
    device.stop();
    const again = new RemoteDeviceClient({}, (url) => new FakeWebSocket(url) as unknown as WebSocket);
    again.startWithCredentials(getPairedCreds()!);
    await flush(40);
    expect(again.getStatus()).toBe('denied');
  });
});

describe('duck-remote 集成：远程指挥', () => {
  it('手机发消息 → runtime.send（live-injection 同管道）', async () => {
    const { device, runtime } = await setupPairedLink();
    device.sendMessage('帮我跑一下测试');
    await flush();
    expect(runtime.sent).toEqual(['帮我跑一下测试']);
  });

  it('空白消息不透传', async () => {
    const { device, runtime } = await setupPairedLink();
    device.sendMessage('   ');
    await flush();
    expect(runtime.sent).toEqual([]);
  });

  it('手机 stop → runtime.stop', async () => {
    const { device, runtime } = await setupPairedLink();
    device.stopTurn();
    await flush();
    expect(runtime.stop).toHaveBeenCalledOnce();
  });

  it('runtime 状态变化广播 state 帧 + 新消息 upsert', async () => {
    const { runtime, deviceFrames } = await setupPairedLink();
    deviceFrames.length = 0;
    runtime.update({
      streaming: true,
      messages: [{ id: 'm1', role: 'user', content: '本机发的', timestamp: 1 } as Message],
    });
    await flush();
    expect(deviceFrames.some((f) => f.t === 'state' && f.streaming === true)).toBe(true);
    const msg = deviceFrames.find((f) => f.t === 'message');
    expect(msg && msg.t === 'message' && msg.message.content).toBe('本机发的');
  });

  it('同一消息内容增长会重新 upsert（流式工具结果场景）', async () => {
    const { runtime, deviceFrames } = await setupPairedLink();
    runtime.update({ messages: [{ id: 'm1', role: 'assistant', content: 'abc', timestamp: 1 } as Message] });
    await flush();
    deviceFrames.length = 0;
    runtime.update({ messages: [{ id: 'm1', role: 'assistant', content: 'abcdef', timestamp: 1 } as Message] });
    await flush();
    const upserts = deviceFrames.filter((f) => f.t === 'message');
    expect(upserts).toHaveLength(1);
    runtime.update({ messages: [{ id: 'm1', role: 'assistant', content: 'abcdef', timestamp: 1 } as Message] });
    await flush();
    expect(deviceFrames.filter((f) => f.t === 'message')).toHaveLength(1); // 没变不重发
  });

  it('权限请求广播到手机，手机批准回流 resolve', async () => {
    const { host, device, deviceFrames } = await setupPairedLink();
    let resolved: string | null = null;
    const pending: RemotePermissionPending = {
      id: 'perm-1',
      toolName: 'bash',
      args: { command: 'rm -rf node_modules' },
      employeeName: '达达',
      requestedAt: 1,
      resolve: (state) => {
        resolved = state;
      },
    };
    host.notifyPermission(pending);
    await flush();
    const req = deviceFrames.find((f) => f.t === 'perm-req');
    expect(req && req.t === 'perm-req' && req.summary).toContain('rm -rf');
    device.respondPermission('perm-1', 'allow-once');
    await flush();
    expect(resolved).toBe('allow-once');
  });

  it('权限在本机被处理后，手机收到 perm-resolved(superseded)', async () => {
    const { host, deviceFrames } = await setupPairedLink();
    host.notifyPermission({
      id: 'perm-2',
      toolName: 'write_file',
      args: { path: '/tmp/x' },
      employeeName: '达达',
      requestedAt: 1,
      resolve: () => {},
    });
    await flush();
    host.notifyPermission(null); // 本机 dialog 关掉
    await flush();
    const resolvedFrame = deviceFrames.find((f) => f.t === 'perm-resolved');
    expect(resolvedFrame && resolvedFrame.t === 'perm-resolved' && resolvedFrame.state).toBe('superseded');
  });

  it('错 id 的权限答复被忽略', async () => {
    const { host, device } = await setupPairedLink();
    let resolved: string | null = null;
    host.notifyPermission({
      id: 'perm-3',
      toolName: 'bash',
      args: {},
      employeeName: '达达',
      requestedAt: 1,
      resolve: (s) => {
        resolved = s;
      },
    });
    await flush();
    device.respondPermission('wrong-id', 'allow-once');
    await flush();
    expect(resolved).toBeNull();
  });
});
