/** Focus-managed modal + confirmation dialog. */

import { esc } from '../utilities.js';

const openModals = [];

function trapFocus(container, event) {
  const focusable = container.querySelectorAll(
    'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])'
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function openModal({ title, body, footer = '', wide = false, onMount, onClose } = {}) {
  const previousFocus = document.activeElement;
  const root = document.createElement('div');
  root.className = 'modal-root';
  root.innerHTML = `
    <div class="modal-backdrop" data-close></div>
    <div class="modal ${wide ? 'modal--wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title || 'Dialog')}">
      <div class="modal-header">
        <h2 class="section-title">${esc(title || '')}</h2>
      </div>
      <div class="modal-body">${body || ''}</div>
      ${footer ? `<div class="modal-footer">${footer}</div>` : ''}
    </div>
  `;

  const controller = {
    element: root,
    close(result) {
      if (!root.isConnected) return;
      root.remove();
      document.removeEventListener('keydown', keyHandler);
      document.body.style.removeProperty('overflow');
      openModals.splice(openModals.indexOf(controller), 1);
      if (previousFocus?.focus) previousFocus.focus();
      if (typeof onClose === 'function') onClose(result);
    },
  };

  const keyHandler = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      controller.close();
    } else if (event.key === 'Tab') {
      trapFocus(root, event);
    }
  };

  root.addEventListener('click', (event) => {
    if (event.target.matches('[data-close]') || event.target.closest('[data-close]')) controller.close();
  });

  document.addEventListener('keydown', keyHandler);
  document.body.style.overflow = 'hidden';
  document.body.appendChild(root);
  openModals.push(controller);

  const autofocus = root.querySelector('[autofocus]') || root.querySelector('.modal-body input, .modal-body textarea');
  (autofocus || root.querySelector('.modal-footer .btn'))?.focus();

  if (typeof onMount === 'function') onMount(root, controller);

  return controller;
}

export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  danger = true,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    openModal({
      title,
      body: `<p class="text-sm">${esc(message)}</p>`,
      footer: `
        <button class="btn btn-secondary" data-cancel type="button">${esc(cancelText)}</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm type="button">${esc(confirmText)}</button>
      `,
      onMount(root, controller) {
        root.querySelector('[data-cancel]').addEventListener('click', () => {
          settled = true;
          controller.close();
          resolve(false);
        });
        root.querySelector('[data-confirm]').addEventListener('click', () => {
          settled = true;
          controller.close();
          resolve(true);
        });
      },
      onClose() {
        if (!settled) resolve(false);
      },
    });
  });
}

export function closeAllModals() {
  [...openModals].forEach((modal) => modal.close());
}
