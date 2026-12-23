/**
 * 达巴扎（DaBazaar）API 客户端。
 *
 * 部署约定：生产 API 在 https://dairadar.cn/dabazaar/api/v1/。
 * 客户端跑在 Tauri webview 里，用 safeFetch 走 Rust reqwest 绕过 CORS。
 */

import type { Scene } from '../types';
import { safeFetch } from '../safe-fetch';

export const HUB_API_BASE = 'https://dairadar.cn/dabazaar/api/v1';

export interface HubRoleSummary {
  slug: string;
  name: string;
  tagline: string;
  category: string;
  tags: string[];
  capabilities: string[];
  author: { name: string; link?: string };
  is_official: boolean;
  downloads: number;
  rating: number | null;
  updated_at: number;
}

export interface HubRoleDetail extends HubRoleSummary {
  description: string | null;
  /** 完整 Scene object（已经 JSON.parse 过） */
  content: Scene | null;
  content_hash: string | null;
  approved_at: number | null;
}

export interface HubSearchParams {
  q?: string;
  category?: string;
  sort?: 'hot' | 'new' | 'top_rated';
  is_official?: boolean;
  cursor?: number;
  limit?: number;
}

export interface HubSearchResult {
  items: HubRoleSummary[];
  nextCursor: number | null;
}

async function hubFetch(pathWithQuery: string): Promise<Response> {
  const doFetch = await safeFetch();
  return doFetch(`${HUB_API_BASE}${pathWithQuery}`, {
    headers: { Accept: 'application/json' },
  });
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const pairs: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '') continue;
    pairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return pairs.length ? `?${pairs.join('&')}` : '';
}

export async function searchRoles(params: HubSearchParams = {}): Promise<HubSearchResult> {
  const res = await hubFetch(`/roles${qs({
    q: params.q,
    category: params.category,
    sort: params.sort,
    is_official: params.is_official ? 1 : undefined,
    cursor: params.cursor,
    limit: params.limit,
  })}`);
  if (!res.ok) throw new Error(`列表查询失败 (${res.status})`);
  return res.json();
}

export async function fetchRoleDetail(slug: string): Promise<HubRoleDetail> {
  const res = await hubFetch(`/roles/${encodeURIComponent(slug)}`);
  if (res.status === 404) throw new Error('这个角色不在达巴扎上了（可能已被作者下架）');
  if (!res.ok) throw new Error(`详情查询失败 (${res.status})`);
  return res.json();
}

/**
 * 按任意 hub JSON URL 下载角色详情。URL 必须已经通过 deeplink 白名单校验。
 * 返回原始服务端 JSON payload（含 content 字段 = 完整 Scene）。
 */
export async function downloadRoleJson(roleUrl: string): Promise<HubRoleDetail> {
  const doFetch = await safeFetch();
  const res = await doFetch(roleUrl, { headers: { Accept: 'application/json' } });
  if (res.status === 404) throw new Error('这个角色不在达巴扎上了');
  if (!res.ok) throw new Error(`下载失败 (${res.status})`);
  return res.json();
}

/**
 * 异步报告下载（不 block install 流程）。设备级去重 unique count。
 * 失败完全忽略，作者 slug 被删或网络挂都不影响本地安装。
 */
export async function pingDownload(slug: string, deviceId: string): Promise<void> {
  try {
    const doFetch = await safeFetch();
    await doFetch(`${HUB_API_BASE}/roles/${encodeURIComponent(slug)}/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: deviceId }),
    });
  } catch { /* fire-and-forget */ }
}

export async function pingHub(): Promise<boolean> {
  try {
    const doFetch = await safeFetch();
    const res = await doFetch(`${HUB_API_BASE}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}
