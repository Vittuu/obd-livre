// js/main.js, drives: the readings of each drive go live to the OBD Livre API
// (POST /trips/{id}/readings) and nothing is kept on the phone; the simulator never sends; the
// settings the server derives are read in the background. The real App runs in Node (no DOM: boot()
// only runs in a page) with a fake localStorage, a fake clock and a fake fetch; the last test drives
// the simulator through the whole stack.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App, APP_VERSION } from '../js/main.js';
import { saveSyncConfig } from '../js/data/sync.js';
import { createSimTransport } from '../js/transport/sim.js';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const T0 = Date.UTC(2026, 11, 5, 8, 0, 0);
const realNow = Date.now;
let clock = T0;

const realFetch = globalThis.fetch;
let calls = [];
function mockFetch(handler) {
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    const r = await handler(url, init);
    if (r instanceof Error) throw r;
    return { status: r.status, text: async () => (r.body === undefined ? '' : JSON.stringify(r.body)) };
  };
}
const posted = () => calls.filter((c) => c.method === 'POST');
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Keys the app may keep: settings, never data. */
const SETTINGS_KEYS = new Set(['obd-livre:settings', 'obd-livre:sync-config', 'obd-livre:server-settings']);

test.beforeEach(() => {
  store.clear();
  clock = T0;
  Date.now = () => clock;
  mockFetch(() => ({ status: 200, body: { ok: true } }));
});
test.afterEach(() => { Date.now = realNow; });
test.after(() => { globalThis.fetch = realFetch; });

/** One poll cycle 1 s after the previous one: a car at `speedKmh` (MAP method) plus extra readings. */
function sample(app, speedKmh = 60, extra = []) {
  clock += 1000;
  app.onSample(clock, new Map([[0x0D, speedKmh], [0x0C, 2200], [0x0B, 45], [0x0F, 30], ...extra]));
}

/** `seconds` of driving, one sample per second. */
function driveFor(app, seconds, speedKmh = 60) {
  for (let i = 0; i < seconds; i++) sample(app, speedKmh);
}

/** A new App whose streamer never ticks by itself (the tests close the batches with endDrive / retryNow). */
function newApp() {
  const app = new App();
  app.streamer.dispose();
  app.streamer.timers = { setTimeout: () => null, clearTimeout: () => {} };
  return app;
}

// ------------------------------------------------------------------ drives

test('a drive streams its readings to POST /trips/{id}/readings, ending with a final batch', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  const app = newApp();
  app.vehicleInfo = { vin: '9BWZZZ377VT004251' };
  app.saveSettings({ vehicle: { label: 'Gol' } });
  app.beginDrive();
  const { id, startedAt } = app.drive;
  assert.equal(app.streamer.trip.id, id, 'o id da viagem é o do drive');
  sample(app, 60, [[0x31, 1234], [0xA6, 56789], [0x1001, 12.6]]);
  driveFor(app, 9);
  const ended = [];
  app.on('drive-ended', (d) => ended.push(d));
  assert.deepEqual(app.endDrive(), { id, startedAt });
  assert.deepEqual(ended, [{ id, startedAt }]);
  assert.equal(app.drive, null);
  await settle();

  const [batch] = posted();
  assert.equal(batch.url, `http://srv:8787/api/v1/trips/${id}/readings`);
  assert.equal(batch.body.seq, 0);
  assert.equal(batch.body.final, true);
  assert.equal(batch.body.startedAt, new Date(startedAt).toISOString());
  assert.deepEqual(batch.body.vehicle, { label: 'Gol', vin: '9BWZZZ377VT004251' });
  assert.equal(batch.body.appVersion, APP_VERSION);
  assert.deepEqual(batch.body.config, app.trip.config, 'o TripConfig do app');
  assert.equal(batch.body.config.method, 'auto');
  assert.equal(batch.body.samples.length, 10);
  assert.deepEqual(batch.body.samples[0], { t: startedAt + 1000, v: { '0D': 60, '0C': 2200, '0B': 45, '0F': 30, 31: 1234, A6: 56789, 1001: 12.6 } });
  for (const s of batch.body.samples) {
    for (const key of Object.keys(s.v)) assert.ok(!key.startsWith('2'), `pseudo-PID derivado enviado: ${key}`);
  }
  // Then the settings the server derives from the fill-ups.
  assert.ok(calls.some((c) => c.method === 'GET' && c.url.endsWith('/vehicle-settings')));
});

test('nothing is kept on the phone: no drive, no trip snapshot, no queue — only settings', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  const app = newApp();
  app.beginDrive();
  driveFor(app, 300);
  app.resetTrip();
  driveFor(app, 60);
  app.endDrive();
  await settle();
  for (const key of store.keys()) assert.ok(SETTINGS_KEYS.has(key), `dado guardado no aparelho: ${key}`);
  // The trip computer belongs to this run: a new start shows an empty trip.
  assert.ok(app.trip.state.distanceKm > 0.9);
  assert.equal(new App().trip.state.distanceKm, 0);
});

test('the trip on screen is the one of the current connection: a new connection starts it from zero', async () => {
  const app = newApp();
  driveFor(app, 120);
  assert.ok(app.trip.state.distanceKm > 1.9);
  // attach() fails to open this fake link, but the trip of the new connection has started already.
  const fake = { kind: 'test', onClose() {}, open: async () => { throw new Error('sem link'); }, close: async () => {} };
  globalThis.window = globalThis;
  globalThis.document = { visibilityState: 'hidden', body: null };
  try {
    app.attach(fake).catch(() => {});
    assert.equal(app.trip.state.distanceKm, 0);
  } finally {
    app._closing = true;
    delete globalThis.document;
    delete globalThis.window;
  }
});

test('"Zerar viagem" restarts the figures on screen and leaves the drive and its readings alone', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  const app = newApp();
  app.beginDrive();
  const { id } = app.drive;
  driveFor(app, 300);
  app.resetTrip();
  assert.equal(app.trip.state.distanceKm, 0);
  assert.equal(app.drive.id, id);
  driveFor(app, 10);
  app.endDrive();
  await settle();
  assert.equal(posted().reduce((n, c) => n + c.body.samples.length, 0), 310, 'todas as leituras foram');
});

test('simulated drives are never sent', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  const app = newApp();
  app.transport = { kind: 'sim' };
  app.beginDrive();
  driveFor(app, 300);
  assert.equal(app.drive, null);
  assert.equal(app.streamer.active, false);
  app.endDrive();
  app.streamer.retryNow();
  await settle();
  assert.deepEqual(posted(), []);
});

test('no server set up: the drive goes on, the user is told once per run, nothing is sent', async () => {
  const app = newApp();
  const told = [];
  app.on('no-server', () => told.push(1));
  app.beginDrive();
  driveFor(app, 30);
  app.endDrive();
  app.beginDrive();
  driveFor(app, 30);
  app.endDrive();
  await settle();
  assert.equal(told.length, 1);
  assert.equal(app.logLines.filter((l) => /Servidor não configurado/.test(l.text)).length, 2, 'cada viagem fica no log');
  assert.deepEqual(calls, []);
});

// ------------------------------------------------------------------ background check

test('autoSync: nothing without a server; then the readings waiting go at once and the settings at most once a minute', async (t) => {
  mockFetch((url) => (String(url).endsWith('/vehicle-settings') ? { status: 200, body: { version: 'v0', vehicle: {} } } : { status: 200, body: { ok: true } }));
  const app = newApp();
  let running = null;
  const realSync = App.prototype.sync;
  const sync = t.mock.method(app, 'sync', function () { running = realSync.call(this); return running; });
  const retry = t.mock.method(app.streamer, 'retryNow');

  app.autoSync();
  saveSyncConfig({ url: 'http://srv:8787', token: '' });
  app.autoSync(); // without a token
  assert.equal(sync.mock.callCount(), 0);
  assert.equal(retry.mock.callCount(), 0);
  assert.equal(calls.length, 0);

  saveSyncConfig({ token: 'T' });
  app.autoSync();
  await running;
  assert.equal(sync.mock.callCount(), 1);
  assert.equal(retry.mock.callCount(), 1);
  assert.deepEqual(calls.map((c) => c.method), ['GET']);

  clock += 59_000;
  app.autoSync(); // under a minute: the readings are tried again, the settings are not read
  assert.equal(sync.mock.callCount(), 1);
  assert.equal(retry.mock.callCount(), 2);
  clock += 1000;
  app.autoSync();
  await running;
  assert.equal(sync.mock.callCount(), 2);

  clock -= 3_600_000; // clock set back: the settings are not held for an hour
  app.autoSync();
  await running;
  assert.equal(sync.mock.callCount(), 3);
});

test('a background sync applies the settings from the server with no view of Ajustes created', async () => {
  // The bug this pins: applying them used to live in the Integração card, and showView only creates
  // a view when it is opened. On Início the card does not exist, so the values landed in
  // localStorage and the version was recorded as applied — this.settings and the trip computer kept
  // the old price and fuel, and no later sync offered them again.
  mockFetch((url) => (String(url).endsWith('/vehicle-settings')
    ? {
      status: 200,
      body: {
        version: 'v1',
        vehicle: { fuel: 'etanol', ethanolShare: null, pricePerUnit: 4.199, correction: 1.04 },
        correctionUnit: 'L',
        reasons: {},
        warnings: [],
      },
    }
    : { status: 200, body: { ok: true } }));
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  const app = newApp(); // no view created: boot() is what opens one, and it only runs in a page
  assert.equal(app.views.size, 0);
  assert.notEqual(app.settings.vehicle.pricePerUnit, 4.199);

  await app.sync();

  assert.equal(app.settings.vehicle.fuel, 'etanol');
  assert.equal(app.settings.vehicle.pricePerUnit, 4.199);
  assert.equal(app.settings.vehicle.correction, 1.04);
  assert.equal(app.tripConfig().pricePerUnit, 4.199, 'the trip computer runs on the new price');
  assert.equal(app.trip.config.pricePerUnit, 4.199, 'and the next batches carry it');

  // Already applied: the next run reads the same version and changes nothing.
  const before = { ...app.settings.vehicle };
  clock += 60_000;
  await app.sync();
  assert.deepEqual(app.settings.vehicle, before);
});

test('startAutoSync: every 2 min and when the network comes back, set up once', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const target = new EventTarget();
  globalThis.addEventListener = target.addEventListener.bind(target);
  t.after(() => { delete globalThis.addEventListener; });
  const app = newApp();
  const auto = t.mock.method(app, 'autoSync', () => {});
  app.startAutoSync();
  app.startAutoSync(); // a second call adds nothing
  t.mock.timers.tick(119_999);
  assert.equal(auto.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(auto.mock.callCount(), 1);
  t.mock.timers.tick(120_000);
  assert.equal(auto.mock.callCount(), 2);
  target.dispatchEvent(new Event('online'));
  assert.equal(auto.mock.callCount(), 3);
});

test('sync: a failure reading the settings is logged and changes nothing', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  mockFetch(() => new TypeError('Failed to fetch'));
  const app = newApp();
  const events = [];
  app.on('sync', (r) => events.push(r));
  const r = await app.sync();
  assert.equal(r.vehicle, null);
  assert.match(r.error, /alcançar o servidor/);
  assert.deepEqual(events, [r]);
  assert.deepEqual(app.logLines.map((l) => l.text), [`Integração: ${r.error}`]);
});

test('changing the address or token retries what waits in memory at once', async () => {
  let online = false;
  mockFetch(() => (online ? { status: 200, body: { ok: true } } : new TypeError('Failed to fetch')));
  saveSyncConfig({ url: 'http://errado:1', token: 'T' });
  const app = newApp();
  app.beginDrive();
  driveFor(app, 20);
  app.endDrive();
  await settle();
  assert.equal(app.streamer.status().state, 'error');
  assert.equal(app.streamer.status().bufferedCycles, 20);
  online = true;
  saveSyncConfig({ url: 'http://srv:8787' });
  app.onSyncConfigChanged();
  await settle();
  assert.equal(app.streamer.status().bufferedCycles, 0);
  assert.ok(posted().at(-1).url.startsWith('http://srv:8787/api/v1/trips/'));
});

// ------------------------------------------------------------------ end to end (simulator)

test('simulator end to end: a real adapter link streams the drive while polling; disconnect sends the final batch', async () => {
  // A page for setStatus/updateWakeLock (boot() already skipped: main.js is imported).
  globalThis.window = globalThis;
  globalThis.document = { visibilityState: 'hidden' };
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  const transport = createSimTransport({ delayScale: 0.02 }); // the simulated car follows the fake clock
  transport.kind = 'test'; // the App never sends simulator drives: pretend it is a real adapter
  const app = new App();
  app.streamer.everyMs = 30; // batches every 30 ms of real time instead of 5 s
  // Each poll cycle = 4 s of driving (under the trip computer's 5 s gap): 35 cycles ≈ 2 min 20 s.
  app.on('sample', () => { clock += 4000; });
  try {
    await app.attach(transport);
    assert.equal(app.status, 'connected');
    assert.ok(app.drive, 'a viagem começa ao conectar');
    const { id } = app.drive;
    const deadline = performance.now() + 30_000;
    while (clock - T0 < 140_000) {
      assert.ok(performance.now() < deadline, 'o simulador parou de responder');
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(posted().length >= 1, 'os lotes saem durante a viagem');
    await app.disconnect({ quiet: true });
    await settle();
    const batches = posted();
    assert.ok(batches.every((c) => c.url === `http://srv:8787/api/v1/trips/${id}/readings`));
    assert.deepEqual(batches.map((c) => c.body.seq), batches.map((_, i) => i), 'seq 0, 1, 2… sem buraco');
    assert.equal(batches.at(-1).body.final, true);
    assert.equal(batches.filter((c) => c.body.final).length, 1);
    const samples = batches.flatMap((c) => c.body.samples);
    assert.ok(samples.length >= 30, `ciclos: ${samples.length}`);
    assert.ok(samples.some((s) => typeof s.v['0D'] === 'number' && s.v['0D'] > 20));
    assert.ok(samples.some((s) => typeof s.v['31'] === 'number'), 'o simulador informa o PID 0x31');
    assert.equal(batches[0].body.vehicle.vin, '9ZZTESTE0XX000001');
    for (const key of store.keys()) assert.ok(SETTINGS_KEYS.has(key), `dado guardado no aparelho: ${key}`);
  } finally {
    app._closing = true;
    await app.stopPolling();
    await app.safeClose();
    app.streamer.dispose();
    delete globalThis.document;
    delete globalThis.window;
  }
});
