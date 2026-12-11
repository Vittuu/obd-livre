// js/data/sync.js: the API address and token, one HTTP request (fake fetch / fake Android bridge, no
// network), the connection test and the vehicle settings the server derives from the fill-ups.
// The live sending of the readings is in tests/streamer.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeUrl, apiUrl, loadSyncConfig, saveSyncConfig, isConfigured, request, testConnection, fetchCalibration,
  SyncError, planServerSettings, applyServerSettings, pullServerSettings, appliedServerSettings, describeServerSettings,
  formatVehicleValue, SERVER_VEHICLE_FIELDS,
} from '../js/data/sync.js';
import { loadSettings, resetSettings } from '../js/data/settings.js';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.window = globalThis;

const SERVER_SETTINGS_KEY = 'obd-livre:server-settings';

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

const validationError = (message, field = 'samples') => ({ status: 400, body: { error: { code: 'validation_error', message, field } } });
const batch = { seq: 0, startedAt: '2026-12-05T08:00:00.000Z', final: false, samples: [{ t: 1765000000000, v: { '0D': 42 } }] };
const post = () => request('POST', '/trips/t1/readings', { body: batch });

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
  assert.equal(apiUrl('http://a:1/', 'trips'), 'http://a:1/api/v1/trips');
});

test('config: defaults, normalization; configured needs the address and the token', () => {
  assert.deepEqual(loadSyncConfig(), { url: '', token: '' });
  const c = saveSyncConfig({ url: '10.0.0.2:8787/', token: ' abc ', mode: 'webhook', auto: false });
  assert.deepEqual(c, { url: 'http://10.0.0.2:8787', token: 'abc' }, 'os campos antigos (modo, envio automático) não existem mais');
  assert.equal(isConfigured(), true);
  saveSyncConfig({ token: '' });
  assert.equal(isConfigured(), false, 'sem token');
  saveSyncConfig({ token: 'x', url: '' });
  assert.equal(isConfigured(), false, 'sem endereço');
  assert.equal(isConfigured(null), false);
  // A config saved by an older version reads the same.
  store.set('obd-livre:sync-config', JSON.stringify({ url: 'http://srv:8642', token: 'T', auto: true, mode: 'api' }));
  assert.deepEqual(loadSyncConfig(), { url: 'http://srv:8642', token: 'T' });
});

test('token: every whitespace and invisible mark is removed (pasted from WhatsApp with a line break)', async () => {
  const c = saveSyncConfig({ url: 'srv:8642', token: ' 3f9a\n c21b\r\n\t77\u00a0e0\u200b1 ' });
  assert.equal(c.token, '3f9ac21b77e01');
  assert.equal(loadSyncConfig().token, '3f9ac21b77e01');
  saveSyncConfig({ token: ' \n ' });
  assert.equal(isConfigured(), false, 'only whitespace is no token');

  // A token saved by an older version (only trimmed) is cleaned when read and when sent.
  store.set('obd-livre:sync-config', JSON.stringify({ url: 'http://srv:8642', token: 'ab\ncd' }));
  assert.equal(loadSyncConfig().token, 'abcd');
  mockFetch(() => ({ status: 200, body: { trips: [], count: 0 } }));
  await fetchCalibration({ url: 'http://srv:8642', token: 'ab \ncd' });
  assert.equal(calls[0].headers.Authorization, 'Bearer abcd');
});

test('request: JSON body with the token to the API path; not configured says what is missing', async () => {
  await assert.rejects(() => post(), (err) => err instanceof SyncError && err.code === 'NOT_CONFIGURED' && /endereço/.test(err.message));
  saveSyncConfig({ url: 'http://srv:8787' });
  await assert.rejects(() => post(), (err) => err.code === 'NOT_CONFIGURED' && /token/.test(err.message));
  saveSyncConfig({ token: 'T' });
  mockFetch(() => ({ status: 200, body: { ok: true, tripId: 't1', seq: 0, duplicate: false, stored: 1 } }));
  assert.deepEqual(await post(), { ok: true, tripId: 't1', seq: 0, duplicate: false, stored: 1 });
  assert.equal(calls[0].url, 'http://srv:8787/api/v1/trips/t1/readings');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Authorization, 'Bearer T');
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.deepEqual(calls[0].body, batch);
});

test('error messages: HTTP status and a short excerpt of a body without a pt-BR message', async () => {
  saveSyncConfig({ url: 'http://srv:8642', token: 'T' });
  // FastAPI-style 422 (unknown JSON shape): status + first 120 chars of the body.
  const detail = { detail: [{ type: 'missing', loc: ['body', 'content'], msg: 'Field required', input: { type: 'x', source: 'obd-livre', batch } }] };
  mockFetch(() => ({ status: 422, body: detail }));
  const err = await post().then(() => null, (e) => e);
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
  await assert.rejects(() => post(), { message: 'O servidor respondeu com erro 502: 502 Bad Gateway 502 Bad Gateway nginx/1.24.0', code: 'SERVER' });
  mockFetch(() => ({ status: 503 }));
  await assert.rejects(() => post(), { message: 'O servidor respondeu com erro 503.' });
  mockFetch(() => ({ status: 404, text: 'Cannot POST /x' }));
  await assert.rejects(() => post(), { message: 'Endereço encontrado, mas não é a OBD Livre API (confira a porta e o caminho).', code: 'INVALID' });
  mockFetch(() => ({ status: 401, body: { error: { code: 'unauthorized', message: 'x' } } }));
  await assert.rejects(() => post(), { code: 'AUTH', status: 401, message: /token/ });

  // The API's own errors keep their pt-BR message; code and field are carried for the streamer.
  mockFetch(() => validationError('O campo samples[0].t deve ser um número.', 'samples'));
  const apiErr = await post().then(() => null, (e) => e);
  assert.equal(apiErr.message, 'O campo samples[0].t deve ser um número.');
  assert.equal(apiErr.code, 'INVALID');
  assert.equal(apiErr.serverCode, 'validation_error');
  assert.equal(apiErr.field, 'samples');
  assert.equal(apiErr.serverText, apiErr.message);

  mockFetch(() => new TypeError('Failed to fetch'));
  await assert.rejects(() => post(), { code: 'NETWORK', message: /alcançar o servidor/ });
});

test('a redirect is never taken as success (a followed 301 turns the POST into a GET)', async () => {
  saveSyncConfig({ url: 'http://srv.test', token: 'T' });
  mockFetch(() => ({ status: 200, redirected: true, url: 'https://srv.test/api/v1/trips/t1/readings' }));
  await assert.rejects(() => post(), (err) => err.code === 'INVALID' && /redireciona para https:\/\/srv\.test.+ Use o endereço final/.test(err.message));
});

test('testConnection: health without token, then an authenticated read', async () => {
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
  const answer = { status: 200, body: '{"ok":true}' };
  globalThis.AndroidNet = {
    request(id, method, url, headersJson, body) {
      netCalls.push({ method, url, headers: JSON.parse(headersJson), body: body ? JSON.parse(body) : null });
      setTimeout(() => globalThis.__obdNative('http', { id, ...answer }), 1);
    },
  };
  mockFetch(() => { throw new Error('fetch must not be used in the app'); });
  assert.deepEqual(await post(), { ok: true });
  assert.equal(netCalls[0].url, 'http://192.168.0.10:8787/api/v1/trips/t1/readings');
  assert.equal(netCalls[0].method, 'POST');
  assert.equal(netCalls[0].headers.Authorization, 'Bearer T');
  assert.deepEqual(netCalls[0].body, batch);

  globalThis.AndroidNet.request = (id) => setTimeout(() => globalThis.__obdNative('http', { id, status: 0, error: 'connect timed out' }), 1);
  await assert.rejects(() => post(), { code: 'TIMEOUT', message: /não respondeu a tempo/ });

  globalThis.AndroidNet.request = (id) => setTimeout(() => globalThis.__obdNative('http', { id, ...answer }), 1);
  Object.assign(answer, { status: 400, body: JSON.stringify({ error: { code: 'validation_error', message: 'O campo seq é obrigatório.', field: 'seq' } }) });
  await assert.rejects(() => post(), { serverCode: 'validation_error', field: 'seq', message: 'O campo seq é obrigatório.' });
  Object.assign(answer, { status: 301, body: '<html><body>Moved Permanently</body></html>' });
  await assert.rejects(() => post(), { message: /redireciona para outro \(código 301\)/ });
});

test('planServerSettings: reads only what the app accepts and stays quiet while the version is the same', () => {
  const answer = {
    version: 'v1',
    vehicle: { fuel: 'flex', ethanolShare: 0.62, pricePerUnit: 4.199, correction: 1.109 },
    correctionUnit: 'L',
    reasons: { fuel: 'Mistura no tanque.', ethanolShare: '62% de etanol.', pricePerUnit: 'R$ 4,199 por litro.', correction: 'Fator 1,109.' },
    warnings: ['Um aviso.', '  ', 7],
  };
  const vehicle = { fuel: 'etanol', ethanolShare: 0.5, pricePerUnit: 6.29, correction: 1 };
  const plan = planServerSettings(answer, { appliedVersion: null, vehicle });
  assert.equal(plan.isNew, true);
  assert.deepEqual(plan.patch, { fuel: 'flex', ethanolShare: 0.62, pricePerUnit: 4.199, correction: 1.109 });
  assert.deepEqual(plan.changes, [
    'Combustível: Etanol hidratado → Flex (mistura de gasolina e etanol)',
    'Etanol no tanque: 50% → 62%',
    'Preço por litro: R$ 6,29 → R$ 4,20',
    'Fator de correção: 1,000 → 1,109',
  ]);
  assert.deepEqual(plan.warnings, ['Um aviso.']);
  assert.equal(plan.reasons.fuel, 'Mistura no tanque.');

  // Same version: nothing to do, so between fill-ups the app never touches the settings.
  const same = planServerSettings(answer, { appliedVersion: 'v1', vehicle });
  assert.equal(same.isNew, false);
  assert.deepEqual(same.changes, []);

  // A value the app would refuse is dropped; the others still apply.
  const bad = planServerSettings({
    version: 'v2',
    vehicle: { fuel: 'querosene', ethanolShare: 1.4, pricePerUnit: 0, correction: 2.5 },
  }, { appliedVersion: 'v1', vehicle });
  assert.deepEqual(bad.patch, {});
  assert.deepEqual(bad.changes, []);

  // null = the server has no opinion: that setting is left alone.
  const partial = planServerSettings({ version: 'v3', vehicle: { fuel: null, ethanolShare: null, pricePerUnit: 5.49, correction: null } }, { appliedVersion: 'v1', vehicle });
  assert.deepEqual(partial.patch, { pricePerUnit: 5.49 });

  // A factor measured in m³ is never applied to a car running on litres (and the other way round).
  const gnv = planServerSettings({ version: 'v4', vehicle: { correction: 1.2 }, correctionUnit: 'm³' }, { appliedVersion: null, vehicle });
  assert.deepEqual(gnv.patch, {});
  const gnvCar = planServerSettings({ version: 'v5', vehicle: { fuel: 'gnv', correction: 1.2 }, correctionUnit: 'm3' }, { appliedVersion: null, vehicle });
  assert.deepEqual(gnvCar.patch, { fuel: 'gnv', correction: 1.2 });
  const noUnit = planServerSettings({ version: 'v6', vehicle: { correction: 1.2 } }, { appliedVersion: null, vehicle });
  assert.deepEqual(noUnit.patch, { correction: 1.2 }, 'an older server without correctionUnit is still accepted');

  // Rubbish never changes anything.
  for (const data of [null, {}, { version: '' }, { version: 'x', vehicle: 'oi' }]) {
    const r = planServerSettings(data, { appliedVersion: null, vehicle });
    assert.deepEqual(r.patch, {}, JSON.stringify(data));
    assert.deepEqual(r.changes, [], JSON.stringify(data));
  }
  assert.deepEqual(SERVER_VEHICLE_FIELDS, ['fuel', 'ethanolShare', 'pricePerUnit', 'correction']);
  assert.equal(formatVehicleValue('fuel', undefined), 'não definido');
  assert.equal(formatVehicleValue('pricePerUnit', 6.299), 'R$ 6,30');
});

test('applyServerSettings writes the settings once per version and remembers which one was applied', () => {
  resetSettings();
  const answer = (version, vehicle) => ({ version, vehicle, correctionUnit: 'L', reasons: { pricePerUnit: 'Do último abastecimento.' }, warnings: [] });
  assert.equal(appliedServerSettings(), null);

  const first = applyServerSettings(answer('v1', { fuel: 'etanol', pricePerUnit: 4.19, correction: 1.06 }));
  assert.equal(first.applied, true);
  assert.deepEqual(first.patch, { fuel: 'etanol', pricePerUnit: 4.19, correction: 1.06 });
  const v = loadSettings().vehicle;
  assert.deepEqual([v.fuel, v.pricePerUnit, v.correction], ['etanol', 4.19, 1.06]);
  assert.equal(v.ethanolShare, 0.5, 'a setting the server says nothing about is left alone');
  assert.equal(appliedServerSettings().version, 'v1');
  assert.ok(appliedServerSettings().at > 0);

  // Same version again: nothing happens, even if the user changed the value in the app meanwhile.
  resetSettings();
  const again = applyServerSettings(answer('v1', { fuel: 'etanol', pricePerUnit: 4.19, correction: 1.06 }));
  assert.equal(again.applied, false);
  assert.equal(loadSettings().vehicle.fuel, 'flex', 'untouched: the version had not changed');

  // A new fill-up changes the version: the server wins, without asking.
  const second = applyServerSettings(answer('v2', { fuel: 'gasolina_c', pricePerUnit: 6.49, correction: 1.06 }));
  assert.equal(second.applied, true);
  assert.deepEqual(second.changes, [
    'Combustível: Flex (mistura de gasolina e etanol) → Gasolina comum/aditivada (E30)',
    'Preço por litro: R$ 6,29 → R$ 6,49',
    'Fator de correção: 1,000 → 1,060',
  ]);
  assert.equal(loadSettings().vehicle.fuel, 'gasolina_c');
  assert.equal(appliedServerSettings().version, 'v2');
});

test('pullServerSettings: nothing without a server, and the whole way from the server answer to the settings', async () => {
  resetSettings();
  mockFetch(() => ({ status: 200, body: {} }));
  assert.deepEqual(await pullServerSettings(), { applied: false, version: null, changes: [], patch: {}, skipped: true });
  assert.equal(calls.length, 0);

  saveSyncConfig({ url: 'http://srv:8787', token: 'T' });
  mockFetch(() => ({ status: 200, body: { version: 'v9', vehicle: { pricePerUnit: 6.09 }, correctionUnit: null, reasons: {}, warnings: ['Falta o preço no mais recente.'] } }));
  const r = await pullServerSettings();
  assert.equal(calls[0].url, 'http://srv:8787/api/v1/vehicle-settings');
  assert.equal(r.applied, true);
  assert.deepEqual(r.changes, ['Preço por litro: R$ 6,29 → R$ 6,09']);
  assert.equal(loadSettings().vehicle.pricePerUnit, 6.09);
  assert.deepEqual(appliedServerSettings().warnings, ['Falta o preço no mais recente.']);

  // Same version again: nothing changes and nothing is reported.
  assert.deepEqual(await pullServerSettings(), { applied: false, version: 'v9', changes: [], patch: {} });
});

test('describeServerSettings: says what came from the server, when, and that the server wins', () => {
  store.clear();
  const formatDate = (ms) => `D${ms}`;
  const nothing = describeServerSettings({ vehicle: { fuel: 'flex' }, formatDate });
  assert.match(nothing.line, /^O servidor ainda não mandou ajustes do veículo\./);
  assert.deepEqual(nothing.items, []);

  store.set(SERVER_SETTINGS_KEY, JSON.stringify({
    version: 'v1',
    at: 7,
    vehicle: { fuel: 'etanol', pricePerUnit: 4.19 },
    reasons: { fuel: 'Só etanol desde o último tanque cheio.', pricePerUnit: 'R$ 4,190 por litro, do abastecimento de 05/12/2026 18:20.' },
    warnings: ['Nenhum abastecimento tem o preço.'],
  }));
  const d = describeServerSettings({ vehicle: { fuel: 'etanol', pricePerUnit: 4.19 }, formatDate });
  assert.match(d.line, /^Ajustes vindos do servidor em D7, pelos abastecimentos registrados\./);
  assert.match(d.line, /o servidor sobrepõe na próxima sincronização depois de um novo abastecimento\.$/);
  assert.deepEqual(d.items, [
    { label: 'Combustível', value: 'Etanol hidratado', reason: 'Só etanol desde o último tanque cheio.' },
    { label: 'Preço por litro', value: 'R$ 4,19', reason: 'R$ 4,190 por litro, do abastecimento de 05/12/2026 18:20.' },
  ]);
  assert.deepEqual(d.warnings, ['Nenhum abastecimento tem o preço.']);

  // The user changed a value by hand: the card says so, because the server overwrites it later.
  const edited = describeServerSettings({ vehicle: { fuel: 'gasolina_c', pricePerUnit: 4.19 }, formatDate });
  assert.match(edited.line, /Agora um deles está diferente do que o servidor mandou\.$/);

  // The server answered, but the fill-ups do not define anything yet.
  store.set(SERVER_SETTINGS_KEY, JSON.stringify({ version: 'v0', at: 3, vehicle: {}, reasons: {}, warnings: [] }));
  const none = describeServerSettings({ vehicle: {}, formatDate });
  assert.match(none.line, /^O servidor conferiu os ajustes em D3, mas os abastecimentos ainda não dizem nenhum deles/);
  assert.deepEqual(none.items, []);
});

test('the Integração card imports only exports that exist', async () => {
  const mod = await import('../js/ui/integration-card.js');
  assert.equal(typeof mod.createIntegrationCard, 'function');
});
