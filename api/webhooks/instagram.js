/**
 * Instagram webhook endpoint.
 *
 *   GET  /api/webhooks/instagram  — Meta verification handshake
 *   POST /api/webhooks/instagram  — signed event delivery
 *
 * Implementation notes
 * --------------------
 * Vercel's Node.js runtime parses `req.body` by default, and the legacy
 * `config.api.bodyParser = false` opt-out does not apply to plain Vercel
 * Functions. Current Vercel guidance is to use the Web-standard `Request`
 * signature and read `await request.text()` when a provider signs raw bytes.
 * This handler therefore exports the Web-standard signature so the HMAC is
 * verified against the exact bytes Meta sent — never against a re-serialized
 * body (which would reject payloads containing `\/` or `\uXXXX` escapes).
 *
 * A Node `(req, res)` fallback is kept so the same file also runs under
 * `vercel dev` variants and the bundled local dev server. It reads the raw
 * stream first, so both paths verify identical bytes.
 *
 * Security
 * --------
 *  - GET is authorized by META_WEBHOOK_VERIFY_TOKEN (constant-time compare) and
 *    echoes hub.challenge exactly.
 *  - POST requires `X-Hub-Signature-256: sha256=<hex>` = HMAC-SHA256(raw body,
 *    META_APP_SECRET). Missing/invalid signatures are rejected with 401.
 *  - Secrets stay server-side; responses never include them.
 *  - Deliveries are idempotent (see api/_lib/webhook-processor.js).
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { processWebhookPayload } from '../_lib/webhook-processor.js';
import { verifyMetaSignature } from '../_lib/crypto.js';
import { getEnv } from '../_lib/env.js';

const MAX_BODY_BYTES = 1_048_576; // 1 MB, well above Meta's batch sizes
const SIGNATURE_HEADER = 'x-hub-signature-256';

/* ------------------------------- responses ------------------------------- */

function baseHeaders(extra = {}) {
  return {
    'Cache-Control': 'no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  };
}

function textResponse(status, body, extra) {
  return new Response(body, {
    status,
    headers: baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8', ...(extra || {}) }),
  });
}

function jsonResponse(status, payload, extra) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8', ...(extra || {}) }),
  });
}

function errorResponse(status, code, message, details, headers) {
  return jsonResponse(
    status,
    {
      ok: false,
      error: { code, message, ...(details ? { details } : {}) },
    },
    headers
  );
}

function safeEqualStrings(a, b) {
  const left = createHash('sha256').update(String(a ?? '')).digest();
  const right = createHash('sha256').update(String(b ?? '')).digest();
  return timingSafeEqual(left, right);
}

/* ------------------------------ verification ----------------------------- */

/**
 * Meta verification request:
 *   GET ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=123
 * Success => 200 with the raw challenge body (Meta compares it verbatim).
 */
function handleVerification(request) {
  const env = getEnv();
  const url = new URL(request.url);
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token') || '';
  const challenge = url.searchParams.get('hub.challenge') || '';

  if (mode !== 'subscribe') {
    return textResponse(400, 'Unsupported verification request.');
  }

  if (!token || !safeEqualStrings(token, env.meta.webhookVerifyToken)) {
    // No secret material in the response or logs.
    return textResponse(403, 'Verification failed.');
  }

  if (!challenge) {
    return textResponse(400, 'Missing hub.challenge.');
  }

  return textResponse(200, challenge);
}

/* -------------------------------- delivery ------------------------------- */

/** Reads raw bytes with a hard size cap. */
async function readRawBytes(request) {
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > MAX_BODY_BYTES) {
    return { tooLarge: true, bytes: Buffer.alloc(0) };
  }
  return { tooLarge: false, bytes: Buffer.from(buffer) };
}

async function handleDelivery(request) {
  const env = getEnv();
  const signature = request.headers.get(SIGNATURE_HEADER);

  if (!signature) {
    return errorResponse(401, 'MISSING_SIGNATURE', 'Missing X-Hub-Signature-256 header.');
  }

  const { tooLarge, bytes } = await readRawBytes(request);
  if (tooLarge) {
    return errorResponse(413, 'PAYLOAD_TOO_LARGE', 'Webhook payload exceeds the 1 MB limit.');
  }
  if (!bytes.length) {
    return errorResponse(400, 'EMPTY_BODY', 'Webhook payload is empty.');
  }

  // Verify the exact bytes Meta signed.
  if (!verifyMetaSignature(bytes, signature, env.meta.appSecret)) {
    console.warn('[webhook] rejected delivery: invalid X-Hub-Signature-256');
    return errorResponse(401, 'INVALID_SIGNATURE', 'Invalid webhook signature.');
  }

  let payload;
  try {
    payload = JSON.parse(bytes.toString('utf8'));
  } catch {
    return errorResponse(400, 'INVALID_PAYLOAD', 'Webhook payload is not valid JSON.');
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return errorResponse(400, 'INVALID_PAYLOAD', 'Webhook payload must be a JSON object.');
  }

  if (payload.object !== 'instagram') {
    // Acknowledge other object types so Meta stops retrying them.
    return jsonResponse(200, { ok: true, data: { ignored: true, object: payload.object ?? null } });
  }

  if (!Array.isArray(payload.entry)) {
    return errorResponse(400, 'INVALID_PAYLOAD', 'Instagram payload is missing an entry array.');
  }

  // Process inline. Events are persisted before any outbound call, and the
  // processor is idempotent, so a Meta retry cannot duplicate a private reply.
  const result = await processWebhookPayload(payload);

  return jsonResponse(200, {
    ok: true,
    data: {
      received: true,
      events: result.results.length,
      results: result.results.map((entry) => ({
        status: entry.status,
        ...(entry.reason ? { reason: entry.reason } : {}),
      })),
    },
  });
}

/* -------------------------------- routing -------------------------------- */

async function route(request) {
  try {
    // Fail fast with an actionable, secret-free setup error.
    getEnv();

    if (request.method === 'GET' || request.method === 'HEAD') {
      return handleVerification(request);
    }
    if (request.method === 'POST') {
      return handleDelivery(request);
    }
    return errorResponse(
      405,
      'METHOD_NOT_ALLOWED',
      `${request.method} is not supported on this endpoint.`,
      { allow: 'GET, POST' },
      { Allow: 'GET, POST' }
    );
  } catch (error) {
    if (error?.code === 'SETUP_REQUIRED') {
      // ConfigError: message lists variable names only.
      return errorResponse(503, 'SETUP_REQUIRED', error.message, {
        missing: error.missing,
        invalid: error.invalid,
      });
    }
    console.error('[webhook] unhandled error:', error?.name, error?.message);
    return errorResponse(500, 'INTERNAL_ERROR', 'Webhook processing failed. Meta will retry.');
  }
}

/* -------------------- Node (req, res) compatibility ---------------------- */

function isWebRequest(value) {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof value.text === 'function' &&
    typeof value.arrayBuffer === 'function' &&
    typeof value.url === 'string' &&
    value.headers &&
    typeof value.headers.get === 'function'
  );
}

function nodeHeaders(req) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers || {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) value.forEach((item) => headers.append(key, String(item)));
    else headers.set(key, String(value));
  }
  return headers;
}

function nodeUrl(req) {
  const host = req.headers?.host || 'localhost';
  const scheme = req.headers?.['x-forwarded-proto'] || 'https';
  try {
    return new URL(req.url || '/', `${scheme}://${host}`).toString();
  } catch {
    return `https://${host}/api/webhooks/instagram`;
  }
}

/**
 * Reads the raw request stream.
 * @returns {Promise<{tooLarge: boolean, body?: Buffer}>}
 */
async function nodeBody(req, method) {
  if (method === 'GET' || method === 'HEAD') return { tooLarge: false };

  // Genuinely unparsed stream: keep the exact bytes.
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      // Keep draining (discarding) so the client receives the 413 instead of a
      // connection reset, but never buffer more than the cap.
      tooLarge = true;
      continue;
    }
    chunks.push(Buffer.from(chunk));
  }
  if (tooLarge) return { tooLarge: true };
  if (chunks.length) return { tooLarge: false, body: Buffer.concat(chunks) };

  // Fallback: a platform pre-parsed the body and consumed the stream. We still
  // verify the HMAC, but only against re-serialized JSON, which can differ from
  // Meta's bytes. Logged loudly because it is a degraded path.
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    console.warn('[webhook] raw body unavailable; verifying against re-serialized JSON');
    return { tooLarge: false, body: Buffer.from(JSON.stringify(req.body), 'utf8') };
  }
  return { tooLarge: false };
}

async function writeNodeResponse(res, response) {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  res.end(await response.text());
}

async function nodeHandler(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  const { tooLarge, body } = await nodeBody(req, method);

  if (tooLarge) {
    await writeNodeResponse(
      res,
      errorResponse(413, 'PAYLOAD_TOO_LARGE', 'Webhook payload exceeds the 1 MB limit.')
    );
    return;
  }

  const request = new Request(nodeUrl(req), {
    method,
    headers: nodeHeaders(req),
    body,
  });

  await writeNodeResponse(res, await route(request));
}

/* --------------------------------- exports ------------------------------- */

/**
 * Default export is the Web-standard handler (Vercel's documented signature for
 * raw-body verification). The Node fallback keeps local tooling working.
 */
export default async function handler(requestOrReq, maybeRes) {
  if (isWebRequest(requestOrReq)) return route(requestOrReq);
  if (maybeRes && typeof maybeRes.end === 'function') return nodeHandler(requestOrReq, maybeRes);
  return errorResponse(500, 'INVALID_INVOCATION', 'Webhook handler received an unsupported request object.');
}

// Also expose the Node handler for tests/dev tools that want it explicitly.
export { nodeHandler, route as handleRequest, MAX_BODY_BYTES };
