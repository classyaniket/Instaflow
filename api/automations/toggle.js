/** POST /api/automations/toggle — activates or pauses an automation. */

import { createHandler, sendOk, badRequest, notFound, forbidden } from '../_lib/http.js';
import { requireUser, requireInstagramAccount } from '../_lib/auth.js';
import { enforceRateLimit } from '../_lib/rate-limit.js';
import { readJsonBody } from '../_lib/http.js';
import { assertActivatable, isUuid } from '../_lib/validation.js';
import { selectOne, update } from '../_lib/supabase.js';

export default createHandler({
  methods: ['POST'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `automation-toggle:${user.id}`, max: 60, windowSeconds: 60 });

    const body = await readJsonBody(req);
    const id = String(body.id || '').trim();
    if (!isUuid(id)) throw badRequest('A valid automation id is required.');

    const existing = await selectOne('automations', { id: `eq.${id}`, select: '*' });
    if (!existing) throw notFound('That automation does not exist.');
    if (existing.user_id !== user.id) throw forbidden();

    const nextState = typeof body.is_active === 'boolean' ? body.is_active : !existing.is_active;
    if (nextState) {
      assertActivatable(existing);
      // Activation requires a live Instagram connection, otherwise nothing could run.
      await requireInstagramAccount(user.id);
    }

    const [updated] = await update(
      'automations',
      { id: `eq.${id}`, user_id: `eq.${user.id}` },
      { is_active: nextState, updated_at: new Date().toISOString() }
    );

    sendOk(res, { automation: updated, isActive: nextState });
  },
});
