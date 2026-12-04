/** Profile: the connected Instagram account, plus the InstaFlow account. */

import { api } from '../api-client.js';
import { getAccountConnection, setState } from '../state.js';
import { currentUser, getProfile, logout } from '../auth.js';
import { connectInstagram, disconnectInstagram, listAutomations } from '../instagram.js';
import { esc, icon, formatNumber, formatDate, relativeTime } from '../utilities.js';
import { skeletonCards, setButtonLoading } from '../components/loading.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';

export default async function renderProfile({ root }) {
  const user = currentUser();
  const profile = getProfile();
  let connection = getAccountConnection();

  root.innerHTML = `<div class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Profile</h1>
        <p class="page-description">Your InstaFlow account and the Instagram professional account it manages.</p>
      </div>
      <div class="page-actions">
        <a class="btn btn-secondary" href="/settings" data-link>${icon('settings', { size: 16 })} Settings</a>
      </div>
    </div>
    <div id="profile-host">${skeletonCards(3, 120)}</div>
  </div>`;

  const host = root.querySelector('#profile-host');

  async function load() {
    host.innerHTML = skeletonCards(3, 120);
    let summary = { total: 0, active: 0 };
    try {
      const result = await listAutomations({ limit: 1 });
      summary = { total: result.summary.total, active: result.summary.active };
    } catch {
      /* summary is non-critical */
    }

    const account = connection?.connected ? connection.account : null;

    host.innerHTML = `<div class="stack-lg">
      <section class="card profile-hero">
        <span class="avatar avatar-lg">${
          account?.profilePictureUrl
            ? `<img src="${esc(account.profilePictureUrl)}" alt="" referrerpolicy="no-referrer">`
            : esc((user?.email || 'IF').slice(0, 2).toUpperCase())
        }</span>
        <div class="profile-identity">
          <div class="profile-name">${esc(profile?.full_name || user?.email || 'InstaFlow user')}</div>
          <div class="profile-handle">${esc(user?.email || '')}</div>
          <div class="row" style="margin-top:6px;gap:6px;flex-wrap:wrap">
            <span class="badge ${account ? 'badge-success badge-dot' : connection?.needsReconnect ? 'badge-danger' : 'badge-warning'}">
              ${account ? 'Instagram connected' : connection?.needsReconnect ? 'Reconnect required' : 'Instagram not connected'}
            </span>
            ${account ? `<span class="badge">${esc(account.accountType || 'Professional')}</span>` : ''}
          </div>
        </div>
        <div class="profile-actions">
          ${
            account
              ? `<button class="btn btn-secondary" type="button" data-reconnect>${icon('refresh', { size: 15 })} Reconnect</button>
                 <button class="btn btn-danger-soft" type="button" data-disconnect>Disconnect</button>`
              : `<button class="btn btn-primary" type="button" data-connect>${icon('instagram', { size: 16 })} Connect Instagram</button>`
          }
        </div>
      </section>

      ${
        account
          ? `<div class="card card-pad">
              <div class="profile-stats">
                <div class="profile-stat">
                  <div class="profile-stat-value">${formatNumber(account.followersCount)}</div>
                  <div class="profile-stat-label">Instagram followers</div>
                </div>
                <div class="profile-stat">
                  <div class="profile-stat-value">${formatNumber(account.mediaCount)}</div>
                  <div class="profile-stat-label">Media on Instagram</div>
                </div>
                <div class="profile-stat">
                  <div class="profile-stat-value">${formatNumber(summary.total)}</div>
                  <div class="profile-stat-label">Automations (${formatNumber(summary.active)} active)</div>
                </div>
              </div>
            </div>`
          : ''
      }

      <div class="two-column">
        <div class="card">
          <div class="card-header"><h2 class="card-title">Instagram connection</h2></div>
          <div class="card-body">
            ${
              account
                ? `<div class="detail-list">
                    <div class="detail-item"><span class="detail-label">Username</span>
                      <span class="detail-value">@${esc(account.username || 'unknown')}</span></div>
                    <div class="detail-item"><span class="detail-label">Account type</span>
                      <span class="detail-value">${esc(account.accountType || 'Not reported')}</span></div>
                    <div class="detail-item"><span class="detail-label">Connected</span>
                      <span class="detail-value">${esc(formatDate(account.connectedAt))}</span></div>
                    <div class="detail-item"><span class="detail-label">Token expires</span>
                      <span class="detail-value">${esc(formatDate(account.tokenExpiresAt))}${
                        account.daysUntilExpiry !== null ? ` · ${account.daysUntilExpiry}d` : ''
                      }</span></div>
                    <div class="detail-item"><span class="detail-label">Last refreshed</span>
                      <span class="detail-value">${esc(relativeTime(account.lastRefreshedAt))}</span></div>
                    <div class="detail-item"><span class="detail-label">Permissions</span>
                      <span class="detail-value">${esc(
                        (account.missingScopes || []).length ? `Missing ${account.missingScopes.length}` : 'All granted'
                      )}</span></div>
                  </div>
                  ${
                    account.tokenExpiringSoon
                      ? `<div class="alert alert-warning" style="margin-top:var(--space-4)">
                          <div><div class="alert-title">Token expires soon</div>
                          <div>InstaFlow refreshes long-lived tokens automatically, but reconnect if automations stop.</div></div>
                        </div>`
                      : ''
                  }
                  ${
                    account.lastError
                      ? `<div class="alert alert-danger" style="margin-top:var(--space-4)">
                          <div><div class="alert-title">Last connection error</div><div>${esc(account.lastError)}</div></div></div>`
                      : ''
                  }`
                : ''
            }
            ${
              account
                ? ''
                : `<div class="empty-state" style="padding:var(--space-8)">
                    <div class="empty-state-icon">${icon('instagram', { size: 22 })}</div>
                    <h3>No Instagram account connected</h3>
                    <p>InstaFlow needs an Instagram professional account (Business or Creator) authorised through the official login flow.</p>
                    <button class="btn btn-primary btn-sm" type="button" data-connect>Connect Instagram</button>
                  </div>`
            }
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h2 class="card-title">InstaFlow account</h2></div>
          <div class="card-body stack">
            <div class="detail-item"><span class="detail-label">Email</span>
              <span class="detail-value">${esc(user?.email || '—')}</span></div>
            <div class="detail-item"><span class="detail-label">Name</span>
              <span class="detail-value">${esc(profile?.full_name || 'Not set')}</span></div>
            <div class="detail-item"><span class="detail-label">Theme</span>
              <span class="detail-value">${esc(profile?.theme || 'system')}</span></div>
            <div class="row" style="gap:var(--space-2);flex-wrap:wrap;margin-top:var(--space-2)">
              <a class="btn btn-secondary btn-sm" href="/settings" data-link>Edit account</a>
              <button class="btn btn-ghost btn-sm" type="button" data-signout>${icon('logout', { size: 15 })} Sign out</button>
            </div>
          </div>
        </div>
      </div>
    </div>`;

    host.querySelectorAll('[data-connect],[data-reconnect]').forEach((button) => {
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

    host.querySelector('[data-disconnect]')?.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Disconnect Instagram?',
        message:
          'Stored credentials are deleted and active automations are paused. Meta does not offer an Instagram Login token revocation endpoint, so also remove app access in Instagram → Settings → Apps and websites if you want to revoke it fully.',
        confirmText: 'Disconnect account',
      });
      if (!confirmed) return;
      const button = host.querySelector('[data-disconnect]');
      setButtonLoading(button, true);
      try {
        const result = await disconnectInstagram();
        toastSuccess(`Disconnected ${result.username ? `@${result.username}` : 'account'}.`);
        connection = await api.getAccount();
        setState({ accountConnection: connection, account: connection.connected ? connection.account : null });
        await load();
      } catch (error) {
        toastError(error.message);
        setButtonLoading(button, false);
      }
    });

    host.querySelector('[data-signout]')?.addEventListener('click', async () => {
      await logout();
      window.location.replace('/login.html');
    });
  }

  await load();
}
