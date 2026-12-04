/** POST /api/automations/delete — deletes one automation owned by the caller. */

import { createHandler, sendOk, badRequest, notFound, forbidden } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { enforceRateLimit } from '../_lib/rate-limit.js';
import { readJsonBody } from '../_lib/http.js';
import { isUuid } from '../_lib/validation.js';
import { selectOne, remove } from '../_lib/supabase.js';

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
