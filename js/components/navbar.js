/** Top bar: page context, connection state, quick actions, account menu. */

import { esc, icon } from '../utilities.js';
import { initDropdowns } from './dropdown.js';

export function renderNavbar(shell, { user, account, unread = 0, title = 'InstaFlow' } = {}) {
  const bar = shell.querySelector('.topbar');
  if (!bar) return;

  const connected = Boolean(account?.status === 'connected');
  const email = user?.email || 'Signed in';
  const initials = email.slice(0, 2).toUpperCase();

  bar.innerHTML = `
    <button class="icon-btn mobile-only" type="button" data-nav-toggle aria-label="Open navigation" aria-expanded="false">
      ${icon('menu', { size: 20 })}
    </button>
    <div>
      <div class="topbar-title">${esc(title)}</div>
      <div class="topbar-sub">${connected ? `@${esc(account.username || 'instagram')}` : 'No Instagram account connected'}</div>
    </div>

    <div class="topbar-actions">
      <span class="connection-pill ${connected ? 'is-connected' : 'is-error'} desktop-only">
        <span class="dot"></span>
        <span>${connected ? 'Instagram connected' : 'Instagram not connected'}</span>
      </span>

      <a class="icon-btn" href="/search" data-link aria-label="Search">${icon('search', { size: 19 })}</a>
      <a class="icon-btn" href="/notifications" data-link aria-label="Notifications${unread ? `, ${unread} unread` : ''}">
        ${icon('bell', { size: 19 })}
        ${unread ? '<span class="dot"></span>' : ''}
      </a>

      <div class="dropdown" data-dropdown>
        <button class="avatar" type="button" data-dropdown-trigger aria-haspopup="true" aria-expanded="false" aria-label="Account menu">
          ${
            account?.profilePictureUrl
              ? `<img src="${esc(account.profilePictureUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
              : esc(initials)
          }
        </button>
        <div class="dropdown-menu" data-dropdown-menu hidden>
          <div style="padding:var(--space-2) var(--space-3)">
            <div class="text-sm font-semibold truncate">${esc(email)}</div>
            <div class="text-xs text-muted">${connected ? `@${esc(account.username || '')}` : 'Setup incomplete'}</div>
          </div>
          <a class="dropdown-item" href="/profile" data-link>${icon('user', { size: 16 })} Profile</a>
          <a class="dropdown-item" href="/settings" data-link>${icon('settings', { size: 16 })} Settings</a>
          <button class="dropdown-item" type="button" data-logout>${icon('logout', { size: 16 })} Sign out</button>
        </div>
      </div>
    </div>
  `;

  initDropdowns(bar);
}

export function bindShellChrome(shell, { onLogout, onNavToggle } = {}) {
  shell.querySelector('[data-nav-toggle]')?.addEventListener('click', (event) => {
    const open = shell.classList.toggle('nav-open');
    event.currentTarget.setAttribute('aria-expanded', String(open));
    onNavToggle?.(open);
  });
  shell.querySelector('.sidebar-scrim')?.addEventListener('click', () => {
    shell.classList.remove('nav-open');
    shell.querySelector('[data-nav-toggle]')?.setAttribute('aria-expanded', 'false');
  });
  shell.querySelector('[data-logout]')?.addEventListener('click', () => onLogout?.());
  shell.querySelectorAll('.sidebar a[data-link], .bottom-nav a[data-link]').forEach((link) => {
    link.addEventListener('click', () => shell.classList.remove('nav-open'));
  });
}
