/**
 * End-to-end webhook tests.
 *
 * These drive the real handler (Web-standard `Request` signature and the Node
 * `(req, res)` fallback) against an in-memory Supabase/Instagram stand-in, so the
 * assertions cover the behaviour that matters in production:
 *   - verification handshake
 *   - HMAC verification of the exact bytes Meta signed
 *   - duplicate deliveries, interrupted deliveries, and concurrent claims
 *   - at most one private reply per comment
 *   - message ingestion
 *   - failure surfaces (missing config, oversized payloads, wrong methods)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { applyTestEnv } from './helpers.js';
import { createFakeBackend } from './webhook-store.js';

const env = applyTestEnv();

const { default: handler, nodeHandler } = await import('../api/webhooks/instagram.js');
const { encryptSecret } = await import('../api/_lib/crypto.js');

const IG_USER_ID = '17841400000000001';
const MEDIA_ID = '17890000000000001';
const COMMENT_ID = '17900000000000001';
const APP_SECRET = env.META_APP_SECRET;

function sign(body, secret = APP_SECRET) {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

function webhookRequest(body, { signature, headers = {}, method = 'POST' } = {}) {
  const headerMap = { 'content-type': 'application/json', ...headers };
  const signed = signature === undefined ? sign(body) : signature;
  if (signed !== null) headerMap['x-hub-signature-256'] = signed;
  return new Request('https://instaflow.test/api/webhooks/instagram', {
    method,
    headers: headerMap,
    body: method === 'GET' ? undefined : body,
  });
}

async function callWebhook(body, options = {}) {
  const response = await handler(webhookRequest(body, options));
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* plain-text responses (verification) are expected */
  }
  return { status: response.status, headers: response.headers, text, json };
}

function commentPayload({ commentId = COMMENT_ID, text = 'LINK please', igUserId = IG_USER_ID } = {}) {
  return JSON.stringify({
    object: 'instagram',
    entry: [
      {
        id: igUserId,
        time: Math.floor(Date.now() / 1000),
        changes: [{ field: 'comments', value: { id: commentId, text, media: { id: MEDIA_ID }, from: { id: '1234', username: 'creatorfan' } } }],
      },
    ],
  });
}

function buildBackend({ automationOverrides = {}, accountOverrides = {}, commentOverrides = {} } = {}) {
  return createFakeBackend({
    accounts: [
      {
        id: 'acc-1',
        user_id: 'user-1',
        ig_user_id: IG_USER_ID,
        username: 'demo_creator',
        access_token_encrypted: encryptSecret('fixture-token'),
        token_expires_at: new Date(Date.now() + 30 * 864e5).toISOString(),
        status: 'connected',
        ...accountOverrides,
      },
    ],
    automations: [
      {
        id: 'auto-1',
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
        updated_at: new Date().toISOString(),
        ...automationOverrides,
      },
    ],
    comments: {
      [COMMENT_ID]: {
        id: COMMENT_ID,
        text: 'LINK please',
        username: 'creatorfan',
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        media: { id: MEDIA_ID, media_product_type: 'FEED' },
        ...commentOverrides,
      },
      '17900000000000002': {
        id: '17900000000000002',
        text: 'nothing here',
        username: 'quietfan',
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        media: { id: MEDIA_ID },
      },
      '17900000000000003': {
        id: '17900000000000003',
        text: 'LINK for the second account',
        username: 'creatorfan2',
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        media: { id: MEDIA_ID },
      },
    },
  });
}

/* ------------------------------ handshake ------------------------------- */

test('GET with the configured verify token echoes hub.challenge verbatim', async () => {
  const url = new URL('https://instaflow.test/api/webhooks/instagram');
  url.searchParams.set('hub.mode', 'subscribe');
  url.searchParams.set('hub.verify_token', env.META_WEBHOOK_VERIFY_TOKEN);
  url.searchParams.set('hub.challenge', '1158201444');

  const response = await handler(new Request(url, { method: 'GET' }));
  const text = await response.text();

  assert.equal(response.status, 200);
  assert.equal(text, '1158201444');
  assert.match(response.headers.get('content-type'), /^text\/plain/);
});

test('GET with a wrong token is rejected with 403 and leaks nothing', async () => {
  const url = 'https://instaflow.test/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42';
  const response = await handler(new Request(url));
  const text = await response.text();

  assert.equal(response.status, 403);
  assert.ok(!text.includes(env.META_WEBHOOK_VERIFY_TOKEN));
  assert.ok(!text.includes(env.META_APP_SECRET));
});

test('GET with an unsupported hub.mode returns 400', async () => {
  const url = `https://instaflow.test/api/webhooks/instagram?hub.mode=unsubscribe&hub.verify_token=${env.META_WEBHOOK_VERIFY_TOKEN}&hub.challenge=1`;
  const response = await handler(new Request(url));
  assert.equal(response.status, 400);
});

test('GET without hub.challenge returns 400 instead of an empty 200', async () => {
  const url = `https://instaflow.test/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${env.META_WEBHOOK_VERIFY_TOKEN}`;
  const response = await handler(new Request(url));
  assert.equal(response.status, 400);
});

/* ------------------------------- delivery ------------------------------- */

test('POST without a signature is rejected and never calls Instagram', async () => {
  const backend = buildBackend();
  const { status, json } = await callWebhook(commentPayload(), { signature: null });

  assert.equal(status, 401);
  assert.equal(json.error.code, 'MISSING_SIGNATURE');
  assert.equal(backend.calls.graphSend.length, 0);
  assert.equal(backend.db.webhook_events.length, 0);
});

test('POST with an invalid signature is rejected before parsing', async () => {
  const backend = buildBackend();
  const { status, json } = await callWebhook(commentPayload(), { signature: sign('{}', 'wrong-secret') });

  assert.equal(status, 401);
  assert.equal(json.error.code, 'INVALID_SIGNATURE');
  assert.equal(backend.calls.graphSend.length, 0);
});

test('signature is verified against the raw bytes, not a re-serialized body', async () => {
  const backend = buildBackend();
  // Meta escapes forward slashes and unicode; re-serializing would lose them.
  const body = JSON.stringify({
    object: 'instagram',
    entry: [
      {
        id: IG_USER_ID,
        time: Math.floor(Date.now() / 1000),
        changes: [
          {
            field: 'comments',
            value: { id: COMMENT_ID, text: 'LINK \\/ please \\u00e9', media: { id: MEDIA_ID }, from: { id: '1234', username: 'creatorfan' } },
          },
        ],
      },
    ],
  });

  const { status, json } = await callWebhook(body);
  assert.equal(status, 200);
  assert.equal(json.data.results[0].status, 'sent');
  assert.equal(backend.calls.graphSend.length, 1);
  // The stored payload keeps Meta's exact bytes.
  assert.equal(backend.db.webhook_events[0].payload.entry[0].changes[0].value.text, 'LINK \\/ please \\u00e9');
});

test('a valid comment event sends exactly one private reply and logs it', async () => {
  const backend = buildBackend();
  const { status, json } = await callWebhook(commentPayload());

  assert.equal(status, 200);
  assert.deepEqual(
    json.data.results.map((entry) => entry.status),
    ['sent']
  );

  assert.equal(backend.calls.graphSend.length, 1);
  const [sent] = backend.calls.graphSend;
  assert.equal(sent.recipient.comment_id, COMMENT_ID);
  assert.equal(sent.message.text, 'Here is your guide\n\nhttps://example.com/guide');
  // The stored token was decrypted for the Graph call.
  assert.equal(sent.authorization, 'Bearer fixture-token');

  assert.equal(backend.db.automation_logs.length, 1);
  assert.equal(backend.db.automation_logs[0].status, 'sent');
  assert.equal(backend.db.webhook_events[0].status, 'processed');
  assert.equal(backend.db.automations[0].times_triggered, 1);
  assert.equal(backend.db.messages.length, 1);
  assert.equal(backend.db.messages[0].direction, 'outbound');
  assert.equal(backend.db.notifications.length, 1);
});

test('a replayed delivery is acknowledged but not processed twice', async () => {
  const backend = buildBackend();
  const body = commentPayload();

  const first = await callWebhook(body);
  const second = await callWebhook(body);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.json.data.results[0].status, 'duplicate');
  assert.equal(backend.calls.graphSend.length, 1);
  assert.equal(backend.db.automation_logs.length, 1);
});

test('an interrupted delivery stuck in "received" is re-claimed, not skipped', async () => {
  const backend = buildBackend();
  const body = commentPayload();

  // Simulate a delivery that was stored but crashed before finishing.
  backend.db.webhook_events.push({
    id: 'evt-stuck',
    event_key: `comment:${COMMENT_ID}`,
    status: 'received',
    attempts: 1,
    payload: JSON.parse(body),
  });

  const { status, json } = await callWebhook(body);

  assert.equal(status, 200);
  assert.equal(json.data.results[0].status, 'sent');
  assert.equal(backend.calls.graphSend.length, 1);
  assert.equal(backend.db.webhook_events[0].status, 'processed');
  assert.equal(backend.db.webhook_events[0].attempts, 2);
});

test('a comment whose private reply already exists is reported as duplicate', async () => {
  const backend = buildBackend();
  backend.db.automation_logs.push({
    id: 'log-1',
    instagram_account_id: 'acc-1',
    comment_id: COMMENT_ID,
    status: 'sent',
  });

  const { json } = await callWebhook(commentPayload());
  assert.equal(json.data.results[0].status, 'duplicate');
  assert.equal(backend.calls.graphSend.length, 0);
});

test('two different events for the same comment cannot both send', async () => {
  const backend = buildBackend();
  const body = JSON.stringify({
    object: 'instagram',
    entry: [
      {
        id: IG_USER_ID,
        time: Math.floor(Date.now() / 1000),
        changes: [
          { field: 'comments', value: { id: COMMENT_ID, text: 'LINK', media: { id: MEDIA_ID }, from: { id: '1', username: 'a' } } },
          { field: 'comments', value: { id: COMMENT_ID, text: 'LINK', media: { id: MEDIA_ID }, from: { id: '1', username: 'a' } } },
        ],
      },
    ],
  });

  const { json } = await callWebhook(body);
  const statuses = json.data.results.map((entry) => entry.status);

  assert.equal(statuses[0], 'sent');
  assert.equal(statuses[1], 'duplicate');
  assert.equal(backend.calls.graphSend.length, 1);
});

test('no matching automation, no keyword match, and expired windows are ignored', async () => {
  // (a) no automation for the media
  let backend = buildBackend({ automationOverrides: { media_id: 'other-media' } });
  let result = await callWebhook(commentPayload());
  assert.equal(result.json.data.results[0].status, 'ignored');
  assert.equal(result.json.data.results[0].reason, 'no_automation');
  assert.equal(backend.calls.graphSend.length, 0);

  // (b) automation exists but the comment does not match
  backend = buildBackend();
  result = await callWebhook(commentPayload({ commentId: '17900000000000002', text: 'nothing here' }));
  assert.equal(result.json.data.results[0].status, 'ignored');
  assert.equal(result.json.data.results[0].reason, 'no_keyword_match');
  assert.equal(backend.calls.graphSend.length, 0);

  // (c) the comment is older than Meta's 7-day private-reply window
  backend = buildBackend({ commentOverrides: { timestamp: new Date(Date.now() - 8 * 864e5).toISOString() } });
  result = await callWebhook(commentPayload());
  assert.equal(result.json.data.results[0].status, 'skipped');
  assert.equal(result.json.data.results[0].reason, 'window_expired');
  assert.equal(backend.calls.graphSend.length, 0);
});

test('an unknown Instagram account is acknowledged without side effects', async () => {
  const backend = buildBackend();
  const { status, json } = await callWebhook(commentPayload({ igUserId: '99999999999999999' }));

  assert.equal(status, 200);
  assert.equal(json.data.results[0].status, 'ignored');
  assert.equal(json.data.results[0].reason, 'unknown_account');
  assert.equal(backend.calls.graphGet.length, 0);
});

test('a directory or unrelated object is acknowledged so Meta stops retrying', async () => {
  const backend = buildBackend();
  const { status, json } = await callWebhook(JSON.stringify({ object: 'page', entry: [] }));

  assert.equal(status, 200);
  assert.equal(json.data.ignored, true);
  assert.equal(backend.calls.fetch.length, 0);

  const invalid = await callWebhook(JSON.stringify({ object: 'instagram' }));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.error.code, 'INVALID_PAYLOAD');

  const notJson = await callWebhook('{not json');
  assert.equal(notJson.status, 400);
  assert.equal(notJson.json.error.code, 'INVALID_PAYLOAD');
});

test('an oversized payload is rejected with 413', async () => {
  const body = JSON.stringify({ object: 'instagram', entry: [], padding: 'x'.repeat(1024 * 1024 + 16) });
  const { status, json } = await callWebhook(body);

  assert.equal(status, 413);
  assert.equal(json.error.code, 'PAYLOAD_TOO_LARGE');
});

test('a batch with several entries is processed in full', async () => {
  const backend = buildBackend();
  backend.db.instagram_accounts.push({
    ...backend.db.instagram_accounts[0],
    id: 'acc-2',
    ig_user_id: '17841400000000002',
    access_token_encrypted: encryptSecret('fixture-token-2'),
  });
  backend.db.automations.push({
    ...backend.db.automations[0],
    id: 'auto-2',
    instagram_account_id: 'acc-2',
  });

  const body = JSON.stringify({
    object: 'instagram',
    entry: [
      { id: IG_USER_ID, time: Math.floor(Date.now() / 1000), changes: [{ field: 'comments', value: { id: COMMENT_ID, media: { id: MEDIA_ID } } }] },
      {
        id: '17841400000000002',
        time: Math.floor(Date.now() / 1000),
        changes: [{ field: 'comments', value: { id: '17900000000000003', media: { id: MEDIA_ID } } }],
      },
    ],
  });

  const { status, json } = await callWebhook(body);
  assert.equal(status, 200);
  assert.equal(json.data.events, 2);
  assert.deepEqual(
    json.data.results.map((entry) => entry.status),
    ['sent', 'sent']
  );
  assert.equal(backend.calls.graphSend.length, 2);
});

/* -------------------------------- messages ------------------------------- */

test('an inbound message creates a conversation and message; replays are ignored', async () => {
  const backend = buildBackend();
  const body = JSON.stringify({
    object: 'instagram',
    entry: [
      {
        id: IG_USER_ID,
        time: Math.floor(Date.now() / 1000),
        messaging: [
          {
            sender: { id: '777001' },
            recipient: { id: IG_USER_ID },
            timestamp: Date.now(),
            message: { mid: 'mid.inbound.1', text: 'Do you ship to India?' },
          },
        ],
      },
    ],
  });

  const first = await callWebhook(body);
  assert.equal(first.status, 200);
  assert.equal(first.json.data.results[0].status, 'processed');
  assert.equal(backend.db.conversations.length, 1);
  assert.equal(backend.db.conversations[0].participant_igsid, '777001');
  assert.equal(backend.db.conversations[0].unread_count, 1);
  assert.equal(backend.db.messages.length, 1);
  assert.equal(backend.db.messages[0].direction, 'inbound');

  const replay = await callWebhook(body);
  assert.equal(replay.json.data.results[0].status, 'duplicate');
  assert.equal(backend.db.messages.length, 1);
  assert.equal(backend.db.conversations[0].unread_count, 1);
});

test('an echo message is stored as outbound and does not increment unread', async () => {
  const backend = buildBackend();
  const body = JSON.stringify({
    object: 'instagram',
    entry: [
      {
        id: IG_USER_ID,
        time: Math.floor(Date.now() / 1000),
        messaging: [
          {
            sender: { id: IG_USER_ID },
            recipient: { id: '777001' },
            timestamp: Date.now(),
            message: { mid: 'mid.echo.1', text: 'Our reply', is_echo: true },
          },
        ],
      },
    ],
  });

  const { json } = await callWebhook(body);
  assert.equal(json.data.results[0].status, 'processed');
  assert.equal(backend.db.messages[0].direction, 'outbound');
  assert.equal(backend.db.conversations[0].unread_count, 0);
});

/* ------------------------ runtime compatibility -------------------------- */

test('the Node (req, res) fallback returns the same result', async () => {
  const backend = buildBackend();
  const body = Buffer.from(commentPayload());

  const response = await new Promise((resolve, reject) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(key, value) {
        this.headers[key.toLowerCase()] = value;
      },
      end(text) {
        resolve({ status: this.statusCode, text, headers: this.headers });
      },
    };
    const req = {
      method: 'POST',
      url: '/api/webhooks/instagram',
      headers: {
        host: 'instaflow.test',
        'content-type': 'application/json',
        'content-length': String(body.length),
        'x-hub-signature-256': sign(body.toString('utf8')),
      },
      body,
      [Symbol.asyncIterator]: async function* iterator() {
        yield body;
      },
    };
    nodeHandler(req, res).catch(reject);
  });

  assert.equal(response.status, 200);
  assert.equal(response.statusCode === undefined, true);
  assert.equal(JSON.parse(response.text).data.results[0].status, 'sent');
  assert.equal(backend.calls.graphSend.length, 1);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
});

test('the Node fallback rejects an oversized body with 413 (not a signature error)', async () => {
  const body = Buffer.from(JSON.stringify({ object: 'instagram', entry: [], padding: 'x'.repeat(1024 * 1024 + 16) }));

  const response = await new Promise((resolve, reject) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(key, value) {
        this.headers[key.toLowerCase()] = value;
      },
      end(text) {
        resolve({ status: this.statusCode, text });
      },
    };
    const req = {
      method: 'POST',
      url: '/api/webhooks/instagram',
      headers: {
        host: 'instaflow.test',
        'content-type': 'application/json',
        'x-hub-signature-256': sign(body.toString('utf8')),
      },
      [Symbol.asyncIterator]: async function* iterator() {
        // Deliver in chunks, like a real socket.
        for (let index = 0; index < body.length; index += 65536) {
          yield body.subarray(index, index + 65536);
        }
      },
    };
    nodeHandler(req, res).catch(reject);
  });

  assert.equal(response.status, 413);
  assert.equal(JSON.parse(response.text).error.code, 'PAYLOAD_TOO_LARGE');
});

test('unsupported methods return 405 with an Allow header', async () => {
  const response = await handler(webhookRequest('', { method: 'PUT', signature: null }));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET, POST');
});

test('missing configuration produces an actionable 503 without secrets', async () => {
  applyTestEnv({ META_APP_SECRET: undefined, META_WEBHOOK_VERIFY_TOKEN: undefined });
  try {
    const response = await handler(webhookRequest(commentPayload(), { signature: sign('{}', 'x') }));
    const text = await response.text();
    assert.equal(response.status, 503);
    assert.match(text, /SETUP_REQUIRED/);
    assert.ok(!text.includes('test-app-secret'));
  } finally {
    applyTestEnv();
  }
});

test('responses never echo the shared secrets', async () => {
  const backend = buildBackend();
  const { text } = await callWebhook(commentPayload());
  assert.ok(!text.includes(env.META_APP_SECRET));
  assert.ok(!text.includes(env.META_WEBHOOK_VERIFY_TOKEN));
  assert.ok(!text.includes('fixture-token'));
  assert.ok(!JSON.stringify(backend.calls.graphSend).includes(env.META_APP_SECRET));
});
