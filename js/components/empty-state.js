/** Consistent empty states with a single next-step action. */

import { emptyState, esc } from '../utilities.js';

export function renderEmpty(container, { iconName, title, description, actionLabel, onAction, actionHref }) {
  if (!container) return;
  const action = actionLabel
    ? actionHref
      ? `<a class="btn btn-primary btn-sm" href="${esc(actionHref)}" data-link>${esc(actionLabel)}</a>`
      : `<button class="btn btn-primary btn-sm" type="button" data-empty-action>${esc(actionLabel)}</button>`
    : '';

  container.innerHTML = emptyState({ iconName, title, description, actionHtml: action });

  if (actionLabel && !actionHref && typeof onAction === 'function') {
    container.querySelector('[data-empty-action]')?.addEventListener('click', onAction);
  }
}
