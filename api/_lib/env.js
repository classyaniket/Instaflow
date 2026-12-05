/**
 * Server-only environment contract for InstaFlow.
 *
 * Single source of truth for configuration. There are no aliases or duplicate
 * variables: the Graph API version and the encryption key each appear exactly
 * once, and every consumer imports them from here.
 *
 * Nothing in this module may be imported by browser code.
 */

const GRAPH_VERSION_FALLBACK = '27.0';
const GRAPH_VERSION_MIN = 21.0; // v20.0 and older are retired by Meta.
const GRAPH_VERSION_PATTERN = /^\d{1,2}\.\d$/;
const BASE64_32_BYTES = /^[A-Za-z0-9+/]{43}=$/;

export class ConfigError extends Error {
  constructor(message, { missing = [], invalid = [] } = {}) {
    super(message);
    this.name = 'ConfigError';
    this.code = 'SETUP_REQUIRED';
    this.missing = missing;
    this.invalid = invalid;
  }
}

function read(name) {
  const value = process.env[name];
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Role claim of a legacy Supabase JWT key. The signature is NOT verified; this
 * only classifies a key so a swapped pair can be refused before it is used.
 */
function jwtRole(value) {
  const parts = String(value).split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload?.role === 'string' ? payload.role : null;
  } catch {
    return null;
  }
}

/**
 * What a Supabase key is: 'publishable' (browser-safe), 'secret' (server only),
 * or null when the format is unknown.
 *
 * Current keys are opaque strings (`sb_publishable_…` / `sb_secret_…`). Legacy
 * JWT keys carry a `role` claim (`anon` / `service_role`) and are still valid.
 */
function supabaseKeyKind(value) {
  if (!value) return null;
  if (value.startsWith('sb_publishable_')) return 'publishable';
  if (value.startsWith('sb_secret_')) return 'secret';
  const role = jwtRole(value);
  if (role === 'anon') return 'publishable';
  if (role === 'service_role') return 'secret';
  return null;
}

/**
 * Normalizes META_GRAPH_API_VERSION into the "27.0" form.
 * Accepts "27.0" or "v27.0" (case-insensitive) and rejects anything that is not
 * a real, currently supported Graph API version.
 */
export function normalizeGraphVersion(raw, { strict = false } = {}) {
  const input = String(raw ?? '').trim();
  if (!input) {
    if (strict) {
      throw new ConfigError('META_GRAPH_API_VERSION is not set.');
    }
    return GRAPH_VERSION_FALLBACK;
  }

  const normalized = input.replace(/^v/i, '');
  if (!GRAPH_VERSION_PATTERN.test(normalized)) {
    throw new ConfigError(
      `META_GRAPH_API_VERSION must look like "27.0" (major.minor, no leading "v"). Received "${input}".`,
      { invalid: ['META_GRAPH_API_VERSION'] }
    );
  }

  const major = Number.parseFloat(normalized);
  if (Number.isNaN(major) || major < GRAPH_VERSION_MIN) {
    throw new ConfigError(
      `META_GRAPH_API_VERSION ${normalized} is retired by Meta. Use ${GRAPH_VERSION_FALLBACK} or newer (minimum supported: ${GRAPH_VERSION_MIN.toFixed(1)}).`,
      { invalid: ['META_GRAPH_API_VERSION'] }
    );
  }

  return normalized;
}

/** Validates ENCRYPTION_KEY: base64 of exactly 32 random bytes (AES-256). */
export function assertEncryptionKey(raw) {
  const value = String(raw ?? '').trim();
  if (!value) {
    throw new ConfigError(
      'ENCRYPTION_KEY is not set. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"',
      { missing: ['ENCRYPTION_KEY'] }
    );
  }
  if (!BASE64_32_BYTES.test(value) || Buffer.from(value, 'base64').length !== 32) {
    throw new ConfigError(
      'ENCRYPTION_KEY must be the base64 encoding of exactly 32 bytes (44 characters ending in "="). Regenerate it with: openssl rand -base64 32',
      { invalid: ['ENCRYPTION_KEY'] }
    );
  }
  return value;
}

export function baseUrl() {
  const raw = read('APP_BASE_URL') || (read('VERCEL_URL') ? `https://${read('VERCEL_URL')}` : '');
  if (!raw) {
    throw new ConfigError('APP_BASE_URL is not set. Example: https://instaflow.example.com', {
      missing: ['APP_BASE_URL'],
    });
  }
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) throw new Error('bad protocol');
    return url.origin;
  } catch {
    throw new ConfigError(`APP_BASE_URL is not a valid absolute URL: "${raw}".`, {
      invalid: ['APP_BASE_URL'],
    });
  }
}

/** Returns a fully validated, immutable configuration snapshot. */
export function getEnv() {
  const missing = [];
  const invalid = [];
  const errors = [];

  const supabaseUrl = read('SUPABASE_URL').replace(/\/+$/, '');
  const publishableKey = read('SUPABASE_PUBLISHABLE_KEY');
  const secretKey = read('SUPABASE_SECRET_KEY');
  const metaAppId = read('META_APP_ID');
  const metaAppSecret = read('META_APP_SECRET');
  const redirectUri = read('META_REDIRECT_URI');
  const verifyToken = read('META_WEBHOOK_VERIFY_TOKEN');
  const encryptionKey = read('ENCRYPTION_KEY');

  for (const [name, value] of Object.entries({
    SUPABASE_URL: supabaseUrl,
    SUPABASE_PUBLISHABLE_KEY: publishableKey,
    SUPABASE_SECRET_KEY: secretKey,
    META_APP_ID: metaAppId,
    META_APP_SECRET: metaAppSecret,
    META_REDIRECT_URI: redirectUri,
    META_WEBHOOK_VERIFY_TOKEN: verifyToken,
    ENCRYPTION_KEY: encryptionKey,
  })) {
    if (!value) missing.push(name);
  }

  if (supabaseUrl && !/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.supabase\.(co|in)$/i.test(supabaseUrl)) {
    invalid.push('SUPABASE_URL');
    errors.push('SUPABASE_URL must be the https://<project-ref>.supabase.co URL.');
  }
  // A swapped pair must never reach production: the publishable key is handed
  // to every browser by /api/config, so a secret key in that slot would leak it.
  if (secretKey && supabaseKeyKind(secretKey) === 'publishable') {
    invalid.push('SUPABASE_SECRET_KEY');
    errors.push('SUPABASE_SECRET_KEY looks like a publishable key. Use the secret key (sb_secret_… or the service_role JWT).');
  }
  if (publishableKey && supabaseKeyKind(publishableKey) === 'secret') {
    invalid.push('SUPABASE_PUBLISHABLE_KEY');
    errors.push('SUPABASE_PUBLISHABLE_KEY looks like the secret key. It is sent to the browser — use the publishable key (sb_publishable_… or the anon JWT).');
  }
  if (redirectUri) {
    try {
      const url = new URL(redirectUri);
      if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
        invalid.push('META_REDIRECT_URI');
        errors.push('META_REDIRECT_URI must be HTTPS in production.');
      }
    } catch {
      invalid.push('META_REDIRECT_URI');
      errors.push('META_REDIRECT_URI is not a valid absolute URL.');
    }
  }
  if (verifyToken && verifyToken.length < 16) {
    invalid.push('META_WEBHOOK_VERIFY_TOKEN');
    errors.push('META_WEBHOOK_VERIFY_TOKEN must be at least 16 characters of random data.');
  }
  if (encryptionKey) {
    try {
      assertEncryptionKey(encryptionKey);
    } catch (error) {
      invalid.push('ENCRYPTION_KEY');
      errors.push(error.message);
    }
  }

  let graphVersion;
  try {
    graphVersion = normalizeGraphVersion(read('META_GRAPH_API_VERSION'));
  } catch (error) {
    invalid.push('META_GRAPH_API_VERSION');
    errors.push(error.message);
    graphVersion = GRAPH_VERSION_FALLBACK;
  }

  if (missing.length || errors.length) {
    throw new ConfigError(
      `InstaFlow is not configured yet. Missing: ${missing.join(', ') || 'none'}. ${errors.join(' ')}`,
      { missing, invalid }
    );
  }

  return Object.freeze({
    nodeEnv: read('NODE_ENV') || 'development',
    appEnv: read('APP_ENV') || read('NODE_ENV') || 'development',
    baseUrl: baseUrl(),
    supabaseUrl,
    supabasePublishableKey: publishableKey,
    supabaseSecretKey: secretKey,
    meta: Object.freeze({
      appId: metaAppId,
      appSecret: metaAppSecret,
      redirectUri,
      webhookVerifyToken: verifyToken,
      graphVersion,
      graphVersionLabel: `v${graphVersion}`,
      graphHost: 'graph.instagram.com',
      oauthAuthorizeUrl: 'https://www.instagram.com/oauth/authorize',
      oauthTokenUrl: 'https://api.instagram.com/oauth/access_token',
    }),
    encryptionKey,
    rateLimit: Object.freeze({
      max: clampInt(read('RATE_LIMIT_MAX_REQUESTS'), 60, 1, 1000),
      windowSeconds: clampInt(read('RATE_LIMIT_WINDOW_SECONDS'), 60, 1, 3600),
    }),
    scopes: Object.freeze([
      'instagram_business_basic',
      'instagram_business_manage_comments',
      'instagram_business_manage_messages',
    ]),
  });
}

function clampInt(raw, fallback, min, max) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

/**
 * Safe, non-secret configuration status. Used by /api/config and by API error
 * responses so the UI can explain what an operator still has to set up.
 */
export function getConfigStatus() {
  const names = [
    'SUPABASE_URL',
    'SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_SECRET_KEY',
    'META_APP_ID',
    'META_APP_SECRET',
    'META_REDIRECT_URI',
    'META_WEBHOOK_VERIFY_TOKEN',
    'ENCRYPTION_KEY',
  ];
  const missing = names.filter((name) => !read(name));
  const invalid = [];

  // Same swapped-pair guard as getEnv(), so /api/config reports it instead of
  // handing the secret key to the browser.
  const publishableKey = read('SUPABASE_PUBLISHABLE_KEY');
  const secretKey = read('SUPABASE_SECRET_KEY');
  if (publishableKey && supabaseKeyKind(publishableKey) === 'secret') invalid.push('SUPABASE_PUBLISHABLE_KEY');
  if (secretKey && supabaseKeyKind(secretKey) === 'publishable') invalid.push('SUPABASE_SECRET_KEY');

  let graphVersion;
  let graphVersionValid = true;
  try {
    graphVersion = normalizeGraphVersion(read('META_GRAPH_API_VERSION'));
  } catch {
    graphVersionValid = false;
    graphVersion = normalizeGraphVersion('');
  }
  if (!graphVersionValid) invalid.push('META_GRAPH_API_VERSION');

  return {
    configured: missing.length === 0 && invalid.length === 0,
    missing,
    invalid,
    graphApiVersion: graphVersion,
    graphApiVersionLabel: `v${graphVersion}`,
  };
}

export const GRAPH_API_VERSION_DEFAULT = GRAPH_VERSION_FALLBACK;
