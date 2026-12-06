/**
 * Regression tests for the OAuth callback route.
 *
 * Production incident (December 2026): connecting Instagram ended on Vercel's
 * 404 page, and `GET /api/auth/instagram-callback` looked like a missing
 * route. What production actually answered:
 *
 *   GET /api/auth/instagram-callback
 *     -> 302 /settings?instagram=error&reason=bad_request      (handler ran)
 *   GET /api/auth/instagram-callback?code=…&state=…
 *     -> 302 /settings?instagram=error&reason=invalid_state     (state check ran)
 *   GET /settings
 *     -> Vercel NOT_FOUND                                      (no function ran)
 *   GET /privacy-policy, /terms-of-service, /home
 *     -> Vercel NOT_FOUND
 *
 * So the callback function is deployed and routed through the dynamic
 * `api/auth/[action].js` route (an unknown action gets the router's JSON 404,
 * not the platform page). The 404 is the page the callback redirects to:
 * `/settings` is a `vercel.json` rewrite to `/index.html`, and with
 * `cleanUrls: true` the build output has no `.html` files, so the destination
 * matches nothing and the request falls through to the platform 404. Vercel's
 * rule: with cleanUrls enabled, do not include the file extension in the source
 * or destination of a rewrite.
 *
 * The route model below follows the order Vercel applies to this project:
 * redirects (cleanUrls, trailingSlash) -> dynamic API routes (`check: true`)
 * -> filesystem -> rewrites -> platform 404.
 */

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTestEnv } from './helpers.js';
import { createFakeBackend } from './webhook-store.js';
import { classifyApiFiles } from '../scripts/lib/vercel-functions.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));
const env = applyTestEnv();

const { default: authRouter } = await import('../api/auth/[action].js');
const { default: instagramConnect } = await import('../api/_lib/handlers/auth/instagram-connect.js');
const { createSignedState, decryptSecret } = await import('../api/_lib/crypto.js');
const { resetRateLimits } = await import('../api/_lib/rate-limit.js');

/** Exactly what is registered in the Meta dashboard. */
const REGISTERED_CALLBACK = '/api/auth/instagram-callback';
const AUTH_FUNCTION = 'api/auth/[action].js';

/* ------------------------------ route model ------------------------------ */

const { functions } = classifyApiFiles(ROOT);

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Vercel's route for a dynamic file: `^/api/<group>/([^/]+)$` -> `/api/<group>/[action]`. */
function dynamicRouteFor(file) {
  const segments = file.replace(/\.[^./]+$/, '').split('/'); // api, <group>, [action]
  const source = segments
    .map((segment) => (/^\[([^.].*)\]$/.test(segment) ? '([^/]+)' : escape(segment)))
    .join('/');
  return { regex: new RegExp(`^/${source}$`), dest: `/${segments.join('/')}` };
}

/**
 * The build output as Vercel sees it: function routes (static paths, plus the
 * bracketed path a dynamic route rewrites to) and static files at their clean
 * URLs — `index.html` only at `/`, because cleanUrls redirects `/index` and
 * `/index.html` to `/` before the filesystem is consulted.
 */
function buildOutput() {
  const functionRoutes = new Map();
  const dynamicRoutes = [];
  for (const fn of functions) {
    if (fn.dynamic) {
      const route = dynamicRouteFor(fn.file);
      dynamicRoutes.push({ file: fn.file, ...route });
      functionRoutes.set(route.dest, fn.file);
    } else {
      functionRoutes.set(`/${fn.file.replace(/\.[^./]+$/, '')}`, fn.file);
    }
  }

  const staticRoutes = new Map();
  for (const name of readdirSync(ROOT)) {
    if (!name.endsWith('.html')) continue;
    staticRoutes.set(name === 'index.html' ? '/' : `/${name.replace(/\.html$/, '')}`, name);
  }
  return { functionRoutes, dynamicRoutes, staticRoutes };
}

function lookup(output, pathname) {
  if (output.functionRoutes.has(pathname)) return { type: 'function', file: output.functionRoutes.get(pathname) };
  if (output.staticRoutes.has(pathname)) return { type: 'static', file: output.staticRoutes.get(pathname) };
  return null;
}

/** `/automations/:id/edit` -> a regex plus the ordered parameter names. */
function sourceToRegExp(source) {
  const params = [];
  const pattern = source
    .split('/')
    .map((segment) => {
      if (!segment.startsWith(':')) return escape(segment);
      params.push(segment.slice(1));
      return '([^/]+)';
    })
    .join('/');
  return { regex: new RegExp(`^${pattern}/?$`), params };
}

/** Resolves a request path the way the Vercel edge does for this project. */
function resolve(requestPath, output = buildOutput(), config = vercel) {
  const pathname = requestPath.split(/[?#]/)[0];

  // 1. Redirects.
  if (config.cleanUrls) {
    const index = /^\/(?:(.+)\/)?index(?:\.html)?\/?$/.exec(pathname);
    if (index) return { type: 'redirect', status: 308, location: `/${index[1] || ''}` };
    const html = /^\/(.*)\.html\/?$/.exec(pathname);
    if (html) return { type: 'redirect', status: 308, location: `/${html[1]}` };
    const apiExtension = /^\/api\/(.+)\.js\/?$/.exec(pathname);
    if (apiExtension) return { type: 'redirect', status: 308, location: `/api/${apiExtension[1]}` };
  }
  if (config.trailingSlash === false && pathname.length > 1 && pathname.endsWith('/')) {
    return { type: 'redirect', status: 308, location: pathname.replace(/\/+$/, '') };
  }

  // 2. Dynamic API routes: a rewrite that only applies when its bracketed
  //    destination exists in the output (`check: true`).
  for (const route of output.dynamicRoutes) {
    if (!route.regex.test(pathname)) continue;
    if (!output.functionRoutes.has(route.dest)) continue;
    return { type: 'function', file: route.file, via: `dynamic route -> ${route.dest}` };
  }

  // 3. Filesystem.
  const exact = lookup(output, pathname);
  if (exact) return exact;

  // 4. Rewrites (after the filesystem, so they only apply to unmatched paths).
  for (const rewrite of config.rewrites || []) {
    const { regex, params } = sourceToRegExp(rewrite.source);
    const match = regex.exec(pathname);
    if (!match) continue;
    const destination = rewrite.destination.replace(/:([A-Za-z0-9_]+)/g, (whole, name) => {
      const index = params.indexOf(name);
      return index === -1 ? whole : match[index + 1];
    });
    const resolved = lookup(output, destination);
    if (resolved) return { ...resolved, via: `rewrite ${rewrite.source} -> ${destination}` };
    return { type: 'not-found', via: `rewrite ${rewrite.source} -> ${destination} matched no file` };
  }

  // 5. Platform 404.
  return { type: 'not-found', via: 'no route matched' };
}

/* -------------------------------- harness ------------------------------- */

function invoke(handler, { method = 'GET', url = '/', headers = {}, body } = {}) {
  return new Promise((resolvePromise, reject) => {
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
      // Handlers that parse a JSON body iterate the request stream.
      async *[Symbol.asyncIterator]() {
        if (body !== undefined) yield Buffer.from(JSON.stringify(body));
      },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

/**
 * The callback always answers with a redirect to /settings. Follows it the way
 * a browser does and returns what the edge would serve for the target.
 */
function followRedirect(response, output = buildOutput(), config = vercel) {
  const location = new URL(response.headers.location, 'https://instaflow.test');
  return { location, target: resolve(location.pathname, output, config) };
}

beforeEach(() => {
  resetRateLimits();
});

/* ------------------------------ the route -------------------------------- */

test('the registered redirect URI reaches the deployed auth function', () => {
  const output = buildOutput();
  assert.equal(output.functionRoutes.get('/api/auth/[action]'), AUTH_FUNCTION);

  for (const requestPath of [
    REGISTERED_CALLBACK,
    `${REGISTERED_CALLBACK}?code=abc&state=xyz`,
    `${REGISTERED_CALLBACK}?error=access_denied&state=xyz#_=_`,
  ]) {
    const result = resolve(requestPath, output);
    assert.equal(result.type, 'function', `${requestPath} must reach a function`);
    assert.equal(result.file, AUTH_FUNCTION);
  }

  // The path Meta is given is the registered one, and it is served by exactly
  // one function.
  const registered = new URL(env.META_REDIRECT_URI);
  assert.equal(registered.pathname, REGISTERED_CALLBACK);
  assert.equal(
    functions.filter((fn) => fn.file.startsWith('api/auth/')).length,
    1,
    'api/auth must stay a single function'
  );
});

test('the .js and trailing-slash forms redirect to the registered URI', () => {
  for (const requestPath of [`${REGISTERED_CALLBACK}.js`, `${REGISTERED_CALLBACK}/`]) {
    assert.deepEqual(resolve(requestPath), {
      type: 'redirect',
      status: 308,
      location: REGISTERED_CALLBACK,
    });
  }
});

test('an unknown auth action is answered by the function, not by the platform', async () => {
  createFakeBackend({ accounts: [], automations: [] });
  for (const url of ['/api/auth/unknown-action-probe', '/api/auth/constructor', '/api/auth/__proto__']) {
    assert.equal(resolve(url).type, 'function', `${url} must reach the auth function`);
    const response = await invoke(authRouter, { url });
    assert.equal(response.status, 404);
    assert.equal(response.json.ok, false);
    assert.equal(response.json.error.code, 'NOT_FOUND');
  }
  // One segment too many never matches the dynamic route.
  assert.equal(resolve(`${REGISTERED_CALLBACK}/extra`).type, 'not-found');
});

/* --------------------------- the redirect target -------------------------- */

test('every rewrite resolves to a file that exists under cleanUrls', () => {
  const output = buildOutput();
  for (const rewrite of vercel.rewrites) {
    assert.doesNotMatch(rewrite.destination, /\.html$/i, `${rewrite.source} must not target a .html path when cleanUrls is true`);
    assert.doesNotMatch(rewrite.destination, /^\/index\/?$/, `${rewrite.source} must not target /index, which cleanUrls redirects to /`);
    const result = resolve(rewrite.source.replace(/:id/g, 'abc123'), output);
    assert.notEqual(result.type, 'not-found', `${rewrite.source} must not fall through to the platform 404`);
  }

  // The callback redirects the browser here after every outcome.
  assert.deepEqual(resolve('/settings', output), { type: 'static', file: 'index.html', via: 'rewrite /settings -> /' });
  assert.equal(resolve('/privacy-policy', output).file, 'privacy.html');
  assert.equal(resolve('/terms-of-service', output).file, 'terms.html');
  for (const requestPath of ['/home', '/reels', '/inbox', '/analytics', '/profile', '/notifications', '/search']) {
    assert.equal(resolve(requestPath, output).file, 'index.html', `${requestPath} must serve the app shell`);
  }
  assert.equal(resolve('/automations/abc123/edit', output).file, 'index.html');
  assert.equal(resolve('/automations/abc123', output).file, 'index.html');
  assert.equal(resolve('/inbox/abc123', output).file, 'index.html');

  // The page routes /automations and /automations/new look like the dynamic
  // API route /api/automations/:action, but the API route table is anchored at
  // /api/, so they are never captured by it.
  const automationsRoute = dynamicRouteFor('api/automations/[action].js');
  for (const requestPath of ['/automations', '/automations/new']) {
    assert.equal(automationsRoute.regex.test(requestPath), false);
    assert.equal(resolve(requestPath, output).file, 'index.html', `${requestPath} must stay a page`);
  }
});

test('cleanUrls redirects /index and /index.html to / before the filesystem', () => {
  for (const requestPath of ['/index', '/index.html', '/index/']) {
    assert.deepEqual(resolve(requestPath), { type: 'redirect', status: 308, location: '/' });
  }
  assert.deepEqual(resolve('/'), { type: 'static', file: 'index.html' });
  assert.deepEqual(resolve('/privacy'), { type: 'static', file: 'privacy.html' });
  assert.deepEqual(resolve('/terms'), { type: 'static', file: 'terms.html' });
});

test('the configuration that was live in production turns the callback redirect into a platform 404', () => {
  // cleanUrls strips .html from the output, so `-> /index.html` matches
  // nothing: this is the 404 the user saw after the OAuth redirect.
  const legacy = {
    ...vercel,
    rewrites: vercel.rewrites.map((rewrite) => ({ ...rewrite, destination: `${rewrite.destination}.html` })),
  };
  const output = buildOutput();
  for (const requestPath of ['/settings', '/home', '/privacy-policy', '/terms-of-service']) {
    const result = resolve(requestPath, output, legacy);
    assert.equal(result.type, 'not-found', `${requestPath} must reproduce the incident`);
    assert.match(result.via, /matched no file/);
  }
});

/* ------------------------------ the handler ------------------------------ */

test('a bare GET reaches the handler and never answers with a 404', async () => {
  const backend = createFakeBackend({ accounts: [], automations: [] });
  const response = await invoke(authRouter, { url: REGISTERED_CALLBACK });

  assert.notEqual(response.status, 404);
  assert.equal(response.status, 302);
  assert.equal(response.headers.location, 'https://instaflow.test/settings?instagram=error&reason=bad_request');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.text, '');

  // And the page it sends the browser to is the app shell, not Vercel's 404.
  const { location, target } = followRedirect(response);
  assert.equal(location.pathname, '/settings');
  assert.equal(target.type, 'static');
  assert.equal(target.file, 'index.html');

  // Nothing was exchanged or stored.
  assert.equal(backend.calls.oauth.length, 0);
  assert.equal(backend.db.instagram_accounts.length, 0);
});

test('missing OAuth parameters are reported per case, without touching Meta', async () => {
  const backend = createFakeBackend({ accounts: [], automations: [] });

  const noState = await invoke(authRouter, { url: `${REGISTERED_CALLBACK}?code=auth-code-1` });
  assert.equal(noState.status, 302);
  assert.match(noState.headers.location, /instagram=error&reason=bad_request$/);
  assert.equal(followRedirect(noState).target.file, 'index.html');

  const noCode = await invoke(authRouter, {
    url: `${REGISTERED_CALLBACK}?state=whatever`,
    headers: { cookie: 'instaflow_oauth_state=whatever' },
  });
  assert.equal(noCode.status, 302);
  assert.match(noCode.headers.location, /instagram=error&reason=invalid_state$/);
  assert.equal(followRedirect(noCode).target.file, 'index.html');

  assert.equal(backend.calls.oauth.length, 0);
  assert.equal(backend.db.instagram_accounts.length, 0);
});

test('Meta cancelling the login redirects with access_denied and clears the state cookie', async () => {
  const backend = createFakeBackend({ accounts: [], automations: [] });
  const state = createSignedState({ uid: 'user-1' });
  const response = await invoke(authRouter, {
    url: `${REGISTERED_CALLBACK}?error=access_denied&error_description=User+cancelled&state=${encodeURIComponent(state)}`,
    headers: { cookie: `instaflow_oauth_state=${state}` },
  });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, 'https://instaflow.test/settings?instagram=error&reason=access_denied');
  assert.match(response.headers['set-cookie'], /^instaflow_oauth_state=;.*Max-Age=0/);
  assert.equal(followRedirect(response).target.file, 'index.html');
  assert.equal(backend.calls.oauth.length, 0);
});

test('a complete GET stores the token encrypted and lands on the app shell', async () => {
  const backend = createFakeBackend({ accounts: [], automations: [] });
  const state = createSignedState({ uid: 'user-1' });
  const response = await invoke(authRouter, {
    url: `${REGISTERED_CALLBACK}?code=auth-code-1&state=${encodeURIComponent(state)}#_=_`,
    headers: { cookie: `instaflow_oauth_state=${state}` },
  });

  assert.equal(response.status, 302);
  const { location, target } = followRedirect(response);
  assert.equal(location.pathname, '/settings');
  assert.equal(location.searchParams.get('instagram'), 'connected');
  assert.equal(target.type, 'static');
  assert.equal(target.file, 'index.html');

  const [account] = backend.db.instagram_accounts;
  assert.equal(account.user_id, 'user-1');
  assert.equal(account.status, 'connected');
  assert.notEqual(account.access_token_encrypted, 'long-lived-token');
  assert.equal(decryptSecret(account.access_token_encrypted), 'long-lived-token');
});

test('the callback only answers GET', async () => {
  createFakeBackend({ accounts: [], automations: [] });
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const response = await invoke(authRouter, { method, url: REGISTERED_CALLBACK });
    assert.equal(response.status, 405, `${method} must be refused`);
    assert.equal(response.headers.allow, 'GET');
  }
});

test('the connect endpoint hands Meta exactly the registered redirect URI', async () => {
  createFakeBackend({ accounts: [], automations: [] });
  const response = await invoke(instagramConnect, {
    method: 'POST',
    url: '/api/auth/instagram-connect',
    headers: { authorization: 'Bearer valid-access-token', 'content-type': 'application/json' },
    body: {},
  });

  assert.equal(response.status, 200);
  const authorizeUrl = new URL(response.json.data.authorizeUrl);
  assert.equal(authorizeUrl.searchParams.get('redirect_uri'), env.META_REDIRECT_URI);
  assert.equal(resolve(new URL(authorizeUrl.searchParams.get('redirect_uri')).pathname).file, AUTH_FUNCTION);
});
