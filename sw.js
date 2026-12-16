// Service worker minimal : réseau d'abord, cache en secours (consultation hors ligne de l'interface).
const CACHE = 'tournees-v16';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/config.js', 'js/data.js', 'js/data-local.js', 'js/data-supabase.js', 'js/geo.js', 'js/bareme.js', 'manifest.webmanifest', 'icons/icon.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // API, tuiles, Supabase : jamais mis en cache
  // « no-cache » : on revérifie toujours auprès du serveur (réponse 304 légère si rien n'a changé),
  // pour que chaque appareil reçoive la dernière version sans attendre l'expiration du cache HTTP.
  const req = e.request.mode === 'navigate' ? fetch(e.request.url, { cache: 'no-cache' }) : fetch(e.request, { cache: 'no-cache' });
  e.respondWith(req.then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});
