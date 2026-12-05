// Android app transport (js/transport/android.js) against a fake window.AndroidBluetooth that
// behaves like the Java bridge (async events through window.__obdNative).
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

const emit = (type, payload) => setTimeout(() => globalThis.__obdNative?.(type, payload), 1);

function installBridge(over = {}) {
  const calls = [];
  const bridge = {
    calls,
    permission: true,
    grantOnRequest: true,
    devices: [
      { name: 'JBL Flip 7', address: '11:22:33:44:55:66', type: 1 },
      { name: 'OBDII', address: 'AA:BB:CC:DD:EE:FF', type: 1 },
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
    connect(address) { calls.push(`connect:${address}`); emit('open', bridge.openResult); },
    write(text) { calls.push(`write:${text}`); bridge.onWrite?.(text); },
    disconnect() { calls.push('disconnect'); },
    openSettings() { calls.push('openSettings'); },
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

test('transport: open, write, data, native close (link lost) and remembered device', async () => {
  const b = installBridge();
  const t = createAndroidTransport({ name: 'OBDII', address: 'AA:BB:CC:DD:EE:FF' });
  assert.equal(t.kind, 'native');
  assert.match(t.label, /OBDII/);
  const chunks = [];
  const closes = [];
  t.onData((c) => chunks.push(c));
  t.onClose((err) => closes.push(err));
  await t.open();
  assert.equal(t.isOpen, true);
  assert.deepEqual(b.calls, ['connect:AA:BB:CC:DD:EE:FF']);
  assert.deepEqual(lastDevice(), { name: 'OBDII', address: 'AA:BB:CC:DD:EE:FF' });

  await t.write('ATZ\r');
  assert.equal(b.calls.at(-1), 'write:ATZ\r');
  globalThis.__obdNative('data', 'ELM327 v1.5\r\r>');
  assert.deepEqual(chunks, ['ELM327 v1.5\r\r>']);

  globalThis.__obdNative('close', { message: 'A conexão Bluetooth com o adaptador caiu.' });
  assert.equal(t.isOpen, false);
  assert.equal(closes.length, 1);
  assert.equal(closes[0].code, 'DISCONNECTED');
  globalThis.__obdNative('data', 'depois de fechar');
  assert.equal(chunks.length, 1, 'no data after close');
  await t.close();
  assert.equal(closes.length, 1, 'onClose fires once');
  await assert.rejects(() => t.write('ATI\r'), (err) => err.code === 'DISCONNECTED');
});

test('transport: close() by the page disconnects and fires onClose once', async () => {
  const b = installBridge();
  const t = createAndroidTransport({ name: 'OBDII', address: 'AA:BB:CC:DD:EE:FF' });
  let closes = 0;
  t.onClose(() => { closes++; });
  await t.open();
  await t.close();
  await t.close();
  assert.equal(closes, 1);
  assert.equal(b.calls.at(-1), 'disconnect');
});

test('transport: failed connection → friendly pt-BR TransportError, nothing left listening', async () => {
  installBridge({ openResult: { ok: false, code: 'CONNECT_FAILED', message: 'read failed, socket might closed or timeout, read ret: -1' } });
  const t = createAndroidTransport({ name: 'OBDII', address: 'AA:BB:CC:DD:EE:FF' });
  const chunks = [];
  t.onData((c) => chunks.push(c));
  await assert.rejects(() => t.open(), (err) => {
    assert.equal(err.name, 'TransportError');
    assert.equal(err.code, 'CONNECT_FAILED');
    assert.match(err.message, /tomada OBD/);
    assert.match(err.detail, /read failed/);
    return true;
  });
  globalThis.__obdNative('data', 'stray');
  assert.deepEqual(chunks, []);

  installBridge({ openResult: { ok: false, code: 'BLUETOOTH_OFF' } });
  await assert.rejects(() => createAndroidTransport({ address: 'AA:BB:CC:DD:EE:FF' }).open(), (err) => err.code === 'BLUETOOTH_OFF');
});

test('transport: permission denied → PERMISSION_DENIED without trying to connect', async () => {
  const b = installBridge({ permission: false, grantOnRequest: false });
  await assert.rejects(() => createAndroidTransport({ address: 'AA:BB:CC:DD:EE:FF' }).open(), (err) => err.code === 'PERMISSION_DENIED');
  assert.ok(!b.calls.some((c) => c.startsWith('connect:')));
});

test('transport: connection timeout', async () => {
  installBridge({ connect() { /* never answers */ } });
  const t = createAndroidTransport({ address: 'AA:BB:CC:DD:EE:FF' }, { connectTimeoutMs: 30 });
  await assert.rejects(() => t.open(), (err) => err.code === 'TIMEOUT');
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
        setTimeout(() => globalThis.__obdNative('data', response), Math.max(1, delayMs * 0.05));
      }
    },
  });
  const transport = createAndroidTransport({ name: 'OBDII', address: 'AA:BB:CC:DD:EE:FF' });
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
