// Supaya web tetap jalan tanpa internet. Hanya menyimpan file web ini sendiri, tidak pernah data pasien.
// Halaman, tampilan, dan aturan: ambil yang terbaru dulu, pakai simpanan bila offline.
// Folder vendor/ dan fonts/: pakai simpanan dulu (isinya tetap). Ganti CACHE bila isi vendor/ diganti.
const CACHE = 'qithlab-rm-v3';
const SHELL = ['./', './app.css', './app.js', './rules.js', './theme.js', './favicon.svg', './fonts/atkinson-next.woff2', './fonts/atkinson-mono.woff2', './vendor/pdf.min.js', './vendor/pdf.worker.src.js', './vendor/pdf-lib.min.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' }))))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => /^qithlab-rm-v/.test(k) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const fixed = /\/(vendor|fonts)\//.test(url.pathname);
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const home = new URL('./', location).pathname;
    const key = e.request.mode === 'navigate' && (url.pathname === home || url.pathname === home + 'index.html') ? './' : e.request;
    const fromNet = async () => {
      const res = await fetch(e.request);
      if (res.ok) await cache.put(key, res.clone());
      return res;
    };
    if (fixed) return (await cache.match(key)) || fromNet();
    const net = fromNet();
    net.catch(() => {});
    const slow = new Promise((_, no) => setTimeout(() => no(new Error('lambat')), 4000));
    try { return await Promise.race([net, slow]); } catch (_) { return (await cache.match(key)) || net; }
  })());
});
