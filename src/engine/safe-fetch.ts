/**
 * 安全 fetch — 在 Tauri webview 中绕过 CORS 和 tauri:// scheme 问题
 *
 * Tauri webview 的 origin 是 tauri://localhost，直接用浏览器 fetch 会导致：
 * 1. 相对 URL 拼出 tauri:// 开头的地址 → "scheme tauri not supported"
 * 2. 外部 API 的 OPTIONS preflight 无 CORS 头 → "Load failed"
 *
 * 解法：Tauri 环境用 @tauri-apps/plugin-http 的 fetch（走 Rust reqwest），
 * 浏览器/vite dev 回退到原生 fetch。
 */

let cachedFetch: typeof fetch | null = null;

export async function safeFetch(): Promise<typeof fetch> {
  if (cachedFetch) return cachedFetch;
  const isTauri =
    typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (!isTauri) {
    cachedFetch = fetch;
    return cachedFetch;
  }
  try {
    const mod = await import('@tauri-apps/plugin-http');
    cachedFetch = mod.fetch as unknown as typeof fetch;
    return cachedFetch;
  } catch (err) {
    console.warn('[safe-fetch] plugin-http import failed, falling back to native fetch', err);
    cachedFetch = fetch;
    return cachedFetch;
  }
}
