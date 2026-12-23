// @vitest-environment node
/**
 * duck-remote 生产链路 live E2E（真网络，打 wss://dairadar.cn/duck-relay/ws）。
 *
 * 常规 CI/本地跑测试时跳过；显式验证生产链路时：
 *   DUCK_REMOTE_LIVE=1 npx vitest run src/engine/__tests__/remote-e2e-live.test.ts
 *
 * 浏览器 dogfood 模式（host 挂着等真手机扫码）：
 *   DUCK_REMOTE_LIVE=1 DUCK_REMOTE_WAIT_DEVICE=1 npx vitest run ... --testTimeout=300000
 *   配对 payload 会写到 /tmp/duck-remote-pairing.json
 */
import { describe, it, expect, vi } from 'vitest';

const LIVE = !!process.env.DUCK_REMOTE_LIVE;
const WAIT_DEVICE = !!process.env.DUCK_REMOTE_WAIT_DEVICE;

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

import { RemoteHostBridge } from '../remote/host';
import { RemoteDeviceClient } from '../remote/device';
import type { RemoteFrame } from '../remote/protocol';
import type { Message } from '../types';

const RELAY = 'wss://dairadar.cn/duck-relay/ws';

function makeMockRuntime() {
  const listeners = new Set<() => void>();
  const ui = {
    messages: [{ id: 'm0', role: 'assistant', content: '我在', timestamp: 1 }] as Message[],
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
      return { id: 'r', role: 'assistant', content: 'ok', timestamp: 2 } as Message;
    },
    stop: vi.fn(),
  };
}

async function waitFor(cond: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe.skipIf(!LIVE)('duck-remote 生产 relay live E2E', () => {
  it(
    '配对 → 握手 → snapshot → 远程消息，全程走生产中继',
    async () => {
      const runtime = makeMockRuntime();
      const host = new RemoteHostBridge();
      host.init({
        getActiveContext: () => ({
          runtime: runtime as never,
          employeeId: 'emp-live',
          employeeName: '达达',
        }),
        hostVersion: '0.7.0-e2e',
        hostName: 'E2E 测试 Mac',
      });
      await host.start(RELAY);
      await waitFor(() => host.getStatus() === 'online', 15_000, 'host online');

      const payload = await host.beginPairing();

      if (WAIT_DEVICE) {
        // 浏览器 dogfood：payload 落盘，等真手机/浏览器连上来发一条消息
        const { writeFileSync } = await import('node:fs');
        writeFileSync('/tmp/duck-remote-pairing.json', JSON.stringify(payload));
        console.log('[live-e2e] pairing payload written to /tmp/duck-remote-pairing.json');
        await waitFor(() => runtime.sent.length > 0, 280_000, 'external device message');
        console.log('[live-e2e] received from device:', runtime.sent);
        host.stop();
        return;
      }

      const frames: RemoteFrame[] = [];
      const device = new RemoteDeviceClient({ onFrame: (f) => frames.push(f) });
      device.startPairing(payload, 'live-e2e 虚拟手机');
      await waitFor(() => device.getStatus() === 'connected', 20_000, 'device connected');
      await waitFor(() => frames.some((f) => f.t === 'snapshot'), 10_000, 'snapshot');

      const snapshot = frames.find((f) => f.t === 'snapshot');
      if (snapshot?.t === 'snapshot') {
        expect(snapshot.state.employeeName).toBe('达达');
        expect(snapshot.messages.map((m) => m.content)).toContain('我在');
      }

      device.sendMessage('来自生产链路的 ping');
      await waitFor(() => runtime.sent.length > 0, 10_000, 'host received message');
      expect(runtime.sent).toEqual(['来自生产链路的 ping']);

      device.stop();
      host.stop();
    },
    WAIT_DEVICE ? 300_000 : 60_000,
  );
});
