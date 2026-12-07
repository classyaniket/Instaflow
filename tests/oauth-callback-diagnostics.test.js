import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTestEnv } from './helpers.js';
import { createFakeBackend } from './webhook-store.js';
import { createSignedState } from '../api/_lib/crypto.js';
import { oauthConfigBinding } from '../api/_lib/meta.js';
import { resetRateLimits } from '../api/_lib/rate-limit.js';
import callback from '../api/_lib/handlers/auth/instagram-callback.js';
import connect from '../api/_lib/handlers/auth/instagram-connect.js';
import { getInstagramOAuthErrorMessage } from '../js/instagram-oauth-errors.js';

const IG_ID = '17841400000000001';
const REQUIRED_SCOPES = ['instagram_basic', 'instagram_manage_comments', 'instagram_manage_messages'];
const DIAGNOSTIC_PREFIX = '[oauth] callback failure: ';

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeScenario({ mode = 'unified', failAt, accounts = [], failNotification = false, metaError } = {}) {
  const env = applyTestEnv({
    META_LOGIN_CONFIG_ID: mode === 'unified' ? '987654321' : undefined,
  });
  resetRateLimits();
  const backend = createFakeBackend({ accounts });
  const backendFetch = globalThis.fetch;
  const metaCalls = [];
  let metaErrorMessage = 'Meta rejected the OAuth request.';

  globalThis.fetch = async (input, init = {}) => {
    const url = input instanceof URL
      ? new URL(input.toString())
      : new URL(typeof input === 'string' ? input : input.url);
    const method = String(init.method || 'GET').toUpperCase();

    if (url.hostname.endsWith('.supabase.co')) {
      if (failAt === 'database_lookup' && method === 'GET' && url.pathname === '/rest/v1/instagram_accounts') {
        return jsonResponse({ code: '42501', message: 'permission denied for test table' }, 403);
      }
      if (failAt === 'database_write' && method === 'POST' && url.pathname === '/rest/v1/instagram_accounts') {
        return jsonResponse({ code: '42501', message: 'permission denied for test table' }, 403);
      }
      if (failAt === 'empty_account_write' && method === 'POST' && url.pathname === '/rest/v1/instagram_accounts') {
        return jsonResponse([], 201);
      }
      if (failNotification && method === 'POST' && url.pathname === '/rest/v1/notifications') {
        return jsonResponse({ code: '23514', message: 'notification insert rejected' }, 500);
      }
      return backendFetch(input, init);
    }

    if (mode === 'unified' && url.hostname === 'graph.facebook.com') {
      metaCalls.push({ path: url.pathname, method });
      const path = url.pathname;
      if (path.endsWith('/oauth/access_token')) {
        if (failAt === 'unified_code_exchange') {
          return jsonResponse({
            error: metaError ?? { message: metaErrorMessage, code: 190, error_subcode: 467 },
          }, 400);
        }
        return jsonResponse({ access_token: 'test-unified-access-token' });
      }
      if (path.endsWith('/debug_token')) {
        if (failAt === 'unified_token_inspection') {
          return jsonResponse({
            data: {
              is_valid: true,
              app_id: env.META_APP_ID,
              type: 'USER',
              expires_at: 0,
              scopes: REQUIRED_SCOPES,
            },
          });
        }
        return jsonResponse({
          data: {
            is_valid: true,
            app_id: env.META_APP_ID,
            type: 'SYSTEM_USER',
            expires_at: 0,
            scopes: REQUIRED_SCOPES,
          },
        });
      }
      if (path.endsWith('/me/assigned_instagram_accounts')) {
        if (failAt === 'unified_account_discovery') return jsonResponse({ data: [] });
        if (failAt === 'multiple_instagram_accounts') {
          return jsonResponse({ data: [{ id: IG_ID }, { id: '17841400000000002' }] });
        }
        return jsonResponse({ data: [{ id: IG_ID }] });
      }
      if (path === `/v27.0/${IG_ID}`) {
        if (failAt === 'unified_profile_lookup') {
          return jsonResponse({ error: { message: metaErrorMessage, code: 190 } }, 400);
        }
        if (failAt === 'profile_validation') return jsonResponse({ id: '17841400000000002', username: 'creator' });
        return jsonResponse({ id: IG_ID, username: 'creator' });
      }
      if (path.endsWith('/subscribed_apps')) {
        if (failAt === 'webhook_subscription') {
          return jsonResponse({ error: { message: metaErrorMessage, code: 190 } }, 400);
        }
        return jsonResponse({ success: true });
      }
      throw new Error(`Unexpected test Meta endpoint: ${path}`);
    }

    if (mode === 'instagram' && url.hostname === 'api.instagram.com' && url.pathname === '/oauth/access_token') {
      if (failAt === 'instagram_code_exchange') {
        return jsonResponse({
          error_type: 'OAuthException',
          code: 190,
          error_message: metaErrorMessage,
        }, 400);
      }
      return backendFetch(input, init);
    }

    if (mode === 'instagram' && url.hostname === 'graph.instagram.com' && url.pathname === '/access_token' &&
        failAt === 'instagram_long_lived_token_exchange') {
      return jsonResponse({ error: { message: metaErrorMessage, code: 190 } }, 400);
    }

    return backendFetch(input, init);
  };

  const statePayload = {
    uid: 'user-1',
    mode,
    binding: oauthConfigBinding(),
    startHostMatchesCallbackHost: true,
    startRequestWasSecure: true,
  };
  const state = createSignedState(statePayload);
  const code = 'oauth-code-do-not-log';

  return {
    backend,
    code,
    env,
    metaCalls,
    state,
    setMetaErrorMessage(value) {
      metaErrorMessage = value;
    },
  };
}

function invokeCallback({
  code,
  state,
  cookie = `instaflow_oauth_state=${state}`,
  providerError,
  errorDescription,
  host = 'instaflow.test',
  proto = 'https',
}) {
  const query = new URLSearchParams();
  if (code !== undefined) query.set('code', code);
  if (providerError !== undefined) query.set('error', providerError);
  if (errorDescription !== undefined) query.set('error_description', errorDescription);
  query.set('state', state);

  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(key, value) {
        this.headers[key.toLowerCase()] = value;
      },
      end(body) {
        resolve({ status: this.statusCode, headers: this.headers, body: body || '' });
      },
    };
    const req = {
      method: 'GET',
      url: `/api/auth/instagram-callback?${query.toString()}`,
      headers: { host, 'x-forwarded-proto': proto, cookie },
      socket: { remoteAddress: '127.0.0.1' },
    };
    Promise.resolve(callback(req, res)).catch(reject);
  });
}

function invokeConnect({ host = 'instaflow.test', proto = 'https' } = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(key, value) {
        this.headers[key.toLowerCase()] = value;
      },
      end(body) {
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {
          /* The error response body is not needed by these OAuth diagnostics. */
        }
        resolve({ status: this.statusCode, headers: this.headers, body: body || '', json });
      },
    };
    const req = {
      method: 'POST',
      url: '/api/auth/instagram-connect',
      headers: {
        host,
        'x-forwarded-proto': proto,
        authorization: 'Bearer valid-access-token',
        'content-type': 'application/json',
      },
      body: {},
      socket: { remoteAddress: '127.0.0.1' },
    };
    Promise.resolve(connect(req, res)).catch(reject);
  });
}

async function captureErrors(run) {
  const original = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.map(String).join(' '));
  try {
    return { result: await run(), logs };
  } finally {
    console.error = original;
  }
}

function oauthDiagnostic(logs) {
  const line = logs.find((entry) => entry.startsWith(DIAGNOSTIC_PREFIX));
  assert.ok(line, `expected a safe OAuth diagnostic in: ${logs.join('\n')}`);
  return JSON.parse(line.slice(DIAGNOSTIC_PREFIX.length));
}

function callbackReason(result) {
  assert.equal(result.status, 302);
  const location = new URL(result.headers.location);
  assert.equal(location.pathname, '/settings');
  assert.equal(location.searchParams.get('instagram'), 'error');
  return location.searchParams.get('reason');
}

test('Unified callback failures identify the Meta stage and actual safe error code', async () => {
  const cases = [
    {
      failAt: 'unified_code_exchange',
      reason: 'token_exchange_failed',
      stage: 'unified_code_exchange',
      errorCode: 'META_API_ERROR',
      metaCode: 190,
      metaSubCode: 467,
    },
    {
      failAt: 'unified_token_inspection',
      reason: 'token_inspection_failed',
      stage: 'unified_token_inspection',
      errorCode: 'META_API_ERROR',
    },
    {
      failAt: 'unified_account_discovery',
      reason: 'no_instagram_account',
      stage: 'unified_account_discovery',
      errorCode: 'NO_INSTAGRAM_ACCOUNT',
    },
    {
      failAt: 'multiple_instagram_accounts',
      reason: 'multiple_instagram_accounts',
      stage: 'unified_account_discovery',
      errorCode: 'MULTIPLE_INSTAGRAM_ACCOUNTS',
    },
    {
      failAt: 'unified_profile_lookup',
      reason: 'profile_lookup_failed',
      stage: 'unified_profile_lookup',
      errorCode: 'META_API_ERROR',
      metaCode: 190,
    },
    {
      failAt: 'profile_validation',
      reason: 'profile_lookup_failed',
      stage: 'profile_validation',
      errorCode: 'META_PROFILE_FAILED',
    },
  ];

  for (const expected of cases) {
    const originalFetch = globalThis.fetch;
    try {
      const scenario = makeScenario({ failAt: expected.failAt });
      const { result, logs } = await captureErrors(() => invokeCallback(scenario));
      assert.equal(callbackReason(result), expected.reason, expected.failAt);
      assert.match(result.headers['set-cookie'], /^instaflow_oauth_state=;/);
      assert.match(result.headers['set-cookie'], /Max-Age=0/);
      assert.match(result.headers['set-cookie'], /HttpOnly/);
      assert.match(result.headers['set-cookie'], /SameSite=Lax/);
      assert.match(result.headers['set-cookie'], /Secure/);

      const diagnostic = oauthDiagnostic(logs);
      assert.equal(diagnostic.stage, expected.stage);
      assert.equal(diagnostic.errorCode, expected.errorCode);
      assert.equal(diagnostic.mode, 'unified');
      if (expected.metaCode !== undefined) assert.equal(diagnostic.metaCode, expected.metaCode);
      if (expected.metaSubCode !== undefined) assert.equal(diagnostic.metaSubCode, expected.metaSubCode);
      assert.equal(result.headers.location.includes(scenario.code), false);
      assert.equal(result.headers.location.includes(scenario.state), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test('state mismatch is diagnosed without consuming the HttpOnly state cookie or reaching Meta', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const scenario = makeScenario();
    const { result, logs } = await captureErrors(() => invokeCallback({
      ...scenario,
      cookie: 'instaflow_oauth_state=forged-value',
    }));
    assert.equal(callbackReason(result), 'invalid_state');
    assert.equal(result.headers['set-cookie'], undefined);
    assert.equal(scenario.metaCalls.length, 0);
    const diagnostic = oauthDiagnostic(logs);
    assert.equal(diagnostic.stage, 'state_cookie_validation');
    assert.equal(diagnostic.errorCode, 'INVALID_STATE');
    assert.equal(diagnostic.stateCookiePresent, true);
    assert.equal(diagnostic.stateCookieMatches, false);
    assert.equal(diagnostic.signedStateValid, true);
    assert.equal(diagnostic.startHostMatchesCallbackHost, true);
    assert.equal(diagnostic.startRequestWasSecure, true);
    assert.equal(diagnostic.callbackHostMatchesConfigured, true);
    assert.equal(diagnostic.callbackRequestWasSecure, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('cross-host connect records only safe context flags and the callback rejects the missing host-only cookie', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const scenario = makeScenario();
    const started = await invokeConnect({ host: 'app.instaflow.test' });
    assert.equal(started.status, 200);

    const authorizeUrl = new URL(started.json.data.authorizeUrl);
    const state = authorizeUrl.searchParams.get('state');
    const callbackUrl = new URL(authorizeUrl.searchParams.get('redirect_uri'));
    const setCookie = started.headers['set-cookie'];
    assert.equal(callbackUrl.hostname, 'instaflow.test');
    assert.match(setCookie, /^instaflow_oauth_state=/);
    assert.match(setCookie, /Path=\//);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Secure/);
    assert.doesNotMatch(setCookie, /Domain=/i);

    // The browser stores this as an app.instaflow.test host-only cookie, but
    // Meta returns to instaflow.test. Simulate the cookie being absent there.
    const { result, logs } = await captureErrors(() => invokeCallback({
      code: scenario.code,
      state,
      cookie: '',
      host: 'instaflow.test',
    }));
    assert.equal(callbackReason(result), 'invalid_state');
    assert.equal(scenario.metaCalls.length, 0);
    assert.equal(scenario.backend.db.instagram_accounts.length, 0);

    const diagnostic = oauthDiagnostic(logs);
    assert.deepEqual(diagnostic, {
      stage: 'state_cookie_validation',
      errorCode: 'INVALID_STATE',
      stateCookiePresent: false,
      stateCookieMatches: false,
      signedStateValid: true,
      startHostMatchesCallbackHost: false,
      startRequestWasSecure: true,
      callbackHostMatchesConfigured: true,
      callbackRequestWasSecure: true,
      status: 400,
    });

    const combined = logs.join('\\n');
    for (const sensitive of [
      state,
      scenario.code,
      setCookie,
      'app.instaflow.test',
      'instaflow.test',
      scenario.env.META_APP_SECRET,
      scenario.env.ENCRYPTION_KEY,
      'user-1',
    ]) {
      assert.equal(combined.includes(sensitive), false, 'OAuth diagnostics must not log sensitive values or hostnames');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('same-host connect sends the issued HttpOnly cookie through a successful callback', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const scenario = makeScenario();
    const started = await invokeConnect({ host: 'instaflow.test' });
    assert.equal(started.status, 200);

    const authorizeUrl = new URL(started.json.data.authorizeUrl);
    const state = authorizeUrl.searchParams.get('state');
    const cookie = started.headers['set-cookie'].split(';', 1)[0];
    assert.equal(authorizeUrl.searchParams.get('redirect_uri'), scenario.env.META_REDIRECT_URI);
    assert.match(started.headers['set-cookie'], /Path=\//);
    assert.match(started.headers['set-cookie'], /Max-Age=600/);
    assert.match(started.headers['set-cookie'], /HttpOnly/);
    assert.match(started.headers['set-cookie'], /SameSite=Lax/);
    assert.match(started.headers['set-cookie'], /Secure/);
    assert.doesNotMatch(started.headers['set-cookie'], /Domain=/i);

    const result = await invokeCallback({ code: scenario.code, state, cookie });
    assert.equal(result.status, 302);
    assert.match(result.headers.location, /instagram=connected/);
    assert.match(result.headers['set-cookie'], /Path=\//);
    assert.match(result.headers['set-cookie'], /Max-Age=0/);
    assert.match(result.headers['set-cookie'], /HttpOnly/);
    assert.match(result.headers['set-cookie'], /SameSite=Lax/);
    assert.match(result.headers['set-cookie'], /Secure/);
    assert.doesNotMatch(result.headers['set-cookie'], /Domain=/i);
    assert.equal(scenario.metaCalls.some((call) => call.path.endsWith('/oauth/access_token')), true);
    assert.equal(scenario.backend.db.instagram_accounts.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Meta provider errors log only a normalized code and never error_description', async () => {
  const providerCases = [
    { providerError: 'access_denied', reason: 'access_denied', errorCode: 'ACCESS_DENIED' },
    { providerError: 'invalid_scope', reason: 'provider_error', errorCode: 'OAUTH_INVALID_SCOPE' },
  ];

  for (const expected of providerCases) {
    const originalFetch = globalThis.fetch;
    try {
      const scenario = makeScenario();
      const errorDescription = `Do not log ${scenario.code} ${scenario.state} ${scenario.env.META_APP_SECRET}`;
      const { result, logs } = await captureErrors(() => invokeCallback({
        state: scenario.state,
        providerError: expected.providerError,
        errorDescription,
      }));
      assert.equal(callbackReason(result), expected.reason);
      const diagnostic = oauthDiagnostic(logs);
      assert.equal(diagnostic.stage, 'provider_response');
      assert.equal(diagnostic.errorCode, expected.errorCode);
      const combined = logs.join('\\n');
      assert.equal(combined.includes(errorDescription), false);
      assert.equal(combined.includes(scenario.state), false);
      assert.equal(combined.includes(scenario.env.META_APP_SECRET), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test('database lookup and persistence failures are distinct and include safe SQLSTATE diagnostics', async () => {
  for (const expected of [
    { failAt: 'database_lookup', stage: 'existing_account_lookup', reason: 'database_lookup_failed', errorCode: 'DATABASE_ERROR', supabaseStatus: 403 },
    { failAt: 'database_write', stage: 'persist_connected_account', reason: 'database_write_failed', errorCode: 'DATABASE_ERROR', supabaseStatus: 403 },
    { failAt: 'empty_account_write', stage: 'persist_connected_account', reason: 'database_write_failed', errorCode: 'ACCOUNT_PERSIST_FAILED' },
  ]) {
    const originalFetch = globalThis.fetch;
    try {
      const scenario = makeScenario({ failAt: expected.failAt });
      const { result, logs } = await captureErrors(() => invokeCallback(scenario));
      assert.equal(callbackReason(result), expected.reason);

      const diagnostic = oauthDiagnostic(logs);
      assert.equal(diagnostic.stage, expected.stage);
      assert.equal(diagnostic.errorCode, expected.errorCode);
      if (expected.supabaseStatus) {
        assert.equal(diagnostic.supabaseStatus, expected.supabaseStatus);
        assert.equal(diagnostic.supabaseCode, '42501');
      }
      assert.equal(result.headers.location.includes(scenario.code), false);
      assert.equal(result.headers.location.includes(scenario.state), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test('an Instagram account already linked to another user is reported as a conflict', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const scenario = makeScenario({
      accounts: [{ id: 'other-account', user_id: 'user-2', ig_user_id: IG_ID, status: 'connected' }],
    });
    const { result, logs } = await captureErrors(() => invokeCallback(scenario));
    assert.equal(callbackReason(result), 'account_already_linked');
    const diagnostic = oauthDiagnostic(logs);
    assert.equal(diagnostic.stage, 'account_ownership_check');
    assert.equal(diagnostic.errorCode, 'ACCOUNT_ALREADY_LINKED');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('legacy Instagram Login logs the short-lived and long-lived token exchange stages', async () => {
  for (const expected of [
    { failAt: 'instagram_code_exchange', stage: 'instagram_code_exchange' },
    { failAt: 'instagram_long_lived_token_exchange', stage: 'instagram_long_lived_token_exchange' },
  ]) {
    const originalFetch = globalThis.fetch;
    try {
      const scenario = makeScenario({ mode: 'instagram', failAt: expected.failAt });
      const { result, logs } = await captureErrors(() => invokeCallback(scenario));
      assert.equal(callbackReason(result), 'token_exchange_failed');
      const diagnostic = oauthDiagnostic(logs);
      assert.equal(diagnostic.stage, expected.stage);
      assert.equal(diagnostic.errorCode, 'META_API_ERROR');
      assert.equal(diagnostic.metaCode, 190);
      assert.equal(diagnostic.mode, 'instagram');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test('OAuth diagnostic logs never include codes, tokens, cookies, state, or server secrets', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const scenario = makeScenario({ failAt: 'unified_code_exchange' });
    const accessToken = 'access-token-do-not-log';
    const cookie = `instaflow_oauth_state=${scenario.state}`;
    scenario.setMetaErrorMessage([
      scenario.code,
      accessToken,
      cookie,
      scenario.state,
      scenario.env.META_APP_SECRET,
      scenario.env.ENCRYPTION_KEY,
    ].join('|'));

    const { result, logs } = await captureErrors(() => invokeCallback(scenario));
    assert.equal(callbackReason(result), 'token_exchange_failed');
    const combined = logs.join('\n');
    for (const secret of [
      scenario.code,
      accessToken,
      cookie,
      scenario.state,
      scenario.env.META_APP_SECRET,
      scenario.env.ENCRYPTION_KEY,
    ]) {
      assert.equal(combined.includes(secret), false, `OAuth diagnostics leaked sensitive material: ${secret}`);
    }

    const diagnostic = oauthDiagnostic(logs);
    assert.deepEqual(diagnostic, {
      stage: 'unified_code_exchange',
      errorCode: 'META_API_ERROR',
      mode: 'unified',
      status: 400,
      metaCode: 190,
      metaSubCode: 467,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Meta callback diagnostics include validated error type, numeric subcode, and fbtrace_id without logging raw messages', async () => {
  const cases = [
    {
      label: 'Meta error code 1 without subcode',
      metaError: {
        message: 'Error validating client secret. secret-must-not-log',
        type: 'OAuthException',
        code: 1,
        fbtrace_id: 'Afw3nVfQTe6GmVSZ4o_gzoP',
      },
      expected: {
        stage: 'unified_code_exchange',
        errorCode: 'META_API_ERROR',
        mode: 'unified',
        status: 400,
        metaCode: 1,
        metaErrorType: 'OAuthException',
        metaTraceId: 'Afw3nVfQTe6GmVSZ4o_gzoP',
      },
    },
    {
      label: 'Meta error with numeric string subcode and slash in fbtrace_id',
      metaError: {
        message: 'Raw Meta message secret-must-not-log',
        type: 'GraphMethodException',
        code: '100',
        error_subcode: '36008',
        fbtrace_id: 'EcbnYPgb/sm',
      },
      expected: {
        stage: 'unified_code_exchange',
        errorCode: 'META_API_ERROR',
        mode: 'unified',
        status: 400,
        metaCode: 100,
        metaSubCode: 36008,
        metaErrorType: 'GraphMethodException',
        metaTraceId: 'EcbnYPgb/sm',
      },
    },
    {
      label: 'drops invalid or secret-like type, subcode, and fbtrace_id values',
      metaError: {
        message: 'secret-must-not-log',
        type: '0123456789abcdef0123456789abcdef',
        code: 1,
        error_subcode: 'not-a-number',
        fbtrace_id: '0123456789abcdef0123456789abcdef',
      },
      expected: {
        stage: 'unified_code_exchange',
        errorCode: 'META_API_ERROR',
        mode: 'unified',
        status: 400,
        metaCode: 1,
      },
    },
    {
      label: 'drops delimiter-bearing and oversized type and fbtrace_id values',
      metaError: {
        message: 'secret-must-not-log',
        type: 'OAuthException|leaked=cookie',
        code: 1,
        error_subcode: 0,
        fbtrace_id: `AQ${'a'.repeat(80)}`,
      },
      expected: {
        stage: 'unified_code_exchange',
        errorCode: 'META_API_ERROR',
        mode: 'unified',
        status: 400,
        metaCode: 1,
      },
    },
  ];

  for (const { label, metaError, expected } of cases) {
    const originalFetch = globalThis.fetch;
    try {
      const scenario = makeScenario({ failAt: 'unified_code_exchange', metaError });
      const { result, logs } = await captureErrors(() => invokeCallback(scenario));
      assert.equal(callbackReason(result), 'token_exchange_failed', label);
      assert.equal(logs.join('\n').includes('secret-must-not-log'), false, label);
      assert.equal(logs.join('\n').includes('0123456789abcdef0123456789abcdef'), false, label);
      assert.equal(logs.join('\n').includes('leaked=cookie'), false, label);
      assert.deepEqual(oauthDiagnostic(logs), expected, label);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test('Meta user-facing details are reported only as presence, never as free text', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const scenario = makeScenario({ failAt: 'unified_code_exchange', metaError: {
      code: 1, type: 'OAuthException', fbtrace_id: 'Afw3nVfQTe6GmVSZ4o_gzoP',
      error_user_title: 'oauth-code-do-not-log',
      error_user_msg: 'secret-must-not-log',
      message: 'secret-must-not-log',
    } });
    const { logs } = await captureErrors(() => invokeCallback(scenario));
    const diagnostic = oauthDiagnostic(logs);
    assert.equal(diagnostic.metaUserTitlePresent, true);
    assert.equal(diagnostic.metaUserMessagePresent, true);
    assert.equal(logs.join('\n').includes('secret-must-not-log'), false);
    assert.equal(logs.join('\n').includes(scenario.code), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Instagram Login token exchange preserves top-level error_type in safe diagnostics', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const scenario = makeScenario({ mode: 'instagram', failAt: 'instagram_code_exchange' });
    const { result, logs } = await captureErrors(() => invokeCallback(scenario));
    assert.equal(callbackReason(result), 'token_exchange_failed');
    const diagnostic = oauthDiagnostic(logs);
    assert.equal(diagnostic.metaErrorType, 'OAuthException');
    assert.equal(diagnostic.metaTraceId, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('webhook and notification failures are logged by stage without breaking a saved connection', async () => {
  for (const scenarioOptions of [
    { failAt: 'webhook_subscription', expectedStage: 'webhook_subscription', expectedCode: 'META_API_ERROR' },
    { failNotification: true, expectedStage: 'notify_account_connected', expectedCode: 'DATABASE_ERROR' },
  ]) {
    const originalFetch = globalThis.fetch;
    try {
      const scenario = makeScenario(scenarioOptions);
      const { result, logs } = await captureErrors(() => invokeCallback(scenario));
      assert.equal(result.status, 302);
      assert.match(result.headers.location, /instagram=connected/);
      assert.equal(scenario.backend.db.instagram_accounts.length, 1);

      const diagnostic = oauthDiagnostic(logs);
      assert.equal(diagnostic.stage, scenarioOptions.expectedStage);
      assert.equal(diagnostic.errorCode, scenarioOptions.expectedCode);
      if (scenarioOptions.failAt === 'webhook_subscription') assert.equal(diagnostic.metaCode, 190);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test('the settings error category distinguishes callback stages and rejects arbitrary query keys', () => {
  const exchange = getInstagramOAuthErrorMessage('token_exchange_failed');
  const inspection = getInstagramOAuthErrorMessage('token_inspection_failed');
  const database = getInstagramOAuthErrorMessage('database_write_failed');
  assert.match(exchange, /did not issue an access token/i);
  assert.match(inspection, /could not validate/i);
  assert.match(database, /saving the connection/i);
  assert.notEqual(exchange, inspection);
  assert.equal(getInstagramOAuthErrorMessage('toString'), getInstagramOAuthErrorMessage('unknown_reason'));
  assert.match(getInstagramOAuthErrorMessage('invalid_state'), /fresh connection/i);
});

test('temporary cookie diagnostics correlate attempts without exposing credentials', async () => {
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  const logs = [];
  console.info = (...args) => logs.push(args.map(String).join(' '));
  try {
    const scenario = makeScenario();
    const first = await invokeConnect({ host: 'app.instaflow.test' });
    const second = await invokeConnect({ host: 'app.instaflow.test' });
    const firstState = new URL(first.json.data.authorizeUrl).searchParams.get('state');
    const secondState = new URL(second.json.data.authorizeUrl).searchParams.get('state');
    const firstCookie = first.headers['set-cookie'].split(';')[0];
    const secondCookie = second.headers['set-cookie'].split(';')[0];
    const replacement = await invokeCallback({ state: firstState, code: scenario.code, cookie: secondCookie });
    const missing = await invokeCallback({ state: firstState, code: scenario.code, cookie: '' });
    const forged = await invokeCallback({ state: firstState, code: scenario.code, cookie: 'instaflow_oauth_state=forged-secret-value' });
    assert.equal(callbackReason(replacement), 'invalid_state');
    assert.equal(callbackReason(missing), 'invalid_state');
    assert.equal(callbackReason(forged), 'invalid_state');
    assert.equal(scenario.metaCalls.length, 0);
    const success = await invokeCallback({ state: secondState, code: scenario.code, cookie: secondCookie });
    assert.match(success.headers.location, /instagram=connected/);

    const prefix = '[oauth] state cookie diagnostic: ';
    const entries = logs.filter((line) => line.startsWith(prefix)).map((line) => JSON.parse(line.slice(prefix.length)));
    assert.equal(entries.length, 6);
    const [start1, start2, replaced, absent, invalid, completed] = entries;
    assert.match(start1.attemptId, /^[a-f0-9]{32}$/);
    assert.notEqual(start1.attemptId, start2.attemptId);
    assert.equal(start1.startHostname, 'app.instaflow.test');
    assert.equal(start1.startHostMatchesCallbackHost, false);
    assert.equal(start1.startRequestWasSecure, true);
    assert.equal(start1.cookieHeaderSet, true);
    assert.deepEqual(start1.cookieAttributes, {
      path: '/', maxAge: 600, httpOnly: true, sameSite: 'Lax', secure: true, domain: null,
    });
    assert.equal(replaced.attemptId, start1.attemptId);
    assert.equal(replaced.callbackHostname, 'instaflow.test');
    assert.equal(replaced.cookieReceived, true);
    assert.equal(replaced.differentSignedAttemptCookie, true);
    assert.ok(Number.isSafeInteger(replaced.elapsedMs) && replaced.elapsedMs >= 0);
    assert.equal(replaced.startHostMatchesCallbackHost, false);
    assert.equal(replaced.startRequestWasSecure, true);
    assert.equal(absent.cookieReceived, false);
    assert.equal(absent.differentSignedAttemptCookie, null);
    assert.equal(invalid.differentSignedAttemptCookie, null);
    assert.equal(completed.attemptId, start2.attemptId);
    assert.equal(completed.differentSignedAttemptCookie, false);
    for (const sensitive of [firstState, secondState, firstCookie, secondCookie, scenario.code,
      'forged-secret-value', scenario.env.META_APP_SECRET, scenario.env.ENCRYPTION_KEY, 'valid-access-token', 'user-1']) {
      assert.equal(logs.join('\n').includes(sensitive), false, 'diagnostic logs must not contain credentials or state');
    }
  } finally {
    console.info = originalInfo;
    globalThis.fetch = originalFetch;
  }
});

test('expired and invalid states cannot bypass validation through diagnostic verification', async () => {
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  const logs = [];
  console.info = (...args) => logs.push(args.map(String).join(' '));
  try {
    const scenario = makeScenario();
    const expired = createSignedState({ uid: 'user-1', attemptId: 'a'.repeat(32), t: Date.now() - 601000 });
    const result = await invokeCallback({ state: expired, code: scenario.code });
    assert.equal(callbackReason(result), 'invalid_state');
    assert.equal(scenario.metaCalls.length, 0);
    const diagnostic = JSON.parse(logs[0].slice('[oauth] state cookie diagnostic: '.length));
    assert.equal(diagnostic.attemptId, 'a'.repeat(32));
    assert.ok(diagnostic.elapsedMs >= 601000);
    logs.length = 0;
    const invalid = await invokeCallback({ state: `${expired}x`, code: scenario.code, cookie: '' });
    assert.equal(callbackReason(invalid), 'invalid_state');
    const invalidDiagnostic = JSON.parse(logs[0].slice('[oauth] state cookie diagnostic: '.length));
    assert.equal(invalidDiagnostic.attemptId, undefined);
    assert.equal(invalidDiagnostic.elapsedMs, undefined);
  } finally {
    console.info = originalInfo;
    globalThis.fetch = originalFetch;
  }
});
