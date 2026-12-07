import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTestEnv } from './helpers.js';
import { createFakeBackend } from './webhook-store.js';
import { createSignedState, decryptSecret } from '../api/_lib/crypto.js';
import { resetRateLimits } from '../api/_lib/rate-limit.js';
import { requireInstagramAccount } from '../api/_lib/auth.js';
import { buildAuthorizeUrl, oauthConfigBinding, getMedia, getComments, sendPrivateReply } from '../api/_lib/meta.js';
import connect from '../api/_lib/handlers/auth/instagram-connect.js';
import callback from '../api/_lib/handlers/auth/instagram-callback.js';
import getAccount from '../api/_lib/handlers/instagram/get-account.js';
import { getConfigStatus, getEnv } from '../api/_lib/env.js';

const IG_ID = '17841400000000001';
const required = ['instagram_basic', 'instagram_manage_comments', 'instagram_manage_messages'];

function invoke(handler, { method = 'GET', url, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
      end(data) { resolve({ status: this.statusCode, headers: this.headers, body: data && JSON.parse(data) }); },
    };
    const req = { method, url, body, headers, socket: { remoteAddress: '127.0.0.1' } };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

function setup({ ids = [IG_ID], tokenType = 'SYSTEM_USER', appId = '1234567890', expiresAt = 0, scopes = required } = {}) {
  const env = applyTestEnv({ META_LOGIN_CONFIG_ID: '987654321', META_GRAPH_API_VERSION: '26.0' });
  resetRateLimits();
  const backend = createFakeBackend();
  const fallback = globalThis.fetch;
  const metaCalls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.hostname !== 'graph.facebook.com') return fallback(input, options);
    metaCalls.push({ url, options });
    const path = url.pathname;
    let result;
    if (path.endsWith('/oauth/access_token')) result = { access_token: 'unified-token' };
    else if (path.endsWith('/debug_token')) result = { data: { is_valid: true, app_id: appId, type: tokenType, expires_at: expiresAt, scopes } };
    else if (path.endsWith('/me/assigned_instagram_accounts')) result = { data: ids.map((id) => ({ id })) };
    else if (path === `/v26.0/${IG_ID}`) result = { id: IG_ID, username: 'creator' };
    else if (path.endsWith('/subscribed_apps')) result = { success: true };
    else if (path.endsWith('/media') || path.endsWith('/comments')) result = { data: [] };
    else if (path.endsWith('/messages')) result = { message_id: 'mid' };
    else throw new Error(`Unexpected Meta path: ${path}`);
    return new Response(JSON.stringify(result), { status: 200 });
  };
  return { env, backend, metaCalls };
}

async function start() {
  const result = await invoke(connect, {
    method: 'POST', url: '/api/auth/instagram-connect',
    headers: { authorization: 'Bearer valid-access-token', 'content-type': 'application/json' }, body: {},
  });
  assert.equal(result.status, 200);
  return result;
}

async function finish(state, cookie = `instaflow_oauth_state=${state}`) {
  return invoke(callback, {
    url: `/api/auth/instagram-callback?code=one-time-code&state=${encodeURIComponent(state)}`,
    headers: { cookie },
  });
}

test('Unified Login uses config_id and completes a server-side system-user connection', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const { env, backend, metaCalls } = setup();
    const started = await start();
    const url = new URL(started.body.data.authorizeUrl);
    assert.equal(url.origin, 'https://www.facebook.com');
    assert.equal(url.pathname, '/v26.0/dialog/oauth');
    assert.equal(url.searchParams.get('config_id'), '987654321');
    assert.equal(url.searchParams.get('client_id'), env.META_APP_ID);
    assert.equal(url.searchParams.get('redirect_uri'), env.META_REDIRECT_URI);
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.equal(url.searchParams.get('override_default_response_type'), 'true');
    assert.equal(url.searchParams.has('scope'), false);
    assert.ok(!started.body.data.authorizeUrl.includes(env.META_APP_SECRET));
    assert.match(started.headers['set-cookie'], /HttpOnly/);
    assert.match(started.headers['set-cookie'], /Secure/);
    const state = url.searchParams.get('state');

    const denied = await finish(state, 'instaflow_oauth_state=forged');
    assert.match(denied.headers.location, /reason=invalid_state/);
    assert.equal(metaCalls.length, 0);
    const result = await finish(state);
    assert.match(result.headers.location, /instagram=connected/);
    assert.match(result.headers['set-cookie'], /Max-Age=0/);
    const [exchange, debug, discovery, profile, subscription] = metaCalls;
    assert.equal(exchange.url.pathname, '/v26.0/oauth/access_token');
    assert.equal(exchange.url.searchParams.get('redirect_uri'), env.META_REDIRECT_URI);
    assert.equal(exchange.url.searchParams.get('client_secret'), env.META_APP_SECRET);
    assert.equal(exchange.url.searchParams.get('code'), 'one-time-code');
    assert.equal(debug.url.pathname, '/v26.0/debug_token');
    assert.equal(debug.options.headers.Authorization, `Bearer ${env.META_APP_ID}|${env.META_APP_SECRET}`);
    assert.equal(discovery.url.pathname, '/v26.0/me/assigned_instagram_accounts');
    assert.equal(profile.url.pathname, `/v26.0/${IG_ID}`);
    assert.equal(subscription.url.pathname, `/v26.0/${IG_ID}/subscribed_apps`);
    assert.equal(subscription.options.headers.Authorization, 'Bearer unified-token');
    assert.ok(subscription.url.searchParams.get('appsecret_proof'));
    const [account] = backend.db.instagram_accounts;
    assert.equal(account.api_mode, 'unified');
    assert.equal(account.ig_user_id, IG_ID);
    assert.equal(account.token_expires_at, null);
    assert.deepEqual(account.scopes, required);
    assert.equal(decryptSecret(account.access_token_encrypted), 'unified-token');
    assert.equal(account.webhook_subscribed, true);
    assert.ok(!JSON.stringify(result).includes('unified-token'));

    // New connections use explicit Instagram IDs on Facebook Graph for media,
    // comments and replies, even if the deployment later switches back to Instagram Login.
    delete process.env.META_LOGIN_CONFIG_ID;
    const saved = await requireInstagramAccount('user-1');
    await getMedia(saved.accessToken, { mode: saved.api_mode, igUserId: saved.ig_user_id });
    await getComments(saved.accessToken, '17890000000000001', { mode: saved.api_mode });
    await sendPrivateReply(saved.accessToken, IG_ID, '17900000000000001', 'hello', saved.api_mode);
    assert.deepEqual(metaCalls.slice(-3).map((call) => call.url.pathname), [
      `/v26.0/${IG_ID}/media`, '/v26.0/17890000000000001/comments', `/v26.0/${IG_ID}/messages`,
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.META_LOGIN_CONFIG_ID;
  }
});

test('Unified callback refuses missing or ambiguous assets and invalid token types', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const [fixture, expected] of [
      [{ ids: [] }, /reason=no_instagram_account/],
      [{ ids: [IG_ID, '17841400000000002'] }, /reason=multiple_instagram_accounts/],
      [{ tokenType: 'USER' }, /reason=token_inspection_failed/],
      [{ appId: '999999' }, /reason=token_inspection_failed/],
    ]) {
      const { backend } = setup(fixture);
      const state = createSignedState({ uid: 'user-1', mode: 'unified', binding: oauthConfigBinding() });
      const result = await finish(state);
      if (expected) assert.match(result.headers.location, expected);
      else assert.equal(result.status, 502);
      assert.equal(backend.db.instagram_accounts.length, 0);
    }
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.META_LOGIN_CONFIG_ID;
  }
});

test('legacy Instagram Login remains available and state cannot switch flows', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const { backend, metaCalls } = setup();
    const state = createSignedState({ uid: 'user-1', mode: 'instagram' });
    const wrongFlow = await finish(state);
    assert.match(wrongFlow.headers.location, /reason=invalid_state/);
    assert.equal(metaCalls.length, 0);
    assert.equal(backend.db.instagram_accounts.length, 0);
    delete process.env.META_LOGIN_CONFIG_ID;
    const url = new URL(buildAuthorizeUrl(state));
    assert.equal(url.hostname, 'www.instagram.com');
    assert.ok(url.searchParams.get('scope').includes('instagram_business_basic'));
    assert.equal(url.searchParams.has('config_id'), false);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.META_LOGIN_CONFIG_ID;
  }
});

test('expiring system-user tokens are not sent to the Instagram refresh endpoint', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const { backend, metaCalls } = setup({ expiresAt: Math.floor(Date.now() / 1000) + 86400, scopes: ['instagram_basic'] });
    const state = createSignedState({ uid: 'user-1', mode: 'unified', binding: oauthConfigBinding() });
    const result = await finish(state);
    assert.match(result.headers.location, /instagram=connected/);
    assert.ok(backend.db.instagram_accounts[0].token_expires_at);
    assert.deepEqual(backend.db.instagram_accounts[0].scopes, ['instagram_basic']);
    assert.ok(backend.db.notifications.some((row) => row.type === 'permission_issue'));
    const accountResponse = await invoke(getAccount, {
      url: '/api/instagram/get-account', headers: { authorization: 'Bearer valid-access-token' },
    });
    assert.deepEqual(accountResponse.body.data.account.missingScopes, ['instagram_manage_comments', 'instagram_manage_messages']);
    assert.equal(accountResponse.body.data.can.manageMessages, false);
    assert.equal(accountResponse.body.data.can.manageComments, false);
    const count = metaCalls.length;
    await requireInstagramAccount('user-1');
    assert.equal(metaCalls.length, count);
    assert.ok(!backend.calls.fetch.some((call) => call.url.includes('refresh_access_token')));
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.META_LOGIN_CONFIG_ID;
  }
});

test('expired, tampered or configuration-mismatched state never reaches Meta', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const { metaCalls } = setup();
    const binding = oauthConfigBinding();
    const stale = createSignedState({ uid: 'user-1', mode: 'unified', binding, t: Date.now() - 11 * 60_000 });
    const signed = createSignedState({ uid: 'user-1', mode: 'unified', binding });
    const parts = signed.split('.');
    const altered = `${parts[0]}.${parts[1][0] === 'A' ? 'B' : 'A'}${parts[1].slice(1)}`;
    for (const state of [stale, altered]) {
      const response = await finish(state);
      assert.match(response.headers.location, /reason=invalid_state/);
    }
    process.env.META_LOGIN_CONFIG_ID = '111222333';
    const changed = await finish(signed);
    assert.match(changed.headers.location, /reason=invalid_state/);
    assert.equal(metaCalls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.META_LOGIN_CONFIG_ID;
  }
});

test('rejected authorization does not exchange a code or mutate existing account', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const { backend, metaCalls } = setup();
    backend.db.instagram_accounts.push({ id: 'existing', user_id: 'user-1', status: 'connected' });
    const state = createSignedState({ uid: 'user-1', mode: 'unified', binding: oauthConfigBinding() });
    const result = await invoke(callback, {
      url: `/api/auth/instagram-callback?error=access_denied&state=${encodeURIComponent(state)}`,
      headers: { cookie: `instaflow_oauth_state=${state}` },
    });
    assert.match(result.headers.location, /reason=access_denied/);
    assert.match(result.headers['set-cookie'], /Max-Age=0/);
    assert.equal(metaCalls.length, 0);
    assert.equal(backend.db.instagram_accounts[0].status, 'connected');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.META_LOGIN_CONFIG_ID;
  }
});


test('Unified configuration rejects a malformed configuration ID', () => {
  try {
    applyTestEnv({ META_LOGIN_CONFIG_ID: 'not-a-numeric-id' });
    assert.ok(getConfigStatus().invalid.includes('META_LOGIN_CONFIG_ID'));
    assert.throws(() => getEnv(), (error) => error.invalid.includes('META_LOGIN_CONFIG_ID'));
  } finally {
    delete process.env.META_LOGIN_CONFIG_ID;
  }
});
