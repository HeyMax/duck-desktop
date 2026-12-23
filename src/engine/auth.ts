/**
 * Duck Auth — email verification code registration + JWT login
 *
 * Backend: https://dairadar.cn/duck-auth/
 * Session: stored in localStorage (JWT token + user info)
 */

import type { Account } from './types';
import { track } from './telemetry';
import { safeFetch } from './safe-fetch';

const AUTH_API = 'https://dairadar.cn/duck-auth';
const SESSION_KEY = 'duck:session';

// ─── HTTP helper ──────────────────────────────────────────

async function authFetch<T = Record<string, unknown>>(
  path: string,
  opts: { method?: string; body?: object; token?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;

  const doFetch = await safeFetch();
  const res = await doFetch(AUTH_API + path, {
    method: opts.method || 'POST',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

// ─── Session storage ──────────────────────────────────────

interface StoredSession {
  token: string;
  user: { id: string; name: string; email: string; avatar: string };
}

function loadSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveSession(session: StoredSession) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function sessionToAccount(s: StoredSession): Account {
  return {
    id: s.user.id,
    name: s.user.name,
    email: s.user.email,
    passwordHash: '',
    avatar: s.user.avatar || s.user.name[0] || '?',
    registeredAt: new Date().toISOString(),
    localOnly: false,
    token: s.token,
  };
}

// ─── Public API ───────────────────────────────────────────

export async function sendVerificationCode(email: string): Promise<void> {
  await authFetch('/send-code', { body: { email: email.trim().toLowerCase() } });
}

export async function registerAccount(input: {
  name: string;
  email: string;
  password: string;
  code: string;
}): Promise<Account> {
  const data = await authFetch<{ token: string; user: StoredSession['user'] }>('/register', {
    body: {
      name: input.name.trim(),
      email: input.email.trim().toLowerCase(),
      password: input.password,
      code: input.code.trim(),
    },
  });
  const session: StoredSession = { token: data.token, user: data.user };
  saveSession(session);
  track('user_registered');
  return sessionToAccount(session);
}

export async function loginAccount(email: string, password: string): Promise<Account> {
  const data = await authFetch<{ token: string; user: StoredSession['user'] }>('/login', {
    body: { email: email.trim().toLowerCase(), password },
  });
  const session: StoredSession = { token: data.token, user: data.user };
  saveSession(session);
  track('user_logged_in');
  return sessionToAccount(session);
}

export function getCurrentAccount(): Account | null {
  const session = loadSession();
  if (!session) return null;
  return sessionToAccount(session);
}

export function logoutSession() {
  localStorage.removeItem(SESSION_KEY);
}

export function getAuthToken(): string | null {
  return loadSession()?.token || null;
}
