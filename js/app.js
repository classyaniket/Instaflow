/**
 * InstaFlow application bootstrap.
 *
 * Responsibilities: load runtime config, verify configuration completeness,
 * restore the session, render the app shell, register routes and start the
 * router. Nothing here touches secrets: the browser only receives the Supabase
 * anon key and public configuration.
 */

import { loadConfig, isConfigured, getSetupStatus, APP_VERSION, graphApiVersionLabel } from './config.js';
import { bootstrapAuth, currentUser, getProfile, logout, requireAuth } from './auth.js';
import { initTheme, getTheme } from './theme.js';
import { renderSidebar, renderBottomNav, updateNavBadges } from './components/sidebar.js';
import { renderNavbar, bindShellChrome } from './components/navbar.js';
import { toastError, toastSuccess } from './components/toast.js';
import { confirmDialog } from './components/modal.js';
import { route, start, setNotFound, onAfterRender, currentPath } from './router.js';
import { refreshUnreadCount } from './notifications.js';
import { api } from './api-client.js';
import { getState, setState, getConnectedAccount } from './state.js';
import { esc, icon } from './utilities.js';

import renderHome from './pages/home.js';
import renderReels from './pages/reels.js';
import renderAutomations from './pages/automations.js';
import renderAutomationEditor, { renderAutomationDetail } from './pages/automation-editor.js';
import renderInbox from './pages/inbox.js';
import renderAnalytics from './pages/analytics.js';
import renderProfile from './pages/profile.js';
import renderNotifications from './pages/notifications.js';
import renderSearch from './pages/search.js';
import renderSettings from './pages/settings.js';

const ROUTE_TITLES = {
  '/home': 'Home',
  '/reels': 'Reels',
  '/automations': 'Automations',
  '/automations/new': 'New automation',
  '/automations/:id': 'Automation',
  '/automations/:id/edit': 'Edit automation',
  '/inbox': 'Inbox',
  '/analytics': 'Analytics',
  '/profile': 'Profile',
  '/notifications': 'Notifications',
  '/search': 'Search',
  '/settings': 'Settings',
};

let accountCache = null;

async function refreshChrome() {
  const shell = document.getElementById('app-shell');
  if (!shell) return;
  const user = currentUser();
  const account = getConnectedAccount();
  const unread = getState().unreadNotifications;
  renderSidebar(shell, { user, account, unread });
  renderNavbar(shell, { user, account, unread, title: ROUTE_TITLES[currentPath()] || 'InstaFlow' });
  renderBottomNav(shell, unread);
  bindShellChrome(shell, {
    onLogout: handleLogout,
    onNavToggle: () => {},
  });
}

async function handleLogout() {
  const confirmed = await confirmDialog({
    title: 'Sign out of InstaFlow?',
    message: 'Your Instagram connection stays intact. You can sign back in at any time.',
    confirmText: 'Sign out',
    danger: false,
  });
  if (!confirmed) return;
  await logout();
  window.location.replace('/login.html');
}

function setupGroupList(groups) {
  return groups
    .map(
      (group) => `
        <div class="setup-group">
          <div class="settings-row-title">${esc(group.label)}</div>
          <div class="text-mono text-sm">${esc(group.missing.join(', '))}</div>
        </div>`
    )
    .join('');
}

function renderSetupScreen() {
  const setup = getSetupStatus();
  const boot = document.getElementById('boot');
  if (boot) boot.remove();
  const shell = document.getElementById('app-shell');
  if (shell) shell.hidden = true;

  const legacyNotes = setup.legacy.length
    ? `<div class="alert alert-warning">
        <div>
          <div class="alert-title">Retired variable names</div>
          <div>The deployment still sets names InstaFlow no longer reads. Rename them in Vercel:</div>
          <ul class="setup-list">
            ${setup.legacy
              .map((entry) => `<li><code>${esc(entry.from)}</code> &rarr; <code>${esc(entry.to)}</code></li>`)
              .join('')}
          </ul>
        </div>
      </div>`
    : '';

  const invalidNotes = setup.invalid.length
    ? `<div class="alert alert-danger">
        <div>
          <div class="alert-title">Present but not accepted</div>
          <div class="text-mono">${esc(setup.invalid.join(', '))}</div>
          <div class="text-sm">These variables are set but fail validation (format, or a key pasted into the wrong slot). The API returns the exact reason in <code>details.invalid</code>.</div>
        </div>
      </div>`
    : '';

  const container = document.createElement('div');
  container.className = 'auth-main';
  container.innerHTML = `
    <div class="auth-card" style="width:min(640px,100%)">
      <div class="auth-card-header">
        <span class="badge badge-warning">Setup required</span>
        <h2 style="margin-top:var(--space-3)">InstaFlow is not configured yet</h2>
        <p>The deployment is running, but its environment variables are incomplete. This page never fakes an API — the application stays in a setup state until configuration is valid.</p>
      </div>

      ${
        setup.missing.length
          ? `<div class="alert alert-warning" style="margin-bottom:var(--space-4)">
              <div>
                <div class="alert-title">Missing variables</div>
                <div class="text-mono">${esc(setup.missing.join(', '))}</div>
              </div>
            </div>`
          : ''
      }
      ${legacyNotes}
      ${invalidNotes}

      <div class="stack">
        ${
          setup.groups.length
            ? `<div class="stack">${setupGroupList(setup.groups)}</div>`
            : ''
        }
        <p class="text-sm">Set the variables in <strong>Vercel → Project → Settings → Environment Variables</strong>, then <strong>redeploy</strong>. Environment values are snapshotted per deployment.</p>
        <p class="text-sm">
          <strong>Supabase:</strong> <code>SUPABASE_URL</code>, <code>SUPABASE_PUBLISHABLE_KEY</code> (browser-safe, RLS-protected),
          <code>SUPABASE_SECRET_KEY</code> (server only — never sent to the browser).
        </p>
        <p class="text-sm">
          <strong>Instagram:</strong> <code>META_APP_ID</code>, <code>META_APP_SECRET</code>, <code>META_REDIRECT_URI</code>
          are required for the "Connect Instagram" flow; <code>META_WEBHOOK_VERIFY_TOKEN</code> is additionally required for
          comment webhooks. Sign-up and sign-in themselves only need Supabase.
        </p>
        <p class="text-sm">Full reference: <code>docs/environment-variables.md</code>.</p>
      </div>
      <div class="auth-meta">InstaFlow ${APP_VERSION}</div>
    </div>
  `;
  document.body.appendChild(container);
}

function registerRoutes() {
  route('/home', renderHome, { title: 'Home' });
  route('/reels', renderReels, { title: 'Reels' });
  route('/automations', renderAutomations, { title: 'Automations' });
  route('/automations/new', renderAutomationEditor, { title: 'New automation' });
  route('/automations/:id/edit', renderAutomationEditor, { title: 'Edit automation' });
  route('/automations/:id', renderAutomationDetail, { title: 'Automation' });
  route('/inbox', renderInbox, { title: 'Inbox' });
  route('/inbox/:id', renderInbox, { title: 'Inbox' });
  route('/analytics', renderAnalytics, { title: 'Analytics' });
  route('/profile', renderProfile, { title: 'Profile' });
  route('/notifications', renderNotifications, { title: 'Notifications' });
  route('/search', renderSearch, { title: 'Search' });
  route('/settings', renderSettings, { title: 'Settings' });

  setNotFound(async ({ root }) => {
    root.innerHTML = `
      <div class="page">
        <div class="card">
          <div class="empty-state">
            <div class="empty-state-icon">${icon('search', { size: 22 })}</div>
            <h3>Page not found</h3>
            <p>The page you tried to open does not exist in InstaFlow.</p>
            <a class="btn btn-primary btn-sm" href="/home" data-link>Back to home</a>
          </div>
        </div>
      </div>`;
  });

  onAfterRender(({ path }) => {
    const shell = document.getElementById('app-shell');
    if (!shell) return;
    const title = ROUTE_TITLES[path] || 'InstaFlow';
    const titleNode = shell.querySelector('.topbar-title');
    if (titleNode) titleNode.textContent = title;
    shell.classList.remove('nav-open');
    shell.querySelector('[data-nav-toggle]')?.setAttribute('aria-expanded', 'false');
    renderSidebar(shell, {
      user: currentUser(),
      account: getConnectedAccount(),
      unread: getState().unreadNotifications,
    });
    renderBottomNav(shell, getState().unreadNotifications);
    bindShellChrome(shell, { onLogout: handleLogout });
  });

  document.addEventListener('notifications:unread', (event) => {
    const shell = document.getElementById('app-shell');
    if (!shell) return;
    const unread = event.detail.count;
    updateNavBadges(shell, unread);
    // Re-render the sidebar so the count appears even if it was previously zero.
    renderSidebar(shell, { user: currentUser(), account: getConnectedAccount(), unread });
    bindShellChrome(shell, { onLogout: handleLogout });
  });
}

async function loadAccount() {
  try {
    accountCache = await api.getAccount();
    setState({
      accountConnection: accountCache,
      account: accountCache.connected ? accountCache.account : null,
      accountChecked: true,
    });
  } catch (error) {
    accountCache = { connected: false, account: null, error: error.message };
    setState({ accountConnection: accountCache, account: null, accountChecked: true });
  }
  return accountCache;
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  try {
    const registration = await navigator.serviceWorker.register('/service-worker.js', { scope: '/' });
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          toastSuccess('A new version of InstaFlow is ready. Reload to update.');
        }
      });
    });
  } catch (error) {
    console.warn('[pwa] service worker registration failed:', error.message);
  }
}

async function boot() {
  try {
    const config = await loadConfig();
    initTheme(getProfile()?.theme);

    if (!config.configured || !isConfigured()) {
      renderSetupScreen();
      return;
    }

    const session = await bootstrapAuth();
    if (!session) {
      const next = `${window.location.pathname}${window.location.search}`;
      window.location.replace(`/login.html?next=${encodeURIComponent(next)}`);
      return;
    }
    if (!requireAuth()) return;

    // Apply the theme stored in the user's profile once the session is known.
    initTheme(getProfile()?.theme);

    document.getElementById('boot')?.remove();
    const shell = document.getElementById('app-shell');
    if (shell) shell.hidden = false;

    await Promise.all([loadAccount(), refreshUnreadCount()]);
    await refreshChrome();

    if (currentPath() === '/') window.history.replaceState(null, '', '/home');

    registerRoutes();
    start();
    registerServiceWorker();

    setInterval(() => {
      if (document.visibilityState === 'visible') refreshUnreadCount();
    }, 120_000);

    console.info(`[app] InstaFlow ${APP_VERSION} · Graph API ${graphApiVersionLabel()} · theme ${getTheme()}`);
  } catch (error) {
    console.error('[app] boot failed:', error);
    document.getElementById('boot')?.remove();
    const node = document.createElement('div');
    node.className = 'auth-main';
    node.innerHTML = `<div class="auth-card"><div class="alert alert-danger">
      <div><div class="alert-title">InstaFlow could not start</div>
      <div>${esc(error.message || 'Unknown error')}</div></div></div>
      <p class="text-sm" style="margin-top:var(--space-4)">If this persists, check the deployment logs and the configuration in <code>docs/troubleshooting.md</code>.</p>
    </div>`;
    document.body.appendChild(node);
    toastError('InstaFlow could not start. See the details on screen.');
  }
}

boot();
