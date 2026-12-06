/**
 * Server-only environment contract for InstaFlow.
 *
 * Single source of truth for configuration. There are no aliases or duplicate
 * variables: the Graph API version and the encryption key each appear exactly
 * once, and every consumer imports them from here.
 *
 * Supabase keys use the current project-wide names:
 *   SUPABASE_PUBLISHABLE_KEY  browser-safe, RLS-protected
 *   SUPABASE_SECRET_KEY       server only, bypasses RLS
 *
 * The retired names SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY are NOT read.
 * They are only recognised so the setup screen can tell an operator exactly
 * which variable to rename.
 *
 * Nothing in this module may be imported by browser code.
 */

const GRAPH_VERSION_FALLBACK = '27.0';
const GRAPH_VERSION_MIN = 21.0; // v20.0 and older are retired by Meta.
const GRAPH_VERSION_PATTERN = /^\d{1,2}\.\d$/;
const BASE64_32_BYTES = /^[A-Za-z0-9+/]{43}=$/;
const SUPABASE_URL_PATTERN = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.supabase\.(co|in)$/i;

/** Retired variable name -> current name. Used for actionable hints only. */
const LEGACY_VARIABLE_NAMES = Object.freeze({
  SUPABASE_ANON_KEY: 'SUPABASE_PUBLISHABLE_KEY',
  SUPABASE_SERVICE_ROLE_KEY: 'SUPABASE_SECRET_KEY',
});

/** Every variable a deployed InstaFlow must have before it will serve traffic. */
export const REQUIRED_VARIABLES = Object.freeze([
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_SECRET_KEY',
  'META_APP_ID',
  'META_APP_SECRET',
  'META_REDIRECT_URI',
  'META_WEBHOOK_VERIFY_TOKEN',
  'ENCRYPTION_KEY',
]);

/**
 * Public grouping used by the setup screen so an operator can see which
 * capability each missing name unlocks. Names only — never values.
 */
export const VARIABLE_GROUPS = Object.freeze([
  Object.freeze({
    id: 'supabase',
    label: 'Supabase (auth + database)',
    variables: Object.freeze(['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY']),
  }),
  Object.freeze({
    id: 'security',
    label: 'Security',
    variables: Object.freeze(['ENCRYPTION_KEY']),
  }),
  Object.freeze({
    id: 'instagram',
    label: 'Instagram (Meta app)',
    variables: Object.freeze([
      'META_APP_ID',
      'META_APP_SECRET',
      'META_REDIRECT_URI',
      'META_WEBHOOK_VERIFY_TOKEN',
    ]),
  }),
]);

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

/**
 * Reads the `role` claim of a Supabase JWT without verifying it. This is only
 * used to catch an obvious key mix-up (a secret key pasted into the public
 * slot); it never authenticates anything.
 */
function jwtRole(value) {
  const parts = String(value ?? '').split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload?.role === 'string' ? payload.role : null;
  } catch {
    return null;
  }
}

function looksLikeSecretKey(value) {
  if (!value) return false;
  if (value.startsWith('sb_secret_')) return true;
  return jwtRole(value) === 'service_role';
}

function looksLikePublishableKey(value) {
  if (!value) return false;
  if (value.startsWith('sb_publishable_')) return true;
  return jwtRole(value) === 'anon';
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

/**
 * One pass over the required variables: presence, format and key-mix-up checks.
 * Shared by getEnv() (which throws) and getConfigStatus() (which reports), so
 * the setup screen and the runtime can never disagree.
 */
export function inspectConfig() {
  const values = {
    SUPABASE_URL: read('SUPABASE_URL').replace(/\/+$/, ''),
    SUPABASE_PUBLISHABLE_KEY: read('SUPABASE_PUBLISHABLE_KEY'),
    SUPABASE_SECRET_KEY: read('SUPABASE_SECRET_KEY'),
    META_APP_ID: read('META_APP_ID'),
    META_APP_SECRET: read('META_APP_SECRET'),
    META_LOGIN_CONFIG_ID: read('META_LOGIN_CONFIG_ID'),
    META_REDIRECT_URI: read('META_REDIRECT_URI'),
    META_WEBHOOK_VERIFY_TOKEN: read('META_WEBHOOK_VERIFY_TOKEN'),
    ENCRYPTION_KEY: read('ENCRYPTION_KEY'),
  };

  const missing = REQUIRED_VARIABLES.filter((name) => !values[name]);
  const invalid = [];
  const errors = [];
  const fail = (name, message) => {
    if (!invalid.includes(name)) invalid.push(name);
    errors.push(message);
  };

  if (values.SUPABASE_URL && !SUPABASE_URL_PATTERN.test(values.SUPABASE_URL)) {
    fail('SUPABASE_URL', 'SUPABASE_URL must be the https://<project-ref>.supabase.co URL.');
  }

  // A secret key in the public slot would be shipped to every browser by
  // /api/config. Refuse to treat the deployment as configured.
  if (values.SUPABASE_PUBLISHABLE_KEY && looksLikeSecretKey(values.SUPABASE_PUBLISHABLE_KEY)) {
    fail(
      'SUPABASE_PUBLISHABLE_KEY',
      'SUPABASE_PUBLISHABLE_KEY contains a secret key. It is delivered to the browser, so it must be the publishable / anon key.'
    );
  }
  if (values.SUPABASE_SECRET_KEY && looksLikePublishableKey(values.SUPABASE_SECRET_KEY)) {
    fail(
      'SUPABASE_SECRET_KEY',
      'SUPABASE_SECRET_KEY contains a publishable key. Server-side database access needs the secret / service_role key.'
    );
  }
  if (
    values.SUPABASE_PUBLISHABLE_KEY &&
    values.SUPABASE_SECRET_KEY &&
    values.SUPABASE_PUBLISHABLE_KEY === values.SUPABASE_SECRET_KEY
  ) {
    fail('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY must be different keys.');
    fail('SUPABASE_SECRET_KEY', 'SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY must be different keys.');
  }

  if (values.META_LOGIN_CONFIG_ID && !/^\d+$/.test(values.META_LOGIN_CONFIG_ID)) {
    fail('META_LOGIN_CONFIG_ID', 'META_LOGIN_CONFIG_ID must be a numeric Facebook Login for Business configuration ID.');
  }

  if (values.META_REDIRECT_URI) {
    try {
      const url = new URL(values.META_REDIRECT_URI);
      if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
        fail('META_REDIRECT_URI', 'META_REDIRECT_URI must be HTTPS in production.');
      }
    } catch {
      fail('META_REDIRECT_URI', 'META_REDIRECT_URI is not a valid absolute URL.');
    }
  }
  if (values.META_WEBHOOK_VERIFY_TOKEN && values.META_WEBHOOK_VERIFY_TOKEN.length < 16) {
    fail('META_WEBHOOK_VERIFY_TOKEN', 'META_WEBHOOK_VERIFY_TOKEN must be at least 16 characters of random data.');
  }
  if (values.ENCRYPTION_KEY) {
    try {
      assertEncryptionKey(values.ENCRYPTION_KEY);
    } catch (error) {
      fail('ENCRYPTION_KEY', error.message);
    }
  }

  let graphVersion;
  try {
    graphVersion = normalizeGraphVersion(read('META_GRAPH_API_VERSION'));
  } catch (error) {
    fail('META_GRAPH_API_VERSION', error.message);
    graphVersion = GRAPH_VERSION_FALLBACK;
  }

  // Old variables are never consumed; surface them so a rename is obvious.
  const legacy = Object.entries(LEGACY_VARIABLE_NAMES)
    .filter(([from, to]) => !values[to] && read(from))
    .map(([from, to]) => ({ from, to }));

  return Object.freeze({
    values: Object.freeze(values),
    missing: Object.freeze(missing),
    invalid: Object.freeze(invalid),
    errors: Object.freeze(errors),
    legacy: Object.freeze(legacy),
    graphVersion,
    graphVersionLabel: `v${graphVersion}`,
  });
}

/** Returns a fully validated, immutable configuration snapshot. */
export function getEnv() {
  const inspection = inspectConfig();
  const { values, missing, invalid, errors, legacy, graphVersion } = inspection;

  const legacyHints = legacy.map(
    ({ from, to }) => `The retired variable ${from} is still set. Rename it to ${to}; the old name is no longer read.`
  );
  const problems = [...errors, ...legacyHints];

  if (missing.length || problems.length) {
    throw new ConfigError(
      `InstaFlow is not configured yet. Missing: ${missing.join(', ') || 'none'}. ${problems.join(' ')}`.trim(),
      { missing, invalid }
    );
  }

  return Object.freeze({
    nodeEnv: read('NODE_ENV') || 'development',
    appEnv: read('APP_ENV') || read('NODE_ENV') || 'development',
    baseUrl: baseUrl(),
    supabaseUrl: values.SUPABASE_URL,
    supabasePublishableKey: values.SUPABASE_PUBLISHABLE_KEY,
    supabaseSecretKey: values.SUPABASE_SECRET_KEY,
    meta: Object.freeze({
      appId: values.META_APP_ID,
      loginConfigId: values.META_LOGIN_CONFIG_ID,
      loginMode: values.META_LOGIN_CONFIG_ID ? 'unified' : 'instagram',
      appSecret: values.META_APP_SECRET,
      redirectUri: values.META_REDIRECT_URI,
      webhookVerifyToken: values.META_WEBHOOK_VERIFY_TOKEN,
      graphVersion,
      graphVersionLabel: `v${graphVersion}`,
      graphHost: 'graph.instagram.com',
      oauthAuthorizeUrl: 'https://www.instagram.com/oauth/authorize',
      oauthTokenUrl: 'https://api.instagram.com/oauth/access_token',
    }),
    encryptionKey: values.ENCRYPTION_KEY,
    rateLimit: Object.freeze({
      max: clampInt(read('RATE_LIMIT_MAX_REQUESTS'), 60, 1, 1000),
      windowSeconds: clampInt(read('RATE_LIMIT_WINDOW_SECONDS'), 60, 1, 3600),
    }),
    scopes: scopesForMode(values.META_LOGIN_CONFIG_ID ? 'unified' : 'instagram'),
  });
}

export function scopesForMode(mode) {
  return Object.freeze(mode === 'unified'
    ? ['instagram_basic', 'instagram_manage_comments', 'instagram_manage_messages']
    : ['instagram_business_basic', 'instagram_business_manage_comments', 'instagram_business_manage_messages']);
}

function clampInt(raw, fallback, min, max) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

/**
 * Safe, non-secret configuration status. Used by /api/config and by API error
 * responses so the UI can explain what an operator still has to set up.
 *
 * Only variable names are ever returned — never values.
 */
export function getConfigStatus() {
  const inspection = inspectConfig();
  return {
    configured: inspection.missing.length === 0 && inspection.invalid.length === 0,
    // Plain copies: callers may sort or serialize these safely.
    missing: [...inspection.missing],
    invalid: [...inspection.invalid],
    legacy: inspection.legacy.map((entry) => ({ ...entry })),
    groups: VARIABLE_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      missing: group.variables.filter((name) => inspection.missing.includes(name)),
    })).filter((group) => group.missing.length > 0),
    graphApiVersion: inspection.graphVersion,
    graphApiVersionLabel: inspection.graphVersionLabel,
  };
}

export const GRAPH_API_VERSION_DEFAULT = GRAPH_VERSION_FALLBACK;
