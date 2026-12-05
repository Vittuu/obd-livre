// Android app transport (js/transport/android.js) against a fake window.AndroidBluetooth that
// behaves like the Java bridge: connect() returns a session number and the async events sent
// through window.__obdNative carry it ("open"/"close" {session, …}, "data" {s, d}).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAndroidApp, listPairedDevices, createAndroidTransport, lastDevice, ensurePermission,
} from '../js/transport/android.js';
import { CarSimulator } from '../js/sim/simulator.js';
import { ELM327 } from '../js/elm/elm327.js';
import { OBD } from '../js/obd/obd.js';

globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

/** Native event, delivered now. */
const native = (type, payload) => globalThis.__obdNative?.(type, payload);
/** Native event, delivered asynchronously like evaluateJavascript does. */
const emit = (type, payload) => setTimeout(() => native(type, payload), 1);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ADDRESS = 'AA:BB:CC:DD:EE:FF';

function installBridge(over = {}) {
  const calls = [];
  const bridge = {
    calls,
    /** Like BluetoothBridge.session: connect() starts a new session, disconnect() ends it. */
    session: 0,
    /** false = the adapter never answers the connection (no "open" event). */
    answerConnect: true,
    permission: true,
    grantOnRequest: true,
    devices: [
      { name: 'JBL Flip 7', address: '11:22:33:44:55:66', type: 1 },
      { name: 'OBDII', address: ADDRESS, type: 1 },
      { name: 'Relógio', address: '01:02:03:04:05:06', type: 2 },
    ],
    openResult: { ok: true, name: 'OBDII' },
    status() { return JSON.stringify({ supported: true, enabled: true, permission: bridge.permission, connected: false, sdk: 34 }); },
    requestPermission() {
      calls.push('requestPermission');
      bridge.permission = bridge.grantOnRequest;
      emit('permission', { granted: bridge.grantOnRequest });
    },
    pairedDevices() { return JSON.stringify({ ok: true, devices: bridge.devices }); },
    connect(address) {
      calls.push(`connect:${address}`);
      const session = ++bridge.session;
      if (bridge.answerConnect) emit('open', { session, ...bridge.openResult });
      return session;
    },
    write(text) { calls.push(`write:${text}`); bridge.onWrite?.(text); },
    disconnect() { calls.push('disconnect'); bridge.session++; },
    openSettings() { calls.push('openSettings'); },
    /** "data" event of a session (default: the current one). */
    data(text, session = bridge.session) { native('data', { s: session, d: text }); },
    /** "close" event (link lost) of a session (default: the current one). */
    drop(message, session = bridge.session) { native('close', { session, message }); },
    ...over,
  };
  globalThis.AndroidBluetooth = bridge;
  return bridge;
}

test.afterEach(() => {
  delete globalThis.AndroidBluetooth;
  store.clear();
});

test('isAndroidApp: only with the native bridge', () => {
  assert.equal(isAndroidApp(), false);
  installBridge();
  assert.equal(isAndroidApp(), true);
});

test('listPairedDevices: OBD-looking adapters first, BLE-only devices hidden, errors mapped', () => {
  installBridge();
  const r = listPairedDevices();
  assert.equal(r.ok, true);
  assert.deepEqual(r.devices.map((d) => d.name), ['OBDII', 'JBL Flip 7']);
  assert.equal(r.devices[0].likelyObd, true);

  installBridge({ pairedDevices: () => JSON.stringify({ ok: false, error: 'BLUETOOTH_OFF' }) });
  const off = listPairedDevices();
  assert.equal(off.ok, false);
  assert.equal(off.error, 'BLUETOOTH_OFF');
  assert.match(off.message, /desligado/);

  installBridge({ pairedDevices: () => 'lixo' });
  assert.equal(listPairedDevices().ok, false);
});

test('ensurePermission: asks once and resolves with the answer', async () => {
  const b = installBridge({ permission: false });
  assert.equal(await ensurePermission(), true);
  assert.deepEqual(b.calls, ['requestPermission']);
  const denied = installBridge({ permission: false, grantOnRequest: false });
  assert.equal(await ensurePermission(), false);
  assert.deepEqual(denied.calls, ['requestPermission']);
});

test('ensurePermission: concurrent callers share one system request', async () => {
  const b = installBridge({ permission: false });
  const answers = await Promise.all([ensurePermission(), ensurePermission(), ensurePermission()]);
  assert.deepEqual(answers, [true, true, true]);
  assert.deepEqual(b.calls, ['requestPermission'], 'one dialog for everyone');

  // Once answered, a later need asks again.
  b.permission = false;
  assert.equal(await ensurePermission(), true);
  assert.deepEqual(b.calls, ['requestPermission', 'requestPermission']);

  // Denied: every waiting caller gets false.
  const denied = installBridge({ permission: false, grantOnRequest: false });
  assert.deepEqual(await Promise.all([ensurePermission(), ensurePermission()]), [false, false]);
  assert.deepEqual(denied.calls, ['requestPermission']);
});

test('ensurePermission: an interrupted request answered "not granted" reports the current state', async () => {
  installBridge({
    permission: false,
    requestPermission() {
      this.calls.push('requestPermission');
      this.permission = true; // granted meanwhile
      emit('permission', { granted: false });
    },
  });
  assert.equal(await ensurePermission(), true);
});

test('transport: open, write, data, native close (link lost) and remembered device', async () => {
  const b = installBridge();
  const t = createAndroidTransport({ name: 'OBDII', address: ADDRESS });
  assert.equal(t.kind, 'native');
  assert.match(t.label, /OBDII/);
  const chunks = [];
  const closes = [];
  t.onData((c) => chunks.push(c));
  t.onClose((err) => closes.push(err));
  await t.open();
  assert.equal(t.isOpen, true);
  assert.deepEqual(b.calls, [`connect:${ADDRESS}`]);
  assert.deepEqual(lastDevice(), { name: 'OBDII', address: ADDRESS });

  await t.write('ATZ\r');
  assert.equal(b.calls.at(-1), 'write:ATZ\r');
  b.data('ELM327 v1.5\r\r>');
  assert.deepEqual(chunks, ['ELM327 v1.5\r\r>']);

  b.drop('A conexão Bluetooth com o adaptador caiu.');
  assert.equal(t.isOpen, false);
  assert.equal(closes.length, 1);
  assert.equal(closes[0].code, 'DISCONNECTED');
  assert.match(closes[0].message, /caiu/);
  b.data('depois de fechar');
  assert.equal(chunks.length, 1, 'no data after close');
  await t.close();
  assert.equal(closes.length, 1, 'onClose fires once');
  await assert.rejects(() => t.write('ATI\r'), (err) => err.code === 'DISCONNECTED');
});

test('transport: close() by the page disconnects and fires onClose once', async () => {
  const b = installBridge();
  const t = createAndroidTransport({ name: 'OBDII', address: ADDRESS });
  let closes = 0;
  t.onClose(() => { closes++; });
  await t.open();
  await t.close();
  await t.close();
  assert.equal(closes, 1);
  assert.equal(b.calls.at(-1), 'disconnect');
  assert.equal(b.calls.filter((c) => c === 'disconnect').length, 1);
});

test('transport: failed connection → friendly pt-BR TransportError, nothing left listening', async () => {
  const b = installBridge({ openResult: { ok: false, code: 'CONNECT_FAILED', message: 'read failed, socket might closed or timeout, read ret: -1' } });
  const t = createAndroidTransport({ name: 'OBDII', address: ADDRESS });
  const chunks = [];
  t.onData((c) => chunks.push(c));
  await assert.rejects(() => t.open(), (err) => {
    assert.equal(err.name, 'TransportError');
    assert.equal(err.code, 'CONNECT_FAILED');
    assert.match(err.message, /tomada OBD/);
    assert.match(err.detail, /read failed/);
    return true;
  });
  b.data('stray');
  native('data', 'stray');
  assert.deepEqual(chunks, []);

  installBridge({ openResult: { ok: false, code: 'BLUETOOTH_OFF' } });
  await assert.rejects(() => createAndroidTransport({ address: ADDRESS }).open(), (err) => err.code === 'BLUETOOTH_OFF');
  // Unknown or inherited codes fall back to CONNECT_FAILED.
  installBridge({ openResult: { ok: false, code: 'constructor' } });
  await assert.rejects(() => createAndroidTransport({ address: ADDRESS }).open(), (err) => {
    assert.equal(err.code, 'CONNECT_FAILED');
    assert.match(err.message, /tomada OBD/);
    return true;
  });
});

test('transport: permission denied → PERMISSION_DENIED without trying to connect', async () => {
  const b = installBridge({ permission: false, grantOnRequest: false });
  await assert.rejects(() => createAndroidTransport({ address: ADDRESS }).open(), (err) => err.code === 'PERMISSION_DENIED');
  assert.ok(!b.calls.some((c) => c.startsWith('connect:')));
});

test('transport: connection timeout aborts the native attempt', async () => {
  const b = installBridge({ answerConnect: false });
  const t = createAndroidTransport({ address: ADDRESS }, { connectTimeoutMs: 30 });
  await assert.rejects(() => t.open(), (err) => err.code === 'TIMEOUT');
  assert.deepEqual(b.calls, [`connect:${ADDRESS}`, 'disconnect']);
});

test('transport: close() while connecting rejects open() with ABORTED and ignores the late answer', { timeout: 5000 }, async () => {
  const b = installBridge({ answerConnect: false });
  const t = createAndroidTransport({ name: 'OBDII', address: ADDRESS }, { connectTimeoutMs: 100 });
  const chunks = [];
  let closes = 0;
  t.onData((c) => chunks.push(c));
  t.onClose(() => { closes++; });
  const opening = t.open();
  opening.catch(() => {});
  await sleep(5);
  assert.deepEqual(b.calls, [`connect:${ADDRESS}`]);
  const abandoned = b.session;

  await t.close();
  await assert.rejects(opening, (err) => {
    assert.equal(err.name, 'TransportError');
    assert.equal(err.code, 'ABORTED');
    assert.equal(err.message, 'A conexão foi cancelada.');
    return true;
  });
  assert.deepEqual(b.calls, [`connect:${ADDRESS}`, 'disconnect'], 'the native attempt is aborted');
  assert.equal(t.isOpen, false);
  assert.equal(closes, 1);

  // The adapter answers late for the abandoned session: nothing happens.
  native('open', { session: abandoned, ok: true, name: 'OBDII' });
  native('data', { s: abandoned, d: 'ELM327 v1.5\r\r>' });
  await sleep(150); // past connectTimeoutMs: the timer was cleared too
  assert.equal(t.isOpen, false);
  assert.deepEqual(chunks, []);
  assert.deepEqual(b.calls, [`connect:${ADDRESS}`, 'disconnect']);
  assert.equal(closes, 1);
  await t.close();
  assert.equal(closes, 1);
});

test('transport: close() while the permission dialog is showing → ABORTED, never connects', { timeout: 5000 }, async () => {
  const b = installBridge({
    permission: false,
    requestPermission() { this.calls.push('requestPermission'); }, // the user has not answered yet
  });
  const t = createAndroidTransport({ address: ADDRESS });
  const opening = t.open();
  opening.catch(() => {});
  await sleep(5);
  assert.deepEqual(b.calls, ['requestPermission']);
  await t.close();
  await assert.rejects(opening, (err) => err.code === 'ABORTED'); // right away, not after the dialog

  // The user answers the dialog afterwards: the cancelled open() must not connect.
  b.permission = true;
  native('permission', { granted: true });
  await sleep(5);
  assert.ok(!b.calls.some((c) => c.startsWith('connect:')), b.calls.join(', '));
});

test('transport: a newer connection ignores every event of an abandoned one', { timeout: 5000 }, async () => {
  const b = installBridge({ answerConnect: false });
  const first = createAndroidTransport({ name: 'OBDII', address: ADDRESS });
  const opening = first.open();
  opening.catch(() => {});
  await sleep(5);
  const abandoned = b.session;
  await first.close();
  await assert.rejects(opening, (err) => err.code === 'ABORTED');

  b.answerConnect = true;
  const second = createAndroidTransport({ name: 'OBDII', address: ADDRESS });
  const chunks = [];
  const closes = [];
  second.onData((c) => chunks.push(c));
  second.onClose((err) => closes.push(err));
  await second.open();
  assert.notEqual(b.session, abandoned);

  native('open', { session: abandoned, ok: true, name: 'OBDII' });
  native('open', { session: abandoned, ok: false, code: 'CONNECT_FAILED', message: 'tarde demais' });
  b.data('dados antigos', abandoned);
  b.drop('A conexão Bluetooth com o adaptador caiu.', abandoned);
  assert.equal(second.isOpen, true);
  assert.equal(first.isOpen, false);
  assert.deepEqual(chunks, []);
  assert.equal(closes.length, 0);
  assert.equal(b.calls.filter((c) => c === 'disconnect').length, 1, 'nothing closed the new link');

  b.data('41 0C 1A F8 \r\r>');
  native('data', 'formato antigo'); // legacy bare-string payload (no session) is still accepted
  assert.deepEqual(chunks, ['41 0C 1A F8 \r\r>', 'formato antigo']);
  b.drop('A conexão Bluetooth com o adaptador caiu.');
  assert.equal(second.isOpen, false);
  assert.equal(closes.length, 1);
  assert.equal(closes[0].code, 'DISCONNECTED');
});

test('transport: an answer of another session does not settle a pending open()', async () => {
  const b = installBridge({
    connect(address) {
      this.calls.push(`connect:${address}`);
      const session = ++this.session;
      emit('open', { session: session - 1, ok: false, code: 'BLUETOOTH_OFF' }); // stale
      setTimeout(() => native('open', { session, ok: true, name: 'OBDII' }), 10);
      return session;
    },
  });
  const t = createAndroidTransport({ address: ADDRESS });
  await t.open();
  assert.equal(t.isOpen, true);
  assert.deepEqual(b.calls, [`connect:${ADDRESS}`]);
  await t.close();
});

test('transport: concurrent open() calls share one connection attempt; reopen after close works', async () => {
  const b = installBridge();
  const t = createAndroidTransport({ address: ADDRESS });
  await Promise.all([t.open(), t.open()]);
  assert.equal(t.isOpen, true);
  assert.deepEqual(b.calls, [`connect:${ADDRESS}`]);
  await t.close();
  assert.equal(t.isOpen, false);

  let closes = 0;
  t.onClose(() => { closes++; });
  await t.open();
  assert.equal(t.isOpen, true);
  assert.deepEqual(b.calls, [`connect:${ADDRESS}`, 'disconnect', `connect:${ADDRESS}`]);
  await t.close();
  assert.equal(closes, 1);
});

test('end to end over the native bridge: ELM327 init + multi-PID read + DTCs (reference car)', async () => {
  const sim = new CarSimulator({ protocol: '6', delayScale: 0.05 });
  let pending = '';
  installBridge({
    onWrite(text) {
      pending += text;
      let i;
      while ((i = pending.indexOf('\r')) >= 0) {
        const cmd = pending.slice(0, i);
        pending = pending.slice(i + 1);
        const { response, delayMs } = sim.handle(cmd);
        const s = this.session;
        setTimeout(() => native('data', { s, d: response }), Math.max(1, delayMs * 0.05));
      }
    },
  });
  const transport = createAndroidTransport({ name: 'OBDII', address: ADDRESS });
  const elm = new ELM327(transport);
  await elm.open();
  try {
    const init = await elm.init({ protocol: '0' });
    assert.equal(init.connected, true);
    assert.equal(init.protocol?.code, '6');
    assert.equal(init.engineEcu, '7E8');
    const obd = new OBD(elm);
    const values = await obd.readPids([0x0C, 0x0D, 0x05, 0x0B, 0x11, 0x04]);
    for (const pid of [0x0C, 0x0D, 0x05, 0x0B]) assert.equal(typeof values.get(pid)?.value, 'number', `PID ${pid}`);
    const dtcs = await obd.readDtcs('stored');
    assert.deepEqual(dtcs.codes.map((c) => c.code).sort(), ['P0133', 'P0420']);
  } finally {
    await elm.close();
  }
});
