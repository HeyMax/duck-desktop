/**
 * 达客自动更新服务 —— 包一层 @tauri-apps/plugin-updater
 *
 * 对外暴露：
 *   - checkForUpdate(): 主动检查，返回 { available, version, notes } | null
 *   - downloadAndInstall(onProgress): 下载 + 安装 + 重启
 *   - 事件：update-available / update-progress / update-done / update-error
 *
 * 环境：
 *   - Tauri 窗口才能用；浏览器 dev 模式直接 return null
 *   - endpoint 在 tauri.conf.json 里配（目前指向 GitHub Releases）
 */

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string;
  date?: string;
}

export type UpdateProgressEvent =
  | { kind: 'started'; contentLength?: number }
  | { kind: 'progress'; downloaded: number; total?: number }
  | { kind: 'finished' };

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** 当前平台是否走 Tauri auto-updater。Windows updater 还没接通（v0.1.5+ 计划），
 *  让 UI 直接引导用户去官网手动重新下载。 */
export function isAutoUpdatablePlatform(): boolean {
  if (typeof navigator === 'undefined') return true;
  return !/Windows/i.test(navigator.userAgent);
}

/** Windows 用户的手动下载页 */
export const MANUAL_DOWNLOAD_URL = 'https://dairadar.cn/duck/';

/**
 * 检查有没有新版本。
 * - 返回 null 表示已是最新 / 或不在 Tauri 环境 / 或远端暂无发布渠道
 * - 返回 UpdateInfo 表示有新版
 * - 抛错表示真正的异常（签名校验失败 / 用户该知道的错误）
 *
 * 软失败策略：当 endpoint 404 / 返回非 JSON / 网络不通时，视为"暂无更新"
 * 而不是抛错，避免新装的 app 因为后端 release 还没建好就弹一堆错误吓用户。
 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  if (!isTauri()) return null;
  const { check } = await import('@tauri-apps/plugin-updater');
  try {
    const update = await check();
    if (!update) return null;
    return {
      version: update.version,
      currentVersion: update.currentVersion,
      notes: update.body || '',
      date: update.date || undefined,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // 已知的"软失败"：当前没有发布渠道 / 网络暂时不可达 / 当前平台不在
    // latest.json 里。当作"暂无更新"处理。
    const softPatterns = [
      /Could not fetch a valid release JSON/i,
      /expected value at line/i,      // JSON 解析失败
      /error sending request/i,         // reqwest 连接失败
      /404/,
      /network error/i,
      /dns error/i,
      /None of the fallback platforms/i, // latest.json 没当前平台（如 windows-x86_64）
    ];
    if (softPatterns.some((re) => re.test(msg))) {
      console.info('[updater] 远端暂无发布渠道 / 不可达，当作已是最新版本处理:', msg);
      return null;
    }
    // 其他错误继续抛给调用者
    throw err;
  }
}

/**
 * 下载并安装更新。安装完成后立即重启 app。
 */
export async function downloadAndInstall(
  onProgress?: (evt: UpdateProgressEvent) => void,
): Promise<void> {
  if (!isTauri()) throw new Error('浏览器 dev 模式不支持更新');
  const { check } = await import('@tauri-apps/plugin-updater');
  const { relaunch } = await import('@tauri-apps/plugin-process').catch(() => ({
    // 如果没装 plugin-process，我们就不重启，提示用户手动
    relaunch: async () => {
      console.warn('[updater] plugin-process 未装，请手动重启');
    },
  }));
  const update = await check();
  if (!update) throw new Error('当前已是最新版本');
  let downloaded = 0;
  let contentLength = 0;
  await update.downloadAndInstall((event) => {
    switch (event.event) {
      case 'Started':
        contentLength = event.data.contentLength || 0;
        onProgress?.({ kind: 'started', contentLength });
        break;
      case 'Progress':
        downloaded += event.data.chunkLength || 0;
        onProgress?.({
          kind: 'progress',
          downloaded,
          total: contentLength || undefined,
        });
        break;
      case 'Finished':
        onProgress?.({ kind: 'finished' });
        break;
    }
  });
  // 安装完自动重启
  try {
    await relaunch();
  } catch (err) {
    console.error('[updater] relaunch failed', err);
  }
}

/**
 * 读取当前 app 版本号。
 */
export async function getCurrentVersion(): Promise<string> {
  if (!isTauri()) return 'dev';
  try {
    const { getVersion } = await import('@tauri-apps/api/app');
    return await getVersion();
  } catch {
    return 'unknown';
  }
}
