/* Música: la app abre al instante aunque no haya internet.
   En cada cambio hay que subir VERSION; llega en la segunda apertura. */
const PREFIJO = 'musica-iphone-';
const VERSION = PREFIJO + 'v1';
const ARCHIVOS = ['./', 'estilo.css', 'app.js', 'manifest.json', 'icon-180.png', 'icon-192.png',
  'fuentes/literata.woff2', 'fuentes/literata_italic.woff2'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(ARCHIVOS.map(u => new Request(u, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    /* solo las cachés propias: el dominio se comparte con otras páginas */
    for (const k of await caches.keys()) if (k.startsWith(PREFIJO) && k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

/* Spotify nunca pasa por acá: solo los archivos propios. */
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    return (await c.match(req.mode === 'navigate' ? './' : req, { ignoreSearch: true })) || fetch(req);
  })());
});
