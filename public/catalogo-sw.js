// Service worker del catálogo: lo que hace falta para instalarlo como app en el celu.
// Siempre pide precios y stock frescos al servidor; solo guarda la pantalla para que abra aunque no haya señal.
const CACHE = 'tecnoriv-catalogo-v2';
const PANTALLA = ['/catalogo', '/catalogo.js', '/app/icono-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PANTALLA)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('tecnoriv-catalogo') && k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (!PANTALLA.includes(url.pathname)) return; // fotos y demás: el navegador las cachea solo
  const red = fetch(e.request).then((r) => {
    if (r.ok) {
      const copia = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copia));
    }
    return r;
  });
  // Pantalla: primero la red (versión nueva); si tarda más de 3 s (servidor despertando) o falla, la copia guardada.
  e.respondWith((async () => {
    const guardada = caches.match(e.request, { ignoreSearch: true });
    const espera = new Promise((ok) => setTimeout(ok, 3000));
    const r = await Promise.race([red.catch(() => null), espera.then(() => null)]);
    if (r) return r;
    return (await guardada) || red;
  })());
});
