/**
 * Router tests for the consolidated Serverless Functions.
 *
 * Each `api/<group>/[action].js` file is ONE Vercel function that dispatches to
 * the handlers in `api/_lib/handlers/<group>/`. These tests pin down the
 * security properties of that dispatch: only allow-listed actions run, a
 * request can never reach another module, and the per-handler method
 * allow-lists still apply.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTestEnv } from './helpers.js';

applyTestEnv();

const { createActionRouter, resolveAction } = await import('../api/_lib/router.js');
const { default: authRouter, actions: authActions } = await import('../api/auth/[action].js');
const { default: automationsRouter, actions: automationsActions } = await import('../api/automations/[action].js');
const { default: instagramRouter, actions: instagramActions } = await import('../api/instagram/[action].js');

/* -------------------------------- harness ------------------------------- */

function invoke(handler, { method = 'GET', url = '/', headers = {}, body, query } = {}) {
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
      query: query ?? Object.fromEntries(new URL(url, 'https://instaflow.test').searchParams),
      socket: { remoteAddress: '127.0.0.1' },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

/** A router over two stub handlers, so dispatch can be observed in isolation. */
function stubRouter(extra = {}) {
  const calls = [];
  const record = (name) => async (req, res) => {
    calls.push(name);
    res.statusCode = 200;
    res.end(name);
  };
  const router = createActionRouter({
    group: 'things',
    actions: { alpha: record('alpha'), beta: record('beta'), ...extra },
  });
  return { router, calls };
}

/* --------------------------- action resolution -------------------------- */

test('the last path segment selects the handler', async () => {
  const { router, calls } = stubRouter();

  assert.equal((await invoke(router, { url: '/api/things/alpha' })).text, 'alpha');
  assert.equal((await invoke(router, { url: '/api/things/beta?limit=5' })).text, 'beta');
  assert.equal((await invoke(router, { url: '/api/things/alpha#_=_' })).text, 'alpha');
  assert.deepEqual(calls, ['alpha', 'beta', 'alpha']);
});

test('an unknown action is a JSON 404 and no handler runs', async () => {
  const { router, calls } = stubRouter();

  const response = await invoke(router, { url: '/api/things/gamma' });

  assert.equal(response.status, 404);
  assert.equal(response.json.ok, false);
  assert.equal(response.json.error.code, 'NOT_FOUND');
  assert.equal(response.headers['cache-control'], 'no-store, max-age=0');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(calls, []);
});

test('the group path without an action is a 404', async () => {
  const { router, calls } = stubRouter();

  assert.equal((await invoke(router, { url: '/api/things' })).status, 404);
  assert.equal((await invoke(router, { url: '/' })).status, 404);
  assert.deepEqual(calls, []);
});

test('inherited object keys are not routable', async () => {
  const { router, calls } = stubRouter();

  for (const key of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'prototype', 'isPrototypeOf']) {
    const response = await invoke(router, { url: `/api/things/${key}` });
    assert.equal(response.status, 404, `${key} must not resolve to a handler`);
    assert.equal(response.json.error.code, 'NOT_FOUND');
  }
  assert.deepEqual(calls, []);
});

test('a query-string action can never override the path', async () => {
  const { router, calls } = stubRouter();

  // A real path wins; the query parameter is ignored entirely.
  assert.equal((await invoke(router, { url: '/api/things/alpha?action=beta' })).text, 'alpha');
  // An unknown path stays unknown, whatever the query string claims.
  assert.equal((await invoke(router, { url: '/api/things/gamma?action=beta' })).status, 404);
  // The group path alone is still not routable.
  assert.equal((await invoke(router, { url: '/api/things?action=beta' })).status, 404);
  assert.deepEqual(calls, ['alpha']);
});

test('the platform route parameter is used only when the runtime passes the file path', async () => {
  const { router, calls } = stubRouter();

  // Vercel's route for api/things/[action].js is `^/api/things/([^/]+)$` ->
  // `/api/things/[action]?action=$1`. If a runtime hands the function that
  // destination instead of the original URL, the injected parameter decides.
  assert.equal((await invoke(router, { url: '/api/things/[action]', query: { action: 'beta' } })).text, 'beta');
  // The route parameter is prepended, so a duplicated key resolves to the first.
  assert.equal(
    (await invoke(router, { url: '/api/things/[action]?action=beta&action=alpha', query: { action: ['beta', 'alpha'] } })).text,
    'beta'
  );
  // Without a usable parameter the request is still refused.
  assert.equal((await invoke(router, { url: '/api/things/[action]', query: {} })).status, 404);
  assert.equal((await invoke(router, { url: '/api/things/[action]', query: { action: 'gamma' } })).status, 404);
  assert.equal((await invoke(router, { url: '/api/things/[action]', query: { action: ['gamma', 'beta'] } })).status, 404);
  assert.deepEqual(calls, ['beta', 'beta']);
});

test('traversal, encoded slashes and malformed encoding never reach a handler', async () => {
  const { router, calls } = stubRouter();

  const attempts = [
    '/api/things/..',
    '/api/things/%2e%2e',
    '/api/things/..%2F..%2Fetc%2Fpasswd',
    '/api/things/alpha%2Fbeta',
    '/api/things/%2e%2e%2falpha',
    '/api/things/%E0%A4%A', // malformed percent-encoding
    '/api/things/%00alpha',
    '/api/things/alpha/beta', // Vercel routes one segment only
    '/api/things/alpha/beta/gamma',
    '/api/other/alpha', // another group's path
    '/api/things/alpha.js',
  ];
  for (const url of attempts) {
    const response = await invoke(router, { url });
    assert.equal(response.status, 404, `${url} must not resolve to a handler`);
  }
  assert.deepEqual(calls, []);
});

test('resolveAction reports the action without side effects', () => {
  assert.equal(resolveAction({ url: '/api/things/alpha?x=1' }, 'things'), 'alpha');
  assert.equal(resolveAction({ url: '/api/things/%62eta' }, 'things'), 'beta'); // percent-decoded
  assert.equal(resolveAction({ url: 'https://instaflow.test/api/things/alpha' }, 'things'), 'alpha');
  assert.equal(resolveAction({ url: '/api/things/[action]', query: { action: 'beta' } }, 'things'), 'beta');
  // Anything that is not this function's route resolves to nothing.
  assert.equal(resolveAction({ url: '/api/things' }, 'things'), '');
  assert.equal(resolveAction({ url: '/api/things/alpha/beta' }, 'things'), '');
  assert.equal(resolveAction({ url: '/api/other/alpha' }, 'things'), '');
  assert.equal(resolveAction({ url: '/api/%E0%A4%A/alpha' }, 'things'), '');
  assert.equal(resolveAction({ url: '/api/things/%E0%A4%A' }, 'things'), '');
  assert.equal(resolveAction(undefined, 'things'), '');
});

test('a handler that throws becomes a safe JSON error', async () => {
  const { router } = stubRouter({
    boom: async () => {
      throw new Error('database password is hunter2');
    },
  });

  const response = await invoke(router, { url: '/api/things/boom' });

  assert.equal(response.status, 500);
  assert.equal(response.json.error.code, 'INTERNAL_ERROR');
  assert.ok(!response.text.includes('hunter2'));
  assert.ok(!response.text.includes('at ')); // no stack trace
});

/* ------------------------------ real routers ----------------------------- */

test('each consolidated function exposes exactly the expected actions', () => {
  assert.deepEqual([...authActions], ['instagram-connect', 'instagram-callback', 'disconnect']);
  assert.deepEqual([...automationsActions], ['list', 'create', 'update', 'toggle', 'delete']);
  assert.deepEqual([...instagramActions], [
    'get-account',
    'get-media',
    'get-comments',
    'create-private-reply',
    'send-message',
    'subscribe-webhooks',
  ]);
});

test('unknown actions on the real routers return 404', async () => {
  for (const [router, url] of [
    [authRouter, '/api/auth/unknown'],
    [authRouter, '/api/auth/constructor'],
    [automationsRouter, '/api/automations/unknown'],
    [automationsRouter, '/api/automations/__proto__'],
    [instagramRouter, '/api/instagram/unknown'],
    [instagramRouter, '/api/instagram/..%2F..%2Fconfig'],
  ]) {
    const response = await invoke(router, { url });
    assert.equal(response.status, 404, `${url} must be a 404`);
    assert.equal(response.json.error.code, 'NOT_FOUND');
  }
});

test('the per-handler method allow-lists still apply', async () => {
  // Method checks happen before authentication, so no backend is needed.
  const cases = [
    [authRouter, 'GET', '/api/auth/disconnect', 'POST'],
    [authRouter, 'POST', '/api/auth/instagram-callback', 'GET'],
    [authRouter, 'GET', '/api/auth/instagram-connect', 'POST'],
    [automationsRouter, 'GET', '/api/automations/create', 'POST'],
    [automationsRouter, 'POST', '/api/automations/list', 'GET'],
    [automationsRouter, 'GET', '/api/automations/update', 'POST'],
    [automationsRouter, 'GET', '/api/automations/toggle', 'POST'],
    [automationsRouter, 'GET', '/api/automations/delete', 'POST, DELETE'],
    [instagramRouter, 'POST', '/api/instagram/get-account', 'GET'],
    [instagramRouter, 'POST', '/api/instagram/get-media', 'GET'],
    [instagramRouter, 'POST', '/api/instagram/get-comments', 'GET'],
    [instagramRouter, 'GET', '/api/instagram/create-private-reply', 'POST'],
    [instagramRouter, 'GET', '/api/instagram/send-message', 'POST'],
    [instagramRouter, 'DELETE', '/api/instagram/subscribe-webhooks', 'POST, GET'],
  ];

  for (const [router, method, url, allow] of cases) {
    const response = await invoke(router, { method, url });
    assert.equal(response.status, 405, `${method} ${url}`);
    assert.equal(response.json.error.code, 'METHOD_NOT_ALLOWED');
    assert.equal(response.headers.allow, allow);
  }
});
