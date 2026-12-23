/**
 * 发布草稿构造器：从 Scene + 当前账号生成 draft hub meta，被 Launcher / Dialog 共用。
 */

import type { Scene, HubMeta } from '../types';
import { getCurrentAccount } from '../auth';

export function genHubId(): string {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

export const SLUG_MAX_LEN = 40;

export function slugifyRoleName(name: string): string {
  const latin = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (latin && latin.length >= 3) return latin.slice(0, SLUG_MAX_LEN);
  return `role-${Date.now().toString(36)}`;
}

/**
 * 根据现有 scene 和登录账号构造初始 draft。已有 hub 字段优先保留，
 * 缺失字段用账号信息或合理默认值兜底。
 */
export function buildInitialHub(role: Scene): Partial<HubMeta> {
  const account = getCurrentAccount();
  const existing: Partial<HubMeta> = role.hub || {};
  return {
    id: existing.id || genHubId(),
    slug: existing.slug || slugifyRoleName(role.name),
    version: existing.version || '1.0.0',
    tagline: existing.tagline || '',
    description: existing.description || (role.description && role.description.length >= 50 ? role.description : ''),
    category: existing.category || 'workflow',
    tags: existing.tags || [],
    capabilities: existing.capabilities || (['', '', ''] as unknown as [string, string, string]),
    author: existing.author || { name: account?.name || '', email: account?.email },
    authorNote: existing.authorNote || '',
    installedAt: existing.installedAt || new Date().toISOString(),
  };
}

/**
 * 已有完整 hub 元数据（来自达巴扎装回或上次发布）的角色，跳过 LLM 生成。
 */
export function hasCompleteHubMeta(role: Scene): boolean {
  const h = role.hub;
  return !!(h?.tagline && h.capabilities?.length === 3 && h.description);
}
