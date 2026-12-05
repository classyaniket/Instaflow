/**
 * OAuth callback + per-account webhook subscription tests.
 *
 * Meta only delivers comment webhooks to an Instagram account that has an
 * explicit `subscribed_apps` subscription, so the callback must create it right
 * after storing the token — and must survive Instagram rejecting that call
 * without losing the connection.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTestEnv } from './helpers.js';
import { createFakeBackend } from './webhook-store.js';

const env = applyTestEnv();

// The handler now lives in api/_lib/handlers/ and is reached through the
// consolidated function api/auth/[action].js (public URL unchanged). The
// router-level test for the same flow is in tests/api-endpoints.test.js.
const { default: callback } = await import('../api/_lib/handlers/auth/instagram-callback.js');
const { decryptSecret, createSignedState } = await import('../api/_lib/crypto.js');
const { enableWebhookSubscriptions, getWebhookSubscriptions } = await import('../api/_lib/meta.js');

const IG_USER_ID = '17841400000000001';

/** Minimal Node request/response pair for the Pages-style handler. */
function invokeCallback(backend, { state, code = 'auth-code-1', cookie } = {}) {
  const signedState = state || createSignedState({ uid: 'user-1', n: '123' });
  const url = `/api/auth/instagram-callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(
    signedState
  )}#_=_`;

  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(key, value) {
        this.headers[key.toLowerCase()] = value;
      },
      end(body) {
        resolve({ status: this.statusCode, headers: this.headers, body: body || '', backend });
      },
    };
    const req = {
      method: 'GET',
      url,
      headers: {
        host: 'instaflow.test',
        cookie: cookie === undefined ? `instaflow_oauth_state=${signedState}` : cookie,
      },
      socket: { remoteAddress: '127.0.0.1' },
    };
    Promise.resolve(callback(req, res)).catch(reject);
  });
}

test('callback stores the token encrypted and enables webhook delivery', async () => {
  const backend = createFakeBackend({ accounts: [], tables: {} });
  const result = await invokeCallback(backend);

  assert.equal(result.status, 302);
  assert.match(result.headers.location, /^https:\/\/instaflow\.test\/settings\?/);
  assert.match(result.headers.location, /instagram=connected/);

  const [account] = backend.db.instagram_accounts;
  assert.equal(account.ig_user_id, IG_USER_ID);
  assert.equal(account.status, 'connected');
  assert.equal(account.webhook_subscribed, true);
  assert.ok(account.webhook_subscribed_at);
  assert.equal(account.webhook_last_error, null);
  // The token is never stored in plaintext.
  assert.notEqual(account.access_token_encrypted, 'long-lived-token');
  assert.equal(decryptSecret(account.access_token_encrypted), 'long-lived-token');

  assert.equal(backend.calls.subscribed.length, 1);
  const [subscription] = backend.calls.subscribed;
  assert.equal(subscription.id, IG_USER_ID);
  assert.equal(subscription.body, 'subscribed_fields=comments%2Cmessages');
  assert.equal(subscription.authorization, 'Bearer long-lived-token');
});

test('a failed subscription keeps the connection and surfaces a warning', async () => {
  const backend = createFakeBackend({ subscribe: 'reject' });
  const result = await invokeCallback(backend);

  assert.equal(result.status, 302);
  assert.match(result.headers.location, /instagram=connected/);

  const [account] = backend.db.instagram_accounts;
  assert.equal(account.status, 'connected');
  assert.equal(account.webhook_subscribed, false);
  assert.ok(account.webhook_last_error);
  assert.match(account.webhook_last_error, /token|webhook|Instagram/i);

  const warning = backend.db.notifications.find((row) => row.severity === 'warning');
  assert.ok(warning, 'a warning notification should tell the user how to fix it');
  assert.match(warning.body, /Settings/);
});

test('reconnecting an existing account refreshes the subscription state', async () => {
  const backend = createFakeBackend({
    accounts: [
      {
        id: 'acc-1',
        user_id: 'user-1',
        ig_user_id: IG_USER_ID,
        status: 'connected',
        access_token_encrypted: 'stale',
        webhook_subscribed: false,
        webhook_last_error: 'previous failure',
      },
    ],
  });

  const result = await invokeCallback(backend);
  assert.equal(result.status, 302);

  const [account] = backend.db.instagram_accounts;
  assert.equal(account.webhook_subscribed, true);
  assert.equal(account.webhook_last_error, null);
  assert.equal(backend.calls.subscribed.length, 1);
});

test('a state that does not match the cookie aborts before any token exchange', async () => {
  const backend = createFakeBackend({ accounts: [] });
  const result = await invokeCallback(backend, { cookie: 'instaflow_oauth_state=forged' });

  // The user lands back on Settings with an explanation; nothing is stored.
  assert.equal(result.status, 302);
  assert.match(result.headers.location, /instagram=error/);
  assert.match(result.headers.location, /invalid_state/);
  assert.equal(backend.calls.oauth.length, 0);
  assert.equal(backend.calls.subscribed.length, 0);
  assert.equal(backend.db.instagram_accounts.length, 0);
});

test('enableWebhookSubscriptions throws when Instagram does not confirm', async () => {
  const backend = createFakeBackend({ subscribe: 'fail' });
  await assert.rejects(
    () => enableWebhookSubscriptions('fixture-token', IG_USER_ID),
    (error) => {
      assert.equal(error.code, 'META_API_ERROR');
      assert.match(error.userMessage, /webhook/i);
      return true;
    }
  );
  assert.equal(backend.calls.subscribed.length, 1);
});

test('getWebhookSubscriptions reports the fields Meta has on file', async () => {
  const backend = createFakeBackend();
  const state = await getWebhookSubscriptions('fixture-token', IG_USER_ID);

  assert.equal(state.subscribed, true);
  assert.deepEqual(state.fields.sort(), ['comments', 'messages']);
  assert.match(backend.calls.graphGet.at(-1).url, /\/v27\.0\/17841400000000001\/subscribed_apps/);
});

test('the verify token and app secret never reach the browser redirect', async () => {
  const backend = createFakeBackend({ accounts: [] });
  const result = await invokeCallback(backend);
  const location = decodeURIComponent(result.headers.location);

  assert.ok(!location.includes(env.META_APP_SECRET));
  assert.ok(!location.includes(env.META_WEBHOOK_VERIFY_TOKEN));
  assert.ok(!location.includes('long-lived-token'));
});
