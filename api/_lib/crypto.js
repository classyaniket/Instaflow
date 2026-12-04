/**
 * Server-only cryptography.
 *
 * - AES-256-GCM encryption for Instagram access tokens at rest.
 * - HKDF-SHA256 sub-key derivation so one ENCRYPTION_KEY safely yields
 *   independent keys per purpose (token encryption vs OAuth state signing).
 * - Constant-time primitives for webhook signature verification.
 *
 * ENCRYPTION_KEY format: base64 of exactly 32 random bytes (44 chars, "="
 * padded). It is read from the environment only; there is no fallback key and
 * no plaintext storage path.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { assertEncryptionKey } from './env.js';

const ENVELOPE_VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const SALT = 'instaflow.kdf.v1';
const AAD = Buffer.from('instaflow|instagram-access-token|v1', 'utf8');

const keyCache = new Map();

function deriveKey(masterKeyB64, info) {
  const cacheKey = `${masterKeyB64.slice(-8)}:${info}`;
  if (keyCache.has(cacheKey)) return keyCache.get(cacheKey);
  const master = Buffer.from(masterKeyB64, 'base64');
  const derived = Buffer.from(hkdfSync('sha256', master, Buffer.from(SALT, 'utf8'), Buffer.from(info, 'utf8'), KEY_BYTES));
  keyCache.set(cacheKey, derived);
  return derived;
}

function encryptionKey() {
  const raw = process.env.ENCRYPTION_KEY;
  return assertEncryptionKey(raw);
}

export class CryptoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CryptoError';
    this.code = 'TOKEN_DECRYPTION_FAILED';
  }
}

function b64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(value) {
  const padded = String(value).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded, 'base64');
}

/**
 * Encrypts a secret string.
 * Output: `v1.<iv>.<authTag>.<ciphertext>` (base64url segments).
 */
export function encryptSecret(plaintext) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new TypeError('encryptSecret requires a non-empty string');
  }
  const key = deriveKey(encryptionKey(), 'aes-256-gcm-tokens');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [ENVELOPE_VERSION, b64url(iv), b64url(tag), b64url(ciphertext)].join('.');
}

/** Decrypts a payload produced by encryptSecret. Throws CryptoError on tamper. */
export function decryptSecret(envelope) {
  if (typeof envelope !== 'string') throw new CryptoError('Stored token is missing or malformed.');
  const parts = envelope.split('.');
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new CryptoError('Stored token has an unsupported encryption envelope version.');
  }
  const [, ivPart, tagPart, dataPart] = parts;
  const iv = fromB64url(ivPart);
  const tag = fromB64url(tagPart);
  const data = fromB64url(dataPart);
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new CryptoError('Stored token envelope is corrupt.');
  }

  const key = deriveKey(encryptionKey(), 'aes-256-gcm-tokens');
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw new CryptoError(
      'Could not decrypt the stored Instagram token. ENCRYPTION_KEY was likely changed or the record was tampered with; reconnect the account.'
    );
  }
}

export function isEncryptedEnvelope(value) {
  return typeof value === 'string' && value.startsWith(`${ENVELOPE_VERSION}.`) && value.split('.').length === 4;
}

/* ------------------------------ OAuth state ------------------------------- */

function stateKey() {
  return deriveKey(encryptionKey(), 'oauth-state-hmac');
}

/** Creates a signed, expiring OAuth state value (10 minutes). */
export function createSignedState(extra = {}) {
  const payload = {
    n: randomBytes(16).toString('hex'),
    t: Date.now(),
    ...extra,
  };
  const encoded = b64url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const signature = createHmac('sha256', stateKey()).update(encoded).digest();
  return `${encoded}.${b64url(signature)}`;
}

export function verifySignedState(state, { maxAgeMs = 10 * 60 * 1000 } = {}) {
  if (typeof state !== 'string' || state.length > 512) return null;
  const [encoded, signature] = state.split('.');
  if (!encoded || !signature) return null;
  const expected = createHmac('sha256', stateKey()).update(encoded).digest();
  const provided = fromB64url(signature);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(fromB64url(encoded).toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload.t !== 'number') return null;
  if (Date.now() - payload.t > maxAgeMs || payload.t - Date.now() > 60_000) return null;
  return payload;
}

/* --------------------------- Webhook signatures --------------------------- */

/**
 * Verifies Meta's X-Hub-Signature-256 header.
 * Meta signs the raw request body with the app secret using HMAC-SHA256 and
 * sends `sha256=<hex digest>`.
 */
export function verifyMetaSignature(rawBody, headerValue, appSecret) {
  if (!rawBody || !headerValue || !appSecret) return false;
  const header = String(headerValue).trim();
  const match = /^sha256=([a-f0-9]{64})$/i.exec(header);
  if (!match) return false;

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const computed = createHmac('sha256', appSecret).update(body).digest();
  const provided = Buffer.from(match[1], 'hex');
  if (provided.length !== computed.length) return false;
  return timingSafeEqual(provided, computed);
}

export function sha256Hex(value) {
  return createHmac('sha256', 'instaflow-idempotency').update(String(value), 'utf8').digest('hex');
}
