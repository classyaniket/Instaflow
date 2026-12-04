/**
 * GET /api/analytics/overview?range=7d|30d|90d|all
 * Every number comes from rows this app actually recorded. These are InstaFlow
 * activity metrics, not Instagram's own account analytics, and the UI says so.
 */

import { createHandler, sendOk, badRequest } from '../_lib/http.js';
import { requireUser, getInstagramAccount } from '../_lib/auth.js';
import { enforceRateLimit } from '../_lib/rate-limit.js';
import { select, count } from '../_lib/supabase.js';

const RANGES = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  all: null,
};

const MAX_ROWS = 2000;

function dayKey(iso) {
  return String(iso).slice(0, 10);
}

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `analytics:${user.id}`, max: 60, windowSeconds: 60 });

    const url = new URL(req.url, 'https://instaflow.local');
    const rangeKey = url.searchParams.get('range') || '30d';
    if (!(rangeKey in RANGES)) throw badRequest('range must be one of 7d, 30d, 90d, all.');

    const days = RANGES[rangeKey];
    const now = Date.now();
    const since = days ? new Date(now - (days - 1) * 86_400_000).toISOString() : null;
    const previousSince = days ? new Date(now - (days * 2 - 1) * 86_400_000).toISOString() : null;

    const baseFilters = { user_id: `eq.${user.id}` };
    const logFilters = { ...baseFilters, ...(since ? { created_at: `gte.${since}` } : {}) };

    const [logs, sentTotal, failedTotal, logsTotal, activeAutomations, allAutomations, account] = await Promise.all([
      select('automation_logs', {
        ...logFilters,
        select: 'id,automation_id,status,created_at,comment_id',
        order: 'created_at.desc',
        limit: MAX_ROWS,
      }),
      count('automation_logs', { ...logFilters, status: 'eq.sent' }),
      count('automation_logs', { ...logFilters, status: 'eq.failed' }),
      count('automation_logs', logFilters),
      count('automations', { ...baseFilters, is_active: 'eq.true' }),
      count('automations', baseFilters),
      getInstagramAccount(user.id),
    ]);

    // Previous equal-length window, for a real (not invented) comparison.
    let previous = null;
    if (days && previousSince) {
      // Window: [previousSince, since) — two bounds on the same column.
      const windowFilter = { created_at: ['gte.' + previousSince, 'lt.' + since] };
      const [prevSent, prevFailed, prevTotal] = await Promise.all([
        count('automation_logs', { ...baseFilters, ...windowFilter, status: 'eq.sent' }),
        count('automation_logs', { ...baseFilters, ...windowFilter, status: 'eq.failed' }),
        count('automation_logs', { ...baseFilters, ...windowFilter }),
      ]);
      previous = { repliesSent: prevSent, failed: prevFailed, commentsProcessed: prevTotal };
    }

    const seriesMap = new Map();
    const perAutomation = new Map();
    for (const log of logs) {
      const key = dayKey(log.created_at);
      const day = seriesMap.get(key) || { date: key, sent: 0, failed: 0 };
      if (log.status === 'sent') day.sent += 1;
      else if (log.status === 'failed') day.failed += 1;
      seriesMap.set(key, day);

      if (log.automation_id) {
        const entry = perAutomation.get(log.automation_id) || { automationId: log.automation_id, sent: 0, failed: 0 };
        if (log.status === 'sent') entry.sent += 1;
        else if (log.status === 'failed') entry.failed += 1;
        perAutomation.set(log.automation_id, entry);
      }
    }

    const automationIds = [...perAutomation.keys()];
    let names = new Map();
    if (automationIds.length) {
      const rows = await select('automations', {
        user_id: `eq.${user.id}`,
        id: `in.(${automationIds.join(',')})`,
        select: 'id,name,is_active',
      });
      names = new Map(rows.map((row) => [row.id, row]));
    }

    const series = [...seriesMap.values()].sort((a, b) => a.date.localeCompare(b.date));

    sendOk(res, {
      range: rangeKey,
      since,
      generatedAt: new Date().toISOString(),
      truncated: logsTotal > logs.length,
      totals: {
        commentsProcessed: logsTotal,
        repliesSent: sentTotal,
        failed: failedTotal,
        activeAutomations,
        totalAutomations: allAutomations,
      },
      previous,
      series,
      perAutomation: [...perAutomation.values()]
        .map((entry) => ({
          ...entry,
          name: names.get(entry.automationId)?.name || 'Deleted automation',
          isActive: names.get(entry.automationId)?.is_active ?? false,
          total: entry.sent + entry.failed,
        }))
        .sort((a, b) => b.total - a.total)
        .slice(0, 10),
      account: account
        ? { connected: true, username: account.username, followersCount: account.followers_count }
        : { connected: false },
      disclaimer:
        'These metrics come from activity recorded by InstaFlow. They are not Instagram account analytics.',
    });
  },
});
