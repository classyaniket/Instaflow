/**
 * GET  /api/webhooks/instagram  — Meta verification handshake
 * POST /api/webhooks/instagram  — signed event delivery
 *
 * Security:
 *  - verification uses META_WEBHOOK_VERIFY_TOKEN with a constant-time compare
 *  - every POST must carry a valid X-Hub-Signature-256 (HMAC-SHA256 of the raw
 *    body keyed with META_APP_SECRET) or it is rejected
 *  - processing is idempotent, keyed by event id, and stored before acting
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { createHandler, sendOk, sendJson, readRawBody, ApiError } from '../_lib/http.js';
import { processWebhookPayload } from '../_lib/webhook-processor.js';
import { verifyMetaSignature } from '../_lib/crypto.js';
import { getEnv } from '../_lib/env.js';

// Raw body is required for signature verification.
export const config = { api: { bodyParser: false } };

function safeEqual(a, b) {
  const left = createHash('sha256').update(String(a)).digest();
  const right = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(left, right);
}

function plainText(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

export default createHandler({
  methods: ['GET', 'POST'],
  handler: async (req, res, method) => {
    const env = getEnv();

    if (method === 'GET') {
      const url = new URL(req.url, env.baseUrl);
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token') || '';
      const challenge = url.searchParams.get('hub.challenge') || '';

      if (mode !== 'subscribe') {
        return plainText(res, 400, 'Unsupported verification request.');
      }
      if (!safeEqual(token, env.meta.webhookVerifyToken)) {
        return plainText(res, 403, 'Verification failed.');
      }
      return plainText(res, 200, challenge);
    }

    // ---- POST: signed event notification ----
    const rawBody = await readRawBody(req);
    const signature = req.headers['x-hub-signature-256'];

    if (!signature) {
      throw new ApiError(401, 'MISSING_SIGNATURE', 'Missing X-Hub-Signature-256 header.');
    }

    let verified = verifyMetaSignature(rawBody, signature, env.meta.appSecret);
    let payloadText = rawBody;

    if (!verified) {
      // If the platform pre-parsed the body, re-serialized JSON is a second
      // candidate. The HMAC still has to match, so authenticity is unchanged.
      try {
        const reparsed = JSON.stringify(JSON.parse(rawBody));
        if (reparsed !== rawBody && verifyMetaSignature(reparsed, signature, env.meta.appSecret)) {
          verified = true;
          payloadText = reparsed;
        }
      } catch {
        /* not JSON — fall through to rejection */
      }
    }

    if (!verified) {
      console.warn('[webhook] rejected delivery with invalid signature');
      throw new ApiError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature.');
    }

    let payload;
    try {
      payload = JSON.parse(payloadText);
    } catch {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Webhook payload is not valid JSON.');
    }

    if (payload.object !== 'instagram') {
      // Acknowledge other objects so Meta does not retry them forever.
      return sendJson(res, 200, { ok: true, data: { ignored: true, object: payload.object || null } });
    }

    // Process inline. Events are stored first, so a retry after a timeout is
    // deduplicated instead of sending a second private reply.
    const result = await processWebhookPayload(payload);

    sendOk(res, {
      received: true,
      processed: result.results.length,
      results: result.results.map((entry) => ({ status: entry.status })),
    });
  },
});
