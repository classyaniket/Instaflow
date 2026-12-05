/*
 * InstaFlow service worker.
 *
 * Scope is deliberately narrow:
 *   - caches only static application shell assets
 *   - never caches /api/ responses, auth responses, tokens or user data
 *   - network-first for navigations, stale-while-revalidate for static files
 */

// Bump BOTH version suffixes whenever shell files change shape (for example the
// rename from supabaseAnonKey to supabasePublishableKey). The activate handler
// deletes every cache that is not the current pair, so a stale js/ module can
// never pair with a newer /api/config payload.
const SHELL_CACHE = 'instaflow-shell-v2';
const STATIC_CACHE = 'instaflow-static-v2';

const SHELL_FILES = [
  '/',
  '/index.html',
  '/offline.html',
  '/manifest.json',
  '/assets/icons/favicon.svg',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
  '/css/reset.css',
  '/css/variables.css',
  '/css/themes.css',
  '/css/typography.css',
  '/css/layout.css',
  '/css/components.css',
  '/css/sidebar.css',
  '/css/dashboard.css',
  '/css/reels.css',
  '/css/automation.css',
  '/css/inbox.css',
  '/css/analytics.css',
  '/css/profile.css',
  '/css/settings.css',
  '/css/auth.css',
  '/css/responsive.css',
  '/js/app.js',
  '/js/config.js',
  '/js/router.js',
  '/js/state.js',
  '/js/auth.js',
  '/js/supabase.js',
  '/js/api-client.js',
  '/js/instagram.js',
  '/js/notifications.js',
  '/js/theme.js',
  '/js/utilities.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_FILES))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== SHELL_CACHE && key !== STATIC_CACHE).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
  if (event.data === 'CLEAR_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
    );
  }
});

function isStaticAsset(url) {
  return /\.(css|js|svg|png|jpg|jpeg|webp|woff2|ico)$/.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never touch cross-origin requests (Instagram CDN, Supabase, Meta).
  if (url.origin !== self.location.origin) return;

  // Never cache API traffic, auth flows or anything dynamic.
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.endsWith('.html') && url.pathname !== '/offline.html' && url.pathname !== '/index.html') return;

  // Navigations: network first, fall back to the cached shell or offline page.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put('/', copy)).catch(() => undefined);
          return response;
        })
        .catch(async () => {
          // Offline: show the dedicated offline screen rather than a shell that
          // cannot load its data modules and would appear broken.
          return (await caches.match('/offline.html')) || Response.error();
        })
    );
    return;
  }

  if (!isStaticAsset(url)) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            caches.open(STATIC_CACHE).then((cache) => cache.put(request, response.clone())).catch(() => undefined);
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
