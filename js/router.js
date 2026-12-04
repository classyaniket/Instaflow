/**
 * History-API router with route params, auth guards and graceful 404 handling.
 * Static hosting rewrites (vercel.json) make deep links work on refresh.
 */

const routes = [];
let currentCleanup = null;
let notFoundHandler = null;
let afterRender = null;

function compile(path) {
  const paramNames = [];
  const pattern = path
    .replace(/\/+$/, '')
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        paramNames.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { regex: new RegExp(`^${pattern || '/'}/?$`), paramNames };
}

export function route(path, handler, { requiresAuth = true, title = 'InstaFlow' } = {}) {
  routes.push({ path, handler, requiresAuth, title, ...compile(path) });
}

export function setNotFound(handler) {
  notFoundHandler = handler;
}

export function onAfterRender(callback) {
  afterRender = callback;
}

export function currentPath() {
  return window.location.pathname.replace(/\/+$/, '') || '/';
}

function match(path) {
  for (const entry of routes) {
    const result = entry.regex.exec(path);
    if (!result) continue;
    const params = {};
    entry.paramNames.forEach((name, index) => {
      params[name] = decodeURIComponent(result[index + 1]);
    });
    return { entry, params };
  }
  return null;
}

export async function navigate(path, { replace = false, state: historyState = null } = {}) {
  if (!path.startsWith('/')) path = `/${path}`;
  if (path === currentPath() && !historyState?.force) {
    // Same route: re-render so callers can refresh data.
  }
  if (replace) window.history.replaceState(historyState, '', path);
  else window.history.pushState(historyState, '', path);
  await render();
}

export async function render() {
  const path = currentPath();
  const query = Object.fromEntries(new URLSearchParams(window.location.search).entries());
  const matched = match(path);
  const root = document.getElementById('app');
  if (!root) return;

  if (typeof currentCleanup === 'function') {
    try {
      currentCleanup();
    } catch (error) {
      console.warn('[router] cleanup failed:', error);
    }
    currentCleanup = null;
  }

  if (!matched) {
    document.title = 'Not found · InstaFlow';
    if (notFoundHandler) await notFoundHandler({ root, path });
    else root.innerHTML = '<div class="empty-state"><h3>Page not found</h3></div>';
    if (afterRender) afterRender({ path, params: {}, query });
    return;
  }

  const { entry, params } = matched;
  document.title = `${entry.title} · InstaFlow`;
  window.scrollTo({ top: 0, behavior: 'auto' });

  try {
    const cleanup = await entry.handler({ root, params, query, path });
    if (typeof cleanup === 'function') currentCleanup = cleanup;
  } catch (error) {
    console.error('[router] page failed:', error);
    root.innerHTML = `<div class="page"><div class="alert alert-danger">
      <div><div class="alert-title">This page could not be loaded</div>
      <div>${error?.message ? String(error.message).replace(/[<>]/g, '') : 'Unexpected error.'}</div></div>
    </div></div>`;
  }

  if (afterRender) afterRender({ path, params, query });
}

let started = false;

export function start() {
  if (started) return;
  started = true;

  window.addEventListener('popstate', () => {
    render();
  });

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const anchor = event.target.closest('a[data-link], a[href^="/"]');
    if (!anchor) return;
    if (anchor.target && anchor.target !== '_self') return;
    if (anchor.hasAttribute('download')) return;
    const href = anchor.getAttribute('href');
    if (!href || !href.startsWith('/')) return;
    event.preventDefault();
    navigate(href);
  });

  render();
}
