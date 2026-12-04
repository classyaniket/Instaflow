import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import {
  encryptSecret,
  decryptSecret,
  isEncryptedEnvelope,
  createSignedState,
  verifySignedState,
  verifyMetaSignature,
  CryptoError,
} from '../api/_lib/crypto.js';
import { assertEncryptionKey, ConfigError } from '../api/_lib/env.js';
import { applyTestEnv } from './helpers.js';

applyTestEnv();

test('ENCRYPTION_KEY must be base64 of exactly 32 bytes', () => {
  assert.doesNotThrow(() => assertEncryptionKey(randomBytes(32).toString('base64')));
  assert.throws(() => assertEncryptionKey(''), ConfigError);
  assert.throws(() => assertEncryptionKey(Buffer.alloc(16).toString('base64')), ConfigError);
  assert.throws(() => assertEncryptionKey('not-base64-and-wrong-length'), ConfigError);
});

test('encrypts and decrypts an Instagram token round-trip', () => {
  const token = 'ig.test.token.value-1234567890';
  const envelope = encryptSecret(token);
  assert.notEqual(envelope, token);
  assert.equal(isEncryptedEnvelope(envelope), true);
  assert.equal(decryptSecret(envelope), token);
});

test('each encryption uses a fresh IV', () => {
  const one = encryptSecret('same-value');
  const two = encryptSecret('same-value');
  assert.notEqual(one, two);
  assert.equal(decryptSecret(one), decryptSecret(two));
});

test('tampered ciphertext is rejected', () => {
  const envelope = encryptSecret('ig.test.token');
  const parts = envelope.split('.');
  const tampered = [parts[0], parts[1], parts[2], `${parts[3].slice(0, -2)}AA`].join('.');
  assert.throws(() => decryptSecret(tampered), CryptoError);
});

test('a different key cannot decrypt existing ciphertext', () => {
  const originalKey = process.env.ENCRYPTION_KEY;
  const envelope = encryptSecret('ig.test.token');
  process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  assert.throws(() => decryptSecret(envelope), CryptoError);
  process.env.ENCRYPTION_KEY = originalKey;
  assert.equal(decryptSecret(envelope), 'ig.test.token');
});

test('malformed envelopes are rejected without crashing', () => {
  for (const value of ['', 'v2.a.b.c', 'garbage', 'v1.only.three']) {
    assert.throws(() => decryptSecret(value), CryptoError);
  }
});

test('signed OAuth state verifies and expires', () => {
  const state = createSignedState({ uid: 'user-1' });
  const payload = verifySignedState(state);
  assert.equal(payload.uid, 'user-1');
  assert.equal(verifySignedState(state, { maxAgeMs: -1 }), null);
  assert.equal(verifySignedState(`${state}x`), null);
  assert.equal(verifySignedState('not.a.state'), null);
});

test('webhook signature verification accepts a correct HMAC and rejects others', () => {
  const secret = 'app-secret';
  const body = JSON.stringify({ object: 'instagram', entry: [] });
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

  assert.equal(verifyMetaSignature(body, signature, secret), true);
  assert.equal(verifyMetaSignature(body, signature, 'wrong-secret'), false);
  assert.equal(verifyMetaSignature(`${body} `, signature, secret), false);
  assert.equal(verifyMetaSignature(body, 'sha1=deadbeef', secret), false);
  assert.equal(verifyMetaSignature(body, null, secret), false);
});
