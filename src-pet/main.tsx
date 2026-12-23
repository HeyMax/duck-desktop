import React from 'react';
import ReactDOM from 'react-dom/client';
import { PetWindow } from './PetWindow';

/**
 * 桌宠窗入口 —— 独立 vite chunk，不加载主窗 React 树。
 *
 * 资产路径：
 *  - bundled (出厂 3 只 pet)：/pets/<id>/spritesheet.png
 *  - user-installed (Hatch 产出 / Codex import)：asset://...duck/pets/<id>/...
 *
 * 当前 pet id 由 pet-state.currentPetId 决定；初始用 yellow-duckling 兜底。
 */

const root = document.getElementById('pet-root');
if (root) {
  // 从主窗读 pet-state 之后再渲染，避免初始闪烁
  bootstrap(root);
}

async function bootstrap(rootEl: HTMLElement) {
  let petId = 'rubber-duck-2-0';
  let scale = 1.0;
  try {
    const { loadPetState } = await import('../src/engine/pet-state');
    const state = await loadPetState();
    petId = state.currentPetId || petId;
    scale = state.sizeScale ?? 1.0;
  } catch {
    /* fallback to defaults */
  }

  // 资产路径：每个 pet 用自己 pet.json 里的 spritesheetPath
  // （awesome-codex-pets 是 webp、liangzi 是 png、Hatch 产出也是 png）
  // 之前硬编码 .webp 导致选 liangzi 时 404 → 桌宠空白。
  let atlasUrl = `/pets/${petId}/spritesheet.webp`;
  try {
    const manifestResp = await fetch(`/pets/${petId}/pet.json`);
    if (manifestResp.ok) {
      const manifest = await manifestResp.json();
      if (typeof manifest.spritesheetPath === 'string' && manifest.spritesheetPath) {
        atlasUrl = `/pets/${petId}/${manifest.spritesheetPath}`;
      }
    }
  } catch {
    /* manifest 读不到就用默认 webp 兜底 */
  }

  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <PetWindow atlasUrl={atlasUrl} scale={scale} />
    </React.StrictMode>,
  );
}
