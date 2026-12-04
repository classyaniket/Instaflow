/** Notification centre: real persisted events, mark-read and delete. */

import {
  listNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
} from '../notifications.js';
import { getProfile } from '../auth.js';
import { esc, icon, relativeTime, formatDateTime } from '../utilities.js';
import { skeletonRows, setButtonLoading } from '../components/loading.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { renderEmpty } from '../components/empty-state.js';

const PREF_BY_TYPE = {
  automation_sent: 'automation_sent',
  automation_failed: 'automation_failed',
  token_expiring: 'token_expiry',
  token_expired: 'token_expiry',
  permission_issue: 'token_expiry',
  connection_issue: 'token_expiry',
};

function allowedByPreferences(item, prefs) {
  const key = PREF_BY_TYPE[item.type];
  if (!key) return true;
  return prefs?.[key] !== false;
}

function notificationRow(item) {
  const severityClass = item.severity === 'success' ? 'success' : item.severity === 'error' ? 'error' : item.severity === 'warning' ? 'warning' : '';
  const iconName = item.severity === 'error' ? 'alert' : item.severity === 'success' ? 'check' : 'info';
  return `<div class="notification-item ${item.is_read ? '' : 'is-unread'}" data-notification="${esc(item.id)}">
    <span class="notification-icon ${severityClass}">${icon(iconName, { size: 16 })}</span>
    <div class="notification-body">
      <div class="notification-title">${esc(item.title)}</div>
      ${item.body ? `<div class="notification-text">${esc(item.body)}</div>` : ''}
      <div class="notification-time">${esc(relativeTime(item.created_at))} · ${esc(formatDateTime(item.created_at))}</div>
      ${item.link ? `<a class="link text-xs" href="${esc(item.link)}" data-link>Open</a>` : ''}
    </div>
    <div class="notification-actions">
      ${item.is_read ? '' : `<button class="icon-btn" type="button" data-mark="${esc(item.id)}"
        aria-label="Mark as read" title="Mark as read">${icon('check', { size: 16 })}</button>`}
      <button class="icon-btn" type="button" data-remove="${esc(item.id)}"
        aria-label="Delete notification" title="Delete">${icon('trash', { size: 16 })}</button>
    </div>
  </div>`;
}

export default async function renderNotifications({ root }) {
  root.innerHTML = `<div class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Notifications</h1>
        <p class="page-description">Automation results, token warnings and connection issues recorded by InstaFlow.</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-secondary" type="button" data-mark-all>Mark all read</button>
      </div>
    </div>
    <div class="card" id="notifications-card">
      <div id="notifications-host">${skeletonRows(4)}</div>
    </div>
  </div>`;

  const host = root.querySelector('#notifications-host');
  const prefs = getProfile()?.notification_prefs || {};

  async function load() {
    host.innerHTML = skeletonRows(4);
    try {
      const { items } = await listNotifications({ limit: 60 });
      const visible = items.filter((item) => allowedByPreferences(item, prefs));

      if (!visible.length) {
        renderEmpty(host, {
          iconName: 'bell',
          title: items.length ? 'No notifications match your preferences' : 'You are all caught up',
          description: items.length
            ? 'Adjust notification preferences in Settings to see them again.'
            : 'Notifications appear when a private reply succeeds or fails, or when your Instagram connection needs attention.',
          actionLabel: items.length ? 'Open settings' : '',
          actionHref: '/settings',
        });
        return;
      }

      host.innerHTML = `<div>${visible.map(notificationRow).join('')}</div>`;

      host.querySelectorAll('[data-mark]').forEach((button) => {
        button.addEventListener('click', async () => {
          setButtonLoading(button, true);
          try {
            await markNotificationRead(button.dataset.mark);
            await load();
          } catch (error) {
            toastError(error.message);
            setButtonLoading(button, false);
          }
        });
      });

      host.querySelectorAll('[data-remove]').forEach((button) => {
        button.addEventListener('click', async () => {
          setButtonLoading(button, true);
          try {
            await deleteNotification(button.dataset.remove);
            await load();
          } catch (error) {
            toastError(error.message);
            setButtonLoading(button, false);
          }
        });
      });
    } catch (error) {
      host.innerHTML = `<div class="card-body"><div class="alert alert-danger"><div>
        <div class="alert-title">Could not load notifications</div><div>${esc(error.message)}</div></div></div></div>`;
    }
  }

  root.querySelector('[data-mark-all]').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    setButtonLoading(button, true);
    try {
      await markAllNotificationsRead();
      toastSuccess('All notifications marked as read.');
      await load();
    } catch (error) {
      toastError(error.message);
    } finally {
      setButtonLoading(button, false);
    }
  });

  await load();
}
