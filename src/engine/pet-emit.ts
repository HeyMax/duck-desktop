/**
 * 桌宠状态广播 —— 主窗 runtime 把 agent 状态发给 pet 窗。
 *
 * 设计目标：
 *  - 浏览器/vite dev 模式（无 Tauri）下完全 no-op，不抛错
 *  - Tauri 环境下走 emit('pet:state', ...) 让 pet.html 监听
 *  - 调用方不感知是否真发出去——失败就静默
 *
 * 状态枚举跟 src-pet/state-bridge.ts 的 RuntimeStateForPet 必须一致；
 * 字符串字面量在两处分别声明（不跨 src/src-pet 互相 import 复杂化构建）。
 */

export type RuntimeStateForPet =
  | 'idle'
  | 'streaming'
  | 'tool-thinking'
  | 'tool-clicking'
  | 'tool-typing'
  | 'tool-screen'
  | 'awaiting-approval'
  | 'awaiting-review'
  | 'feedback-good'
  | 'aborted'
  | 'employee-switched';

const isTauri =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

let cachedEmit: ((event: string, payload: unknown) => Promise<void>) | null = null;
let setupTried = false;

async function getEmitFn(): Promise<((event: string, payload: unknown) => Promise<void>) | null> {
  if (cachedEmit) return cachedEmit;
  if (setupTried) return null;
  setupTried = true;
  if (!isTauri) return null;
  try {
    const mod = await import('@tauri-apps/api/event');
    cachedEmit = mod.emit;
    return cachedEmit;
  } catch {
    return null;
  }
}

/**
 * 通知桌宠当前 runtime 状态。
 * 失败/无 Tauri 静默；不阻塞调用方（fire-and-forget）。
 */
export function emitPetState(runtime: RuntimeStateForPet): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:state', { runtime });
    } catch {
      /* 静默 */
    }
  })();
}

/** 桌宠气泡：开始一次新对话（清空气泡 + 显示思考光标）。
 *  userMessage：触发本轮对话的用户消息原文，用于在气泡顶部展示"你刚问的是什么"。
 *  对图片附件等非纯文本输入，runtime 已经把视觉回退转成文字描述，这里直接拿到的就是文本。
 */
export function emitPetAssistantStart(userMessage?: string): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:assistant-start', { userMessage: userMessage ?? '' });
    } catch { /* */ }
  })();
}

/** 桌宠气泡：流式更新（throttled 在 runtime 调用方 ~150ms 一次） */
export function emitPetAssistantStream(content: string): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:assistant-stream', { content });
    } catch { /* */ }
  })();
}

/** 桌宠气泡：流式结束，显示最终内容（自动消失计时器在桌宠端启动） */
/** celebrate=true → 任务真干过活且正常完成，桌宠放一次庆祝一次性动画（如罗哥的 siuuu）。 */
export function emitPetAssistantDone(content: string, celebrate = false): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:assistant-done', { content, celebrate });
    } catch { /* */ }
  })();
}

// ============ v0.5.1-L: 桌宠 × workflow 联动（达客独有） ============

/**
 * Workflow 启动：桌宠切到 tool-thinking 状态 + 显示"跑 /wf-<name>" 气泡。
 * pet.html 看到 wf-start 后 5 秒内的 wf-progress 都按 work 状态保持。
 */
export function emitPetWorkflowStart(name: string, input?: string): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:wf-start', { name, input: input?.slice(0, 80) });
    } catch { /* */ }
  })();
}

/**
 * Workflow 进度：每次 spawnAgent / checkpoint 触发，桌宠头顶冒泡 "+1 agent" 或 "✓ checkpoint name"。
 * pet 端节流 250ms 防多 spawn 闪烁。
 */
export function emitPetWorkflowProgress(payload: { agentCount: number; level: string; message: string }): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:wf-progress', payload);
    } catch { /* */ }
  })();
}

/**
 * Workflow 完成：桌宠 feedback-good 庆祝一次，气泡显示 "/wf-name 完成 (Xms, N agent)"。
 */
export function emitPetWorkflowDone(name: string, durationMs: number, agentCount: number): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:wf-done', { name, durationMs, agentCount });
    } catch { /* */ }
  })();
}

/**
 * Workflow 错误：桌宠 aborted 状态，气泡显示错误 head 80 字。
 */
export function emitPetWorkflowError(name: string, error: string): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:wf-error', { name, error: error.slice(0, 80) });
    } catch { /* */ }
  })();
}

// ============ v0.5.1-Q: 桌宠深度集成（覆盖 schedule / hook / bg） ============

/**
 * Schedule 触发时：桌宠头顶冒 "⏰ schedule X 触发" 气泡。
 * promptHead = schedule.prompt 的前 60 字（让 user 一眼知道触发了啥）。
 */
export function emitPetScheduleFiring(scheduleId: string, employeeName: string, promptHead: string): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:schedule-fired', {
        scheduleId,
        employeeName,
        promptHead: promptHead.slice(0, 60),
      });
    } catch { /* */ }
  })();
}

/**
 * Hook 拒绝工具调用时（PreToolUse continue:false）：桌宠 sad 一下 + 气泡 "🚫 X tool denied"。
 */
export function emitPetHookDenied(toolName: string, reason: string): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:hook-denied', { toolName, reason: reason.slice(0, 80) });
    } catch { /* */ }
  })();
}

/**
 * 后台任务完成时（bg bash / bg subagent）：桌宠头顶 "✓ bg X 完成" 气泡。
 * kind: 'bash' / 'subagent'；summary 前 60 字。
 */
export function emitPetBgTaskDone(kind: 'bash' | 'subagent', taskId: string, summary: string): void {
  void (async () => {
    const emit = await getEmitFn();
    if (!emit) return;
    try {
      await emit('pet:bg-done', { kind, taskId, summary: summary.slice(0, 60) });
    } catch { /* */ }
  })();
}

/**
 * 工具名 → pet 状态的映射。
 * computer_use 工具用专门动作；其他思考型工具统一 tool-thinking。
 */
export function petStateForTool(toolName: string): RuntimeStateForPet {
  switch (toolName) {
    case 'mouse_click':
    case 'mouse_drag':
    case 'mouse_move':
    case 'mouse_scroll':
    case 'focus_window':
      return 'tool-clicking';
    case 'keyboard_type':
    case 'keyboard_press':
      return 'tool-typing';
    case 'screen_capture':
    case 'screen_describe':
    case 'list_windows':
    case 'get_active_window':
      return 'tool-screen';
    default:
      return 'tool-thinking';
  }
}
