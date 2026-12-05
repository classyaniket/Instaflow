/**
 * Minimal Supabase REST client for serverless functions.
 *
 * Uses SUPABASE_SECRET_KEY (the secret / service_role key, which bypasses RLS),
 * so every query MUST be scoped by an authenticated user id or a verified
 * webhook association. Nothing here is importable from browser code.
 */

import { getEnv } from './env.js';

export class DatabaseError extends Error {
  constructor(message, { status = 502, code = 'DATABASE_ERROR', details } = {}) {
    super(message);
    this.name = 'DatabaseError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function endpoint(path) {
  return `${getEnv().supabaseUrl}${path}`;
}

async function restRequest(path, { method = 'GET', body, headers = {}, prefer, apikey, bearer } = {}) {
  const env = getEnv();
  const response = await fetch(endpoint(path), {
    method,
    headers: {
      apikey: apikey || env.supabaseSecretKey,
      Authorization: `Bearer ${bearer || env.supabaseSecretKey}`,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  if (!response.ok) {
    const message =
      (payload && typeof payload === 'object' && (payload.message || payload.error_description || payload.error)) ||
      `Supabase request failed with status ${response.status}`;
    throw new DatabaseError(String(message), {
      status: response.status === 404 ? 502 : 502,
      code: 'DATABASE_ERROR',
      details: { supabaseStatus: response.status, supabaseCode: payload?.code },
    });
  }
  return payload;
}

function buildQuery(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value) search.append(key, String(item));
    } else if (typeof value === 'object') {
      search.append(key, JSON.stringify(value));
    } else {
      search.append(key, String(value));
    }
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

/** SELECT rows. `params` is passed through to PostgREST. */
export async function select(table, params = {}) {
  return (await restRequest(`/rest/v1/${table}${buildQuery(params)}`, { method: 'GET' })) ?? [];
}

export async function selectOne(table, params = {}) {
  const rows = await select(table, { ...params, limit: 1 });
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

export async function count(table, params = {}) {
  const response = await fetch(endpoint(`/rest/v1/${table}${buildQuery({ select: 'id', ...params })}`), {
    method: 'HEAD',
    headers: {
      apikey: getEnv().supabaseSecretKey,
      Authorization: `Bearer ${getEnv().supabaseSecretKey}`,
      Prefer: 'count=exact',
      Range: '0-0',
    },
  });
  if (!response.ok) {
    throw new DatabaseError('Could not count records.', { details: { status: response.status } });
  }
  const range = response.headers.get('content-range') || '';
  const total = Number.parseInt(range.split('/')[1] || '0', 10);
  return Number.isFinite(total) ? total : 0;
}

export async function insert(table, rows, { returning = true } = {}) {
  return restRequest(`/rest/v1/${table}`, {
    method: 'POST',
    body: Array.isArray(rows) ? rows : [rows],
    prefer: returning ? 'return=representation' : 'return=minimal',
  });
}

export async function update(table, filters, values) {
  return restRequest(`/rest/v1/${table}${buildQuery(filters)}`, {
    method: 'PATCH',
    body: values,
    prefer: 'return=representation',
  });
}

export async function remove(table, filters) {
  return restRequest(`/rest/v1/${table}${buildQuery(filters)}`, {
    method: 'DELETE',
    prefer: 'return=representation',
  });
}

export async function upsert(table, rows, { onConflict } = {}) {
  return restRequest(`/rest/v1/${table}${buildQuery({ on_conflict: onConflict })}`, {
    method: 'POST',
    body: Array.isArray(rows) ? rows : [rows],
    prefer: 'resolution=merge-duplicates,return=representation',
  });
}

export async function rpc(fn, args = {}) {
  return restRequest(`/rest/v1/rpc/${fn}`, { method: 'POST', body: args });
}

/**
 * Verifies a Supabase access token and returns the authenticated user.
 * Uses SUPABASE_PUBLISHABLE_KEY (the publishable / anon key), exactly like the
 * browser would — never the secret key.
 */
export async function getUserFromToken(accessToken) {
  if (!accessToken) return null;
  const env = getEnv();
  const response = await fetch(`${env.supabaseUrl}/auth/v1/user`, {
    headers: {
      apikey: env.supabasePublishableKey,
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!response.ok) return null;
  const user = await response.json().catch(() => null);
  if (!user || !user.id) return null;
  return { id: user.id, email: user.email || null, user_metadata: user.user_metadata || {} };
}
