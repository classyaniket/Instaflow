/**
 * GET /api/auth/instagram-callback
 * Handles Meta's OAuth redirect:
 *   1. validates the signed state against the HttpOnly cookie (CSRF + replay)
 *   2. swaps the code for a short-lived token, then a 60-day token
 *   3. fetches the profile and stores the token ENCRYPTED with ENCRYPTION_KEY
 *
 * Dispatched by api/auth/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, parseCookies, serializeCookie, sendError, ApiError, badRequest } from '../../http.js';
import { verifySignedState, encryptSecret } from '../../crypto.js';
import {
  oauthConfigBinding,
  exchangeCodeForToken,
  exchangeUnifiedCode,
  inspectUnifiedToken,
  discoverUnifiedAccount,
  exchangeForLongLivedToken,
  getProfile,
  enableWebhookSubscriptions,
} from '../../meta.js';
import { getEnv, scopesForMode } from '../../env.js';
import { selectOne, insert, update } from '../../supabase.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { createNotification, NOTIFICATION_TYPES } from '../../notifications.js';
import { diagnosticHostname, requestHostMatchesUrl, requestWasSecure } from '../../oauth-request-context.js';

const STATE_COOKIE = 'instaflow_oauth_state';

// Only fixed application/provider error identifiers are allowed into logs.
// In particular, never log an Error's message, stack, or arbitrary `code`.
const SAFE_CALLBACK_ERROR_CODES = new Set([
  'BAD_REQUEST',
  'RATE_LIMITED',
  'INVALID_STATE',
  'ACCESS_DENIED',
  'OAUTH_PROVIDER_ERROR',
  'OAUTH_INVALID_REQUEST',
  'OAUTH_UNAUTHORIZED_CLIENT',
  'OAUTH_UNSUPPORTED_RESPONSE_TYPE',
  'OAUTH_INVALID_SCOPE',
  'OAUTH_SERVER_ERROR',
  'OAUTH_TEMPORARILY_UNAVAILABLE',
  'META_API_ERROR',
  'META_PROFILE_FAILED',
  'NO_INSTAGRAM_ACCOUNT',
  'MULTIPLE_INSTAGRAM_ACCOUNTS',
  'ACCOUNT_ALREADY_LINKED',
  'ACCOUNT_PERSIST_FAILED',
  'DATABASE_ERROR',
  'SETUP_REQUIRED',
]);

// Meta's OAuth `error` query parameter follows the standard OAuth error names.
// Only recognized values are logged, after conversion to fixed identifiers.
const PROVIDER_ERROR_CODES = Object.freeze({
  access_denied: 'ACCESS_DENIED',
  invalid_request: 'OAUTH_INVALID_REQUEST',
  unauthorized_client: 'OAUTH_UNAUTHORIZED_CLIENT',
  unsupported_response_type: 'OAUTH_UNSUPPORTED_RESPONSE_TYPE',
  invalid_scope: 'OAUTH_INVALID_SCOPE',
  server_error: 'OAUTH_SERVER_ERROR',
  temporarily_unavailable: 'OAUTH_TEMPORARILY_UNAVAILABLE',
});

// If an error code is shared by several stages (for example META_API_ERROR),
// this maps the last callback stage to a non-sensitive user-facing category.
const FAILURE_REASON_BY_STAGE = Object.freeze({
  callback_setup: 'setup_required',
  callback_input: 'bad_request',
  rate_limit: 'rate_limited',
  state_cookie_validation: 'invalid_state',
  signed_state_validation: 'invalid_state',
  state_configuration_binding: 'invalid_state',
  expire_state_cookie: 'callback_failed',
  provider_response: 'provider_error',
  failure_redirect: 'callback_failed',
  authorization_code_validation: 'bad_request',
  unified_code_exchange: 'token_exchange_failed',
  instagram_code_exchange: 'token_exchange_failed',
  instagram_long_lived_token_exchange: 'token_exchange_failed',
  token_expiry_calculation: 'token_exchange_failed',
  unified_token_inspection: 'token_inspection_failed',
  unified_account_discovery: 'account_discovery_failed',
  unified_profile_lookup: 'profile_lookup_failed',
  instagram_profile_lookup: 'profile_lookup_failed',
  profile_validation: 'profile_lookup_failed',
  existing_account_lookup: 'database_lookup_failed',
  account_ownership_check: 'account_already_linked',
  disconnect_previous_accounts: 'database_write_failed',
  encrypt_access_token: 'token_encryption_failed',
  persist_connected_account: 'database_write_failed',
  webhook_subscription: 'webhook_setup_failed',
  persist_webhook_subscription: 'database_write_failed',
  persist_webhook_failure: 'database_write_failed',
  notify_webhook_failure: 'notification_failed',
  notify_account_connected: 'notification_failed',
  notify_permission_issue: 'notification_failed',
  success_redirect: 'callback_failed',
});

function redirect(res, path, params = {}) {
  const base = getEnv().baseUrl;
  const url = new URL(path, base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  res.statusCode = 302;
  res.setHeader('Location', url.toString());
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

function safeCallbackErrorCode(error) {
  return typeof error?.code === 'string' && SAFE_CALLBACK_ERROR_CODES.has(error.code)
    ? error.code
    : 'UNEXPECTED_ERROR';
}

// Meta exception/error class names (e.g. OAuthException, GraphMethodException,
// IGApiException, OAuthPermissionsException). Restricting the suffix prevents
// arbitrary text, hex secrets, tokens, cookies, or state from ever being logged.
const SAFE_META_ERROR_TYPE_PATTERN = /^(?:[A-Za-z][A-Za-z0-9]{0,48})?(?:Exception|Error)$/;

// Meta's opaque per-request `fbtrace_id` (typically 11- or 23-char base64/base64url
// tokens such as `EJplcsCHuLu`, `EcbnYPgb/sm`, or `Afw3nVfQTe6GmVSZ4o_gzoP`).
// Rejects whitespace, delimiters (`=`, `.`, `|`, `:`, `;`, `?`, `&`), long OAuth
// codes/tokens, and 32-char lowercase hex strings matching app secrets.
const SAFE_META_TRACE_ID_PATTERN = /^[A-Za-z0-9_+/-]{6,48}$/;
const HEX_APP_SECRET_PATTERN = /^[0-9a-f]{32}$/;

function safeInteger(value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : undefined;
}

function safeMetaErrorType(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return SAFE_META_ERROR_TYPE_PATTERN.test(trimmed) ? trimmed : undefined;
}

function safeMetaTraceId(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!SAFE_META_TRACE_ID_PATTERN.test(trimmed) || HEX_APP_SECRET_PATTERN.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/** Logs stage and allowlisted codes only; never serializes the error object. */
function logCallbackFailure(stage, error, mode, stateCookieContext) {
  const errorCode = safeCallbackErrorCode(error);
  const diagnostic = {
    stage,
    errorCode,
  };
  if (mode === 'instagram' || mode === 'unified') diagnostic.mode = mode;

  // These bounded booleans explain cookie presence/matching and origin context
  // without logging Cookie/Set-Cookie headers, state, hostnames, or user data.
  if (stage === 'state_cookie_validation' && stateCookieContext) {
    for (const field of [
      'stateCookiePresent',
      'stateCookieMatches',
      'signedStateValid',
      'startHostMatchesCallbackHost',
      'startRequestWasSecure',
      'callbackHostMatchesConfigured',
      'callbackRequestWasSecure',
    ]) {
      if (typeof stateCookieContext[field] === 'boolean') {
        diagnostic[field] = stateCookieContext[field];
      }
    }
  }

  const status = safeInteger(error?.status, { min: 100, max: 599 });
  const metaCode = safeInteger(error?.metaCode, { min: 1 });
  const metaSubCode = safeInteger(error?.subCode, { min: 1 });
  const metaErrorType = errorCode === 'META_API_ERROR' ? safeMetaErrorType(error?.type) : undefined;
  const metaTraceId = errorCode === 'META_API_ERROR' ? safeMetaTraceId(error?.traceId) : undefined;
  const supabaseStatus = safeInteger(error?.details?.supabaseStatus, { min: 100, max: 599 });
  const supabaseCode = error?.details?.supabaseCode;

  if (status !== undefined) diagnostic.status = status;
  if (metaCode !== undefined) diagnostic.metaCode = metaCode;
  if (metaSubCode !== undefined) diagnostic.metaSubCode = metaSubCode;
  if (metaErrorType !== undefined) diagnostic.metaErrorType = metaErrorType;
  if (metaTraceId !== undefined) diagnostic.metaTraceId = metaTraceId;
  // Never log Meta-supplied free text, which can contain credentials or codes.
  if (errorCode === 'META_API_ERROR') {
    if (error?.hasMetaUserTitle === true) diagnostic.metaUserTitlePresent = true;
    if (error?.hasMetaUserMessage === true) diagnostic.metaUserMessagePresent = true;
  }
  if (supabaseStatus !== undefined) diagnostic.supabaseStatus = supabaseStatus;
  if (typeof supabaseCode === 'string' && /^[0-9A-Z]{5}$/.test(supabaseCode)) {
    diagnostic.supabaseCode = supabaseCode;
  }

  console.error(`[oauth] callback failure: ${JSON.stringify(diagnostic)}`);
}

function callbackFailureReason(stage, error) {
  const code = safeCallbackErrorCode(error);
  switch (code) {
    case 'BAD_REQUEST':
      return 'bad_request';
    case 'RATE_LIMITED':
      return 'rate_limited';
    case 'INVALID_STATE':
      return 'invalid_state';
    case 'ACCESS_DENIED':
      return 'access_denied';
    case 'OAUTH_PROVIDER_ERROR':
      return 'provider_error';
    case 'NO_INSTAGRAM_ACCOUNT':
      return 'no_instagram_account';
    case 'MULTIPLE_INSTAGRAM_ACCOUNTS':
      return 'multiple_instagram_accounts';
    case 'ACCOUNT_ALREADY_LINKED':
      return 'account_already_linked';
    case 'META_PROFILE_FAILED':
      return 'profile_lookup_failed';
    case 'SETUP_REQUIRED':
      return stage === 'encrypt_access_token' ? 'token_encryption_failed' : 'setup_required';
    case 'DATABASE_ERROR':
      return stage === 'existing_account_lookup' ? 'database_lookup_failed' : 'database_write_failed';
    case 'ACCOUNT_PERSIST_FAILED':
      return 'database_write_failed';
    default:
      return Object.hasOwn(FAILURE_REASON_BY_STAGE, stage)
        ? FAILURE_REASON_BY_STAGE[stage]
        : 'callback_failed';
  }
}

function failCallback(res, stage, error, mode, stateCookieContext) {
  logCallbackFailure(stage, error, mode, stateCookieContext);
  const reason = callbackFailureReason(stage, error);
  try {
    return redirect(res, '/settings', { instagram: 'error', reason });
  } catch (redirectError) {
    // If APP_BASE_URL itself is invalid, there is no safe same-origin location
    // to redirect to. Return a generic API error instead of reflecting config.
    logCallbackFailure('failure_redirect', redirectError, mode);
    return sendError(res, new ApiError(502, 'OAUTH_FAILED', 'Could not complete the Instagram connection. Please try again.'));
  }
}

function notificationFailureLogger(stage, mode) {
  return (error) => logCallbackFailure(stage, error, mode);
}

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    let stage = 'callback_setup';
    let mode;
    let stateCookieContext;
    try {
      stage = 'callback_input';
      const env = getEnv();
      const url = new URL(req.url, env.baseUrl);
      const query = url.searchParams;

      const code = query.get('code');
      const state = query.get('state');
      if (!state) throw badRequest('Missing OAuth state.');

      stage = 'rate_limit';
      enforceRateLimit(req, { max: 20, windowSeconds: 60 });

      stage = 'state_cookie_validation';
      const cookies = parseCookies(req);
      const cookiePresent = Object.hasOwn(cookies, STATE_COOKIE);
      const cookieState = cookies[STATE_COOKIE];
      const cookieMatches = cookiePresent && cookieState === state;
      // Temporary diagnostics only. A longer verification window makes expired
      // attempts observable; the normal ten-minute validation below is unchanged.
      const diagnosticState = verifySignedState(state, { maxAgeMs: 24 * 60 * 60 * 1000 });
      const diagnosticCookie = cookiePresent && !cookieMatches
        ? verifySignedState(cookieState, { maxAgeMs: 24 * 60 * 60 * 1000 }) : null;
      const validAttemptId = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
      const attemptId = validAttemptId(diagnosticState?.attemptId) ? diagnosticState.attemptId : undefined;
      const otherAttemptId = validAttemptId(diagnosticCookie?.attemptId) ? diagnosticCookie.attemptId : undefined;
      const elapsed = diagnosticState && Number.isSafeInteger(diagnosticState.t)
        ? Date.now() - diagnosticState.t : undefined;
      console.info('[oauth] state cookie diagnostic:', JSON.stringify({
        event: 'callback', attemptId, callbackHostname: diagnosticHostname(req),
        cookieReceived: cookiePresent,
        // null means unknown, not evidence that no replacement occurred.
        differentSignedAttemptCookie: cookieMatches ? false
          : attemptId && otherAttemptId ? attemptId !== otherAttemptId : null,
        elapsedMs: Number.isSafeInteger(elapsed) && elapsed >= 0 ? elapsed : undefined,
        startHostMatchesCallbackHost: typeof diagnosticState?.startHostMatchesCallbackHost === 'boolean'
          ? diagnosticState.startHostMatchesCallbackHost : undefined,
        startRequestWasSecure: typeof diagnosticState?.startRequestWasSecure === 'boolean'
          ? diagnosticState.startRequestWasSecure : undefined,
      }));
      if (!cookieMatches) {
        // Verify only to derive safe booleans for diagnostics. A missing or
        // mismatched cookie still rejects the callback, regardless of whether
        // the query state is signed and unexpired.
        const diagnosticPayload = verifySignedState(state);
        stateCookieContext = {
          stateCookiePresent: cookiePresent,
          stateCookieMatches: cookieMatches,
          signedStateValid: Boolean(diagnosticPayload),
          startHostMatchesCallbackHost: diagnosticPayload?.startHostMatchesCallbackHost,
          startRequestWasSecure: diagnosticPayload?.startRequestWasSecure,
          callbackHostMatchesConfigured: requestHostMatchesUrl(req, env.meta.redirectUri),
          callbackRequestWasSecure: requestWasSecure(req),
        };
        throw new ApiError(400, 'INVALID_STATE', 'The sign-in attempt expired or did not start here. Please try again.');
      }

      stage = 'signed_state_validation';
      const payload = verifySignedState(state);
      if (!payload || !payload.uid) {
        throw new ApiError(400, 'INVALID_STATE', 'The sign-in attempt expired. Please connect again.');
      }

      stage = 'state_configuration_binding';
      mode = payload.mode || 'instagram';
      if (!['instagram', 'unified'].includes(mode) || mode !== getEnv().meta.loginMode ||
          (payload.binding && payload.binding !== oauthConfigBinding()) || (mode === 'unified' && !payload.binding)) {
        throw new ApiError(400, 'INVALID_STATE', 'OAuth configuration changed. Please connect again.');
      }

      // Keep the signed, HttpOnly, SameSite=Lax state cookie until all state
      // checks pass; then consume it before talking to Meta or persisting data.
      stage = 'expire_state_cookie';
      res.setHeader('Set-Cookie', serializeCookie(STATE_COOKIE, '', {
        path: '/', maxAge: 0, httpOnly: true, sameSite: 'Lax',
        secure: new URL(getEnv().meta.redirectUri).protocol === 'https:',
      }));

      stage = 'provider_response';
      const providerError = query.get('error');
      if (providerError) {
        // Do not log Meta's raw error_description or arbitrary query values.
        const errorCode = Object.hasOwn(PROVIDER_ERROR_CODES, providerError)
          ? PROVIDER_ERROR_CODES[providerError]
          : 'OAUTH_PROVIDER_ERROR';
        const denied = errorCode === 'ACCESS_DENIED';
        logCallbackFailure('provider_response', { status: 400, code: errorCode }, mode);
        return redirect(res, '/settings', {
          instagram: 'error',
          reason: denied ? 'access_denied' : 'provider_error',
        });
      }

      stage = 'authorization_code_validation';
      if (!code) throw badRequest('Missing OAuth code.');

      // Exchange the one-time code server-side (the app secret never leaves the server).
      let token, expiresAt, permissions, profile;
      if (mode === 'unified') {
        stage = 'unified_code_exchange';
        token = await exchangeUnifiedCode(code);

        stage = 'unified_token_inspection';
        const grant = await inspectUnifiedToken(token);
        expiresAt = grant.expiresAt;
        permissions = grant.permissions;

        stage = 'unified_account_discovery';
        const igUserId = await discoverUnifiedAccount(token);

        stage = 'unified_profile_lookup';
        profile = await getProfile(token, { mode, igUserId });
        if (profile.igUserId !== igUserId) {
          stage = 'profile_validation';
          throw new ApiError(502, 'META_PROFILE_FAILED', 'Instagram returned a mismatched account.');
        }
      } else {
        stage = 'instagram_code_exchange';
        const shortLived = await exchangeCodeForToken(code);

        stage = 'instagram_long_lived_token_exchange';
        const longLived = await exchangeForLongLivedToken(shortLived.accessToken);
        token = longLived.accessToken;

        stage = 'token_expiry_calculation';
        expiresAt = new Date(Date.now() + longLived.expiresIn * 1000).toISOString();
        permissions = shortLived.permissions.length ? shortLived.permissions : scopesForMode(mode);

        stage = 'instagram_profile_lookup';
        profile = await getProfile(token);
      }

      stage = 'profile_validation';
      if (!profile.igUserId) {
        throw new ApiError(502, 'META_PROFILE_FAILED', 'Instagram did not return a profile for this account.');
      }

      stage = 'existing_account_lookup';
      const existing = await selectOne('instagram_accounts', {
        ig_user_id: `eq.${profile.igUserId}`,
        select: 'id,user_id',
      });

      if (existing && existing.user_id !== payload.uid) {
        stage = 'account_ownership_check';
        // One Instagram account maps to one InstaFlow user; never silently steal it.
        throw new ApiError(
          409,
          'ACCOUNT_ALREADY_LINKED',
          'This Instagram account is already connected to another InstaFlow account.'
        );
      }

      // Any other account rows for this user are superseded by this connection.
      stage = 'disconnect_previous_accounts';
      await update(
        'instagram_accounts',
        { user_id: `eq.${payload.uid}`, ig_user_id: `neq.${profile.igUserId}`, status: 'eq.connected' },
        { status: 'disconnected', disconnected_at: new Date().toISOString(), access_token_encrypted: null }
      );

      stage = 'encrypt_access_token';
      const encryptedToken = encryptSecret(token);
      const record = {
        user_id: payload.uid,
        ig_user_id: profile.igUserId,
        username: profile.username || null,
        account_type: profile.accountType || null,
        profile_picture_url: profile.profilePictureUrl || null,
        followers_count: profile.followersCount,
        media_count: profile.mediaCount,
        access_token_encrypted: encryptedToken,
        api_mode: mode,
        token_expires_at: expiresAt,
        scopes: permissions,
        status: 'connected',
        last_error: null,
        last_refreshed_at: new Date().toISOString(),
        connected_at: new Date().toISOString(),
      };

      stage = 'persist_connected_account';
      let accountRow;
      if (existing) {
        [accountRow] = await update('instagram_accounts', { id: `eq.${existing.id}` }, record);
      } else {
        [accountRow] = await insert('instagram_accounts', record);
      }
      if (!accountRow?.id) {
        throw new ApiError(502, 'ACCOUNT_PERSIST_FAILED', 'InstaFlow did not confirm that the Instagram connection was saved.');
      }

      // Meta requires a per-account webhook subscription in addition to the
      // app-level callback: POST /<ig-id>/subscribed_apps. Without it, comment
      // events are not delivered for this account. A failure must not break the
      // connection — it is stored and surfaced with a retry button in Settings.
      try {
        stage = 'webhook_subscription';
        await enableWebhookSubscriptions(token, profile.igUserId, undefined, mode);

        stage = 'persist_webhook_subscription';
        await update(
          'instagram_accounts',
          { id: `eq.${accountRow.id}` },
          { webhook_subscribed: true, webhook_subscribed_at: new Date().toISOString(), webhook_last_error: null }
        );
      } catch (webhookError) {
        logCallbackFailure(stage, webhookError, mode);
        const reason = webhookError.userMessage || 'Instagram did not confirm webhook notifications.';

        stage = 'persist_webhook_failure';
        await update(
          'instagram_accounts',
          { id: `eq.${accountRow.id}` },
          { webhook_subscribed: false, webhook_last_error: String(reason).slice(0, 500) }
        );

        stage = 'notify_webhook_failure';
        await createNotification(payload.uid, {
          type: NOTIFICATION_TYPES.connectionIssue,
          title: 'Webhook delivery is not enabled yet',
          body: `${reason} Open Settings and choose “Enable webhook delivery”.`,
          severity: 'warning',
          link: '/settings',
        }, { onError: notificationFailureLogger(stage, mode) });
      }

      stage = 'notify_account_connected';
      await createNotification(payload.uid, {
        type: NOTIFICATION_TYPES.accountConnected,
        title: `@${profile.username || 'Instagram'} connected`,
        body: 'Comment automations can now run for this account.',
        severity: 'success',
        link: '/settings',
      }, { onError: notificationFailureLogger(stage, mode) });

      // Warn when Instagram did not grant every permission the product needs.
      const granted = new Set(record.scopes);
      const missingScopes = scopesForMode(mode).filter((scope) => !granted.has(scope));
      if (missingScopes.length) {
        stage = 'notify_permission_issue';
        await createNotification(payload.uid, {
          type: NOTIFICATION_TYPES.permissionIssue,
          title: 'Some Instagram permissions were not granted',
          body: `Missing: ${missingScopes.join(', ')}. Reconnect and accept all permissions to enable automations.`,
          severity: 'warning',
          link: '/settings',
        }, { onError: notificationFailureLogger(stage, mode) });
      }

      stage = 'success_redirect';
      return redirect(res, '/settings', { instagram: 'connected', username: profile.username || '' });
    } catch (error) {
      return failCallback(res, stage, error, mode, stateCookieContext);
    }
  },
});
