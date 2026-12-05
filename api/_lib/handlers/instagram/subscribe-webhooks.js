/**
 * POST /api/instagram/subscribe-webhooks
 *
 * (Re)enables Instagram webhook delivery for the caller's connected account by
 * calling the official per-account endpoint:
 *
 *   POST https://graph.instagram.com/v27.0/<IG_ID>/subscribed_apps
 *        ?subscribed_fields=comments,messages
 *
 * Used by Settings when the initial subscription failed during OAuth, and as a
 * diagnostic ("Check subscription") that reads the current state back from Meta.
 *
 * Dispatched by api/instagram/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk } from '../../http.js';
import { requireUser, requireInstagramAccount } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { enableWebhookSubscriptions, getWebhookSubscriptions, WEBHOOK_FIELDS } from '../../meta.js';
import { update } from '../../supabase.js';

export default createHandler({
  methods: ['POST', 'GET'],
  handler: async (req, res, method) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `subscribe-webhooks:${user.id}`, max: 12, windowSeconds: 60 });

    const account = await requireInstagramAccount(user.id);

    if (method === 'GET') {
      // Read-only diagnostic: what does Meta currently have for this account?
      const state = await getWebhookSubscriptions(account.accessToken, account.ig_user_id, account.api_mode);
      return sendOk(res, {
        subscribed: state.subscribed,
        fields: state.fields,
        requiredFields: WEBHOOK_FIELDS,
        complete: WEBHOOK_FIELDS.every((field) => state.fields.includes(field)),
      });
    }

    const result = await enableWebhookSubscriptions(account.accessToken, account.ig_user_id, undefined, account.api_mode);
    await update(
      'instagram_accounts',
      { id: `eq.${account.id}`, user_id: `eq.${user.id}` },
      { webhook_subscribed: true, webhook_subscribed_at: new Date().toISOString(), webhook_last_error: null }
    );

    sendOk(res, {
      subscribed: true,
      fields: result.fields,
      requiredFields: WEBHOOK_FIELDS,
      message: 'Webhook notifications are enabled for this account.',
    });
  },
});
