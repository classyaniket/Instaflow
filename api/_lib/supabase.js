/**
 * Minimal Supabase REST client for serverless functions.
 *
 * Uses SUPABASE_SECRET_KEY (the secret / service_role key, which bypasses RLS),
 * so every query MUST be scoped by an authenticated user id or a verified
 * webhook association. Nothing here is importable from browser code.
 *
 * `service_role` bypasses Row Level Security but not GRANTs. Supabase no longer
 * grants Data API privileges on new `public` tables automatically, so the role
 * needs explicit table privileges — see
 * database/migrations/20261206_data_api_grants.sql. A missing grant surfaces as
 * PostgREST 42501 "permission denied for table ..." (HTTP 401/403) and is
 * reported here as a DatabaseError; the client only ever sees a generic 500,
 * while the log line names the table and the grant that is missing.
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

/** Where an operator has to look when the database refuses a request. */
const GRANTS_MIGRATION = 'database/migrations/20261206_data_api_grants.sql';

function endpoint(path) {
  return `${getEnv().supabaseUrl}${path}`;
}

function parsePayload(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Normalises a PostgREST failure. Only the fields PostgREST documents as safe
 * to show (message, SQLSTATE code, hint) are used; no request header, key or
 * body is ever included.
 */
function describeFailure(payload, response) {
  const object = payload && typeof payload === 'object' ? payload : null;
  return {
    message: String(
      object?.message ||
        object?.error_description ||
        object?.error ||
        `Supabase request failed with status ${response.status}`
    ),
    code: object?.code ? String(object.code) : null,
    hint: object?.hint ? String(object.hint) : null,
  };
}

/**
 * One safe, actionable log line for a refused statement. 42501 is
 * `insufficient_privilege`: a missing GRANT, not an RLS policy problem, and the
 * role behind SUPABASE_SECRET_KEY is `service_role`.
 */
function logRefusal(operation, resource, failure, status) {
  if (failure.code !== '42501' && status !== 401 && status !== 403) return;
  const target = resource.startsWith('rpc/') ? `function public.${resource.slice(4)}()` : `public.${resource}`;
  const cause = failure.code === '42501' ? 'This is a missing GRANT: ' : 'If this is a missing GRANT: ';
  console.error(
    `[db] ${operation} on ${target} was refused (HTTP ${status}${failure.code ? `, ${failure.code}` : ''}): ` +
      `${failure.message}. ${cause}service_role needs the privilege on ${target}; run ${GRANTS_MIGRATION}.` +
      (failure.hint ? ` PostgREST hint: ${failure.hint}` : '')
  );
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

  const payload = parsePayload(await response.text());

  if (!response.ok) {
    const failure = describeFailure(payload, response);
    const resource = String(path).replace(/^\/rest\/v1\//, '').split('?')[0] || 'unknown';
    logRefusal(method, resource, failure, response.status);
    throw new DatabaseError(failure.message, {
      // Never mirror the upstream status to the caller: an API failure is a 502.
      status: 502,
      code: 'DATABASE_ERROR',
      details: { supabaseStatus: response.status, supabaseCode: failure.code },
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
  const env = getEnv();
  const response = await fetch(endpoint(`/rest/v1/${table}${buildQuery({ select: 'id', ...params })}`), {
    method: 'HEAD',
    headers: {
      apikey: env.supabaseSecretKey,
      Authorization: `Bearer ${env.supabaseSecretKey}`,
      Prefer: 'count=exact',
      Range: '0-0',
    },
  });
  if (!response.ok) {
    // A HEAD response has no body, so PostgREST's code/hint are unavailable
    // here; the status plus the table name is what makes the log actionable.
    const failure = describeFailure(parsePayload(await response.text().catch(() => '')), response);
    logRefusal('HEAD', table, failure, response.status);
    throw new DatabaseError(`Could not count records: ${failure.message}`, {
      status: 502,
      code: 'DATABASE_ERROR',
      details: { supabaseStatus: response.status, supabaseCode: failure.code },
    });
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
