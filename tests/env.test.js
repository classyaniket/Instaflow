import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGraphVersion, getEnv, getConfigStatus, ConfigError } from '../api/_lib/env.js';
import { applyTestEnv } from './helpers.js';

// Assembled at runtime so the repository's own secret scanner never sees a
// string that looks like a real key.
const FAKE_SECRET_KEY = `sb_secret_${'f'.repeat(16)}`;
const FAKE_PUBLISHABLE_KEY = `sb_publishable_${'f'.repeat(16)}`;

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

test('reads the current Supabase key names, not the retired ones', () => {
  applyTestEnv();
  const env = getEnv();
  assert.equal(env.supabasePublishableKey, 'test-publishable-key');
  assert.equal(env.supabaseSecretKey, 'test-secret-key');
  assert.equal(env.supabaseAnonKey, undefined);
  assert.equal(env.supabaseServiceRoleKey, undefined);
});

test('retired variable names are never consumed and are reported as renames', () => {
  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: undefined, SUPABASE_SECRET_KEY: undefined });
  process.env.SUPABASE_ANON_KEY = 'legacy-anon';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'legacy-service-role';
  try {
    const status = getConfigStatus();
    assert.equal(status.configured, false);
    assert.deepEqual([...status.missing].sort(), ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY']);
    assert.deepEqual(status.legacy, [
      { from: 'SUPABASE_ANON_KEY', to: 'SUPABASE_PUBLISHABLE_KEY' },
      { from: 'SUPABASE_SERVICE_ROLE_KEY', to: 'SUPABASE_SECRET_KEY' },
    ]);
    assert.throws(
      () => getEnv(),
      (error) => error.code === 'SETUP_REQUIRED' && /Rename it to SUPABASE_PUBLISHABLE_KEY/.test(error.message)
    );
  } finally {
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    applyTestEnv();
  }
});

test('a secret key in the publishable slot is rejected before it reaches the browser', () => {
  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: FAKE_SECRET_KEY });
  try {
    const status = getConfigStatus();
    assert.equal(status.configured, false);
    assert.ok(status.invalid.includes('SUPABASE_PUBLISHABLE_KEY'));
  } finally {
    applyTestEnv();
  }
});

test('a publishable key in the secret slot is rejected', () => {
  applyTestEnv({ SUPABASE_SECRET_KEY: FAKE_PUBLISHABLE_KEY });
  try {
    assert.ok(getConfigStatus().invalid.includes('SUPABASE_SECRET_KEY'));
    assert.throws(() => getEnv(), (error) => error.invalid.includes('SUPABASE_SECRET_KEY'));
  } finally {
    applyTestEnv();
  }
});

test('identical publishable and secret keys are rejected', () => {
  applyTestEnv({ SUPABASE_PUBLISHABLE_KEY: 'same-key', SUPABASE_SECRET_KEY: 'same-key' });
  try {
    assert.ok(getConfigStatus().invalid.includes('SUPABASE_SECRET_KEY'));
  } finally {
    applyTestEnv();
  }
});

test('config status groups missing names by capability', () => {
  applyTestEnv({ META_APP_ID: undefined, META_APP_SECRET: undefined, SUPABASE_SECRET_KEY: undefined });
  try {
    const status = getConfigStatus();
    const byId = Object.fromEntries(status.groups.map((group) => [group.id, group.missing]));
    assert.deepEqual(byId.supabase, ['SUPABASE_SECRET_KEY']);
    assert.deepEqual([...byId.instagram].sort(), ['META_APP_ID', 'META_APP_SECRET']);
    // Sign-in does not depend on Meta, which is what the setup screen explains.
    assert.ok(!status.groups.some((group) => group.id === 'supabase' && group.missing.includes('SUPABASE_URL')));
  } finally {
    applyTestEnv();
  }
});
