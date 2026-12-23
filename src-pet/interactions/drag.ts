/**
 * 桌宠拖拽逻辑（屏幕级，不是窗口内）。
 *
 * Tauri 的 startDragging() 调用 OS 原生窗口拖拽——无延迟无抖动，
 * 但只能拖整窗，无法在拖拽时获取实时坐标做吸附预览。
 *
 * 折中方案：
 *  1. mousedown → 调 startDragging (OS 接管直到 mouseup)
 *  2. mouseup 后查询当前窗口位置
 *  3. 计算吸附目标，setPosition 平移过去
 *  4. 持久化到 pet-state.json
 */

import type { Window as TauriWindow } from '@tauri-apps/api/window';
import { snapToEdge } from '../../src/engine/pet-state';

// 拖拽时使用的物理像素 pet window 尺寸（与 tauri.conf.json width/height 对齐 × dpr）
const PET_PHYSICAL_W = 240;
const PET_PHYSICAL_H = 260;

export interface DragHandlers {
  onMouseDown: (e: React.MouseEvent) => void;
}

export function createDragHandlers(
  win: TauriWindow | null,
  onPositionChanged: (x: number, y: number, snapped: boolean) => void,
  getScreenSize: () => { width: number; height: number },
): DragHandlers {
  return {
    onMouseDown: async (e: React.MouseEvent) => {
      // 单击让 PetWindow 处理（toggle main window）。
      // 拖拽要求 button=0 + 按下后实际有移动；我们用一个简化模型：
      // 只要按下就 startDragging；OS 自己分辨 click vs drag（没移动距离不算 drag）。
      if (!win) return;
      if (e.button !== 0) return;
      try {
        await win.startDragging();
        // startDragging resolve 时 OS 拖拽已结束（mouseup）
        // outerPosition() = 物理像素；snapToEdge 也用物理像素
        const pos = await win.outerPosition();
        const dpr = window.devicePixelRatio || 1;
        const screen = getScreenSize(); // 已是物理像素（PetWindow.tsx 里 ×dpr 过了）
        const petW = Math.round(PET_PHYSICAL_W * dpr);
        const petH = Math.round(PET_PHYSICAL_H * dpr);
        const threshold = Math.round(80 * dpr);
        const margin = Math.round(8 * dpr);
        const snapped = snapToEdge(
          { x: pos.x, y: pos.y },
          screen.width,
          screen.height,
          petW,
          petH,
          threshold,
          margin,
        );
        if (snapped.snapped) {
          await win.setPosition(
            // setPosition with PhysicalPosition: 单位与 outerPosition 一致
            await makePhysicalPos(snapped.x, snapped.y),
          );
        }
        onPositionChanged(snapped.x, snapped.y, snapped.snapped);
      } catch (err) {
        console.warn('[pet drag] startDragging failed', err);
      }
    },
  };
}

async function makePhysicalPos(x: number, y: number) {
  const { PhysicalPosition } = await import('@tauri-apps/api/dpi');
  return new PhysicalPosition(x, y);
}
