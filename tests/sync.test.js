// js/data/sync.js: trip queue + sending to the OBD Livre API or to a webhook (fake fetch / fake
// Android bridge, no network), the rejected list and the texts of the Integração card.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeUrl, normalizeWebhookUrl, apiUrl, loadSyncConfig, saveSyncConfig, isConfigured, queueTrip, pendingTrips,
  queueStatus, rejectedTrips, retryRejected, clearRejected, syncNow, syncState, testConnection, fetchCalibration,
  SyncError, MAX_QUEUE, MAX_REJECTED, describeRejected, describeSyncStatus, describeSyncResult, checkCalibration,
} from '../js/data/sync.js';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.window = globalThis;

const QUEUE_KEY = 'obd-livre:sync-queue';
const REJECTED_KEY = 'obd-livre:sync-rejected';
const STATE_KEY = 'obd-livre:sync-state';
const QUEUE_FULL = 'Fila cheia: viagem antiga separada para não perder';

const realFetch = globalThis.fetch;
let calls = [];
/** handler → { status, body (JSON) | text (raw), redirected?, url? } or an Error to throw. */
function mockFetch(handler) {
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const r = await handler(url, init);
    if (r instanceof Error) throw r;
    const text = typeof r.text === 'string' ? r.text : r.body === undefined ? '' : JSON.stringify(r.body);
    return { status: r.status, redirected: !!r.redirected, url: r.url ?? url, text: async () => text };
  };
}

const trip = (id, km = 10) => ({ id, startedAt: '2026-12-05T10:00:00.000Z', endedAt: '2026-12-05T10:30:00.000Z', distanceKm: km, fuelUsed: 1 });
/** Id of the trip in a request body (API: the trip itself; webhook: { trip }). */
const sentId = (init) => { const b = JSON.parse(init.body); return b.trip ? b.trip.id : b.id; };
const validationError = (message, field = 'distanceKm') => ({ status: 400, body: { error: { code: 'validation_error', message, field } } });
const fillQueue = (n) => store.set(QUEUE_KEY, JSON.stringify(Array.from({ length: n }, (_, i) => trip(`t${i}`))));
const fillRejected = (n) => store.set(REJECTED_KEY, JSON.stringify(Array.from({ length: n }, (_, i) => ({ trip: trip(`r${i}`), message: `m${i}`, status: 400, at: i }))));

test.beforeEach(() => {
  store.clear();
  delete globalThis.AndroidBluetooth;
  delete globalThis.AndroidNet;
});
test.after(() => { globalThis.fetch = realFetch; });

test('normalizeUrl / apiUrl / normalizeWebhookUrl', () => {
  assert.equal(normalizeUrl(' 192.168.0.10:8787/ '), 'http://192.168.0.10:8787');
  assert.equal(normalizeUrl('https://x.test/'), 'https://x.test');
  assert.equal(normalizeUrl(''), '');
  assert.equal(apiUrl('http://a:1', '/trips'), 'http://a:1/api/v1/trips');
  assert.equal(apiUrl('http://a:1/api/v1/', '/trips'), 'http://a:1/api/v1/trips');
  assert.equal(apiUrl('http://a:1/', 'trips'), 'http://a:1/api/v1/trips');
  // Webhook: exactly as typed, only trimmed and with a scheme.
  assert.equal(normalizeWebhookUrl(' https://bot.test/hooks/obd/ '), 'https://bot.test/hooks/obd/');
  assert.equal(normalizeWebhookUrl('bot.test/hooks/'), 'http://bot.test/hooks/');
  assert.equal(normalizeWebhookUrl('HTTPS://Bot.test/A?b=1&c=/'), 'HTTPS://Bot.test/A?b=1&c=/');
  assert.equal(normalizeWebhookUrl('  '), '');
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

test('token: every whitespace and invisible mark is removed (pasted from WhatsApp with a line break)', async () => {
  const c = saveSyncConfig({ url: 'srv:8642', token: ' 3f9a\n c21b\r\n\t77\u00a0e0\u200b1 ' });
  assert.equal(c.token, '3f9ac21b77e01');
  assert.equal(loadSyncConfig().token, '3f9ac21b77e01');
  saveSyncConfig({ token: ' \n ' });
  assert.equal(isConfigured(), false, 'only whitespace is no token');

  // A token saved by an older version (only trimmed) is cleaned when read and when sent.
  store.set('obd-livre:sync-config', JSON.stringify({ url: 'http://srv:8642', token: 'ab\ncd', auto: true, mode: 'api' }));
  assert.equal(loadSyncConfig().token, 'abcd');
  mockFetch(() => ({ status: 200, body: { trips: [], count: 0 } }));
  await fetchCalibration({ url: 'http://srv:8642', token: 'ab \ncd', mode: 'api' });
  assert.equal(calls[0].headers.Authorization, 'Bearer abcd');
});

test('webhook URL is kept as typed (trailing slash included); API URL normalized; a mode switch keeps the URL', async () => {
  let c = saveSyncConfig({ mode: 'webhook', url: ' https://bot.test/hooks/obd/ ' });
  assert.equal(c.url, 'https://bot.test/hooks/obd/');
  assert.equal(saveSyncConfig({ mode: 'api' }).url, 'https://bot.test/hooks/obd/', 'switching the mode does not touch the URL');
  assert.equal(saveSyncConfig({ mode: 'webhook' }).url, 'https://bot.test/hooks/obd/');
  assert.equal(saveSyncConfig({ auto: false }).url, 'https://bot.test/hooks/obd/');

  queueTrip(trip('a'));
  mockFetch(() => ({ status: 200 }));
  const r = await syncNow();
  assert.equal(r.sent, 1);
  assert.equal(calls[0].url, 'https://bot.test/hooks/obd/');
  await testConnection();
  assert.equal(calls[0].url, 'https://bot.test/hooks/obd/');

  c = saveSyncConfig({ mode: 'api', url: 'srv:8642/' });
  assert.equal(c.url, 'http://srv:8642');
});

test('queue: dedupe by id, invalid entries ignored', () => {
  assert.equal(queueTrip(trip('a')), true);
  queueTrip(trip('b'));
  queueTrip({ ...trip('a'), distanceKm: 99 });
  assert.equal(queueTrip({ nope: true }), false);
  const q = pendingTrips();
  assert.deepEqual(q.map((t) => t.id), ['b', 'a']);
  assert.equal(q.find((t) => t.id === 'a').distanceKm, 99);
});

test('queue: holds 3000 trips; a full queue moves the oldest to the rejected list instead of dropping it', () => {
  assert.equal(MAX_QUEUE, 3000);
  fillQueue(2400);
  assert.deepEqual(queueStatus(), { pending: 2400, max: 3000, nearlyFull: false });
  fillQueue(3000);
  assert.deepEqual(queueStatus(), { pending: 3000, max: 3000, nearlyFull: true });

  const before = Date.now();
  assert.equal(queueTrip(trip('new')), true);
  const q = pendingTrips();
  assert.equal(q.length, 3000);
  assert.equal(q[0].id, 't1');
  assert.equal(q.at(-1).id, 'new');
  const rejected = rejectedTrips();
  assert.equal(rejected.length, 1);
  assert.deepEqual(rejected[0].trip, trip('t0'));
  assert.equal(rejected[0].message, QUEUE_FULL);
  assert.equal(rejected[0].status, 0);
  assert.ok(rejected[0].at >= before);
  assert.ok(store.has(REJECTED_KEY), 'stored under obd-livre:sync-rejected');
  assert.equal(describeRejected(), '1 viagem antiga separada porque a fila encheu.');
});

test('rejected list keeps at most 200 entries, the oldest dropped first', () => {
  assert.equal(MAX_REJECTED, 200);
  fillRejected(200);
  fillQueue(3000);
  queueTrip(trip('new'));
  const ids = rejectedTrips().map((r) => r.trip.id);
  assert.equal(ids.length, 200);
  assert.equal(ids[0], 'r1', 'r0 (the oldest) was dropped');
  assert.equal(ids.at(-1), 't0');
});

test('syncNow (API): sends oldest first with the token, empties the queue, records the time', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T0K' });
  queueTrip(trip('a'));
  queueTrip(trip('b'));
  mockFetch(() => ({ status: 201, body: { ok: true } }));
  const r = await syncNow();
  assert.deepEqual(r, { sent: 2, dropped: 0, pending: 0, rejected: 0, error: null });
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.body.id]), [
    ['POST', 'http://srv:8787/api/v1/trips', 'a'],
    ['POST', 'http://srv:8787/api/v1/trips', 'b'],
  ]);
  assert.equal(calls[0].headers.Authorization, 'Bearer T0K');
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.equal(typeof syncState().lastSyncAt, 'number');
  assert.equal(syncState().lastError, null);
  assert.equal(syncState().lastRejected, null);
});

test('syncNow (API): the API validation error moves the trip to the rejected list with the server message', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  queueTrip(trip('bad', -1));
  queueTrip(trip('ok'));
  const msg = 'O campo distanceKm deve ser maior ou igual a 0.';
  mockFetch((url, init) => (sentId(init) === 'bad' ? validationError(msg) : { status: 201, body: {} }));
  const before = Date.now();
  const r = await syncNow();
  assert.deepEqual(r, { sent: 1, dropped: 1, pending: 0, rejected: 1, error: null });
  assert.deepEqual(pendingTrips(), []);
  const [entry] = rejectedTrips();
  assert.deepEqual(entry.trip, trip('bad', -1), 'the trip is kept whole, with its id');
  assert.equal(entry.message, msg);
  assert.equal(entry.status, 400);
  assert.ok(entry.at >= before);
  const st = syncState();
  assert.equal(st.lastError, null, 'a trip was sent: the server works');
  assert.deepEqual(st.lastRejected, { count: 1, message: msg, at: entry.at });
  assert.equal(typeof st.lastSyncAt, 'number');
});

test('syncNow (API): any other answer keeps the trip queued and stops (400 from a proxy, other API errors, 5xx)', async () => {
  const cases = [
    [{ status: 400, body: { error: { code: 'invalid_json', message: 'O corpo da requisição não é um JSON válido.' } } }, /^O corpo da requisição não é um JSON válido\.$/],
    [{ status: 400, text: '<html><head><title>400 Bad Request</title></head><body><center><h1>400 Bad Request</h1></center><hr><center>nginx</center></body></html>' },
      /^O servidor respondeu com erro 400: 400 Bad Request 400 Bad Request nginx$/],
    [{ status: 400, body: { message: 'Bad Request' } }, /^O servidor respondeu com erro 400: \{"message":"Bad Request"\}$/],
    [{ status: 400 }, /^O servidor respondeu com erro 400\.$/],
    [{ status: 422, body: { error: { code: 'validation_error', message: 'x' } } }, /^x$/],
    [{ status: 404, text: 'Not Found' }, /não é a OBD Livre API/],
    [{ status: 500, body: { error: { code: 'internal_error', message: 'Erro interno do servidor.' } } }, /^Erro interno do servidor\.$/],
    [{ status: 503, text: '' }, /^O servidor respondeu com erro 503\.$/],
  ];
  for (const [answer, expected] of cases) {
    store.clear();
    saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
    queueTrip(trip('a'));
    queueTrip(trip('b'));
    mockFetch(() => answer);
    const r = await syncNow();
    const label = JSON.stringify(answer);
    assert.equal(calls.length, 1, `${label}: stops at the first trip`);
    assert.equal(r.sent, 0, label);
    assert.equal(r.dropped, 0, label);
    assert.equal(r.pending, 2, label);
    assert.equal(r.rejected, 0, label);
    assert.match(r.error, expected, label);
    assert.deepEqual(pendingTrips().map((t) => t.id), ['a', 'b'], label);
    assert.deepEqual(rejectedTrips(), [], label);
    assert.equal(syncState().lastError, r.error, label);
  }
});

test('syncNow: refusals before a network error are kept apart; the error stops the run and keeps the rest', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  queueTrip(trip('bad'));
  queueTrip(trip('ok'));
  queueTrip(trip('later'));
  mockFetch((url, init) => {
    const id = sentId(init);
    if (id === 'bad') return validationError('distanceKm inválido');
    if (id === 'ok') return { status: 201, body: {} };
    return new TypeError('Failed to fetch');
  });
  const r = await syncNow();
  assert.equal(r.sent, 1);
  assert.equal(r.dropped, 1);
  assert.equal(r.pending, 1);
  assert.equal(r.rejected, 1);
  assert.match(r.error, /alcançar o servidor/);
  assert.deepEqual(pendingTrips().map((t) => t.id), ['later']);
  assert.deepEqual(rejectedTrips().map((e) => e.trip.id), ['bad']);
  assert.match(syncState().lastError, /alcançar/);
  assert.equal(syncState().lastRejected.count, 1);
  const toast = describeSyncResult(r);
  assert.equal(toast.type, 'error');
  assert.match(toast.text, /^1 viagem enviada\. 1 viagem recusada pelo servidor: distanceKm inválido\. Não foi possível alcançar/);
});

test('syncNow: a run that only had refusals reports them in lastError and keeps the last send time', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  store.set(STATE_KEY, JSON.stringify({ lastSyncAt: 1000, lastError: null, lastSent: 3 }));
  queueTrip(trip('x'));
  queueTrip(trip('y'));
  mockFetch((url, init) => validationError(sentId(init) === 'x' ? 'm1' : 'm2'));
  const r = await syncNow();
  assert.deepEqual(r, { sent: 0, dropped: 2, pending: 0, rejected: 2, error: '2 viagens recusadas pelo servidor: m2' });
  const st = syncState();
  assert.equal(st.lastError, r.error, 'not wiped to null');
  assert.equal(st.lastSyncAt, 1000, 'nothing was sent');
  assert.equal(st.lastSent, 3);
  assert.equal(st.lastRejected.count, 2);
  assert.equal(st.lastRejected.message, 'm2');
  assert.deepEqual(describeSyncResult(r), { text: '2 viagens recusadas pelo servidor: m2.', type: 'warn' });
});

test('syncNow stops, keeping the trip queued, when the rejected list is full', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  fillRejected(200);
  queueTrip(trip('bad'));
  queueTrip(trip('ok'));
  mockFetch(() => validationError('inválida'));
  const r = await syncNow();
  assert.equal(calls.length, 1);
  assert.deepEqual({ ...r, error: undefined }, { sent: 0, dropped: 0, pending: 2, rejected: 200, error: undefined });
  assert.match(r.error, /lista de viagens recusadas está cheia \(200\)/);
  assert.deepEqual(pendingTrips().map((t) => t.id), ['bad', 'ok']);
  assert.equal(rejectedTrips()[0].trip.id, 'r0', 'nothing dropped from the list');
});

test('retryRejected moves the rejected trips back to the end of the queue with the same ids; clearRejected discards them', async () => {
  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  queueTrip(trip('r1'));
  queueTrip(trip('r2'));
  mockFetch(() => validationError('versão antiga do servidor'));
  await syncNow();
  assert.deepEqual(rejectedTrips().map((e) => e.trip.id), ['r1', 'r2']);
  assert.match(syncState().lastError, /^2 viagens recusadas/);

  queueTrip(trip('q1'));
  assert.equal(retryRejected(), 2);
  assert.deepEqual(pendingTrips().map((t) => t.id), ['q1', 'r1', 'r2']);
  assert.deepEqual(rejectedTrips(), []);
  assert.equal(syncState().lastRejected, null);
  assert.equal(syncState().lastError, null, 'the report of those refusals is gone with them');
  assert.equal(retryRejected(), 0, 'nothing left to retry');

  mockFetch(() => ({ status: 200, body: {} }));
  const r = await syncNow();
  assert.equal(r.sent, 3);
  assert.deepEqual(calls.map((c) => c.body.id), ['q1', 'r1', 'r2'], 'same ids: the API updates instead of duplicating');

  queueTrip(trip('z'));
  queueTrip(trip('keep'));
  mockFetch((url, init) => (sentId(init) === 'z' ? validationError('não') : new TypeError('Failed to fetch')));
  await syncNow();
  assert.equal(clearRejected(), 1);
  assert.deepEqual(rejectedTrips(), []);
  assert.equal(syncState().lastRejected, null);
  assert.match(syncState().lastError, /alcançar/, 'an unrelated error stays');
  assert.deepEqual(pendingTrips().map((t) => t.id), ['keep']);
  assert.equal(clearRejected(), 0);
});

test('webhook mode: permanent client errors set the trip aside; everything else keeps it queued', async () => {
  for (const status of [400, 409, 410, 413, 415, 422]) {
    store.clear();
    saveSyncConfig({ url: 'https://bot.test/hook', mode: 'webhook' });
    queueTrip(trip('a'));
    queueTrip(trip('b'));
    mockFetch((url, init) => (sentId(init) === 'a' ? { status, text: `recusado ${status}` } : { status: 200 }));
    const r = await syncNow();
    assert.deepEqual(r, { sent: 1, dropped: 1, pending: 0, rejected: 1, error: null }, `status ${status}`);
    assert.deepEqual(rejectedTrips().map((e) => [e.trip.id, e.status, e.message]), [['a', status, `recusado ${status}`]]);
  }
  for (const answer of [401, 403, 404, 408, 429, 500, 502, 503].map((status) => ({ status })).concat(new TypeError('Failed to fetch'))) {
    store.clear();
    saveSyncConfig({ url: 'https://bot.test/hook', mode: 'webhook' });
    queueTrip(trip('a'));
    mockFetch(() => answer);
    const r = await syncNow();
    const label = answer instanceof Error ? 'network' : `status ${answer.status}`;
    assert.equal(r.dropped, 0, label);
    assert.equal(r.pending, 1, label);
    assert.ok(r.error, label);
    assert.deepEqual(rejectedTrips(), [], label);
  }
});

test('error messages: HTTP status and a short excerpt of a body without a pt-BR message', async () => {
  saveSyncConfig({ url: 'https://bot.test/hook', mode: 'webhook' });
  // FastAPI-style 422 (unknown JSON shape): status + first 120 chars of the body.
  const detail = { detail: [{ type: 'missing', loc: ['body', 'content'], msg: 'Field required', input: { type: 'trip', source: 'obd-livre', trip: trip('a') } }] };
  mockFetch(() => ({ status: 422, body: detail }));
  const err = await testConnection().then(() => null, (e) => e);
  assert.ok(err instanceof SyncError);
  assert.equal(err.status, 422);
  assert.deepEqual(err.body, detail);
  const prefix = 'O servidor respondeu com erro 422: ';
  assert.ok(err.message.startsWith(`${prefix}{"detail":[{"type":"missing"`), err.message);
  const excerpt = err.message.slice(prefix.length);
  assert.ok(excerpt.length <= 120 && excerpt.endsWith('…'), excerpt);
  assert.ok(err.serverText.length <= 200 && err.serverText.endsWith('…'));

  // HTML error page from a proxy: tags removed.
  mockFetch(() => ({ status: 502, text: '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n<center><h1>502 Bad Gateway</h1></center>\r\n<hr><center>nginx/1.24.0</center>\r\n</body>\r\n</html>' }));
  await assert.rejects(() => testConnection(), { message: 'O servidor respondeu com erro 502: 502 Bad Gateway 502 Bad Gateway nginx/1.24.0' });
  mockFetch(() => ({ status: 503 }));
  await assert.rejects(() => testConnection(), { message: 'O servidor respondeu com erro 503.' });
  mockFetch(() => ({ status: 404, text: 'Cannot POST /hook' }));
  await assert.rejects(() => testConnection(), { message: 'Endereço do webhook não encontrado (404). Confira a URL.' });

  // The API's own errors keep their pt-BR message; code and field are carried for syncNow.
  saveSyncConfig({ url: 'http://srv:8642', token: 'T', mode: 'api' });
  mockFetch(() => validationError('O campo fuelUnit deve ser "L" (litros) ou "m³" (GNV).', 'fuelUnit'));
  const apiErr = await fetchCalibration().then(() => null, (e) => e);
  assert.equal(apiErr.message, 'O campo fuelUnit deve ser "L" (litros) ou "m³" (GNV).');
  assert.equal(apiErr.code, 'INVALID');
  assert.equal(apiErr.serverCode, 'validation_error');
  assert.equal(apiErr.field, 'fuelUnit');
  assert.equal(apiErr.serverText, apiErr.message);
});

test('a redirect is never taken as success (a followed 301 turns the POST into a GET)', async () => {
  saveSyncConfig({ url: 'http://bot.test/hook', mode: 'webhook' });
  queueTrip(trip('a'));
  mockFetch(() => ({ status: 200, redirected: true, url: 'https://bot.test/hook' }));
  const r = await syncNow();
  assert.equal(r.sent, 0);
  assert.equal(r.pending, 1);
  assert.equal(r.dropped, 0);
  assert.match(r.error, /redireciona para https:\/\/bot\.test\/hook\. Use o endereço final/);
  assert.deepEqual(pendingTrips().map((t) => t.id), ['a']);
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
  assert.deepEqual(r, { sent: 0, dropped: 0, pending: 1, rejected: 0, error: null, skipped: true });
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

  // Same policy through the bridge: the API validation error sets the trip aside, a redirect keeps it.
  const answer = { status: 400, body: JSON.stringify({ error: { code: 'validation_error', message: 'O campo id é obrigatório.', field: 'id' } }) };
  globalThis.AndroidNet.request = (id) => setTimeout(() => globalThis.__obdNative('http', { id, ...answer }), 1);
  const r3 = await syncNow();
  assert.deepEqual(r3, { sent: 0, dropped: 1, pending: 0, rejected: 1, error: '1 viagem recusada pelo servidor: O campo id é obrigatório.' });
  Object.assign(answer, { status: 301, body: '<html><body>Moved Permanently</body></html>' });
  queueTrip(trip('n3'));
  const r4 = await syncNow();
  assert.match(r4.error, /redireciona para outro \(código 301\)/);
  assert.deepEqual(pendingTrips().map((t) => t.id), ['n3']);
});

test('describeSyncStatus: queue line, last error, almost-full warning and rejected trips', () => {
  const state = { lastSyncAt: null, lastError: null, lastSent: 0, lastRejected: null };
  const formatDate = (ms) => `D${ms}`;
  assert.deepEqual(describeSyncStatus({ pending: 0, rejected: [], state, formatDate }),
    { line: 'Nenhuma viagem aguardando envio.', error: false, warning: null, rejected: null });
  assert.equal(describeSyncStatus({ pending: 1, rejected: [], state: { ...state, lastSyncAt: 5 }, formatDate }).line,
    '1 viagem aguardando envio · último envio D5.');
  const failed = describeSyncStatus({ pending: 3, rejected: [], state: { ...state, lastSyncAt: 5, lastError: 'Sem rede.' }, formatDate });
  assert.equal(failed.line, '3 viagens aguardando envio · último envio D5. Último erro: Sem rede.');
  assert.equal(failed.error, true);

  assert.equal(describeSyncStatus({ pending: 2400, rejected: [], state }).warning, null, '80% is not above 80%');
  assert.equal(describeSyncStatus({ pending: 2401, rejected: [], state }).warning,
    'Fila quase cheia: 2.401 de 3.000 viagens aguardando envio. Conecte-se ao servidor para enviá-las.');
  assert.match(describeSyncStatus({ pending: 3000, rejected: [], state }).warning, /^Fila cheia: 3\.000 de 3\.000/);
  assert.match(describeSyncStatus({ pending: 2401, rejected: [], state }).line, /^2\.401 viagens aguardando envio/);

  const rejected = [{ status: 400, message: 'm1' }, { status: 400, message: 'O campo x é obrigatório.' }];
  const s = describeSyncStatus({ pending: 0, rejected, state, formatDate });
  assert.equal(s.rejected, '2 viagens recusadas pelo servidor: O campo x é obrigatório.');
  // The last run only had refusals: its lastError is that report, already told by the rejected text.
  const report = { ...state, lastError: '2 viagens recusadas pelo servidor: m2', lastRejected: { count: 2, message: 'm2', at: 1 } };
  const told = describeSyncStatus({ pending: 0, rejected: [{ status: 422, message: 'm1' }, { status: 422, message: 'm2' }], state: report, formatDate });
  assert.equal(told.line, 'Nenhuma viagem aguardando envio.');
  assert.equal(told.error, false);
  assert.equal(told.rejected, '2 viagens recusadas pelo servidor: m2.');

  assert.equal(describeRejected([{ status: 400, message: 'm' }, { status: 0, message: QUEUE_FULL }, { status: 0, message: QUEUE_FULL }]),
    '1 viagem recusada pelo servidor: m. 2 viagens antigas separadas porque a fila encheu.');
  assert.equal(describeRejected([]), null);
});

test('describeSyncResult: the "Enviar agora" toast mentions the refused trips', () => {
  const lastRejected = { count: 1, message: 'm', at: 1 };
  assert.deepEqual(describeSyncResult({ sent: 2, dropped: 0, pending: 0, rejected: 0, error: null }, null), { text: '2 viagens enviadas.', type: 'ok' });
  assert.deepEqual(describeSyncResult({ sent: 1, dropped: 1, pending: 0, rejected: 1, error: null }, lastRejected),
    { text: '1 viagem enviada. 1 viagem recusada pelo servidor: m.', type: 'warn' });
  assert.deepEqual(describeSyncResult({ sent: 0, dropped: 1, pending: 1, rejected: 1, error: 'Sem rede.' }, lastRejected),
    { text: '1 viagem recusada pelo servidor: m. Sem rede.', type: 'error' });
  // Refusals only: the error is their report, told once (also without lastRejected).
  for (const last of [lastRejected, null]) {
    assert.deepEqual(describeSyncResult({ sent: 0, dropped: 2, pending: 0, rejected: 2, error: '2 viagens recusadas pelo servidor: m' }, last),
      { text: '2 viagens recusadas pelo servidor: m.', type: 'warn' });
  }
  assert.deepEqual(describeSyncResult({ sent: 0, dropped: 0, pending: 0, rejected: 0, error: null }, null),
    { text: 'Nada para enviar: todas as viagens já estão no servidor.', type: 'info' });
  assert.deepEqual(describeSyncResult({ sent: 0, dropped: 0, pending: 0, rejected: 2, error: null }, null), { text: 'Nada na fila para enviar.', type: 'info' });
  assert.equal(describeSyncResult({ sent: 0, dropped: 0, pending: 1, rejected: 0, error: null, skipped: true }).type, 'warn');
  // Shape of the fallback in main.js (sync() catching an unexpected error).
  assert.deepEqual(describeSyncResult({ sent: 0, pending: 1, error: 'falhou' }, null), { text: 'falhou', type: 'error' });
});

test('checkCalibration: refuses no data, another fuel unit and factors out of range; lists the warnings', () => {
  assert.deepEqual(checkCalibration({ suggestedCorrection: null, reason: 'Faltam dois tanques cheios.' }, { fuel: 'flex' }),
    { ok: false, message: 'Faltam dois tanques cheios.' });
  assert.match(checkCalibration({}, {}).message, /^O servidor ainda não tem dados para calibrar/);
  assert.match(checkCalibration(null).message, /ainda não tem dados/);

  const gnv = checkCalibration({ suggestedCorrection: 1.06, unit: 'm³' }, { fuel: 'flex' });
  assert.equal(gnv.ok, false);
  assert.equal(gnv.message, 'A calibração do servidor foi calculada em m³ (GNV), mas o combustível do app é medido em litros (L). Confira o combustível em Consumo antes de calibrar.');
  assert.match(checkCalibration({ suggestedCorrection: 1.06, unit: 'L' }, { fuel: 'gnv' }).message, /calculada em litros \(L\), mas o combustível do app é medido em m³ \(GNV\)/);
  assert.match(checkCalibration({ suggestedCorrection: 1.06 }, { fuel: 'flex' }).message, /não informou a unidade/);
  assert.equal(checkCalibration({ suggestedCorrection: 1.06, unit: 'm3' }, { fuel: 'gnv' }).ok, true);
  assert.equal(checkCalibration({ suggestedCorrection: 1.06, unit: 'L' }).ok, true, 'no fuel set: liters');

  assert.deepEqual(checkCalibration({ suggestedCorrection: 2.4, unit: 'L' }, { fuel: 'etanol' }), {
    ok: false,
    message: 'O servidor sugere 2,40, fora da faixa de 0,5 a 2. Confira a cilindrada e o combustível em Consumo antes de calibrar.',
  });
  assert.equal(checkCalibration({ suggestedCorrection: 0.49, unit: 'L' }).ok, false);

  const ok = checkCalibration({
    suggestedCorrection: 1.0637, basedOnIntervals: 2, coverage: 0.95, unit: 'L',
    warnings: ['O intervalo de 01/12 a 03/12 teve só 12 km.', '', 3, ' Cobertura de 85%. '],
  }, { fuel: 'etanol', correction: 1.1 });
  assert.deepEqual(ok, {
    ok: true,
    correction: 1.064,
    current: 1.1,
    warnings: ['O intervalo de 01/12 a 03/12 teve só 12 km.', 'Cobertura de 85%.'],
    message: 'Com base em 2 intervalos entre tanques cheios, o fator de correção vai de 1,100 para 1,064. Cobertura dos trajetos: 95%.',
  });
  const one = checkCalibration({ suggestedCorrection: 1, basedOnIntervals: 1, coverage: null, unit: 'L', warnings: 'x' });
  assert.equal(one.message, 'Com base em 1 intervalo entre tanques cheios, o fator de correção vai de 1,000 para 1,000.');
  assert.deepEqual(one.warnings, []);
});

test('the Integração card imports only exports that exist', async () => {
  const mod = await import('../js/ui/integration-card.js');
  assert.equal(typeof mod.createIntegrationCard, 'function');
});
