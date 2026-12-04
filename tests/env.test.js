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
