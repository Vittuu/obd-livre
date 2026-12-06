// Recording with the screen off. Two halves:
//
// 1. What the app loses when the reading loop is throttled, which is what Chromium does to the
//    timers of a hidden page (one wake-up per second, and one per minute once it has been hidden
//    for a few minutes). Measured against the real App + TripComputer with the car's own counter
//    (PID 0x31) advancing all the while: this is the chain that ends in coverage under 0.5 and a
//    km/L the API cannot answer.
// 2. The native background recording itself (js/transport/android.js + App), against a fake
//    window.AndroidBackground that behaves like the Java bridge: start() puts the foreground
//    service up, requestNotifications() answers with window.__obdNative("notifications", {granted}).
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../js/main.js';
import {
  backgroundStatus, startBackgroundRecording, stopBackgroundRecording,
  ensureNotificationPermission, onAppVisibility,
} from '../js/transport/android.js';
import { saveSyncConfig } from '../js/data/sync.js';

globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const T0 = Date.UTC(2026, 11, 5, 8, 0, 0);
const realNow = Date.now;
let clock = T0;

/** Native event, delivered asynchronously like evaluateJavascript does. */
const emit = (type, payload) => setTimeout(() => globalThis.__obdNative?.(type, payload), 1);
/** Lets the pending promises and native events of a call settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

test.beforeEach(() => {
  store.clear();
  clock = T0;
  Date.now = () => clock;
  delete globalThis.AndroidBackground;
});
test.afterEach(() => { Date.now = realNow; });

/**
 * Fake window.AndroidBackground. `allowStart` false = Android refused the foreground service,
 * `notifications` = the permission state, `grantOnRequest` = what the user taps.
 */
function installBridge(over = {}) {
  const calls = [];
  const bridge = {
    calls,
    running: false,
    allowStart: true,
    notifications: true,
    grantOnRequest: true,
    status() {
      return JSON.stringify({
        supported: true, running: bridge.running, notifications: bridge.notifications, sdk: 35,
      });
    },
    start() {
      calls.push('start');
      bridge.running = bridge.allowStart;
      return JSON.stringify(bridge.allowStart ? { ok: true } : { ok: false, code: 'SERVICE_DENIED' });
    },
    stop() { calls.push('stop'); bridge.running = false; },
    requestNotifications() {
      calls.push('requestNotifications');
      bridge.notifications = bridge.grantOnRequest;
      emit('notifications', { granted: bridge.grantOnRequest });
    },
    ...over,
  };
  globalThis.AndroidBackground = bridge;
  return bridge;
}

/**
 * One poll cycle `everyMs` after the previous one: a car at `speedKmh` (MAP method) and the car's
 * own distance counter (PID 0x31) advancing with it, as it does in the real car.
 */
function sample(app, everyMs, speedKmh, counterKm) {
  clock += everyMs;
  app.onSample(clock, new Map([
    [0x0D, speedKmh], [0x0C, 2200], [0x0B, 45], [0x0F, 30], [0x31, counterKm],
  ]));
}

/**
 * `seconds` of driving at `speedKmh`, sampled every `everyMs`. The car's own counter starts at
 * 40 000 km and always advances by the real distance, whatever the app managed to read.
 */
function driveFor(app, { seconds, speedKmh = 60, everyMs = 1000, startKm = 40000 }) {
  const carKm = (ms) => startKm + (speedKmh * ms) / 3600000;
  sample(app, everyMs, speedKmh, carKm(0)); // first reading of the drive
  for (let ms = everyMs; ms <= seconds * 1000; ms += everyMs) sample(app, everyMs, speedKmh, carKm(ms));
}

/** A whole drive (begin → samples → end) and the trip it became. */
function driveAndQueue(app, options) {
  app.beginDrive();
  driveFor(app, options);
  return app.endDrive();
}

/** Enough DOM for the toasts of ui/dom.js, so the real warning path can be exercised. */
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
  return () => (globalThis.document.body.children[0]?.children || []).map((t) => t.children[0]);
}

// ---------------------------------------------------------------------------
// 1. What a throttled reading loop costs (the reason for everything below)

test('reading loop at full speed or at 1 Hz: the whole route is measured', () => {
  for (const everyMs of [200, 1000]) {
    store.clear();
    clock = T0;
    const trip = driveAndQueue(new App(), { seconds: 600, everyMs });
    // 60 km/h for 10 min = 10 km, and the car's counter agrees.
    assert.ok(Math.abs(trip.distanceKm - 10) < 0.05, `${everyMs} ms: ${trip.distanceKm} km`);
    const carKm = trip.carDistanceEndKm - trip.carDistanceStartKm;
    assert.ok(trip.distanceKm / carKm > 0.9, `${everyMs} ms: cobertura ${trip.distanceKm / carKm}`);
  }
});

test('reading loop at one sample a minute: every kilometre is lost and the coverage collapses', () => {
  const trip = driveAndQueue(new App(), { seconds: 600, everyMs: 60000 });
  // The trip computer never integrates across a gap over 5 s, so nothing at all is measured…
  assert.equal(trip.distanceKm, 0);
  assert.equal(trip.fuelUsed, 0);
  // …while the car's own counter went on: the API sees 10 km driven without the app, a coverage of
  // 0 (under the server's 0.5) and no km/L for the tank.
  const carKm = trip.carDistanceEndKm - trip.carDistanceStartKm;
  assert.ok(Math.abs(carKm - 10) < 0.05, `${carKm} km no contador`);
  assert.equal(trip.distanceKm / carKm, 0);
});

// ---------------------------------------------------------------------------
// 2. The native background recording

test('the service goes up when the drive starts and down when it ends', async () => {
  const bridge = installBridge();
  const app = new App();
  app.beginDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start']);
  assert.equal(bridge.running, true);
  driveFor(app, { seconds: 600 });
  app.endDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start', 'stop']);
  assert.equal(bridge.running, false);
});

test('the drive ends while the notification request is on screen: the service never goes up', async () => {
  const bridge = installBridge({ notifications: false, requestNotifications() { bridge.calls.push('requestNotifications'); } });
  const app = new App();
  app.beginDrive();
  app.endDrive(); // too short to be a trip, but the drive is over all the same
  emit('notifications', { granted: true }); // the user only answers now
  await settle();
  assert.deepEqual(bridge.calls, ['requestNotifications', 'stop']);
  assert.equal(bridge.running, false);
});

test('the notification permission is only asked for when the first drive starts', async () => {
  const bridge = installBridge({ notifications: false });
  const app = new App();
  await settle();
  assert.deepEqual(bridge.calls, []); // nothing on startup
  app.beginDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['requestNotifications', 'start']);
});

test('notification denied: the recording still goes on and the user is told', async (t) => {
  const bridge = installBridge({ notifications: false, grantOnRequest: false });
  const app = new App();
  const warn = t.mock.method(app, 'warnBackgroundOnce', () => {});
  app.beginDrive();
  await settle();
  assert.equal(bridge.running, true); // only the line in the shade is missing
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /notificaç/i);
});

test('Android refuses the service: the drive is still recorded and the user is told', async (t) => {
  const bridge = installBridge({ allowStart: false });
  const app = new App();
  const warn = t.mock.method(app, 'warnBackgroundOnce', () => {});
  app.beginDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start']);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /tela ligada/i);
  assert.equal(app.logLines.some((l) => /tela apagada/.test(l.text)), true);
  driveFor(app, { seconds: 600 });
  const trip = app.endDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start', 'stop']);
  assert.ok(Math.abs(trip.distanceKm - 10) < 0.05); // nothing was lost while the screen was on
});

test('the warning is shown once per app run, however often it is needed', (t) => {
  const toasts = installFakeDom();
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the toasts' own timers never outlive the test
  const app = new App();
  app.warnBackgroundOnce('primeiro aviso');
  app.warnBackgroundOnce('segundo aviso');
  assert.deepEqual(toasts(), ['primeiro aviso']);
});

test('a recording still going holds the service after the drive ended', async () => {
  const bridge = installBridge();
  const app = new App();
  app.beginDrive();
  await settle();
  app.recorder = { recording: true }; // "Gravar" was tapped
  app.endDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start']); // the recording is still collecting
  app.recorder = null;
  app.updateBackgroundRecording();
  await settle();
  assert.deepEqual(bridge.calls, ['start', 'stop']);
});

test('without the Android app there is nothing to turn on and nothing breaks', async () => {
  const app = new App();
  const trip = driveAndQueue(app, { seconds: 600 });
  await settle();
  assert.equal(app._bgWanted, false);
  assert.ok(Math.abs(trip.distanceKm - 10) < 0.05);
});

// ---------------------------------------------------------------------------
// 3. The bridge of js/transport/android.js on its own

test('backgroundStatus: everything off without the bridge, the native state with it', () => {
  assert.deepEqual(backgroundStatus(), { supported: false, running: false, notifications: false });
  const bridge = installBridge();
  bridge.running = true;
  assert.deepEqual(backgroundStatus(), { supported: true, running: true, notifications: true, sdk: 35 });
});

test('startBackgroundRecording: a pt-BR message for every refusal, and it never throws', () => {
  assert.deepEqual(startBackgroundRecording(),
    { ok: false, code: 'UNSUPPORTED', message: 'Esta versão do app não grava com a tela apagada.' });
  const bridge = installBridge({ allowStart: false });
  const denied = startBackgroundRecording();
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'SERVICE_DENIED');
  assert.match(denied.message, /tela apagada/);
  bridge.allowStart = true;
  assert.deepEqual(startBackgroundRecording(), { ok: true, code: null, message: null });
  bridge.start = () => { throw new Error('serviço morreu'); };
  assert.equal(startBackgroundRecording().ok, false);
  // An unknown code still gets a message instead of "undefined".
  bridge.start = () => JSON.stringify({ ok: false, code: 'VAI_SABER' });
  assert.match(startBackgroundRecording().message, /tela apagada/);
});

test('stopBackgroundRecording is a no-op without the bridge and never throws', () => {
  stopBackgroundRecording();
  const bridge = installBridge({ stop() { throw new Error('serviço morreu'); } });
  stopBackgroundRecording();
  assert.deepEqual(bridge.calls, []);
});

test('ensureNotificationPermission: granted at once, one system request shared, timeout', async () => {
  assert.equal(await ensureNotificationPermission(), false); // no bridge
  const bridge = installBridge();
  assert.equal(await ensureNotificationPermission(), true); // already allowed: nothing asked
  assert.deepEqual(bridge.calls, []);

  bridge.notifications = false;
  const both = await Promise.all([ensureNotificationPermission(), ensureNotificationPermission()]);
  assert.deepEqual(both, [true, true]);
  assert.deepEqual(bridge.calls, ['requestNotifications']); // only one request on screen

  bridge.notifications = false;
  bridge.requestNotifications = () => { bridge.calls.push('requestNotifications'); }; // never answered
  assert.equal(await ensureNotificationPermission({ timeoutMs: 20 }), false);
  // A request interrupted and granted meanwhile still counts as granted.
  bridge.requestNotifications = () => { bridge.notifications = true; };
  assert.equal(await ensureNotificationPermission({ timeoutMs: 20 }), true);
});

test('onAppVisibility reports the app going to the background and coming back', async () => {
  const seen = [];
  const off = onAppVisibility((visible) => seen.push(visible));
  emit('app-state', { visible: false });
  emit('app-state', { visible: true });
  await settle();
  off();
  emit('app-state', { visible: false });
  await settle();
  assert.deepEqual(seen, [false, true]);
});

// ---------------------------------------------------------------------------
// 3. The two halves together: a sync while the drive runs with the screen off

const realFetch = globalThis.fetch;
test.after(() => { globalThis.fetch = realFetch; });

/** fetch that answers GET /vehicle-settings with `vehicle`, and 201 to anything else. */
function mockFetch(vehicle, correctionUnit = 'L') {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${String(url).replace('http://srv:8787', '')}`);
    const body = String(url).endsWith('/vehicle-settings')
      ? { version: 'v1', vehicle, correctionUnit, reasons: {}, warnings: [] }
      : { ok: true };
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  return calls;
}

/** The cue boot() wires inside the Android app: coming back to the front runs a sync. */
function wireVisibility(app) {
  return onAppVisibility((visible) => {
    if (visible) app.autoSync();
    else app.saveTrip();
  });
}

test('the app comes back to the front mid-drive: the settings are applied and the service stays up', async () => {
  // These two never ran together before: #3 made coming back to the foreground call autoSync, and
  // the settings the server derives are applied in App#sync (not in the Integração card any more).
  // So a drive recorded with the screen off is exactly when the new price now lands.
  const bridge = installBridge();
  const calls = mockFetch({ fuel: 'etanol', ethanolShare: null, pricePerUnit: 4.199, correction: 1.04 });
  saveSyncConfig({ url: 'http://srv:8787', token: 'T', auto: true });
  const app = new App();
  app.beginDrive();
  await settle();
  assert.equal(bridge.running, true, 'the service is up for the drive');
  driveFor(app, { seconds: 300 });
  const kmBefore = app.trip.state.distanceKm;
  assert.ok(kmBefore > 1, 'the drive measured something before the sync');

  const off = wireVisibility(app);
  emit('app-state', { visible: false }); // screen off: the page stays visible to the engine
  emit('app-state', { visible: true });
  await settle();
  off();

  assert.ok(calls.some((c) => c.endsWith('/vehicle-settings')), 'coming back to the front read the settings');
  assert.equal(app.settings.vehicle.pricePerUnit, 4.199);
  assert.equal(app.settings.vehicle.correction, 1.04);
  assert.equal(app.tripConfig().pricePerUnit, 4.199, 'the trip computer runs on the new price');
  // What must not happen: the drive interrupted or the service dropped by the settings landing.
  assert.ok(app.drive, 'the drive is still running');
  assert.equal(bridge.running, true, 'the service is still up');
  assert.ok(app.trip.state.distanceKm >= kmBefore, 'no kilometre was lost');

  driveFor(app, { seconds: 300, startKm: 40005 });
  const trip = app.endDrive();
  await settle();
  assert.ok(trip.distanceKm > 1, 'the trip was still recorded');
  assert.equal(trip.correction, 1.04, 'it went out with the factor the server sent');
  assert.equal(bridge.running, false, 'the service came down with the drive');
});

test('the server changing the unit mid-drive restarts the fuel, never a negative total', async () => {
  // GNV is measured in m³: setConfig restarts the fuel totals, so what was counted in litres is not
  // added to cubic metres. The drive goes on and the record stays sane (buildTripRecord floors at 0).
  const bridge = installBridge();
  mockFetch({ fuel: 'gnv', ethanolShare: null, pricePerUnit: 4.5, correction: 1.02 }, 'm³');
  saveSyncConfig({ url: 'http://srv:8787', token: 'T', auto: true });
  const app = new App();
  app.beginDrive();
  await settle();
  driveFor(app, { seconds: 300 });

  await app.sync();

  assert.equal(app.settings.vehicle.fuel, 'gnv');
  assert.ok(app.drive, 'the drive is still running');
  assert.equal(bridge.running, true, 'the service is still up');
  driveFor(app, { seconds: 300, startKm: 40005 });
  const trip = app.endDrive();
  await settle();
  assert.equal(trip.fuelUnit, 'm³');
  assert.ok(trip.fuelUsed >= 0, 'no negative fuel after the restart');
  assert.ok(trip.idleFuelUsed >= 0);
  assert.ok(trip.distanceKm > 1, 'the distance was never restarted');
});
