/**
 * 达巴扎角色安装：把服务端返回的 content（Scene object）落盘成本地 Scene。
 *
 * 铁律对照：
 *   - 不动 loadScenes 兜底逻辑（直接调 saveScene，用现有 mergeScene 路径）
 *   - 不改 Scene 接口（server 返回的 Scene 已经是合法形状）
 *   - installedAt 写当前时间（仅 hub 字段里的值，不影响 Scene.updatedAt 语义）
 *
 * 冲突处理：
 *   - 同 Scene.id 已存在 → 生成新 id（`${原 id}-${timestamp}` 形式），避免覆盖已有
 *   - 调用方可通过 options.overwrite 强制覆盖
 */

import type { Scene } from '../types';
import { loadScenes, saveScene, mergeScene } from '../storage';
import { pingDownload } from './api';

/**
 * 本地是否已经装过这个达巴扎角色。匹配规则：
 *   - Scene.id 完全相同（同源安装），或
 *   - hub.slug 相同（角色市场同一发布物的不同版本/记忆）
 * 设计原则：达巴扎一个 slug 就是一个角色模板，本地不允许装两份。
 * 想用同一角色做不同事 → 去角色库给它派多个员工。
 */
export async function findInstalledByContent(content: Scene): Promise<Scene | null> {
  const existing = await loadScenes();
  return existing.find(s =>
    s.id === content.id ||
    (!!content.hub?.slug && s.hub?.slug === content.hub.slug),
  ) || null;
}

export interface InstallOptions {
  /** true = 允许覆盖同 id 的本地 Scene。默认 false（自动起新 id）。 */
  overwrite?: boolean;
}

export interface InstallResult {
  scene: Scene;
  /** true = 本次安装是新增角色；false = 覆盖已有（只在 overwrite 场景可能）。 */
  isNew: boolean;
}

const DEVICE_ID_KEY = 'duck:dabazaar-device-id';

function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

/**
 * 给服务端 content 决定一个合法的本地 Scene.id：
 *   - 若本地没同 id，直接用原 id
 *   - 若有且 overwrite=true，用原 id 覆盖
 *   - 若有但 overwrite=false，append `-${Date.now().toString(36)}` 避免覆盖
 */
async function resolveLocalId(
  desiredId: string,
  overwrite: boolean,
): Promise<{ id: string; isNew: boolean }> {
  const existing = await loadScenes();
  const taken = existing.some(s => s.id === desiredId);
  if (!taken) return { id: desiredId, isNew: true };
  if (overwrite) return { id: desiredId, isNew: false };
  return { id: `${desiredId}-${Date.now().toString(36)}`, isNew: true };
}

/**
 * 装角色到本地 scenes/<id>.json。
 * 调用方负责 UI 层的确认（不要在这里弹任何对话框，UI 层已经 confirm 过了才调）。
 */
export async function installSceneFromHub(
  hubContent: Scene,
  options: InstallOptions = {},
): Promise<InstallResult> {
  if (!hubContent || typeof hubContent !== 'object') {
    throw new Error('下载到的角色数据格式不对');
  }
  if (!hubContent.hub?.slug) {
    throw new Error('角色缺少 hub 元数据，无法确认来源');
  }

  const { id, isNew } = await resolveLocalId(hubContent.id || hubContent.hub.slug, options.overwrite ?? false);

  const scene = mergeScene({
    ...hubContent,
    id,
    hub: {
      ...hubContent.hub,
      installedAt: new Date().toISOString(),
    },
  });

  await saveScene(scene);

  pingDownload(hubContent.hub.slug, getDeviceId());

  return { scene, isNew };
}
