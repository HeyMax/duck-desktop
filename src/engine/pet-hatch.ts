/**
 * Hatch skill —— 用 image gen 给桌宠生成自定义形象。
 *
 * v0.2.0 范围：
 *  - 走 OpenAI Images API 兼容协议（任何代理 / 自家服务都可）
 *  - 单次生成 1 张 character 图（不是 9 帧动画——成本和质量考虑）
 *  - Rust 端 cu_compose_pet_atlas 把单图复制到 9 行做简易动画
 *  - 落盘到 .../duck/pets/<id>/{pet.json, spritesheet.png}
 *
 * 后续 v0.2.x 可升级到真正 9-frame keyframe 生成。
 */

import { safeFetch as getFetch } from './safe-fetch';
import type { DuckSettings } from './types';

export interface HatchInput {
  /** pet 显示名 */
  name: string;
  /** pet id（slug，会被校验）*/
  id: string;
  /** 一句话描述，会被注入到 image gen prompt */
  description: string;
  /** 可选参考图 base64 data URL（暂未用）*/
  referenceImageDataUrl?: string;
}

export interface HatchResult {
  ok: boolean;
  petId?: string;
  installedPath?: string;
  reason?: string;
}

const DEFAULT_PROMPT_TEMPLATE = `pixel-art chibi character, full body, transparent background, simple expressive face, thick 1-2px dark outline, limited palette, flat cel shading, centered, no shadow, no decoration outside the character.

Character description: {{desc}}

Output: a single PNG with transparent background. The character should be facing the viewer, in a calm idle pose. No text, no border, no logo.`;

/**
 * 调用 image gen API（OpenAI Images 兼容协议）
 * 端点：POST {baseUrl}/images/generations
 */
async function callImageGen(
  cfg: NonNullable<DuckSettings['imageGen']>,
  prompt: string,
): Promise<{ ok: true; dataUrl: string } | { ok: false; reason: string }> {
  if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) {
    return { ok: false, reason: 'image gen 未配置（baseUrl / apiKey / model 缺一不可）' };
  }
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/images/generations';
  let resp: Response;
  try {
    const fetch = await getFetch();
    resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        prompt,
        n: 1,
        size: '1024x1024',
        response_format: 'b64_json',
      }),
    });
  } catch (err) {
    return { ok: false, reason: `网络错误：${(err as Error).message}` };
  }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    return { ok: false, reason: `image gen API ${resp.status}: ${txt.slice(0, 300)}` };
  }
  let json: { data?: Array<{ b64_json?: string; url?: string }> };
  try {
    json = await resp.json() as typeof json;
  } catch (err) {
    return { ok: false, reason: `解析响应失败：${(err as Error).message}` };
  }
  const item = json.data?.[0];
  if (!item) {
    return { ok: false, reason: 'image gen 返回空 data 数组' };
  }
  if (item.b64_json) {
    return { ok: true, dataUrl: `data:image/png;base64,${item.b64_json}` };
  }
  if (item.url) {
    // 部分代理只返回 url；下载并转 base64
    try {
      const fetch = await getFetch();
      const r = await fetch(item.url);
      if (!r.ok) return { ok: false, reason: `下载图片失败：HTTP ${r.status}` };
      const buf = await r.arrayBuffer();
      const b64 = btoaArrayBuffer(buf);
      return { ok: true, dataUrl: `data:image/png;base64,${b64}` };
    } catch (err) {
      return { ok: false, reason: `下载图片失败：${(err as Error).message}` };
    }
  }
  return { ok: false, reason: '响应里既无 b64_json 也无 url' };
}

function btoaArrayBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

/** id 合法性：只允许字母数字 - _，长度 2-32 */
function validatePetId(id: string): string | null {
  if (!/^[a-z0-9_-]{2,32}$/.test(id)) {
    return 'id 只允许小写字母 / 数字 / - / _，长度 2-32';
  }
  return null;
}

/**
 * 直接用一张本地角色图（PNG/WebP/JPEG dataURL）拼成 atlas + 落盘。
 * 跳过 image gen API，给"我已经从外部 AI / 画师 / 网络拿到一张角色图"的场景用。
 *
 * 缩放规则跟 hatchPet 一致 —— Rust cu_compose_pet_atlas 把单图缩到 192×208 cell，
 * 复制到 9 行做简易动画（idle/run/wave/jump/fail/wait/run-l/run-r/review）。
 *
 * 输入图任意尺寸都可（建议 1024×1024 透明背景 PNG），Rust 端自动缩放保持宽高比。
 */
export async function installPetFromLocalImage(
  input: HatchInput & { characterDataUrl: string },
): Promise<HatchResult> {
  if (!input.name.trim()) return { ok: false, reason: '请填 pet 名字' };
  const idErr = validatePetId(input.id);
  if (idErr) return { ok: false, reason: idErr };
  if (!input.characterDataUrl?.startsWith('data:')) {
    return { ok: false, reason: '角色图 dataURL 格式错误' };
  }
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return { ok: false, reason: '不在 Tauri 环境，atlas 拼合不可用' };
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke<{
      width: number;
      height: number;
      atlasDataUrl: string;
      installedPath?: string;
    }>('cu_compose_pet_atlas', {
      args: {
        characterDataUrl: input.characterDataUrl,
        petId: input.id,
        displayName: input.name,
        description: input.description || '',
      },
    });
    return { ok: true, petId: input.id, installedPath: result.installedPath };
  } catch (err) {
    return { ok: false, reason: `atlas 拼合失败：${(err as { message?: string }).message || String(err)}` };
  }
}

/**
 * Hatch 主流程：image gen → atlas compose → install
 */
export async function hatchPet(
  input: HatchInput,
  settings: DuckSettings,
  onProgress?: (stage: string) => void,
): Promise<HatchResult> {
  if (!input.name.trim()) return { ok: false, reason: '请填 pet 名字' };
  if (!input.description.trim()) return { ok: false, reason: '请填一句话描述' };
  const idErr = validatePetId(input.id);
  if (idErr) return { ok: false, reason: idErr };
  if (!settings.imageGen) return { ok: false, reason: '未配置 image gen，请先去设置里填 image gen 端点 + key' };

  onProgress?.('正在生成形象…');
  const prompt = DEFAULT_PROMPT_TEMPLATE.replace('{{desc}}', input.description.trim());
  const gen = await callImageGen(settings.imageGen, prompt);
  if (!gen.ok) return { ok: false, reason: gen.reason };

  onProgress?.('拼合 atlas…');
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return { ok: false, reason: '不在 Tauri 环境，atlas 拼合不可用' };
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke<{
      width: number;
      height: number;
      atlasDataUrl: string;
      installedPath?: string;
    }>('cu_compose_pet_atlas', {
      args: {
        characterDataUrl: gen.dataUrl,
        petId: input.id,
        displayName: input.name,
        description: input.description,
      },
    });
    onProgress?.('完成');
    return { ok: true, petId: input.id, installedPath: result.installedPath };
  } catch (err) {
    return { ok: false, reason: `atlas 拼合失败：${(err as { message?: string }).message || String(err)}` };
  }
}
