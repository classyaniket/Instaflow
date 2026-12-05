/** Shared test fixture: a fully valid, fake configuration (never real secrets). */
import { randomBytes } from 'node:crypto';

export const TEST_ENCRYPTION_KEY = randomBytes(32).toString('base64');

export function applyTestEnv(overrides = {}) {
  const values = {
    SUPABASE_URL: 'https://test-project.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
    SUPABASE_SECRET_KEY: 'test-secret-key',
    META_APP_ID: '1234567890',
    META_APP_SECRET: 'test-app-secret',
    META_GRAPH_API_VERSION: '27.0',
    META_REDIRECT_URI: 'https://instaflow.test/api/auth/instagram-callback',
    META_WEBHOOK_VERIFY_TOKEN: 'test-verify-token-0123456789',
    APP_BASE_URL: 'https://instaflow.test',
    APP_ENV: 'test',
    ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    RATE_LIMIT_MAX_REQUESTS: '1000',
    RATE_LIMIT_WINDOW_SECONDS: '60',
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return values;
}

export function mockRequest({ method = 'GET', headers = {}, body, url = '/' } = {}) {
  return { method, headers, body, url, socket: { remoteAddress: '127.0.0.1' } };
}
