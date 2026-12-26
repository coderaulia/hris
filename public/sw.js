// Caches the app shell and hashed build files only. API, auth, and storage
// calls go to another origin and are never intercepted, so no HR data is cached.
const CACHE = 'hris-shell-v1';
const MAX_ASSETS = 150;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const names = await caches.keys();
        await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
        await self.clients.claim();
    })());
});

async function openPage(request) {
    const cache = await caches.open(CACHE);
    try {
        const response = await fetch(request);
        if (response.ok) await cache.put('/', response.clone());
        return response;
    } catch (error) {
        const cached = await cache.match('/');
        if (cached) return cached;
        throw error;
    }
}

async function openAsset(request) {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;

    const response = await fetch(request);
    // A single-page fallback answers missing files with HTML; never store that.
    const isHtml = (response.headers.get('content-type') || '').includes('text/html');
    if (response.ok && !isHtml) {
        await cache.put(request, response.clone());
        const keys = (await cache.keys()).filter((key) => new URL(key.url).pathname.startsWith('/assets/'));
        await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_ASSETS)).map((key) => cache.delete(key)));
    }
    return response;
}

self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;

    if (request.mode === 'navigate') {
        if (url.pathname === '/') event.respondWith(openPage(request));
        return;
    }
    if (url.pathname.startsWith('/assets/')) event.respondWith(openAsset(request));
});
