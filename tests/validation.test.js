import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateAutomationInput,
  normalizeKeywords,
  isSafeResourceUrl,
  assertActivatable,
  isUuid,
  ValidationError,
  LIMITS,
} from '../api/_lib/validation.js';

const validPayload = {
  name: 'Reel 12 — link request',
  media_id: '17890000000000001',
  keywords: ['link', 'guide'],
  matching_rule: 'any',
  reply_text: 'Thanks for commenting! Here is the link.',
  resource_url: 'https://example.com/guide',
  is_active: false,
};

test('accepts a complete automation payload', () => {
  const result = validateAutomationInput(validPayload);
  assert.equal(result.name, validPayload.name);
  assert.deepEqual(result.keywords, ['link', 'guide']);
  assert.equal(result.matching_rule, 'any');
  assert.equal(result.resource_url, 'https://example.com/guide');
  assert.equal(result.is_active, false);
});

test('rejects a missing name and reports the field', () => {
  assert.throws(
    () => validateAutomationInput({ ...validPayload, name: '   ' }),
    (error) => error instanceof ValidationError && Boolean(error.fields.name)
  );
});

test('rejects an invalid media id', () => {
  assert.throws(
    () => validateAutomationInput({ ...validPayload, media_id: 'reel-12' }),
    (error) => error instanceof ValidationError && Boolean(error.fields.media_id)
  );
});

test('rejects empty keyword lists', () => {
  assert.throws(() => normalizeKeywords([]), ValidationError);
  assert.throws(() => normalizeKeywords(['   ']), ValidationError);
});

test('deduplicates keywords case-insensitively and trims them', () => {
  assert.deepEqual(normalizeKeywords([' Link ', 'link', 'PRICE']), ['Link', 'PRICE']);
});

test('caps keywords at the documented maximum', () => {
  const many = Array.from({ length: LIMITS.keywords + 1 }, (_, index) => `k${index}`);
  assert.throws(() => normalizeKeywords(many), ValidationError);
});

test('rejects over-long reply text', () => {
  assert.throws(
    () => validateAutomationInput({ ...validPayload, reply_text: 'x'.repeat(LIMITS.replyText + 1) }),
    (error) => error instanceof ValidationError && Boolean(error.fields.reply_text)
  );
});

test('only https resource urls are accepted', () => {
  assert.equal(isSafeResourceUrl('https://example.com/page'), true);
  assert.equal(isSafeResourceUrl(''), true);
  for (const bad of ['http://example.com', 'javascript:alert(1)', 'data:text/html,<script>', 'not a url', 'https://localhost']) {
    assert.equal(isSafeResourceUrl(bad), false, `${bad} should be rejected`);
  }
});

test('rejects unknown matching rules', () => {
  assert.throws(
    () => validateAutomationInput({ ...validPayload, matching_rule: 'fuzzy' }),
    (error) => error instanceof ValidationError && Boolean(error.fields.matching_rule)
  );
});

test('partial validation only touches provided fields', () => {
  const patch = validateAutomationInput({ name: 'Renamed' }, { partial: true });
  assert.deepEqual(patch, { name: 'Renamed' });
});

test('activation requires keywords and reply text', () => {
  assert.throws(() => assertActivatable({ name: 'x', media_id: '12345', keywords: [], reply_text: '' }), ValidationError);
  assert.equal(assertActivatable({ name: 'x', media_id: '12345', keywords: ['a'], reply_text: 'hi' }), true);
});

test('uuid validation accepts v4 ids and rejects junk', () => {
  assert.equal(isUuid('3f0f8c1e-9a52-4b6e-8a0c-1d2e3f4a5b6c'), true);
  assert.equal(isUuid('../../etc/passwd'), false);
  assert.equal(isUuid(''), false);
});
