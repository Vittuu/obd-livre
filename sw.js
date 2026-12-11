/*
 * OBD Livre — service worker (classic script, no dependencies, no build step).
 *
 * Strategy
 *   install   Precache the app shell. Every file is fetched (revalidating the HTTP cache) and stored
 *             on its own, with its own catch: a missing file or a flaky connection never makes the
 *             install fail; whatever is missing is cached later at runtime.
 *   activate  Delete this app's caches from other versions (same scope only, so other apps hosted on
 *             the same origin, e.g. user.github.io/<other-repo>/, are never touched), enable
 *             navigation preload and take control of open pages.
 *   fetch     Navigations: network first (navigation preload; after NAVIGATION_TIMEOUT_MS of a weak
 *             signal the cached copy is served while the network keeps updating it), falling back
 *             to the cached page, then ./index.html, then a small offline page.
 *             Other same-origin GET requests inside the scope: stale-while-revalidate.
 *             Non-GET, cross-origin, out-of-scope and Range requests are left to the browser and
 *             never cached.
 *   message   'SKIP_WAITING'  activate a waiting update (sent by js/pwa.js applyUpdate()).
 *             'GET_VERSION'   reply { type: 'VERSION', version } through the message port.
 *             'CACHE_URLS'    { urls: string[] } cache those same-origin URLs if missing (js/pwa.js
 *                             sends the files the page loaded before this worker controlled it).
 *             A plain string message equal to the type is accepted as well.
 */
'use strict';

/** Bump for every release that changes cached files; caches of other versions are deleted on activate. */
const CACHE_VERSION = 'obd-livre-v6';
const CACHE_PREFIX = 'obd-livre-';

const SW_PATHNAME = new URL(self.location.href).pathname;
const SCOPE_URL = (self.registration && self.registration.scope) || new URL('./', self.location.href).href;
/** One cache per version and scope: two deployments on the same origin never share or delete each other's cache. */
const CACHE_SUFFIX = '@' + SCOPE_URL;
const CACHE_NAME = CACHE_VERSION + CACHE_SUFFIX;
const ROOT_URL = new URL('./', self.location.href).href;
const INDEX_URL = new URL('./index.html', self.location.href).href;

/** Weak-signal guard for navigations: after this long, serve the cached page if there is one. */
const NAVIGATION_TIMEOUT_MS = 4000;
/** Per-file limit for precache / CACHE_URLS downloads (fetch + store): a stalled connection cannot block the install. */
const DOWNLOAD_TIMEOUT_MS = 30000;
/** Upper bound of URLs accepted in one CACHE_URLS message. */
const MAX_WARM_URLS = 200;
const MATCH_OPTIONS = { ignoreVary: true };
const PRECACHE_FETCH_INIT = { cache: 'no-cache', credentials: 'same-origin' };
const TIMED_OUT = Symbol('timed-out');

/** App shell, relative to this file (docs, tests and tools are deliberately left out). */
const PRECACHE_PATHS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/main.js',
  './js/pwa.js',
  // OBD data and services
  './js/obd/pids.js',
  './js/obd/dtc.js',
  './js/obd/dtc-db.js',
  './js/obd/obd.js',
  './js/obd/fuel.js',
  './js/obd/trip-sample.js',
  // ELM327 driver
  './js/elm/parse.js',
  './js/elm/elm327.js',
  './js/elm/identify.js',
  // Simulator and transports
  './js/sim/simulator.js',
  './js/transport/sim.js',
  './js/transport/serial.js',
  './js/transport/ble.js',
  './js/transport/util.js',
  './js/transport/android.js',
  // Data
  './js/data/streamer.js',
  './js/data/legacy.js',
  './js/data/report.js',
  './js/data/stats.js',
  './js/data/settings.js',
  // UI
  './js/ui/chart.js',
  './js/ui/chart-math.js',
  './js/ui/dom.js',
  './js/ui/connect-view.js',
  './js/ui/dashboard-view.js',
  './js/ui/charts-view.js',
  './js/ui/dtc-view.js',
  './js/ui/trip-view.js',
  './js/ui/terminal-view.js',
  './js/ui/settings-view.js',
  './js/ui/diag-wizard.js',
  './js/ui/gauges.js',
  './js/ui/device-picker.js',
  './js/ui/integration-card.js',
  './js/data/sync.js',
  // Icons
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/icon.svg',
];

const OFFLINE_HTML = [
  '<!doctype html>',
  '<html lang="pt-BR">',
  '<head>',
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="theme-color" content="#0b1220">',
  '<title>OBD Livre — sem conexão</title>',
  '<style>',
  'html,body{height:100%;margin:0}',
  'body{display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;',
  'background:#0b1220;color:#e2e8f0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:center}',
  'main{max-width:26rem}',
  'h1{font-size:1.4rem;margin:0 0 .75rem;color:#22d3ee}',
  'p{margin:0 0 1rem;color:#cbd5e1}',
  'a{display:inline-block;padding:.7rem 1.2rem;border-radius:.6rem;background:#22d3ee;color:#0b1220;font-weight:600;text-decoration:none}',
  '</style>',
  '</head>',
  '<body>',
  '<main>',
  '<h1>OBD Livre está sem conexão</h1>',
  '<p>Este aparelho ainda não tem uma cópia do app salva para uso offline.</p>',
  '<p>Conecte-se à internet e abra o OBD Livre uma vez; depois disso ele funciona sem internet.</p>',
  '<a href="' + ROOT_URL + '">Tentar novamente</a>',
  '</main>',
  '</body>',
  '</html>',
].join('\n');

// ---------------------------------------------------------------------------------------------
// Lifecycle

self.addEventListener('install', (event) => {
  event.waitUntil(precacheAppShell());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(activate());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!shouldHandle(request)) return;
  if (request.mode === 'navigate') handleNavigation(event);
  else handleAsset(event);
});

self.addEventListener('message', (event) => {
  const data = event.data;
  const type = typeof data === 'string' ? data : data && typeof data === 'object' ? data.type : undefined;
  if (type === 'SKIP_WAITING') {
    extendEvent(event, self.skipWaiting());
  } else if (type === 'GET_VERSION') {
    reply(event, { type: 'VERSION', version: CACHE_VERSION });
  } else if (type === 'CACHE_URLS') {
    extendEvent(event, cacheUrls(data && typeof data === 'object' ? data.urls : undefined));
  }
});

async function precacheAppShell() {
  let cache;
  try {
    cache = await caches.open(CACHE_NAME);
  } catch (err) {
    console.warn('[sw] Cache storage unavailable; nothing precached.', err);
    return;
  }
  const failed = [];
  await Promise.all(
    PRECACHE_PATHS.map(async (path) => {
      try {
        await download(cache, new URL(path, self.location.href).href, PRECACHE_FETCH_INIT, true);
      } catch (err) {
        failed.push(path);
      }
    }),
  );
  if (failed.length > 0) console.warn('[sw] Not precached (missing, offline or too slow): ' + failed.join(', '));
}

/**
 * Fetches `url` and stores it in `cache`, within DOWNLOAD_TIMEOUT_MS (the abort also cancels a body
 * that stops arriving halfway). With `retryNetworkError`, a network error is retried once (weak mobile
 * signal); HTTP errors and timeouts are not. Rejects when nothing was stored.
 */
async function download(cache, url, init, retryNetworkError) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS) : null;
  const options = controller ? { ...init, signal: controller.signal } : init;
  try {
    let response;
    try {
      response = await safeFetch(url, options);
    } catch (err) {
      if (!retryNetworkError || (controller && controller.signal.aborted)) throw err;
      response = await safeFetch(url, options);
    }
    if (!isCacheable(response)) throw new Error('HTTP ' + response.status);
    await cache.put(url, await cleanResponse(response));
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function activate() {
  try {
    const names = await caches.keys();
    await Promise.all(names.filter(isOutdatedCache).map((name) => caches.delete(name)));
  } catch (err) {
    console.warn('[sw] Could not delete old caches.', err);
  }
  try {
    if (self.registration && self.registration.navigationPreload) await self.registration.navigationPreload.enable();
  } catch (err) {
    // Navigation preload is an optimization only.
  }
  try {
    await self.clients.claim();
  } catch (err) {
    console.warn('[sw] clients.claim() failed.', err);
  }
}

function isOutdatedCache(name) {
  return typeof name === 'string' && name !== CACHE_NAME && name.startsWith(CACHE_PREFIX) && name.endsWith(CACHE_SUFFIX);
}

// ---------------------------------------------------------------------------------------------
// Fetch handling

function shouldHandle(request) {
  if (!request || request.method !== 'GET') return false;
  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return false;
  }
  if (url.origin !== self.location.origin) return false;
  if (!url.href.startsWith(SCOPE_URL)) return false;
  if (url.pathname === SW_PATHNAME) return false;
  if (request.headers && typeof request.headers.has === 'function' && request.headers.has('range')) return false;
  return true;
}

function handleNavigation(event) {
  const request = event.request;
  const key = pageKey(request.url);
  const network = Promise.resolve(event.preloadResponse)
    .then((preloaded) => preloaded || safeFetch(request))
    .then(withCacheCopy);
  event.waitUntil(network.then(({ copy }) => (copy ? storePage(key, copy) : undefined)).catch(ignore));
  event.respondWith(respondToNavigation(key, network));
}

async function respondToNavigation(key, network) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, NAVIGATION_TIMEOUT_MS, TIMED_OUT);
  });
  let outcome = null;
  try {
    outcome = await Promise.race([network, timeout]);
  } catch (err) {
    outcome = null; // offline or DNS failure
  } finally {
    clearTimeout(timer);
  }
  if (outcome && outcome !== TIMED_OUT) {
    if (outcome.response.status < 500) return outcome.response;
    return (await matchPage(key)) || outcome.response; // server error: prefer the offline copy
  }
  const cached = await matchPage(key);
  if (cached) return cached;
  if (outcome === TIMED_OUT) {
    try {
      return (await network).response; // nothing cached: keep waiting for the slow network
    } catch (err) {
      // fall through to the offline page
    }
  }
  return offlinePage();
}

function handleAsset(event) {
  const request = event.request;
  const network = safeFetch(request).then(withCacheCopy);
  event.waitUntil(network.then(({ copy }) => (copy ? storeResponse(request.url, copy) : undefined)).catch(ignore));
  event.respondWith(respondToAsset(request.url, network));
}

async function respondToAsset(url, network) {
  const cached = await matchCached(url);
  if (cached) return cached;
  try {
    return (await network).response;
  } catch (err) {
    return offlineAssetResponse();
  }
}

/** Clones a cacheable response synchronously, before the page can start consuming its body. */
function withCacheCopy(response) {
  return { response, copy: isCacheable(response) ? response.clone() : null };
}

// ---------------------------------------------------------------------------------------------
// Cache helpers

function isCacheable(response) {
  return Boolean(response) && response.status === 200 && (response.type === 'basic' || response.type === 'default');
}

/**
 * Browsers refuse to use a response flagged as redirected for a navigation, so such responses are
 * re-wrapped before being stored (e.g. hosts that redirect /index.html to /).
 */
async function cleanResponse(response) {
  if (!response.redirected) return response;
  const body = response.body ? response.body : await response.blob();
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function storeResponse(url, response) {
  const cache = await caches.open(CACHE_NAME);
  await cache.put(url, await cleanResponse(response));
}

async function storePage(key, response) {
  const cache = await caches.open(CACHE_NAME);
  const clean = await cleanResponse(response);
  if (key === ROOT_URL || key === INDEX_URL) {
    // Single-page app: "./" and "./index.html" are the same document, keep both offline copies fresh.
    await Promise.all([cache.put(ROOT_URL, clean.clone()), cache.put(INDEX_URL, clean)]);
  } else {
    await cache.put(key, clean);
  }
}

async function matchCached(url) {
  try {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(url, MATCH_OPTIONS)) || null;
  } catch (err) {
    return null;
  }
}

async function matchPage(key) {
  for (const url of [key, INDEX_URL, ROOT_URL]) {
    const hit = await matchCached(url);
    if (hit) return hit;
  }
  return null;
}

async function cacheUrls(urls) {
  if (!Array.isArray(urls) || urls.length === 0) return 0;
  const targets = [];
  for (const raw of urls) {
    if (targets.length >= MAX_WARM_URLS) break;
    const url = ownUrl(raw);
    if (url && !targets.includes(url)) targets.push(url);
  }
  if (targets.length === 0) return 0;
  const cache = await caches.open(CACHE_NAME);
  let added = 0;
  await Promise.all(
    targets.map(async (url) => {
      try {
        if (await cache.match(url, MATCH_OPTIONS)) return;
        await download(cache, url, { credentials: 'same-origin' }, false);
        added += 1;
      } catch (err) {
        // offline, too slow or not cacheable: try again on a later visit
      }
    }),
  );
  return added;
}

/** Normalizes a URL and returns it only if it belongs to this app (same origin, inside the scope). */
function ownUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
  try {
    const url = new URL(raw, self.location.href);
    url.hash = '';
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.origin !== self.location.origin || !url.href.startsWith(SCOPE_URL)) return null;
    if (url.pathname === SW_PATHNAME) return null;
    return url.href;
  } catch (err) {
    return null;
  }
}

function pageKey(href) {
  const url = new URL(href);
  url.search = '';
  url.hash = '';
  return url.href;
}

// ---------------------------------------------------------------------------------------------
// Small utilities

function safeFetch(input, init) {
  // Turns a synchronous throw from fetch() into a rejection.
  return new Promise((resolve) => resolve(fetch(input, init)));
}

function offlinePage() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function offlineAssetResponse() {
  return new Response('Sem conexão e este arquivo ainda não foi salvo para uso offline.', {
    status: 504,
    statusText: 'Gateway Timeout',
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function extendEvent(event, promise) {
  const guarded = Promise.resolve(promise).catch((err) => console.warn('[sw]', err));
  if (event && typeof event.waitUntil === 'function') {
    try {
      event.waitUntil(guarded);
    } catch (err) {
      // The event is no longer active; the work still runs.
    }
  }
}

function reply(event, message) {
  try {
    const port = event.ports && event.ports[0];
    if (port && typeof port.postMessage === 'function') port.postMessage(message);
    else if (event.source && typeof event.source.postMessage === 'function') event.source.postMessage(message);
  } catch (err) {
    console.warn('[sw] Could not reply to a message.', err);
  }
}

function ignore() {}
