/**
 * POST /api/instagram/create-private-reply
 * Sends one manual private reply to a comment (same Meta rules as automations:
 * own media only, one reply per comment, 7-day window).
 *
 * Dispatched by api/instagram/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk, badRequest, conflict } from '../../http.js';
import { requireUser, requireInstagramAccount } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { graphGet, sendPrivateReply } from '../../meta.js';
import { selectOne, insert, update } from '../../supabase.js';
import { readJsonBody } from '../../http.js';
import { cleanText, LIMITS } from '../../validation.js';

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export default createHandler({
  methods: ['POST'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `reply:${user.id}`, max: 20, windowSeconds: 60 });

    const body = await readJsonBody(req);
    const commentId = String(body.comment_id || '').trim();
    if (!/^[0-9]{5,40}$/.test(commentId)) throw badRequest('A valid comment_id is required.');
    const text = cleanText(body.text, { max: LIMITS.replyText });

    const account = await requireInstagramAccount(user.id);

    // Confirm the comment exists, belongs to this account's media, and is fresh.
    let comment;
    try {
      comment = await graphGet(encodeURIComponent(commentId), {
        accessToken: account.accessToken,
        mode: account.api_mode,
        query: { fields: 'id,text,username,timestamp,media{id}' },
      });
    } catch (error) {
      throw conflict(error.userMessage || 'Instagram could not find that comment.', {
        reason: 'comment_unavailable',
      });
    }

    const createdAt = Date.parse(comment.timestamp || '');
    if (!createdAt || Date.now() - createdAt > WINDOW_MS) {
      throw conflict('Private replies are only allowed within 7 days of the comment.', {
        reason: 'window_expired',
      });
    }

    const existing = await selectOne('automation_logs', {
      instagram_account_id: `eq.${account.id}`,
      comment_id: `eq.${commentId}`,
      status: 'in.(sending,sent)',
      select: 'id,status,processed_at',
    });
    if (existing) {
      throw conflict('A private reply has already been sent for this comment.', {
        reason: 'already_replied',
        status: existing.status,
      });
    }

    const [log] = await insert('automation_logs', {
      automation_id: null,
      user_id: user.id,
      instagram_account_id: account.id,
      comment_id: commentId,
      commenter_username: comment.username || null,
      comment_text: (comment.text || '').slice(0, 1000),
      status: 'sending',
      matched_keywords: [],
      media_id: comment.media?.id ? String(comment.media.id) : null,
    });

    try {
      const result = await sendPrivateReply(account.accessToken, account.ig_user_id, commentId, text, account.api_mode);
      await update(
        'automation_logs',
        { id: `eq.${log.id}` },
        { status: 'sent', private_reply_message_id: result.messageId || null, processed_at: new Date().toISOString() }
      );
      await insert('messages', {
        user_id: user.id,
        instagram_account_id: account.id,
        ig_message_id: result.messageId || `private-reply:${commentId}`,
        direction: 'outbound',
        recipient_igsid: result.recipientId || null,
        text,
        is_private_reply: true,
        sent_at: new Date().toISOString(),
      });
      return sendOk(res, {
        sent: true,
        messageId: result.messageId,
        recipientId: result.recipientId,
        commentId,
        logId: log.id,
      });
    } catch (error) {
      await update(
        'automation_logs',
        { id: `eq.${log.id}` },
        {
          status: 'failed',
          error_message: (error.userMessage || error.message).slice(0, 500),
          processed_at: new Date().toISOString(),
        }
      );
      throw error;
    }
  },
});
