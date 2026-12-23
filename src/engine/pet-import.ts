/**
 * Pet 资产导入 / 枚举 helper —— Codex pet 格式的核心读写。
 *
 * 这一层故意做得简单：
 *  - 不直接处理 ZIP（v0.2.x 上 UI 时再加 fflate / zip.js 等纯 JS 实现）
 *  - 只负责 manifest 校验 + 已装 pet 枚举 + 内置 / 用户两类合并
 *
 * 文件布局：
 *   bundled (出厂 3 只)：public/pets/<id>/{pet.json, spritesheet.webp}
 *   user-installed (Hatch / 导入)：<appdata>/duck/pets/<id>/{pet.json, spritesheet.png}
 *
 * Codex contract: https://github.com/openai/skills/blob/main/skills/.curated/hatch-pet/references/codex-pet-contract.md
 */

import { storageBackend } from './storage';
import type { PetManifest } from './types';

const USER_PETS_DIR = '.duck/pets';

const isTauri =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/**
 * 把 .duck/pets/<id>/<spritesheetPath> 转成 webview 能加载的 URL。
 * Tauri 后端走 convertFileSrc → asset://（需要 tauri.conf assetProtocol scope 配过）。
 * 浏览器 dev 模式没办法加载用户 pet（asset 协议不存在），返回空串让上层 hide 缩略图。
 */
async function resolveUserAtlasUrl(id: string, spritesheetPath: string): Promise<string> {
  if (!isTauri) return '';
  try {
    const { appDataDir, join } = await import('@tauri-apps/api/path');
    const { convertFileSrc } = await import('@tauri-apps/api/core');
    // storage-tauri.ts 把 `.duck/` 前缀转为 `duck/` 落盘
    const full = await join(await appDataDir(), 'duck', 'pets', id, spritesheetPath);
    return convertFileSrc(full);
  } catch {
    return '';
  }
}

/** Bundled MIT pets. Keep in sync with public/pets. */
export const BUILTIN_PET_IDS = ['rubber-duck-2-0', 'review-owl', 'terminal-ghost'] as const;
export type BuiltinPetId = typeof BUILTIN_PET_IDS[number];

export interface InstalledPet {
  manifest: PetManifest;
  /** 给 SpriteAnim 用的 atlas 加载 URL（bundled = `/pets/<id>/...`，user = asset:// 或 blob:）*/
  atlasUrl: string;
  /** 出厂 / 用户安装 */
  source: 'builtin' | 'user';
}

/**
 * 校验 pet.json manifest 是否符合 Codex contract。
 *
 * 必填 4 字段：id / displayName / description / spritesheetPath
 * 校验返回 true，否则返回 false（不抛错让调用方判断）。
 */
export function validatePetManifest(raw: unknown): raw is PetManifest {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || obj.id.trim().length === 0) return false;
  if (typeof obj.displayName !== 'string' || obj.displayName.trim().length === 0) return false;
  if (typeof obj.description !== 'string') return false;
  if (typeof obj.spritesheetPath !== 'string' || obj.spritesheetPath.trim().length === 0) return false;
  // id 不能含路径穿越字符
  if (/[\/\\.]/.test(obj.id) && obj.id !== obj.id.replace(/[\/\\]/g, '')) return false;
  if (obj.id.includes('..')) return false;
  return true;
}

/**
 * 校验 atlas PNG 文件 header 是否符合 Codex 规格（1536×1872）。
 * 只看 PNG/WebP magic + IHDR chunk dimension —— 不解码全图。
 */
export function validateAtlasDimensions(headerBytes: Uint8Array): { ok: boolean; width?: number; height?: number; format?: 'png' | 'webp'; reason?: string } {
  if (headerBytes.length < 24) return { ok: false, reason: 'header 太短' };
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  const isPng = headerBytes[0] === 0x89 && headerBytes[1] === 0x50 && headerBytes[2] === 0x4E && headerBytes[3] === 0x47;
  // WebP: RIFF .... WEBP
  const isWebp = headerBytes[0] === 0x52 && headerBytes[1] === 0x49 && headerBytes[2] === 0x46 && headerBytes[3] === 0x46
              && headerBytes[8] === 0x57 && headerBytes[9] === 0x45 && headerBytes[10] === 0x42 && headerBytes[11] === 0x50;
  if (!isPng && !isWebp) return { ok: false, reason: '不是 PNG / WebP 格式' };
  if (isPng) {
    // PNG IHDR 在 byte 16-23: width (4B BE) + height (4B BE)
    const dv = new DataView(headerBytes.buffer, headerBytes.byteOffset);
    const width = dv.getUint32(16, false);
    const height = dv.getUint32(20, false);
    if (width !== 1536 || height !== 1872) {
      return { ok: false, width, height, format: 'png', reason: `尺寸 ${width}×${height}，要求 1536×1872` };
    }
    return { ok: true, width, height, format: 'png' };
  }
  // WebP 尺寸校验更复杂（VP8/VP8L/VP8X 三种 codec），这里只校 magic
  return { ok: true, format: 'webp' };
}

/**
 * 列出所有已安装的 pet（出厂 + 用户）。
 * 出厂 pet 总是出现（即使用户 .duck/pets/ 是空的）。
 * 重名时用户版优先（用户可以 override 同 id 的出厂 pet）。
 */
export async function listInstalledPets(): Promise<InstalledPet[]> {
  const result: InstalledPet[] = [];
  const seenIds = new Set<string>();

  // 1. 用户安装的优先：扫 .duck/pets/ 下的子目录，每个目录一只 pet
  try {
    const subdirs = await storageBackend.listSubdirs(USER_PETS_DIR);
    for (const id of subdirs) {
      if (seenIds.has(id)) continue;
      const content = await storageBackend.readFile(`${USER_PETS_DIR}/${id}/pet.json`);
      if (!content) continue;
      try {
        const parsed = JSON.parse(content);
        if (!validatePetManifest(parsed)) continue;
        const atlasUrl = await resolveUserAtlasUrl(id, parsed.spritesheetPath);
        result.push({
          manifest: parsed,
          atlasUrl,
          source: 'user',
        });
        seenIds.add(id);
      } catch { /* 忽略 malformed manifest */ }
    }
  } catch {
    /* 用户目录不存在或读不了，OK */
  }

  // Bundled pets
  for (const id of BUILTIN_PET_IDS) {
    if (seenIds.has(id)) continue;
    const ext = 'webp';
    result.push({
      manifest: {
        id,
        displayName: id, // 真值在 public/pets/<id>/pet.json，UI 层会按需读
        description: '',
        spritesheetPath: `spritesheet.${ext}`,
        'duck:hatchedFrom': 'codex-import',
      },
      atlasUrl: `/pets/${id}/spritesheet.${ext}`,
      source: 'builtin',
    });
    seenIds.add(id);
  }

  return result;
}

/**
 * Uint8Array → base64，分块 apply 避免 V8 spread 实参上限（~65535）爆栈。
 * Codex atlas 是 1536×1872 PNG/WebP，几百 KB 起步，直接 spread 必挂。
 * 与 pet-hatch.ts:btoaArrayBuffer 同思路，独立导出供测试覆盖。
 */
export function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return btoa(bin);
}

/**
 * 把单个 pet 写到用户目录（Hatch 产出 / 导入用）。
 *
 * @param id 目录名 + manifest.id
 * @param manifest 完整 pet.json 内容
 * @param atlasBytes 原始 atlas 二进制（PNG / WebP）
 */
export async function installUserPet(
  id: string,
  manifest: PetManifest,
  atlasBytes: Uint8Array,
): Promise<void> {
  if (!validatePetManifest(manifest)) {
    throw new Error('pet.json manifest 校验失败');
  }
  if (manifest.id !== id) {
    throw new Error(`manifest.id (${manifest.id}) 与目录名 (${id}) 不一致`);
  }
  const dimCheck = validateAtlasDimensions(atlasBytes.slice(0, 64));
  if (!dimCheck.ok) {
    throw new Error(`atlas 尺寸校验失败：${dimCheck.reason}`);
  }
  const dir = `${USER_PETS_DIR}/${id}`;
  await storageBackend.writeFile(`${dir}/pet.json`, JSON.stringify(manifest, null, 2));
  // atlas 二进制直写（Tauri plugin-fs writeFile）。
  // 后续 listInstalledPets 通过 convertFileSrc 拿 asset:// URL 给 SpriteAnim。
  await storageBackend.writeBinaryFile(`${dir}/${manifest.spritesheetPath}`, atlasBytes);
}
