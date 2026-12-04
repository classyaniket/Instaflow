/**
 * POST /api/auth/instagram-connect
 * Creates a signed, short-lived OAuth state, binds it to an HttpOnly cookie and
 * returns the official Instagram authorization URL. No Instagram credentials are
 * ever collected by InstaFlow.
 */

import { createHandler, sendOk, readJsonBody, serializeCookie } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { enforceRateLimit } from '../_lib/rate-limit.js';
import { createSignedState } from '../_lib/crypto.js';
import { buildAuthorizeUrl } from '../_lib/meta.js';
import { getEnv } from '../_lib/env.js';

const STATE_COOKIE = 'instaflow_oauth_state';

export default createHandler({
  methods: ['POST'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `connect:${user.id}`, max: 10, windowSeconds: 60 });
    await readJsonBody(req); // tolerate an empty body

    const env = getEnv();
    const state = createSignedState({ uid: user.id });

    res.setHeader(
      'Set-Cookie',
      serializeCookie(STATE_COOKIE, state, {
        maxAge: 600,
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
      })
    );

    sendOk(res, {
      authorizeUrl: buildAuthorizeUrl(state),
      redirectUri: env.meta.redirectUri,
      scopes: env.scopes,
      graphApiVersion: env.meta.graphVersionLabel,
      expiresInSeconds: 600,
    });
  },
});
