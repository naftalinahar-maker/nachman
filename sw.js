// Offline support: every game file is saved on the device the first time
// the site opens. After that the game loads from the saved copy (works with
// no internet), and quietly fetches fresh copies when online so updates
// show up on the next visit.
const CACHE = 'rogue-steel-v2';
const FILES = [
  './', './index.html', './style.css', './loadout.js', './extras.js', './colorful.js', './features.js', './game.js',
  './pwa.js', './manifest.webmanifest',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
  './3d/', './3d/index.html', './3d/game3d.js', './3d/vendor/three.min.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const fresh = fetch(req)
        .then((res) => { if (res && res.ok) cache.put(req, res.clone()); return res; })
        .catch(() => null);
      if (cached) { e.waitUntil(fresh); return cached; }
      const res = await fresh;
      if (res) return res;
      if (req.mode === 'navigate') {
        const page = await cache.match(new URL(req.url).pathname.includes('/3d/') ? './3d/index.html' : './index.html');
        if (page) return page;
      }
      return new Response('', { status: 504, statusText: 'Offline' });
    })
  );
});
