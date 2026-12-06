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

const STATE_COOKIE = 'instaflow_oauth_state';

function redirect(res, path, params = {}) {
  const base = getEnv().baseUrl;
  const url = new URL(path, base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  res.statusCode = 302;
  res.setHeader('Location', url.toString());
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    try {
      const url = new URL(req.url, getEnv().baseUrl);
      const query = url.searchParams;

      const code = query.get('code');
      const state = query.get('state');
      if (!state) throw badRequest('Missing OAuth state.');

      enforceRateLimit(req, { max: 20, windowSeconds: 60 });

      const cookies = parseCookies(req);
      const cookieState = cookies[STATE_COOKIE];
      if (!cookieState || cookieState !== state) {
        throw new ApiError(400, 'INVALID_STATE', 'The sign-in attempt expired or did not start here. Please try again.');
      }
      const payload = verifySignedState(state);
      if (!payload || !payload.uid) {
        throw new ApiError(400, 'INVALID_STATE', 'The sign-in attempt expired. Please connect again.');
      }

      const mode = payload.mode || 'instagram';
      if (!['instagram', 'unified'].includes(mode) || mode !== getEnv().meta.loginMode ||
          (payload.binding && payload.binding !== oauthConfigBinding()) || (mode === 'unified' && !payload.binding)) {
        throw new ApiError(400, 'INVALID_STATE', 'OAuth configuration changed. Please connect again.');
      }
      res.setHeader('Set-Cookie', serializeCookie(STATE_COOKIE, '', {
        path: '/', maxAge: 0, httpOnly: true, sameSite: 'Lax',
        secure: new URL(getEnv().meta.redirectUri).protocol === 'https:',
      }));
      if (query.get('error')) return redirect(res, '/settings', { instagram: 'error', reason: 'access_denied' });
      if (!code) throw badRequest('Missing OAuth code.');

      // Exchange the one-time code server-side (the app secret never leaves the server).
      let token, expiresAt, permissions, profile;
      if (mode === 'unified') {
        token = await exchangeUnifiedCode(code);
        const grant = await inspectUnifiedToken(token);
        expiresAt = grant.expiresAt;
        permissions = grant.permissions;
        const igUserId = await discoverUnifiedAccount(token);
        profile = await getProfile(token, { mode, igUserId });
        if (profile.igUserId !== igUserId) throw new ApiError(502, 'META_PROFILE_FAILED', 'Instagram returned a mismatched account.');
      } else {
        const shortLived = await exchangeCodeForToken(code);
        const longLived = await exchangeForLongLivedToken(shortLived.accessToken);
        token = longLived.accessToken;
        expiresAt = new Date(Date.now() + longLived.expiresIn * 1000).toISOString();
        permissions = shortLived.permissions.length ? shortLived.permissions : scopesForMode(mode);
        profile = await getProfile(token);
      }

      if (!profile.igUserId) {
        throw new ApiError(502, 'META_PROFILE_FAILED', 'Instagram did not return a profile for this account.');
      }

      const existing = await selectOne('instagram_accounts', {
        ig_user_id: `eq.${profile.igUserId}`,
        select: 'id,user_id',
      });

      if (existing && existing.user_id !== payload.uid) {
        // One Instagram account maps to one InstaFlow user; never silently steal it.
        throw new ApiError(
          409,
          'ACCOUNT_ALREADY_LINKED',
          'This Instagram account is already connected to another InstaFlow account.'
        );
      }

      // Any other account rows for this user are superseded by this connection.
      await update(
        'instagram_accounts',
        { user_id: `eq.${payload.uid}`, ig_user_id: `neq.${profile.igUserId}`, status: 'eq.connected' },
        { status: 'disconnected', disconnected_at: new Date().toISOString(), access_token_encrypted: null }
      );

      const record = {
        user_id: payload.uid,
        ig_user_id: profile.igUserId,
        username: profile.username || null,
        account_type: profile.accountType || null,
        profile_picture_url: profile.profilePictureUrl || null,
        followers_count: profile.followersCount,
        media_count: profile.mediaCount,
        access_token_encrypted: encryptSecret(token),
        api_mode: mode,
        token_expires_at: expiresAt,
        scopes: permissions,
        status: 'connected',
        last_error: null,
        last_refreshed_at: new Date().toISOString(),
        connected_at: new Date().toISOString(),
      };

      let accountRow;
      if (existing) {
        [accountRow] = await update('instagram_accounts', { id: `eq.${existing.id}` }, record);
      } else {
        [accountRow] = await insert('instagram_accounts', record);
      }

      // Meta requires a per-account webhook subscription in addition to the
      // app-level callback: POST /<ig-id>/subscribed_apps. Without it, comment
      // events are not delivered for this account. A failure must not break the
      // connection — it is stored and surfaced with a retry button in Settings.
      try {
        await enableWebhookSubscriptions(token, profile.igUserId, undefined, mode);
        await update(
          'instagram_accounts',
          { id: `eq.${accountRow.id}` },
          { webhook_subscribed: true, webhook_subscribed_at: new Date().toISOString(), webhook_last_error: null }
        );
      } catch (webhookError) {
        const reason = webhookError.userMessage || 'Instagram did not confirm webhook notifications.';
        console.warn('[oauth] webhook subscription failed:', webhookError.name, webhookError.code || 'UNKNOWN');
        await update(
          'instagram_accounts',
          { id: `eq.${accountRow.id}` },
          { webhook_subscribed: false, webhook_last_error: String(reason).slice(0, 500) }
        );
        await createNotification(payload.uid, {
          type: NOTIFICATION_TYPES.connectionIssue,
          title: 'Webhook delivery is not enabled yet',
          body: `${reason} Open Settings and choose “Enable webhook delivery”.`,
          severity: 'warning',
          link: '/settings',
        });
      }

      await createNotification(payload.uid, {
        type: NOTIFICATION_TYPES.accountConnected,
        title: `@${profile.username || 'Instagram'} connected`,
        body: 'Comment automations can now run for this account.',
        severity: 'success',
        link: '/settings',
      });

      // Warn when Instagram did not grant every permission the product needs.
      const granted = new Set(record.scopes);
      const missingScopes = scopesForMode(mode).filter((scope) => !granted.has(scope));
      if (missingScopes.length) {
        await createNotification(payload.uid, {
          type: NOTIFICATION_TYPES.permissionIssue,
          title: 'Some Instagram permissions were not granted',
          body: `Missing: ${missingScopes.join(', ')}. Reconnect and accept all permissions to enable automations.`,
          severity: 'warning',
          link: '/settings',
        });
      }

      return redirect(res, '/settings', { instagram: 'connected', username: profile.username || '' });
    } catch (error) {
      if (error.status && error.status < 500) {
        return redirect(res, '/settings', {
          instagram: 'error',
          reason: (error.code || 'OAUTH_FAILED').toLowerCase(),
        });
      }
      console.error('[oauth] callback failed:', error.name, error.code || 'OAUTH_FAILED');
      return sendError(res, new ApiError(502, 'OAUTH_FAILED', 'Could not complete the Instagram connection. Please try again.'));
    }
  },
});
