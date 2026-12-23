/**
 * 简单的 install event bus。
 * 解耦 deeplink 处理和 React UI：deeplink 模块是纯函数 + 白名单守卫，
 * React 组件订阅这里拿到 install request 后自己弹确认框。
 *
 * 这里不引 React，只是 module-level 的 subscriber list，便于 vitest 单测。
 */

export interface HubInstallRequest {
  /** 已通过 URL 白名单校验的 role JSON URL */
  roleUrl: string;
  /** deeplink 里的 slug 参数，作为快捷标识（服务端权威字段仍是 JSON 里的 hub.slug） */
  slug?: string;
}

type Listener = (req: HubInstallRequest) => void;

const listeners = new Set<Listener>();
/** pending：冷启动时 deeplink 先来，React 组件还没 mount；先缓住，挂载时 drain。 */
let pending: HubInstallRequest | null = null;

export function emitInstallRequest(req: HubInstallRequest): void {
  if (listeners.size === 0) {
    pending = req;
    return;
  }
  for (const l of listeners) {
    try { l(req); } catch (err) { console.error('[hub-install-bus] listener failed:', err); }
  }
}

export function onInstallRequest(listener: Listener): () => void {
  listeners.add(listener);
  if (pending) {
    const req = pending;
    pending = null;
    try { listener(req); } catch (err) { console.error('[hub-install-bus] initial drain failed:', err); }
  }
  return () => listeners.delete(listener);
}
