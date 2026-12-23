/**
 * Codex pet 包 (.zip) 导入 —— 用 fflate 纯 JS 解压。
 *
 * 期待 zip 内布局（与 Codex 一致）：
 *   pet.json
 *   spritesheet.{png,webp}
 *
 * 或带子目录：
 *   <name>/pet.json
 *   <name>/spritesheet.{png,webp}
 *
 * 解压 → 校验 manifest + atlas 尺寸 → 调 installUserPet 落盘。
 */

import { unzipSync } from 'fflate';
import { validatePetManifest, validateAtlasDimensions, installUserPet } from './pet-import';
import type { PetManifest } from './types';

export interface ImportResult {
  ok: boolean;
  petId?: string;
  displayName?: string;
  reason?: string;
}

export interface ParsedPetZip {
  manifest: PetManifest;
  atlasBytes: Uint8Array;
}

/**
 * 仅解压 + 校验，不落盘。可以在没 Tauri fs 的环境（单元测试）跑。
 */
export function parseCodexPetZip(
  zipBytes: Uint8Array,
): { ok: true; data: ParsedPetZip } | { ok: false; reason: string } {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zipBytes);
  } catch (err) {
    return { ok: false, reason: `zip 解压失败：${(err as Error).message}` };
  }

  // 找 pet.json：支持根目录 or 单层子目录
  const manifestPath = Object.keys(entries).find(
    (p) => p === 'pet.json' || /^[^/]+\/pet\.json$/.test(p),
  );
  if (!manifestPath) {
    return { ok: false, reason: 'zip 里找不到 pet.json' };
  }

  const prefix = manifestPath.includes('/')
    ? manifestPath.slice(0, manifestPath.lastIndexOf('/') + 1)
    : '';

  let manifest: PetManifest;
  try {
    const raw = new TextDecoder().decode(entries[manifestPath]);
    const parsed = JSON.parse(raw);
    if (!validatePetManifest(parsed)) {
      return { ok: false, reason: 'pet.json 格式不符合 Codex 规范（缺必填字段或 id 含非法字符）' };
    }
    manifest = parsed;
  } catch (err) {
    return { ok: false, reason: `pet.json 解析失败：${(err as Error).message}` };
  }

  // 找 atlas
  const atlasRel = manifest.spritesheetPath;
  const atlasFullPath = prefix + atlasRel;
  const atlasBytes = entries[atlasFullPath];
  if (!atlasBytes) {
    return { ok: false, reason: `zip 里找不到 atlas 文件：${atlasRel}` };
  }

  const dim = validateAtlasDimensions(atlasBytes.slice(0, 64));
  if (!dim.ok) {
    return { ok: false, reason: `atlas 尺寸校验失败：${dim.reason}` };
  }

  return { ok: true, data: { manifest, atlasBytes } };
}

/**
 * 完整流程：解压 + 校验 + 落盘。需要真 fs（Tauri 或浏览器 localStorage）。
 */
export async function importCodexPetZip(zipBytes: Uint8Array): Promise<ImportResult> {
  const parsed = parseCodexPetZip(zipBytes);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const { manifest, atlasBytes } = parsed.data;
  try {
    await installUserPet(manifest.id, manifest, atlasBytes);
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
  return {
    ok: true,
    petId: manifest.id,
    displayName: manifest.displayName,
  };
}
