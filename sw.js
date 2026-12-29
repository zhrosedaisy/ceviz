// İnternetsiz açılış: uygulamanın dosyaları cihazda saklanır. Kitaplar ve notlar burada değil, IndexedDB'dedir.
const APP = 'ceviz-uygulama', LIB = 'ceviz-kitaplik-4.10.38';
const PDF = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/';
const FONTS = 'https://fonts.googleapis.com/css2?family=Figtree:wght@400;600;700&family=Lora:wght@600;700&display=swap';
const FILES = ['./', 'style.css', 'manifest.webmanifest', 'simge/simge-180.png', 'simge/simge-192.png', ...['app', 'cloud', 'config', 'crop', 'db', 'find', 'fold', 'library', 'notes', 'pdf', 'reader', 'stats', 'sync', 'tree'].map((n) => `js/${n}.js`)];
const EXTRA = ['FoxitDingbats', 'FoxitFixed', 'FoxitFixedBold', 'FoxitFixedBoldItalic', 'FoxitFixedItalic', 'FoxitSerif', 'FoxitSerifBold', 'FoxitSerifBoldItalic', 'FoxitSerifItalic', 'FoxitSymbol'].map((n) => n + '.pfb')
  .concat(['Regular', 'Bold', 'Italic', 'BoldItalic'].map((n) => `LiberationSans-${n}.ttf`)).map((n) => PDF + 'standard_fonts/' + n);

self.addEventListener('install', (e) => e.waitUntil((async () => {
  const app = await caches.open(APP), lib = await caches.open(LIB);
  for (const f of FILES) await app.add(new Request(f, { cache: 'no-cache' }));
  await lib.addAll([PDF + 'legacy/build/pdf.min.mjs', PDF + 'legacy/build/pdf.worker.min.mjs']);
  await Promise.allSettled(EXTRA.map((u) => lib.add(u)));
  try { // yazı tipleri olmazsa da uygulama açılır
    const css = await fetch(FONTS), text = await css.clone().text();
    await lib.put(FONTS, css);
    await Promise.allSettled([...text.matchAll(/url\((https:[^)]+)\)/g)].map((m) => lib.add(m[1])));
  } catch { /* sonra yeniden denenir */ }
  await self.skipWaiting();
})()));

self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('ceviz-') && k !== APP && k !== LIB) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const { request } = e, url = new URL(request.url);
  if (request.method !== 'GET') return;
  if (url.origin === location.origin) e.respondWith(fresh(request, e));
  else if (url.href.startsWith(PDF) || /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) e.respondWith(kept(request));
});

// Uygulama dosyaları: önce internet (güncel sürüm), gelmezse cihazdaki kopya
async function fresh(request, e) {
  const cache = await caches.open(APP), key = request.mode === 'navigate' ? './' : request;
  const net = fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(async (r) => {
    if (r.ok) await cache.put(key, r.clone());
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  const saved = await cache.match(key, { ignoreSearch: true });
  if (!saved) return net;
  return Promise.race([net.then((r) => r.ok ? r : saved), new Promise((ok) => setTimeout(() => ok(saved), 3000))]).catch(() => saved);
}

// Sürümü sabit kitaplıklar: bir kez iner, hep cihazdan açılır
async function kept(request) {
  const cache = await caches.open(LIB), saved = await cache.match(request.url);
  if (saved) return saved;
  const r = await fetch(request.url);
  if (r.ok) await cache.put(request.url, r.clone());
  return r;
}
