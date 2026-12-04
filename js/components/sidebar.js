/** Primary navigation. Rendered once by the app shell, updated on every route. */

import { icon, logoMark, esc } from '../utilities.js';
import { currentPath } from '../router.js';

const PRIMARY = [
  { href: '/home', label: 'Home', icon: 'home', title: 'Home' },
  { href: '/reels', label: 'Reels', icon: 'film', title: 'Reels' },
  { href: '/automations', label: 'Automations', icon: 'zap', title: 'Automations' },
  { href: '/inbox', label: 'Inbox', icon: 'message', title: 'Inbox' },
  { href: '/analytics', label: 'Analytics', icon: 'chart', title: 'Analytics' },
];

const SECONDARY = [
  { href: '/profile', label: 'Profile', icon: 'user', title: 'Profile' },
  { href: '/notifications', label: 'Notifications', icon: 'bell', title: 'Notifications', badge: true },
  { href: '/search', label: 'Search', icon: 'search', title: 'Search' },
  { href: '/settings', label: 'Settings', icon: 'settings', title: 'Settings' },
];

function item(entry, path, unread) {
  const active = path === entry.href || path.startsWith(`${entry.href}/`);
  return `<a class="nav-item ${active ? 'is-active' : ''}" href="${entry.href}" data-link
      ${active ? 'aria-current="page"' : ''}>
      ${icon(entry.icon, { size: 18 })}
      <span>${esc(entry.label)}</span>
      ${entry.badge && unread ? `<span class="nav-count" data-nav-count>${unread > 99 ? '99+' : unread}</span>` : ''}
    </a>`;
}

export function renderSidebar(shell, { user, account, unread = 0 } = {}) {
  const path = currentPath();
  const sidebar = shell.querySelector('.sidebar');
  if (!sidebar) return;

  const displayName = account?.username ? `@${account.username}` : user?.email || 'Not connected';
  const initials = (user?.email || 'IF').slice(0, 2).toUpperCase();

  sidebar.innerHTML = `
    <div class="brand">
      <span class="brand-mark">${logoMark(20)}</span>
      <div>
        <div class="brand-name">InstaFlow</div>
        <div class="brand-sub">Instagram automation</div>
      </div>
    </div>

    <nav class="nav-group" aria-label="Main">
      ${PRIMARY.map((entry) => item(entry, path, unread)).join('')}
    </nav>

    <div class="nav-group">
      <div class="nav-label">Workspace</div>
      ${SECONDARY.map((entry) => item(entry, path, unread)).join('')}
    </div>

    <div class="sidebar-footer">
      <a class="sidebar-account" href="/profile" data-link>
        <span class="avatar">${
          account?.profilePictureUrl
            ? `<img src="${esc(account.profilePictureUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
            : esc(initials)
        }</span>
        <span class="sidebar-account-meta">
          <span class="sidebar-account-name">${esc(displayName)}</span>
          <span class="sidebar-account-sub">${account ? 'Connected' : 'Setup required'}</span>
        </span>
      </a>
    </div>
  `;
}

export function renderBottomNav(shell, unread = 0) {
  const nav = shell.querySelector('.bottom-nav');
  if (!nav) return;
  const path = currentPath();
  const entries = [
    { href: '/home', label: 'Home', icon: 'home' },
    { href: '/automations', label: 'Automate', icon: 'zap' },
    { href: '/inbox', label: 'Inbox', icon: 'message' },
    { href: '/notifications', label: 'Alerts', icon: 'bell', badge: true },
    { href: '/settings', label: 'Settings', icon: 'settings' },
  ];
  nav.innerHTML = entries
    .map((entry) => {
      const active = path === entry.href || path.startsWith(`${entry.href}/`);
      return `<a href="${entry.href}" data-link class="${active ? 'is-active' : ''}" ${
        active ? 'aria-current="page"' : ''
      }>
        <span style="position:relative">${icon(entry.icon, { size: 20 })}
        ${entry.badge && unread ? '<span class="dot" style="position:absolute;top:-3px;right:-5px;width:7px;height:7px;background:var(--color-danger);border-radius:50%"></span>' : ''}
        </span>
        <span>${esc(entry.label)}</span>
      </a>`;
    })
    .join('');
}

export function updateNavBadges(shell, unread) {
  shell.querySelectorAll('[data-nav-count]').forEach((node) => {
    if (unread > 0) node.textContent = unread > 99 ? '99+' : String(unread);
    else node.remove();
  });
  renderBottomNav(shell, unread);
}
