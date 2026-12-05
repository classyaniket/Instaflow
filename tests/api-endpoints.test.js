/**
 * End-to-end tests for every public API endpoint, driven through the real
 * entry points that Vercel deploys:
 *
 *   /api/config                      api/config.js
 *   /api/auth/*                      api/auth/[action].js        (3 endpoints)
 *   /api/automations/*               api/automations/[action].js (5 endpoints)
 *   /api/instagram/*                 api/instagram/[action].js   (6 endpoints)
 *   /api/analytics/overview          api/analytics/overview.js
 *   /api/webhooks/instagram          api/webhooks/instagram.js
 *
 * The point is routing: each original URL must still reach the same handler,
 * with the same authentication, validation, rate limiting and side effects.
 * Supabase and Instagram are replaced by the in-memory backend in
 * tests/webhook-store.js — nothing here is mocked inside the handlers.
 */

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { applyTestEnv } from './helpers.js';
import { createFakeBackend } from './webhook-store.js';

const env = applyTestEnv();

const { default: config } = await import('../api/config.js');
const { default: authRouter } = await import('../api/auth/[action].js');
const { default: automationsRouter } = await import('../api/automations/[action].js');
const { default: instagramRouter } = await import('../api/instagram/[action].js');
const { default: analytics } = await import('../api/analytics/overview.js');
const { default: webhook } = await import('../api/webhooks/instagram.js');
const { encryptSecret, decryptSecret, createSignedState } = await import('../api/_lib/crypto.js');
const { resetRateLimits } = await import('../api/_lib/rate-limit.js');

const IG_USER_ID = '17841400000000001';
const MEDIA_ID = '17890000000000001';
const COMMENT_ID = '17900000000000001';
const AUTOMATION_ID = '11111111-1111-4111-8111-111111111111';
const CONVERSATION_ID = '22222222-2222-4222-8222-222222222222';
const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000000';
const ACCESS_TOKEN = 'valid-access-token';

const AUTH = { authorization: `Bearer ${ACCESS_TOKEN}`, 'content-type': 'application/json' };
const JSON_HEADERS = { 'content-type': 'application/json' };

/** Shape of a pre-2025 Supabase key: a JWT whose payload carries a `role` claim. */
function legacyJwt(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role, iss: 'supabase' })}.signature`;
}

/* -------------------------------- harness ------------------------------- */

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
          /* plain-text responses are allowed */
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

function buildBackend({ accounts, automations, tables = {}, comments, media, subscribe } = {}) {
  const now = Date.now();
  return createFakeBackend({
    subscribe,
    accounts: accounts ?? [
      {
        id: 'acc-1',
        user_id: 'user-1',
        ig_user_id: IG_USER_ID,
        username: 'demo_creator',
        account_type: 'MEDIA_CREATOR',
        profile_picture_url: 'https://example.com/avatar.jpg',
        followers_count: 1200,
        media_count: 12,
        access_token_encrypted: encryptSecret('fixture-token'),
        token_expires_at: new Date(now + 30 * 86_400_000).toISOString(),
        status: 'connected',
        webhook_subscribed: false,
        webhook_subscribed_at: null,
        webhook_last_error: 'previous failure',
        scopes: ['instagram_business_basic', 'instagram_business_manage_comments', 'instagram_business_manage_messages'],
        connected_at: new Date(now - 10 * 86_400_000).toISOString(),
        last_refreshed_at: new Date(now - 86_400_000).toISOString(),
        last_error: null,
      },
    ],
    automations: automations ?? [
      {
        id: AUTOMATION_ID,
        user_id: 'user-1',
        instagram_account_id: 'acc-1',
        name: 'Send the guide',
        keywords: ['link'],
        matching_rule: 'any',
        reply_text: 'Here is your guide',
        resource_url: 'https://example.com/guide',
        media_id: MEDIA_ID,
        is_active: true,
        times_triggered: 0,
        last_triggered_at: null,
        last_error: null,
        created_at: new Date(now - 5 * 86_400_000).toISOString(),
        updated_at: new Date(now - 86_400_000).toISOString(),
      },
    ],
    media: media ?? {
      [MEDIA_ID]: {
        id: MEDIA_ID,
        caption: 'Launch post',
        media_type: 'IMAGE',
        media_product_type: 'FEED',
        media_url: 'https://example.com/media.jpg',
        thumbnail_url: 'https://example.com/thumb.jpg',
        permalink: 'https://instagram.com/p/demo',
        timestamp: new Date(now - 2 * 86_400_000).toISOString(),
        comments_count: 2,
        like_count: 42,
      },
    },
    comments: comments ?? {
      [COMMENT_ID]: {
        id: COMMENT_ID,
        text: 'LINK please',
        username: 'creatorfan',
        timestamp: new Date(now - 60_000).toISOString(),
        media: { id: MEDIA_ID, media_product_type: 'FEED' },
      },
    },
    tables: {
      conversations: [
        {
          id: CONVERSATION_ID,
          user_id: 'user-1',
          instagram_account_id: 'acc-1',
          participant_igsid: '777001',
          participant_username: 'creatorfan',
          unread_count: 1,
          last_message_at: new Date(now - 60_000).toISOString(),
          last_message_preview: 'Do you ship to India?',
          can_reply: true,
        },
      ],
      messages: [
        {
          id: 'msg-inbound-1',
          user_id: 'user-1',
          instagram_account_id: 'acc-1',
          conversation_id: CONVERSATION_ID,
          ig_message_id: 'mid.inbound.1',
          direction: 'inbound',
          sender_igsid: '777001',
          recipient_igsid: IG_USER_ID,
          text: 'Do you ship to India?',
          sent_at: new Date(now - 60_000).toISOString(),
        },
      ],
      ...tables,
    },
  });
}

beforeEach(() => {
  resetRateLimits();
});

/* --------------------------------- config -------------------------------- */

test('GET /api/config returns browser-safe configuration and no secrets', async () => {
  buildBackend();
  const response = await invoke(config, { url: '/api/config' });

  assert.equal(response.status, 200);
  assert.equal(response.json.ok, true);
  assert.equal(response.json.data.configured, true);
  assert.equal(response.json.data.supabaseUrl, 'https://test-project.supabase.co');
  assert.equal(response.json.data.supabasePublishableKey, 'test-publishable-key');
  // Deprecated alias for clients cached by the previous deployment.
  assert.equal(response.json.data.supabaseAnonKey, 'test-publishable-key');
  assert.deepEqual(response.json.data.setupMissing, []);
  assert.deepEqual(response.json.data.setupInvalid, []);
  assert.equal(response.json.data.graphApiVersionLabel, 'v27.0');
  assert.equal(response.headers['cache-control'], 'no-store, max-age=0');
  // Server-only values never leave the function.
  assert.ok(!response.text.includes('test-secret-key'));
  assert.ok(!response.text.includes(env.META_APP_SECRET));
  assert.ok(!response.text.includes(env.META_WEBHOOK_VERIFY_TOKEN));
  assert.ok(!response.text.includes(env.ENCRYPTION_KEY));
});

test('GET /api/config never hands the secret key to the browser', async () => {
  buildBackend();
  const secret = 'sb_secret_do-not-leak-this-value';
  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: secret });

  try {
    const response = await invoke(config, { url: '/api/config' });

    assert.equal(response.status, 200);
    assert.equal(response.json.data.configured, false);
    assert.equal(response.json.data.supabasePublishableKey, null);
    assert.equal(response.json.data.supabaseAnonKey, null);
    assert.equal(response.json.data.supabaseUrl, null);
    assert.deepEqual(response.json.data.setupInvalid, ['SUPABASE_PUBLISHABLE_KEY']);
    assert.ok(!response.text.includes(secret));
    assert.ok(!response.text.includes('do-not-leak-this-value'));
  } finally {
    applyTestEnv();
  }
});

test('a legacy service_role JWT in the publishable slot is refused as well', async () => {
  buildBackend();
  const legacySecret = legacyJwt('service_role');
  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: legacySecret });

  try {
    const response = await invoke(config, { url: '/api/config' });
    assert.equal(response.json.data.configured, false);
    assert.equal(response.json.data.supabasePublishableKey, null);
    assert.deepEqual(response.json.data.setupInvalid, ['SUPABASE_PUBLISHABLE_KEY']);
    assert.ok(!response.text.includes(legacySecret));
  } finally {
    applyTestEnv();
  }
});

test('a publishable key in the secret slot is refused before any query runs', async () => {
  const backend = buildBackend();
  applyTestEnv({ SUPABASE_SECRET_KEY: 'sb_publishable_not-a-secret' });

  try {
    const response = await invoke(automationsRouter, {
      method: 'GET',
      url: '/api/automations/list',
      headers: AUTH,
    });
    assert.equal(response.status, 503);
    assert.equal(response.json.error.code, 'SETUP_REQUIRED');
    assert.deepEqual(response.json.error.details.invalid, ['SUPABASE_SECRET_KEY']);
    // Authentication against Supabase was never attempted.
    assert.equal(backend.calls.fetch.length, 0);
  } finally {
    applyTestEnv();
  }
});

test('legacy anon / service_role JWT keys are still accepted in the right slots', async () => {
  const backend = buildBackend();
  applyTestEnv({
    SUPABASE_PUBLISHABLE_KEY: legacyJwt('anon'),
    SUPABASE_SECRET_KEY: legacyJwt('service_role'),
  });

  try {
    const response = await invoke(config, { url: '/api/config' });
    assert.equal(response.json.data.configured, true);
    assert.equal(response.json.data.supabasePublishableKey, legacyJwt('anon'));

    const list = await invoke(automationsRouter, { method: 'GET', url: '/api/automations/list', headers: AUTH });
    assert.equal(list.status, 200);
    assert.equal(list.json.data.automations.length, 1);
    const authCall = backend.calls.fetch.find((call) => call.url.endsWith('/auth/v1/user'));
    assert.ok(authCall, 'the request was authenticated');
    assert.equal(authCall.apikey, legacyJwt('anon'));
  } finally {
    applyTestEnv();
  }
});

test('each Supabase key is used only for its purpose', async () => {
  const backend = buildBackend();
  const list = await invoke(automationsRouter, { url: '/api/automations/list?status=all&limit=10', headers: AUTH });
  assert.equal(list.status, 200);

  // Token verification uses the publishable key plus the caller's access token.
  const authCall = backend.calls.fetch.find((call) => call.url.endsWith('/auth/v1/user'));
  assert.ok(authCall, 'the request was authenticated');
  assert.equal(authCall.apikey, 'test-publishable-key');
  assert.equal(authCall.authorization, `Bearer ${ACCESS_TOKEN}`);

  // Table access uses the secret key and nothing else. A key that is undefined
  // or renamed fails here, because the fake backend rejects keyless requests.
  const dataCalls = backend.calls.fetch.filter((call) => call.url.includes('/rest/v1/'));
  assert.ok(dataCalls.length > 0, 'the handler queried the database');
  for (const call of dataCalls) {
    assert.equal(call.apikey, 'test-secret-key', call.url);
    assert.equal(call.authorization, 'Bearer test-secret-key', call.url);
  }

  // The browser key never authorises data access.
  const withPublishable = backend.calls.fetch.filter((call) => call.apikey === 'test-publishable-key');
  assert.deepEqual(withPublishable.map((call) => new URL(call.url).pathname), ['/auth/v1/user']);
});

test('until the Meta credentials are configured the deployment fails closed', async () => {
  buildBackend();
  // What the operator has today: Supabase + webhook token + encryption key set,
  // the three Meta app variables still missing.
  applyTestEnv({ META_APP_ID: undefined, META_APP_SECRET: undefined, META_REDIRECT_URI: undefined });

  try {
    const status = await invoke(config, { url: '/api/config' });
    assert.equal(status.status, 200);
    assert.equal(status.json.data.configured, false);
    assert.deepEqual(status.json.data.setupMissing, ['META_APP_ID', 'META_APP_SECRET', 'META_REDIRECT_URI']);
    // No Supabase values are published while the deployment is incomplete.
    assert.equal(status.json.data.supabaseUrl, null);
    assert.equal(status.json.data.supabasePublishableKey, null);
    assert.ok(!status.text.includes('test-publishable-key'));
    assert.ok(!status.text.includes('test-secret-key'));
    assert.ok(!status.text.includes(env.META_WEBHOOK_VERIFY_TOKEN));

    // Every entry point refuses to do anything, naming only the variables.
    const probes = [
      [authRouter, 'POST', '/api/auth/instagram-connect', { authorization: `Bearer ${ACCESS_TOKEN}`, ...JSON_HEADERS }],
      [authRouter, 'GET', '/api/auth/instagram-callback?code=x&state=y', {}],
      [authRouter, 'POST', '/api/auth/disconnect', { authorization: `Bearer ${ACCESS_TOKEN}`, ...JSON_HEADERS }],
      [automationsRouter, 'GET', '/api/automations/list', { authorization: `Bearer ${ACCESS_TOKEN}` }],
      [instagramRouter, 'GET', '/api/instagram/get-account', { authorization: `Bearer ${ACCESS_TOKEN}` }],
      [instagramRouter, 'POST', '/api/instagram/subscribe-webhooks', { authorization: `Bearer ${ACCESS_TOKEN}`, ...JSON_HEADERS }],
      [analytics, 'GET', '/api/analytics/overview', { authorization: `Bearer ${ACCESS_TOKEN}` }],
    ];
    for (const [handler, method, url, headers] of probes) {
      const response = await invoke(handler, { method, url, headers, body: method === 'POST' ? {} : undefined });
      assert.equal(response.status, 503, `${method} ${url}`);
      assert.equal(response.json.error.code, 'SETUP_REQUIRED');
      assert.deepEqual(response.json.error.details.missing, ['META_APP_ID', 'META_APP_SECRET', 'META_REDIRECT_URI']);
      assert.ok(!response.text.includes(env.META_WEBHOOK_VERIFY_TOKEN));
      assert.ok(!response.text.includes(env.ENCRYPTION_KEY));
    }

    // The webhook refuses the verification handshake instead of echoing anything.
    const url = new URL('https://instaflow.test/api/webhooks/instagram');
    url.searchParams.set('hub.mode', 'subscribe');
    url.searchParams.set('hub.verify_token', env.META_WEBHOOK_VERIFY_TOKEN);
    url.searchParams.set('hub.challenge', '1158201444');
    const handshake = await webhook(new Request(url, { method: 'GET' }));
    const body = await handshake.text();
    assert.equal(handshake.status, 503);
    assert.ok(!body.includes('1158201444'));
    assert.ok(!body.includes(env.META_WEBHOOK_VERIFY_TOKEN));
  } finally {
    applyTestEnv();
  }
});

/* ---------------------------------- auth --------------------------------- */

test('POST /api/auth/instagram-connect returns the authorize URL and binds the state cookie', async () => {
  buildBackend();
  const response = await invoke(authRouter, {
    method: 'POST',
    url: '/api/auth/instagram-connect',
    headers: AUTH,
    body: {},
  });

  assert.equal(response.status, 200);
  const authorizeUrl = new URL(response.json.data.authorizeUrl);
  assert.equal(`${authorizeUrl.origin}${authorizeUrl.pathname}`, 'https://www.instagram.com/oauth/authorize');
  assert.equal(authorizeUrl.searchParams.get('client_id'), '1234567890');
  assert.equal(authorizeUrl.searchParams.get('redirect_uri'), 'https://instaflow.test/api/auth/instagram-callback');
  assert.equal(
    authorizeUrl.searchParams.get('scope'),
    'instagram_business_basic,instagram_business_manage_comments,instagram_business_manage_messages'
  );
  assert.equal(response.json.data.graphApiVersion, 'v27.0');

  const cookie = response.headers['set-cookie'];
  assert.match(cookie, /^instaflow_oauth_state=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Max-Age=600/);
  // The signed state in the URL is the one bound to the HttpOnly cookie.
  assert.equal(cookie.split(';')[0].split('=')[1], authorizeUrl.searchParams.get('state'));
  assert.ok(!response.text.includes(env.META_APP_SECRET));
});

test('GET /api/auth/instagram-callback completes the connection through the router', async () => {
  const backend = buildBackend({ accounts: [], automations: [] });
  const state = createSignedState({ uid: 'user-1' });
  const response = await invoke(authRouter, {
    url: `/api/auth/instagram-callback?code=auth-code-1&state=${encodeURIComponent(state)}#_=_`,
    headers: { cookie: `instaflow_oauth_state=${state}` },
  });

  assert.equal(response.status, 302);
  assert.match(response.headers.location, /^https:\/\/instaflow\.test\/settings\?/);
  assert.match(response.headers.location, /instagram=connected/);
  assert.match(response.headers['set-cookie'], /^instaflow_oauth_state=;.*Max-Age=0/);

  const [account] = backend.db.instagram_accounts;
  assert.equal(account.user_id, 'user-1');
  assert.equal(account.ig_user_id, IG_USER_ID);
  assert.equal(account.status, 'connected');
  assert.equal(account.webhook_subscribed, true);
  // The long-lived token is encrypted at rest, never stored in plaintext.
  assert.notEqual(account.access_token_encrypted, 'long-lived-token');
  assert.equal(decryptSecret(account.access_token_encrypted), 'long-lived-token');
  assert.equal(backend.calls.subscribed.length, 1);
  assert.ok(!response.headers.location.includes('long-lived-token'));
});

test('GET /api/auth/instagram-callback aborts a forged state before any token exchange', async () => {
  const backend = buildBackend({ accounts: [], automations: [] });
  const state = createSignedState({ uid: 'user-1' });
  const response = await invoke(authRouter, {
    url: `/api/auth/instagram-callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
    headers: { cookie: 'instaflow_oauth_state=forged' },
  });

  assert.equal(response.status, 302);
  assert.match(response.headers.location, /instagram=error/);
  assert.match(response.headers.location, /reason=invalid_state/);
  assert.equal(backend.calls.oauth.length, 0);
  assert.equal(backend.calls.subscribed.length, 0);
  assert.equal(backend.db.instagram_accounts.length, 0);
});

test('POST /api/auth/disconnect deletes the stored token and pauses automations', async () => {
  const backend = buildBackend();
  const response = await invoke(authRouter, { method: 'POST', url: '/api/auth/disconnect', headers: AUTH, body: {} });

  assert.equal(response.status, 200);
  assert.equal(response.json.data.disconnected, 1);
  assert.equal(response.json.data.username, 'demo_creator');

  const [account] = backend.db.instagram_accounts;
  assert.equal(account.status, 'disconnected');
  assert.equal(account.access_token_encrypted, null);
  assert.equal(backend.db.automations[0].is_active, false);
  assert.equal(backend.db.notifications.length, 1);
});

/* ------------------------------ automations ------------------------------ */

test('GET /api/automations/list returns only the caller\'s automations with real counts', async () => {
  const backend = buildBackend();
  backend.db.automations.push({
    id: '99999999-9999-4999-8999-999999999999',
    user_id: 'user-2',
    instagram_account_id: 'acc-2',
    name: 'Someone else',
    keywords: ['x'],
    matching_rule: 'any',
    reply_text: 'x',
    media_id: MEDIA_ID,
    is_active: true,
  });

  const response = await invoke(automationsRouter, { url: '/api/automations/list?status=all&limit=10', headers: AUTH });

  assert.equal(response.status, 200);
  assert.equal(response.json.data.automations.length, 1);
  assert.equal(response.json.data.automations[0].name, 'Send the guide');
  assert.deepEqual(response.json.data.page, { total: 1, limit: 10, offset: 0, hasMore: false });
  assert.deepEqual(response.json.data.summary, { total: 1, active: 1, inactive: 0 });

  const filtered = await invoke(automationsRouter, { url: '/api/automations/list?status=inactive', headers: AUTH });
  assert.equal(filtered.json.data.automations.length, 0);

  const invalid = await invoke(automationsRouter, { url: '/api/automations/list?status=maybe', headers: AUTH });
  assert.equal(invalid.status, 400);
});

test('POST /api/automations/create validates input and verifies the media with Instagram', async () => {
  const backend = buildBackend();

  const created = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/create',
    headers: AUTH,
    body: {
      name: 'New automation',
      media_id: MEDIA_ID,
      keywords: ['Guide', 'guide', 'LINK'],
      matching_rule: 'any',
      reply_text: 'Here you go',
      resource_url: 'https://example.com/guide',
      is_active: true,
    },
  });

  assert.equal(created.status, 201);
  assert.equal(created.json.data.automation.name, 'New automation');
  assert.equal(created.json.data.automation.user_id, 'user-1');
  assert.equal(created.json.data.automation.instagram_account_id, 'acc-1');
  assert.equal(created.json.data.automation.media_permalink, 'https://instagram.com/p/demo');
  assert.deepEqual(created.json.data.automation.keywords, ['Guide', 'LINK']); // de-duplicated
  // The media id was verified against Instagram, not trusted from the browser.
  assert.ok(backend.calls.graphGet.some((call) => call.id === MEDIA_ID));

  const invalid = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/create',
    headers: AUTH,
    body: { name: 'Bad', media_id: 'abc', keywords: [], matching_rule: 'nope', reply_text: '', is_active: true },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.error.code, 'BAD_REQUEST');
  assert.ok(invalid.json.error.details.fields.media_id);

  const unknownMedia = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/create',
    headers: AUTH,
    body: { name: 'Bad', media_id: '99999999999999999', keywords: ['x'], matching_rule: 'any', reply_text: 'x', is_active: true },
  });
  assert.equal(unknownMedia.status, 400);
  assert.ok(unknownMedia.json.error.details.fields.media_id);
});

test('POST /api/automations/update applies a partial patch and enforces ownership', async () => {
  const backend = buildBackend();

  const updated = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/update',
    headers: AUTH,
    body: { id: AUTOMATION_ID, reply_text: 'Updated reply' },
  });

  assert.equal(updated.status, 200);
  assert.equal(updated.json.data.automation.reply_text, 'Updated reply');
  assert.equal(updated.json.data.automation.name, 'Send the guide'); // untouched
  assert.equal(backend.db.automations[0].reply_text, 'Updated reply');

  const notFound = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/update',
    headers: AUTH,
    body: { id: UNKNOWN_UUID, reply_text: 'x' },
  });
  assert.equal(notFound.status, 404);

  const badId = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/update',
    headers: AUTH,
    body: { id: 'not-a-uuid', reply_text: 'x' },
  });
  assert.equal(badId.status, 400);
});

test('POST /api/automations/toggle activates and pauses an owned automation', async () => {
  const backend = buildBackend();

  const paused = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/toggle',
    headers: AUTH,
    body: { id: AUTOMATION_ID },
  });
  assert.equal(paused.status, 200);
  assert.equal(paused.json.data.isActive, false);
  assert.equal(backend.db.automations[0].is_active, false);

  const active = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/toggle',
    headers: AUTH,
    body: { id: AUTOMATION_ID, is_active: true },
  });
  assert.equal(active.status, 200);
  assert.equal(active.json.data.isActive, true);
  assert.equal(backend.db.automations[0].is_active, true);

  const notFound = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/toggle',
    headers: AUTH,
    body: { id: UNKNOWN_UUID },
  });
  assert.equal(notFound.status, 404);
});

test('POST and DELETE /api/automations/delete remove an owned automation', async () => {
  const backend = buildBackend();

  const deleted = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/delete',
    headers: AUTH,
    body: { id: AUTOMATION_ID },
  });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.json.data.deleted, true);
  assert.equal(deleted.json.data.name, 'Send the guide');
  assert.equal(backend.db.automations.length, 0);

  // The same endpoint also answers DELETE with ?id= (no body).
  const backend2 = buildBackend();
  const removed = await invoke(automationsRouter, {
    method: 'DELETE',
    url: `/api/automations/delete?id=${AUTOMATION_ID}`,
    headers: AUTH,
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.data.deleted, true);
  assert.equal(backend2.db.automations.length, 0);

  const notFound = await invoke(automationsRouter, {
    method: 'POST',
    url: '/api/automations/delete',
    headers: AUTH,
    body: { id: UNKNOWN_UUID },
  });
  assert.equal(notFound.status, 404);
});

/* -------------------------------- analytics ------------------------------ */

test('GET /api/analytics/overview returns metrics from rows this app recorded', async () => {
  const now = Date.now();
  buildBackend({
    tables: {
      automation_logs: [
        { id: 'log-1', user_id: 'user-1', automation_id: AUTOMATION_ID, instagram_account_id: 'acc-1', comment_id: COMMENT_ID, status: 'sent', created_at: new Date(now - 86_400_000).toISOString() },
        { id: 'log-2', user_id: 'user-1', automation_id: AUTOMATION_ID, instagram_account_id: 'acc-1', comment_id: '17900000000000002', status: 'failed', created_at: new Date(now - 86_400_000).toISOString() },
        { id: 'log-3', user_id: 'user-2', automation_id: 'other', instagram_account_id: 'acc-2', comment_id: '17900000000000003', status: 'sent', created_at: new Date(now - 86_400_000).toISOString() },
      ],
    },
  });

  const response = await invoke(analytics, { url: '/api/analytics/overview?range=7d', headers: AUTH });

  assert.equal(response.status, 200);
  assert.equal(response.json.data.range, '7d');
  assert.deepEqual(response.json.data.totals, {
    commentsProcessed: 2, // the other user's row is excluded
    repliesSent: 1,
    failed: 1,
    activeAutomations: 1,
    totalAutomations: 1,
  });
  assert.equal(response.json.data.series.length, 1);
  assert.deepEqual(
    { sent: response.json.data.series[0].sent, failed: response.json.data.series[0].failed },
    { sent: 1, failed: 1 }
  );
  assert.equal(response.json.data.perAutomation[0].name, 'Send the guide');
  assert.equal(response.json.data.account.connected, true);
  assert.equal(response.json.data.account.username, 'demo_creator');

  const invalid = await invoke(analytics, { url: '/api/analytics/overview?range=year', headers: AUTH });
  assert.equal(invalid.status, 400);
});

/* -------------------------------- instagram ------------------------------ */

test('GET /api/instagram/get-account returns connection state and never the token', async () => {
  buildBackend();
  const response = await invoke(instagramRouter, { url: '/api/instagram/get-account', headers: AUTH });

  assert.equal(response.status, 200);
  assert.equal(response.json.data.connected, true);
  assert.equal(response.json.data.needsReconnect, false);
  assert.equal(response.json.data.account.username, 'demo_creator');
  assert.equal(response.json.data.account.igUserId, IG_USER_ID);
  assert.equal(response.json.data.account.webhookSubscribed, false);
  assert.deepEqual(response.json.data.account.missingScopes, []);
  assert.equal(response.json.data.can.manageComments, true);
  assert.equal(response.json.data.graphApiVersion, 'v27.0');
  assert.ok(!response.text.includes('fixture-token'));
  assert.ok(!response.text.includes('access_token_encrypted'));

  // No connected account: the UI gets a "not connected" state, not an error.
  buildBackend({ accounts: [], automations: [] });
  const disconnected = await invoke(instagramRouter, { url: '/api/instagram/get-account', headers: AUTH });
  assert.equal(disconnected.status, 200);
  assert.equal(disconnected.json.data.connected, false);
  assert.equal(disconnected.json.data.account, null);
});

test('GET /api/instagram/get-media lists media with this app\'s automation state', async () => {
  buildBackend();
  const response = await invoke(instagramRouter, { url: '/api/instagram/get-media?limit=10', headers: AUTH });

  assert.equal(response.status, 200);
  assert.equal(response.json.data.media.length, 1);
  assert.equal(response.json.data.media[0].id, MEDIA_ID);
  assert.equal(response.json.data.media[0].permalink, 'https://instagram.com/p/demo');
  assert.deepEqual(response.json.data.media[0].automations, { total: 1, active: 1, names: ['Send the guide'] });
  assert.equal(response.json.data.nextCursor, 'cursor-media-2');
  assert.equal(response.json.data.graphApiVersion, 'v27.0');

  const invalid = await invoke(instagramRouter, { url: '/api/instagram/get-media?after=bad%20cursor', headers: AUTH });
  assert.equal(invalid.status, 400);
});

test('GET /api/instagram/get-comments joins comments with private-reply status', async () => {
  buildBackend({
    tables: {
      automation_logs: [
        { id: 'log-1', user_id: 'user-1', instagram_account_id: 'acc-1', comment_id: COMMENT_ID, status: 'sent', error_message: null, processed_at: new Date().toISOString(), automation_id: AUTOMATION_ID },
      ],
    },
  });

  const response = await invoke(instagramRouter, {
    url: `/api/instagram/get-comments?media_id=${MEDIA_ID}&limit=50`,
    headers: AUTH,
  });

  assert.equal(response.status, 200);
  assert.equal(response.json.data.mediaId, MEDIA_ID);
  assert.equal(response.json.data.comments.length, 1);
  assert.equal(response.json.data.comments[0].id, COMMENT_ID);
  assert.equal(response.json.data.comments[0].handling.status, 'sent');

  const invalid = await invoke(instagramRouter, { url: '/api/instagram/get-comments?media_id=abc', headers: AUTH });
  assert.equal(invalid.status, 400);
});

test('POST /api/instagram/create-private-reply sends one reply per comment', async () => {
  const backend = buildBackend();

  const sent = await invoke(instagramRouter, {
    method: 'POST',
    url: '/api/instagram/create-private-reply',
    headers: AUTH,
    body: { comment_id: COMMENT_ID, text: 'Thanks for commenting!' },
  });

  assert.equal(sent.status, 200);
  assert.equal(sent.json.data.sent, true);
  assert.equal(sent.json.data.commentId, COMMENT_ID);
  assert.equal(backend.calls.graphSend.length, 1);
  assert.equal(backend.calls.graphSend[0].recipient.comment_id, COMMENT_ID);
  assert.equal(backend.calls.graphSend[0].message.text, 'Thanks for commenting!');
  assert.equal(backend.calls.graphSend[0].authorization, 'Bearer fixture-token');

  const log = backend.db.automation_logs.find((row) => row.comment_id === COMMENT_ID);
  assert.equal(log.status, 'sent');
  assert.equal(log.user_id, 'user-1');
  assert.equal(backend.db.messages.at(-1).is_private_reply, true);

  // A second reply to the same comment is refused (Meta allows only one).
  const again = await invoke(instagramRouter, {
    method: 'POST',
    url: '/api/instagram/create-private-reply',
    headers: AUTH,
    body: { comment_id: COMMENT_ID, text: 'Again' },
  });
  assert.equal(again.status, 409);
  assert.equal(again.json.error.details.reason, 'already_replied');
  assert.equal(backend.calls.graphSend.length, 1);

  const badId = await invoke(instagramRouter, {
    method: 'POST',
    url: '/api/instagram/create-private-reply',
    headers: AUTH,
    body: { comment_id: 'nope', text: 'x' },
  });
  assert.equal(badId.status, 400);
});

test('POST /api/instagram/create-private-reply refuses comments outside the 7-day window', async () => {
  const backend = buildBackend({
    comments: {
      [COMMENT_ID]: {
        id: COMMENT_ID,
        text: 'LINK please',
        username: 'creatorfan',
        timestamp: new Date(Date.now() - 8 * 86_400_000).toISOString(),
        media: { id: MEDIA_ID },
      },
    },
  });

  const response = await invoke(instagramRouter, {
    method: 'POST',
    url: '/api/instagram/create-private-reply',
    headers: AUTH,
    body: { comment_id: COMMENT_ID, text: 'Too late' },
  });

  assert.equal(response.status, 409);
  assert.equal(response.json.error.details.reason, 'window_expired');
  assert.equal(backend.calls.graphSend.length, 0);
});

test('POST /api/instagram/send-message replies inside the 24-hour window only', async () => {
  const backend = buildBackend();

  const sent = await invoke(instagramRouter, {
    method: 'POST',
    url: '/api/instagram/send-message',
    headers: AUTH,
    body: { conversation_id: CONVERSATION_ID, text: 'Yes, we ship to India.' },
  });

  assert.equal(sent.status, 200);
  assert.equal(sent.json.data.sent, true);
  assert.equal(sent.json.data.conversationId, CONVERSATION_ID);
  assert.equal(backend.calls.graphSend.length, 1);
  assert.equal(backend.calls.graphSend[0].recipient.id, '777001');
  assert.equal(backend.db.conversations[0].unread_count, 0);
  assert.equal(backend.db.messages.at(-1).direction, 'outbound');

  // The window has closed: Meta would reject it, so we refuse before sending.
  const stale = buildBackend({
    tables: {
      messages: [
        {
          id: 'msg-inbound-old',
          user_id: 'user-1',
          instagram_account_id: 'acc-1',
          conversation_id: CONVERSATION_ID,
          ig_message_id: 'mid.inbound.old',
          direction: 'inbound',
          sender_igsid: '777001',
          recipient_igsid: IG_USER_ID,
          text: 'Hello?',
          sent_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
        },
      ],
    },
  });
  const closed = await invoke(instagramRouter, {
    method: 'POST',
    url: '/api/instagram/send-message',
    headers: AUTH,
    body: { conversation_id: CONVERSATION_ID, text: 'Too late' },
  });
  assert.equal(closed.status, 409);
  assert.equal(closed.json.error.details.reason, 'messaging_window_closed');
  assert.equal(stale.calls.graphSend.length, 0);

  const notFound = await invoke(instagramRouter, {
    method: 'POST',
    url: '/api/instagram/send-message',
    headers: AUTH,
    body: { conversation_id: UNKNOWN_UUID, text: 'x' },
  });
  assert.equal(notFound.status, 404);
});

test('GET and POST /api/instagram/subscribe-webhooks read and enable the subscription', async () => {
  const backend = buildBackend();

  const status = await invoke(instagramRouter, { url: '/api/instagram/subscribe-webhooks', headers: AUTH });
  assert.equal(status.status, 200);
  assert.equal(status.json.data.subscribed, true);
  assert.equal(status.json.data.complete, true);
  assert.deepEqual(status.json.data.fields.sort(), ['comments', 'messages']);

  const enabled = await invoke(instagramRouter, {
    method: 'POST',
    url: '/api/instagram/subscribe-webhooks',
    headers: AUTH,
    body: {},
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.json.data.subscribed, true);
  assert.equal(backend.calls.subscribed.length, 1);
  assert.equal(backend.calls.subscribed[0].id, IG_USER_ID);
  assert.equal(backend.calls.subscribed[0].body, 'subscribed_fields=comments%2Cmessages');

  const [account] = backend.db.instagram_accounts;
  assert.equal(account.webhook_subscribed, true);
  assert.ok(account.webhook_subscribed_at);
  assert.equal(account.webhook_last_error, null);
});

/* -------------------------------- webhooks ------------------------------- */

test('GET /api/webhooks/instagram completes the Meta verification handshake', async () => {
  buildBackend();
  const url = new URL('https://instaflow.test/api/webhooks/instagram');
  url.searchParams.set('hub.mode', 'subscribe');
  url.searchParams.set('hub.verify_token', env.META_WEBHOOK_VERIFY_TOKEN);
  url.searchParams.set('hub.challenge', '1158201444');

  const response = await webhook(new Request(url, { method: 'GET' }));

  assert.equal(response.status, 200);
  assert.equal(await response.text(), '1158201444');

  const wrong = new URL(url);
  wrong.searchParams.set('hub.verify_token', 'wrong');
  assert.equal((await webhook(new Request(wrong, { method: 'GET' }))).status, 403);
});

test('POST /api/webhooks/instagram processes a signed comment delivery', async () => {
  const backend = buildBackend();
  const body = JSON.stringify({
    object: 'instagram',
    entry: [
      {
        id: IG_USER_ID,
        time: Math.floor(Date.now() / 1000),
        changes: [{ field: 'comments', value: { id: COMMENT_ID, text: 'LINK please', media: { id: MEDIA_ID }, from: { id: '1234', username: 'creatorfan' } } }],
      },
    ],
  });
  const signature = `sha256=${createHmac('sha256', env.META_APP_SECRET).update(body, 'utf8').digest('hex')}`;

  const response = await webhook(
    new Request('https://instaflow.test/api/webhooks/instagram', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      body,
    })
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.data.results.map((entry) => entry.status), ['sent']);
  assert.equal(backend.calls.graphSend.length, 1);
  assert.equal(backend.calls.graphSend[0].recipient.comment_id, COMMENT_ID);

  const unsigned = await webhook(
    new Request('https://instaflow.test/api/webhooks/instagram', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
  );
  assert.equal(unsigned.status, 401);
});

/* ------------------------------ rate limiting ---------------------------- */

test('rate limiting still applies per action inside a consolidated function', async () => {
  buildBackend();

  // subscribe-webhooks allows 12 requests per minute per user.
  let last;
  for (let attempt = 0; attempt < 13; attempt += 1) {
    last = await invoke(instagramRouter, { url: '/api/instagram/subscribe-webhooks', headers: AUTH });
  }
  assert.equal(last.status, 429);
  assert.equal(last.json.error.code, 'RATE_LIMITED');
  assert.ok(last.json.error.details.retryAfterSeconds > 0);

  // The limit is per action, so the other endpoints of the same function are
  // unaffected by the exhausted bucket.
  const account = await invoke(instagramRouter, { url: '/api/instagram/get-account', headers: AUTH });
  assert.equal(account.status, 200);
  const media = await invoke(instagramRouter, { url: '/api/instagram/get-media', headers: AUTH });
  assert.equal(media.status, 200);

  // A different user has its own bucket.
  const other = await invoke(instagramRouter, {
    url: '/api/instagram/subscribe-webhooks',
    headers: { authorization: 'Bearer other-user-token', 'content-type': 'application/json' },
  });
  assert.equal(other.status, 401); // the token is not valid; the limiter did not block it
});

/* -------------------------- authentication gate -------------------------- */

test('every authenticated endpoint rejects anonymous and invalid tokens with 401', async () => {
  buildBackend();
  const endpoints = [
    [authRouter, 'POST', '/api/auth/instagram-connect', {}],
    [authRouter, 'POST', '/api/auth/disconnect', {}],
    [automationsRouter, 'GET', '/api/automations/list'],
    [automationsRouter, 'POST', '/api/automations/create', {}],
    [automationsRouter, 'POST', '/api/automations/update', {}],
    [automationsRouter, 'POST', '/api/automations/toggle', {}],
    [automationsRouter, 'POST', '/api/automations/delete', {}],
    [instagramRouter, 'GET', '/api/instagram/get-account'],
    [instagramRouter, 'GET', '/api/instagram/get-media'],
    [instagramRouter, 'GET', `/api/instagram/get-comments?media_id=${MEDIA_ID}`],
    [instagramRouter, 'POST', '/api/instagram/create-private-reply', {}],
    [instagramRouter, 'POST', '/api/instagram/send-message', {}],
    [instagramRouter, 'GET', '/api/instagram/subscribe-webhooks'],
    [instagramRouter, 'POST', '/api/instagram/subscribe-webhooks', {}],
    [analytics, 'GET', '/api/analytics/overview'],
  ];

  for (const [handler, method, url, body] of endpoints) {
    for (const headers of [JSON_HEADERS, { ...JSON_HEADERS, authorization: 'Bearer wrong-token' }]) {
      const response = await invoke(handler, { method, url, headers, body });
      assert.equal(response.status, 401, `${method} ${url}`);
      assert.equal(response.json.error.code, 'UNAUTHORIZED');
    }
  }
});
