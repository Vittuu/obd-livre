// js/data/sync.js: trip queue + sending to the OBD Livre API or to a webhook (fake fetch / fake
// Android bridge, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeUrl, apiUrl, loadSyncConfig, saveSyncConfig, isConfigured, queueTrip, pendingTrips,
  syncNow, syncState, testConnection, fetchCalibration, SyncError,
} from '../js/data/sync.js';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.window = globalThis;

const realFetch = globalThis.fetch;
let calls = [];
function mockFetch(handler) {
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const r = await handler(url, init);
    if (r instanceof Error) throw r;
    return { status: r.status, text: async () => (r.body === undefined ? '' : JSON.stringify(r.body)) };
  };
}

const trip = (id, km = 10) => ({ id, startedAt: '2026-12-05T10:00:00.000Z', endedAt: '2026-12-05T10:30:00.000Z', distanceKm: km, fuelUsed: 1 });

test.beforeEach(() => {
  store.clear();
  delete globalThis.AndroidBluetooth;
  delete globalThis.AndroidNet;
});
test.after(() => { globalThis.fetch = realFetch; });

test('normalizeUrl / apiUrl', () => {
  assert.equal(normalizeUrl(' 192.168.0.10:8787/ '), 'http://192.168.0.10:8787');
  assert.equal(normalizeUrl('https://x.test/'), 'https://x.test');
  assert.equal(normalizeUrl(''), '');
  assert.equal(apiUrl('http://a:1', '/trips'), 'http://a:1/api/v1/trips');
  assert.equal(apiUrl('http://a:1/api/v1/', '/trips'), 'http://a:1/api/v1/trips');
});

test('config: defaults, normalization, configured rules per mode', () => {
  assert.deepEqual(loadSyncConfig(), { url: '', token: '', auto: true, mode: 'api' });
  const c = saveSyncConfig({ url: '10.0.0.2:8787', token: ' abc ', mode: 'nonsense' });
  assert.deepEqual(c, { url: 'http://10.0.0.2:8787', token: 'abc', auto: true, mode: 'api' });
  assert.equal(isConfigured(), true);
  saveSyncConfig({ token: '' });
  assert.equal(isConfigured(), false, 'API mode needs a token');
  saveSyncConfig({ mode: 'webhook' });
  assert.equal(isConfigured(), true, 'webhook mode: URL is enough');
});

test('queue: dedupe by id, invalid entries ignored', () => {
  queueTrip(trip('a'));
  queueTrip(trip('b'));
  queueTrip({ ...trip('a'), distanceKm: 99 });
  queueTrip({ nope: true });
  const q = pendingTrips();
  assert.deepEqual(q.map((t) => t.id), ['b', 'a']);
  assert.equal(q.find((t) => t.id === 'a').distanceKm, 99);
});

test('syncNow (API): sends oldest first with the token, empties the queue, records the time', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T0K' });
  queueTrip(trip('a'));
  queueTrip(trip('b'));
  mockFetch(() => ({ status: 201, body: { ok: true } }));
  const r = await syncNow();
  assert.deepEqual(r, { sent: 2, dropped: 0, pending: 0, error: null });
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.body.id]), [
    ['POST', 'http://srv:8787/api/v1/trips', 'a'],
    ['POST', 'http://srv:8787/api/v1/trips', 'b'],
  ]);
  assert.equal(calls[0].headers.Authorization, 'Bearer T0K');
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.equal(typeof syncState().lastSyncAt, 'number');
  assert.equal(syncState().lastError, null);
});

test('syncNow: 400 drops that trip; network error stops and keeps the rest', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  queueTrip(trip('bad'));
  queueTrip(trip('ok'));
  queueTrip(trip('later'));
  mockFetch((url, init) => {
    const id = JSON.parse(init.body).id;
    if (id === 'bad') return { status: 400, body: { error: { code: 'INVALID', message: 'distanceKm inválido' } } };
    if (id === 'ok') return { status: 201, body: {} };
    return new TypeError('Failed to fetch');
  });
  const r = await syncNow();
  assert.equal(r.sent, 1);
  assert.equal(r.dropped, 1);
  assert.equal(r.pending, 1);
  assert.match(r.error, /alcançar o servidor/);
  assert.deepEqual(pendingTrips().map((t) => t.id), ['later']);
  assert.match(syncState().lastError, /alcançar/);
});

test('syncNow: wrong token keeps everything and explains', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'errado' });
  queueTrip(trip('a'));
  mockFetch(() => ({ status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'x' } } }));
  const r = await syncNow();
  assert.equal(r.sent, 0);
  assert.match(r.error, /token/);
  assert.equal(pendingTrips().length, 1);
});

test('syncNow: not configured → skipped, nothing sent', async () => {
  queueTrip(trip('a'));
  mockFetch(() => ({ status: 201, body: {} }));
  const r = await syncNow();
  assert.equal(r.skipped, true);
  assert.equal(calls.length, 0);
});

test('webhook mode: POST to the exact URL with { type, source, trip }, token optional', async () => {
  saveSyncConfig({ url: 'https://bot.test/hooks/obd', mode: 'webhook' });
  queueTrip(trip('a', 12.5));
  mockFetch(() => ({ status: 200, body: { received: true } }));
  const r = await syncNow();
  assert.equal(r.sent, 1);
  assert.equal(calls[0].url, 'https://bot.test/hooks/obd');
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.deepEqual(calls[0].body, { type: 'trip', source: 'obd-livre', trip: trip('a', 12.5) });

  saveSyncConfig({ token: 'segredo' });
  mockFetch(() => ({ status: 200 }));
  await testConnection();
  assert.equal(calls[0].body.type, 'ping');
  assert.equal(calls[0].headers.Authorization, 'Bearer segredo');
  await assert.rejects(() => fetchCalibration(), (err) => err instanceof SyncError && /OBD Livre API/.test(err.message));
});

test('testConnection (API): health without token, then an authenticated read', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  mockFetch((url) => (url.endsWith('/health')
    ? { status: 200, body: { ok: true, service: 'obd-livre-api', version: '1.0.0' } }
    : { status: 200, body: { trips: [], count: 0 } }));
  const r = await testConnection();
  assert.deepEqual(r, { ok: true, version: '1.0.0' });
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(calls[1].headers.Authorization, 'Bearer T');

  mockFetch(() => ({ status: 200, body: { ok: true, service: 'outra-coisa' } }));
  await assert.rejects(() => testConnection(), /não é a OBD Livre API/);
});

test('Android app: requests go through window.AndroidNet (reaches http:// on the home network)', async () => {
  saveSyncConfig({ url: 'http://192.168.0.10:8787', token: 'T' });
  globalThis.AndroidBluetooth = { connect() {} }; // marks the native app
  const netCalls = [];
  globalThis.AndroidNet = {
    request(id, method, url, headersJson, body) {
      netCalls.push({ method, url, headers: JSON.parse(headersJson), body: body ? JSON.parse(body) : null });
      setTimeout(() => globalThis.__obdNative('http', { id, status: 201, body: '{"ok":true}' }), 1);
    },
  };
  mockFetch(() => { throw new Error('fetch must not be used in the app'); });
  queueTrip(trip('n1'));
  const r = await syncNow();
  assert.equal(r.sent, 1);
  assert.equal(netCalls[0].url, 'http://192.168.0.10:8787/api/v1/trips');
  assert.equal(netCalls[0].headers.Authorization, 'Bearer T');
  assert.equal(netCalls[0].body.id, 'n1');

  globalThis.AndroidNet.request = (id) => setTimeout(() => globalThis.__obdNative('http', { id, status: 0, error: 'connect timed out' }), 1);
  queueTrip(trip('n2'));
  const r2 = await syncNow();
  assert.match(r2.error, /não respondeu a tempo/);
  assert.equal(pendingTrips().length, 1);
});
