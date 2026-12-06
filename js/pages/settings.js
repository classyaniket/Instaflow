/**
 * Settings. Every control here performs a real, server-verified action:
 * profile updates, password reset email, theme, Instagram connection,
 * notification preferences, automation defaults, data export.
 */

import { api } from '../api-client.js';
import { getAccountConnection, setState } from '../state.js';
import {
  currentUser,
  getProfile,
  loadProfile,
  updateProfile,
  sendPasswordReset,
  changeEmail,
} from '../auth.js';
import { connectInstagram, disconnectInstagram, MATCHING_RULES } from '../instagram.js';
import { setTheme, getTheme } from '../theme.js';
import { db } from '../supabase.js';
import { esc, formatDate, downloadJson, icon } from '../utilities.js';
import { setButtonLoading } from '../components/loading.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';
import { APP_VERSION, graphApiVersionLabel } from '../config.js';

const SECTIONS = [
  { id: 'profile', label: 'Profile' },
  { id: 'security', label: 'Security' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'automation', label: 'Automation defaults' },
  { id: 'privacy', label: 'Privacy & data' },
  { id: 'about', label: 'About' },
];

function prefs(profile) {
  return {
    notification: {
      automation_sent: true,
      automation_failed: true,
      token_expiry: true,
      ...(profile?.notification_prefs || {}),
    },
    automation: {
      default_matching_rule: 'any',
      default_resource_url: '',
      ...(profile?.automation_prefs || {}),
    },
  };
}

export default async function renderSettings({ root, query = {} }) {
  if (query.instagram === 'error') {
    const messages = {
      no_instagram_account: 'No Instagram account was shared. Reconnect and select one professional account in Meta.',
      multiple_instagram_accounts: 'InstaFlow supports one account at a time. Reconnect and share exactly one Instagram account.',
      invalid_state: 'The connection attempt expired or was invalid. Please try again.',
      access_denied: 'Instagram connection was cancelled or denied.',
    };
    toastError(messages[query.reason] || 'Could not connect Instagram. Check your Meta configuration and try again.');
    window.history.replaceState(null, '', '/settings');
  } else if (query.instagram === 'connected') {
    toastSuccess('Instagram connected.');
    window.history.replaceState(null, '', '/settings');
  }
  const profile = getProfile();
  let connection = getAccountConnection();
  const preferences = prefs(profile);

  root.innerHTML = `<div class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Settings</h1>
        <p class="page-description">Account, security, appearance and Instagram connection.</p>
      </div>
    </div>
    <div class="settings-layout">
      <nav class="settings-nav" aria-label="Settings sections">
        ${SECTIONS.map(
          (section, index) =>
            `<a href="#${section.id}" class="${index === 0 ? 'is-active' : ''}" data-section-link="${section.id}">${esc(
              section.label
            )}</a>`
        ).join('')}
      </nav>

      <div class="stack-lg">
        <!-- Profile -->
        <section class="card settings-section" id="profile">
          <div class="card-header"><h2 class="card-title">Profile</h2></div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Display name</div>
              <div class="settings-row-sub">Shown inside InstaFlow; not published to Instagram.</div>
            </div>
            <div class="settings-row-control">
              <input class="input" id="full-name" style="min-width:220px" maxlength="120"
                value="${esc(profile?.full_name || '')}" placeholder="Your name" aria-label="Display name">
              <button class="btn btn-secondary btn-sm" type="button" data-save-profile>Save</button>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Email address</div>
              <div class="settings-row-sub">${esc(currentUser()?.email || '—')} · changing it sends a confirmation link to the new address.</div>
            </div>
            <div class="settings-row-control">
              <input class="input" id="new-email" type="email" style="min-width:220px" placeholder="new@example.com" aria-label="New email address">
              <button class="btn btn-secondary btn-sm" type="button" data-save-email>Update email</button>
            </div>
          </div>
        </section>

        <!-- Security -->
        <section class="card settings-section" id="security">
          <div class="card-header"><h2 class="card-title">Security</h2></div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Password</div>
              <div class="settings-row-sub">We send a secure password-reset link from Supabase Auth. InstaFlow never stores your password.</div>
            </div>
            <div class="settings-row-control">
              <button class="btn btn-secondary btn-sm" type="button" data-send-reset>Send password reset email</button>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Instagram access token</div>
              <div class="settings-row-sub">Stored encrypted with AES-256-GCM (server-side key) and never sent to the browser.</div>
            </div>
            <div class="settings-row-control"><span class="badge">Encrypted at rest</span></div>
          </div>
        </section>

        <!-- Appearance -->
        <section class="card settings-section" id="appearance">
          <div class="card-header"><h2 class="card-title">Appearance</h2></div>
          <div class="settings-row" style="align-items:flex-start">
            <div class="settings-row-main">
              <div class="settings-row-title">Theme</div>
              <div class="settings-row-sub">Light is the default. System follows your device setting.</div>
            </div>
            <div class="settings-row-control" style="min-width:280px">
              <div class="theme-options" role="group" aria-label="Theme">
                ${['light', 'dark', 'system']
                  .map(
                    (mode) => `<button class="theme-option" type="button" data-theme-option="${mode}"
                      aria-pressed="${getTheme() === mode}">
                      <span class="theme-swatch ${mode}"></span>${mode[0].toUpperCase() + mode.slice(1)}</button>`
                  )
                  .join('')}
              </div>
            </div>
          </div>
        </section>

        <!-- Instagram -->
        <section class="card settings-section" id="instagram">
          <div class="card-header"><h2 class="card-title">Instagram connection</h2></div>
          ${
            connection?.needsReconnect
              ? `<div class="card-body" style="padding-bottom:0">
                  <div class="alert alert-warning">
                    <span>${icon('alert', { size: 18 })}</span>
                    <div><div class="alert-title">Reconnect needed${
                      connection.expiredUsername ? ` for @${esc(connection.expiredUsername)}` : ''
                    }</div>
                    <div>${esc(
                      connection.lastError || 'Instagram rejected the stored token. Reconnect to resume automations.'
                    )}</div></div>
                  </div>
                </div>`
              : ''
          }
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">${
                connection?.connected ? `@${esc(connection.account.username || 'connected')}` : 'Not connected'
              }</div>
              <div class="settings-row-sub">${
                connection?.connected
                  ? `Connected ${esc(formatDate(connection.account.connectedAt))} · ${connection.account.tokenExpiresAt
                      ? `token expires ${esc(formatDate(connection.account.tokenExpiresAt))}`
                      : 'no scheduled token expiry'}`
                  : 'Connect an Instagram professional account (Business or Creator) to enable automations.'
              }</div>
            </div>
            <div class="settings-row-control">
              ${
                connection?.connected
                  ? `<button class="btn btn-secondary btn-sm" type="button" data-reconnect>Reconnect</button>
                     <button class="btn btn-danger-soft btn-sm" type="button" data-disconnect>Disconnect</button>`
                  : `<button class="btn btn-primary btn-sm" type="button" data-connect>Connect Instagram</button>`
              }
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Graph API version</div>
              <div class="settings-row-sub">Set by <code>META_GRAPH_API_VERSION</code> on the server (currently <strong>${esc(
                graphApiVersionLabel()
              )}</strong>).</div>
            </div>
            <div class="settings-row-control"><span class="badge">${esc(graphApiVersionLabel())}</span></div>
          </div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Webhook delivery</div>
              <div class="settings-row-sub">${
                connection?.connected
                  ? connection.account?.webhookSubscribed
                    ? `Enabled for comment and message events${
                        connection.account.webhookSubscribedAt
                          ? ` since ${esc(formatDate(connection.account.webhookSubscribedAt))}`
                          : ''
                      }.`
                    : `Not enabled yet${
                        connection.account?.webhookLastError ? `: ${esc(connection.account.webhookLastError)}` : ''
                      }. Instagram will not deliver comment events until this succeeds.`
                  : 'Connect Instagram first.'
              }</div>
            </div>
            <div class="settings-row-control">
              ${
                connection?.connected
                  ? connection.account?.webhookSubscribed
                    ? '<span class="badge badge-success badge-dot">Enabled</span>'
                    : '<span class="badge badge-warning">Pending</span>'
                  : ''
              }
              ${
                connection?.connected
                  ? `<button class="btn btn-secondary btn-sm" type="button" data-subscribe-webhooks>
                      ${connection.account?.webhookSubscribed ? 'Check subscription' : 'Enable webhook delivery'}
                    </button>`
                  : ''
              }
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Permissions</div>
              <div class="settings-row-sub">${
                connection?.connected
                  ? (connection.account.missingScopes || []).length
                    ? `Missing: ${esc(connection.account.missingScopes.join(', '))}`
                    : 'All permissions granted: basic profile, comments, messaging.'
                  : 'Requested on connect: instagram_business_basic, instagram_business_manage_comments, instagram_business_manage_messages.'
              }</div>
            </div>
          </div>
        </section>

        <!-- Notifications -->
        <section class="card settings-section" id="notifications">
          <div class="card-header"><h2 class="card-title">In-app notifications</h2></div>
          ${[
            ['automation_sent', 'Private reply sent', 'Notify me when a private reply is delivered.'],
            ['automation_failed', 'Private reply failed', 'Notify me when Instagram rejects a reply.'],
            ['token_expiry', 'Connection alerts', 'Token expiry, permission and connection problems.'],
          ]
            .map(
              ([key, title, sub]) => `<div class="settings-row">
                <div class="settings-row-main">
                  <div class="settings-row-title">${esc(title)}</div>
                  <div class="settings-row-sub">${esc(sub)}</div>
                </div>
                <div class="settings-row-control">
                  <label class="switch">
                    <input type="checkbox" data-notification-pref="${key}"
                      ${preferences.notification[key] ? 'checked' : ''} aria-label="${esc(title)}">
                    <span class="switch-track"></span>
                  </label>
                </div>
              </div>`
            )
            .join('')}
          <div class="card-footer"><p class="helper-text">These preferences filter what the Notifications page shows. InstaFlow does not send marketing email.</p></div>
        </section>

        <!-- Automation defaults -->
        <section class="card settings-section" id="automation">
          <div class="card-header"><h2 class="card-title">Automation defaults</h2></div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Default matching rule</div>
              <div class="settings-row-sub">Pre-selected when you create a new automation.</div>
            </div>
            <div class="settings-row-control">
              <select class="select" id="default-rule" style="min-width:220px" aria-label="Default matching rule">
                ${MATCHING_RULES.map(
                  (rule) =>
                    `<option value="${rule.value}" ${
                      preferences.automation.default_matching_rule === rule.value ? 'selected' : ''
                    }>${esc(rule.title)}</option>`
                ).join('')}
              </select>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Default resource link</div>
              <div class="settings-row-sub">Optional https:// link appended to new private replies.</div>
            </div>
            <div class="settings-row-control">
              <input class="input" id="default-resource" type="url" style="min-width:240px"
                placeholder="https://example.com/guide" value="${esc(preferences.automation.default_resource_url || '')}"
                aria-label="Default resource link">
            </div>
          </div>
          <div class="card-footer"><button class="btn btn-secondary btn-sm" type="button" data-save-automation-prefs>Save defaults</button></div>
        </section>

        <!-- Privacy -->
        <section class="card settings-section" id="privacy">
          <div class="card-header"><h2 class="card-title">Privacy &amp; data</h2></div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Export my data</div>
              <div class="settings-row-sub">Downloads your automations, execution history, notifications and conversations as JSON.</div>
            </div>
            <div class="settings-row-control">
              <button class="btn btn-secondary btn-sm" type="button" data-export>Export JSON</button>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Disconnect and delete credentials</div>
              <div class="settings-row-sub">Removes the encrypted Instagram token and pauses automations. Read the <a class="link" href="/privacy-policy">privacy policy</a>.</div>
            </div>
            <div class="settings-row-control">
              <button class="btn btn-danger-soft btn-sm" type="button" data-disconnect>Disconnect Instagram</button>
            </div>
          </div>
        </section>

        <!-- About -->
        <section class="card settings-section" id="about">
          <div class="card-header"><h2 class="card-title">About InstaFlow</h2></div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Version</div>
              <div class="settings-row-sub">InstaFlow ${esc(APP_VERSION)} · Instagram API with Instagram Login · Graph ${esc(
                graphApiVersionLabel()
              )}</div>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row-main">
              <div class="settings-row-title">Legal &amp; help</div>
              <div class="settings-row-sub">
                <a class="link" href="/terms-of-service">Terms of service</a> ·
                <a class="link" href="/privacy-policy">Privacy policy</a>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>`;

  /* ------------------------------ handlers ------------------------------- */

  root.querySelectorAll('[data-section-link]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      const target = root.querySelector(`#${CSS.escape(link.dataset.sectionLink)}`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      root.querySelectorAll('[data-section-link]').forEach((node) => node.classList.toggle('is-active', node === link));
    });
  });

  root.querySelector('[data-save-profile]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const value = root.querySelector('#full-name').value.trim();
    setButtonLoading(button, true);
    try {
      await updateProfile({ full_name: value.slice(0, 120) });
      toastSuccess('Profile updated.');
    } catch (error) {
      toastError(error.message);
    } finally {
      setButtonLoading(button, false);
    }
  });

  root.querySelector('[data-save-email]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const email = root.querySelector('#new-email').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      toastError('Enter a valid email address.');
      return;
    }
    setButtonLoading(button, true);
    try {
      const result = await changeEmail(email);
      toastSuccess(result.message);
      root.querySelector('#new-email').value = '';
    } catch (error) {
      toastError(error.message);
    } finally {
      setButtonLoading(button, false);
    }
  });

  root.querySelector('[data-send-reset]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    setButtonLoading(button, true);
    try {
      await sendPasswordReset(currentUser().email);
      toastSuccess('Password reset email sent. Check your inbox.');
    } catch (error) {
      toastError(error.message);
    } finally {
      setButtonLoading(button, false);
    }
  });

  root.querySelectorAll('[data-theme-option]').forEach((button) => {
    button.addEventListener('click', async () => {
      const mode = button.dataset.themeOption;
      setTheme(mode);
      root.querySelectorAll('[data-theme-option]').forEach((node) => {
        node.setAttribute('aria-pressed', String(node === button));
      });
      try {
        await updateProfile({ theme: mode });
      } catch {
        /* theme still applies locally; persistence is best-effort */
      }
      toastSuccess(`Theme set to ${mode}.`);
    });
  });

  root.querySelector('[data-subscribe-webhooks]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const alreadySubscribed = Boolean(connection?.account?.webhookSubscribed);
    setButtonLoading(button, true);

    try {
      if (alreadySubscribed) {
        // Read-only diagnostic: show what Meta actually has on file.
        const state = await api.getWebhookSubscription();
        toastSuccess(
          state.complete
            ? `Meta confirms: ${state.fields.join(', ')}.`
            : `Meta has: ${state.fields.join(', ') || 'nothing'}. Choose “Enable webhook delivery” to fix it.`
        );
        setButtonLoading(button, false);
        return;
      }

      const result = await api.subscribeWebhooks();
      toastSuccess(result.message || 'Webhook delivery enabled.');

      // Update the row in place so the user keeps their scroll position.
      const row = button.closest('.settings-row');
      const subtitle = row?.querySelector('.settings-row-sub');
      const control = row?.querySelector('.settings-row-control');
      if (subtitle) {
        subtitle.textContent = `Enabled for comment and message events${
          result.fields?.length ? ` (${result.fields.join(', ')})` : ''
        }.`;
      }
      if (control) {
        control.querySelector('.badge')?.remove();
        const badge = document.createElement('span');
        badge.className = 'badge badge-success badge-dot';
        badge.textContent = 'Enabled';
        control.prepend(badge);
      }
      button.textContent = 'Check subscription';

      await refreshConnection().catch(() => null);
    } catch (error) {
      toastError(error.message);
    } finally {
      setButtonLoading(button, false);
    }
  });

  async function refreshConnection() {
    connection = await api.getAccount();
    setState({ accountConnection: connection, account: connection.connected ? connection.account : null });
  }

  root.querySelectorAll('[data-connect],[data-reconnect]').forEach((button) => {
    button.addEventListener('click', async () => {
      setButtonLoading(button, true);
      try {
        await connectInstagram();
      } catch (error) {
        setButtonLoading(button, false);
        toastError(error.message);
      }
    });
  });

  root.querySelectorAll('[data-disconnect]').forEach((button) => {
    button.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Disconnect Instagram?',
        message:
          'Stored credentials are deleted and active automations are paused. To revoke InstaFlow entirely, also remove it from Meta Business Settings → Connected apps (Unified Login), or Instagram → Settings → Apps and websites (Instagram Login).',
        confirmText: 'Disconnect',
      });
      if (!confirmed) return;
      setButtonLoading(button, true);
      try {
        await disconnectInstagram();
        toastSuccess('Instagram disconnected.');
        await refreshConnection();
        window.location.reload();
      } catch (error) {
        toastError(error.message);
        setButtonLoading(button, false);
      }
    });
  });

  root.querySelectorAll('[data-notification-pref]').forEach((input) => {
    input.addEventListener('change', async () => {
      const next = {
        ...preferences.notification,
        [input.dataset.notificationPref]: input.checked,
      };
      input.disabled = true;
      try {
        await updateProfile({ notification_prefs: next });
        preferences.notification = next;
        toastSuccess('Notification preference saved.');
      } catch (error) {
        input.checked = !input.checked;
        toastError(error.message);
      } finally {
        input.disabled = false;
      }
    });
  });

  root.querySelector('[data-save-automation-prefs]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const rule = root.querySelector('#default-rule').value;
    const resource = root.querySelector('#default-resource').value.trim();
    if (resource && !/^https:\/\/[^\s]+$/i.test(resource)) {
      toastError('Default resource link must be a full https:// URL.');
      return;
    }
    setButtonLoading(button, true);
    try {
      await updateProfile({
        automation_prefs: { default_matching_rule: rule, default_resource_url: resource || null },
      });
      toastSuccess('Automation defaults saved.');
    } catch (error) {
      toastError(error.message);
    } finally {
      setButtonLoading(button, false);
    }
  });

  root.querySelector('[data-export]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const user = currentUser();
    setButtonLoading(button, true);
    try {
      const [automations, logs, notifications, conversations, messages] = await Promise.all([
        db.select('automations', { user_id: `eq.${user.id}`, select: '*' }),
        db.select('automation_logs', { user_id: `eq.${user.id}`, select: '*' }),
        db.select('notifications', { user_id: `eq.${user.id}`, select: '*' }),
        db.select('conversations', { user_id: `eq.${user.id}`, select: '*' }),
        db.select('messages', { user_id: `eq.${user.id}`, select: '*' }),
      ]);
      downloadJson(`instaflow-export-${new Date().toISOString().slice(0, 10)}.json`, {
        exportedAt: new Date().toISOString(),
        account: user?.email,
        automations,
        automation_logs: logs,
        notifications,
        conversations,
        messages,
      });
      toastSuccess('Export downloaded.');
    } catch (error) {
      toastError(error.message);
    } finally {
      setButtonLoading(button, false);
    }
  });

  // Re-read the profile so later navigation sees saved preferences.
  await loadProfile(true).catch(() => null);
}
