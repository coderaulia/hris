import { debugError } from './utils.js';

const RELOAD_KEY = 'hris_chunk_reload_at';

export function initPwa() {
    // After a new deploy, an open tab can ask for a build file that no longer
    // exists. Reload once to pick up the new version instead of failing.
    window.addEventListener('vite:preloadError', (event) => {
        const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
        if (!navigator.onLine || Date.now() - last < 60000) return;
        event.preventDefault();
        sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
        window.location.reload();
    });

    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch((error) => {
        debugError('[pwa] service worker registration failed:', error);
    });
}
