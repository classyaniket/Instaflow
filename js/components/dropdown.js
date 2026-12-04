/** Small menu component with outside-click and Escape handling. */

export function initDropdowns(scope = document) {
  scope.querySelectorAll('[data-dropdown]').forEach((root) => {
    if (root.dataset.dropdownReady === 'true') return;
    root.dataset.dropdownReady = 'true';

    const trigger = root.querySelector('[data-dropdown-trigger]');
    const menu = root.querySelector('[data-dropdown-menu]');
    if (!trigger || !menu) return;

    const close = () => {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
    };
    const open = () => {
      menu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      menu.querySelector('button, a')?.focus();
    };

    trigger.addEventListener('click', (event) => {
      event.stopPropagation();
      if (menu.hidden) open();
      else close();
    });

    document.addEventListener('click', (event) => {
      if (!root.contains(event.target)) close();
    });

    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        close();
        trigger.focus();
      }
    });
  });
}

export function closeDropdowns() {
  document.querySelectorAll('[data-dropdown-menu]').forEach((menu) => {
    menu.hidden = true;
    menu.parentElement?.querySelector('[data-dropdown-trigger]')?.setAttribute('aria-expanded', 'false');
  });
}
