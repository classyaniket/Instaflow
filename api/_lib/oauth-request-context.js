/**
 * Safe OAuth request-context checks. These values are diagnostics only: the
 * configured redirect URI remains authoritative and request headers are never
 * used to construct or select an OAuth URL.
 */

/**
 * Compares the inbound host with a configured absolute URL's hostname.
 * Host-only cookies are scoped to the exact hostname (not the deployment's
 * underlying IP, DNS alias, or sibling Vercel hostname), and are not port-scoped.
 * Returns undefined when the request host cannot be parsed safely.
 */
export function requestHostMatchesUrl(req, targetUrl) {
  const rawHost = req?.headers?.host;
  if (typeof rawHost !== 'string' || rawHost.length === 0 || rawHost.length > 255 || /[\\/?#@]/.test(rawHost)) {
    return undefined;
  }

  try {
    const requestUrl = new URL(`https://${rawHost}`);
    const target = new URL(targetUrl);
    if (requestUrl.username || requestUrl.password || requestUrl.pathname !== '/' || requestUrl.search || requestUrl.hash) {
      return undefined;
    }
    return requestUrl.hostname.toLowerCase() === target.hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * Reports the external request scheme when the hosting platform provides it.
 * This is diagnostic only and never influences cookie or redirect behavior.
 */
export function requestWasSecure(req) {
  const forwardedProto = req?.headers?.['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    const firstProto = forwardedProto.split(',')[0].trim().toLowerCase();
    if (firstProto === 'https') return true;
    if (firstProto === 'http') return false;
  }

  if (req?.socket?.encrypted === true) return true;
  if (req?.socket?.encrypted === false) return false;
  return undefined;
}

// Restrict request-controlled host text to a bounded DNS hostname before logging.
export function diagnosticHostname(req) {
  const host = req?.headers?.host;
  if (typeof host !== 'string' || host.length > 255 || !/^[a-zA-Z0-9.-]+(?::[0-9]{1,5})?$/.test(host)) return undefined;
  try {
    const hostname = new URL(`https://${host}`).hostname.toLowerCase();
    if (hostname.length > 253 || !hostname.split('.').every((label) =>
      label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) return undefined;
    return hostname;
  } catch {
    return undefined;
  }
}
