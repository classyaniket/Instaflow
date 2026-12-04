/**
 * POST /api/auth/disconnect
 * Removes the stored (encrypted) Instagram token and stops automations for that
 * account. Meta does not publish a token-revocation endpoint for Instagram
 * Login, so the user is told to also remove app access in Instagram settings.
 */

import { createHandler, sendOk } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { enforceRateLimit } from '../_lib/rate-limit.js';
import { select, update } from '../_lib/supabase.js';
import { createNotification, NOTIFICATION_TYPES } from '../_lib/notifications.js';

export default createHandler({
  methods: ['POST'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `disconnect:${user.id}`, max: 10, windowSeconds: 60 });

    const accounts = await select('instagram_accounts', {
      user_id: `eq.${user.id}`,
      status: 'eq.connected',
      select: 'id,username,ig_user_id',
    });

    if (!accounts.length) {
      return sendOk(res, {
        disconnected: 0,
        message: 'No connected Instagram account was found.',
        revokeUrl: 'https://www.instagram.com/accounts/manage_access/',
      });
    }

    for (const account of accounts) {
      await update(
        'instagram_accounts',
        { id: `eq.${account.id}`, user_id: `eq.${user.id}` },
        {
          status: 'disconnected',
          access_token_encrypted: null,
          disconnected_at: new Date().toISOString(),
          last_error: null,
        }
      );
      // Automations cannot run without a token; deactivate them explicitly.
      await update(
        'automations',
        { instagram_account_id: `eq.${account.id}`, user_id: `eq.${user.id}`, is_active: 'eq.true' },
        { is_active: false }
      );
    }

    await createNotification(user.id, {
      type: NOTIFICATION_TYPES.connectionIssue,
      title: 'Instagram account disconnected',
      body: 'Stored credentials were deleted and automations were paused.',
      severity: 'info',
      link: '/settings',
    });

    sendOk(res, {
      disconnected: accounts.length,
      username: accounts[0].username,
      revokeUrl: 'https://www.instagram.com/accounts/manage_access/',
    });
  },
});
