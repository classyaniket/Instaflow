/** Server-side helper for writing real notification rows (never fake toasts). */

import { insert } from './supabase.js';

const SEVERITIES = new Set(['info', 'success', 'warning', 'error']);

export const NOTIFICATION_TYPES = Object.freeze({
  automationSent: 'automation_sent',
  automationFailed: 'automation_failed',
  tokenExpiring: 'token_expiring',
  tokenExpired: 'token_expired',
  permissionIssue: 'permission_issue',
  connectionIssue: 'connection_issue',
  accountConnected: 'account_connected',
  setupRequired: 'setup_required',
});

export async function createNotification(userId, { type, title, body = '', severity = 'info', link = null }, { onError } = {}) {
  if (!userId) return null;
  try {
    const [row] = await insert('notifications', {
      user_id: userId,
      type: String(type || 'info').slice(0, 48),
      title: String(title || '').slice(0, 160),
      body: String(body || '').slice(0, 600),
      severity: SEVERITIES.has(severity) ? severity : 'info',
      link: link ? String(link).slice(0, 300) : null,
    });
    return row || null;
  } catch (error) {
    // Notifications must never break the primary workflow. Callers may add
    // safe, contextual diagnostics without exposing the failure message.
    if (typeof onError === 'function') {
      try {
        onError(error);
      } catch {
        // A diagnostic callback must not turn a best-effort write into a failure.
      }
    } else {
      console.warn('[notifications] could not persist notification');
    }
    return null;
  }
}
