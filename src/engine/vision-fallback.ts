/**
 * 视觉回退：让非 vision 主模型也能"看图"
 *
 * 原理：
 *   主模型不支持图片 → 调一个专门的 VL 模型（同一个 provider，同一把 key）
 *   把图片转写成文字描述 → 把文字注入主模型的 user message → 主模型像读
 *   一段文字一样处理图片内容
 *
 * 当前实现的 fallback：
 *   - MiniMax (Coding Plan): 走 /v1/coding_plan/vlm 端点
 *   - 其他 provider 暂不支持，未来按需扩展
 *
 * 输入图片必须是 base64 data URL（attachments.ts 已经做了压缩）。
 * 注意：MiniMax VLM 端点对 body size 敏感，**主流程压到 256x256 再调用**。
 */

import type { LLMConfig, Attachment } from './types';
import { safeFetch } from './safe-fetch';

export interface VisionFallbackResult {
  /** 自然语言描述 */
  description: string;
  /** 实际用的模型 / 端点描述（给 UI 显示用） */
  source: string;
}

/** 当前 LLM 是否有可用的 vision fallback */
export function hasVisionFallback(config: LLMConfig): boolean {
  if (config.provider !== 'minimax') return false;
  // sk-cp-* 是 Coding Plan key，专属 VLM endpoint
  // 普通 minimax key 也可以用相同 endpoint（如果 endpoint 对所有 plan 都开放）
  return !!(config.apiKey && config.apiKey.trim());
}

/**
 * 把一张图片转写成文字描述
 *
 * 内部会再压一次确保 ≤ 256x256，避免 endpoint 因为 body 过大 timeout
 */
export async function describeImageWithFallback(
  config: LLMConfig,
  attachment: Attachment,
  prompt: string = '请用 200 字以内详细描述这张图片：主要内容、文字（如有）、布局、颜色、明显的细节。',
): Promise<VisionFallbackResult> {
  if (config.provider !== 'minimax') {
    throw new Error(`${config.provider} 还没有视觉回退实现`);
  }
  if (attachment.kind !== 'image') {
    throw new Error('只能转写图片附件');
  }

  // 进一步压缩到 256x256 JPEG q=0.8（attachments.ts 默认压到 1600px，对 VLM 太大）
  const compressed = await downscaleImage(attachment.data, 256, 0.8);

  const baseUrl = (config.baseUrl || 'https://api.minimax.chat/v1').replace(/\/+$/, '');
  const url = `${baseUrl}/coding_plan/vlm`;

  const body = {
    prompt,
    image_url: compressed,
  };

  const doFetch = await safeFetch();
  const resp = await doFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`VLM 调用失败 HTTP ${resp.status}: ${text.slice(0, 200)}`);
  }

  const data = (await resp.json()) as {
    content?: string;
    base_resp?: { status_code: number; status_msg: string };
  };

  if (data.base_resp && data.base_resp.status_code !== 0) {
    throw new Error(`VLM 业务错误 ${data.base_resp.status_code}: ${data.base_resp.status_msg}`);
  }

  return {
    description: (data.content || '').trim() || '（图片无法识别）',
    source: 'MiniMax Coding Plan VLM',
  };
}

/**
 * 把一个 data URL 图片重新压缩到指定边长（取较长边）
 * 用 canvas，纯前端，无依赖
 */
async function downscaleImage(
  dataUrl: string,
  maxEdge: number,
  jpegQuality: number,
): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('图片解码失败'));
    el.src = dataUrl;
  });

  const longEdge = Math.max(img.naturalWidth, img.naturalHeight);
  const scale = Math.min(1, maxEdge / longEdge);
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 不可用');
  ctx.fillStyle = '#ffffff'; // 防 PNG 透明背景上 JPEG 乱
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', jpegQuality);
}
