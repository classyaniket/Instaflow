/**
 * Regression tests for server-side database access.
 *
 * Production incident (December 2026):
 *
 *   GET /api/instagram/get-account
 *     -> DatabaseError: permission denied for table instagram_accounts
 *   GET /api/automations/list, GET /api/analytics/overview
 *     -> DatabaseError: Could not count records.
 *
 * Cause: Supabase no longer grants Data API privileges on new `public` tables
 * to `anon`, `authenticated` or `service_role`, and nothing in this repository
 * granted them. `SUPABASE_SECRET_KEY` authenticates as `service_role`, which
 * bypasses RLS but not a missing GRANT, so PostgREST answered 42501. The count
 * helper then hid the real reason behind a fixed "Could not count records.".
 *
 * What is pinned here:
 *
 *   1. the SQL (policies.sql + migration) grants `service_role` exactly the
 *      tables the functions touch, grants `anon` nothing, never exposes the
 *      encrypted token column to the browser, and leaves RLS enabled + forced;
 *   2. the client reports the real Supabase failure to the server log and a
 *      generic 500 to the caller — no key, header or body is ever logged;
 *   3. the two production symptoms are reproducible in tests and now name the
 *      table and the migration to run.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTestEnv } from './helpers.js';
import { createFakeBackend } from './webhook-store.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const env = applyTestEnv();

const { select, count, DatabaseError } = await import('../api/_lib/supabase.js');
const { default: automationsList } = await import('../api/_lib/handlers/automations/list.js');
const { default: getAccount } = await import('../api/_lib/handlers/instagram/get-account.js');
const { resetRateLimits } = await import('../api/_lib/rate-limit.js');

const MIGRATION = 'database/migrations/20261206_data_api_grants.sql';
const ALL_TABLES = [
  'profiles',
  'instagram_accounts',
  'automations',
  'automation_logs',
  'conversations',
  'messages',
  'notifications',
  'webhook_events',
];

/* ---------------------------------- SQL ---------------------------------- */

function sql(path) {
  return readFileSync(join(ROOT, path), 'utf8')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function statements(text) {
  return text
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
}

function jsFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return jsFiles(path);
    return name.endsWith('.js') ? [path] : [];
  });
}

const schema = sql('database/schema.sql');
const policies = sql('database/policies.sql');
const migration = sql(MIGRATION);
const migrationStatements = statements(migration);
const policyStatements = statements(policies);

const tableList = (list) =>
  list
    .split(',')
    .map((name) => name.trim().replace(/^public\./, ''))
    .filter(Boolean);

/** The table list of `grant <privileges> on table <tables> to <role>`. */
function grantedTables(statementsList, privileges, role) {
  const pattern = new RegExp(`^grant ${privileges} on table (.+?) to ${role}$`);
  return statementsList.flatMap((statement) => tableList(pattern.exec(statement)?.[1] || ''));
}

/** The table list of `revoke all on [table] <tables> from <roles>`. */
function revokedTables(statementsList, role) {
  return statementsList.flatMap((statement) => {
    const match = /^revoke all on (?:table )?(.+?) from (.+)$/.exec(statement);
    if (!match || !tableList(match[2]).includes(role)) return [];
    return tableList(match[1]);
  });
}

/** Every table the server-side client addresses by name. */
function serverTables() {
  const call = /\b(?:select|selectOne|count|insert|update|remove|upsert|rpc)\(\s*'([a-z_]+)'/g;
  const tables = new Set();
  for (const file of jsFiles(join(ROOT, 'api'))) {
    if (relative(ROOT, file) === 'api/_lib/supabase.js') continue;
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(call)) tables.add(match[1]);
  }
  return [...tables].sort();
}

test('service_role is granted read/write on every table the functions touch', () => {
  const used = serverTables();
  assert.deepEqual(used, [
    'automation_logs',
    'automations',
    'conversations',
    'instagram_accounts',
    'messages',
    'notifications',
    'webhook_events',
  ]);

  for (const source of [migrationStatements, policyStatements]) {
    assert.deepEqual(
      grantedTables(source, 'select, insert, update, delete', 'service_role'),
      [
        'instagram_accounts',
        'automations',
        'automation_logs',
        'conversations',
        'messages',
        'notifications',
        'webhook_events',
      ]
    );
  }

  // Least privilege: the server never reads or writes the profile table.
  assert.equal(serverTables().includes('profiles'), false);
  assert.equal(grantedTables(migrationStatements, 'select, insert, update, delete', 'service_role').includes('profiles'), false);
});

test('anon is granted nothing, on any table', () => {
  for (const [name, list] of [
    [MIGRATION, migrationStatements],
    ['database/policies.sql', policyStatements],
  ]) {
    for (const statement of list) {
      if (!statement.startsWith('grant ')) continue;
      assert.doesNotMatch(statement, /\bto\s+[^,]*\banon\b/, `${name}: ${statement}`);
      assert.doesNotMatch(statement, /\bto\s+public\b/, `${name}: ${statement}`);
    }
  }
  // Every table is explicitly closed to anon.
  const revokedFromAnon = (list) => [...new Set(revokedTables(list, 'anon'))].sort();
  assert.deepEqual(revokedFromAnon(migrationStatements), [...ALL_TABLES].sort());
  assert.deepEqual(revokedFromAnon(policyStatements), [...ALL_TABLES].sort());
});

test('the encrypted token column stays out of browser reach', () => {
  for (const [name, list] of [
    [MIGRATION, migrationStatements],
    ['database/policies.sql', policyStatements],
  ]) {
    for (const statement of list) {
      if (!statement.startsWith('grant ') || !statement.includes('access_token_encrypted')) continue;
      assert.doesNotMatch(statement, /\bto\s+[^,]*\b(authenticated|anon|public)\b/, `${name}: ${statement}`);
    }
  }
  assert.ok(
    migrationStatements.includes('revoke select (access_token_encrypted) on table public.instagram_accounts from authenticated')
  );
  // The browser grant on instagram_accounts is still column-level, and the
  // token column is not one of the columns.
  const columnGrant = policyStatements.find(
    (statement) => statement.startsWith('grant select (') && statement.includes('on public.instagram_accounts to authenticated')
  );
  assert.ok(columnGrant, 'policies.sql must keep the column-level grant on instagram_accounts');
  assert.equal(columnGrant.includes('access_token_encrypted'), false);
});

test('the browser can still read and update its own profile row', () => {
  assert.ok(migrationStatements.includes('grant select, insert, update on table public.profiles to authenticated'));
  assert.ok(policyStatements.includes('grant select, insert, update on table public.profiles to authenticated'));
});

test('Row Level Security stays enabled and forced on every table', () => {
  for (const table of ALL_TABLES) {
    assert.ok(
      policies.includes(`alter table public.${table} enable row level security`),
      `${table} must have RLS enabled`
    );
    assert.ok(
      policies.includes(`alter table public.${table} force row level security`),
      `${table} must have RLS forced`
    );
    assert.equal(schema.includes(`alter table public.${table} disable row level security`), false);
  }
  // Every `authenticated` policy is still scoped to the caller.
  const scoped = policyStatements.filter((statement) => statement.startsWith('create policy '));
  assert.ok(scoped.length > 0);
  for (const statement of scoped) {
    assert.match(statement, /auth\.uid\(\) = (id|user_id)/, statement);
  }
  // webhook_events has no end-user policy at all.
  assert.equal(
    policyStatements.some((statement) => statement.startsWith('create policy ') && statement.includes('on public.webhook_events')),
    false
  );
});

test('the migration is additive, idempotent and self-verifying', () => {
  assert.match(migration, /^begin\b/, 'the migration runs in one transaction');
  assert.match(migration, /commit;?$/);

  // Everything before the verification block only grants or revokes, which is
  // re-runnable by definition: no object is created, dropped or altered and no
  // row is touched.
  const blockStart = migration.indexOf('do $$');
  assert.ok(blockStart > 0);
  const head = statements(migration.slice(0, blockStart));
  assert.deepEqual(head, [
    'begin',
    'grant usage on schema public to service_role, authenticated',
    'grant select, insert, update, delete on table public.instagram_accounts, public.automations, public.automation_logs, public.conversations, public.messages, public.notifications, public.webhook_events to service_role',
    'grant execute on function public.set_updated_at() to service_role, authenticated',
    'revoke all on table public.profiles from anon, authenticated',
    'grant select, insert, update on table public.profiles to authenticated',
    'revoke select (access_token_encrypted) on table public.instagram_accounts from authenticated',
    'revoke all on table public.profiles, public.instagram_accounts, public.automations, public.automation_logs, public.conversations, public.messages, public.notifications, public.webhook_events from anon',
  ]);

  // The verification block changes no privilege and aborts the transaction if
  // one is still missing or if the token column became readable.
  const verification = migration.slice(blockStart);
  assert.ok(verification.startsWith('do $$') && /\$\$;?\s*commit;?$/.test(verification));
  assert.doesNotMatch(verification, /\b(grant|revoke)\b/);
  assert.doesNotMatch(verification, /\b(drop|truncate|alter table|create policy|disable row level security)\b/);
  assert.match(verification, /has_table_privilege\('service_role'/);
  assert.match(verification, /has_column_privilege\('authenticated', 'public\.instagram_accounts', 'access_token_encrypted', 'select'\)/);
  assert.match(verification, /has_table_privilege\('anon', 'public\.instagram_accounts', 'select'\)/);
  assert.match(verification, /raise exception/);
});

/* -------------------------------- harness ------------------------------- */

const AUTH = { authorization: 'Bearer valid-access-token', 'content-type': 'application/json' };

/** Makes PostgREST refuse the given tables exactly as a missing GRANT does. */
function refuse(tables, { status = 403, code = '42501', hint = 'Grant the required privileges to the role.' } = {}) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input.toString());
    const method = String(init.method || 'GET').toUpperCase();
    const table = url.pathname.startsWith('/rest/v1/') ? url.pathname.split('/')[3] : '';
    if (table && tables.includes(table)) {
      const body = { code, message: `permission denied for table ${table}`, hint };
      return method === 'HEAD'
        ? new Response(null, { status })
        : new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    }
    return original(input, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}

/** Collects console.error while `run` executes. */
async function withLogs(run) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.map(String).join(' '));
  try {
    const value = await run();
    return { value, lines };
  } finally {
    console.error = original;
  }
}

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return null;
}

function invoke(handler, { method = 'GET', url = '/', headers = {} } = {}) {
  return new Promise((resolvePromise, reject) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) {
        this.headers[key.toLowerCase()] = value;
      },
      end(payload) {
        const text = payload === undefined ? '' : String(payload);
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not every response is JSON */
        }
        resolvePromise({ status: this.statusCode, headers: this.headers, text, json });
      },
    };
    const req = {
      method,
      url,
      headers: { host: 'instaflow.test', ...headers },
      query: Object.fromEntries(new URL(url, 'https://instaflow.test').searchParams),
      socket: { remoteAddress: '127.0.0.1' },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

/* ------------------------------ the client ------------------------------- */

test('a refused SELECT reports the real Supabase error and names the missing grant', async () => {
  createFakeBackend();
  const restore = refuse(['instagram_accounts']);
  const { value: error, lines } = await withLogs(() => rejection(select('instagram_accounts', { user_id: 'eq.user-1' })));
  restore();

  assert.ok(error instanceof DatabaseError);
  assert.equal(error.message, 'permission denied for table instagram_accounts');
  assert.equal(error.status, 502, 'an upstream failure is never mirrored to the caller');
  assert.equal(error.code, 'DATABASE_ERROR');
  assert.deepEqual(error.details, { supabaseStatus: 403, supabaseCode: '42501' });

  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[db\] GET on public\.instagram_accounts was refused \(HTTP 403, 42501\): permission denied for table instagram_accounts\./);
  assert.match(lines[0], /service_role needs the privilege on public\.instagram_accounts/);
  assert.ok(lines[0].includes(MIGRATION));
  assert.match(lines[0], /PostgREST hint: Grant the required privileges/);

  // No key, header or request body is ever written to the log.
  for (const line of lines) {
    assert.equal(line.includes(env.SUPABASE_SECRET_KEY), false);
    assert.equal(line.includes(env.SUPABASE_PUBLISHABLE_KEY), false);
    assert.equal(line.includes('Bearer'), false);
  }
});

test('a refused count keeps the real reason instead of a bare "Could not count records."', async () => {
  createFakeBackend();
  const restore = refuse(['automations']);
  const { value: error, lines } = await withLogs(() => rejection(count('automations', { user_id: 'eq.user-1' })));
  restore();

  assert.ok(error instanceof DatabaseError);
  assert.notEqual(error.message, 'Could not count records.');
  assert.match(error.message, /^Could not count records: /);
  assert.match(error.message, /403/);
  assert.equal(error.status, 502);
  assert.deepEqual(error.details, { supabaseStatus: 403, supabaseCode: null });

  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[db\] HEAD on public\.automations was refused \(HTTP 403\)/);
  assert.ok(lines[0].includes(MIGRATION));
  for (const line of lines) assert.equal(line.includes(env.SUPABASE_SECRET_KEY), false);
});

test('a healthy count still returns the number and logs nothing', async () => {
  createFakeBackend({
    automations: [
      { id: 'a1', user_id: 'user-1', is_active: true },
      { id: 'a2', user_id: 'user-1', is_active: false },
      { id: 'a3', user_id: 'user-2', is_active: true },
    ],
  });
  const { value: total, lines } = await withLogs(() => count('automations', { user_id: 'eq.user-1' }));
  assert.equal(total, 2);
  assert.deepEqual(lines, []);
});

test('failures that are not a missing grant are not mislabelled', async () => {
  createFakeBackend();
  const restore = refuse(['automations'], { status: 500, code: 'XX000', hint: '' });
  const { value: error, lines } = await withLogs(() => rejection(select('automations', {})));
  restore();

  assert.ok(error instanceof DatabaseError);
  assert.equal(error.message, 'permission denied for table automations');
  assert.deepEqual(error.details, { supabaseStatus: 500, supabaseCode: 'XX000' });
  assert.deepEqual(lines, []);
});

/* ----------------------------- the endpoints ----------------------------- */

test('GET /api/automations/list answers 500 and logs the table whose grant is missing', async () => {
  resetRateLimits();
  createFakeBackend({ automations: [{ id: 'a1', user_id: 'user-1', is_active: true }] });
  const restore = refuse(['automations']);
  const { value: response, lines } = await withLogs(() => invoke(automationsList, { url: '/api/automations/list', headers: AUTH }));
  restore();

  assert.equal(response.status, 500);
  assert.equal(response.json.error.code, 'INTERNAL_ERROR');
  assert.equal(response.json.error.message, 'Something went wrong on our side. Please try again.');
  assert.equal(response.text.includes('permission denied'), false);
  assert.equal(response.text.includes(env.SUPABASE_SECRET_KEY), false);
  assert.equal(response.text.includes('at '), false);

  const dbLines = lines.filter((line) => line.startsWith('[db] '));
  assert.ok(dbLines.length > 0, 'the operator must be told which grant is missing');
  for (const line of dbLines) {
    assert.match(line, /on public\.automations was refused/);
    assert.ok(line.includes(MIGRATION));
  }
});

test('GET /api/instagram/get-account answers 500 and logs instagram_accounts', async () => {
  resetRateLimits();
  createFakeBackend({ accounts: [] });
  const restore = refuse(['instagram_accounts']);
  const { value: response, lines } = await withLogs(() => invoke(getAccount, { url: '/api/instagram/get-account', headers: AUTH }));
  restore();

  assert.equal(response.status, 500);
  assert.equal(response.json.error.code, 'INTERNAL_ERROR');
  assert.equal(response.text.includes('permission denied'), false);
  assert.equal(response.text.includes(env.SUPABASE_SECRET_KEY), false);

  const dbLine = lines.find((line) => line.startsWith('[db] '));
  assert.ok(dbLine, 'the operator must be told which grant is missing');
  assert.match(dbLine, /^\[db\] GET on public\.instagram_accounts was refused \(HTTP 403, 42501\)/);
  assert.ok(dbLine.includes(MIGRATION));
});

test('with the grants in place both endpoints work', async () => {
  resetRateLimits();
  createFakeBackend({
    accounts: [{ id: 'acc-1', user_id: 'user-1', ig_user_id: '17841400000000001', username: 'demo_creator', status: 'connected' }],
    automations: [
      { id: 'a1', user_id: 'user-1', is_active: true, name: 'One' },
      { id: 'a2', user_id: 'user-1', is_active: false, name: 'Two' },
    ],
  });

  const list = await invoke(automationsList, { url: '/api/automations/list', headers: AUTH });
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.data.page, { total: 2, limit: 25, offset: 0, hasMore: false });
  assert.deepEqual(list.json.data.summary, { total: 2, active: 1, inactive: 1 });

  const account = await invoke(getAccount, { url: '/api/instagram/get-account', headers: AUTH });
  assert.equal(account.status, 200);
  assert.equal(account.json.data.connected, true);
  assert.equal(account.json.data.account.username, 'demo_creator');
  assert.equal(account.text.includes('access_token'), false);
});
