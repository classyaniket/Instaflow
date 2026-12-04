/** Home dashboard: real connection state, real activity, real zeros. */

import { api } from '../api-client.js';
import { getConnectedAccount } from '../state.js';
import { listNotifications } from '../notifications.js';
import { listAutomations, getRecentActivity, connectInstagram } from '../instagram.js';
import { esc, icon, formatNumber, relativeTime } from '../utilities.js';
import { skeletonCards, skeletonRows } from '../components/loading.js';
import { toastError } from '../components/toast.js';

const RANGE_LABELS = { '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days' };

function statCard({ label, value, iconName, tone = '', hint = '' }) {
  return `<div class="card stat-card">
    <div class="row-between">
      <span class="stat-icon ${tone}">${icon(iconName, { size: 18 })}</span>
      ${hint ? `<span class="text-xs text-muted">${esc(hint)}</span>` : ''}
    </div>
    <div class="metric-value">${value}</div>
    <div class="text-xs text-muted">${esc(label)}</div>
  </div>`;
}

function welcomeBlock(account) {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const connected = account?.username;
  return `<section class="welcome">
    <div class="avatar avatar-lg">${
      account?.profilePictureUrl
        ? `<img src="${esc(account.profilePictureUrl)}" alt="" referrerpolicy="no-referrer" loading="lazy">`
        : icon('instagram', { size: 26 })
    }</div>
    <div>
      <h1 class="page-title">${greeting}${connected ? `, @${esc(connected)}` : ''}</h1>
      <p>${connected ? 'Here is how your comment automations performed.' : 'Connect an Instagram professional account to start automating private replies.'}</p>
    </div>
    <div class="welcome-actions">
      <a class="btn btn-primary" href="/automations/new" data-link>${icon('plus', { size: 16 })} New automation</a>
      ${
        connected
          ? `<a class="btn btn-secondary" href="/reels" data-link>${icon('film', { size: 16 })} Browse reels</a>`
          : '<button class="btn btn-secondary" type="button" data-connect>Connect Instagram</button>'
      }
    </div>
  </section>`;
}

function setupChecklist(account) {
  const steps = [
    {
      done: Boolean(account?.username),
      title: 'Connect your Instagram professional account',
      body: 'Authorize InstaFlow with the official Instagram login. We never ask for your password.',
      action: account?.username
        ? ''
        : '<button class="btn btn-primary btn-sm" type="button" data-connect>Connect Instagram</button>',
    },
    {
      done: false,
      title: 'Create an automation',
      body: 'Pick a reel, choose comment keywords and write the private reply you want to send.',
      action: '<a class="btn btn-secondary btn-sm" href="/automations/new" data-link>Create automation</a>',
    },
    {
      done: false,
      title: 'Turn it on and test',
      body: 'Activate the automation, then comment your keyword from another account to verify the flow.',
      action: '<a class="btn btn-secondary btn-sm" href="/automations" data-link>Open automations</a>',
    },
  ];
  return `<div class="card">
    <div class="card-header"><h2 class="card-title">Get started</h2></div>
    <div class="card-body">
      <div class="setup-checklist">
        ${steps
          .map(
            (step, index) => `<div class="setup-step ${step.done ? 'is-done' : ''}">
            <span class="setup-step-index">${step.done ? icon('check', { size: 12 }) : index + 1}</span>
            <div style="flex:1">
              <div class="setup-step-title">${esc(step.title)}</div>
              <div class="text-xs text-muted">${esc(step.body)}</div>
            </div>
            ${step.action}
          </div>`
          )
          .join('')}
      </div>
    </div>
  </div>`;
}

function quickActions() {
  return `<div class="card">
    <div class="card-header"><h2 class="card-title">Quick actions</h2></div>
    <div class="card-body">
      <div class="quick-actions">
        <a class="quick-action" href="/automations/new" data-link>
          ${icon('plus', { size: 18 })}
          <span class="quick-action-title">New automation</span>
          <span class="quick-action-sub">Comment keywords to private reply</span>
        </a>
        <a class="quick-action" href="/inbox" data-link>
          ${icon('message', { size: 18 })}
          <span class="quick-action-title">Open inbox</span>
          <span class="quick-action-sub">Reply within the 24h window</span>
        </a>
        <a class="quick-action" href="/reels" data-link>
          ${icon('film', { size: 18 })}
          <span class="quick-action-title">Review reels</span>
          <span class="quick-action-sub">Media and comments</span>
        </a>
        <a class="quick-action" href="/analytics" data-link>
          ${icon('chart', { size: 18 })}
          <span class="quick-action-title">Analytics</span>
          <span class="quick-action-sub">Recorded automation activity</span>
        </a>
      </div>
    </div>
  </div>`;
}

export default async function renderHome({ root }) {
  const account = getConnectedAccount();
  let range = '30d';

  root.innerHTML = `<div class="page">
    ${welcomeBlock(account)}
    <div id="home-alert"></div>
    <div id="home-stats">${skeletonCards(4, 116)}</div>
    ${account ? '' : setupChecklist(account)}
    <div class="two-column">
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Recent activity</h2>
          <a class="btn btn-ghost btn-sm" href="/automations" data-link>View all</a>
        </div>
        <div id="home-activity">${skeletonRows(3)}</div>
      </div>
      <div class="stack-lg">
        ${quickActions()}
        <div class="card">
          <div class="card-header"><h2 class="card-title">Notifications</h2>
            <a class="btn btn-ghost btn-sm" href="/notifications" data-link>Open</a></div>
          <div id="home-notifications">${skeletonRows(2)}</div>
        </div>
      </div>
    </div>
  </div>`;

  root.querySelectorAll('[data-connect]').forEach((button) => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await connectInstagram();
      } catch (error) {
        button.disabled = false;
        toastError(error.message);
      }
    });
  });

  const statsHost = root.querySelector('#home-stats');
  const alertHost = root.querySelector('#home-alert');

  async function loadStats() {
    statsHost.innerHTML = skeletonCards(4, 116);
    try {
      const [overview, automationSummary] = await Promise.all([
        api.analyticsOverview(range),
        listAutomations({ limit: 1 }),
      ]);

      const totals = overview.totals;
      const delta = (current, previous) => {
        if (previous === null || previous === undefined) return '';
        if (previous === 0) return current > 0 ? '<span class="metric-delta up">new</span>' : '';
        const change = Math.round(((current - previous) / previous) * 100);
        if (change === 0) return '<span class="metric-delta flat">no change</span>';
        return `<span class="metric-delta ${change > 0 ? 'up' : 'down'}">${change > 0 ? '+' : ''}${change}%</span>`;
      };

      statsHost.innerHTML = `<div class="stack">
        <div class="row-between">
          <h2 class="section-title">Performance</h2>
          <div class="range-switch" role="group" aria-label="Date range">
            ${Object.entries(RANGE_LABELS)
              .map(
                ([key, label]) =>
                  `<button type="button" data-range="${key}" aria-pressed="${key === range}">${esc(label)}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="grid grid-4">
          ${statCard({
            label: 'Comments processed',
            value: formatNumber(totals.commentsProcessed),
            iconName: 'message',
            hint: RANGE_LABELS[range],
          })}
          ${statCard({
            label: 'Private replies sent',
            value: formatNumber(totals.repliesSent),
            iconName: 'check',
            tone: 'success',
            hint: delta(totals.repliesSent, overview.previous?.repliesSent) || '',
          })}
          ${statCard({
            label: 'Failed replies',
            value: formatNumber(totals.failed),
            iconName: 'alert',
            tone: 'danger',
            hint: delta(totals.failed, overview.previous?.failed) || '',
          })}
          ${statCard({
            label: 'Active automations',
            value: formatNumber(totals.activeAutomations),
            iconName: 'zap',
            tone: 'warning',
            hint: `${formatNumber(automationSummary.summary.total)} total`,
          })}
        </div>
      </div>`;

      statsHost.querySelectorAll('[data-range]').forEach((button) => {
        button.addEventListener('click', () => {
          range = button.dataset.range;
          loadStats();
        });
      });
    } catch (error) {
      statsHost.innerHTML = `<div class="alert alert-danger"><div><div class="alert-title">Could not load metrics</div>
        <div>${esc(error.message)}</div></div></div>`;
    }
  }

  async function loadActivity() {
    const host = root.querySelector('#home-activity');
    try {
      const logs = await getRecentActivity({ limit: 8 });
      if (!logs.length) {
        host.innerHTML = `<div class="empty-state">
          <div class="empty-state-icon">${icon('zap', { size: 20 })}</div>
          <h3>No activity yet</h3>
          <p>Private replies appear here once a comment matches an active automation.</p>
          <a class="btn btn-secondary btn-sm" href="/automations/new" data-link>Create automation</a>
        </div>`;
        return;
      }
      host.innerHTML = `<div class="activity-list">${logs
        .map((log) => {
          const tone = log.status === 'sent' ? 'sent' : log.status === 'failed' ? 'failed' : '';
          return `<div class="activity-item">
            <span class="activity-icon ${tone}">${icon(
              log.status === 'sent' ? 'check' : log.status === 'failed' ? 'x' : 'clock',
              { size: 16 }
            )}</span>
            <div class="activity-main">
              <div class="activity-title">${esc(
                log.commenter_username ? `@${log.commenter_username}` : 'Commenter'
              )} · ${esc(log.status)}</div>
              <div class="activity-sub truncate">${esc(log.comment_text || log.error_message || '—')}</div>
            </div>
            <div class="activity-time">${esc(relativeTime(log.created_at))}</div>
          </div>`;
        })
        .join('')}</div>`;
    } catch (error) {
      host.innerHTML = `<div class="card-body text-sm text-muted">${esc(error.message)}</div>`;
    }
  }

  async function loadNotifications() {
    const host = root.querySelector('#home-notifications');
    try {
      const { items } = await listNotifications({ limit: 4 });
      if (!items.length) {
        host.innerHTML = `<div class="card-body text-sm text-muted">No notifications yet.</div>`;
        return;
      }
      host.innerHTML = `<div>${items
        .map(
          (item) => `<div class="activity-item">
          <span class="activity-icon ${item.severity === 'success' ? 'sent' : item.severity === 'error' ? 'failed' : ''}">${icon(
            item.severity === 'error' ? 'alert' : item.severity === 'success' ? 'check' : 'info',
            { size: 15 }
          )}</span>
          <div class="activity-main">
            <div class="activity-title">${esc(item.title)}</div>
            <div class="activity-sub truncate">${esc(item.body || '')}</div>
          </div>
          <div class="activity-time">${esc(relativeTime(item.created_at))}</div>
        </div>`
        )
        .join('')}</div>`;
    } catch {
      host.innerHTML = `<div class="card-body text-sm text-muted">Notifications unavailable.</div>`;
    }
  }

  if (!account) {
    alertHost.innerHTML = `<div class="alert alert-warning">
      <span>${icon('alert', { size: 18 })}</span>
      <div><div class="alert-title">No Instagram account connected</div>
      <div>Comment automations need an Instagram professional account (Business or Creator). Connect one to begin.</div></div>
    </div>`;
    root.querySelector('#home-stats').innerHTML = skeletonCards(4, 116);
  }

  await Promise.all([loadStats(), loadActivity(), loadNotifications()]);

  // Keep the page honest after a manual reply from another tab.
  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      loadStats();
      loadActivity();
    }
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => document.removeEventListener('visibilitychange', onVisible);
}
