/**
 * Regression tests for the four authenticated pages that load data on open —
 * Home, Automations, Analytics and the Instagram account state — plus the OAuth
 * callback route that is registered with Meta.
 *
 * Why these exist
 * ---------------
 * Production (December 2026) showed `Could not load analytics` in the UI. The
 * chain was:
 *
 *   js/pages/analytics.js  getAnalytics('30d')
 *     -> js/api-client.js  GET /api/analytics/overview?range=30d
 *     -> api/analytics/overview.js  requireUser + 10 PostgREST calls
 *     -> PostgREST 42501 `permission denied for table automation_logs`
 *        (`service_role` has no GRANT; a secret key bypasses RLS, not a GRANT)
 *     -> the count helper replaced the reason with `Could not count records.`
 *     -> the page rendered a dead-end alert.
 *
 * Home renders the same endpoint, so its metrics failed at the same moment.
 * These tests pin the behaviour of every page-load request at the HTTP
 * boundary, the aggregation's user isolation, the range validation, and the
 * OAuth callback redirect that has to land on the app shell.
 *
 * The in-memory backend in tests/webhook-store.js plays Supabase and the Graph
 * API; nothing inside the handlers is mocked.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyTestEnv } from './helpers.js';
import { createFakeBackend } from './webhook-store.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const env = applyTestEnv();

const { default: analytics } = await import('../api/analytics/overview.js');
const { default: authRouter } = await import('../api/auth/[action].js');
const { default: automationsRouter } = await import('../api/automations/[action].js');
const { default: instagramRouter } = await import('../api/instagram/[action].js');
const { resolveAction } = await import('../api/_lib/router.js');
const { resetRateLimits } = await import('../api/_lib/rate-limit.js');
const { encryptSecret, createSignedState } = await import('../api/_lib/crypto.js');

const DAY = 86_400_000;
const MIGRATION = 'database/migrations/20261206_data_api_grants.sql';

const TOKEN_ONE = 'access-token-user-one';
const TOKEN_TWO = 'access-token-user-two';
const TOKEN_FRESH = 'access-token-user-fresh';
const TOKEN_EXPIRED = 'access-token-user-expired';

const ACCOUNT_ONE = 'aaaa1111-1111-4111-8111-111111111111';
const ACCOUNT_TWO = 'bbbb2222-2222-4222-8222-222222222222';

const AUTOMATION_ONE = '11111111-1111-4111-8111-111111111111';
const AUTOMATION_TWO = '22222222-2222-4222-8222-222222222222';
const AUTOMATION_FOREIGN = '33333333-3333-4333-8333-333333333333';

const IG_USER_ONE = '17841400000000001';
const IG_USER_TWO = '17841400000000002';

/* -------------------------------- harness -------------------------------- */

function isoDaysAgo(days, { hour = 12 } = {}) {
  const date = new Date(Date.now() - days * DAY);
  date.setUTCHours(hour, 0, 0, 0);
  return date.toISOString();
}

function invoke(handler, { method = 'GET', url = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      headers: {},
      headersSent: false,
      setHeader(key, value) {
        this.headers[key.toLowerCase()] = value;
      },
      end(payload) {
        this.headersSent = true;
        const text = payload === undefined ? '' : String(payload);
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* redirects have no body */
        }
        resolve({ status: this.statusCode, headers: this.headers, text, json });
      },
    };
    const req = {
      method,
      url,
      headers: { host: 'instaflow.test', ...headers },
      body,
      query: Object.fromEntries(new URL(url, 'https://instaflow.test').searchParams),
      socket: { remoteAddress: '127.0.0.1' },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

const auth = (token) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

/** Supabase Auth: one token per test user. */
function testUsers() {
  return {
    [TOKEN_ONE]: { id: 'user-1', email: 'one@example.com', user_metadata: {} },
    [TOKEN_TWO]: { id: 'user-2', email: 'two@example.com', user_metadata: {} },
    [TOKEN_FRESH]: { id: 'user-fresh', email: 'fresh@example.com', user_metadata: {} },
    [TOKEN_EXPIRED]: { id: 'user-expired', email: 'expired@example.com', user_metadata: {} },
  };
}

function accountRow({ id, userId, igUserId, username, status = 'connected', daysToExpiry = 30, followers = 1200 }) {
  return {
    id,
    user_id: userId,
    ig_user_id: igUserId,
    api_mode: 'instagram',
    username,
    account_type: 'MEDIA_CREATOR',
    profile_picture_url: 'https://example.com/avatar.jpg',
    followers_count: followers,
    media_count: 12,
    access_token_encrypted: encryptSecret('fixture-token'),
    token_expires_at: status === 'expired' ? isoDaysAgo(2) : new Date(Date.now() + daysToExpiry * DAY).toISOString(),
    scopes: ['instagram_business_basic', 'instagram_business_manage_comments', 'instagram_business_manage_messages'],
    status,
    last_error: status === 'expired' ? 'The Instagram access token expired.' : null,
    webhook_subscribed: true,
    webhook_subscribed_at: isoDaysAgo(9),
    webhook_last_error: null,
    connected_at: isoDaysAgo(10),
    last_refreshed_at: isoDaysAgo(1),
  };
}

function automationRow({ id, userId, accountId, name, isActive }) {
  return {
    id,
    user_id: userId,
    instagram_account_id: accountId,
    media_id: '17890000000000001',
    media_permalink: 'https://instagram.com/p/demo',
    media_thumbnail_url: 'https://example.com/thumb.jpg',
    media_type: 'IMAGE',
    name,
    keywords: ['link'],
    matching_rule: 'any',
    reply_text: 'Here is your guide',
    resource_url: 'https://example.com/guide',
    is_active: isActive,
    times_triggered: 0,
    last_triggered_at: null,
    last_error: null,
    created_at: isoDaysAgo(5),
    updated_at: isoDaysAgo(1),
  };
}

function logRow({ id, userId, automationId, accountId, status, daysAgo, hour = 12 }) {
  return {
    id,
    user_id: userId,
    automation_id: automationId,
    instagram_account_id: accountId,
    comment_id: `comment-${id}`,
    commenter_username: 'commenter',
    comment_text: 'send me the link',
    status,
    created_at: isoDaysAgo(daysAgo, { hour }),
  };
}

/**
 * user-1: 2 automations + activity spread over 100 days.
 * user-2: 1 automation and its own activity, which must never be counted.
 */
function activityLogs() {
  return [
    // current 7-day window
    logRow({ id: 'log-1', userId: 'user-1', automationId: AUTOMATION_ONE, accountId: ACCOUNT_ONE, status: 'sent', daysAgo: 0 }),
    logRow({ id: 'log-2', userId: 'user-1', automationId: AUTOMATION_ONE, accountId: ACCOUNT_ONE, status: 'sent', daysAgo: 0, hour: 9 }),
    logRow({ id: 'log-3', userId: 'user-1', automationId: AUTOMATION_ONE, accountId: ACCOUNT_ONE, status: 'failed', daysAgo: 0, hour: 8 }),
    logRow({ id: 'log-4', userId: 'user-1', automationId: AUTOMATION_ONE, accountId: ACCOUNT_ONE, status: 'sent', daysAgo: 3 }),
    // inside 30d, outside 7d
    logRow({ id: 'log-5', userId: 'user-1', automationId: AUTOMATION_TWO, accountId: ACCOUNT_ONE, status: 'failed', daysAgo: 10 }),
    // inside 90d, outside 30d
    logRow({ id: 'log-6', userId: 'user-1', automationId: AUTOMATION_ONE, accountId: ACCOUNT_ONE, status: 'sent', daysAgo: 40 }),
    logRow({ id: 'log-7', userId: 'user-1', automationId: AUTOMATION_ONE, accountId: ACCOUNT_ONE, status: 'failed', daysAgo: 40 }),
    // all time only
    logRow({ id: 'log-8', userId: 'user-1', automationId: AUTOMATION_ONE, accountId: ACCOUNT_ONE, status: 'sent', daysAgo: 100 }),
    // another tenant's activity — must never be aggregated
    logRow({ id: 'log-9', userId: 'user-2', automationId: AUTOMATION_FOREIGN, accountId: ACCOUNT_TWO, status: 'sent', daysAgo: 0 }),
    logRow({ id: 'log-10', userId: 'user-2', automationId: AUTOMATION_FOREIGN, accountId: ACCOUNT_TWO, status: 'sent', daysAgo: 0, hour: 7 }),
  ];
}

function fixture({ logs = activityLogs(), accounts, automations, users } = {}) {
  return createFakeBackend({
    users: users ?? testUsers(),
    accounts:
      accounts ??
      [
        accountRow({ id: ACCOUNT_ONE, userId: 'user-1', igUserId: IG_USER_ONE, username: 'demo_creator' }),
        accountRow({ id: ACCOUNT_TWO, userId: 'user-2', igUserId: IG_USER_TWO, username: 'other_creator' }),
      ],
    automations:
      automations ??
      [
        automationRow({ id: AUTOMATION_ONE, userId: 'user-1', accountId: ACCOUNT_ONE, name: 'Send the guide', isActive: true }),
        automationRow({ id: AUTOMATION_TWO, userId: 'user-1', accountId: ACCOUNT_ONE, name: 'Old draft', isActive: false }),
        automationRow({ id: AUTOMATION_FOREIGN, userId: 'user-2', accountId: ACCOUNT_TWO, name: 'Someone else', isActive: true }),
      ],
    tables: { automation_logs: logs },
  });
}

/** Exactly the two requests js/pages/home.js fires on open. */
async function loadHomeMetrics(token) {
  const [overview, automations] = await Promise.all([
    invoke(analytics, { url: '/api/analytics/overview?range=30d', headers: auth(token) }),
    invoke(automationsRouter, { url: '/api/automations/list?limit=1', headers: auth(token) }),
  ]);
  return { overview, automations };
}

/* ---------------------------- Home page metrics --------------------------- */

test('home metrics: the dashboard requests load with the numbers it renders', async () => {
  resetRateLimits();
  fixture();

  const { overview, automations } = await loadHomeMetrics(TOKEN_ONE);

  assert.equal(overview.status, 200, overview.text);
  assert.equal(overview.json.ok, true);

  const { totals, previous, series, account, disclaimer } = overview.json.data;
  assert.deepEqual(totals, {
    commentsProcessed: 5, // log-1..log-5 (the other tenant's two rows are excluded)
    repliesSent: 3,
    failed: 2,
    activeAutomations: 1,
    totalAutomations: 2,
  });
  assert.deepEqual(previous, { repliesSent: 1, failed: 1, commentsProcessed: 2 });
  assert.equal(series.length, 3, 'today, 3 days ago and 10 days ago');
  assert.equal(overview.json.data.truncated, false);
  assert.equal(account.connected, true);
  assert.equal(account.username, 'demo_creator');
  assert.match(disclaimer, /not Instagram account analytics/);

  assert.equal(automations.status, 200, automations.text);
  assert.deepEqual(automations.json.data.summary, { total: 2, active: 1, inactive: 1 });
  assert.deepEqual(automations.json.data.page, { total: 2, limit: 1, offset: 0, hasMore: true });
});

test('home metrics: a brand-new account gets zeros, not an error', async () => {
  resetRateLimits();
  fixture({ logs: [] });

  const { overview, automations } = await loadHomeMetrics(TOKEN_FRESH);

  assert.equal(overview.status, 200, overview.text);
  assert.deepEqual(overview.json.data.totals, {
    commentsProcessed: 0,
    repliesSent: 0,
    failed: 0,
    activeAutomations: 0,
    totalAutomations: 0,
  });
  assert.deepEqual(overview.json.data.previous, { repliesSent: 0, failed: 0, commentsProcessed: 0 });
  assert.deepEqual(overview.json.data.series, []);
  assert.deepEqual(overview.json.data.perAutomation, []);
  assert.deepEqual(overview.json.data.account, { connected: false });

  assert.equal(automations.status, 200, automations.text);
  assert.deepEqual(automations.json.data.page, { total: 0, limit: 1, offset: 0, hasMore: false });
});

/* ----------------------------- Automations page --------------------------- */

test('automations page: filters, counts and pagination only ever count the caller', async () => {
  resetRateLimits();
  fixture();

  const all = await invoke(automationsRouter, { url: '/api/automations/list', headers: auth(TOKEN_ONE) });
  assert.equal(all.status, 200, all.text);
  assert.equal(all.json.data.automations.length, 2);
  assert.deepEqual(
    all.json.data.automations.map((row) => row.name),
    ['Send the guide', 'Old draft']
  );
  assert.equal(
    all.json.data.automations.some((row) => row.name === 'Someone else'),
    false,
    "another user's automation must never be listed"
  );

  const active = await invoke(automationsRouter, { url: '/api/automations/list?status=active', headers: auth(TOKEN_ONE) });
  assert.equal(active.status, 200);
  assert.deepEqual(active.json.data.page, { total: 1, limit: 25, offset: 0, hasMore: false });
  assert.deepEqual(active.json.data.summary, { total: 1, active: 1, inactive: 0 });

  const inactive = await invoke(automationsRouter, { url: '/api/automations/list?status=inactive', headers: auth(TOKEN_ONE) });
  assert.equal(inactive.json.data.automations[0].name, 'Old draft');

  const page2 = await invoke(automationsRouter, { url: '/api/automations/list?limit=1&offset=1', headers: auth(TOKEN_ONE) });
  assert.deepEqual(page2.json.data.page, { total: 2, limit: 1, offset: 1, hasMore: false });
  assert.equal(page2.json.data.automations[0].name, 'Old draft');

  // The other tenant sees exactly one automation, not two.
  const otherTenant = await invoke(automationsRouter, { url: '/api/automations/list', headers: auth(TOKEN_TWO) });
  assert.equal(otherTenant.json.data.page.total, 1);
  assert.equal(otherTenant.json.data.automations[0].name, 'Someone else');
});

test('automations page: an unsupported filter is a 400, not a 500', async () => {
  resetRateLimits();
  fixture();

  const response = await invoke(automationsRouter, { url: '/api/automations/list?status=paused', headers: auth(TOKEN_ONE) });
  assert.equal(response.status, 400);
  assert.equal(response.json.error.code, 'BAD_REQUEST');

  const anonymous = await invoke(automationsRouter, { url: '/api/automations/list', headers: {} });
  assert.equal(anonymous.status, 401);
});

/* ------------------------------ Analytics page ---------------------------- */

test('analytics page: every range answers with the activity recorded in that window', async () => {
  resetRateLimits();
  fixture();

  const expected = {
    // sent, failed, comments
    '7d': { sent: 3, failed: 1, comments: 4, series: 2, previous: { sent: 0, failed: 1, comments: 1 } },
    '30d': { sent: 3, failed: 2, comments: 5, series: 3, previous: { sent: 1, failed: 1, comments: 2 } },
    '90d': { sent: 4, failed: 3, comments: 7, series: 4, previous: { sent: 1, failed: 0, comments: 1 } },
    all: { sent: 5, failed: 3, comments: 8, series: 5, previous: null },
  };

  for (const [range, want] of Object.entries(expected)) {
    resetRateLimits();
    const response = await invoke(analytics, { url: `/api/analytics/overview?range=${range}`, headers: auth(TOKEN_ONE) });
    assert.equal(response.status, 200, `${range}: ${response.text}`);

    const data = response.json.data;
    assert.equal(data.range, range);
    assert.equal(data.totals.repliesSent, want.sent, `${range} sent`);
    assert.equal(data.totals.failed, want.failed, `${range} failed`);
    assert.equal(data.totals.commentsProcessed, want.comments, `${range} comments`);
    assert.equal(data.totals.activeAutomations, 1);
    assert.equal(data.totals.totalAutomations, 2);
    assert.equal(data.series.length, want.series, `${range} days with activity`);
    if (want.previous) {
      assert.deepEqual(data.previous, {
        repliesSent: want.previous.sent,
        failed: want.previous.failed,
        commentsProcessed: want.previous.comments,
      });
    } else {
      assert.equal(data.previous, null, 'all-time has no previous window to compare with');
      assert.equal(data.since, null);
    }
    // The chart is rendered from these exact points, sorted oldest first.
    const dates = data.series.map((point) => point.date);
    assert.deepEqual(dates, [...dates].sort());
    const seriesTotal = data.series.reduce((sum, point) => sum + point.sent + point.failed, 0);
    assert.equal(seriesTotal, want.sent + want.failed);
  }
});

test('analytics page: per-automation rows are named from the caller’s automations only', async () => {
  resetRateLimits();
  fixture({
    logs: [
      ...activityLogs(),
      // A row for this user that points at another tenant's automation id.
      logRow({ id: 'log-11', userId: 'user-1', automationId: AUTOMATION_FOREIGN, accountId: ACCOUNT_ONE, status: 'sent', daysAgo: 1 }),
    ],
  });

  const response = await invoke(analytics, { url: '/api/analytics/overview?range=7d', headers: auth(TOKEN_ONE) });
  assert.equal(response.status, 200, response.text);

  const perAutomation = response.json.data.perAutomation;
  const foreign = perAutomation.find((entry) => entry.automationId === AUTOMATION_FOREIGN);
  assert.ok(foreign, 'the row is still reported');
  assert.equal(foreign.name, 'Deleted automation', "another tenant's automation name must not leak");
  assert.equal(foreign.isActive, false);
  assert.equal(
    perAutomation.some((entry) => entry.name === 'Someone else'),
    false
  );
  assert.equal(perAutomation[0].name, 'Send the guide');
  assert.equal(perAutomation[0].total, 4);
});

test('analytics page: an invalid range is a 400 instead of a 500 crash', async () => {
  resetRateLimits();
  fixture();

  // `range` used to be validated with `in`, which also matches inherited
  // object keys; "toString" then became `new Date(NaN).toISOString()` -> 500.
  for (const range of ['year', 'week', 'toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']) {
    resetRateLimits();
    const response = await invoke(analytics, {
      url: `/api/analytics/overview?range=${encodeURIComponent(range)}`,
      headers: auth(TOKEN_ONE),
    });
    assert.equal(response.status, 400, `${range}: ${response.text}`);
    assert.equal(response.json.error.code, 'BAD_REQUEST');
    assert.match(response.json.error.message, /7d, 30d, 90d, all/);
  }

  // An absent or blank range is the documented default, and case/space are
  // normalised rather than rejected.
  for (const [query, expected] of [
    ['', '30d'],
    ['?range=', '30d'],
    ['?range=7D', '7d'],
    ['?range=%2030d%20', '30d'],
    ['?range=ALL', 'all'],
  ]) {
    resetRateLimits();
    const response = await invoke(analytics, { url: `/api/analytics/overview${query}`, headers: auth(TOKEN_ONE) });
    assert.equal(response.status, 200, `${query}: ${response.text}`);
    assert.equal(response.json.data.range, expected);
  }
});

test('analytics page: another tenant asking for analytics gets only their own numbers', async () => {
  resetRateLimits();
  fixture();

  const response = await invoke(analytics, { url: '/api/analytics/overview?range=30d', headers: auth(TOKEN_TWO) });
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(response.json.data.totals, {
    commentsProcessed: 2,
    repliesSent: 2,
    failed: 0,
    activeAutomations: 1,
    totalAutomations: 1,
  });
  assert.deepEqual(
    response.json.data.perAutomation.map((entry) => entry.name),
    ['Someone else']
  );
  assert.equal(response.json.data.account.username, 'other_creator');
});

test('analytics page: a refused GRANT is reported instead of rendering as "no data"', async () => {
  resetRateLimits();
  fixture();

  const restore = refuseTables(['automation_logs']);
  const { value: response, lines } = await captureErrors(() =>
    invoke(analytics, { url: '/api/analytics/overview?range=30d', headers: auth(TOKEN_ONE) })
  );
  restore();

  assert.equal(response.status, 500, 'the caller gets a generic failure, never the SQL error');
  assert.equal(response.json.ok, false);
  assert.equal(response.json.error.code, 'INTERNAL_ERROR');
  assert.equal(response.text.includes('permission denied'), false, 'no database internals leak to the browser');
  assert.equal(response.text.includes(env.SUPABASE_SECRET_KEY), false);

  const dbLines = lines.filter((line) => line.startsWith('[db] '));
  assert.ok(dbLines.length > 0, 'the operator must be told which grant is missing');
  for (const line of dbLines) {
    assert.match(line, /on public\.automation_logs was refused/);
    assert.ok(line.includes(MIGRATION));
  }

  // With the grants in place the same request is a normal 200.
  resetRateLimits();
  fixture();
  const healthy = await invoke(analytics, { url: '/api/analytics/overview?range=30d', headers: auth(TOKEN_ONE) });
  assert.equal(healthy.status, 200);
  assert.equal(healthy.json.data.totals.commentsProcessed, 5);
});

/* --------------------------- Instagram account page ----------------------- */

test('account loading: a connected account maps to the fields the UI renders', async () => {
  resetRateLimits();
  fixture();

  const response = await invoke(instagramRouter, { url: '/api/instagram/get-account', headers: auth(TOKEN_ONE) });
  assert.equal(response.status, 200, response.text);

  const data = response.json.data;
  assert.equal(data.connected, true);
  assert.equal(data.needsReconnect, false);
  assert.equal(data.account.id, ACCOUNT_ONE);
  assert.equal(data.account.username, 'demo_creator');
  assert.equal(data.account.followersCount, 1200);
  assert.equal(data.account.webhookSubscribed, true);
  assert.equal(data.account.tokenExpiringSoon, false);
  assert.deepEqual(data.can, { readMedia: true, manageComments: true, manageMessages: true });
  assert.equal(response.text.includes('access_token'), false, 'the token is never returned');
  assert.equal(response.text.includes('fixture-token'), false);
});

test('account loading: disconnected, expired and other-tenant accounts stay distinct', async () => {
  resetRateLimits();
  fixture({
    accounts: [
      accountRow({ id: ACCOUNT_ONE, userId: 'user-1', igUserId: IG_USER_ONE, username: 'demo_creator' }),
      accountRow({ id: ACCOUNT_TWO, userId: 'user-2', igUserId: IG_USER_TWO, username: 'other_creator' }),
      accountRow({
        id: 'cccc3333-3333-4333-8333-333333333333',
        userId: 'user-expired',
        igUserId: '17841400000000003',
        username: 'expired_creator',
        status: 'expired',
      }),
    ],
  });

  const fresh = await invoke(instagramRouter, { url: '/api/instagram/get-account', headers: auth(TOKEN_FRESH) });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.json.data.connected, false);
  assert.equal(fresh.json.data.needsReconnect, false);
  assert.equal(fresh.json.data.account, null);

  const expired = await invoke(instagramRouter, { url: '/api/instagram/get-account', headers: auth(TOKEN_EXPIRED) });
  assert.equal(expired.status, 200);
  assert.equal(expired.json.data.connected, false);
  assert.equal(expired.json.data.needsReconnect, true);
  assert.equal(expired.json.data.expiredUsername, 'expired_creator');

  // Another tenant's connected account is never returned to this caller.
  const other = await invoke(instagramRouter, { url: '/api/instagram/get-account', headers: auth(TOKEN_TWO) });
  assert.equal(other.json.data.account.id, ACCOUNT_TWO);
  assert.equal(other.json.data.account.username, 'other_creator');
  assert.equal(other.text.includes('demo_creator'), false);
});

/* ------------------------- OAuth callback routing ------------------------- */

test('oauth callback: the deployed route resolves to the callback handler', async () => {
  assert.equal(resolveAction({ url: '/api/auth/instagram-callback' }, 'auth'), 'instagram-callback');
  assert.equal(resolveAction({ url: '/api/auth/instagram-callback?code=x&state=y' }, 'auth'), 'instagram-callback');
  assert.equal(resolveAction({ url: '/api/auth/instagram-connect' }, 'auth'), 'instagram-connect');
  // Nothing outside the auth group can be dispatched by this function.
  assert.equal(resolveAction({ url: '/api/analytics/overview' }, 'auth'), '');
  assert.equal(resolveAction({ url: '/api/auth/instagram-callback/extra' }, 'auth'), '');

  resetRateLimits();
  fixture();
  const unknown = await invoke(authRouter, { url: '/api/auth/not-a-route' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.error.code, 'NOT_FOUND');
});

test('oauth callback: every outcome redirects to the app shell at /settings', async () => {
  resetRateLimits();
  fixture({ accounts: [] });

  // Meta redirects without a code (the user cancelled, or the app is
  // misconfigured). The answer is still a redirect, never a JSON error page.
  const bare = await invoke(authRouter, { url: '/api/auth/instagram-callback' });
  assert.equal(bare.status, 302);
  const bareLocation = new URL(bare.headers.location);
  assert.equal(bareLocation.origin, 'https://instaflow.test');
  assert.equal(bareLocation.pathname, '/settings', 'the callback lands on the settings page');
  assert.equal(bareLocation.searchParams.get('instagram'), 'error');
  assert.equal(bareLocation.searchParams.get('reason'), 'bad_request');

  // A state that does not match the HttpOnly cookie is refused before any
  // token exchange.
  const state = createSignedState({ uid: 'user-1' });
  const forged = await invoke(authRouter, {
    url: `/api/auth/instagram-callback?code=auth-code&state=${encodeURIComponent(state)}`,
    headers: { cookie: 'instaflow_oauth_state=forged' },
  });
  assert.equal(forged.status, 302);
  assert.match(forged.headers.location, /\/settings\?/);
  assert.match(forged.headers.location, /reason=invalid_state/);

  // A cancelled login (Meta sends error=access_denied with a valid state).
  const denied = await invoke(authRouter, {
    url: `/api/auth/instagram-callback?error=access_denied&state=${encodeURIComponent(state)}`,
    headers: { cookie: `instaflow_oauth_state=${state}` },
  });
  assert.equal(denied.status, 302);
  assert.match(denied.headers.location, /instagram=error/);
  assert.match(denied.headers.location, /reason=access_denied/);

  // The route only accepts GET: Meta always redirects with GET.
  resetRateLimits();
  const post = await invoke(authRouter, { method: 'POST', url: '/api/auth/instagram-callback', body: {} });
  assert.equal(post.status, 405);
});

/* ------------------------ isolation keeps its guardrails ------------------ */

test('isolation: the grants keep RLS enabled and forced, anon gets nothing, tokens stay private', () => {
  const policies = readFileSync(`${ROOT}database/policies.sql`, 'utf8');
  const migration = readFileSync(`${ROOT}${MIGRATION}`, 'utf8');
  const normalize = (text) =>
    text
      .split('\n')
      .map((line) => line.replace(/--.*$/, ''))
      .join('\n')
      .replace(/\s+/g, ' ')
      .toLowerCase();

  const policiesSql = normalize(policies);
  const migrationSql = normalize(migration);

  // Every private table keeps RLS enabled AND forced, whatever the grants say.
  for (const table of [
    'profiles',
    'instagram_accounts',
    'automations',
    'automation_logs',
    'conversations',
    'messages',
    'notifications',
    'webhook_events',
  ]) {
    assert.ok(
      policiesSql.includes(`alter table public.${table} enable row level security`),
      `${table}: RLS must stay enabled`
    );
    assert.ok(
      policiesSql.includes(`alter table public.${table} force row level security`),
      `${table}: RLS must stay forced`
    );
  }

  // The browser continues to read only its own rows: one "read own" policy per
  // table, all of them keyed on auth.uid().
  assert.equal((policiesSql.match(/using \(auth\.uid\(\) = user_id\)/g) || []).length >= 5, true);
  assert.ok(policiesSql.includes('using (auth.uid() = id)'));

  // Nothing in either file hands a privilege to `anon`.
  for (const statement of [...policiesSql.split(';'), ...migrationSql.split(';')]) {
    assert.equal(/grant[^;]*\bto\b[^;]*\banon\b/.test(statement), false, `anon must never be granted: ${statement.slice(0, 80)}`);
  }
  assert.ok(migrationSql.includes('revoke all on table public.profiles, public.instagram_accounts'));
  assert.ok(
    migrationSql.includes('revoke select (access_token_encrypted) on table public.instagram_accounts from authenticated'),
    'the encrypted token column stays unreadable from the browser'
  );

  // service_role is what SUPABASE_SECRET_KEY authenticates as: it needs the
  // tables the functions read/write, and no policy may be written for it.
  for (const table of ['instagram_accounts', 'automations', 'automation_logs']) {
    assert.ok(migrationSql.includes(`public.${table}`), `${table} must be granted to service_role`);
  }
  assert.ok(/grant select, insert, update, delete on table[\s\S]*?to service_role/.test(migrationSql));
  for (const policy of policiesSql
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.startsWith('create policy'))) {
    const role = / to ([a-z_]+) /.exec(policy)?.[1];
    assert.equal(role, 'authenticated', `policies target \`authenticated\` only: ${policy.slice(0, 70)}`);
  }
});

test('isolation: the analytics handler only ever scopes queries by the verified caller', () => {
  const source = readFileSync(`${ROOT}api/analytics/overview.js`, 'utf8');
  const calls = source.match(/(?:select|count)\(/g) || [];

  assert.ok(source.includes('const user = await requireUser(req)'));
  assert.ok(calls.length >= 6, 'the handler reads logs, automations and the account');
  assert.ok(
    source.includes('user_id: `eq.${user.id}`'),
    'every filter set is built from the authenticated user id'
  );
  // A caller-supplied id must never reach a filter.
  assert.equal(/searchParams\.get\(['"]user_id['"]\)/.test(source), false);
  assert.equal(/\b(?:req\.(?:body|query)|body|query)\??\.user_id\b/.test(source), false);
  assert.equal(/user_id:\s*['"`]\$\{/.test(source), false);
});

test('analytics page: the range switch and the retry stay wired to the loader', () => {
  const source = readFileSync(`${ROOT}js/pages/analytics.js`, 'utf8');

  // The switch lives in the page header, outside the host that each load
  // replaces. A delegated listener on the page root is what keeps 7d/30d/90d/all
  // clickable after a load, an empty result or a failure.
  assert.ok(source.includes("root.addEventListener('click', onClick)"), 'clicks are delegated from the page root');
  assert.ok(source.includes("event.target.closest('[data-range]')"));
  assert.ok(source.includes("event.target.closest('[data-retry]')"));
  assert.ok(source.includes('return () => root.removeEventListener'), 'the listener is removed on navigation');
  assert.equal(/host\.querySelectorAll\('\[data-range\]'\)/.test(source), false, 'the switch is not looked up inside the data host');

  // A failed load must stay recoverable and must not pretend to have data.
  assert.ok(source.includes('data-retry'));
  assert.ok(source.includes('Could not load analytics'));
  assert.ok(source.includes('renderEmpty(host'), 'an empty range renders the empty state, not zeros as data');
});

/* -------------------------------- utilities ------------------------------- */

/** Makes PostgREST refuse the given tables exactly as a missing GRANT does. */
function refuseTables(tables) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input.toString());
    const method = String(init.method || 'GET').toUpperCase();
    const table = url.pathname.startsWith('/rest/v1/') ? url.pathname.split('/')[3] : '';
    if (table && tables.includes(table)) {
      return method === 'HEAD'
        ? new Response(null, { status: 403 })
        : new Response(JSON.stringify({ code: '42501', message: `permission denied for table ${table}` }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          });
    }
    return original(input, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}

/** Collects console.error output while `run` executes. */
async function captureErrors(run) {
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
