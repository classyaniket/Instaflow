/**
 * POST /api/instagram/send-message
 * Sends a direct message inside an existing Instagram conversation.
 * Enforces the standard 24-hour messaging window and refuses to invent
 * delivery status: the stored row reflects Meta's response only.
 *
 * Dispatched by api/instagram/[action].js (one Serverless Function per group);
 * the public URL is unchanged.
 */

import { createHandler, sendOk, badRequest, conflict, notFound, forbidden } from '../../http.js';
import { requireUser, requireInstagramAccount } from '../../auth.js';
import { enforceRateLimit } from '../../rate-limit.js';
import { readJsonBody } from '../../http.js';
import { cleanText, isUuid, LIMITS } from '../../validation.js';
import { sendDirectMessage } from '../../meta.js';
import { selectOne, insert, update } from '../../supabase.js';

const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;

export default createHandler({
  methods: ['POST'],
  handler: async (req, res) => {
    const user = await requireUser(req);
    enforceRateLimit(req, { key: `send:${user.id}`, max: 30, windowSeconds: 60 });

    const body = await readJsonBody(req);
    const conversationId = String(body.conversation_id || '').trim();
    if (!isUuid(conversationId)) throw badRequest('A valid conversation_id is required.');
    const text = cleanText(body.text, { max: LIMITS.messageText });

    const conversation = await selectOne('conversations', {
      id: `eq.${conversationId}`,
      select: 'id,user_id,instagram_account_id,participant_igsid,participant_username',
    });
    if (!conversation) throw notFound('That conversation was not found.');
    if (conversation.user_id !== user.id) throw forbidden('You do not have access to that conversation.');

    const account = await requireInstagramAccount(user.id);
    if (account.id !== conversation.instagram_account_id) {
      throw conflict('That conversation belongs to a different Instagram account.', { reason: 'account_mismatch' });
    }
    if (!conversation.participant_igsid) {
      throw conflict('Instagram has not provided a recipient id for this conversation yet.', {
        reason: 'missing_recipient',
      });
    }

    const lastInbound = await selectOne('messages', {
      conversation_id: `eq.${conversation.id}`,
      direction: 'eq.inbound',
      select: 'sent_at',
      order: 'sent_at.desc',
    });

    if (!lastInbound) {
      throw conflict('Meta only allows replies within 24 hours of the customer’s last message.', {
        reason: 'messaging_window_closed',
      });
    }
    const lastInboundAt = Date.parse(lastInbound.sent_at);
    if (!lastInboundAt || Date.now() - lastInboundAt > MESSAGING_WINDOW_MS) {
      throw conflict(
        'The 24-hour messaging window has closed. Instagram does not allow a reply to this conversation right now.',
        { reason: 'messaging_window_closed', lastInboundAt: lastInbound.sent_at }
      );
    }

    const result = await sendDirectMessage(
      account.accessToken,
      account.ig_user_id,
      conversation.participant_igsid,
      text,
      account.api_mode
    );

    const now = new Date().toISOString();
    await insert('messages', {
      user_id: user.id,
      instagram_account_id: account.id,
      conversation_id: conversation.id,
      ig_message_id: result.messageId || `local:${Date.now()}`,
      direction: 'outbound',
      recipient_igsid: conversation.participant_igsid,
      text,
      sent_at: now,
    });
    await update(
      'conversations',
      { id: `eq.${conversation.id}`, user_id: `eq.${user.id}` },
      { last_message_at: now, last_message_preview: text.slice(0, 160), unread_count: 0, updated_at: now }
    );

    sendOk(res, {
      sent: true,
      messageId: result.messageId,
      conversationId: conversation.id,
      sentAt: now,
    });
  },
});
