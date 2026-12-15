// Reading and sending with the screen off. Two halves:
//
// 1. What the server loses when the reading loop is throttled, which is what Chromium does to the
//    timers of a hidden page (one wake-up per second, and one per minute once it has been hidden
//    for a few minutes). The readings the real App sends are run through the same TripSampleBuilder
//    + TripComputer the server uses, with the car's own counter (PID 0x31) advancing all the while:
//    this is the chain that ends in coverage under 0.5 and a km/L the API cannot answer.
// 2. The native background recording itself (js/transport/android.js + App), against a fake
//    window.AndroidBackground that behaves like the Java bridge: start() asks for the foreground
//    service and the promotion that follows reports the real state as
//    window.__obdNative("background-state", {running}), requestNotifications() answers with
//    window.__obdNative("notifications", {granted}).
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../js/main.js';
import {
  backgroundStatus, startBackgroundRecording, stopBackgroundRecording, confirmBackgroundRecording,
  ensureNotificationPermission, onAppVisibility, onBackgroundState,
} from '../js/transport/android.js';
import { saveSyncConfig } from '../js/data/sync.js';
import { TripSampleBuilder, pidFromKey } from '../js/obd/trip-sample.js';
import { TripComputer } from '../js/obd/fuel.js';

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
/**
 * Lets the pending promises and native events of a call settle. Several turns of the event loop,
 * not one wait: a native event can start the next step (the service being promoted answers the
 * start, which answers a permission request), and each turn moves the chain one step on.
 */
const settle = async (turns = 12) => {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setTimeout(resolve, 2));
};

const realFetch = globalThis.fetch;
/** Every batch of readings the app POSTed (the server side of the contract, docs/API.md). */
let posts = [];
/** fetch like the API: 200 to the readings (recorded), `vehicleSettings()` to GET /vehicle-settings. */
let vehicleSettings = () => ({});
let fetchCalls = [];
function apiFetch(url, init = {}) {
  fetchCalls.push(`${init.method || 'GET'} ${String(url).replace('http://srv:8787', '')}`);
  if (init.method === 'POST') posts.push({ url: String(url), body: JSON.parse(init.body) });
  const body = String(url).endsWith('/vehicle-settings') ? vehicleSettings() : { ok: true };
  return Promise.resolve({ status: 200, text: async () => JSON.stringify(body) });
}

test.beforeEach(() => {
  store.clear();
  clock = T0;
  Date.now = () => clock;
  delete globalThis.AndroidBackground;
  posts = [];
  fetchCalls = [];
  vehicleSettings = () => ({});
  globalThis.fetch = apiFetch;
  // The readings have somewhere to go: the service is only wanted then.
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
});
test.afterEach(() => { Date.now = realNow; });
test.after(() => { globalThis.fetch = realFetch; });

/**
 * What the server computes from the readings it received for `tripId`: every sample, ordered by t,
 * through TripSampleBuilder + TripComputer (the contract), plus the car's own counter.
 */
function serverTrip(tripId, config = {}) {
  const samples = posts.filter((p) => p.url.endsWith(`/trips/${tripId}/readings`)).flatMap((p) => p.body.samples)
    .sort((a, b) => a.t - b.t);
  const builder = new TripSampleBuilder();
  const trip = new TripComputer(config);
  let first = null;
  let last = null;
  for (const s of samples) {
    const values = new Map(Object.entries(s.v).map(([k, v]) => [pidFromKey(k), v]));
    trip.update(builder.push(s.t, values, { flex: config.fuel === 'flex' }));
    if (typeof s.v['31'] === 'number') { first ??= s.v['31']; last = s.v['31']; }
  }
  const final = posts.some((p) => p.url.endsWith(`/trips/${tripId}/readings`) && p.body.final);
  return { distanceKm: trip.state.distanceKm, fuelUsed: trip.state.fuelUsed, carKm: last - first, samples: samples.length, final };
}

/**
 * Fake window.AndroidBackground. `allowStart` false = Android refused the start (a start from the
 * background on Android 12+), `promote` false = the start was accepted and startForeground() then
 * failed, which is the case the page used to call a success; `notifications` = the permission
 * state, `grantOnRequest` = what the user taps.
 */
function installBridge(over = {}) {
  const calls = [];
  const bridge = {
    calls,
    running: false,
    allowStart: true,
    promote: true,
    notifications: true,
    grantOnRequest: true,
    status() {
      return JSON.stringify({
        supported: true, running: bridge.running, notifications: bridge.notifications, sdk: 35,
      });
    },
    start() {
      calls.push('start');
      if (!bridge.allowStart) return JSON.stringify({ ok: false, code: 'SERVICE_DENIED' });
      // Like the Java side: the start is answered at once and the promotion to the foreground
      // happens afterwards, reporting the state it really reached.
      if (bridge.promote) setTimeout(() => { bridge.running = true; emit('background-state', { running: true }); }, 1);
      return JSON.stringify({ ok: true });
    },
    stop() {
      calls.push('stop');
      if (!bridge.running) return;
      bridge.running = false;
      emit('background-state', { running: false });
    },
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

/** A whole drive (begin → samples → end) and what the server computes from its readings. */
async function driveAndSend(app, options) {
  app.beginDrive();
  const { id } = app.drive;
  driveFor(app, options);
  app.endDrive();
  await settle();
  return serverTrip(id);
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

test('reading loop at full speed or at 1 Hz: the whole route is measured', async () => {
  for (const everyMs of [200, 1000]) {
    store.clear();
    saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
    clock = T0;
    const trip = await driveAndSend(new App(), { seconds: 600, everyMs });
    // 60 km/h for 10 min = 10 km, and the car's counter agrees.
    assert.ok(trip.final, 'a viagem foi fechada');
    assert.ok(Math.abs(trip.distanceKm - 10) < 0.05, `${everyMs} ms: ${trip.distanceKm} km`);
    assert.ok(trip.distanceKm / trip.carKm > 0.9, `${everyMs} ms: cobertura ${trip.distanceKm / trip.carKm}`);
  }
});

test('reading loop at one sample a minute: every kilometre is lost and the coverage collapses', async () => {
  const trip = await driveAndSend(new App(), { seconds: 600, everyMs: 60000 });
  // The trip computer never integrates across a gap over 5 s, so nothing at all is measured…
  assert.equal(trip.distanceKm, 0);
  assert.equal(trip.fuelUsed, 0);
  // …while the car's own counter went on: the API sees 10 km driven without the app, a coverage of
  // 0 (under the server's 0.5) and no km/L for the tank.
  assert.ok(Math.abs(trip.carKm - 10) < 0.05, `${trip.carKm} km no contador`);
  assert.equal(trip.distanceKm / trip.carKm, 0);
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

test('notification denied: the sending still goes on and the user is told', async (t) => {
  const bridge = installBridge({ notifications: false, grantOnRequest: false });
  const app = new App();
  const warn = t.mock.method(app, 'warnBackgroundOnce', () => {});
  app.beginDrive();
  await settle();
  assert.equal(bridge.running, true); // only the line in the shade is missing
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /notificaç/i);
  assert.equal(warn.mock.calls[0].arguments[1], 'notifications', 'outro assunto, outro aviso');
});

test('Android refuses the service: the drive is still sent and the user is told', async (t) => {
  const bridge = installBridge({ allowStart: false });
  const app = new App();
  const warn = t.mock.method(app, 'warnBackgroundOnce', () => {});
  app.beginDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start']);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /tela ligada/i);
  assert.equal(app.logLines.some((l) => /tela apagada/.test(l.text)), true);
  const { id } = app.drive;
  driveFor(app, { seconds: 600 });
  app.endDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start', 'stop']);
  assert.ok(Math.abs(serverTrip(id).distanceKm - 10) < 0.05); // nothing was lost while the screen was on
});

test('the warning is shown once per app run, however often it is needed', (t) => {
  const toasts = installFakeDom();
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the toasts' own timers never outlive the test
  const app = new App();
  app.warnBackgroundOnce('primeiro aviso');
  app.warnBackgroundOnce('segundo aviso');
  assert.deepEqual(toasts(), ['primeiro aviso']);
});

test('no server set up: the readings go nowhere, so the phone is not held awake; set up mid-drive, it is', async () => {
  const bridge = installBridge();
  saveSyncConfig({ url: '', token: '' });
  const app = new App();
  const told = [];
  app.on('no-server', () => told.push(1));
  app.beginDrive();
  await settle();
  assert.deepEqual(bridge.calls, [], 'sem servidor, o serviço não sobe');
  assert.equal(told.length, 1, 'o usuário fica sabendo que nada está indo para lugar nenhum');
  driveFor(app, { seconds: 60 });
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' }); // the Integração card
  app.onSyncConfigChanged();
  await settle();
  assert.deepEqual(bridge.calls, ['start']);
  assert.equal(bridge.running, true);
  const { id } = app.drive;
  app.endDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start', 'stop']);
  assert.equal(serverTrip(id).samples, 61, 'o que estava na memória foi junto');
});

/**
 * A page for the toasts (ui/dom.js), undone afterwards so no other test inherits it. Returns the
 * texts shown so far.
 */
function usePage(t) {
  const toasts = installFakeDom();
  t.after(() => {
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
    delete globalThis.Node;
  });
  return toasts;
}

/**
 * Timers created during the test do not outlive it: a toast holds one for 10 s, which would keep
 * the test process alive long after the assertions are done.
 */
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

/** A drive in progress with the service up, as it is on the road with the phone in the pocket. */
async function drivingWithServiceUp(app, bridge) {
  app.beginDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start']);
  assert.equal(bridge.running, true);
  driveFor(app, { seconds: 300 });
  app.setStatus('connected'); // what onPollError looks at to decide the ignition went off
}

test('a transient read error does not drop the service: the rest of the route is still measured', async (t) => {
  // The bug: onPollError ends the drive at the first read error, the service comes down with it,
  // and the beginDrive of the recovery tries to put it back up from the background — which Android
  // 12+ refuses. The rest of the route then comes back from the API as kmWithoutApp.
  const bridge = installBridge();
  usePage(t);
  const app = new App();
  await drivingWithServiceUp(app, bridge);
  t.mock.timers.enable({ apis: ['setTimeout'] }); // no toast or grace timer outlives the test

  app.onPollError({ code: 'NO_DATA', message: 'O carro não respondeu (NO DATA).' });
  assert.equal(app.drive, null, 'a viagem foi encerrada (o caso comum é a ignição desligada)');
  assert.equal(app.status, 'no-ecu');
  assert.deepEqual(bridge.calls, ['start'], 'o serviço não foi derrubado durante a recuperação');
  assert.equal(bridge.running, true);

  sample(app, 1000, 60, 40006); // the car answers again, seconds later
  assert.ok(app.drive, 'uma viagem nova começou');
  assert.equal(app.ecuLost, false);
  assert.deepEqual(bridge.calls, ['start'], 'nada foi repartido do background');
  assert.equal(bridge.running, true, 'a coleta nunca parou');

  const { id } = app.drive;
  driveFor(app, { seconds: 300, startKm: 40006 });
  app.endDrive();
  assert.deepEqual(bridge.calls, ['start', 'stop'], 'a viagem acabou: o serviço caiu');
  t.mock.timers.reset();
  await settle();
  const trip = serverTrip(id);
  assert.ok(trip.distanceKm > 1, `o resto da rota foi medido: ${trip.distanceKm} km`);
});

test('the car does not come back: the grace window ends and the wake lock is let go', async (t) => {
  // The other half of the fix: holding the service for as long as the link is up would keep a
  // partial wake lock all night after parking (adapters stay powered with the ignition off).
  const bridge = installBridge();
  usePage(t);
  const app = new App();
  await drivingWithServiceUp(app, bridge);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  app.onPollError({ code: 'NO_DATA', message: 'sem resposta' });
  assert.equal(bridge.running, true, 'a carência começou');
  t.mock.timers.tick(app.bgGraceMs - 1);
  assert.equal(bridge.running, true, 'ainda dentro da carência');
  t.mock.timers.tick(1);
  assert.deepEqual(bridge.calls, ['start', 'stop'], 'a ignição foi desligada de verdade');
  assert.equal(bridge.running, false);
  assert.equal(app._bgWanted, false);
  assert.equal(app.logLines.some((l) => /não voltou a responder/.test(l.text)), true);
});

test('the grace window never puts the service up on its own', async (t) => {
  // A read error with no drive in progress (nothing to collect) must not start anything: the
  // service exists for a drive or a recording, and a start from the background is refused anyway.
  const bridge = installBridge();
  usePage(t);
  const app = new App();
  app.setStatus('connected');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  app.onPollError({ code: 'NO_DATA', message: 'sem resposta' });
  assert.deepEqual(bridge.calls, []);
  assert.equal(app._bgGrace, false);
  assert.equal(app._bgWanted, false);
});

test('the link dropping during the grace window takes the service down at once', async (t) => {
  const bridge = installBridge();
  usePage(t);
  const app = new App();
  await drivingWithServiceUp(app, bridge);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  app.onPollError({ code: 'NO_DATA', message: 'sem resposta' });
  assert.equal(bridge.running, true);
  app.cleanupLink(); // the adapter was unplugged: there is no recovery left to wait for
  assert.deepEqual(bridge.calls, ['start', 'stop']);
  assert.equal(app._bgGrace, false);
});

test('the service is accepted and never reaches the foreground: the user is warned, not reassured', async (t) => {
  // Issue #6: start() only answers that Android accepted the start. startForeground() runs later
  // and can fail (e.g. a connectedDevice service without the Bluetooth permission), and the page
  // used to say "pode guardar o celular" all the same.
  const bridge = installBridge({ promote: false });
  const app = new App();
  app.bgConfirmMs = 1;
  const warn = t.mock.method(app, 'warnBackgroundOnce', () => {});
  app.beginDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start']);
  assert.equal(bridge.running, false, 'o serviço não chegou ao primeiro plano');
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /tela ligada/i);
  assert.equal(app.logLines.some((l) => /não chegou ao primeiro plano/.test(l.text)), true);
  assert.equal(app.logLines.some((l) => /pode guardar o celular/.test(l.text)), false,
    'o app não diz que está gravando quando não está');
});

test('the service really goes up: the page only says so after the promotion is reported', async (t) => {
  const bridge = installBridge();
  const app = new App();
  const warn = t.mock.method(app, 'warnBackgroundOnce', () => {});
  app.beginDrive();
  await settle();
  assert.equal(bridge.running, true);
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(app.logLines.some((l) => /pode guardar o celular/.test(l.text)), true);
});

test('a denied notification does not silence the service dropping later in the drive', async (t) => {
  // The drive records fine without the line in the shade, so the user is told that once. When
  // Android then stops the service, the instruction that matters ("keep the screen on") has to get
  // through all the same.
  const bridge = installBridge({ notifications: false, grantOnRequest: false });
  usePage(t);
  dropPendingTimers(t); // the toasts are real here, and each one lasts 10 s
  const app = new App();
  const off = wireBackgroundState(app);
  app.beginDrive();
  await settle();
  assert.equal(bridge.running, true, 'a gravação com a tela apagada funciona');
  assert.equal(app._bgWarned.has('notifications'), true, 'o aviso da notificação foi dado');

  bridge.running = false; // Android stopped it
  emit('background-state', { running: false });
  await settle();
  off();
  // `_bgWarned` is the gate itself: the subject in it is the warning that reached the user.
  assert.deepEqual([...app._bgWarned], ['notifications', 'service'],
    'o aviso de deixar a tela ligada também saiu');
  assert.equal(app.logLines.some((l) => /derrubou o serviço/.test(l.text)), true);
});

test('the system stops the service mid-drive: the page hears it and warns', async (t) => {
  const bridge = installBridge();
  const app = new App();
  const warn = t.mock.method(app, 'warnBackgroundOnce', () => {});
  const off = wireBackgroundState(app); // what boot() wires inside the Android app
  app.beginDrive();
  await settle();
  assert.equal(warn.mock.callCount(), 0, 'nada a avisar enquanto está de pé');

  bridge.running = false; // Android stopped it: the page never asked for this
  emit('background-state', { running: false });
  await settle();
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /tela ligada/i);

  app.endDrive(); // the stop the page itself asks for says nothing to the user
  await settle();
  off();
  assert.equal(warn.mock.callCount(), 1);
});

test('back in the foreground, a service that should be up and is not is started again', async (t) => {
  // Android 12+ refuses a start from the background, so the drive that lost the service only gets
  // it back when the app comes to the front (boot() calls this on "app-state").
  const bridge = installBridge({ allowStart: false });
  const app = new App();
  t.mock.method(app, 'warnBackgroundOnce', () => {});
  app.beginDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start']);
  assert.equal(bridge.running, false);

  bridge.allowStart = true; // the app is in the foreground now
  app.retryBackgroundRecording();
  await settle();
  assert.deepEqual(bridge.calls, ['start', 'start']);
  assert.equal(bridge.running, true);

  app.endDrive();
  await settle();
  assert.deepEqual(bridge.calls, ['start', 'start', 'stop']);
});

test('nothing wanted: coming back to the front starts nothing', async () => {
  const bridge = installBridge();
  const app = new App();
  app.retryBackgroundRecording();
  await settle();
  assert.deepEqual(bridge.calls, []);
});

test('without the Android app there is nothing to turn on and nothing breaks', async () => {
  const app = new App();
  const trip = await driveAndSend(app, { seconds: 600 });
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
    { ok: false, code: 'UNSUPPORTED', message: 'Esta versão do app não continua lendo o carro com a tela apagada.' });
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

test('confirmBackgroundRecording: the event, the state already up, and the deadline', async () => {
  assert.equal(await confirmBackgroundRecording(), false); // no bridge: nothing to confirm
  const bridge = installBridge();
  bridge.running = true;
  assert.equal(await confirmBackgroundRecording(), true); // already in the foreground

  bridge.running = false;
  const coming = confirmBackgroundRecording({ timeoutMs: 1000 });
  emit('background-state', { running: true }); // the promotion made it
  assert.equal(await coming, true);

  // The promotion failed: no event ever comes and the deadline answers with the real state.
  assert.equal(await confirmBackgroundRecording({ timeoutMs: 20 }), false);
  bridge.running = true;
  assert.equal(await confirmBackgroundRecording({ timeoutMs: 20 }), true);
});

test('onBackgroundState reports the service going up and coming down', async () => {
  const seen = [];
  const off = onBackgroundState((running) => seen.push(running));
  emit('background-state', { running: true });
  emit('background-state', { running: false });
  emit('background-state', {}); // a payload without it is not "up"
  await settle();
  off();
  emit('background-state', { running: true });
  await settle();
  assert.deepEqual(seen, [true, false, false]);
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

/** GET /vehicle-settings answers `vehicle`; returns the requests made. */
function mockFetch(vehicle, correctionUnit = 'L') {
  vehicleSettings = () => ({ version: 'v1', vehicle, correctionUnit, reasons: {}, warnings: [] });
  fetchCalls = [];
  return fetchCalls;
}

/** The cue boot() wires inside the Android app: the real state of the service. */
function wireBackgroundState(app) {
  return onBackgroundState((running) => app.onBackgroundState(running));
}

/** The cue boot() wires inside the Android app: coming back to the front runs a sync. */
function wireVisibility(app) {
  return onAppVisibility((visible) => {
    if (visible) app.autoSync();
  });
}

test('the app comes back to the front mid-drive: the settings are applied and the service stays up', async () => {
  // These two never ran together before: #3 made coming back to the foreground call autoSync, and
  // the settings the server derives are applied in App#sync (not in the Integração card any more).
  // So a drive recorded with the screen off is exactly when the new price now lands.
  const bridge = installBridge();
  const calls = mockFetch({ fuel: 'etanol', ethanolShare: null, pricePerUnit: 4.199, correction: 1.04 });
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

  const { id } = app.drive;
  driveFor(app, { seconds: 300, startKm: 40005 });
  app.endDrive();
  await settle();
  assert.ok(serverTrip(id).distanceKm > 1, 'the readings still went');
  const last = posts.filter((p) => p.url.includes(id)).at(-1);
  assert.equal(last.body.final, true);
  assert.equal(last.body.config.correction, 1.04, 'they went out with the factor the server sent');
  assert.equal(last.body.config.pricePerUnit, 4.199);
  assert.equal(bridge.running, false, 'the service came down with the drive');
});

test('the server changing the unit mid-drive restarts the fuel, never a negative total', async () => {
  // GNV is measured in m³: setConfig restarts the fuel totals, so what was counted in litres is not
  // added to cubic metres. The drive goes on, the figures on screen stay sane, and the batches that
  // follow carry the new configuration (the server recomputes the trip with the most recent one).
  const bridge = installBridge();
  mockFetch({ fuel: 'gnv', ethanolShare: null, pricePerUnit: 4.5, correction: 1.02 }, 'm³');
  const app = new App();
  app.beginDrive();
  await settle();
  driveFor(app, { seconds: 300 });

  await app.sync();

  assert.equal(app.settings.vehicle.fuel, 'gnv');
  assert.ok(app.drive, 'the drive is still running');
  assert.equal(bridge.running, true, 'the service is still up');
  const { id } = app.drive;
  driveFor(app, { seconds: 300, startKm: 40005 });
  const st = app.trip.state;
  assert.equal(st.unit, 'm³');
  assert.ok(st.fuelUsed >= 0, 'no negative fuel after the restart');
  assert.ok(st.idleFuelUsed >= 0);
  assert.ok(st.distanceKm > 9, 'the distance was never restarted');
  app.endDrive();
  await settle();
  const last = posts.filter((p) => p.url.includes(id)).at(-1);
  assert.equal(last.body.config.fuel, 'gnv', 'the server recomputes with the newest configuration');
});
