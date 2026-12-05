/**
 * Tiny Supabase client (Auth + PostgREST) built on fetch.
 *
 * Deliberately dependency-free: the browser only ever needs auth calls and
 * RLS-protected reads, so shipping a large SDK would be unnecessary weight on
 * the entry-level Android devices this app targets.
 *
 * SUPABASE_PUBLISHABLE_KEY is public by design and protected by Row Level
 * Security. SUPABASE_SECRET_KEY never appears in browser code.
 */

import { getConfig } from './config.js';

const SESSION_KEY = 'instaflow.session';
const REFRESH_MARGIN_MS = 60_000;

let session = null;
let listeners = new Set();

export class AuthError extends Error {
  constructor(message, { code = 'AUTH_ERROR', status = 400 } = {}) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.status = status;
  }
}

function config() {
  const cfg = getConfig();
  if (!cfg.supabaseUrl || !cfg.supabasePublishableKey) {
    throw new Error('Supabase is not configured for this deployment.');
  }
  return cfg;
}

function readStorage() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.access_token) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStorage(value) {
  try {
    if (value) localStorage.setItem(SESSION_KEY, JSON.stringify(value));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage can be unavailable in private mode; session stays in memory */
  }
}

function emit() {
  for (const listener of listeners) {
    try {
      listener(session);
    } catch (error) {
      console.error('[auth] listener failed', error);
    }
  }
}

function setSession(next) {
  session = next;
  writeStorage(next);
  emit();
}

async function authRequest(path, { method = 'POST', body, token, query = '' } = {}) {
  const cfg = config();
  const response = await fetch(`${cfg.supabaseUrl}/auth/v1/${path}${query}`, {
    method,
    headers: {
      apikey: cfg.supabasePublishableKey,
      Authorization: `Bearer ${token || cfg.supabasePublishableKey}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { message: text };
    }
  }

  if (!response.ok) {
    const message =
      payload?.msg || payload?.message || payload?.error_description || payload?.error || 'Authentication failed.';
    const code = payload?.error_code || payload?.code || 'AUTH_ERROR';
    throw new AuthError(friendlyMessage(message, code), { code, status: response.status });
  }
  return payload || {};
}

function friendlyMessage(message, code) {
  const map = {
    invalid_credentials: 'Incorrect email or password.',
    email_not_confirmed: 'Please confirm your email address before signing in.',
    user_already_exists: 'An account with that email already exists.',
    email_exists: 'An account with that email already exists.',
    weak_password: 'Choose a stronger password (at least 8 characters).',
    over_email_send_rate_limit: 'Too many emails requested. Please wait a minute and try again.',
    over_request_rate_limit: 'Too many attempts. Please wait a moment and try again.',
    same_password: 'Your new password must be different from the current one.',
  };
  return map[code] || map[message] || message;
}

function sessionFromToken(payload, previousUser = null) {
  const expiresIn = Number(payload.expires_in) || 3600;
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token || previousUser?.refresh_token || null,
    token_type: payload.token_type || 'bearer',
    expires_at: Date.now() + expiresIn * 1000,
    user: payload.user || previousUser?.user || null,
  };
}

/* --------------------------------- Auth ---------------------------------- */

export async function initSession() {
  session = readStorage();
  if (!session) return null;
  try {
    await ensureFreshSession();
  } catch {
    await signOutLocal();
    return null;
  }
  return session;
}

export function getSession() {
  return session;
}

export function onAuthStateChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function ensureFreshSession() {
  if (!session) return null;
  if (!session.refresh_token) return session;

  if (session.expires_at && session.expires_at - Date.now() > REFRESH_MARGIN_MS) return session;

  const payload = await authRequest('token', {
    query: '?grant_type=refresh_token',
    body: { refresh_token: session.refresh_token },
  });
  setSession(sessionFromToken(payload, session));
  return session;
}

export async function signUp(email, password, { fullName = '', redirectTo } = {}) {
  const query = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
  const payload = await authRequest('signup', {
    query,
    body: {
      email,
      password,
      data: { full_name: fullName },
    },
  });
  // Email confirmation enabled -> no session yet.
  if (payload.access_token) {
    setSession(sessionFromToken(payload));
    return { needsEmailConfirmation: false, session };
  }
  return { needsEmailConfirmation: true, session: null };
}

export async function signIn(email, password) {
  const payload = await authRequest('token', {
    query: '?grant_type=password',
    body: { email, password },
  });
  setSession(sessionFromToken(payload));
  await fetchUser();
  return session;
}

export async function fetchUser() {
  if (!session) return null;
  await ensureFreshSession();
  const user = await authRequest('user', { method: 'GET', token: session.access_token });
  setSession({ ...session, user });
  return user;
}

export async function requestPasswordReset(email, redirectTo) {
  await authRequest('recover', {
    body: { email },
    query: redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '',
  });
}

export async function updatePassword(newPassword) {
  if (!session) throw new AuthError('You must be signed in.', { code: 'NO_SESSION' });
  await ensureFreshSession();
  const user = await authRequest('user', {
    method: 'PUT',
    token: session.access_token,
    body: { password: newPassword },
  });
  setSession({ ...session, user });
  return user;
}

export async function updateUser(attributes) {
  if (!session) throw new AuthError('You must be signed in.', { code: 'NO_SESSION' });
  await ensureFreshSession();
  const user = await authRequest('user', {
    method: 'PUT',
    token: session.access_token,
    body: attributes,
  });
  setSession({ ...session, user });
  return user;
}

export async function signOutLocal() {
  setSession(null);
}

export async function signOut() {
  const current = session;
  setSession(null);
  if (!current?.access_token) return;
  try {
    await authRequest('logout', { token: current.access_token });
  } catch {
    /* the local session is already gone; a failed network logout is acceptable */
  }
}

/* ------------------------------ PostgREST -------------------------------- */

function buildQuery(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) value.forEach((item) => search.append(key, String(item)));
    else search.append(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

async function restRequest(table, { method = 'GET', params, body, prefer } = {}) {
  await ensureFreshSession();
  if (!session) throw new AuthError('You must be signed in.', { code: 'NO_SESSION' });
  const cfg = config();
  const response = await fetch(`${cfg.supabaseUrl}/rest/v1/${table}${buildQuery(params)}`, {
    method,
    headers: {
      apikey: cfg.supabasePublishableKey,
      Authorization: `Bearer ${session.access_token}`,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  const payload = text ? safeJson(text) : null;
  if (!response.ok) {
    throw new AuthError(payload?.message || 'The database request was rejected.', {
      code: payload?.code || 'DB_ERROR',
      status: response.status,
    });
  }
  return payload;
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const db = {
  select(table, params = {}) {
    return restRequest(table, { params });
  },
  async selectOne(table, params = {}) {
    const rows = await restRequest(table, { params: { ...params, limit: 1 } });
    return Array.isArray(rows) && rows.length ? rows[0] : null;
  },
  update(table, filters, values) {
    return restRequest(table, { method: 'PATCH', params: filters, body: values, prefer: 'return=representation' });
  },
  remove(table, filters) {
    return restRequest(table, { method: 'DELETE', params: filters, prefer: 'return=representation' });
  },
};
