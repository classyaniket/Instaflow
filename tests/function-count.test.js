/**
 * Vercel Hobby plan guard.
 *
 * The Hobby plan allows at most 12 Serverless Functions per deployment, and
 * Vercel creates one function for every file in `api/` whose path does not
 * contain a `_`-prefixed segment. This suite fails the build as soon as the
 * project would deploy more than that, loses a public endpoint, or introduces
 * an ambiguous route.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditFunctions,
  classifyApiFiles,
  findRouteConflicts,
  globToRegExp,
  HOBBY_FUNCTION_LIMIT,
  routeForFile,
  routeMatches,
} from '../scripts/lib/vercel-functions.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const audit = auditFunctions(ROOT);

const { actions: authActions } = await import('../api/auth/[action].js');
const { actions: automationsActions } = await import('../api/automations/[action].js');
const { actions: instagramActions } = await import('../api/instagram/[action].js');

/** The endpoints the project shipped before the consolidation (17 functions). */
const PUBLIC_ENDPOINTS = [
  '/api/config',
  '/api/auth/instagram-connect',
  '/api/auth/instagram-callback',
  '/api/auth/disconnect',
  '/api/automations/list',
  '/api/automations/create',
  '/api/automations/update',
  '/api/automations/delete',
  '/api/automations/toggle',
  '/api/instagram/get-account',
  '/api/instagram/get-media',
  '/api/instagram/get-comments',
  '/api/instagram/create-private-reply',
  '/api/instagram/send-message',
  '/api/instagram/subscribe-webhooks',
  '/api/analytics/overview',
  '/api/webhooks/instagram',
];

const EXPECTED_FUNCTIONS = [
  'api/analytics/overview.js',
  'api/auth/[action].js',
  'api/automations/[action].js',
  'api/config.js',
  'api/instagram/[action].js',
  'api/webhooks/instagram.js',
];

test('deploys no more than 12 Serverless Functions (Vercel Hobby limit)', () => {
  assert.equal(HOBBY_FUNCTION_LIMIT, 12);
  assert.ok(
    audit.count <= HOBBY_FUNCTION_LIMIT,
    `${audit.count} functions in api/ exceeds the Hobby limit of ${HOBBY_FUNCTION_LIMIT}:\n${audit.functions
      .map((fn) => `  ${fn.file}`)
      .join('\n')}`
  );
  assert.equal(audit.withinLimit, true);
});

test('deploys exactly the six intended functions', () => {
  assert.deepEqual(
    audit.functions.map((fn) => fn.file).sort(),
    EXPECTED_FUNCTIONS
  );
  assert.equal(audit.count, 6);
});

test('every original endpoint URL is still served by exactly one function', () => {
  assert.equal(PUBLIC_ENDPOINTS.length, 17);
  for (const path of PUBLIC_ENDPOINTS) {
    const serving = audit.functions.filter((fn) => routeMatches(fn.route, path));
    assert.equal(serving.length, 1, `${path} should be served by exactly one function`);
  }
});

test('every URL the browser calls is served by a deployed function', () => {
  // Meta calls these two directly (OAuth redirect, webhook delivery); the
  // other 15 are fetched by js/api-client.js and js/config.js.
  const metaFacing = new Set(['/api/auth/instagram-callback', '/api/webhooks/instagram']);
  const browserEndpoints = PUBLIC_ENDPOINTS.filter((path) => !metaFacing.has(path));
  assert.equal(browserEndpoints.length, 15);

  for (const path of browserEndpoints) {
    assert.ok(audit.publicPaths.includes(path), `js/ should still call ${path}`);
  }
  assert.deepEqual(audit.unroutable, []);
});

test('there are no route conflicts', () => {
  assert.deepEqual(audit.conflicts, []);
  // The guard itself works: a static file beside a dynamic route is ambiguous.
  assert.equal(
    findRouteConflicts([
      { file: 'api/x/[action].js', route: '/api/x/:action', dynamic: true },
      { file: 'api/x/list.js', route: '/api/x/list', dynamic: false },
    ]).length,
    1
  );
  assert.equal(
    findRouteConflicts([
      { file: 'api/x.js', route: '/api/x', dynamic: false },
      { file: 'api/x/index.js', route: '/api/x', dynamic: false },
    ]).length,
    1
  );
  assert.deepEqual(
    findRouteConflicts([
      { file: 'api/auth/[action].js', route: '/api/auth/:action', dynamic: true },
      { file: 'api/webhooks/instagram.js', route: '/api/webhooks/instagram', dynamic: false },
    ]),
    []
  );
});

test('every handler module is reachable through its group router', () => {
  const routers = { auth: authActions, automations: automationsActions, instagram: instagramActions };
  for (const [group, actions] of Object.entries(routers)) {
    const files = readdirSync(join(ROOT, 'api/_lib/handlers', group))
      .filter((file) => file.endsWith('.js'))
      .map((file) => file.replace(/\.js$/, ''))
      .sort();
    assert.deepEqual([...actions].sort(), files, `${group} router must expose every handler exactly once`);
  }
});

test('handler modules are shared code, never deployed functions', () => {
  const { functions, shared } = classifyApiFiles(ROOT);
  const handlerFiles = shared.filter((file) => file.startsWith('api/_lib/handlers/'));
  assert.equal(handlerFiles.length, 14);
  for (const file of handlerFiles) {
    assert.ok(!functions.some((fn) => fn.file === file), `${file} must not be a deployed function`);
  }
});

test('vercel.json "functions" patterns cover every function', () => {
  assert.deepEqual(audit.uncovered, []);
  assert.ok(audit.patterns.includes('api/**/*.js'));
  // Bracketed file names are matched by `*`, not by a character class.
  assert.ok(globToRegExp('api/**/*.js').test('api/auth/[action].js'));
  assert.ok(globToRegExp('api/**/*.js').test('api/config.js'));
  assert.ok(!globToRegExp('api/*.js').test('api/auth/[action].js'));
});

test('routeForFile derives the public URL of a function file', () => {
  assert.deepEqual(routeForFile('api/config.js'), { route: '/api/config', dynamic: false });
  assert.deepEqual(routeForFile('api/webhooks/instagram.js'), { route: '/api/webhooks/instagram', dynamic: false });
  assert.deepEqual(routeForFile('api/auth/[action].js'), { route: '/api/auth/:action', dynamic: true });
  assert.deepEqual(routeForFile('api/index.js'), { route: '/api', dynamic: false });
  assert.deepEqual(routeForFile('api/files/[...path].js'), { route: '/api/files/*', dynamic: true });
});
