/**
 * POST /api/auth/instagram-connect
 * Creates a signed, short-lived OAuth state, binds it to an HttpOnly cookie and
 * returns the official Instagram authorization URL. No Instagram credentials are
 * ever collected by InstaFlow.
 *
 * Dispatched by api/auth/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { randomBytes } from 'node:crypto';
import { createHandler, sendOk, readJsonBody, serializeCookie } from '../../http.js';
import { requireUser } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { createSignedState } from '../../crypto.js';
import { buildAuthorizeUrl, oauthConfigBinding } from '../../meta.js';
import { getEnv } from '../../env.js';
import { diagnosticHostname, requestHostMatchesUrl, requestWasSecure } from '../../oauth-request-context.js';

const STATE_COOKIE = 'instaflow_oauth_state';

export default createHandler({
  methods: ['POST'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `connect:${user.id}`, max: 10, windowSeconds: 60 });
    await readJsonBody(req); // tolerate an empty body

    const env = getEnv();
    const attemptId = randomBytes(16).toString('hex');
    const startHostMatchesCallbackHost = requestHostMatchesUrl(req, env.meta.redirectUri);
    const startRequestWasSecure = requestWasSecure(req);
    const state = createSignedState({
      attemptId,
      uid: user.id,
      mode: env.meta.loginMode,
      binding: oauthConfigBinding(),
      // Signed, non-sensitive context lets the callback distinguish a host or
      // transport mismatch from a cookie the browser did not send. These
      // booleans are diagnostic only and never change validation decisions.
      startHostMatchesCallbackHost,
      startRequestWasSecure,
    });

    const cookieOptions = {
      maxAge: 600,
      httpOnly: true,
      sameSite: 'Lax',
      secure: new URL(env.meta.redirectUri).protocol === 'https:',
      path: '/',
    };
    res.setHeader('Set-Cookie', serializeCookie(STATE_COOKIE, state, cookieOptions));

    // Temporary diagnostics: header assignment is not proof of browser storage.
    console.info('[oauth] state cookie diagnostic:', JSON.stringify({
      event: 'connect', attemptId, startHostname: diagnosticHostname(req),
      cookieHeaderSet: true,
      cookieAttributes: { ...cookieOptions, domain: null },
      startHostMatchesCallbackHost, startRequestWasSecure,
    }));

    sendOk(res, {
      authorizeUrl: buildAuthorizeUrl(state),
      redirectUri: env.meta.redirectUri,
      scopes: env.scopes,
      graphApiVersion: env.meta.graphVersionLabel,
      expiresInSeconds: 600,
    });
  },
});
