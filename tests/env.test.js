import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGraphVersion, getEnv, getConfigStatus, ConfigError } from '../api/_lib/env.js';
import { applyTestEnv } from './helpers.js';

applyTestEnv();

test('defaults to the latest supported Graph API version when unset', () => {
  assert.equal(normalizeGraphVersion(''), '27.0');
  assert.equal(normalizeGraphVersion(undefined), '27.0');
});

test('accepts supported versions with or without a leading v', () => {
  assert.equal(normalizeGraphVersion('27.0'), '27.0');
  assert.equal(normalizeGraphVersion('v27.0'), '27.0');
  assert.equal(normalizeGraphVersion('V26.0'), '26.0');
});

test('rejects malformed and retired versions', () => {
  for (const bad of ['27', 'latest', 'v27', 'abc', '19.0', '20.5']) {
    assert.throws(() => normalizeGraphVersion(bad), ConfigError, `${bad} should be rejected`);
  }
});

test('config exposes one version label used by every request', () => {
  applyTestEnv({ META_GRAPH_API_VERSION: '27.0' });
  const env = getEnv();
  assert.equal(env.meta.graphVersion, '27.0');
  assert.equal(env.meta.graphVersionLabel, 'v27.0');
  assert.equal(env.meta.graphHost, 'graph.instagram.com');
});

test('META_GRAPH_API_VERSION is configurable through the environment', () => {
  applyTestEnv({ META_GRAPH_API_VERSION: '26.0' });
  assert.equal(getEnv().meta.graphVersionLabel, 'v26.0');
  applyTestEnv({ META_GRAPH_API_VERSION: '27.0' });
});

test('missing required variables produce a safe, actionable setup error', () => {
  applyTestEnv({ SUPABASE_URL: undefined });
  assert.throws(
    () => getEnv(),
    (error) =>
      error instanceof ConfigError &&
      error.code === 'SETUP_REQUIRED' &&
      error.missing.includes('SUPABASE_URL')
  );
  const status = getConfigStatus();
  assert.equal(status.configured, false);
  assert.ok(status.missing.includes('SUPABASE_URL'));
  applyTestEnv();
});

test('an invalid ENCRYPTION_KEY fails loudly instead of silently falling back', () => {
  applyTestEnv({ ENCRYPTION_KEY: 'too-short' });
  assert.throws(() => getEnv(), (error) => error.code === 'SETUP_REQUIRED' && error.invalid.includes('ENCRYPTION_KEY'));
  applyTestEnv();
});

test('rate limit values fall back to safe defaults when absent', () => {
  applyTestEnv({ RATE_LIMIT_MAX_REQUESTS: undefined, RATE_LIMIT_WINDOW_SECONDS: undefined });
  const env = getEnv();
  assert.equal(env.rateLimit.max, 60);
  assert.equal(env.rateLimit.windowSeconds, 60);
  applyTestEnv();
});

test('the required variables are the current Supabase key names', () => {
  applyTestEnv();
  const env = getEnv();
  assert.equal(env.supabasePublishableKey, 'test-publishable-key');
  assert.equal(env.supabaseSecretKey, 'test-secret-key');
  // The old names are not read at all.
  assert.equal(env.supabaseAnonKey, undefined);
  assert.equal(env.supabaseServiceRoleKey, undefined);
  assert.equal(Object.keys(env).includes('supabaseAnonKey'), false);

  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: undefined, SUPABASE_SECRET_KEY: undefined });
  const status = getConfigStatus();
  assert.equal(status.configured, false);
  assert.deepEqual(status.missing, ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY']);
  applyTestEnv();
});

test('a swapped Supabase key pair is refused before anything is published', () => {
  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: 'sb_secret_mistake', SUPABASE_SECRET_KEY: 'sb_publishable_mistake' });
  assert.throws(
    () => getEnv(),
    (error) =>
      error.code === 'SETUP_REQUIRED' &&
      error.invalid.includes('SUPABASE_PUBLISHABLE_KEY') &&
      error.invalid.includes('SUPABASE_SECRET_KEY')
  );
  const status = getConfigStatus();
  assert.equal(status.configured, false);
  assert.deepEqual(status.missing, []);
  assert.deepEqual(status.invalid, ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY']);
  applyTestEnv();
});

test('both Supabase key formats are accepted in the right slots', () => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const legacy = (role) => `${encode({ alg: 'HS256' })}.${encode({ role })}.signature`;

  // Current keys.
  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc', SUPABASE_SECRET_KEY: 'sb_secret_xyz' });
  assert.equal(getEnv().supabasePublishableKey, 'sb_publishable_abc');
  assert.equal(getConfigStatus().configured, true);

  // Legacy JWT keys (role claim: anon / service_role).
  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: legacy('anon'), SUPABASE_SECRET_KEY: legacy('service_role') });
  assert.equal(getEnv().supabaseSecretKey, legacy('service_role'));
  assert.equal(getConfigStatus().configured, true);

  // A JWT with the wrong role in the wrong slot is still caught.
  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: legacy('service_role') });
  assert.throws(() => getEnv(), (error) => error.invalid.includes('SUPABASE_PUBLISHABLE_KEY'));
  applyTestEnv();
});
