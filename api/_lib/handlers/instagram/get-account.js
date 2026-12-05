/**
 * GET /api/instagram/get-account
 * Returns the signed-in user's connected Instagram account (no token, ever)
 * plus the real connection state the UI needs to render.
 *
 * Dispatched by api/instagram/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk } from '../../http.js';
import { requireUser } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { getInstagramAccount } from '../../auth.js';
import { selectOne } from '../../supabase.js';
import { getEnv, scopesForMode } from '../../env.js';

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `account:${user.id}`, max: 120, windowSeconds: 60 });

    const account = await getInstagramAccount(user.id);
    const env = getEnv();

    if (!account) {
      // A previously connected account whose token Meta rejected still needs a
      // distinct UI state: "reconnect", not "get started".
      const expired = await selectOne('instagram_accounts', {
        user_id: `eq.${user.id}`,
        status: 'eq.expired',
        select: 'username,last_error,connected_at',
        order: 'connected_at.desc',
      });

      return sendOk(res, {
        connected: false,
        needsReconnect: Boolean(expired),
        expiredUsername: expired?.username || null,
        lastError: expired?.last_error || null,
        account: null,
        graphApiVersion: env.meta.graphVersionLabel,
        requiredScopes: env.scopes,
      });
    }

    const expiresAt = account.token_expires_at ? Date.parse(account.token_expires_at) : null;
    const daysUntilExpiry = expiresAt ? Math.floor((expiresAt - Date.now()) / 86_400_000) : null;
    const requiredScopes = scopesForMode(account.api_mode);
    const granted = new Set(Array.isArray(account.scopes) ? account.scopes : []);
    const missingScopes = requiredScopes.filter((scope) => !granted.has(scope));

    sendOk(res, {
      connected: account.status === 'connected',
      needsReconnect: false,
      account: {
        id: account.id,
        igUserId: account.ig_user_id,
        username: account.username,
        accountType: account.account_type,
        profilePictureUrl: account.profile_picture_url,
        followersCount: account.followers_count,
        mediaCount: account.media_count,
        status: account.status,
        webhookSubscribed: Boolean(account.webhook_subscribed),
        webhookSubscribedAt: account.webhook_subscribed_at,
        webhookLastError: account.webhook_last_error,
        connectedAt: account.connected_at,
        lastRefreshedAt: account.last_refreshed_at,
        tokenExpiresAt: account.token_expires_at,
        daysUntilExpiry,
        tokenExpiringSoon: daysUntilExpiry !== null && daysUntilExpiry <= 7,
        missingScopes,
        lastError: account.last_error,
      },
      graphApiVersion: env.meta.graphVersionLabel,
      requiredScopes,
      can: {
        readMedia: account.status === 'connected',
        manageComments: account.status === 'connected' && !missingScopes.includes(account.api_mode === 'unified' ? 'instagram_manage_comments' : 'instagram_business_manage_comments'),
        manageMessages: account.status === 'connected' && !missingScopes.includes(account.api_mode === 'unified' ? 'instagram_manage_messages' : 'instagram_business_manage_messages'),
      },
    });
  },
});
