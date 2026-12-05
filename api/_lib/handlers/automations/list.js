/**
 * GET /api/automations/list?status=all|active|inactive&media_id=&q=&limit=&offset=
 * Lists only the caller's automations, with real aggregate counts.
 *
 * Dispatched by api/automations/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk, badRequest } from '../../http.js';
import { requireUser } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { select, count } from '../../supabase.js';

const MAX_LIMIT = 50;

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `automations:${user.id}`, max: 120, windowSeconds: 60 });

    const url = new URL(req.url, 'https://instaflow.local');
    const status = url.searchParams.get('status') || 'all';
    if (!['all', 'active', 'inactive'].includes(status)) throw badRequest('Invalid status filter.');

    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get('limit') || '25', 10) || 25, 1), MAX_LIMIT);
    const offset = Math.max(Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);
    const mediaId = url.searchParams.get('media_id') || '';
    const q = (url.searchParams.get('q') || '').trim();

    const filters = { user_id: `eq.${user.id}` };
    if (status === 'active') filters.is_active = 'eq.true';
    if (status === 'inactive') filters.is_active = 'eq.false';
    if (mediaId) filters.media_id = `eq.${mediaId}`;
    if (q) filters.name = `ilike.*${q.replace(/[%,()]/g, ' ').slice(0, 60)}*`;

    const selectColumns = [
      'id',
      'name',
      'media_id',
      'media_permalink',
      'media_thumbnail_url',
      'media_type',
      'keywords',
      'matching_rule',
      'reply_text',
      'resource_url',
      'is_active',
      'times_triggered',
      'last_triggered_at',
      'last_error',
      'created_at',
      'updated_at',
    ].join(',');

    const [rows, total, activeTotal] = await Promise.all([
      select('automations', {
        ...filters,
        select: selectColumns,
        order: 'updated_at.desc',
        limit,
        offset,
      }),
      count('automations', filters),
      count('automations', { user_id: `eq.${user.id}`, is_active: 'eq.true' }),
    ]);

    sendOk(res, {
      automations: rows,
      page: { total, limit, offset, hasMore: offset + rows.length < total },
      summary: { total, active: activeTotal, inactive: total - activeTotal },
    });
  },
});
