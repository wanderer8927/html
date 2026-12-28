// 파일을 고치면 v1 → v2 로 올려 주세요.
const CACHE = 'html-viewer-v20';
const ASSETS = ['./', 'index.html', 'drag.js', 'app.js', 'notes.js', 'shell.js', 'home.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png',
  ...['dawn', 'morning', 'day', 'sunset', 'evening', 'night'].map(n => `wall-${n}.jpg`)];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('html-viewer-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
});
