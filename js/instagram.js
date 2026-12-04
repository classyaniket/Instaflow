/**
 * Instagram domain layer for the UI.
 * Wraps the API client and the RLS-protected reads so pages stay declarative.
 */

import { api } from './api-client.js';
import { db } from './supabase.js';
import { currentUser } from './auth.js';

export const MATCHING_RULES = [
  {
    value: 'any',
    title: 'Any keyword',
    hint: 'Reply when the comment contains at least one keyword (recommended).',
  },
  {
    value: 'case_insensitive',
    title: 'Exact, case-insensitive',
    hint: 'The whole comment must equal a keyword, ignoring letter case.',
  },
  {
    value: 'exact',
    title: 'Exact, case-sensitive',
    hint: 'The whole comment must match a keyword exactly, including case.',
  },
  {
    value: 'all',
    title: 'All keywords',
    hint: 'Reply only when one comment contains every keyword.',
  },
];

export function ruleLabel(value) {
  return MATCHING_RULES.find((rule) => rule.value === value)?.title || value;
}

export async function getAccount() {
  return api.getAccount();
}

export async function connectInstagram() {
  const { authorizeUrl } = await api.connectInstagram();
  window.location.assign(authorizeUrl);
}

export async function disconnectInstagram() {
  return api.disconnectInstagram();
}

export async function getMedia(params) {
  return api.getMedia(params);
}

export async function getComments(mediaId, params) {
  return api.getComments(mediaId, params);
}

export async function sendPrivateReply(commentId, text) {
  return api.createPrivateReply(commentId, text);
}

export async function sendMessage(conversationId, text) {
  return api.sendMessage(conversationId, text);
}

/* -------------------- RLS-protected reads (browser) ---------------------- */

export async function listAutomations(params = {}) {
  return api.listAutomations(params);
}

export async function getAutomation(id) {
  const user = currentUser();
  if (!user) return null;
  return db.selectOne('automations', { id: `eq.${id}`, user_id: `eq.${user.id}`, select: '*' });
}

export async function getAutomationLogs(automationId, { limit = 20 } = {}) {
  const user = currentUser();
  if (!user) return [];
  const rows = await db.select('automation_logs', {
    automation_id: `eq.${automationId}`,
    user_id: `eq.${user.id}`,
    select: 'id,status,commenter_username,comment_text,error_message,created_at,processed_at',
    order: 'created_at.desc',
    limit,
  });
  return Array.isArray(rows) ? rows : [];
}

export async function getRecentActivity({ limit = 8 } = {}) {
  const user = currentUser();
  if (!user) return [];
  const rows = await db.select('automation_logs', {
    user_id: `eq.${user.id}`,
    select: 'id,status,commenter_username,comment_text,error_message,created_at,automation_id',
    order: 'created_at.desc',
    limit,
  });
  return Array.isArray(rows) ? rows : [];
}

export async function getConversations({ search = '', limit = 30 } = {}) {
  const user = currentUser();
  if (!user) return [];
  const params = {
    user_id: `eq.${user.id}`,
    select: '*',
    order: 'last_message_at.desc.nullslast',
    limit,
  };
  if (search) params.participant_username = `ilike.*${search.replace(/[%,()]/g, '')}*`;
  const rows = await db.select('conversations', params);
  return Array.isArray(rows) ? rows : [];
}

export async function getConversation(id) {
  const user = currentUser();
  if (!user) return null;
  return db.selectOne('conversations', { id: `eq.${id}`, user_id: `eq.${user.id}`, select: '*' });
}

export async function getMessages(conversationId, { limit = 60 } = {}) {
  const user = currentUser();
  if (!user) return [];
  const rows = await db.select('messages', {
    conversation_id: `eq.${conversationId}`,
    user_id: `eq.${user.id}`,
    select: 'id,direction,text,ig_message_id,sent_at,is_private_reply',
    order: 'sent_at.asc',
    limit,
  });
  return Array.isArray(rows) ? rows : [];
}

export async function markConversationRead(conversationId) {
  const user = currentUser();
  if (!user) return;
  await db.update(
    'conversations',
    { id: `eq.${conversationId}`, user_id: `eq.${user.id}` },
    { unread_count: 0, updated_at: new Date().toISOString() }
  );
}

export async function getAnalytics(range) {
  return api.analyticsOverview(range);
}
