// Tests for sw.js: the classic service worker script runs in a node:vm sandbox with fake
// CacheStorage, fetch and lifecycle events (no browser, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SW_SOURCE = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ORIGIN = 'https://example.test';
const SCOPE = `${ORIGIN}/app/`;
// The version is bumped on every release: read it from sw.js instead of hardcoding it.
const VERSION = /const CACHE_VERSION = '([^']+)'/.exec(SW_SOURCE)?.[1] ?? 'unknown';
const CACHE_NAME = `${VERSION}@${SCOPE}`;

/** App shell per docs/ARCHITECTURE.md sections 2 and 4.14 (no tests, docs, tools or sw.js). */
const EXPECTED_SHELL = [
  './', './index.html', './manifest.webmanifest', './css/app.css', './js/main.js', './js/pwa.js',
  './js/obd/pids.js', './js/obd/dtc.js', './js/obd/dtc-db.js', './js/obd/obd.js', './js/obd/fuel.js', './js/obd/trip-sample.js',
  './js/elm/parse.js', './js/elm/elm327.js', './js/elm/identify.js',
  './js/sim/simulator.js', './js/transport/sim.js', './js/transport/serial.js', './js/transport/ble.js',
  './js/transport/util.js', './js/transport/android.js',
  './js/data/streamer.js', './js/data/legacy.js', './js/data/report.js', './js/data/stats.js', './js/data/settings.js',
  './js/ui/chart.js', './js/ui/chart-math.js', './js/ui/dom.js', './js/ui/connect-view.js',
  './js/ui/dashboard-view.js', './js/ui/charts-view.js', './js/ui/dtc-view.js', './js/ui/trip-view.js',
  './js/ui/terminal-view.js', './js/ui/settings-view.js', './js/ui/diag-wizard.js', './js/ui/gauges.js',
  './js/ui/device-picker.js', './js/ui/integration-card.js', './js/data/sync.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/icon.svg',
].map((p) => new URL(p, SCOPE).href);

// ---------------------------------------------------------------------------------------------
// Fakes

class FakeCache {
  constructor() {
    this.entries = new Map();
    this.putLog = [];
  }

  static keyOf(input) {
    return typeof input === 'string' ? input : input.url;
  }

  async put(request, response) {
    const key = FakeCache.keyOf(request);
    const redirected = response.redirected;
    const body = await response.arrayBuffer();
    this.putLog.push({ key, redirected, status: response.status });
    this.entries.set(key, { status: response.status, headers: [...response.headers], body });
  }

  async match(request) {
    const entry = this.entries.get(FakeCache.keyOf(request));
    if (!entry) return undefined;
    return new Response(entry.body.slice(0), { status: entry.status, headers: entry.headers });
  }

  async delete(request) {
    return this.entries.delete(FakeCache.keyOf(request));
  }

  async text(key) {
    const response = await this.match(key);
    return response ? response.text() : undefined;
  }
}

class FakeCacheStorage {
  constructor() {
    this.stores = new Map();
  }

  async open(name) {
    if (!this.stores.has(name)) this.stores.set(name, new FakeCache());
    return this.stores.get(name);
  }

  async keys() {
    return [...this.stores.keys()];
  }

  async delete(name) {
    return this.stores.delete(name);
  }
}

const offline = async () => {
  throw new TypeError('Failed to fetch');
};

/** Loads sw.js in a fresh sandbox. `timeScale` multiplies every setTimeout delay. */
function loadWorker({ fetch: fetchImpl = offline, timeScale = 1 } = {}) {
  const listeners = {};
  const calls = { skipWaiting: 0, claim: 0, preload: 0 };
  const warnings = [];
  const fetchLog = [];
  const caches = new FakeCacheStorage();
  const sandbox = {
    console: {
      log() {},
      info() {},
      warn: (...args) => warnings.push(args.map(String).join(' ')),
      error: (...args) => warnings.push(args.map(String).join(' ')),
    },
    URL,
    Response,
    Request,
    Headers,
    AbortController,
    setTimeout: (fn, ms, ...args) => setTimeout(fn, Math.max(0, (Number(ms) || 0) * timeScale), ...args),
    clearTimeout,
    caches,
    fetch: (input, init) => {
      fetchLog.push({ url: typeof input === 'string' ? input : input.url, init });
      return fetchImpl(input, init);
    },
    location: { href: `${SCOPE}sw.js`, origin: ORIGIN, pathname: '/app/sw.js' },
    registration: {
      scope: SCOPE,
      navigationPreload: {
        enable: async () => {
          calls.preload += 1;
        },
      },
    },
    clients: {
      claim: async () => {
        calls.claim += 1;
      },
    },
    skipWaiting: async () => {
      calls.skipWaiting += 1;
    },
    addEventListener(type, fn) {
      (listeners[type] ||= []).push(fn);
    },
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SW_SOURCE, sandbox, { filename: 'sw.js' });
  return { listeners, calls, warnings, fetchLog, caches, sandbox };
}

/** Dispatches an ExtendableEvent-like event and waits for every waitUntil() promise. */
async function runExtendable(worker, type, props = {}) {
  const pending = [];
  const event = {
    ...props,
    waitUntil(promise) {
      pending.push(Promise.resolve(promise));
    },
  };
  for (const listener of worker.listeners[type] || []) listener(event);
  await Promise.all(pending);
  return event;
}

function dispatchFetch(worker, request, { preloadResponse } = {}) {
  let response = null;
  const pending = [];
  const event = {
    request,
    preloadResponse: preloadResponse ?? Promise.resolve(undefined),
    respondWith(promise) {
      assert.equal(response, null, 'respondWith() called twice');
      response = Promise.resolve(promise);
    },
    waitUntil(promise) {
      pending.push(Promise.resolve(promise));
    },
  };
  for (const listener of worker.listeners.fetch || []) listener(event);
  return {
    handled: response !== null,
    response,
    async settled() {
      if (response) await response;
      await Promise.all(pending);
    },
  };
}

function navigation(url) {
  return { url, method: 'GET', mode: 'navigate', destination: 'document', headers: new Headers() };
}

/** Objects created inside the vm have another realm's prototypes: compare them as plain JSON. */
const plain = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------------------------------------
// Lifecycle

test('sw.js registers install, activate, fetch and message listeners', () => {
  const worker = loadWorker();
  for (const type of ['install', 'activate', 'fetch', 'message']) {
    assert.equal(worker.listeners[type]?.length, 1, `listener for ${type}`);
  }
});

test('install precaches every app-shell file individually and tolerates missing/offline files', async () => {
  const missing = new URL('./js/ui/gauges.js', SCOPE).href;
  const flaky = new URL('./js/obd/dtc-db.js', SCOPE).href;
  let flakyCalls = 0;
  const worker = loadWorker({
    fetch: async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === missing) return new Response('não existe', { status: 404 });
      if (url === flaky) {
        flakyCalls += 1;
        throw new TypeError('Failed to fetch');
      }
      return new Response(`conteúdo de ${url}`, { status: 200 });
    },
  });

  await runExtendable(worker, 'install'); // must resolve despite the failures

  const fetched = [...new Set(worker.fetchLog.map((entry) => entry.url))].sort();
  assert.deepEqual(fetched, [...EXPECTED_SHELL].sort());
  assert.ok(worker.fetchLog.every((entry) => entry.init?.cache === 'no-cache'), 'precache revalidates the HTTP cache');
  assert.equal(flakyCalls, 2, 'a network error is retried once');

  const cache = worker.caches.stores.get(CACHE_NAME);
  assert.ok(cache, `cache ${CACHE_NAME} created`);
  assert.equal(cache.entries.size, EXPECTED_SHELL.length - 2);
  assert.equal(cache.entries.has(missing), false);
  assert.equal(cache.entries.has(flaky), false);
  assert.equal(await cache.text(`${SCOPE}js/main.js`), `conteúdo de ${SCOPE}js/main.js`);
  assert.equal(worker.calls.skipWaiting, 0, 'updates wait for the user (SKIP_WAITING)');
  assert.match(worker.warnings.join('\n'), /gauges\.js/);
});

test('install gives up on a stalled download (no headers, or a body that stops) instead of hanging', async () => {
  const noHeaders = `${SCOPE}js/data/streamer.js`;
  const stuckBody = `${SCOPE}js/data/report.js`;
  const aborted = () => new DOMException('The operation was aborted.', 'AbortError');
  const worker = loadWorker({
    timeScale: 0.001, // DOWNLOAD_TIMEOUT_MS of 30 s becomes 30 ms
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      assert.ok(init?.signal, 'downloads carry an abort signal');
      if (url === noHeaders) {
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(aborted())));
      }
      if (url === stuckBody) {
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('export const meio'));
            init.signal.addEventListener('abort', () => controller.error(aborted()));
          },
        });
        return Promise.resolve(new Response(body, { status: 200 }));
      }
      return Promise.resolve(new Response('ok'));
    },
  });

  await runExtendable(worker, 'install');

  const cache = worker.caches.stores.get(CACHE_NAME);
  assert.equal(cache.entries.has(noHeaders), false);
  assert.equal(cache.entries.has(stuckBody), false);
  assert.equal(cache.entries.size, EXPECTED_SHELL.length - 2);
  assert.equal(worker.fetchLog.filter((entry) => entry.url === noHeaders).length, 1, 'a timeout is not retried');
  assert.match(worker.warnings.join('\n'), /streamer\.js.*report\.js|report\.js.*streamer\.js/);
});

test('install never fails when CacheStorage is unavailable', async () => {
  const worker = loadWorker({ fetch: async () => new Response('x') });
  worker.caches.open = async () => {
    throw new DOMException('Storage disabled', 'SecurityError');
  };
  await runExtendable(worker, 'install');
  assert.equal(worker.fetchLog.length, 0);
});

test('install stores redirected responses as clean (non-redirected) responses', async () => {
  const worker = loadWorker({
    fetch: async () => {
      const response = new Response('<html>app</html>', { status: 200 });
      Object.defineProperty(response, 'redirected', { value: true });
      return response;
    },
  });
  await runExtendable(worker, 'install');
  const cache = worker.caches.stores.get(CACHE_NAME);
  assert.equal(cache.putLog.length, EXPECTED_SHELL.length);
  assert.ok(cache.putLog.every((entry) => entry.redirected === false));
  assert.equal(await cache.text(`${SCOPE}index.html`), '<html>app</html>');
});

test('activate deletes only this app\'s other versions for the same scope, enables preload, claims clients', async () => {
  const worker = loadWorker();
  const otherScope = `obd-livre-v0@${ORIGIN}/outro-deploy/`;
  for (const name of [`obd-livre-v0@${SCOPE}`, `obd-livre-v2-beta@${SCOPE}`, CACHE_NAME, otherScope, 'outro-app-v3']) {
    await worker.caches.open(name);
  }
  await runExtendable(worker, 'activate');
  assert.deepEqual((await worker.caches.keys()).sort(), [CACHE_NAME, otherScope, 'outro-app-v3'].sort());
  assert.equal(worker.calls.claim, 1);
  assert.equal(worker.calls.preload, 1);
});

test('activate survives CacheStorage and preload failures', async () => {
  const worker = loadWorker();
  worker.caches.keys = async () => {
    throw new Error('broken storage');
  };
  worker.sandbox.registration.navigationPreload.enable = async () => {
    throw new DOMException('not supported', 'NotSupportedError');
  };
  await runExtendable(worker, 'activate');
  assert.equal(worker.calls.claim, 1);

  const noPreload = loadWorker();
  delete noPreload.sandbox.registration.navigationPreload;
  await runExtendable(noPreload, 'activate');
  assert.equal(noPreload.calls.claim, 1);
});

// ---------------------------------------------------------------------------------------------
// Messages

test('SKIP_WAITING (object or string) activates the waiting worker; other messages are ignored', async () => {
  const worker = loadWorker();
  await runExtendable(worker, 'message', { data: { type: 'SKIP_WAITING' } });
  await runExtendable(worker, 'message', { data: 'SKIP_WAITING' });
  assert.equal(worker.calls.skipWaiting, 2);
  for (const data of [null, undefined, 42, 'olá', [], { type: 'OUTRO' }, { type: 'CACHE_URLS', urls: 'não é lista' }]) {
    await runExtendable(worker, 'message', { data });
  }
  assert.equal(worker.calls.skipWaiting, 2);
  assert.equal(worker.fetchLog.length, 0);
});

test('GET_VERSION replies through the message port, or to the source client', async () => {
  const worker = loadWorker();
  const replies = [];
  await runExtendable(worker, 'message', {
    data: { type: 'GET_VERSION' },
    ports: [{ postMessage: (message) => replies.push(message) }],
  });
  await runExtendable(worker, 'message', {
    data: 'GET_VERSION',
    ports: [],
    source: { postMessage: (message) => replies.push(message) },
  });
  assert.deepEqual(plain(replies), [
    { type: 'VERSION', version: VERSION },
    { type: 'VERSION', version: VERSION },
  ]);
});

test('CACHE_URLS caches missing same-origin URLs inside the scope only, without overwriting', async () => {
  const worker = loadWorker({
    fetch: async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === `${SCOPE}js/extra.js`) return new Response('extra');
      if (url === `${SCOPE}js/rel.js`) return new Response('rel');
      if (url === `${SCOPE}css/app.css`) return new Response('css nova');
      return new Response('não existe', { status: 404 });
    },
  });
  const cache = await worker.caches.open(CACHE_NAME);
  await cache.put(`${SCOPE}css/app.css`, new Response('css antiga'));

  await runExtendable(worker, 'message', {
    data: {
      type: 'CACHE_URLS',
      urls: [
        `${SCOPE}js/extra.js`,
        `${SCOPE}js/extra.js#trecho`,
        './js/rel.js',
        `${SCOPE}css/app.css`,
        'https://cdn.example.org/lib.js',
        `${ORIGIN}/outro-app/x.js`,
        `${SCOPE}sw.js`,
        'javascript:alert(1)',
        42,
        null,
        `${SCOPE}faltando.js`,
      ],
    },
  });

  assert.deepEqual(
    worker.fetchLog.map((entry) => entry.url).sort(),
    [`${SCOPE}faltando.js`, `${SCOPE}js/extra.js`, `${SCOPE}js/rel.js`].sort(),
  );
  assert.equal(await cache.text(`${SCOPE}js/extra.js`), 'extra');
  assert.equal(await cache.text(`${SCOPE}js/rel.js`), 'rel');
  assert.equal(await cache.text(`${SCOPE}css/app.css`), 'css antiga', 'existing entries are not refetched');
  assert.equal(await cache.match(`${SCOPE}faltando.js`), undefined, '404 is not cached');
});

test('CACHE_URLS accepts at most 200 URLs per message', async () => {
  const worker = loadWorker({ fetch: async () => new Response('x') });
  const urls = Array.from({ length: 250 }, (_, i) => `${SCOPE}f${i}.js`);
  await runExtendable(worker, 'message', { data: { type: 'CACHE_URLS', urls } });
  assert.equal(worker.fetchLog.length, 200);
});

// ---------------------------------------------------------------------------------------------
// Fetch routing

test('non-GET, cross-origin, out-of-scope, Range and sw.js requests are left to the browser', () => {
  const worker = loadWorker({
    fetch: async () => {
      throw new Error('must not fetch');
    },
  });
  const requests = [
    new Request(`${SCOPE}js/main.js`, { method: 'POST', body: 'x' }),
    new Request(`${SCOPE}js/main.js`, { method: 'HEAD' }),
    new Request('https://cdn.example.org/lib.js'),
    new Request('http://example.test/app/js/main.js'),
    new Request(`${ORIGIN}/outro-app/main.js`),
    new Request(`${ORIGIN}/app`),
    new Request(`${SCOPE}sw.js`),
    new Request(`${SCOPE}video.mp4`, { headers: { Range: 'bytes=0-99' } }),
    { url: 'not a url', method: 'GET', mode: 'cors', headers: new Headers() },
    navigation(`${ORIGIN}/outro-app/`),
  ];
  for (const request of requests) {
    assert.equal(dispatchFetch(worker, request).handled, false, `${request.method} ${request.url}`);
  }
});

test('navigation: network first, refreshing the offline copies of ./ and ./index.html', async () => {
  const worker = loadWorker({
    fetch: async () => new Response('<html>v2</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
  });
  const nav = dispatchFetch(worker, navigation(`${SCOPE}?simulador=1`));
  assert.equal(nav.handled, true);
  assert.equal(await (await nav.response).text(), '<html>v2</html>');
  await nav.settled();
  const cache = worker.caches.stores.get(CACHE_NAME);
  assert.equal(await cache.text(SCOPE), '<html>v2</html>');
  assert.equal(await cache.text(`${SCOPE}index.html`), '<html>v2</html>');
  assert.equal(cache.entries.has(`${SCOPE}?simulador=1`), false, 'query strings do not create copies');
});

test('navigation: offline falls back to the cached page, then to ./index.html', async () => {
  const worker = loadWorker({ fetch: offline });
  const cache = await worker.caches.open(CACHE_NAME);
  await cache.put(`${SCOPE}index.html`, new Response('<html>index salvo</html>'));
  await cache.put(`${SCOPE}docs/pagina.html`, new Response('<html>página</html>'));

  assert.equal(await (await dispatchFetch(worker, navigation(SCOPE)).response).text(), '<html>index salvo</html>');
  assert.equal(
    await (await dispatchFetch(worker, navigation(`${SCOPE}docs/pagina.html?x=1`)).response).text(),
    '<html>página</html>',
  );
  assert.equal(await (await dispatchFetch(worker, navigation(`${SCOPE}qualquer/rota`)).response).text(), '<html>index salvo</html>');
});

test('navigation: offline with nothing cached answers a pt-BR offline page (503)', async () => {
  const worker = loadWorker({ fetch: offline });
  const nav = dispatchFetch(worker, navigation(SCOPE));
  const response = await nav.response;
  await nav.settled();
  assert.equal(response.status, 503);
  assert.match(response.headers.get('content-type'), /^text\/html/);
  const html = await response.text();
  assert.match(html, /<html lang="pt-BR">/);
  assert.match(html, /sem conexão/i);
  assert.ok(html.includes(`href="${SCOPE}"`), 'retry link points to the app root');
});

test('navigation: uses the navigation preload response when available', async () => {
  const worker = loadWorker({
    fetch: async () => {
      throw new Error('fetch must not be called when the preload response exists');
    },
  });
  const nav = dispatchFetch(worker, navigation(SCOPE), {
    preloadResponse: Promise.resolve(new Response('<html>preload</html>')),
  });
  assert.equal(await (await nav.response).text(), '<html>preload</html>');
  await nav.settled();
  assert.equal(worker.fetchLog.length, 0);
  assert.equal(await worker.caches.stores.get(CACHE_NAME).text(SCOPE), '<html>preload</html>');
});

test('navigation: weak signal serves the cached page after the timeout and still updates it', async () => {
  let release;
  const slow = new Promise((resolve) => {
    release = resolve;
  });
  const worker = loadWorker({ timeScale: 0.001, fetch: () => slow });
  const cache = await worker.caches.open(CACHE_NAME);
  await cache.put(SCOPE, new Response('<html>antiga</html>'));

  const nav = dispatchFetch(worker, navigation(SCOPE));
  assert.equal(await (await nav.response).text(), '<html>antiga</html>');
  release(new Response('<html>nova</html>'));
  await nav.settled();
  assert.equal(await cache.text(SCOPE), '<html>nova</html>');
  assert.equal(await cache.text(`${SCOPE}index.html`), '<html>nova</html>');
});

test('navigation: weak signal and nothing cached keeps waiting for the network', async () => {
  const worker = loadWorker({
    timeScale: 0.001,
    fetch: () => new Promise((resolve) => setTimeout(() => resolve(new Response('<html>demorou</html>')), 40)),
  });
  const nav = dispatchFetch(worker, navigation(SCOPE));
  assert.equal(await (await nav.response).text(), '<html>demorou</html>');
  await nav.settled();
});

test('navigation: a 5xx from the server prefers the offline copy and is never cached', async () => {
  const worker = loadWorker({ fetch: async () => new Response('erro', { status: 502 }) });
  const cache = await worker.caches.open(CACHE_NAME);
  await cache.put(`${SCOPE}index.html`, new Response('<html>salvo</html>'));
  const nav = dispatchFetch(worker, navigation(SCOPE));
  assert.equal(await (await nav.response).text(), '<html>salvo</html>');
  await nav.settled();
  assert.equal(await cache.text(`${SCOPE}index.html`), '<html>salvo</html>');
  assert.equal(cache.entries.has(SCOPE), false);
});

test('navigation: a 404 from the server is returned as is', async () => {
  const worker = loadWorker({ fetch: async () => new Response('não existe', { status: 404 }) });
  const cache = await worker.caches.open(CACHE_NAME);
  await cache.put(`${SCOPE}index.html`, new Response('<html>salvo</html>'));
  const nav = dispatchFetch(worker, navigation(`${SCOPE}nao-existe.html`));
  assert.equal((await nav.response).status, 404);
  await nav.settled();
  assert.equal(cache.entries.has(`${SCOPE}nao-existe.html`), false);
});

test('assets: stale-while-revalidate serves the cache first and refreshes it in the background', async () => {
  const worker = loadWorker({ fetch: async () => new Response('código v2') });
  const cache = await worker.caches.open(CACHE_NAME);
  const url = `${SCOPE}js/main.js`;
  await cache.put(url, new Response('código v1'));

  const first = dispatchFetch(worker, new Request(url));
  assert.equal(first.handled, true);
  assert.equal(await (await first.response).text(), 'código v1');
  await first.settled();
  assert.equal(await cache.text(url), 'código v2');

  const second = dispatchFetch(worker, new Request(url));
  assert.equal(await (await second.response).text(), 'código v2');
  await second.settled();
});

test('assets: cache miss goes to the network and stores successful responses only', async () => {
  const worker = loadWorker({
    fetch: async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === `${SCOPE}js/a.js`) return new Response('A');
      if (url === `${SCOPE}js/erro.js`) return new Response('falha', { status: 500 });
      return new Response('não existe', { status: 404 });
    },
  });
  const cache = await worker.caches.open(CACHE_NAME);

  const a = dispatchFetch(worker, new Request(`${SCOPE}js/a.js`));
  assert.equal(await (await a.response).text(), 'A');
  await a.settled();
  assert.equal(await cache.text(`${SCOPE}js/a.js`), 'A');

  for (const [file, status] of [['js/faltando.js', 404], ['js/erro.js', 500]]) {
    const result = dispatchFetch(worker, new Request(`${SCOPE}${file}`));
    assert.equal((await result.response).status, status);
    await result.settled();
    assert.equal(cache.entries.has(`${SCOPE}${file}`), false);
  }
});

test('assets: offline serves the cache, and answers 504 (pt-BR) for files never cached', async () => {
  const worker = loadWorker({ fetch: offline });
  const cache = await worker.caches.open(CACHE_NAME);
  await cache.put(`${SCOPE}js/main.js`, new Response('código salvo'));

  const hit = dispatchFetch(worker, new Request(`${SCOPE}js/main.js`));
  assert.equal(await (await hit.response).text(), 'código salvo');
  await hit.settled(); // the failed background refresh must not reject

  const miss = dispatchFetch(worker, new Request(`${SCOPE}js/nunca.js`));
  const response = await miss.response;
  await miss.settled();
  assert.equal(response.status, 504);
  assert.match(await response.text(), /Sem conexão/);
});

test('assets: a synchronous fetch() throw falls back like a network error', async () => {
  const worker = loadWorker({
    fetch: () => {
      throw new TypeError('Invalid request');
    },
  });
  const result = dispatchFetch(worker, new Request(`${SCOPE}js/x.js`));
  assert.equal((await result.response).status, 504);
  await result.settled();
});

// ---------------------------------------------------------------------------------------------
// Informational: files present on disk but missing from the precache list (does not fail; the
// worker still caches them at runtime and through CACHE_URLS).

test('precache list vs. app files on disk (informational)', async (t) => {
  const worker = loadWorker({ fetch: async () => new Response('x') });
  await runExtendable(worker, 'install');
  const precached = new Set(worker.fetchLog.map((entry) => entry.url.slice(SCOPE.length)));
  const onDisk = [];
  const walk = (dir) => {
    let names = [];
    try {
      names = readdirSync(path.join(PROJECT_ROOT, dir));
    } catch {
      return;
    }
    for (const name of names) {
      const rel = `${dir}/${name}`;
      if (statSync(path.join(PROJECT_ROOT, rel)).isDirectory()) walk(rel);
      else if (/\.(js|css)$/.test(name)) onDisk.push(rel);
    }
  };
  walk('js');
  walk('css');
  const notPrecached = onDisk.filter((rel) => !precached.has(rel));
  for (const rel of notPrecached) t.diagnostic(`not in the sw.js precache list: ${rel}`);
  assert.ok(Array.isArray(notPrecached));
});
