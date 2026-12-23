/**
 * 全局 toast 通知 —— useSyncExternalStore 模式
 *
 * 用法：
 *   showToast({ kind: 'success', title: '导出成功', description: '已保存到 xxx',
 *               action: { label: '打开文件夹', onClick: () => ... } });
 *
 * 组件 <Toaster /> 在 App 顶层挂一次即可。
 */

export type ToastKind = 'success' | 'error' | 'info';

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface Toast {
  id: string;
  kind: ToastKind;
  title: string;
  description?: string;
  action?: ToastAction;
  createdAt: number;
}

export interface ToastInput {
  kind?: ToastKind;
  title: string;
  description?: string;
  action?: ToastAction;
  /** 自动消失毫秒，0 = 不自动消失。默认 4500 */
  duration?: number;
}

type Listener = () => void;

let toasts: readonly Toast[] = [];
const listeners = new Set<Listener>();

function notify() {
  for (const l of listeners) l();
}

export function getToasts(): readonly Toast[] {
  return toasts;
}

export function subscribeToasts(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function showToast(input: ToastInput): string {
  const id = crypto.randomUUID();
  const toast: Toast = {
    id,
    kind: input.kind || 'info',
    title: input.title,
    description: input.description,
    action: input.action,
    createdAt: Date.now(),
  };
  toasts = [...toasts, toast];
  notify();
  const duration = input.duration ?? 4500;
  if (duration > 0) {
    setTimeout(() => dismissToast(id), duration);
  }
  return id;
}

export function dismissToast(id: string) {
  const next = toasts.filter((t) => t.id !== id);
  if (next.length !== toasts.length) {
    toasts = next;
    notify();
  }
}
