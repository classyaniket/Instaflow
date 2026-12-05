/**
 * POST /api/automations/delete — deletes one automation owned by the caller.
 *
 * Dispatched by api/automations/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk, badRequest, notFound, forbidden } from '../../http.js';
import { requireUser } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { readJsonBody } from '../../http.js';
import { isUuid } from '../../validation.js';
import { selectOne, remove } from '../../supabase.js';

export default createHandler({
  methods: ['POST', 'DELETE'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `automation-delete:${user.id}`, max: 30, windowSeconds: 60 });

    const body = req.method === 'DELETE' ? {} : await readJsonBody(req);
    const url = new URL(req.url, 'https://instaflow.local');
    const id = String(body.id || url.searchParams.get('id') || '').trim();
    if (!isUuid(id)) throw badRequest('A valid automation id is required.');

    const existing = await selectOne('automations', { id: `eq.${id}`, select: 'id,user_id,name' });
    if (!existing) throw notFound('That automation does not exist.');
    if (existing.user_id !== user.id) throw forbidden();

    await remove('automations', { id: `eq.${id}`, user_id: `eq.${user.id}` });
    sendOk(res, { deleted: true, id, name: existing.name });
  },
});
