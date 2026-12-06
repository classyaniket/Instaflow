/**
 * POST /api/automations/update
 * Partial update with server-side ownership enforcement and activation rules.
 *
 * Dispatched by api/automations/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk, badRequest, notFound, forbidden } from '../../http.js';
import { requireUser, requireInstagramAccount } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { readJsonBody } from '../../http.js';
import { validateAutomationInput, assertActivatable, isUuid, ValidationError } from '../../validation.js';
import { selectOne, update } from '../../supabase.js';
import { graphGet } from '../../meta.js';

export default createHandler({
  methods: ['POST'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `automation-update:${user.id}`, max: 60, windowSeconds: 60 });

    const body = await readJsonBody(req);
    const id = String(body.id || '').trim();
    if (!isUuid(id)) throw badRequest('A valid automation id is required.');

    const existing = await selectOne('automations', { id: `eq.${id}`, select: '*' });
    if (!existing) throw notFound('That automation does not exist.');
    if (existing.user_id !== user.id) throw forbidden();

    let patch;
    try {
      patch = validateAutomationInput(body, { partial: true });
    } catch (error) {
      if (error instanceof ValidationError) throw badRequest(error.message, { fields: error.fields });
      throw error;
    }

    if (Object.keys(patch).length === 0) throw badRequest('Nothing to update.');

    const merged = { ...existing, ...patch };
    if (patch.is_active === true) assertActivatable(merged);

    if (patch.media_id && patch.media_id !== existing.media_id) {
      const account = await requireInstagramAccount(user.id);
      let media;
      try {
        media = await graphGet(encodeURIComponent(patch.media_id), {
          accessToken: account.accessToken,
          mode: account.api_mode,
          query: { fields: 'id,media_type,media_product_type,permalink,thumbnail_url,media_url' },
        });
      } catch (error) {
        throw badRequest(error.userMessage || 'That Instagram media could not be verified.', {
          fields: { media_id: 'Choose media from your connected account.' },
        });
      }
      patch.media_permalink = media.permalink || null;
      patch.media_thumbnail_url = media.thumbnail_url || media.media_url || null;
      patch.media_type = media.media_product_type || media.media_type || null;
    }

    const [updated] = await update(
      'automations',
      { id: `eq.${id}`, user_id: `eq.${user.id}` },
      { ...patch, updated_at: new Date().toISOString() }
    );

    sendOk(res, { automation: updated });
  },
});
