/**
 * Lightweight in-memory rate limiting for serverless functions.
 *
 * Scope: per warm function instance. It is a cheap first line of defence
 * against accidental loops and naive abuse; it is not a distributed limiter.
 * Limits come from RATE_LIMIT_MAX_REQUESTS / RATE_LIMIT_WINDOW_SECONDS.
 */

import { ApiError, getClientIp } from './http.js';
import { getEnv } from './env.js';

const buckets = new Map();
let lastSweep = Date.now();

function sweep(now) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/**
 * @param {object} req serverless request
 * @param {object} [options]
 * @param {string} [options.key] extra bucket discriminator (e.g. userId)
 */
export function enforceRateLimit(req, { key = '', max, windowSeconds } = {}) {
  const env = getEnv();
  const limit = max ?? env.rateLimit.max;
  const window = windowSeconds ?? env.rateLimit.windowSeconds;
  const now = Date.now();
  sweep(now);

  const bucketKey = `${key || getClientIp(req)}`;
  let bucket = buckets.get(bucketKey);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + window * 1000 };
    buckets.set(bucketKey, bucket);
  }
  bucket.count += 1;

  if (bucket.count > limit) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    throw new ApiError(429, 'RATE_LIMITED', `Too many requests. Try again in ${retryAfter}s.`, {
      retryAfterSeconds: retryAfter,
    });
  }
  return { remaining: Math.max(0, limit - bucket.count), resetAt: bucket.resetAt };
}

/** Test helper: clears in-memory buckets. */
export function resetRateLimits() {
  buckets.clear();
  lastSweep = Date.now();
}
