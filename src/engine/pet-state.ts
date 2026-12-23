import { storageBackend } from './storage';
import type { PetState, Scene } from './types';

const PET_STATE_PATH = '.duck/pet-state.json';

export const DEFAULT_PET_STATE: PetState = {
  enabled: false,
  sizeScale: 1.0,
  position: { x: -1, y: -1 },
  currentEmployeeId: null,
  currentPetId: 'rubber-duck-2-0',
  muted: false,
};

/** v0.2.0 出厂时 yellow-duckling/cool-fox/legal-owl 是几何 fallback；
 *  正式 ship 改用 awesome-codex-pets MIT 资产，老 id 标 deprecated 走迁移 */
const DEPRECATED_BUILTIN_PET_IDS: Record<string, string> = {
  'yellow-duckling': 'rubber-duck-2-0',
  'cool-fox': 'terminal-ghost',
  'legal-owl': 'review-owl',
  'liangzi': 'rubber-duck-2-0',
  'cr7': 'rubber-duck-2-0',
};

export async function loadPetState(): Promise<PetState> {
  const content = await storageBackend.readFile(PET_STATE_PATH);
  if (!content) return { ...DEFAULT_PET_STATE };
  try {
    const parsed = JSON.parse(content) as Partial<PetState>;
    let currentPetId = parsed.currentPetId ?? DEFAULT_PET_STATE.currentPetId;
    // 迁移：老 builtin pet id → 新对应资产
    if (typeof currentPetId === 'string' && DEPRECATED_BUILTIN_PET_IDS[currentPetId]) {
      currentPetId = DEPRECATED_BUILTIN_PET_IDS[currentPetId];
    }
    return {
      ...DEFAULT_PET_STATE,
      ...parsed,
      currentPetId,
      position: { ...DEFAULT_PET_STATE.position, ...(parsed.position ?? {}) },
    };
  } catch {
    return { ...DEFAULT_PET_STATE };
  }
}

export async function savePetState(state: PetState): Promise<void> {
  await storageBackend.writeFile(PET_STATE_PATH, JSON.stringify(state, null, 2));
}

/**
 * 计算桌宠初始位置 —— 默认右下角离屏幕边 24px。
 * 在 PetState.position = { -1, -1 } 时调用。
 */
export function defaultPetPosition(
  screenWidth: number,
  screenHeight: number,
  petWidth = 192,
  petHeight = 208,
  margin = 24,
): { x: number; y: number } {
  return {
    x: Math.max(0, screenWidth - petWidth - margin),
    y: Math.max(0, screenHeight - petHeight - margin),
  };
}

/**
 * 把目标 position clamp 到 (0..screen-petSize) 范围内，
 * 防止多屏配置变化后桌宠跑屏外。
 */
export function clampPosition(
  pos: { x: number; y: number },
  screenWidth: number,
  screenHeight: number,
  petWidth = 192,
  petHeight = 208,
): { x: number; y: number } {
  return {
    x: Math.min(Math.max(0, pos.x), Math.max(0, screenWidth - petWidth)),
    y: Math.min(Math.max(0, pos.y), Math.max(0, screenHeight - petHeight)),
  };
}

/**
 * 切换桌宠窗显隐 + always-on-top 约束。
 * Tauri 不可用（vite dev 浏览器模式 / 单元测试）下静默跳过，不抛错。
 *
 * 调用时机：
 * - App 启动时根据 PetState.enabled 同步一次
 * - Settings PetTab toggle 切换时
 * - Onboarding "先试一下" 触发时
 */
export async function applyPetWindow(enabled: boolean): Promise<void> {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (!isTauri) return;
  try {
    const { getAllWebviewWindows } = await import('@tauri-apps/api/webviewWindow');
    const wins = await getAllWebviewWindows();
    const pet = wins.find((w) => w.label === 'pet');
    if (!pet) return;
    if (enabled) {
      await pet.show();
      await pet.setAlwaysOnTop(true);
    } else {
      await pet.hide();
    }
  } catch (err) {
    console.warn('[pet] window toggle failed', err);
  }
}

/**
 * 决策：切员工时桌宠该不该跟着变形象？
 *
 * 规则：
 *  - 用户已 pin（petPinnedByUser）→ 永远不动
 *  - role 没声明 defaultPetId → 不动（不知道该变啥）
 *  - 现在就是 role.defaultPetId → 不动（无变化）
 *  - 否则 → 改成 role.defaultPetId
 *
 * 抽出成纯函数方便测；副作用（save + reload）由调用方做。
 */
export function pickPetForRole(
  state: Pick<PetState, 'currentPetId' | 'petPinnedByUser'>,
  role: Pick<Scene, 'defaultPetId'> | null | undefined,
): { nextPetId: string; changed: boolean } {
  if (state.petPinnedByUser) {
    return { nextPetId: state.currentPetId, changed: false };
  }
  const target = role?.defaultPetId;
  if (!target || target === state.currentPetId) {
    return { nextPetId: state.currentPetId, changed: false };
  }
  return { nextPetId: target, changed: true };
}

/**
 * 屏幕边吸附：拖到 < threshold 时磁吸到该边。
 *
 * **重要**：所有参数必须是同一单位（全部物理像素 OR 全部 CSS 像素）。
 * Tauri `outerPosition()` 返回物理像素；`window.screen.availWidth` 返回 CSS 像素。
 * 调用方必须把两者统一（一般用物理像素，避免 Retina 屏单位错算）。
 *
 * 返回吸附后的位置 + 是否真的发生了吸附。
 */
export function snapToEdge(
  pos: { x: number; y: number },
  screenWidth: number,
  screenHeight: number,
  petWidth = 192,
  petHeight = 208,
  threshold = 80,
  margin = 8,
): { x: number; y: number; snapped: boolean } {
  let { x, y } = pos;
  let snapped = false;
  if (x < threshold) {
    x = margin;
    snapped = true;
  } else if (screenWidth - (x + petWidth) < threshold) {
    x = screenWidth - petWidth - margin;
    snapped = true;
  }
  if (y < threshold) {
    y = margin;
    snapped = true;
  } else if (screenHeight - (y + petHeight) < threshold) {
    y = screenHeight - petHeight - margin;
    snapped = true;
  }
  return { x, y, snapped };
}
