/**
 * GET /api/instagram/get-media?limit=25&after=<cursor>
 * Lists eligible media from the connected account with the official
 * `me/media` edge. Nothing is fabricated: empty results stay empty.
 *
 * Dispatched by api/instagram/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk, badRequest } from '../../http.js';
import { requireUser, requireInstagramAccount } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { getMedia } from '../../meta.js';
import { select } from '../../supabase.js';
import { getEnv } from '../../env.js';

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `media:${user.id}`, max: 60, windowSeconds: 60 });

    const url = new URL(req.url, 'https://instaflow.local');
    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get('limit') || '25', 10) || 25, 1), 50);
    const after = url.searchParams.get('after') || undefined;
    if (after && !/^[A-Za-z0-9_\-=]+$/.test(after)) throw badRequest('Invalid pagination cursor.');

    const account = await requireInstagramAccount(user.id);
    const result = await getMedia(account.accessToken, { limit, after, mode: account.api_mode, igUserId: account.ig_user_id });

    // Attach this app's own automation state to each media item.
    const automations = await select('automations', {
      instagram_account_id: `eq.${account.id}`,
      select: 'id,media_id,is_active,name,times_triggered',
    });
    const byMedia = new Map();
    for (const automation of automations) {
      const entry = byMedia.get(automation.media_id) || { total: 0, active: 0, names: [] };
      entry.total += 1;
      if (automation.is_active) entry.active += 1;
      if (entry.names.length < 3) entry.names.push(automation.name);
      byMedia.set(automation.media_id, entry);
    }

    sendOk(res, {
      media: result.items.map((item) => ({
        ...item,
        automations: byMedia.get(item.id) || { total: 0, active: 0, names: [] },
      })),
      hasMore: result.hasMore,
      nextCursor: result.nextCursor,
      graphApiVersion: getEnv().meta.graphVersionLabel,
    });
  },
});
