/**
 * POST /api/automations/toggle — activates or pauses an automation.
 *
 * Dispatched by api/automations/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk, badRequest, notFound, forbidden } from '../../http.js';
import { requireUser, requireInstagramAccount } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { readJsonBody } from '../../http.js';
import { assertActivatable, isUuid } from '../../validation.js';
import { selectOne, update } from '../../supabase.js';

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
