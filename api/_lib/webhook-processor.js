/**
 * Instagram webhook processing.
 *
 * Design goals:
 *  - idempotent: every event is keyed and stored before processing
 *  - verifiable: the comment is re-read from the Graph API before we act on it
 *  - safe: we never send more than one private reply per comment
 *  - honest: failures are stored and surfaced, never reported as success
 */

import { select, selectOne, insert, update } from './supabase.js';
import { graphGet, sendPrivateReply } from './meta.js';
import { matchComment } from './keywords.js';
import { decryptSecret } from './crypto.js';
import { createNotification, NOTIFICATION_TYPES } from './notifications.js';

const PRIVATE_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // Meta's 7-day private reply window
const MAX_AUTOMATION_CANDIDATES = 50;

/** Normalizes raw webhook payloads into a flat, testable event list. */
export function extractEvents(payload) {
  const events = [];
  if (!payload || payload.object !== 'instagram' || !Array.isArray(payload.entry)) return events;

  for (const entry of payload.entry) {
    if (!entry || typeof entry !== 'object') continue;
    const igUserId = String(entry.id || '').trim();
    if (!igUserId) continue;

    if (Array.isArray(entry.changes)) {
      for (const change of entry.changes) {
        const field = String(change?.field || '');
        if (!['comments', 'live_comments'].includes(field)) continue;
        const value = change.value || {};
        events.push({
          kind: 'comment',
          field,
          igUserId,
          commentId: value.id ? String(value.id) : '',
          text: typeof value.text === 'string' ? value.text : '',
          mediaId: value.media?.id ? String(value.media.id) : '',
          fromId: value.from?.id ? String(value.from.id) : '',
          fromUsername: value.from?.username ? String(value.from.username) : '',
          timestamp: entry.time ? Number(entry.time) * 1000 : Date.now(),
          eventKey: `comment:${value.id || `${igUserId}:${entry.time}`}`,
        });
      }
    }

    // Messenger-shaped delivery (Instagram messaging)
    const messaging = Array.isArray(entry.messaging) ? entry.messaging : [];
    for (const item of messaging) {
      const message = item?.message;
      if (!message || message.is_deleted) continue;
      const senderId = String(item.sender?.id || '');
      const recipientId = String(item.recipient?.id || '');
      const peerId = senderId === igUserId ? recipientId : senderId;
      events.push({
        kind: 'message',
        field: 'messages',
        igUserId,
        senderId,
        recipientId,
        peerId,
        messageId: message.mid ? String(message.mid) : '',
        text: typeof message.text === 'string' ? message.text : '',
        attachment: Boolean(message.attachments),
        isEcho: Boolean(message.is_echo) || senderId === igUserId,
        timestamp: item.timestamp ? Number(item.timestamp) : Date.now(),
        eventKey: `message:${message.mid || `${igUserId}:${item.timestamp}`}`,
      });
    }
  }
  return events;
}

function isUniqueViolation(error) {
  return (
    error?.status === 409 ||
    /duplicate key|23505|already exists/i.test(String(error?.message || ''))
  );
}

async function bumpAttempts(eventRowId, attempts) {
  try {
    await update('webhook_events', { id: `eq.${eventRowId}` }, { attempts });
  } catch (error) {
    console.warn('[webhook] could not bump attempts:', error.message);
  }
}

/**
 * Claims an event for processing.
 *
 * Terminal states are duplicates and are skipped. A row stuck in `received`
 * means an earlier delivery was interrupted (timeout/crash) before finishing, so
 * it is re-claimed instead of being ignored forever. Sending is still guarded by
 * the unique automation-log index, so a re-claim can never produce a second reply.
 */
async function claimWebhookEvent(event, payload) {
  const existing = await selectOne('webhook_events', {
    event_key: `eq.${event.eventKey}`,
    select: 'id,status,attempts',
  });

  if (existing) {
    if (existing.status === 'received') {
      const attempts = Number(existing.attempts || 1) + 1;
      await bumpAttempts(existing.id, attempts);
      return { claimed: true, row: existing, reclaimed: true };
    }
    return { claimed: false, row: existing };
  }

  try {
    const [row] = await insert('webhook_events', {
      event_key: event.eventKey,
      object_type: 'instagram',
      field: event.field,
      ig_user_id: event.igUserId,
      payload,
      status: 'received',
    });
    return { claimed: true, row };
  } catch (error) {
    // Unique violation -> a concurrent delivery of the same event won the race
    // and is responsible for processing it.
    if (isUniqueViolation(error)) {
      return { claimed: false, row: null };
    }
    throw error;
  }
}

async function markEvent(eventRowId, status, extra = {}) {
  if (!eventRowId) return;
  try {
    await update(
      'webhook_events',
      { id: `eq.${eventRowId}` },
      {
        status,
        processed_at: new Date().toISOString(),
        ...(extra.error ? { error: String(extra.error).slice(0, 500) } : {}),
      }
    );
  } catch (error) {
    console.warn('[webhook] could not update event status:', error.message);
  }
}

async function findAccountByIgUserId(igUserId) {
  return selectOne('instagram_accounts', {
    ig_user_id: `eq.${igUserId}`,
    select: 'id,user_id,ig_user_id,username,access_token_encrypted,token_expires_at,status,api_mode',
  });
}

/**
 * Claims the "one private reply per comment" slot.
 * A unique-violation means another delivery already owns (or already sent) the
 * reply for this comment, so it is reported as a duplicate instead of an error.
 */
async function claimLog(entry) {
  try {
    const [row] = await insert('automation_logs', entry);
    return { row, duplicate: false };
  } catch (error) {
    if (isUniqueViolation(error)) return { row: null, duplicate: true };
    throw error;
  }
}

/**
 * Processes one comment event.
 * @returns {Promise<{status: string, reason?: string}>}
 */
export async function processCommentEvent(event, account, { payload, eventRowId } = {}) {
  if (!event.commentId) {
    await markEvent(eventRowId, 'skipped', { error: 'missing comment id' });
    return { status: 'skipped', reason: 'missing_comment_id' };
  }

  // 1. Re-read the comment from Instagram so we never act on forged payload ids
  //    and so we only ever reply to comments on this account's own media.
  let comment;
  try {
    comment = await graphGet(encodeURIComponent(event.commentId), {
      accessToken: decryptSecret(account.access_token_encrypted),
      mode: account.api_mode,
      query: { fields: 'id,text,username,timestamp,from,media{id,media_product_type}' },
    });
  } catch (error) {
    await markEvent(eventRowId, 'failed', { error: `comment lookup: ${error.userMessage || error.message}` });
    return { status: 'failed', reason: 'comment_unavailable' };
  }

  const mediaId = String(comment.media?.id || event.mediaId || '');
  const commentText = typeof comment.text === 'string' ? comment.text : event.text;
  const commenterUsername = comment.username || event.fromUsername || '';

  if (!mediaId) {
    await markEvent(eventRowId, 'skipped', { error: 'comment has no media' });
    return { status: 'skipped', reason: 'no_media' };
  }

  // 2. Private replies are only allowed within 7 days of the comment.
  const createdAt = Date.parse(comment.timestamp || '') || event.timestamp || Date.now();
  if (Date.now() - createdAt > PRIVATE_REPLY_WINDOW_MS) {
    await markEvent(eventRowId, 'skipped', { error: 'private reply window expired' });
    return { status: 'skipped', reason: 'window_expired' };
  }

  // 3. Match only against this account's active automations for this media.
  const automations = await select('automations', {
    instagram_account_id: `eq.${account.id}`,
    media_id: `eq.${mediaId}`,
    is_active: 'eq.true',
    select: 'id,user_id,name,keywords,matching_rule,reply_text,resource_url,media_id',
    order: 'updated_at.desc',
    limit: MAX_AUTOMATION_CANDIDATES,
  });

  if (!automations.length) {
    await markEvent(eventRowId, 'ignored', { error: 'no active automation for media' });
    return { status: 'ignored', reason: 'no_automation' };
  }

  let match = null;
  for (const automation of automations) {
    const result = matchComment(commentText, automation.keywords, automation.matching_rule);
    if (result.matched) {
      match = { automation, ...result };
      break;
    }
  }

  if (!match) {
    await markEvent(eventRowId, 'ignored', { error: 'no keyword match' });
    return { status: 'ignored', reason: 'no_keyword_match' };
  }

  const { automation } = match;

  // 4. Deduplicate at the log level: one private reply per comment, ever.
  const alreadySent = await selectOne('automation_logs', {
    instagram_account_id: `eq.${account.id}`,
    comment_id: `eq.${event.commentId}`,
    status: 'in.(sending,sent)',
    select: 'id,status',
  });
  if (alreadySent) {
    await markEvent(eventRowId, 'duplicate', { error: `already handled (${alreadySent.status})` });
    return { status: 'duplicate', reason: 'already_processed' };
  }

  const replyText = automation.resource_url
    ? `${automation.reply_text}\n\n${automation.resource_url}`
    : automation.reply_text;

  const logClaim = await claimLog({
    automation_id: automation.id,
    user_id: automation.user_id,
    instagram_account_id: account.id,
    comment_id: event.commentId,
    commenter_username: commenterUsername || null,
    comment_text: commentText.slice(0, 1000),
    status: 'sending',
    matched_keywords: match.matchedKeywords,
    media_id: mediaId,
  });

  if (logClaim.duplicate || !logClaim.row) {
    await markEvent(eventRowId, 'duplicate', { error: 'private reply already claimed for this comment' });
    return { status: 'duplicate', reason: 'already_processed' };
  }

  const log = logClaim.row;

  try {
    const result = await sendPrivateReply(
      decryptSecret(account.access_token_encrypted),
      account.ig_user_id,
      event.commentId,
      replyText,
      account.api_mode
    );
    await update(
      'automation_logs',
      { id: `eq.${log.id}` },
      { status: 'sent', private_reply_message_id: result.messageId || null, processed_at: new Date().toISOString() }
    );
    await bumpAutomationStats(automation.id);
    await insert('messages', {
      user_id: automation.user_id,
      instagram_account_id: account.id,
      ig_message_id: result.messageId || `private-reply:${event.commentId}`,
      direction: 'outbound',
      recipient_igsid: result.recipientId || null,
      text: replyText.slice(0, 2000),
      is_private_reply: true,
      sent_at: new Date().toISOString(),
    }).catch(() => null);

    await createNotification(automation.user_id, {
      type: NOTIFICATION_TYPES.automationSent,
      title: `Private reply sent${commenterUsername ? ` to @${commenterUsername}` : ''}`,
      body: automation.name,
      severity: 'success',
      link: `/automations/${automation.id}`,
    });

    await markEvent(eventRowId, 'processed');
    return { status: 'sent', automationId: automation.id };
  } catch (error) {
    const safeMessage = error.userMessage || 'Instagram rejected the private reply.';
    await update(
      'automation_logs',
      { id: `eq.${log.id}` },
      { status: 'failed', error_message: safeMessage.slice(0, 500), processed_at: new Date().toISOString() }
    );
    await createNotification(automation.user_id, {
      type: NOTIFICATION_TYPES.automationFailed,
      title: 'Private reply failed',
      body: `${automation.name}: ${safeMessage}`,
      severity: 'error',
      link: `/automations/${automation.id}`,
    });
    await markEvent(eventRowId, 'failed', { error: safeMessage });

    if (error.isAuthError) {
      await update(
        'instagram_accounts',
        { id: `eq.${account.id}` },
        { status: 'expired', last_error: 'Instagram rejected the stored token.' }
      );
      await createNotification(automation.user_id, {
        type: NOTIFICATION_TYPES.tokenExpired,
        title: 'Instagram connection expired',
        body: 'Reconnect your Instagram account to keep automations running.',
        severity: 'warning',
        link: '/settings',
      });
    }
    return { status: 'failed', reason: safeMessage };
  }
}

async function bumpAutomationStats(automationId) {
  try {
    const [row] = await select('automations', { id: `eq.${automationId}`, select: 'times_triggered' });
    await update(
      'automations',
      { id: `eq.${automationId}` },
      {
        times_triggered: Number(row?.times_triggered || 0) + 1,
        last_triggered_at: new Date().toISOString(),
      }
    );
  } catch (error) {
    console.warn('[webhook] could not bump automation stats:', error.message);
  }
}

/** Stores an inbound/outbound Instagram message against a conversation. */
export async function processMessageEvent(event, account) {
  if (!event.messageId || !event.peerId) return { status: 'skipped', reason: 'incomplete_message' };

  const existing = await selectOne('messages', { ig_message_id: `eq.${event.messageId}`, select: 'id' });
  if (existing) return { status: 'duplicate', reason: 'message_exists' };

  let conversation = await selectOne('conversations', {
    instagram_account_id: `eq.${account.id}`,
    participant_igsid: `eq.${event.peerId}`,
    select: 'id,unread_count,user_id',
  });

  if (!conversation) {
    try {
      const [created] = await insert('conversations', {
        user_id: account.user_id,
        instagram_account_id: account.id,
        participant_igsid: event.peerId,
        last_message_at: new Date(event.timestamp).toISOString(),
        last_message_preview: event.text.slice(0, 160) || (event.attachment ? '[attachment]' : ''),
        unread_count: event.isEcho ? 0 : 1,
        can_reply: true,
      });
      conversation = created;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // A concurrent delivery created the conversation first.
      conversation = await selectOne('conversations', {
        instagram_account_id: `eq.${account.id}`,
        participant_igsid: `eq.${event.peerId}`,
        select: 'id,unread_count,user_id',
      });
      if (!conversation) throw error;
    }
  } else if (!event.isEcho) {
    await update(
      'conversations',
      { id: `eq.${conversation.id}` },
      {
        unread_count: Number(conversation.unread_count || 0) + 1,
        last_message_at: new Date(event.timestamp).toISOString(),
        last_message_preview: event.text.slice(0, 160) || (event.attachment ? '[attachment]' : ''),
        updated_at: new Date().toISOString(),
      }
    );
  }

  try {
    await insert('messages', {
      user_id: account.user_id,
      instagram_account_id: account.id,
      conversation_id: conversation.id,
      ig_message_id: event.messageId,
      direction: event.isEcho ? 'outbound' : 'inbound',
      sender_igsid: event.senderId,
      recipient_igsid: event.recipientId,
      text: event.text.slice(0, 4000),
      sent_at: new Date(event.timestamp).toISOString(),
    });
  } catch (error) {
    // ig_message_id is unique: another delivery stored this message first.
    if (isUniqueViolation(error)) return { status: 'duplicate', reason: 'message_exists' };
    throw error;
  }

  return { status: 'processed' };
}

/**
 * Entry point used by the webhook endpoint.
 * @returns {Promise<{results: Array}>}
 */
export async function processWebhookPayload(payload) {
  const events = extractEvents(payload);
  const results = [];

  for (const event of events) {
    const claim = await claimWebhookEvent(event, payload);
    const eventRowId = claim.row?.id;
    if (!claim.claimed) {
      results.push({ key: event.eventKey, status: 'duplicate' });
      continue;
    }

    const account = await findAccountByIgUserId(event.igUserId);
    if (!account) {
      await markEvent(eventRowId, 'ignored', { error: 'instagram account not connected' });
      results.push({ key: event.eventKey, status: 'ignored', reason: 'unknown_account' });
      continue;
    }
    if (account.status !== 'connected') {
      await markEvent(eventRowId, 'ignored', { error: `account status: ${account.status}` });
      results.push({ key: event.eventKey, status: 'ignored', reason: 'account_not_connected' });
      continue;
    }

    try {
      const outcome =
        event.kind === 'comment'
          ? await processCommentEvent(event, account, { payload, eventRowId })
          : await processMessageEvent(event, account);
      results.push({ key: event.eventKey, ...outcome });
    } catch (error) {
      console.error('[webhook] processing error:', error.name, error.message);
      await markEvent(eventRowId, 'failed', { error: error.message });
      results.push({ key: event.eventKey, status: 'failed' });
    }
  }

  return { results };
}
