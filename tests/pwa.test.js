// Tests for js/pwa.js (with fake browser globals) and manifest.webmanifest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { readPngInfo } from '../tools/make-icons.mjs';

let importCounter = 0;
/** Fresh module instance per test (module state and the early install-prompt capture are per instance). */
const freshImport = () => import(`../js/pwa.js?case=${++importCounter}`);
const tick = () => new Promise((resolve) => setImmediate(resolve));

const APP = 'https://app.example/obd/';

// ---------------------------------------------------------------------------------------------
// Fake browser environment

class FakeWorker extends EventTarget {
  constructor(state = 'installing') {
    super();
    this.state = state;
    this.messages = [];
  }

  postMessage(message, transfer) {
    this.messages.push(message);
    if (this.onPost) this.onPost(message, transfer);
  }

  setState(state) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeRegistration extends EventTarget {
  constructor(scope) {
    super();
    this.scope = scope;
    this.installing = null;
    this.waiting = null;
    this.active = null;
    this.updateCalls = 0;
  }

  async update() {
    this.updateCalls += 1;
  }
}

class FakeContainer extends EventTarget {
  constructor(registration) {
    super();
    this.registration = registration;
    this.controller = null;
    this.registerCalls = [];
    this.ready = new Promise((resolve) => {
      this.resolveReady = () => resolve(registration);
    });
  }

  async register(url, options) {
    this.registerCalls.push({ url: String(url), options });
    return this.registration;
  }

  async getRegistration() {
    return this.registration;
  }
}

function installGlobals(values) {
  const saved = [];
  for (const [key, value] of Object.entries(values)) {
    saved.push([key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true, enumerable: true });
  }
  return () => {
    for (const [key, descriptor] of saved.reverse()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
}

/** Installs window/document/location/navigator fakes; call env.restore() when done. */
function browser({ protocol = 'https:', readyState = 'complete', serviceWorker = true, elements = [] } = {}) {
  const registration = new FakeRegistration(APP);
  const container = new FakeContainer(registration);
  const win = new EventTarget();
  const loc = {
    protocol,
    href: protocol === 'file:' ? 'file:///C:/obd-livre/index.html' : APP,
    reloads: 0,
    reload() {
      this.reloads += 1;
    },
  };
  const doc = { readyState, querySelectorAll: () => elements };
  const nav = serviceWorker ? { serviceWorker: container } : {};
  const restore = installGlobals({ window: win, document: doc, location: loc, navigator: nav });
  return { registration, container, win, loc, doc, restore };
}

function installEvent(outcome, { promptError } = {}) {
  const event = new Event('beforeinstallprompt', { cancelable: true });
  event.promptCalls = 0;
  event.prompt = async () => {
    event.promptCalls += 1;
    if (promptError) throw promptError;
  };
  event.userChoice = Promise.resolve({ outcome, platform: 'web' });
  return event;
}

// ---------------------------------------------------------------------------------------------
// Degraded environments

test('imports cleanly in Node and degrades to no-ops without browser support', async () => {
  const pwa = await freshImport();
  assert.equal(await pwa.registerServiceWorker({ onUpdateReady: () => assert.fail('no update in Node') }), null);
  assert.equal(await pwa.registerServiceWorker(null), null, 'null options tolerated');
  assert.equal(await pwa.applyUpdate(), false);
  assert.equal(await pwa.checkForUpdate(), false);
  assert.equal(await pwa.getServiceWorkerVersion(), null);
  assert.equal(pwa.isStandalone(), false);
  assert.equal(pwa.isInstallAvailable(), false);
  const promptInstall = pwa.listenInstallPrompt(() => assert.fail('no install offer in Node'));
  assert.equal(typeof promptInstall, 'function');
  assert.equal(await promptInstall(), 'unavailable');
  assert.equal(typeof pwa.listenInstallPrompt(), 'function', 'callback is optional');
});

test('does not register on file: pages or without service worker support', async () => {
  const fileEnv = browser({ protocol: 'file:' });
  try {
    const pwa = await freshImport();
    assert.equal(await pwa.registerServiceWorker(), null);
    assert.equal(fileEnv.container.registerCalls.length, 0);
  } finally {
    fileEnv.restore();
  }
  const noSw = browser({ serviceWorker: false });
  try {
    const pwa = await freshImport();
    assert.equal(await pwa.registerServiceWorker(), null);
  } finally {
    noSw.restore();
  }
});

test('a failing registration resolves null instead of rejecting', async (t) => {
  const env = browser();
  t.mock.method(console, 'warn', () => {});
  try {
    env.container.register = async () => {
      throw new DOMException('Bad script', 'SecurityError');
    };
    const pwa = await freshImport();
    assert.equal(await pwa.registerServiceWorker(), null);
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------------------------
// Registration and updates

test('registers ../sw.js with the app root as scope, only after the page has loaded, once', async () => {
  const env = browser({ readyState: 'loading' });
  try {
    const pwa = await freshImport();
    const pending = pwa.registerServiceWorker();
    await tick();
    assert.equal(env.container.registerCalls.length, 0, 'waits for window load');
    env.win.dispatchEvent(new Event('load'));
    assert.equal(await pending, env.registration);

    assert.equal(env.container.registerCalls.length, 1);
    const { url, options } = env.container.registerCalls[0];
    assert.equal(url, new URL('../sw.js', import.meta.url).href, 'sw.js next to index.html');
    assert.equal(options.scope, new URL('./', url).href);
    assert.equal(options.updateViaCache, 'none');

    assert.equal(await pwa.registerServiceWorker(), env.registration);
    assert.equal(env.container.registerCalls.length, 1, 'idempotent');
  } finally {
    env.restore();
  }
});

test('an update already waiting is reported once; applyUpdate() sends SKIP_WAITING and reloads once', async () => {
  const env = browser();
  try {
    const active = new FakeWorker('activated');
    const waiting = new FakeWorker('installed');
    env.registration.active = active;
    env.registration.waiting = waiting;
    env.container.controller = active;
    const pwa = await freshImport();

    const seen = [];
    await pwa.registerServiceWorker({ onUpdateReady: (apply) => seen.push(apply) });
    assert.equal(seen.length, 1);
    assert.equal(seen[0], pwa.applyUpdate, 'the callback receives applyUpdate');

    let late = 0;
    pwa.registerServiceWorker({ onUpdateReady: () => (late += 1) });
    await tick();
    assert.equal(late, 1, 'listeners added later still hear about the pending update');

    assert.equal(await pwa.applyUpdate(), true);
    assert.deepEqual(waiting.messages, [{ type: 'SKIP_WAITING' }]);
    env.container.dispatchEvent(new Event('controllerchange'));
    env.container.dispatchEvent(new Event('controllerchange'));
    assert.equal(env.loc.reloads, 1);
    assert.equal(seen.length, 1);
  } finally {
    env.restore();
  }
});

test('an update found while the app is open is reported when it finishes installing', async () => {
  const env = browser();
  try {
    env.registration.active = new FakeWorker('activated');
    const pwa = await freshImport();
    let updates = 0;
    let offline = 0;
    await pwa.registerServiceWorker({ onUpdateReady: () => (updates += 1), onOfflineReady: () => (offline += 1) });

    const next = new FakeWorker('installing');
    env.registration.installing = next;
    env.registration.dispatchEvent(new Event('updatefound'));
    assert.equal(updates, 0);
    env.registration.installing = null;
    env.registration.waiting = next;
    next.setState('installed');
    next.setState('installed');
    assert.equal(updates, 1, 'reported exactly once');
    assert.equal(offline, 0);

    env.container.dispatchEvent(new Event('controllerchange'));
    assert.equal(env.loc.reloads, 0, 'no reload unless applyUpdate() was called');
  } finally {
    env.restore();
  }
});

test('first install reports offline readiness and never reloads the page', async () => {
  const env = browser();
  try {
    const first = new FakeWorker('installing');
    env.registration.installing = first;
    const pwa = await freshImport();
    let updates = 0;
    let offline = 0;
    await pwa.registerServiceWorker({ onUpdateReady: () => (updates += 1), onOfflineReady: () => (offline += 1) });

    first.setState('installed');
    first.setState('activating');
    env.registration.installing = null;
    env.registration.active = first;
    first.setState('activated');
    env.container.dispatchEvent(new Event('controllerchange')); // clients.claim()

    assert.equal(offline, 1);
    assert.equal(updates, 0);
    assert.equal(env.loc.reloads, 0);
    assert.equal(await pwa.applyUpdate(), false, 'nothing is waiting');
  } finally {
    env.restore();
  }
});

test('callbacks that throw do not break the update flow', async (t) => {
  const env = browser();
  t.mock.method(console, 'error', () => {});
  try {
    env.registration.active = new FakeWorker('activated');
    env.registration.waiting = new FakeWorker('installed');
    const pwa = await freshImport();
    let ok = 0;
    pwa.registerServiceWorker({
      onUpdateReady: () => {
        throw new Error('bug no callback');
      },
    });
    await pwa.registerServiceWorker({ onUpdateReady: () => (ok += 1) });
    await tick();
    assert.equal(ok, 1);
  } finally {
    env.restore();
  }
});

test('checkForUpdate() asks the registration to update and reports failures as false', async () => {
  const env = browser();
  try {
    const pwa = await freshImport();
    await pwa.registerServiceWorker();
    assert.equal(await pwa.checkForUpdate(), true);
    assert.equal(env.registration.updateCalls, 1);
    env.registration.update = async () => {
      throw new TypeError('offline');
    };
    assert.equal(await pwa.checkForUpdate(), false);
  } finally {
    env.restore();
  }
});

test('warms the worker cache with the same-origin files this page loaded', async (t) => {
  const env = browser({
    elements: [
      { src: `${APP}js/pwa.js` },
      { href: `${APP}manifest.webmanifest` },
      { href: 'https://fonts.example.com/x.css' },
      { src: '' },
    ],
  });
  t.mock.method(performance, 'getEntriesByType', (type) =>
    type === 'resource'
      ? [
          { name: `${APP}js/main.js` },
          { name: `${APP}css/app.css` },
          { name: `${APP}icons/icon.svg#marca` },
          { name: `${APP}sw.js` },
          { name: 'https://cdn.example.org/lib.js' },
          { name: 'https://app.example/outro-app/x.js' },
          { name: 'data:text/plain,oi' },
          {},
        ]
      : [],
  );
  try {
    const active = new FakeWorker('activated');
    env.registration.active = active;
    const pwa = await freshImport();
    await pwa.registerServiceWorker();
    env.container.resolveReady();
    await tick();
    const message = active.messages.find((m) => m && m.type === 'CACHE_URLS');
    assert.ok(message, 'CACHE_URLS sent to the active worker');
    assert.deepEqual(
      [...message.urls].sort(),
      [`${APP}css/app.css`, `${APP}icons/icon.svg`, `${APP}js/main.js`, `${APP}js/pwa.js`, `${APP}manifest.webmanifest`].sort(),
    );
  } finally {
    env.restore();
  }
});

test('getServiceWorkerVersion() asks the controlling worker over a MessageChannel', async () => {
  const env = browser();
  try {
    const pwa = await freshImport();
    env.container.controller = {
      postMessage(message, transfer) {
        assert.deepEqual(message, { type: 'GET_VERSION' });
        transfer[0].postMessage({ type: 'VERSION', version: 'obd-livre-v1' });
      },
    };
    assert.equal(await pwa.getServiceWorkerVersion(), 'obd-livre-v1');

    env.container.controller = { postMessage() {} }; // never answers
    assert.equal(await pwa.getServiceWorkerVersion({ timeoutMs: 20 }), null);

    env.container.controller = null;
    assert.equal(await pwa.getServiceWorkerVersion(), null);
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------------------------
// Install prompt

test('an install offer that arrives before listenInstallPrompt() is kept and prompted once', async () => {
  const env = browser();
  try {
    const pwa = await freshImport();
    const offer = installEvent('accepted');
    env.win.dispatchEvent(offer);
    assert.equal(offer.defaultPrevented, true, 'mini-infobar suppressed');
    assert.equal(pwa.isInstallAvailable(), true);

    const received = [];
    const promptInstall = pwa.listenInstallPrompt((fn) => received.push(fn));
    assert.equal(received.length, 0, 'notified asynchronously, after the return value is available');
    await tick();
    assert.deepEqual(received, [promptInstall]);

    assert.equal(await promptInstall(), 'accepted');
    assert.equal(offer.promptCalls, 1);
    assert.equal(pwa.isInstallAvailable(), false);
    assert.equal(await promptInstall(), 'unavailable', 'an offer can be used only once');
  } finally {
    env.restore();
  }
});

test('install prompt: blocked prompt keeps the offer, dismissal, new offers and appinstalled', async (t) => {
  const env = browser();
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  try {
    const pwa = await freshImport();
    const offers = [];
    let installed = 0;
    pwa.listenInstallPrompt(() => {
      throw new Error('bug no callback');
    });
    const promptInstall = pwa.listenInstallPrompt((fn) => offers.push(fn), { onInstalled: () => (installed += 1) });

    const blocked = installEvent('accepted', { promptError: new DOMException('No gesture', 'NotAllowedError') });
    env.win.dispatchEvent(blocked);
    assert.equal(offers.length, 1);
    assert.equal(await promptInstall(), 'unavailable');
    assert.equal(pwa.isInstallAvailable(), true, 'kept for a later click');

    blocked.prompt = async () => {
      blocked.promptCalls += 1;
    };
    blocked.userChoice = Promise.resolve({ outcome: 'dismissed', platform: 'web' });
    assert.equal(await promptInstall(), 'dismissed');
    assert.equal(pwa.isInstallAvailable(), false);

    env.win.dispatchEvent(installEvent('accepted'));
    assert.equal(offers.length, 2);
    assert.equal(pwa.isInstallAvailable(), true);
    env.win.dispatchEvent(new Event('appinstalled'));
    assert.equal(installed, 1);
    assert.equal(pwa.isInstallAvailable(), false);
  } finally {
    env.restore();
  }
});

test('isStandalone() detects installed display modes', async () => {
  const env = browser();
  try {
    const pwa = await freshImport();
    assert.equal(pwa.isStandalone(), false, 'no matchMedia');
    env.win.matchMedia = (query) => ({ matches: query === '(display-mode: standalone)' });
    assert.equal(pwa.isStandalone(), true);
    env.win.matchMedia = () => ({ matches: false });
    assert.equal(pwa.isStandalone(), false);
    env.win.navigator = { standalone: true };
    assert.equal(pwa.isStandalone(), true, 'iOS home screen');
    env.win.matchMedia = () => {
      throw new Error('broken');
    };
    assert.equal(pwa.isStandalone(), false);
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------------------------
// Manifest

test('manifest.webmanifest follows the contract and every icon exists with the declared size', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'OBD Livre');
  assert.equal(manifest.short_name, 'OBD Livre');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#0b1220');
  assert.equal(manifest.background_color, '#0b1220');
  assert.equal(manifest.lang, 'pt-BR');
  assert.equal(manifest.id, undefined, 'an "id" would resolve against the origin root and collide on github.io');

  const icons = manifest.icons;
  const find = (predicate) => icons.find(predicate);
  assert.ok(find((i) => i.sizes === '192x192' && i.type === 'image/png' && i.purpose === 'any'));
  assert.ok(find((i) => i.sizes === '512x512' && i.type === 'image/png' && i.purpose === 'any'));
  assert.ok(find((i) => i.sizes === '512x512' && i.type === 'image/png' && i.purpose === 'maskable'));
  assert.ok(find((i) => i.sizes === 'any' && i.type === 'image/svg+xml'));

  for (const icon of icons) {
    assert.ok(!icon.src.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(icon.src), `relative src: ${icon.src}`);
    const file = new URL(`../${icon.src}`, import.meta.url);
    assert.ok(existsSync(file), `${icon.src} exists`);
    if (icon.type === 'image/png') {
      const info = readPngInfo(readFileSync(file));
      assert.equal(`${info.width}x${info.height}`, icon.sizes, icon.src);
    }
  }
});
