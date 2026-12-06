// js/main.js, drives (the trips sent to the OBD Livre API): a drive survives the app being killed,
// a clock set back never makes a trip end before it started, the queue is retried in the background
// and trips refused by the server are logged. The real App runs in Node (no DOM: boot() only runs in
// a page) with a fake localStorage, a fake clock and a fake fetch; the last test drives the
// simulator through the whole stack.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App, APP_VERSION, buildTripRecord, parseSavedDrive } from '../js/main.js';
import { saveSyncConfig, queueTrip, pendingTrips } from '../js/data/sync.js';
import { createSimTransport } from '../js/transport/sim.js';

const DRIVE_KEY = 'obd-livre:drive';
const TRIP_KEY = 'obd-livre:trip';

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
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    const r = await handler(url, init);
    if (r instanceof Error) throw r;
    return { status: r.status, text: async () => (r.body === undefined ? '' : JSON.stringify(r.body)) };
  };
}

test.beforeEach(() => {
  store.clear();
  clock = T0;
  Date.now = () => clock;
  mockFetch(() => new TypeError('Failed to fetch'));
});
test.afterEach(() => { Date.now = realNow; });
test.after(() => { globalThis.fetch = realFetch; });

/** One poll cycle 1 s after the previous one: a car at `speedKmh` (MAP method) plus extra readings. */
function sample(app, speedKmh = 60, extra = []) {
  clock += 1000;
  app.onSample(clock, new Map([[0x0D, speedKmh], [0x0C, 2200], [0x0B, 45], [0x0F, 30], ...extra]));
}

/** `seconds` of driving, one sample per second; `extra(i)` adds readings to sample i. */
function driveFor(app, seconds, speedKmh = 60, extra = () => []) {
  for (let i = 0; i < seconds; i++) sample(app, speedKmh, extra(i));
}

const savedDrive = () => JSON.parse(store.get(DRIVE_KEY));
const savedTrip = () => JSON.parse(store.get(TRIP_KEY));
const zero = { distanceKm: 0, fuelUsed: 0, durationS: 0, idleFuelUsed: 0, cost: 0 };
const queuedTrip = (id) => ({ id, startedAt: '2026-12-05T07:00:00.000Z', endedAt: '2026-12-05T07:30:00.000Z', distanceKm: 10 });

// ------------------------------------------------------------------ pure helpers

test('buildTripRecord: carry + (totals − start), rounding and every field of the API trip', () => {
  const drive = {
    id: 'abc-1',
    startedAt: T0,
    start: { distanceKm: 100, fuelUsed: 8, durationS: 7200, idleFuelUsed: 0.5, cost: 50 },
    carry: { distanceKm: 2, fuelUsed: 0.2, durationS: 300, idleFuelUsed: 0, cost: 1.26 },
    maxSpeedKmh: 87.6,
    counters: { carDistanceStartKm: 5000, carDistanceEndKm: 5013, odometerStartKm: null },
  };
  const totals = { distanceKm: 111.23456, fuelUsed: 8.9, durationS: 7800, idleFuelUsed: 0.55, cost: 55.66 };
  const trip = buildTripRecord(drive, {
    totals, endedAt: T0 + 900_000, unit: 'L', method: 'map',
    vehicle: { fuel: 'flex', ethanolShare: 0.3, correction: 1.05, label: 'Gol' }, vin: '9BWZZZ377VT004251',
  });
  assert.deepEqual(trip, {
    id: 'abc-1',
    startedAt: '2026-12-05T08:00:00.000Z',
    endedAt: '2026-12-05T08:15:00.000Z',
    distanceKm: 13.235,
    fuelUsed: 1.1,
    fuelUnit: 'L',
    idleFuelUsed: 0.05,
    durationS: 900,
    maxSpeedKmh: 88,
    avgKmPerUnit: 12.03,
    cost: 6.92,
    fuel: 'flex',
    ethanolShare: 0.3,
    method: 'map',
    correction: 1.05,
    carDistanceStartKm: 5000,
    carDistanceEndKm: 5013,
    odometerStartKm: null,
    odometerEndKm: null,
    vehicle: { label: 'Gol', vin: '9BWZZZ377VT004251' },
    appVersion: APP_VERSION,
  });

  const gnv = buildTripRecord(drive, { totals, endedAt: T0 + 900_000, unit: 'm³' });
  assert.equal(gnv.fuelUnit, 'm³');
  assert.equal(gnv.fuel, null);
  assert.equal(gnv.ethanolShare, null);
  assert.equal(gnv.method, null);
  assert.equal(gnv.correction, 1);
  assert.deepEqual(gnv.vehicle, { label: '', vin: null });
  assert.equal(buildTripRecord(drive, { totals, endedAt: T0 + 900_000, unit: 'kg' }).fuelUnit, 'L');
});

test('buildTripRecord: a drive under 0.1 km and under 2 min is not a trip', () => {
  const totals = { distanceKm: 50, fuelUsed: 4, durationS: 3000, idleFuelUsed: 0, cost: 0 };
  const drive = { id: 'd', startedAt: T0, start: { ...totals }, carry: { ...zero }, maxSpeedKmh: 0, counters: {} };
  assert.equal(buildTripRecord(drive, { totals, endedAt: T0 + 119_000 }), null);
  assert.ok(buildTripRecord(drive, { totals, endedAt: T0 + 120_000 }), '2 min parado conta');
  const moved = buildTripRecord(drive, { totals: { ...totals, distanceKm: 50.15 }, endedAt: T0 + 30_000 });
  assert.equal(moved.distanceKm, 0.15, '150 m contam');
  assert.equal(moved.durationS, 30, 'sem tempo no computador de bordo, usa o relógio');
  assert.equal(moved.cost, null);
  assert.equal(moved.avgKmPerUnit, null);
});

test('buildTripRecord: a clock set back never makes the trip end before it started', () => {
  const totals = { distanceKm: 10, fuelUsed: 1, durationS: 600, idleFuelUsed: 0, cost: 6 };
  const drive = { id: 'd', startedAt: T0, start: { ...zero }, carry: { ...zero }, maxSpeedKmh: 70, counters: {} };
  const trip = buildTripRecord(drive, { totals, endedAt: T0 - 3_600_000 });
  assert.equal(trip.endedAt, trip.startedAt);
  assert.equal(trip.durationS, 600, 'a duração vem do computador de bordo');
  assert.equal(buildTripRecord(drive, { totals, endedAt: NaN }).endedAt, trip.startedAt);
  // 10 min idling, clock set back: still a trip (the trip computer saw 10 min)
  const idle = buildTripRecord(drive, { totals: { ...zero, durationS: 600 }, endedAt: T0 - 5000 });
  assert.equal(idle.distanceKm, 0);
  assert.equal(idle.durationS, 600);
  assert.equal(idle.endedAt, idle.startedAt);
});

test('parseSavedDrive: valid drives come back clean; anything else is null', () => {
  const start = { distanceKm: 12.5, fuelUsed: 1, durationS: 900, idleFuelUsed: 0.1, cost: 6.29 };
  const ok = {
    id: '0b7c1c1e-4a7e-4a39-9d55-2a8d9b0c1f00', startedAt: T0, lastSeenAt: T0 + 60_000, start, carry: { ...zero },
    maxSpeedKmh: 80, counters: { carDistanceStartKm: 10, carDistanceEndKm: 12 }, vin: '9BWZZZ377VT004251', extra: 'x',
  };
  assert.deepEqual(parseSavedDrive(JSON.stringify(ok)), {
    id: ok.id, startedAt: T0, lastSeenAt: T0 + 60_000, start, carry: zero, maxSpeedKmh: 80,
    counters: { carDistanceStartKm: 10, carDistanceEndKm: 12, odometerStartKm: null, odometerEndKm: null },
    vin: '9BWZZZ377VT004251',
  });
  const minimal = parseSavedDrive({ id: 't1abc', startedAt: T0, lastSeenAt: T0, start, carry: zero });
  assert.equal(minimal.maxSpeedKmh, 0);
  assert.equal(minimal.vin, null);
  assert.deepEqual(minimal.counters, { carDistanceStartKm: null, carDistanceEndKm: null, odometerStartKm: null, odometerEndKm: null });
  const odd = parseSavedDrive({ ...ok, maxSpeedKmh: -3, counters: { carDistanceStartKm: 'x', odometerEndKm: -1 }, vin: 42 });
  assert.equal(odd.maxSpeedKmh, 0);
  assert.equal(odd.counters.carDistanceStartKm, null);
  assert.equal(odd.counters.odometerEndKm, null);
  assert.equal(odd.vin, null);

  const { cost, ...noCost } = start;
  const bad = [
    undefined, null, '', '{', 'null', '[]', '42', '"texto"',
    { ...ok, id: '' }, { ...ok, id: 5 }, { ...ok, id: 'viagem ç' }, { ...ok, id: '-a' }, { ...ok, id: 'a'.repeat(129) },
    { ...ok, startedAt: 0 }, { ...ok, startedAt: -1 }, { ...ok, startedAt: '2026-12-05' }, { ...ok, startedAt: 9e15 },
    { ...ok, lastSeenAt: null }, { ...ok, lastSeenAt: undefined },
    { ...ok, start: null }, { ...ok, start: noCost }, { ...ok, start: { ...start, fuelUsed: -1 } },
    { ...ok, start: { ...start, distanceKm: '12' } }, { ...ok, carry: undefined }, { ...ok, carry: [] },
  ];
  for (const b of bad) {
    assert.equal(parseSavedDrive(typeof b === 'string' ? b : JSON.stringify(b)), null, `aceitou ${JSON.stringify(b)}`);
  }
  assert.equal(parseSavedDrive({ ...ok, startedAt: NaN }), null);
});

// ------------------------------------------------------------------ App: saving and recovering drives

test('a drive in progress is saved at its start and every 15 s while samples arrive', () => {
  const app = new App();
  driveFor(app, 120); // earlier driving without a drive: the drive starts from these totals
  app.vehicleInfo = { vin: '9BWZZZ377VT004251' };
  app.beginDrive();
  const d = app.drive;
  let s = savedDrive();
  assert.equal(s.id, d.id);
  assert.equal(s.startedAt, clock);
  assert.equal(s.lastSeenAt, clock);
  assert.deepEqual(s.start, app.tripSnapshot());
  assert.deepEqual(s.carry, zero);
  assert.equal(s.vin, '9BWZZZ377VT004251');
  assert.equal(savedTrip().distanceKm, d.start.distanceKm, 'os totais e a viagem são salvos juntos');

  for (let i = 0; i < 4; i++) {
    driveFor(app, 16, 72);
    s = savedDrive();
    assert.equal(s.lastSeenAt, clock, 'lastSeenAt anda com as amostras');
    assert.equal(s.maxSpeedKmh, 72);
    assert.equal(savedTrip().distanceKm, app.trip.state.distanceKm);
  }
  driveFor(app, 5);
  assert.equal(savedDrive().lastSeenAt, clock - 5000, 'entre um salvamento e outro, nada muda');
  app.saveTrip(); // app hidden or closed (visibilitychange / pagehide)
  assert.equal(savedDrive().lastSeenAt, clock);
});

test('app killed during a drive: the next start queues it (same id, ends when last seen) once', () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' }); // configured: recovery still sends nothing by itself
  const app = new App();
  driveFor(app, 300, 40); // ~3.3 km before this drive
  app.vehicleInfo = { vin: '9BWZZZ377VT004251' };
  app.beginDrive();
  const { id, startedAt } = app.drive;
  driveFor(app, 607, 60); // ~10 min at 60 km/h; what came after the last save is lost with the app
  const s = savedDrive();
  assert.ok(s.lastSeenAt < clock);
  const expectedKm = savedTrip().distanceKm - s.start.distanceKm;
  assert.ok(expectedKm > 9.8 && expectedKm < 10.1, `km: ${expectedKm}`);
  // ... the system kills the app here: no endDrive, no disconnect.

  const next = new App();
  assert.equal(next.drive, null);
  assert.equal(store.has(DRIVE_KEY), false, 'a viagem salva é usada uma vez só');
  const q = pendingTrips();
  assert.equal(q.length, 1);
  const trip = q[0];
  assert.equal(trip.id, id);
  assert.equal(trip.startedAt, new Date(startedAt).toISOString());
  assert.equal(trip.endedAt, new Date(s.lastSeenAt).toISOString());
  assert.ok(Math.abs(trip.distanceKm - expectedKm) < 0.0006, `${trip.distanceKm} ≠ ${expectedKm}`);
  assert.equal(trip.durationS, Math.round(savedTrip().durationS - s.start.durationS));
  assert.equal(trip.maxSpeedKmh, 60);
  assert.equal(trip.method, 'map', 'o método vem dos totais restaurados');
  assert.equal(trip.fuelUnit, 'L');
  assert.ok(trip.fuelUsed > 0);
  assert.deepEqual(trip.vehicle, { label: '', vin: '9BWZZZ377VT004251' });
  assert.equal(trip.appVersion, APP_VERSION);
  const logged = next.logLines.find((l) => l.text.startsWith('Viagem interrompida recuperada'));
  assert.ok(logged, 'recuperação registrada no log');
  assert.equal(logged.text, `Viagem interrompida recuperada: ${trip.distanceKm.toFixed(1).replace('.', ',')} km (o app foi fechado antes do fim da viagem).`);
  assert.equal(calls.length, 0, 'o envio fica para o autoSync do boot');

  // Nothing left to end or recover: never queued twice.
  assert.equal(next.endDrive(), null);
  new App();
  assert.equal(pendingTrips().length, 1);
  // The next drive is a new one.
  saveSyncConfig({ auto: false }); // (no sending when it ends)
  next.beginDrive();
  assert.notEqual(next.drive.id, id);
  driveFor(next, 200);
  assert.ok(next.endDrive());
  const ids = pendingTrips().map((t) => t.id);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], id);
  assert.notEqual(ids[1], id);
});

test('endDrive queues the trip and removes the saved drive (also when the drive was too short)', () => {
  const app = new App();
  app.beginDrive();
  driveFor(app, 30, 5); // 30 s at walking pace: not a trip
  assert.equal(app.endDrive(), null);
  assert.equal(store.has(DRIVE_KEY), false);
  assert.equal(pendingTrips().length, 0);

  app.beginDrive();
  driveFor(app, 300);
  const ended = [];
  app.on('drive-ended', (t) => ended.push(t));
  const trip = app.endDrive();
  assert.ok(trip.distanceKm > 4.9);
  assert.deepEqual(ended, [trip]);
  assert.equal(store.has(DRIVE_KEY), false);
  assert.deepEqual(pendingTrips(), [trip]);
  new App(); // restart: nothing to recover
  assert.equal(pendingTrips().length, 1);
});

test('a drive cut short while still too short is dropped at the next start', () => {
  const app = new App();
  app.beginDrive();
  driveFor(app, 40, 3);
  assert.ok(store.has(DRIVE_KEY));
  const next = new App();
  assert.equal(store.has(DRIVE_KEY), false);
  assert.equal(pendingTrips().length, 0);
  assert.ok(!next.logLines.some((l) => /recuperada/.test(l.text)));
});

test('a corrupted saved drive is removed at startup and the app starts normally', () => {
  const valid = { id: 'd1', startedAt: T0 - 600_000, lastSeenAt: T0, start: { ...zero }, carry: { ...zero }, maxSpeedKmh: 50, counters: {} };
  for (const raw of ['{', 'null', '[]', JSON.stringify({ id: 'd1' }), JSON.stringify({ ...valid, carry: undefined }), JSON.stringify({ ...valid, id: '' })]) {
    store.clear();
    store.set(DRIVE_KEY, raw);
    const app = new App();
    assert.equal(store.has(DRIVE_KEY), false, raw);
    assert.equal(pendingTrips().length, 0, raw);
    assert.equal(app.drive, null);
  }
  // A recovered drive whose record cannot be built must not stop the app from starting either.
  store.clear();
  store.set(DRIVE_KEY, JSON.stringify(valid));
  const realError = console.error;
  console.error = () => {};
  const realToIso = Date.prototype.toISOString;
  Date.prototype.toISOString = () => { throw new RangeError('data inválida'); };
  try {
    assert.doesNotThrow(() => new App());
  } finally {
    Date.prototype.toISOString = realToIso;
    console.error = realError;
  }
  assert.equal(store.has(DRIVE_KEY), false);
});

test('"Zerar viagem" during a drive: the saved drive keeps what was covered before the reset', () => {
  const app = new App();
  app.beginDrive();
  driveFor(app, 300, 60); // ~5 km
  app.resetTrip();
  const s1 = savedDrive();
  assert.ok(s1.carry.distanceKm > 4.9, 'carry salvo no ato');
  assert.deepEqual(s1.start, app.tripSnapshot());
  driveFor(app, 300, 60); // ~5 km more
  const s = savedDrive();
  const expectedKm = s.carry.distanceKm + savedTrip().distanceKm - s.start.distanceKm;
  new App();
  const [trip] = pendingTrips();
  assert.ok(Math.abs(trip.distanceKm - expectedKm) < 0.0006);
  assert.ok(trip.distanceKm > 9.5, `km: ${trip.distanceKm}`);
});

test('car counters: first and last reading of the drive, also after a kill or a stale last reading', () => {
  const app = new App();
  app.beginDrive();
  sample(app, 60, [[0x31, 1234], [0xA6, 56789]]);
  assert.equal(app.drive.counters.carDistanceStartKm, 1234, 'a primeira leitura já é o início');
  assert.equal(app.drive.counters.odometerStartKm, 56789);
  // a reading every 10 s, as the slow PIDs come
  driveFor(app, 300, 60, (i) => (i % 10 === 9 ? [[0x31, 1234 + Math.floor(i / 60)], [0xA6, 56789 + Math.floor(i / 60)]] : []));
  const s = savedDrive();
  assert.equal(s.counters.carDistanceStartKm, 1234);
  assert.equal(s.counters.carDistanceEndKm, 1238);
  assert.equal(s.counters.odometerEndKm, 56793);
  new App(); // killed
  const [trip] = pendingTrips();
  assert.deepEqual(
    [trip.carDistanceStartKm, trip.carDistanceEndKm, trip.odometerStartKm, trip.odometerEndKm],
    [1234, 1238, 56789, 56793],
  );

  // Ignition off: the last counter reading is over 15 s old when the drive ends.
  store.clear();
  const app2 = new App();
  app2.beginDrive();
  driveFor(app2, 200, 60, (i) => (i % 10 === 0 ? [[0x31, 2000 + Math.floor(i / 60)]] : []));
  driveFor(app2, 40, 0);
  const ended = app2.endDrive();
  assert.equal(ended.carDistanceStartKm, 2000);
  assert.equal(ended.carDistanceEndKm, 2003, 'a última leitura não se perde');
  assert.equal(ended.odometerStartKm, null);
  assert.equal(ended.odometerEndKm, null);
});

test('clock set back during a drive: saving goes on, and endedAt is never before startedAt', () => {
  const app = new App();
  app.beginDrive();
  const { startedAt, start } = app.drive;
  driveFor(app, 120, 50);
  clock -= 3_600_000; // the phone corrects its clock: one hour back
  sample(app, 50);
  assert.equal(savedDrive().lastSeenAt, clock, 'salva logo depois que o relógio volta');
  driveFor(app, 16, 50);
  assert.equal(savedDrive().lastSeenAt, clock, 'e de novo a cada 15 s');
  driveFor(app, 450, 50);
  const expectedS = Math.round(app.trip.state.durationS - start.durationS);
  const trip = app.endDrive();
  assert.equal(trip.startedAt, new Date(startedAt).toISOString());
  assert.equal(trip.endedAt, trip.startedAt);
  assert.equal(trip.durationS, expectedS);
  assert.ok(trip.durationS > 570 && trip.durationS <= 587, `duração: ${trip.durationS}`);
});

test('clock set back, then the app is killed: the recovered trip ends when it started', () => {
  const app = new App();
  app.beginDrive();
  driveFor(app, 60);
  clock -= 3_600_000;
  driveFor(app, 300);
  const s = savedDrive();
  assert.ok(s.lastSeenAt < s.startedAt);
  new App();
  const [trip] = pendingTrips();
  assert.equal(trip.endedAt, trip.startedAt);
  assert.equal(trip.startedAt, new Date(s.startedAt).toISOString());
  assert.ok(trip.distanceKm > 5, `km: ${trip.distanceKm}`);
});

test('simulated drives are never saved', () => {
  const app = new App();
  app.transport = { kind: 'sim' };
  app.beginDrive();
  driveFor(app, 300);
  assert.equal(app.drive, null);
  assert.equal(store.has(DRIVE_KEY), false);
  new App();
  assert.equal(pendingTrips().length, 0);
});

// ------------------------------------------------------------------ App: background sending

test('autoSync: no request without configuration or automatic sending; at most once a minute', async (t) => {
  mockFetch(() => ({ status: 201, body: { ok: true } }));
  const app = new App();
  let running = null;
  const realSync = App.prototype.sync;
  const sync = t.mock.method(app, 'sync', function () { running = realSync.call(this); return running; });
  /** Only the requests that carry a trip, without the GET /vehicle-settings of the end of each run. */
  const posted = () => calls.filter((c) => c.body !== undefined);

  app.autoSync(); // not configured, nothing waiting
  queueTrip(queuedTrip('a'));
  app.autoSync(); // not configured
  saveSyncConfig({ url: 'http://srv:8787', token: '' });
  app.autoSync(); // API mode without a token
  saveSyncConfig({ token: 'T', auto: false });
  app.autoSync(); // automatic sending off
  assert.equal(sync.mock.callCount(), 0);
  assert.equal(calls.length, 0);

  // Configured and switched on, the cycle runs even with nothing waiting: it is how the settings the
  // server derives from the fill-ups reach the app (GET /vehicle-settings, js/data/sync.js).
  saveSyncConfig({ auto: true });
  store.delete('obd-livre:sync-queue');
  app.autoSync();
  await running;
  assert.equal(sync.mock.callCount(), 1);
  assert.deepEqual(calls.map((c) => c.method), ['GET']);
  assert.deepEqual(posted(), []);

  queueTrip(queuedTrip('a'));
  clock += 60_000;
  app.autoSync();
  await running;
  assert.equal(posted().length, 1);
  assert.equal(pendingTrips().length, 0);

  queueTrip(queuedTrip('b'));
  clock += 59_000;
  app.autoSync(); // under a minute since the last try
  assert.equal(sync.mock.callCount(), 2);
  clock += 1000;
  app.autoSync();
  await running;
  assert.equal(sync.mock.callCount(), 3);
  assert.equal(posted().at(-1).body.id, 'b');

  queueTrip(queuedTrip('c'));
  clock -= 3_600_000; // clock set back: the queue is not held for an hour
  app.autoSync();
  await running;
  assert.equal(sync.mock.callCount(), 4);
  assert.equal(pendingTrips().length, 0);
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
    : { status: 201, body: { ok: true } }));
  saveSyncConfig({ url: 'http://srv:8787', token: 'T', auto: true });
  const app = new App(); // no view created: boot() is what opens one, and it only runs in a page
  assert.equal(app.views.size, 0);
  assert.notEqual(app.settings.vehicle.pricePerUnit, 4.199);

  await app.sync();

  assert.equal(app.settings.vehicle.fuel, 'etanol');
  assert.equal(app.settings.vehicle.pricePerUnit, 4.199);
  assert.equal(app.settings.vehicle.correction, 1.04);
  assert.equal(app.tripConfig().pricePerUnit, 4.199, 'the trip computer runs on the new price');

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
  const app = new App();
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

test('sync: logs what was sent, what the server refused (rejected list) and the error', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  let failNetwork = false;
  mockFetch((url, init) => {
    const id = JSON.parse(init.body).id;
    if (id.startsWith('bad')) {
      return { status: 400, body: { error: { code: 'validation_error', message: 'O campo distanceKm deve ser um número.', field: 'distanceKm' } } };
    }
    if (id === 'later' && failNetwork) return new TypeError('Failed to fetch');
    return { status: 201, body: {} };
  });
  const app = new App();
  const events = [];
  app.on('sync', (r) => events.push(r));

  for (const id of ['bad0', 'ok0']) queueTrip(queuedTrip(id));
  let r = await app.sync();
  assert.equal(r.sent, 1);
  assert.equal(r.dropped, 1);
  assert.equal(r.error, null);
  assert.deepEqual(events, [r]);
  assert.deepEqual(app.logLines.map((l) => [l.dir, l.text]), [
    ['info', 'Integração: 1 viagem(ns) enviada(s).'],
    ['error', 'Integração: 1 viagem recusada pelo servidor (veja Ajustes → Integração).'],
  ]);

  app.logLines.length = 0;
  failNetwork = true;
  for (const id of ['bad1', 'ok1', 'bad2', 'later']) queueTrip(queuedTrip(id));
  r = await app.sync();
  assert.equal(r.sent, 1);
  assert.equal(r.dropped, 2);
  assert.match(r.error, /alcançar o servidor/);
  assert.deepEqual(app.logLines.map((l) => l.text), [
    'Integração: 1 viagem(ns) enviada(s).',
    'Integração: 2 viagens recusadas pelo servidor (veja Ajustes → Integração).',
    `Integração: ${r.error}`,
  ]);

  // Only refusals: the run's error is the report of those refusals, logged once.
  app.logLines.length = 0;
  store.delete('obd-livre:sync-queue');
  queueTrip(queuedTrip('bad3'));
  r = await app.sync();
  assert.equal(r.sent, 0);
  assert.equal(r.dropped, 1);
  assert.equal(r.pending, 0);
  assert.deepEqual(app.logLines.map((l) => l.text), [
    'Integração: 1 viagem recusada pelo servidor (veja Ajustes → Integração).',
  ]);

  app.logLines.length = 0;
  store.delete('obd-livre:sync-queue');
  r = await app.sync();
  assert.equal(r.sent, 0);
  assert.deepEqual(app.logLines, [], 'nada a enviar, nada no log');
});

// ------------------------------------------------------------------ end to end (simulator)

test('simulator end to end: the drive is saved while polling; killed app → trip queued at the next start', async () => {
  // A page for setStatus/updateWakeLock (boot() already skipped: main.js is imported).
  globalThis.window = globalThis;
  globalThis.document = { visibilityState: 'hidden' };
  const transport = createSimTransport({ delayScale: 0.02 }); // the simulated car follows the fake clock
  transport.kind = 'test'; // the App never sends simulator drives: pretend it is a real adapter
  const app = new App();
  // Each poll cycle = 4 s of driving (under the trip computer's 5 s gap): 35 cycles ≈ 2 min 20 s.
  app.on('sample', () => { clock += 4000; });
  try {
    await app.attach(transport);
    assert.equal(app.status, 'connected');
    assert.ok(app.drive, 'a viagem começa ao conectar');
    const { id } = app.drive;
    assert.equal(savedDrive().id, id);
    const deadline = performance.now() + 30_000;
    while (clock - T0 < 140_000) {
      assert.ok(performance.now() < deadline, 'o simulador parou de responder');
      await new Promise((r) => setTimeout(r, 10));
    }
    // The system kills the app: polling stops, no endDrive and no disconnect.
    app._closing = true;
    await app.stopPolling();
    await app.safeClose();
    assert.equal(app.drive?.id, id);
    const s = parseSavedDrive(store.get(DRIVE_KEY));
    assert.ok(s && clock - s.lastSeenAt <= 16_000, 'salva a cada 15 s');
    const expectedKm = savedTrip().distanceKm - s.start.distanceKm;

    const next = new App();
    const [trip] = pendingTrips();
    assert.equal(pendingTrips().length, 1);
    assert.equal(trip.id, id);
    assert.equal(trip.endedAt, new Date(s.lastSeenAt).toISOString());
    assert.ok(Math.abs(trip.distanceKm - expectedKm) < 0.0006);
    assert.ok(trip.distanceKm > 0.5, `km: ${trip.distanceKm}`);
    assert.ok(trip.maxSpeedKmh > 20);
    assert.equal(trip.vehicle.vin, '9ZZTESTE0XX000001');
    assert.equal(typeof trip.carDistanceStartKm, 'number', 'o simulador informa o PID 0x31');
    assert.ok(trip.carDistanceEndKm >= trip.carDistanceStartKm);
    assert.equal(next.drive, null);
    assert.equal(store.has(DRIVE_KEY), false);
  } finally {
    app._closing = true;
    await app.stopPolling();
    await app.safeClose();
    delete globalThis.document;
    delete globalThis.window;
  }
});
