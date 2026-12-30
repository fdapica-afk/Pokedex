/* Service worker: permite usar la Pokédex sin conexión. Las versiones nuevas se activan solas y la app avisa de que se ha actualizado. */
const VERSION = 'v4.9.6';
const SHELL = 'pdx-shell-' + VERSION;
const LIBS = 'pdx-libs-v1';
const IMGS = 'pdx-img-v2';
const MAX_IMGS = 900;
const SHELL_FILES = ['./', 'index.html', 'pokedex-data.json?v=2026-11-12', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const LIB_FILES = ['app', 'auth', 'firestore'].map(x => `https://www.gstatic.com/firebasejs/10.14.1/firebase-${x}-compat.js`);

/* Firebase se guarda al instalar, para que la app abra sin conexión. Si falla, no impide instalar la versión. */
async function saveLibs() {
  const c = await caches.open(LIBS);
  await Promise.all(LIB_FILES.map(async u => { if (!(await c.match(u, { ignoreVary: true }))) await c.add(u); }));
}

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES)).then(() => saveLibs().catch(() => {})).then(() => self.skipWaiting()));
});

/* Compatibilidad: la app también puede pedir activar la versión nueva */
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('pdx-shell-') && k !== SHELL) await caches.delete(k);
    await caches.delete('pdx-img-v1');   // copias «opacas»: ocupaban unos 7 MB cada una
    await self.clients.claim();
  })());
});

async function trim(cacheName, max) {
  const c = await caches.open(cacheName);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Página principal: primero la red (para recibir actualizaciones), si no hay conexión, la copia guardada
  if (req.mode === 'navigate') {
    const root = new URL(self.registration.scope).pathname, isApp = url.pathname === root || url.pathname === root + 'index.html';
    const saved = () => caches.open(SHELL).then(c => c.match('index.html'));
    e.respondWith(fetch(req).then(async r => {
      if (!isApp) return r;
      if (!r.ok) return (await saved()) || r;   // GitHub da error: se abre la copia guardada, y la página de error no se guarda
      const copy = r.clone(); caches.open(SHELL).then(c => c.put('index.html', copy)); return r;
    }).catch(async () => (await saved()) || Response.error()));
    return;
  }

  // Archivos propios (datos, iconos...): copia guardada y se refresca en segundo plano
  if (url.origin === location.origin) {
    if (url.pathname.includes('migracion-') || url.pathname.includes('eventos')) return;
    e.respondWith(caches.open(SHELL).then(async c => {
      const hit = await c.match(req);
      const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }

  // Librerías de Firebase (versión fija): se guardan para siempre
  if (url.hostname === 'www.gstatic.com') {
    e.respondWith(caches.open(LIBS).then(async c => {
      const hit = await c.match(req.url, { ignoreVary: true });
      if (hit) return hit;
      try {
        const r = await fetch(req.url, { mode: 'cors', credentials: 'omit' });
        if (r.ok) c.put(req.url, r.clone()).catch(() => {});
        return r;
      } catch { return fetch(req); }
    }));
    return;
  }

  // Imágenes de Pokémon: se guardan al verlas
  if (url.hostname === 'raw.githubusercontent.com' && url.pathname.startsWith('/PokeAPI/sprites/')) {
    e.respondWith(caches.open(IMGS).then(async c => {
      const hit = await c.match(req.url, { ignoreVary: true });
      if (hit) return hit;
      try {
        // Siempre con CORS: sirve para la imagen compartida y no ocupa de más
        const r = await fetch(req.url, { mode: 'cors', credentials: 'omit' });
        if (r.ok) c.put(req.url, r.clone()).then(() => trim(IMGS, MAX_IMGS)).catch(() => {});
        return r;
      } catch { return new Response('', { status: 504 }); }
    }));
  }
});
