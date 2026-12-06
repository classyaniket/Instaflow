#!/usr/bin/env node
/**
 * Local development server for InstaFlow.
 *
 * Serves the static site and mounts the Vercel-style API handlers from ./api, so
 * `npm run dev` works without installing the Vercel CLI. Behaviour mirrors the
 * production deployment closely enough to exercise real requests against real
 * Supabase/Meta credentials from .env — nothing is mocked or faked.
 *
 * Usage: node scripts/dev-server.js [port]
 */

import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || process.env.PORT || 3000);

/* ------------------------------- .env loader ---------------------------- */

function loadEnv() {
  const file = join(ROOT, '.env');
  if (!existsSync(file)) return;
  for (const rawLine of readFileSync(file, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index === -1) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnv();
process.env.NODE_ENV ||= 'development';

/* ------------------------------ static files ---------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

const APP_ROUTES = new Set([
  '/home', '/reels', '/automations', '/automations/new', '/inbox', '/analytics',
  '/profile', '/notifications', '/search', '/settings',
]);

function sendFile(res, filePath) {
  const body = readFileSync(filePath);
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[extname(filePath)] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

/* ------------------------------ API handlers ---------------------------- */

const handlerCache = new Map();
const API_ROOT = join(ROOT, 'api');

/** Imports an API module once and returns its default handler (or null). */
async function loadHandler(modulePath) {
  if (handlerCache.has(modulePath)) return handlerCache.get(modulePath);
  // Never resolve a module outside ./api, whatever the request path looks like.
  const handler = modulePath.startsWith(`${API_ROOT}/`) && existsSync(modulePath)
    ? await import(pathToFileURL(modulePath).href).then((module) => (typeof module.default === 'function' ? module.default : null))
    : null;
  handlerCache.set(modulePath, handler);
  return handler;
}

/**
 * Resolves an /api request to a handler the way Vercel does:
 *   1. an exact file (`api/automations/list.js` -> `/api/automations/list`)
 *   2. otherwise a dynamic route (`api/automations/[action].js` -> one segment)
 * and exposes the dynamic segment as `req.query.action`.
 */
async function resolveApiHandler(pathname) {
  // A decoded segment must never traverse or smuggle in a path separator.
  const segments = pathname.split('/').filter(Boolean); // ['api', group, action]
  if (segments.some((segment) => segment === '.' || segment === '..' || /[\\/\0]/.test(segment))) {
    return { handler: null, action: null };
  }

  const exact = await loadHandler(join(ROOT, `${pathname}.js`));
  if (exact) return { handler: exact, action: null };

  if (segments.length === 3 && segments[0] === 'api') {
    const dynamic = await loadHandler(join(API_ROOT, segments[1], '[action].js'));
    if (dynamic) return { handler: dynamic, action: segments[2] };
  }
  return { handler: null, action: null };
}

async function handleApi(req, res, pathname, searchParams) {
  const { handler, action } = await resolveApiHandler(pathname);
  if (!handler) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: `No API route for ${pathname}` } }));
    return;
  }

  // Vercel populates req.query for every function; the route parameter wins.
  req.query = { ...Object.fromEntries(searchParams), ...(action === null ? {} : { action }) };

  try {
    await handler(req, res);
  } catch (error) {
    console.error('[dev] handler crashed:', error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Handler crashed.' } }));
    } else {
      res.end();
    }
  }
}

/* -------------------------------- server -------------------------------- */

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname.startsWith('/api/')) {
    return handleApi(req, res, pathname.replace(/\/+$/, ''), url.searchParams);
  }

  // Keep the canonical public policy URL working in local development too.
  const publicPath = pathname.replace(/\/+$/, '');
  if (publicPath === '/privacy-policy') return sendFile(res, join(ROOT, 'privacy.html'));
  if (publicPath === '/terms-of-service') return sendFile(res, join(ROOT, 'terms.html'));

  const candidate = join(ROOT, pathname);
  if (!candidate.startsWith(ROOT)) {
    res.statusCode = 403;
    return res.end('Forbidden');
  }

  if (existsSync(candidate) && statSync(candidate).isFile()) return sendFile(res, candidate);

  if (existsSync(join(candidate, 'index.html'))) return sendFile(res, join(candidate, 'index.html'));

  // SPA routes (mirrors vercel.json rewrites).
  if (APP_ROUTES.has(pathname) || /^\/automations\/[^/]+(\/edit)?$/.test(pathname) || /^\/inbox\/[^/]+$/.test(pathname)) {
    return sendFile(res, join(ROOT, 'index.html'));
  }

  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><meta charset="utf-8"><title>Not found</title>
    <body style="font-family:system-ui;padding:3rem;background:#f7f8fc;color:#171923">
    <h1 style="font-size:1.5rem">404 — ${pathname.replace(/[<>]/g, '')}</h1>
    <p><a href="/home" style="color:#635BFF">Back to InstaFlow</a></p></body>`);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`InstaFlow dev server → http://localhost:${PORT}`);
  console.log(`Serving static files from ${ROOT} and /api/* serverless handlers.`);
  if (!existsSync(join(ROOT, '.env'))) {
    console.warn('No .env found — /api/config will report a setup-required state.');
  }
});
