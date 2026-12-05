/**
 * Shared action router for the consolidated Serverless Functions.
 *
 * Why this exists
 * ---------------
 * Vercel turns every file in `api/` into its own Serverless Function (files in
 * a `_`-prefixed path are excluded), and the Hobby plan allows at most 12 per
 * deployment. Related endpoints therefore live in `api/_lib/handlers/<group>/`
 * and each group is exposed through ONE dynamic route file,
 * `api/<group>/[action].js`, which dispatches to them:
 *
 *   GET /api/automations/list  ->  api/automations/[action].js
 *                             ->  api/_lib/handlers/automations/list.js
 *
 * Public URLs never change: the path segment after the group is the action.
 *
 * Security
 * --------
 *  - The action is resolved with an allow-list lookup in a Map. There is no
 *    dynamic import and no filesystem access, so a request can never reach a
 *    module outside the table. Inherited keys ("constructor", "__proto__",
 *    "toString", ...) simply miss and produce a 404.
 *  - The URL path is authoritative and must have the exact shape Vercel routes
 *    to this file (`/api/<group>/<action>`, one segment after the group). A
 *    query-string `action` parameter is ignored, so it can never redirect a
 *    request to a different handler. The only exception is the literal file
 *    path `/api/<group>/[action]`, which a runtime may pass instead of the
 *    original URL; then the route parameter the platform injected into
 *    `req.query.action` is used.
 *  - Path segments are split BEFORE they are decoded, so an encoded slash
 *    can never introduce an extra segment, and malformed percent-encoding is
 *    rejected instead of throwing.
 *  - Each handler keeps its own method allow-list, authentication, validation
 *    and rate limiting (see `createHandler` in ./http.js); this router only
 *    selects which handler runs.
 */

import { sendJson, sendError } from './http.js';

/** The literal file name Vercel uses for the dynamic segment. */
const DYNAMIC_SEGMENT = '[action]';

/** Upper bound for the (sanitised) action echoed into a log line. */
const LOG_ACTION_MAX = 64;

/**
 * Splits a request URL into raw (still percent-encoded) path segments.
 * Accepts a path or an absolute URL, and drops query string and fragment.
 */
function pathSegments(rawUrl) {
  const raw = typeof rawUrl === 'string' && rawUrl.length ? rawUrl : '/';
  const withoutOrigin = raw.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
  return withoutOrigin.split(/[?#]/, 1)[0].split('/').filter(Boolean);
}

/**
 * Resolves the action for a request.
 *
 * @param {object} req    serverless request
 * @param {string} group  the route group this function serves, e.g. 'auth'
 * @returns {string} the action name, or '' when the URL is not this function's route.
 */
export function resolveAction(req, group) {
  const segments = pathSegments(req?.url);
  // Vercel only routes `^/api/<group>/([^/]+)$` here; mirror that exactly.
  if (segments.length !== 3 || segments[0] !== 'api' || segments[1] !== group) return '';

  let action;
  try {
    action = decodeURIComponent(segments[2]);
  } catch {
    return ''; // malformed percent-encoding
  }
  if (action !== DYNAMIC_SEGMENT) return action;

  // Runtime handed us the file path instead of the request URL: fall back to
  // the route parameter Vercel injects (`?action=$1`). The route parameter is
  // prepended to the query string, so an array (duplicate `action` keys) is
  // resolved to its first entry.
  const injected = req?.query?.action;
  const value = Array.isArray(injected) ? injected[0] : injected;
  return typeof value === 'string' ? value : '';
}

function logSafe(value) {
  return String(value).replace(/[^A-Za-z0-9._-]/g, '?').slice(0, LOG_ACTION_MAX);
}

/**
 * Builds the `(req, res)` entry point for one consolidated function.
 *
 * @param {object} options
 * @param {string} options.group   route group, e.g. 'automations'
 * @param {Record<string, Function>} options.actions  action name -> handler
 * @returns {(req: object, res: object) => Promise<void>}
 */
export function createActionRouter({ group, actions }) {
  // Object.entries() copies own enumerable keys only, and a Map has no
  // prototype chain to walk: lookups cannot be poisoned by inherited keys.
  const table = new Map(Object.entries(actions || {}));

  return async function actionRouter(req, res) {
    try {
      const action = resolveAction(req, group);
      const handler = action ? table.get(action) : undefined;

      if (typeof handler !== 'function') {
        console.warn(`[api] unknown ${group} action: ${logSafe(action)}`);
        sendJson(res, 404, {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            message: `Unknown ${group} endpoint.`,
          },
        });
        return;
      }

      await handler(req, res);
    } catch (error) {
      if (res?.headersSent) {
        // A handler already started the response; never write twice.
        res.end();
        return;
      }
      sendError(res, error);
    }
  };
}
