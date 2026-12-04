/**
 * Shared HTTP plumbing for serverless handlers: consistent JSON envelopes,
 * method handling, body parsing (including raw bodies for webhooks) and a
 * single error boundary that never leaks stack traces or secrets.
 */

import { ConfigError } from './env.js';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(message, details) {
  return new ApiError(400, 'BAD_REQUEST', message, details);
}
export function unauthorized(message = 'You must be signed in to do that.') {
  return new ApiError(401, 'UNAUTHORIZED', message);
}
export function forbidden(message = 'You do not have access to this resource.') {
  return new ApiError(403, 'FORBIDDEN', message);
}
export function notFound(message = 'Not found.') {
  return new ApiError(404, 'NOT_FOUND', message);
}
export function conflict(message, details) {
  return new ApiError(409, 'CONFLICT', message, details);
}

export function setBaseHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

export function sendJson(res, status, payload) {
  setBaseHeaders(res);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export function sendOk(res, data = {}, status = 200) {
  sendJson(res, status, { ok: true, data });
}

export function sendError(res, error) {
  const apiError =
    error instanceof ApiError
      ? error
      : error instanceof ConfigError
        ? new ApiError(503, 'SETUP_REQUIRED', error.message, {
            missing: error.missing,
            invalid: error.invalid,
          })
        : new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong on our side. Please try again.');

  if (!(error instanceof ApiError) && !(error instanceof ConfigError)) {
    // Safe diagnostic only: no headers, tokens or request bodies.
    console.error('[api] unhandled error:', error?.name, error?.message);
  }

  sendJson(res, apiError.status, {
    ok: false,
    error: {
      code: apiError.code,
      message: apiError.message,
      ...(apiError.details ? { details: apiError.details } : {}),
    },
  });
}

/** Wraps a handler with error handling, and rejects unsupported methods. */
export function createHandler({ methods, handler }) {
  const allowed = Array.isArray(methods) ? methods : [methods];
  return async function wrapped(req, res) {
    try {
      const method = (req.method || 'GET').toUpperCase();
      if (!allowed.includes(method)) {
        res.setHeader('Allow', allowed.join(', '));
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', `${method} is not supported on this endpoint.`);
      }
      await handler(req, res, method);
    } catch (error) {
      sendError(res, error);
    }
  };
}

export function requireJson(req) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send this request as application/json.');
  }
}

/** Reads a JSON body. Vercel may hand us a parsed object, a Buffer or a stream. */
export async function readJsonBody(req) {
  let body = req.body;
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    if (!body) return {};
    if (body.length > MAX_BODY_BYTES) throw badRequest('Request body is too large.');
    try {
      body = JSON.parse(body);
    } catch {
      throw badRequest('Request body is not valid JSON.');
    }
  }
  if (body && typeof body === 'object') return body;

  const raw = await readRawBody(req);
  if (!raw) return {};
  if (raw.length > MAX_BODY_BYTES) throw badRequest('Request body is too large.');
  try {
    return JSON.parse(raw);
  } catch {
    throw badRequest('Request body is not valid JSON.');
  }
}

/** Reads the raw body text, needed to verify Meta webhook signatures. */
export async function readRawBody(req) {
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.toString('utf8');
  if (typeof req.rawBody === 'string') return req.rawBody;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (typeof req.body === 'string') return req.body;
  if (req.body && typeof req.body === 'object') {
    // The platform already parsed the JSON. Re-serialize as a verification
    // candidate; the HMAC check still has to pass, so authenticity is intact.
    return JSON.stringify(req.body);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

export function parseCookies(req) {
  const header = String(req.headers.cookie || '');
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      out[key] = part.slice(index + 1).trim();
    }
  }
  return out;
}

export function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path || '/'}`);
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  if (options.secure ?? process.env.NODE_ENV === 'production') parts.push('Secure');
  return parts.join('; ');
}
