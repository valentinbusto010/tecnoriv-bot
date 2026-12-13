// Service worker de la app de gestión. Siempre pide los datos frescos al servidor:
// solo guarda la pantalla para que la app abra aunque el servidor tarde o no haya señal.
const CACHE = 'tecnoriv-gestion-v2';
const PANTALLA = ['/gestion', '/gestion.js', '/app/icono-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PANTALLA)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

// Notificaciones (ventas, pedidos, consultas): las manda el servidor con Web Push.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { titulo: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.titulo || 'Tecno Riv', {
    body: d.cuerpo || '',
    icon: '/app/icono-192.png',
    badge: '/app/icono-192.png',
    tag: String(Date.now()),
    data: { url: d.url || '/gestion' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/gestion';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => {
    const w = ws.find((c) => c.url.includes('/gestion'));
    return w ? w.focus() : self.clients.openWindow(url);
  }));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // Primero la red (versión nueva); si falla, la copia guardada.
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok && PANTALLA.includes(url.pathname)) {
          const copia = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copia));
        }
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
