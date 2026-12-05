/**
 * Public runtime configuration.
 *
 * Values are fetched from /api/config at boot — never inlined into the bundle —
 * so a deployment can change them without rebuilding, and no secret can leak
 * into client JavaScript.
 */

let cached = null;
let inflight = null;

export async function loadConfig() {
  if (cached) return cached;
  if (inflight) return inflight;

  inflight = fetch('/api/config', { headers: { Accept: 'application/json' }, cache: 'no-store' })
    .then(async (response) => {
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error?.message || 'Could not load application configuration.');
      }
      cached = payload.data;
      return cached;
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

export function getConfig() {
  if (!cached) throw new Error('Configuration has not been loaded yet.');
  return cached;
}

export function isConfigured() {
  return Boolean(cached?.configured && cached?.supabaseUrl && cached?.supabasePublishableKey);
}

export function graphApiVersionLabel() {
  return cached?.graphApiVersionLabel || 'unknown';
}

export const APP_NAME = 'InstaFlow';
export const APP_VERSION = '1.0.0';
