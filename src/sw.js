// Offline support: keeps the app itself on the device so it opens with no connection or
// a slow one. Tasks are kept offline by Firestore's own storage, not here.
// The version below is filled in at build time, so every deploy installs a fresh copy.
const CACHE = 'priorities-__BUILD__';
const SHELL = __SHELL__;
const NAV_TIMEOUT_MS = 3000;

self.addEventListener('install', e => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never stores stale files
  const fresh = SHELL.map(u => new Request(u, { cache: 'reload' }));
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('priorities-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === location.origin;

  // Never touch Firebase's reserved paths (sign-in handler, project config), the MCP
  // server and its sign-in pages: those always go straight to the network.
  if (same && /^\/(__|oauth|mcp|internal|\.well-known|connect)(\/|$|\.)/.test(url.pathname)) return;

  // The page: try the network briefly so updates show up, otherwise use the saved copy.
  if (req.mode === 'navigate') {
    if (!same || !['/', '/index.html'].includes(url.pathname)) return; // only the app itself works offline
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const saved = await cache.match('/');
      const net = fetch(req).then(res => {
        if (res.ok) cache.put('/', res.clone());
        return res;
      });
      if (!saved) return net;
      const timeout = new Promise(r => setTimeout(() => r(saved), NAV_TIMEOUT_MS));
      return Promise.race([net.catch(() => saved), timeout]);
    })());
    return;
  }

  // The app's own files: from the device (they are versioned per build).
  if (same) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req)));
    return;
  }

  // Google Fonts: from the device, refreshed in the background.
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open(CACHE).then(async cache => {
      const hit = await cache.match(req);
      const fresh = fetch(req).then(res => { if (res.ok || res.type === 'opaque') cache.put(req, res.clone()); return res; });
      return hit || fresh;
    }));
  }
});
