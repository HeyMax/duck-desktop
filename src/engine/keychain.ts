/**
 * macOS Keychain wrapper for secure API Key storage
 *
 * In Tauri: uses system Keychain via Rust commands
 * In browser dev mode: falls back to localStorage (not secure, but functional)
 */

const KEYCHAIN_ACCOUNT = 'llm-api-key';

const isTauri =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export async function saveApiKey(key: string): Promise<void> {
  if (!key) return;
  if (isTauri) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('keychain_set', { account: KEYCHAIN_ACCOUNT, password: key });
  } else {
    localStorage.setItem('duck:__apikey__', key);
  }
}

export async function loadApiKey(): Promise<string> {
  if (isTauri) {
    const { invoke } = await import('@tauri-apps/api/core');
    return (await invoke<string>('keychain_get', { account: KEYCHAIN_ACCOUNT })) || '';
  }
  return localStorage.getItem('duck:__apikey__') || '';
}

export async function deleteApiKey(): Promise<void> {
  if (isTauri) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('keychain_delete', { account: KEYCHAIN_ACCOUNT });
  } else {
    localStorage.removeItem('duck:__apikey__');
  }
}
