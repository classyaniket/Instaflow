/**
 * Notification centre: unread badge + persisted notification rows.
 * Notifications are created server-side when real events happen; nothing here
 * invents an event.
 */

import { db } from './supabase.js';
import { currentUser } from './auth.js';
import { getState, setState } from './state.js';

export async function refreshUnreadCount() {
  const user = currentUser();
  if (!user) return 0;
  try {
    const rows = await db.select('notifications', {
      user_id: `eq.${user.id}`,
      is_read: 'eq.false',
      select: 'id',
    });
    const count = Array.isArray(rows) ? rows.length : 0;
    setState({ unreadNotifications: count });
    document.dispatchEvent(new CustomEvent('notifications:unread', { detail: { count } }));
    return count;
  } catch (error) {
    console.warn('[notifications] unread count failed:', error.message);
    return getState().unreadNotifications || 0;
  }
}

export async function listNotifications({ limit = 40, offset = 0 } = {}) {
  const user = currentUser();
  if (!user) return { items: [], hasMore: false };
  const rows = await db.select('notifications', {
    user_id: `eq.${user.id}`,
    select: '*',
    order: 'created_at.desc',
    limit: limit + 1,
    offset,
  });
  const items = Array.isArray(rows) ? rows : [];
  return { items: items.slice(0, limit), hasMore: items.length > limit };
}

export async function markNotificationRead(id) {
  const user = currentUser();
  if (!user) return;
  await db.update('notifications', { id: `eq.${id}`, user_id: `eq.${user.id}` }, { is_read: true, read_at: new Date().toISOString() });
  await refreshUnreadCount();
}

export async function markAllNotificationsRead() {
  const user = currentUser();
  if (!user) return;
  await db.update(
    'notifications',
    { user_id: `eq.${user.id}`, is_read: 'eq.false' },
    { is_read: true, read_at: new Date().toISOString() }
  );
  await refreshUnreadCount();
}

export async function deleteNotification(id) {
  const user = currentUser();
  if (!user) return;
  await db.remove('notifications', { id: `eq.${id}`, user_id: `eq.${user.id}` });
  await refreshUnreadCount();
}
