/**
 * Vercel Serverless Function detection for the root `api/` directory.
 *
 * Mirrors the rules Vercel itself applies when it decides which files become
 * functions (see `maybeGetApiBuilder` in @vercel/fs-detectors):
 *
 *   - only files under `api/` are candidates;
 *   - a path containing `/_` or `/.`, a path containing `/node_modules/`, and
 *     any `*.d.ts` file are ignored;
 *   - every other supported source file becomes its OWN Serverless Function;
 *   - the Hobby plan allows at most 12 functions per deployment.
 *
 * Shared by `scripts/count-functions.js`, `scripts/verify-project.js` and
 * `tests/function-count.test.js`, so the limit is checked in one place.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOBBY_FUNCTION_LIMIT = 12;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Source extensions Vercel builds as functions in `api/`. */
const FUNCTION_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.jsx',
  '.ts', '.mts', '.cts', '.tsx',
  '.py', '.go', '.rb', '.rs', '.java', '.php',
]);

/**
 * The public URL a function file is served at.
 * `api/auth/[action].js` -> `/api/auth/:action`, `api/foo/index.js` -> `/api/foo`.
 */
export function routeForFile(file) {
  const withoutExtension = file.replace(/\.[^./]+$/, '');
  const segments = withoutExtension.split('/').slice(1); // drop "api"
  const route = [];
  let dynamic = false;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (index === segments.length - 1 && segment === 'index') continue; // index.js -> directory path
    if (/^\[\.\.\..+\]$/.test(segment)) {
      route.push('*');
      dynamic = true;
    } else if (/^\[.+\]$/.test(segment)) {
      route.push(`:${segment.slice(1, -1)}`);
      dynamic = true;
    } else {
      route.push(segment);
    }
  }
  return { route: `/api${route.length ? `/${route.join('/')}` : ''}`, dynamic };
}

function walk(dir, base, out) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir).sort()) {
    if (entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, `${base}${entry}/`, out);
    else out.push(`${base}${entry}`);
  }
  return out;
}

/** Every file under `api/`, as POSIX-style paths relative to the project root. */
export function listApiFiles(root = ROOT) {
  return walk(join(root, 'api'), 'api/', []);
}

/** Splits `api/` files into deployed functions, shared modules and other files. */
export function classifyApiFiles(root = ROOT) {
  const functions = [];
  const shared = [];
  const other = [];

  for (const file of listApiFiles(root)) {
    if (file.includes('/_') || file.includes('/.') || file.includes('/node_modules/') || file.endsWith('.d.ts')) {
      shared.push(file);
    } else if (FUNCTION_EXTENSIONS.has(extname(file))) {
      functions.push({ file, ...routeForFile(file) });
    } else {
      other.push(file);
    }
  }
  return { functions, shared, other };
}

/** Turns a route pattern such as `/api/auth/:action` or `/api/x/*` into a RegExp. */
export function routeToRegExp(route) {
  const source = route
    .split('/')
    .map((segment) => {
      if (segment === '*') return '.+';
      if (segment.startsWith(':')) return '[^/]+';
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return new RegExp(`^${source}$`);
}

/** True when `path` is served by the function whose URL pattern is `route`. */
export function routeMatches(route, path) {
  return routeToRegExp(route).test(path);
}

/**
 * Finds routing ambiguities between function files:
 *   - two files that resolve to the same URL;
 *   - a static route that a dynamic route in the same position would also match
 *     (Vercel prefers the static file, but the layout is ambiguous).
 * @returns {string[]} human-readable problems (empty when the layout is clean)
 */
export function findRouteConflicts(functions) {
  const problems = [];
  const seen = new Map();

  for (const fn of functions) {
    if (seen.has(fn.route)) problems.push(`${fn.file} and ${seen.get(fn.route)} both resolve to ${fn.route}`);
    else seen.set(fn.route, fn.file);
  }

  for (const staticFn of functions.filter((fn) => !fn.dynamic)) {
    for (const dynamicFn of functions.filter((fn) => fn.dynamic)) {
      if (routeMatches(dynamicFn.route, staticFn.route)) {
        problems.push(`${staticFn.route} (${staticFn.file}) is also matched by ${dynamicFn.route} (${dynamicFn.file})`);
      }
    }
  }
  return problems;
}

/**
 * Minimal glob matcher for vercel.json `functions` keys (`**`, `*`, `?`).
 * Square brackets are treated literally on purpose: Vercel uses minimatch,
 * where `[action]` is a character class, so a bracketed file name is only
 * covered by a pattern that uses `*` or `**`.
 */
export function globToRegExp(pattern) {
  let source = '';
  let index = 0;
  while (index < pattern.length) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') {
          source += '(?:[^/]+/)*';
          index += 3;
        } else {
          source += '.*';
          index += 2;
        }
        continue;
      }
      source += '[^/]*';
      index += 1;
      continue;
    }
    if (char === '?') {
      source += '[^/]';
      index += 1;
      continue;
    }
    source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    index += 1;
  }
  return new RegExp(`^${source}$`);
}

/** Reads the `functions` keys from vercel.json. */
export function vercelFunctionPatterns(root = ROOT) {
  const config = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  return Object.keys(config.functions || {});
}

/** Every `/api/...` path the browser code calls (string and template literals). */
export function publicApiPaths(root = ROOT) {
  const paths = new Set();
  const jsRoot = join(root, 'js');
  for (const file of walk(jsRoot, 'js/', [])) {
    if (extname(file) !== '.js') continue;
    const source = readFileSync(join(root, file), 'utf8');
    for (const match of source.matchAll(/(['"`])(\/api\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)/g)) {
      paths.add(match[2]);
    }
  }
  return [...paths].sort();
}

/** The full audit used by the CLI, the verifier and the tests. */
export function auditFunctions(root = ROOT) {
  const { functions, shared, other } = classifyApiFiles(root);
  const conflicts = findRouteConflicts(functions);
  const patterns = vercelFunctionPatterns(root);
  const uncovered = functions
    .filter((fn) => !patterns.some((pattern) => globToRegExp(pattern).test(fn.file)))
    .map((fn) => fn.file);
  const publicPaths = publicApiPaths(root);
  const unroutable = publicPaths.filter((path) => !functions.some((fn) => routeMatches(fn.route, path)));

  return {
    functions,
    shared,
    other,
    count: functions.length,
    limit: HOBBY_FUNCTION_LIMIT,
    withinLimit: functions.length <= HOBBY_FUNCTION_LIMIT,
    conflicts,
    patterns,
    uncovered,
    publicPaths,
    unroutable,
  };
}
