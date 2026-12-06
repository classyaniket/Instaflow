/**
 * GET /api/analytics/overview?range=7d|30d|90d|all
 *
 * Every number comes from rows this app actually recorded. These are InstaFlow
 * activity metrics, not Instagram's own account analytics, and the UI says so.
 *
 * Request -> query chain (all of it scoped to the verified caller):
 *
 *   browser  js/pages/analytics.js  getAnalytics(range)
 *          -> js/api-client.js      GET /api/analytics/overview?range=...
 *          -> this handler          requireUser(req)      (Supabase Auth)
 *          -> automation_logs       select + 5 exact counts, `user_id = caller`
 *          -> automations           2 exact counts + the names of the
 *                                   automations that appear in the logs
 *          -> instagram_accounts    one row, `user_id = caller`
 *
 * `user_id` is always the id resolved from the access token, never anything the
 * browser sent, so a caller can only ever aggregate its own rows. The secret key
 * used by api/_lib/supabase.js bypasses RLS, which is exactly why every query
 * here carries that filter.
 */

import { createHandler, sendOk, badRequest } from '../_lib/http.js';
import { requireUser, getInstagramAccount } from '../_lib/auth.js';
import { enforceRateLimit } from '../_lib/rate-limit.js';
import { select, count } from '../_lib/supabase.js';

/**
 * Range key -> window length in days (`null` = all time).
 *
 * A Map, not an object literal: `in` on an object also matches inherited keys
 * ("toString", "constructor", "__proto__", ...), which used to pass validation
 * and then blow up in `new Date(NaN).toISOString()` as a 500. `Map.has` only
 * ever matches the keys added here.
 */
const RANGES = new Map([
  ['7d', 7],
  ['30d', 30],
  ['90d', 90],
  ['all', null],
]);

const DEFAULT_RANGE = '30d';

/** Upper bound on rows pulled into memory for the series / per-automation split. */
const MAX_ROWS = 2000;

function dayKey(iso) {
  return String(iso).slice(0, 10);
}

function parseRange(url) {
  const requested = (url.searchParams.get('range') || DEFAULT_RANGE).trim().toLowerCase();
  if (!RANGES.has(requested)) throw badRequest('range must be one of 7d, 30d, 90d, all.');
  return requested;
}

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `analytics:${user.id}`, max: 60, windowSeconds: 60 });

    const url = new URL(req.url, 'https://instaflow.local');
    const rangeKey = parseRange(url);
    const days = RANGES.get(rangeKey);

    const now = Date.now();
    const since = days ? new Date(now - (days - 1) * 86_400_000).toISOString() : null;
    const previousSince = days ? new Date(now - (days * 2 - 1) * 86_400_000).toISOString() : null;

    /** Every filter set starts from the verified user id; never optional. */
    const scoped = (extra = {}) => ({ user_id: `eq.${user.id}`, ...extra });
    const logFilters = scoped(since ? { created_at: `gte.${since}` } : {});

    const [logRows, sentTotal, failedTotal, logsTotal, activeAutomations, allAutomations, account] = await Promise.all([
      select('automation_logs', {
        ...logFilters,
        select: 'id,automation_id,status,created_at,comment_id',
        order: 'created_at.desc',
        limit: MAX_ROWS,
      }),
      count('automation_logs', { ...logFilters, status: 'eq.sent' }),
      count('automation_logs', { ...logFilters, status: 'eq.failed' }),
      count('automation_logs', logFilters),
      count('automations', scoped({ is_active: 'eq.true' })),
      count('automations', scoped()),
      getInstagramAccount(user.id),
    ]);

    // Defensive: PostgREST can answer with a non-array payload on an upstream
    // error. Aggregate what we got instead of throwing "not iterable" as a 500.
    const logs = Array.isArray(logRows) ? logRows : [];

    // Previous equal-length window, for a real (not invented) comparison.
    let previous = null;
    if (days && previousSince) {
      // Window: [previousSince, since) — two bounds on the same column.
      const windowFilter = scoped({ created_at: ['gte.' + previousSince, 'lt.' + since] });
      const [prevSent, prevFailed, prevTotal] = await Promise.all([
        count('automation_logs', { ...windowFilter, status: 'eq.sent' }),
        count('automation_logs', { ...windowFilter, status: 'eq.failed' }),
        count('automation_logs', windowFilter),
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
        ...scoped(),
        id: `in.(${automationIds.join(',')})`,
        select: 'id,name,is_active',
      });
      names = new Map((Array.isArray(rows) ? rows : []).map((row) => [row.id, row]));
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
