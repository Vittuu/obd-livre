/**
 * OBD Livre — PWA helpers: service worker registration and updates, install prompt.
 *
 * Browser-only behavior, but the module imports cleanly in Node: every DOM / navigator access is
 * guarded and happens inside functions, except the guarded early capture of `beforeinstallprompt`
 * at the end of this file (so a prompt fired before listenInstallPrompt() is called is not lost).
 *
 * Typical use (js/main.js):
 *   registerServiceWorker({ onUpdateReady: () => showUpdateBanner() });
 *   applyUpdate();                       // when the user accepts: activates the update, reloads the page
 *   const promptInstall = listenInstallPrompt((promptFn) => showInstallButton(promptFn));
 *   const outcome = await promptInstall(); // from a click: 'accepted' | 'dismissed' | 'unavailable'
 *
 * The service worker is ../sw.js relative to this module and its scope is the app root, so the app
 * works from any sub-path (e.g. https://user.github.io/repo/).
 */

const SW_URL = new URL('../sw.js', import.meta.url);
const APP_SCOPE = new URL('./', SW_URL);

/** How often a page that stays open (car mount) asks the browser to look for a new version. */
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** If 'controllerchange' does not arrive after SKIP_WAITING, reload anyway after this long. */
const RELOAD_FALLBACK_MS = 5000;
/** Registration waits for window 'load' (to not compete with the first load), at most this long. */
const LOAD_WAIT_LIMIT_MS = 10000;
/** Upper bound of URLs sent to the worker in one CACHE_URLS message. */
const MAX_WARM_URLS = 200;

const sw = {
  /** @type {Promise<any>|null} */
  promise: null,
  registration: null,
  /** Worker waiting to activate (an update). */
  waiting: null,
  /** Last worker reported through onUpdateReady (each update is reported once). */
  notified: null,
  offlineNotified: false,
  updateListeners: new Set(),
  offlineListeners: new Set(),
  tracked: new WeakSet(),
  reloadOnControllerChange: false,
  reloading: false,
  updateChecksScheduled: false,
  lastUpdateCheck: 0,
};

const install = {
  /** Deferred BeforeInstallPromptEvent, usable once. */
  deferred: null,
  availableListeners: new Set(),
  installedListeners: new Set(),
};

// ---------------------------------------------------------------------------------------------
// Service worker

/**
 * Registers the service worker (../sw.js, scope = app root) once the page has loaded and watches for
 * updates. Safe to call more than once: the registration happens once and the callbacks accumulate.
 * No-op (resolves `null`) when service workers are unsupported, outside http(s) (e.g. `file:`), or when
 * the registration fails. Never rejects.
 *
 * @param {{
 *   onUpdateReady?: (applyUpdate: () => Promise<boolean>) => void,
 *   onOfflineReady?: () => void,
 * }} [options]
 *   onUpdateReady: a new version is installed and waiting; call applyUpdate() (also passed as the
 *     argument) when the user accepts. Called once per new version.
 *   onOfflineReady: first install finished; the app now works offline.
 * @returns {Promise<ServiceWorkerRegistration|null>}
 */
export function registerServiceWorker(options = {}) {
  const { onUpdateReady, onOfflineReady } = options || {};
  if (typeof onUpdateReady === 'function' && !sw.updateListeners.has(onUpdateReady)) {
    sw.updateListeners.add(onUpdateReady);
    if (sw.notified && sw.notified === sw.waiting) {
      // An update was already reported to earlier listeners: tell this one as well.
      queueMicrotask(() => safeCall(onUpdateReady, applyUpdate));
    }
  }
  if (typeof onOfflineReady === 'function') sw.offlineListeners.add(onOfflineReady);
  if (!sw.promise) sw.promise = register();
  return sw.promise;
}

/**
 * Activates the waiting update: posts `{ type: 'SKIP_WAITING' }` to the waiting worker and reloads
 * this page when the new worker takes control (or after a short fallback delay). Never rejects.
 * @returns {Promise<boolean>} false when there is no waiting update
 */
export async function applyUpdate() {
  let worker = null;
  try {
    worker = await findWaitingWorker();
  } catch {
    worker = null;
  }
  if (!worker || typeof worker.postMessage !== 'function') return false;
  sw.reloadOnControllerChange = true;
  try {
    worker.postMessage({ type: 'SKIP_WAITING' });
  } catch (err) {
    sw.reloadOnControllerChange = false;
    console.warn('[pwa] Could not message the waiting service worker:', err);
    return false;
  }
  const pageLocation = typeof location !== 'undefined' ? location : null;
  unrefTimer(
    setTimeout(() => {
      if (sw.reloading) return;
      sw.reloading = true;
      reloadPage(pageLocation);
    }, RELOAD_FALLBACK_MS),
  );
  return true;
}

/**
 * Asks the browser to check for a new version of the service worker now. When one is found,
 * the onUpdateReady callbacks fire once it has installed.
 * @returns {Promise<boolean>} true when the check ran (not whether an update exists); never rejects
 */
export async function checkForUpdate() {
  const registration = sw.registration || (await getRegistration());
  if (!registration || typeof registration.update !== 'function') return false;
  try {
    await registration.update();
    sw.lastUpdateCheck = Date.now();
    return true;
  } catch {
    return false; // offline, or the worker script is unreachable
  }
}

/**
 * Version string of the service worker controlling this page (e.g. 'obd-livre-v1').
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<string|null>} null when there is no controller, no answer or no support
 */
export function getServiceWorkerVersion({ timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    try {
      const container = getContainer();
      const controller = container && container.controller;
      if (!controller || typeof controller.postMessage !== 'function' || typeof MessageChannel === 'undefined') {
        resolve(null);
        return;
      }
      const channel = new MessageChannel();
      let timer = null;
      const finish = (value) => {
        if (timer !== null) clearTimeout(timer);
        try {
          channel.port1.close();
        } catch {
          // already closed
        }
        resolve(value);
      };
      channel.port1.onmessage = (event) => {
        const data = event && event.data;
        finish(data && data.type === 'VERSION' && typeof data.version === 'string' ? data.version : null);
      };
      timer = setTimeout(() => finish(null), Math.max(0, Number(timeoutMs) || 0));
      unrefTimer(timer);
      controller.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    } catch {
      resolve(null);
    }
  });
}

async function register() {
  const container = getContainer();
  if (!container || !isHttpPage()) return null;
  try {
    await pageLoaded();
    const registration = await container.register(SW_URL.href, { scope: APP_SCOPE.href, updateViaCache: 'none' });
    if (!registration) return null;
    sw.registration = registration;
    watchRegistration(registration, container);
    warmCache(container);
    scheduleUpdateChecks();
    return registration;
  } catch (err) {
    console.warn('[pwa] Service worker registration failed:', err);
    return null;
  }
}

function watchRegistration(registration, container) {
  const track = (worker) => {
    if (!worker || typeof worker !== 'object' || sw.tracked.has(worker)) return;
    sw.tracked.add(worker);
    // A worker installed while another one is active is an update; otherwise it is the first install.
    const isUpdate = Boolean(registration.active) && registration.active !== worker;
    const onStateChange = () => {
      if (worker.state === 'installed' && isUpdate) notifyUpdateReady(worker);
      else if (worker.state === 'activated' && !isUpdate) notifyOfflineReady();
      if ((worker.state === 'activated' || worker.state === 'redundant') && typeof worker.removeEventListener === 'function') {
        worker.removeEventListener('statechange', onStateChange);
      }
    };
    if (typeof worker.addEventListener === 'function') worker.addEventListener('statechange', onStateChange);
    onStateChange(); // it may already be past 'installing'
  };

  track(registration.installing);
  track(registration.waiting);
  if (typeof registration.addEventListener === 'function') {
    registration.addEventListener('updatefound', () => track(registration.installing));
  }
  if (typeof container.addEventListener === 'function') {
    container.addEventListener('controllerchange', () => {
      // Only the page that asked for the update reloads; the first install's clients.claim() must not.
      if (!sw.reloadOnControllerChange || sw.reloading) return;
      sw.reloading = true;
      reloadPage(typeof location !== 'undefined' ? location : null);
    });
  }
}

function notifyUpdateReady(worker) {
  sw.waiting = worker;
  if (sw.notified === worker) return;
  sw.notified = worker;
  for (const listener of sw.updateListeners) safeCall(listener, applyUpdate);
}

function notifyOfflineReady() {
  if (sw.offlineNotified) return;
  sw.offlineNotified = true;
  for (const listener of sw.offlineListeners) safeCall(listener);
}

async function findWaitingWorker() {
  if (sw.waiting && sw.waiting.state === 'installed') return sw.waiting;
  const registration = sw.registration || (await getRegistration());
  return (registration && registration.waiting) || null;
}

async function getRegistration() {
  const container = getContainer();
  if (!container || typeof container.getRegistration !== 'function') return null;
  try {
    return (await container.getRegistration(APP_SCOPE.href)) || null;
  } catch {
    return null;
  }
}

function scheduleUpdateChecks() {
  if (sw.updateChecksScheduled) return;
  if (typeof document === 'undefined' || !document || typeof document.addEventListener !== 'function') return;
  sw.updateChecksScheduled = true;
  sw.lastUpdateCheck = Date.now();
  const maybeCheck = () => {
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    if (Date.now() - sw.lastUpdateCheck < UPDATE_CHECK_INTERVAL_MS) return;
    sw.lastUpdateCheck = Date.now();
    checkForUpdate();
  };
  document.addEventListener('visibilitychange', maybeCheck);
  unrefTimer(setInterval(maybeCheck, UPDATE_CHECK_INTERVAL_MS));
}

/**
 * The page's first load happens before the worker controls it, so files loaded then are not in its
 * runtime cache. Send their URLs (same origin, inside the scope) so the worker caches what is missing:
 * offline keeps working even if the precache list misses a file.
 */
async function warmCache(container) {
  try {
    const ready = container.ready;
    if (!ready || typeof ready.then !== 'function') return;
    const registration = await ready;
    const worker = registration && registration.active;
    if (!worker || typeof worker.postMessage !== 'function') return;
    const urls = collectResourceUrls(registration.scope || APP_SCOPE.href);
    if (urls.length > 0) worker.postMessage({ type: 'CACHE_URLS', urls });
  } catch {
    // Best effort only.
  }
}

function collectResourceUrls(scope) {
  const scopeHref = String(scope);
  let swHref = '';
  try {
    swHref = new URL('sw.js', scopeHref).href;
  } catch {
    return [];
  }
  const base = typeof location !== 'undefined' && location && location.href ? String(location.href) : scopeHref;
  const found = new Set();
  const add = (href) => {
    if (typeof href !== 'string' || href === '' || found.size >= MAX_WARM_URLS) return;
    try {
      const url = new URL(href, base);
      url.hash = '';
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
      if (!url.href.startsWith(scopeHref)) return; // other origins and other apps on this origin
      if (url.href.split('?')[0] === swHref) return;
      found.add(url.href);
    } catch {
      // malformed URL: ignore
    }
  };
  try {
    if (typeof performance !== 'undefined' && performance && typeof performance.getEntriesByType === 'function') {
      for (const entry of performance.getEntriesByType('resource')) add(entry && entry.name);
    }
  } catch {
    // Resource Timing unavailable
  }
  try {
    if (typeof document !== 'undefined' && document && typeof document.querySelectorAll === 'function') {
      for (const el of document.querySelectorAll('script[src], link[href]')) add(el.src || el.href);
    }
  } catch {
    // no DOM
  }
  return [...found];
}

// ---------------------------------------------------------------------------------------------
// Install prompt

/**
 * Listens for the browser's install offer (`beforeinstallprompt`, Chrome/Edge). The default mini-infobar
 * is suppressed so the app can show its own button.
 * @param {(promptInstall: () => Promise<'accepted'|'dismissed'|'unavailable'>) => void} [onAvailable]
 *   called (with the prompt function) every time installation becomes available — also right after
 *   this call (in a microtask) when the offer arrived earlier.
 * @param {{ onInstalled?: () => void }} [options] onInstalled: the app was installed (`appinstalled`).
 * @returns {() => Promise<'accepted'|'dismissed'|'unavailable'>} promptInstall: shows the browser's
 *   install dialog; call it from a user gesture (click). 'unavailable' when there is no pending offer.
 */
export function listenInstallPrompt(onAvailable, options = {}) {
  const { onInstalled } = options || {};
  if (typeof onAvailable === 'function' && !install.availableListeners.has(onAvailable)) {
    install.availableListeners.add(onAvailable);
    if (install.deferred) {
      queueMicrotask(() => {
        if (install.deferred) safeCall(onAvailable, promptInstall);
      });
    }
  }
  if (typeof onInstalled === 'function') install.installedListeners.add(onInstalled);
  return promptInstall;
}

/**
 * Whether the browser's install dialog can be shown right now.
 * @returns {boolean}
 */
export function isInstallAvailable() {
  return Boolean(install.deferred);
}

/**
 * Whether the app runs installed (standalone / fullscreen / minimal-ui window, or iOS home screen).
 * @returns {boolean}
 */
export function isStandalone() {
  try {
    if (typeof window === 'undefined' || !window) return false;
    if (typeof window.matchMedia === 'function') {
      for (const mode of ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay']) {
        const query = window.matchMedia(`(display-mode: ${mode})`);
        if (query && query.matches) return true;
      }
    }
    return Boolean(window.navigator && window.navigator.standalone === true);
  } catch {
    return false;
  }
}

async function promptInstall() {
  const event = install.deferred;
  if (!event || typeof event.prompt !== 'function') return 'unavailable';
  install.deferred = null; // a BeforeInstallPromptEvent can be used only once
  try {
    await event.prompt();
  } catch (err) {
    // Usually NotAllowedError (not called from a user gesture): keep the offer for a later click.
    if (!install.deferred) install.deferred = event;
    console.warn('[pwa] Install prompt failed:', err);
    return 'unavailable';
  }
  try {
    const choice = await event.userChoice;
    return choice && choice.outcome === 'accepted' ? 'accepted' : 'dismissed';
  } catch {
    return 'dismissed';
  }
}

function onBeforeInstallPrompt(event) {
  try {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
  } catch {
    // ignore
  }
  install.deferred = event;
  for (const listener of install.availableListeners) safeCall(listener, promptInstall);
}

function onAppInstalled() {
  install.deferred = null;
  for (const listener of install.installedListeners) safeCall(listener);
}

// ---------------------------------------------------------------------------------------------
// Helpers

function getContainer() {
  try {
    if (typeof navigator === 'undefined' || !navigator) return null;
    const container = navigator.serviceWorker;
    return container && typeof container.register === 'function' ? container : null;
  } catch {
    return null;
  }
}

function isHttpPage() {
  try {
    if (typeof location === 'undefined' || !location) return false;
    const protocol = String(location.protocol || '');
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function pageLoaded() {
  if (typeof document === 'undefined' || !document || document.readyState === 'complete') return Promise.resolve();
  if (typeof window === 'undefined' || !window || typeof window.addEventListener !== 'function') return Promise.resolve();
  return new Promise((resolve) => {
    let timer = null;
    const done = () => {
      window.removeEventListener('load', done);
      if (timer !== null) clearTimeout(timer);
      resolve();
    };
    window.addEventListener('load', done);
    timer = setTimeout(done, LOAD_WAIT_LIMIT_MS);
    unrefTimer(timer);
  });
}

function reloadPage(pageLocation) {
  try {
    if (pageLocation && typeof pageLocation.reload === 'function') pageLocation.reload();
  } catch {
    // ignore
  }
}

function safeCall(fn, ...args) {
  try {
    const result = fn(...args);
    if (result && typeof result.catch === 'function') {
      result.catch((err) => console.error('[pwa] Callback failed:', err));
    }
  } catch (err) {
    console.error('[pwa] Callback failed:', err);
  }
}

/** Node returns Timeout objects; never let a timer keep a Node process (tests) alive. */
function unrefTimer(timer) {
  if (timer && typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
}

// Early capture: the install offer can arrive before main.js calls listenInstallPrompt().
if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
  try {
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
  } catch {
    // ignore
  }
}
