// Offline support: the app shell and the import libraries are cached,
// so practice works with no connection. API calls are never cached.
const VERSION = 'rc-v1';
const SHELL = [
  './', './index.html', './app.js', './styles.css', './prompt.md',
  './manifest.webmanifest', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'
];
const LIBS = [
  'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/sql-wasm.js',
  'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/sql-wasm.wasm'
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(SHELL);
    // Libraries are best-effort: a failure here must not block install.
    await Promise.all(LIBS.map(u => c.add(u).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname === 'api.anthropic.com') return;
  const isShell = url.origin === self.location.origin;
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    if (isShell) {
      // Network first for the app's own files (so updates arrive), cache as fallback.
      try {
        const r = await fetch(e.request);
        if (r.ok) c.put(e.request, r.clone());
        return r;
      } catch {
        return (await c.match(e.request, { ignoreSearch: true })) || (await c.match('./index.html'));
      }
    }
    const hit = await c.match(e.request);
    if (hit) return hit;
    const r = await fetch(e.request);
    if (r.ok && url.hostname === 'cdnjs.cloudflare.com') c.put(e.request, r.clone());
    return r;
  })());
});
