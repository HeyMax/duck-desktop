/**
 * 达巴扎（DaBazaar）deeplink 处理
 *
 * scheme: duck://install-role?url=<absolute-https-url-to-hub-role-json>&slug=<slug>
 *
 * 流程：
 *   1. 解析 duck:// URL
 *   2. URL 白名单校验（只接受官方达巴扎 API / 官方 *.json）
 *   3. 白名单通过 → 通过 install-bus 通知 React 组件弹确认框
 *   4. 白名单外 → 安静忽略（不给攻击者白名单 oracle）
 *
 * 安全设计见 ~/dabazaar/docs/14-duck-integration.md 的 "E. deeplink 安全"。
 */

import { emitInstallRequest } from './install-bus';

export type DuckDeeplinkKind = 'install-role';

export interface DuckDeeplink {
  kind: DuckDeeplinkKind;
  /** role JSON 的 https URL（已通过白名单校验） */
  roleUrl: string;
  /** 可选 slug，做快捷标识 */
  slug?: string;
}

/**
 * 白名单：只接受生产部署 dairadar.cn/dabazaar/ 下的 API 路径。
 * 未来迁子域 hub.dairadar.cn 后这里加新条目；不移除旧条目以防老链接失效。
 */
const HUB_URL_ALLOWLIST = [
  /^https:\/\/dairadar\.cn\/dabazaar\/api\/v1\/roles\/[a-z0-9-]+$/,
  /^https:\/\/dairadar\.cn\/dabazaar\/api\/v1\/roles\/[a-z0-9-]+\/download$/,
  /^https:\/\/hub\.dairadar\.cn\/api\/v1\/roles\/[a-z0-9-]+\/?$/,
  /^https:\/\/hub\.dairadar\.cn\/api\/v1\/roles\/[a-z0-9-]+\/download$/,
];

function isAllowedHubUrl(url: string): boolean {
  return HUB_URL_ALLOWLIST.some((re) => re.test(url));
}

/**
 * 解析 duck:// URL。任何解析失败都返回 null——调用方安静拒绝。
 */
export function parseDuckDeeplink(raw: string): DuckDeeplink | null {
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return null; }

  if (parsed.protocol !== 'duck:') return null;

  const kind = parsed.host;
  if (kind !== 'install-role') return null;

  const roleUrl = parsed.searchParams.get('url');
  if (!roleUrl || !isAllowedHubUrl(roleUrl)) return null;

  const slug = parsed.searchParams.get('slug') || undefined;
  return { kind: 'install-role', roleUrl, slug };
}

/**
 * 处理 duck:// URL：解析 → 白名单校验 → 通过 install-bus 派发。
 * 返回 true 表示已分发（合法 deeplink），false 表示忽略（非法 / unrecognized）。
 */
export function handleDeeplink(raw: string): boolean {
  const link = parseDuckDeeplink(raw);
  if (!link) return false;
  emitInstallRequest({ roleUrl: link.roleUrl, slug: link.slug });
  return true;
}

/** 测试/调试用导出 */
export const __internal = { isAllowedHubUrl, HUB_URL_ALLOWLIST };
