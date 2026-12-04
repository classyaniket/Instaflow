/** Light / Dark / System theme, persisted locally and (when signed in) in the profile. */

const STORAGE_KEY = 'instaflow.theme';
const MODES = ['light', 'dark', 'system'];

let current = 'system';
let mediaQuery = null;

function normalize(mode) {
  return MODES.includes(mode) ? mode : 'system';
}

export function applyTheme(mode, { persist = true } = {}) {
  current = normalize(mode);
  document.documentElement.setAttribute('data-theme', current);
  document.documentElement.style.colorScheme = current === 'system' ? 'light dark' : current;
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, current);
    } catch {
      /* ignore */
    }
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const dark = current === 'dark' || (current === 'system' && mediaQuery?.matches);
    meta.setAttribute('content', dark ? '#0f1117' : '#ffffff');
  }
  return current;
}

export function getTheme() {
  return current;
}

export function initTheme(preferred) {
  let stored = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    stored = null;
  }
  mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  mediaQuery.addEventListener('change', () => {
    if (current === 'system') applyTheme('system', { persist: false });
  });
  return applyTheme(preferred || stored || 'system');
}

export function setTheme(mode) {
  return applyTheme(mode);
}

export const THEME_MODES = MODES;
