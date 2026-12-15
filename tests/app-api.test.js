// The app and the API in one process, over real HTTP: the two halves that only ever ran apart.
//
// The phone collects a route with no network (the trips pile up in the queue), and the queue is
// emptied when the app comes back to the front — which is also the moment the recording with the
// screen off is started again, so one cue drives both. On the server side what reads that delivery
// is `dataCompleteness` of GET /briefing, and it goes by each trip's *first* arrival
// (firstReceivedAt): a later rewrite of the same id — which the app itself does, since endDrive
// queues the trip before clearing the saved drive and recoverDrive queues the same id again — must
// not pass for a new delivery from the phone.
//
// The real App (no DOM beyond what the toasts need: boot() only runs in a page) against a real
// server on a free port with a temporary data folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/server.js';
import { App } from '../js/main.js';
import { saveSyncConfig, queueTrip, pendingTrips } from '../js/data/sync.js';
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
let clock = T0;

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
      setTimeout(() => {
        bridge.running = true;
        globalThis.__obdNative?.('background-state', { running: true });
      }, 1);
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

/** Lets the pending promises and native events settle (several turns: one step can start the next). */
const settle = async (turns = 12) => {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setTimeout(resolve, 2));
};

/**
 * Waits for `cond`. Sending is real HTTP and the page's cues give nothing to await, so a fixed
 * slice of time would be a guess — and the suite runs its files in parallel, which makes the guess
 * wrong on a loaded machine.
 */
async function waitFor(cond, what) {
  for (let i = 0; i < 600; i++) {
    if (cond()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`esperando: ${what}`);
}

/** One poll cycle `everyMs` after the previous one, with the car's own counter (0x31) advancing. */
function sample(app, everyMs, speedKmh, counterKm) {
  clock += everyMs;
  app.onSample(clock, new Map([[0x0D, speedKmh], [0x0C, 2200], [0x0B, 45], [0x0F, 30], [0x31, counterKm]]));
}

/** `seconds` of driving at `speedKmh`, sampled every second, as the real car reports it. */
function driveFor(app, { seconds, speedKmh = 60, startKm = 40000 }) {
  const carKm = (ms) => startKm + (speedKmh * ms) / 3600000;
  sample(app, 1000, speedKmh, carKm(0));
  for (let ms = 1000; ms <= seconds * 1000; ms += 1000) sample(app, 1000, speedKmh, carKm(ms));
}

const servers = [];
const tempDirs = [];
test.after(async () => {
  for (const server of servers) await server.close();
  for (const dir of tempDirs) await fsp.rm(dir, { recursive: true, force: true });
  Date.now = realNow;
  globalThis.fetch = realFetch;
});

/** A server on a free port with its own data folder; `api(route)` calls it with its token. */
async function startApi() {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'obd-app-api-test-'));
  tempDirs.push(dataDir);
  const handle = await startServer({ port: 0, host: '127.0.0.1', dataDir, token: TOKEN, log: () => {} });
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

test('route with no network: coming back to the front delivers it, and a later rewrite is not a new delivery', async (t) => {
  installFakeDom();
  dropPendingTimers(t);
  store.clear();
  clock = T0;
  Date.now = () => clock;
  const server = await startApi();
  const bridge = installBridge();
  // The phone has no network on the road and gets it back when the app is opened again: a real
  // fetch to a real server, failing the way a phone without network fails.
  let online = false;
  globalThis.fetch = (...args) => (online ? realFetch(...args) : Promise.reject(new TypeError('Failed to fetch')));
  saveSyncConfig({ url: server.origin, token: TOKEN, auto: true });

  const app = new App();
  const off = onAppVisibility((visible) => {
    if (visible) {
      app.autoSync();
      app.retryBackgroundRecording();
    } else app.saveTrip();
  });
  t.after(off);

  // --- the route, with the phone in the pocket and the screen off
  app.beginDrive();
  await waitFor(() => bridge.running, 'o serviço subir para a viagem');
  driveFor(app, { seconds: 600 });
  app.setStatus('connected'); // what onPollError looks at to decide the ignition went off

  // A transient read error: the drive ends, the service is held through the recovery (issue #5).
  app.onPollError({ code: 'NO_DATA', message: 'O carro não respondeu (NO DATA).' });
  await settle();
  assert.equal(bridge.running, true, 'a coleta sobreviveu ao erro de leitura');
  assert.equal(pendingTrips().length, 1, 'sem rede, a viagem ficou na fila');

  sample(app, 1000, 60, 40010); // the car answers again: a new drive, still collecting
  assert.ok(app.drive, 'a viagem nova começou');
  driveFor(app, { seconds: 600, startKm: 40010 });
  const [tripA, tripB] = [pendingTrips()[0], app.endDrive()];
  await settle();
  assert.equal(pendingTrips().length, 2, 'as duas viagens esperam na fila');
  assert.equal(bridge.running, false, 'a viagem acabou: o serviço caiu');
  assert.ok(tripA.distanceKm > 1 && tripB.distanceKm > 1, 'as duas mediram a rota');

  // --- the window of the route is over and nothing arrived: the server says so
  const from = new Date(T0).toISOString();
  const to = new Date(T0 + 30 * MIN).toISOString();
  const route = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  clock = T0 + 40 * MIN; // 10 min after the window: within the margin in which readings still arrive
  const before = await server.api(`/briefing?${route}`);
  assert.equal(before.status, 200);
  assert.equal(before.json.dataCompleteness.mayBeMissingTrips, true, 'a rota ainda está no celular');
  clock = T0 + 60 * MIN;

  // --- the app comes back to the front, with network: one cue empties the queue and asks the
  // service back (the drive is over, so there is nothing to start).
  online = true;
  globalThis.__obdNative?.('app-state', { visible: true });
  await waitFor(() => pendingTrips().length === 0, 'a volta ao primeiro plano entregar a rota');
  assert.deepEqual(bridge.calls, ['start', 'stop'], 'sem viagem em andamento, nada é religado');

  const listed = await server.api('/trips');
  assert.equal(listed.json.count, 2);
  for (const id of [tripA.id, tripB.id]) {
    const stored = await server.api(`/trips/${id}`);
    assert.equal(stored.status, 200, id);
    assert.equal(stored.json.firstReceivedAt, new Date(T0 + 60 * MIN).toISOString(), `${id}: primeira chegada`);
    assert.equal(stored.json.receivedAt, stored.json.firstReceivedAt, `${id}: nada reescreveu ainda`);
  }
  const after = await server.api(`/briefing?${route}`);
  assert.equal(after.json.dataCompleteness.mayBeMissingTrips, false, 'a entrega fechou a janela');
  assert.equal(after.json.dataCompleteness.lastTripReceivedAt, new Date(T0 + 60 * MIN).toISOString());

  // --- the app sends the same id again, which is a rewrite and not a new delivery: endDrive queues
  // the trip before clearing the saved drive, so an app killed in between queues the same id at the
  // next start (recoverDrive). The window must answer exactly as it did above.
  clock = T0 + 120 * MIN;
  queueTrip(tripA);
  app.autoSync();
  await waitFor(() => pendingTrips().length === 0, 'o reenvio sair');
  const rewritten = await server.api(`/trips/${tripA.id}`);
  assert.equal(rewritten.json.receivedAt, new Date(T0 + 120 * MIN).toISOString(), 'esta versão do registro');
  assert.equal(rewritten.json.firstReceivedAt, new Date(T0 + 60 * MIN).toISOString(), 'a primeira chegada não se move');
  const again = await server.api(`/briefing?${route}`);
  assert.equal(again.json.dataCompleteness.mayBeMissingTrips, false);
  assert.equal(again.json.dataCompleteness.lastTripReceivedAt, new Date(T0 + 60 * MIN).toISOString(),
    'a frase do briefing fala da entrega do celular, não da reescrita');
  assert.equal((await server.api('/trips')).json.count, 2, 'o reenvio substituiu, não duplicou');
});
