// The app and the real OBD Livre API (server/) in one process, over real HTTP: the readings contract
// (POST /trips/{id}/readings, docs/API.md) end to end, the two halves that only ever ran apart.
//
// The phone collects a route with no network: the readings wait in memory only, and the server's
// /briefing says the window may still be missing trips. Coming back to the front with network is the
// cue that sends them (and that starts the service of the screen off again, so one cue drives both):
// each drive arrives once under its own id, the batch whose answer was lost on the way back is sent
// again with the same seq and becomes a duplicate (no reading stored twice), and the trips the server
// builds have the km and litres the app showed on screen for the same readings.
//
// Time: one manual clock drives the app (Date.now and the streamer's timers) and the server (its
// receipt times, its trip closing). It only moves when the test moves it, so no step depends on the
// machine being idle. tests/virtual-clock.js is not used here on purpose: it moves time on its own at
// every turn of the event loop, and with real sockets in flight it would run the 15 s timeout of a
// request before the answer arrives (its header says so). Waiting for an answer is waiting for I/O,
// turn by turn (setImmediate), never for a slice of real time.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/server.js';
import { App } from '../js/main.js';
import { saveSyncConfig } from '../js/data/sync.js';
import { onAppVisibility } from '../js/transport/android.js';

// The briefing's ready-made sentences carry dates in the server's time zone (see server.test.js).
process.env.TZ = 'America/Sao_Paulo';

const TOKEN = 'token-de-teste-0123456789abcdef';
const T0 = Date.UTC(2026, 11, 5, 8, 0, 0);
const MIN = 60_000;

globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const realNow = Date.now;
const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

/** Clock driven by the test: `advance(ms)` moves time and runs the timers that came due, in order. */
function manualClock(start) {
  let now = start;
  let seq = 0;
  const timers = new Set();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const timer = { at: now + Math.max(1, Number(ms) || 0), seq: seq++, fn };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
        if (!due) break;
        timers.delete(due);
        now = Math.max(now, due.at);
        due.fn();
      }
      now = until;
    },
  };
}

/** Enough DOM for the toasts of ui/dom.js, so the real paths can be exercised. */
function installFakeDom() {
  class FakeNode {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.textContent = '';
      this.className = '';
      this.style = {};
      this.dataset = {};
      this.classList = { add() {}, remove() {} };
    }
    append(...kids) { this.children.push(...kids); }
    setAttribute() {}
    addEventListener() {}
    remove() {}
  }
  globalThis.Node = FakeNode;
  globalThis.document = { body: new FakeNode('body'), createElement: (tag) => new FakeNode(tag) };
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
}

/** Timers created during the test do not outlive it (a toast holds one for up to 9 s). */
function dropPendingTimers(t) {
  const real = globalThis.setTimeout;
  const ids = [];
  globalThis.setTimeout = (...args) => {
    const id = real(...args);
    ids.push(id);
    return id;
  };
  t.after(() => {
    globalThis.setTimeout = real;
    for (const id of ids) clearTimeout(id);
  });
}

/**
 * window.AndroidBackground like the Java bridge: start() is answered at once and the promotion to
 * the foreground happens afterwards, reporting the state it reached (see background-recording.test.js).
 */
function installBridge() {
  const calls = [];
  const bridge = {
    calls,
    running: false,
    status() {
      return JSON.stringify({ supported: true, running: bridge.running, notifications: true, sdk: 35 });
    },
    start() {
      calls.push('start');
      setImmediate(() => {
        bridge.running = true;
        globalThis.__obdNative?.('background-state', { running: true });
      });
      return JSON.stringify({ ok: true });
    },
    stop() {
      calls.push('stop');
      if (!bridge.running) return;
      bridge.running = false;
      globalThis.__obdNative?.('background-state', { running: false });
    },
  };
  globalThis.AndroidBackground = bridge;
  return bridge;
}

/** Lets pending promises, native events and socket I/O move on: turns of the event loop, no time. */
const settle = async (turns = 20) => {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * Safety net in REAL time, never the test's clock: sending is real HTTP to the real server, so how
 * many turns of the event loop an answer takes depends on the machine. Nothing here waits for it
 * to pass; it only turns a hang into a failure instead of a cancelled test.
 */
const REAL_LIMIT_MS = 10_000;

/**
 * `promise`, or a failure naming `what` if REAL_LIMIT_MS of real time pass with no progress: the
 * limit restarts whenever `progress()` changes (one more batch reached the server), so a slow
 * machine sending many batches never trips it; only a hang does.
 */
async function within(promise, what, progress = () => 0) {
  let timer;
  const limit = new Promise((_, reject) => {
    let seen = progress();
    let last = performance.now();
    const check = () => {
      if (progress() !== seen) {
        seen = progress();
        last = performance.now();
      }
      if (performance.now() - last > REAL_LIMIT_MS) reject(new Error(`esperando: ${what}`));
      else timer = realSetTimeout(check, 100);
    };
    timer = realSetTimeout(check, 100);
  });
  try {
    return await Promise.race([promise, limit]);
  } finally {
    realClearTimeout(timer);
  }
}

/** Waits for `cond`, turn by turn, however many turns the I/O needs (up to REAL_LIMIT_MS). */
async function waitFor(cond, what) {
  const deadline = performance.now() + REAL_LIMIT_MS;
  while (!cond()) {
    if (performance.now() > deadline) assert.fail(`esperando: ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** One poll cycle 1 s after the previous one, with the car's own counter (0x31) advancing. */
function sample(app, clock, speedKmh, counterKm) {
  clock.advance(1000);
  app.onSample(clock.now(), new Map([[0x0D, speedKmh], [0x0C, 2200], [0x0B, 45], [0x0F, 30], [0x31, counterKm], [0x1001, 13.9]]));
}

/** `seconds` of driving at `speedKmh`, one cycle a second, as the real car reports it. */
function driveFor(app, clock, { seconds, speedKmh = 60, startKm = 40000 }) {
  for (let s = 0; s <= seconds; s++) sample(app, clock, speedKmh, startKm + (speedKmh * s) / 3600);
}

const servers = [];
const tempDirs = [];
test.after(async () => {
  for (const server of servers) await server.close();
  for (const dir of tempDirs) await fsp.rm(dir, { recursive: true, force: true });
  Date.now = realNow;
  globalThis.fetch = realFetch;
});

/** The real API on a free port with its own data folder and the test's clock; `api(route)` calls it. */
async function startApi(clock) {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'obd-app-api-test-'));
  tempDirs.push(dataDir);
  const handle = await startServer({ port: 0, host: '127.0.0.1', dataDir, token: TOKEN, log: () => {}, clock });
  servers.push(handle);
  return {
    ...handle,
    origin: `http://127.0.0.1:${handle.port}`,
    api: async (route) => {
      const res = await realFetch(`${handle.url}${route}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      const text = await res.text();
      return { status: res.status, json: text === '' ? null : JSON.parse(text) };
    },
  };
}

const r3 = (x) => Math.round(x * 1000) / 1000;

test('route with no network: the briefing waits; back in front, each drive arrives once and matches the app', async (t) => {
  installFakeDom();
  dropPendingTimers(t);
  store.clear();
  const clock = manualClock(T0);
  Date.now = clock.now;
  const server = await startApi(clock);
  const bridge = installBridge();

  // The phone has no network on the road and gets it back when the app is opened again. A real
  // fetch to the real server, failing the way a phone without network fails; once online, the
  // answer to the first batch is lost on the way back (the server stored it, the phone never knew).
  let online = false;
  let loseNextAnswer = false;
  const posts = []; // every readings POST that reached the server: [tripId, seq, duplicate|null]
  globalThis.fetch = async (url, init) => {
    if (!online) throw new TypeError('Failed to fetch');
    const res = await realFetch(url, init);
    const text = await res.text();
    const m = /\/trips\/([^/]+)\/readings$/.exec(new URL(url).pathname);
    if (m && init?.method === 'POST') {
      const body = JSON.parse(init.body);
      posts.push([decodeURIComponent(m[1]), body.seq, res.status === 200 ? JSON.parse(text).duplicate : res.status]);
      if (loseNextAnswer) {
        loseNextAnswer = false;
        throw new TypeError('Failed to fetch');
      }
    }
    return { status: res.status, redirected: res.redirected, url: res.url, text: async () => text };
  };
  saveSyncConfig({ url: server.origin, token: TOKEN });

  const app = new App();
  app.streamer.timers = clock; // batches every 5 s of the test's clock
  app.streamer.now = clock.now;
  const off = onAppVisibility((visible) => {
    if (visible) {
      app.autoSync();
      app.retryBackgroundRecording();
    }
  });
  t.after(off);

  // --- the route, with the phone in the pocket and the screen off: two drives of 4 min (a
  // transient read error in between), which fit in the 10 minutes the memory keeps.
  app.beginDrive();
  const idA = app.drive.id;
  await waitFor(() => bridge.running, 'o serviço subir para a viagem');
  driveFor(app, clock, { seconds: 240 });
  const appA = { ...app.trip.state };
  app.setStatus('connected'); // what onPollError looks at to decide the ignition went off
  app.onPollError({ code: 'NO_DATA', message: 'O carro não respondeu (NO DATA).' });
  await settle();
  assert.equal(app.drive, null, 'a viagem A acabou');
  assert.equal(bridge.running, true, 'a coleta sobreviveu ao erro de leitura');

  app.resetTrip(); // the app's figures for B start with B, as the server's trip does
  driveFor(app, clock, { seconds: 240, startKm: 40004 }); // the car answers again: drive B
  const idB = app.streamer.trip.id;
  assert.notEqual(idB, idA);
  const appB = { ...app.trip.state };
  app.endDrive();
  await settle();
  assert.equal(bridge.running, false, 'a viagem acabou: o serviço caiu');
  const routeEnd = clock.now();
  const waiting = app.streamer.status();
  assert.equal(waiting.state, 'error');
  assert.equal(waiting.bufferedCycles, 241 + 241, 'tudo na memória, nada no disco');
  assert.equal(posts.length, 0, 'sem rede, nada chegou');
  for (const key of store.keys()) assert.ok(!/drive|trip|queue|sync-state|rejected/.test(key), `guardado no aparelho: ${key}`);

  // --- 5 minutes after the route the readings are still only on the phone: the server says so.
  clock.advance(5 * MIN);
  await settle();
  const route = `from=${encodeURIComponent(new Date(T0).toISOString())}&to=${encodeURIComponent(new Date(routeEnd).toISOString())}`;
  const before = await server.api(`/briefing?${route}`);
  assert.equal(before.status, 200);
  assert.equal(before.json.dataCompleteness.mayBeMissingTrips, true, 'a janela terminou há menos de 15 min');

  // --- back to the front, with network: one cue sends everything.
  online = true;
  loseNextAnswer = true;
  globalThis.__obdNative?.('app-state', { visible: true });
  // The lost answer holds the first batch for one retry (5 s of the app's clock).
  for (let i = 0; i < 20 && (app.streamer.active || app.streamer.status().pendingBatches); i++) {
    // The send in progress is a promise: wait for it, not for a number of turns.
    if (app.streamer._flushing) await within(app.streamer._flushing, 'o envio em andamento terminar', () => posts.length);
    if (app.streamer.queue.length) clock.advance(5000);
  }
  await waitFor(() => !app.streamer.active, 'a volta ao primeiro plano entregar a rota');
  await settle();
  assert.deepEqual(bridge.calls, ['start', 'stop'], 'sem viagem em andamento, nada é religado');
  const st = app.streamer.status();
  assert.equal(st.state, 'idle');
  assert.equal(st.dropped + st.rejected, 0);

  // The batch whose answer was lost went twice with the same seq; the second time a duplicate.
  assert.deepEqual(posts[0], [idA, 0, false]);
  assert.deepEqual(posts[1], [idA, 0, true], 'o reenvio do mesmo seq virou duplicate');
  const once = posts.slice(1).map(([id, seq]) => `${id}/${seq}`);
  assert.equal(new Set(once).size, once.length, 'nada mais foi enviado duas vezes');
  assert.ok(posts.findIndex(([id]) => id === idB) > posts.findLastIndex(([id]) => id === idA), 'A inteira antes de B');

  // --- the server: the readings, once each, and the trips it built from them.
  for (const [id, n] of [[idA, 241], [idB, 241]]) {
    const read = await server.api(`/trips/${id}/readings`);
    assert.equal(read.status, 200, id);
    assert.equal(read.json.samples.length, n, `${id}: nenhuma leitura duplicada`);
    assert.equal(new Set(read.json.samples.map((s) => s.t)).size, n);
  }
  const listed = await server.api('/trips');
  assert.equal(listed.json.count, 2);
  const trips = new Map(listed.json.trips.map((trip) => [trip.id, trip]));
  for (const [id, app] of [[idA, appA], [idB, appB]]) {
    const trip = trips.get(id);
    assert.ok(trip, `${id} em /trips com o mesmo id`);
    t.diagnostic(`${id === idA ? 'A' : 'B'}: app ${app.distanceKm.toFixed(4)} km / ${app.fuelUsed.toFixed(4)} L · servidor ${trip.distanceKm} km / ${trip.fuelUsed} L`);
    assert.ok(Math.abs(trip.distanceKm - r3(app.distanceKm)) <= 0.001, `${id}: ${trip.distanceKm} km ≠ ${app.distanceKm}`);
    assert.ok(Math.abs(trip.fuelUsed - r3(app.fuelUsed)) <= 0.001, `${id}: ${trip.fuelUsed} L ≠ ${app.fuelUsed}`);
    assert.ok(trip.distanceKm > 3.9, 'a rota foi medida');
    assert.ok(Date.parse(trip.firstReceivedAt) >= routeEnd + 5 * MIN, 'chegou na volta ao primeiro plano');
  }

  const after = await server.api(`/briefing?${route}`);
  assert.equal(after.json.dataCompleteness.mayBeMissingTrips, false, 'a entrega fechou a janela');
  app.streamer.dispose();
});

test('the simulator never reaches the server, even configured and online', async (t) => {
  store.clear();
  const clock = manualClock(T0);
  Date.now = clock.now;
  const server = await startApi(clock);
  const posts = [];
  globalThis.fetch = (url, init) => {
    if (init?.method === 'POST') posts.push(String(url));
    return realFetch(url, init);
  };
  saveSyncConfig({ url: server.origin, token: TOKEN });
  const app = new App();
  app.streamer.timers = clock;
  app.streamer.now = clock.now;
  t.after(() => app.streamer.dispose());
  app.transport = { kind: 'sim' };
  app.beginDrive();
  driveFor(app, clock, { seconds: 60 });
  app.endDrive();
  app.streamer.retryNow();
  await settle();
  assert.deepEqual(posts, []);
  assert.equal((await server.api('/trips')).json.count, 0);
});
