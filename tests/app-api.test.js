// The app and a server over real HTTP: the readings contract (POST /trips/{id}/readings, docs/API.md)
// end to end, the two halves that only ever ran apart.
//
// The phone collects a route with no network: the readings wait in memory only. Coming back to the
// front with network is the cue that sends them (and that starts the service of the screen off
// again, so one cue drives both): every batch arrives once, in order, each drive ends with a final
// batch, and a batch whose answer was lost on the way back is sent again with the same seq and the
// same content, which the server recognises as a duplicate. From the readings it received the
// server computes the trips with the same TripSampleBuilder + TripComputer the app shows.
//
// The server here is a small fake that implements the contract (the real route lives in server/,
// written apart): it checks the batch, stores it by (tripId, seq) and answers like the API.
// The real App (no DOM beyond what the toasts need: boot() only runs in a page).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { App } from '../js/main.js';
import { saveSyncConfig } from '../js/data/sync.js';
import { onAppVisibility } from '../js/transport/android.js';
import { TripSampleBuilder, pidFromKey } from '../js/obd/trip-sample.js';
import { TripComputer } from '../js/obd/fuel.js';

const TOKEN = 'token-de-teste-0123456789abcdef';
const T0 = Date.UTC(2026, 11, 5, 8, 0, 0);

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
  app.onSample(clock, new Map([[0x0D, speedKmh], [0x0C, 2200], [0x0B, 45], [0x0F, 30], [0x31, counterKm], [0x1001, 13.9]]));
}

/** `seconds` of driving at `speedKmh`, sampled every second, as the real car reports it. */
function driveFor(app, { seconds, speedKmh = 60, startKm = 40000 }) {
  const carKm = (ms) => startKm + (speedKmh * ms) / 3600000;
  sample(app, 1000, speedKmh, carKm(0));
  for (let ms = 1000; ms <= seconds * 1000; ms += 1000) sample(app, 1000, speedKmh, carKm(ms));
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** The readings route of the contract, on a free port: { url, trips, requests, close, failNextAfterStore }. */
async function startFakeApi() {
  const trips = new Map(); // tripId → { startedAt, batches: Map<seq, body> }
  const requests = [];
  let failNextAfterStore = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const send = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/api/v1/health') return send(200, { ok: true, service: 'obd-livre-api', version: 'teste' });
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: { code: 'unauthorized', message: 'Token inválido.' } });
      if (url.pathname === '/api/v1/vehicle-settings') return send(200, { version: 'v0', vehicle: {}, reasons: {}, warnings: [] });
      const m = /^\/api\/v1\/trips\/([^/]+)\/readings$/.exec(url.pathname);
      if (!m || req.method !== 'POST') return send(404, { error: { code: 'not_found', message: 'Rota não encontrada.' } });
      const tripId = decodeURIComponent(m[1]);
      let body;
      try { body = JSON.parse(raw); } catch { return send(400, { error: { code: 'validation_error', message: 'JSON inválido.', field: null } }); }
      const bad = (field, message) => send(400, { error: { code: 'validation_error', message, field } });
      if (!ID.test(tripId)) return bad('tripId', 'Id inválido.');
      if (!Number.isInteger(body.seq) || body.seq < 0) return bad('seq', 'O campo seq deve ser um inteiro >= 0.');
      if (typeof body.final !== 'boolean') return bad('final', 'O campo final deve ser true ou false.');
      if (!Array.isArray(body.samples) || body.samples.length > 1000) return bad('samples', 'De 0 a 1000 amostras.');
      for (const s of body.samples) {
        if (typeof s?.t !== 'number' || !s.v || typeof s.v !== 'object') return bad('samples', 'Amostra inválida.');
        for (const [k, v] of Object.entries(s.v)) {
          if (pidFromKey(k) === null || typeof v !== 'number' || !Number.isFinite(v)) return bad('samples', `Leitura inválida: ${k}.`);
        }
      }
      requests.push({ tripId, seq: body.seq, final: body.final, n: body.samples.length });
      const trip = trips.get(tripId) ?? { startedAt: body.startedAt, batches: new Map() };
      trips.set(tripId, trip);
      const duplicate = trip.batches.has(body.seq);
      if (duplicate) {
        assert.deepEqual(body, trip.batches.get(body.seq), `o reenvio de ${tripId}/${body.seq} mudou o conteúdo`);
      } else trip.batches.set(body.seq, body);
      if (failNextAfterStore > 0) {
        failNextAfterStore--;
        req.socket.destroy(); // stored, but the answer never reaches the phone
        return undefined;
      }
      return send(200, { ok: true, tripId, seq: body.seq, duplicate, stored: duplicate ? 0 : body.samples.length });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    trips,
    requests,
    loseNextAnswer() { failNextAfterStore++; },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** What the server computes from the readings of a trip: the contract (ordered by t, the app's own trip computer). */
function computeTrip(trip) {
  const samples = [...trip.batches.values()].flatMap((b) => b.samples).sort((a, b) => a.t - b.t);
  const config = [...trip.batches.values()].at(-1)?.config ?? {};
  const builder = new TripSampleBuilder();
  const tc = new TripComputer(config);
  for (const s of samples) {
    tc.update(builder.push(s.t, new Map(Object.entries(s.v).map(([k, v]) => [pidFromKey(k), v])), { flex: config.fuel === 'flex' }));
  }
  const final = [...trip.batches.values()].some((b) => b.final);
  return { distanceKm: tc.state.distanceKm, samples: samples.length, final };
}

const servers = [];
test.after(async () => {
  for (const server of servers) await server.close();
  Date.now = realNow;
  globalThis.fetch = realFetch;
});

test('route with no network: coming back to the front delivers every reading once, in order, and closes both drives', async (t) => {
  installFakeDom();
  dropPendingTimers(t);
  store.clear();
  clock = T0;
  Date.now = () => clock;
  const server = await startFakeApi();
  servers.push(server);
  const bridge = installBridge();
  // The phone has no network on the road and gets it back when the app is opened again: a real
  // fetch to a real server, failing the way a phone without network fails.
  let online = false;
  globalThis.fetch = (...args) => (online ? realFetch(...args) : Promise.reject(new TypeError('Failed to fetch')));
  saveSyncConfig({ url: server.url, token: TOKEN });

  const app = new App();
  app.streamer.everyMs = 20; // a batch every 20 ms of real time instead of 5 s
  t.after(() => app.streamer.dispose());
  const off = onAppVisibility((visible) => {
    if (visible) {
      app.autoSync();
      app.retryBackgroundRecording();
    }
  });
  t.after(off);

  // --- the route, with the phone in the pocket and the screen off
  app.beginDrive();
  const idA = app.drive.id;
  await waitFor(() => bridge.running, 'o serviço subir para a viagem');
  driveFor(app, { seconds: 240 }); // 4 km: the two drives fit in the 10 min the memory keeps
  app.setStatus('connected'); // what onPollError looks at to decide the ignition went off

  // A transient read error: the drive ends, the service is held through the recovery (issue #5).
  app.onPollError({ code: 'NO_DATA', message: 'O carro não respondeu (NO DATA).' });
  await settle();
  assert.equal(bridge.running, true, 'a coleta sobreviveu ao erro de leitura');

  sample(app, 1000, 60, 40004); // the car answers again: a new drive, still collecting
  assert.ok(app.drive, 'a viagem nova começou');
  const idB = app.drive.id;
  assert.notEqual(idB, idA);
  driveFor(app, { seconds: 240, startKm: 40004 });
  app.endDrive();
  await settle();
  assert.equal(bridge.running, false, 'a viagem acabou: o serviço caiu');
  assert.equal(server.requests.length, 0, 'sem rede, nada chegou');
  const waiting = app.streamer.status();
  assert.equal(waiting.state, 'error');
  assert.equal(waiting.bufferedCycles, 241 + 1 + 241, 'tudo na memória, nada no disco');
  for (const key of store.keys()) assert.ok(!/drive|trip|queue|sync-state|rejected/.test(key), `guardado no aparelho: ${key}`);

  // --- back to the front, with network: one cue sends everything (and the first answer is lost).
  // From here the clock moves with real time, so the retry after the lost answer comes due.
  const parkedAt = clock;
  const realStart = realNow();
  Date.now = () => parkedAt + (realNow() - realStart);
  online = true;
  server.loseNextAnswer();
  globalThis.__obdNative?.('app-state', { visible: true });
  await waitFor(() => app.streamer.status().pendingBatches === 0 && !app.streamer.active, 'a volta ao primeiro plano entregar a rota');
  assert.deepEqual(bridge.calls, ['start', 'stop'], 'sem viagem em andamento, nada é religado');

  // Every batch once, oldest first; the one whose answer was lost went twice with the same seq.
  const order = server.requests.map((r) => `${r.tripId === idA ? 'A' : 'B'}${r.seq}`);
  assert.equal(order[0], order[1], 'o lote sem resposta foi reenviado igual');
  const unique = order.slice(1);
  assert.deepEqual(unique, [...new Set(unique)], 'nada duplicado depois disso');
  assert.ok(unique.indexOf('A0') < unique.indexOf('B0'), 'a viagem A antes da B');
  for (const [id, trip] of server.trips) {
    const seqs = [...trip.batches.keys()];
    assert.deepEqual(seqs, seqs.map((_, i) => i), `${id}: seq 0, 1, 2… sem buraco`);
  }

  // --- what the server computes from what it received
  const a = computeTrip(server.trips.get(idA));
  const b = computeTrip(server.trips.get(idB));
  assert.equal(a.final, true, 'A fechada (o erro de leitura encerrou a viagem)');
  assert.equal(b.final, true, 'B fechada');
  assert.equal(a.samples, 241);
  assert.equal(b.samples, 242);
  assert.ok(Math.abs(a.distanceKm - 4) < 0.05, `A: ${a.distanceKm} km`);
  assert.ok(Math.abs(b.distanceKm - 4) < 0.05, `B: ${b.distanceKm} km`);
  assert.equal(app.streamer.status().dropped, 0);
  assert.equal(app.streamer.status().state, 'idle');
});

test('the simulator never reaches the server, even configured and online', async (t) => {
  store.clear();
  clock = T0;
  Date.now = () => clock;
  const server = await startFakeApi();
  servers.push(server);
  globalThis.fetch = realFetch;
  saveSyncConfig({ url: server.url, token: TOKEN });
  const app = new App();
  t.after(() => app.streamer.dispose());
  app.transport = { kind: 'sim' };
  app.beginDrive();
  driveFor(app, { seconds: 60 });
  app.endDrive();
  app.streamer.retryNow();
  await settle();
  assert.deepEqual(server.requests, []);
});
