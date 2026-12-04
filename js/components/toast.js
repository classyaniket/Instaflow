/** Accessible toast notifications (success is only shown after the server confirms). */

import { esc, icon } from '../utilities.js';

let region = null;

function ensureRegion() {
  if (region && document.body.contains(region)) return region;
  region = document.createElement('div');
  region.className = 'toast-region';
  region.setAttribute('role', 'status');
  region.setAttribute('aria-live', 'polite');
  region.setAttribute('aria-atomic', 'false');
  document.body.appendChild(region);
  return region;
}

const ICON_BY_TYPE = { success: 'check', error: 'x', warning: 'alert', info: 'info' };

/**
 * @param {string} message
 * @param {{type?: 'info'|'success'|'error'|'warning', timeout?: number}} options
 */
export function toast(message, { type = 'info', timeout = 4200 } = {}) {
  const host = ensureRegion();
  const node = document.createElement('div');
  node.className = `toast toast--${type}`;
  node.innerHTML = `
    <span style="color: var(--color-${type === 'info' ? 'primary' : type})">${icon(ICON_BY_TYPE[type] || 'info', { size: 18 })}</span>
    <div class="toast-message">${esc(message)}</div>
    <button class="toast-close" type="button" aria-label="Dismiss notification">&times;</button>
  `;

  const remove = () => {
    if (!node.isConnected) return;
    node.remove();
  };

  node.querySelector('.toast-close').addEventListener('click', remove);
  host.appendChild(node);
  if (timeout > 0) setTimeout(remove, timeout);
  return remove;
}

export const toastSuccess = (message) => toast(message, { type: 'success' });
export const toastError = (message) => toast(message, { type: 'error', timeout: 6000 });
export const toastWarning = (message) => toast(message, { type: 'warning', timeout: 6000 });
