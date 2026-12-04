/** Loading states: skeletons for content, spinner state for buttons. */

import { esc } from '../utilities.js';

export function setButtonLoading(button, isLoading, loadingLabel = 'Working…') {
  if (!button) return;
  if (isLoading) {
    if (!button.dataset.originalLabel) button.dataset.originalLabel = button.innerHTML;
    button.classList.add('is-loading');
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-label', loadingLabel);
  } else {
    button.classList.remove('is-loading');
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.removeAttribute('aria-label');
    if (button.dataset.originalLabel) {
      button.innerHTML = button.dataset.originalLabel;
      delete button.dataset.originalLabel;
    }
  }
}

export function skeletonCards(count = 3, height = 140) {
  return `<div class="grid grid-3">${Array.from({ length: count })
    .map(() => `<div class="skeleton" style="height:${height}px;border-radius:var(--radius-lg)"></div>`)
    .join('')}</div>`;
}

export function skeletonRows(count = 4) {
  return `<div class="card card-pad"><div class="stack">
    ${Array.from({ length: count })
      .map(
        () => `<div class="row"><div class="skeleton" style="width:48px;height:48px;border-radius:12px"></div>
        <div style="flex:1"><div class="skeleton skeleton-line" style="width:40%"></div>
        <div class="skeleton skeleton-line" style="width:65%;margin-bottom:0"></div></div></div>`
      )
      .join('')}
  </div></div>`;
}

export function inlineLoader(label = 'Loading…') {
  return `<div class="row" style="justify-content:center;padding:var(--space-8);color:var(--color-muted)">
    <span class="spinner" aria-hidden="true"></span><span class="text-sm">${esc(label)}</span>
  </div>`;
}
