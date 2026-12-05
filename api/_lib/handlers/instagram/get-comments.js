/**
 * GET /api/instagram/get-comments?media_id=<id>&limit=50&after=<cursor>
 * Reads comments through the official comments edge and joins this app's
 * private-reply log so the UI can show real handling status.
 *
 * Dispatched by api/instagram/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk, badRequest } from '../../http.js';
import { requireUser, requireInstagramAccount } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { getComments } from '../../meta.js';
import { select } from '../../supabase.js';

export default createHandler({
  methods: ['GET'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `comments:${user.id}`, max: 60, windowSeconds: 60 });

    const url = new URL(req.url, 'https://instaflow.local');
    const mediaId = url.searchParams.get('media_id') || '';
    if (!/^[0-9]{5,32}$/.test(mediaId)) throw badRequest('A valid media_id is required.');
    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 50);
    const after = url.searchParams.get('after') || undefined;
    if (after && !/^[A-Za-z0-9_\-=]+$/.test(after)) throw badRequest('Invalid pagination cursor.');

    const account = await requireInstagramAccount(user.id);
    const result = await getComments(account.accessToken, mediaId, { limit, after, mode: account.api_mode });

    const commentIds = result.items.map((comment) => comment.id);
    let logs = [];
    if (commentIds.length) {
      logs = await select('automation_logs', {
        user_id: `eq.${user.id}`,
        comment_id: `in.(${commentIds.join(',')})`,
        select: 'comment_id,status,error_message,processed_at,automation_id',
      });
    }
    const byComment = new Map(logs.map((log) => [log.comment_id, log]));

    sendOk(res, {
      mediaId,
      comments: result.items.map((comment) => ({
        ...comment,
        handling: byComment.get(comment.id) || null,
      })),
      hasMore: result.hasMore,
      nextCursor: result.nextCursor,
    });
  },
});
