// Tests for the OBD Livre API (server/server.js, api.js, store.js, openapi.js) over real HTTP: each
// server runs in-process on a free port with a temporary data folder. Every JSON response is also
// checked against the schema the OpenAPI document declares for that operation and status.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  startServer,
  resolveConfig,
  parsePort,
  checkToken,
  REPO_ROOT,
  DEFAULT_DATA_DIR,
  DEFAULT_PORT,
  DEFAULT_HOST,
} from '../server/server.js';
import { ROUTES, parseIsoDate } from '../server/api.js';
import { createOpenApiDocument, API_VERSION, FUEL_CODES, TRIP_METHODS } from '../server/openapi.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const TOKEN = 'token-de-teste-0123456789abcdef';
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PORTUGUESE = /[áâãàçéêíóôõú]/i;
const DOC = createOpenApiDocument();

/** The trip example of docs/API.md. */
const TRIP = Object.freeze({
  id: '2f6c3a1e-8d4b-4c1e-9a7f-0b1c2d3e4f50',
  startedAt: '2026-12-05T08:02:11.000Z',
  endedAt: '2026-12-05T08:41:57.000Z',
  distanceKm: 18.42,
  fuelUsed: 1.63,
  fuelUnit: 'L',
  idleFuelUsed: 0.12,
  durationS: 2386,
  maxSpeedKmh: 96,
  avgKmPerUnit: 11.3,
  cost: 10.25,
  fuel: 'flex',
  ethanolShare: 0.5,
  method: 'map',
  correction: 1,
  carDistanceStartKm: 12034,
  carDistanceEndKm: 12052,
  odometerStartKm: null,
  odometerEndKm: null,
  vehicle: { label: 'Meu carro', vin: '9ZZTESTE0XX000001' },
  appVersion: '0.2.5',
});

const tempDirs = [];
const servers = [];

after(async () => {
  for (const server of servers) await server.close();
  for (const dir of tempDirs) await fsp.rm(dir, { recursive: true, force: true });
});

async function makeDataDir() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'obd-api-test-'));
  tempDirs.push(dir);
  return dir;
}

/** Starts a server on a free port; `api(path, init)` calls it with its token unless init.token says otherwise. */
async function start(options = {}) {
  const dataDir = options.dataDir ?? (await makeDataDir());
  const lines = [];
  const handle = await startServer({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    token: TOKEN,
    log: (line) => lines.push(line),
    ...options,
  });
  servers.push(handle);
  return {
    ...handle,
    lines,
    origin: `http://127.0.0.1:${handle.port}`,
    api: (route, init = {}) => request(`${handle.url}${route}`, { token: handle.token, ...init }),
  };
}

/** fetch + JSON parsing + schema check of the response against the OpenAPI document. */
async function request(url, { method = 'GET', body, token = null, headers = {} } = {}) {
  const sent = { ...headers };
  if (token) sent.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    payload = typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body);
    sent['Content-Type'] ??= 'application/json';
  }
  const res = await fetch(url, { method, headers: sent, body: payload });
  const text = await res.text();
  let json = null;
  if (text !== '') json = JSON.parse(text); // every body of this API is JSON
  if (method !== 'HEAD') {
    const schema = documentedSchema(method, url, res.status);
    const where = `${method} ${new URL(url).pathname} → ${res.status}`;
    if (schema) assertSchema(schema, json, where);
    else if (res.status >= 400) assertSchema(DOC.components.schemas.Error, json, where);
    assert.equal(res.headers.get('access-control-allow-origin'), '*', `CORS em ${where}`);
  }
  return { status: res.status, headers: res.headers, json, text };
}

/** Raw HTTP for what fetch cannot do (Host header, OPTIONS, early responses). */
function rawRequest(port, { method = 'GET', path: target = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

// ---------------------------------------------------------------------------------------------
// Minimal JSON Schema checker for the subset the OpenAPI document uses.

function deref(node) {
  let current = node;
  while (current && typeof current.$ref === 'string') {
    current = current.$ref
      .slice(2)
      .split('/')
      .reduce((parent, key) => parent?.[key], DOC);
    assert.ok(current, `$ref resolvível: ${node.$ref}`);
  }
  return current;
}

function isType(type, value) {
  switch (type) {
    case 'null':
      return value === null;
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'array':
      return Array.isArray(value);
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    default:
      throw new Error(`tipo desconhecido no documento: ${type}`);
  }
}

function schemaErrors(schemaNode, value, at = '$', errors = []) {
  const node = deref(schemaNode);
  if (node.anyOf || node.oneOf) {
    const options = node.anyOf ?? node.oneOf;
    const matching = options.filter((option) => schemaErrors(option, value, at).length === 0).length;
    if (node.oneOf ? matching !== 1 : matching === 0) errors.push(`${at}: ${node.oneOf ? 'oneOf' : 'anyOf'} com ${matching} opções válidas`);
    return errors;
  }
  if (node.type !== undefined) {
    const types = [].concat(node.type);
    if (!types.some((type) => isType(type, value))) {
      errors.push(`${at}: esperado ${types.join('|')}, veio ${JSON.stringify(value)}`);
      return errors;
    }
  }
  if ('const' in node && value !== node.const) errors.push(`${at}: esperado ${JSON.stringify(node.const)}`);
  if (node.enum && !node.enum.includes(value)) errors.push(`${at}: ${JSON.stringify(value)} fora de ${JSON.stringify(node.enum)}`);
  if (typeof value === 'number') {
    if (node.minimum !== undefined && value < node.minimum) errors.push(`${at}: menor que ${node.minimum}`);
    if (node.maximum !== undefined && value > node.maximum) errors.push(`${at}: maior que ${node.maximum}`);
    if (node.exclusiveMinimum !== undefined && value <= node.exclusiveMinimum) errors.push(`${at}: não é maior que ${node.exclusiveMinimum}`);
  }
  if (typeof value === 'string') {
    if (node.pattern && !new RegExp(node.pattern).test(value)) errors.push(`${at}: não segue ${node.pattern}`);
    if (node.maxLength !== undefined && value.length > node.maxLength) errors.push(`${at}: passa de ${node.maxLength} caracteres`);
    if (node.format === 'date-time' && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
      errors.push(`${at}: não é date-time`);
    }
  }
  if (isType('object', value)) {
    for (const key of node.required ?? []) if (!Object.hasOwn(value, key)) errors.push(`${at}.${key}: ausente`);
    if (node.properties) {
      for (const [key, item] of Object.entries(value)) {
        if (!Object.hasOwn(node.properties, key)) errors.push(`${at}.${key}: não documentado`);
        else schemaErrors(node.properties[key], item, `${at}.${key}`, errors);
      }
    }
  }
  if (Array.isArray(value) && node.items) value.forEach((item, index) => schemaErrors(node.items, item, `${at}[${index}]`, errors));
  return errors;
}

function assertSchema(schemaNode, value, where) {
  const errors = schemaErrors(schemaNode, value);
  assert.deepEqual(errors, [], `${where}: resposta fora do documento OpenAPI\n${JSON.stringify(value)}`);
}

/** Schema of the documented response for this call, null when the route/method is not an operation. */
function documentedSchema(method, url, status) {
  let segments;
  try {
    segments = new URL(url).pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (segments[0] !== 'api' || segments[1] !== 'v1') return null;
  const rest = segments.slice(2);
  const operation = ROUTES.find(
    (route) =>
      route.method === method &&
      route.segments.length === rest.length &&
      route.segments.every((part, index) => part.startsWith('{') || part === rest[index]),
  );
  if (!operation) return null;
  const documented = DOC.paths[operation.path][method.toLowerCase()].responses[String(status)];
  assert.ok(documented, `${method} ${operation.path} documenta o status ${status}`);
  return deref(documented).content?.['application/json']?.schema ?? null;
}

// ---------------------------------------------------------------------------------------------
// Public routes, authentication and CORS

test('GET /health and HEAD /health answer without a token', async () => {
  const server = await start();
  const health = await server.api('/health', { token: null });
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, { ok: true, service: 'obd-livre-api', version: '1.0.0' });
  assert.equal(health.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(health.headers.get('cache-control'), 'no-store');
  const head = await server.api('/health', { method: 'HEAD', token: null });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
  assert.ok(server.lines.some((line) => line.startsWith('200 GET /api/v1/health')));
  assert.ok(!server.lines.some((line) => line.includes(TOKEN)), 'the token never goes to the log');
});

test('GET /openapi.json is a valid OpenAPI 3.1 document that matches the routes exactly', async () => {
  const server = await start();
  const res = await server.api('/openapi.json', { token: null });
  assert.equal(res.status, 200);
  const doc = res.json;
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc.info.version, API_VERSION);
  assert.deepEqual(doc.servers.map((entry) => entry.url), [server.url], 'absolute URL from the Host header');
  assert.deepEqual(doc.security, [{ bearerAuth: [] }]);
  assert.equal(doc.components.securitySchemes.bearerAuth.type, 'http');
  assert.equal(doc.components.securitySchemes.bearerAuth.scheme, 'bearer');

  // Same set of (method, path, operationId, authentication) as the router.
  const documented = [];
  for (const [route, item] of Object.entries(doc.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      const isPublic = Array.isArray(operation.security) && operation.security.length === 0;
      documented.push(`${method.toUpperCase()} ${route} ${operation.operationId} ${isPublic ? 'público' : 'token'}`);
      assert.ok(operation.summary && operation.tags?.length === 1, `${method} ${route} tem resumo e tag`);
      if (!isPublic) assert.ok(operation.responses['401'], `${method} ${route} documenta 401`);
      if (operation.requestBody) {
        assert.ok(operation.responses['400'] && operation.responses['413'], `${method} ${route} documenta 400 e 413`);
      }
    }
  }
  const routed = ROUTES.map((route) => `${route.method} ${route.path} ${route.operationId} ${route.auth ? 'token' : 'público'}`);
  assert.deepEqual(documented.sort(), routed.sort());

  // Every $ref resolves and every required property exists.
  const refs = [];
  (function walk(node) {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === '$ref') refs.push(value);
        else walk(value);
      }
    }
  })(doc);
  assert.ok(refs.length > 30);
  for (const ref of refs) {
    assert.ok(
      ref
        .slice(2)
        .split('/')
        .reduce((parent, key) => parent?.[key], doc),
      `${ref} resolve`,
    );
  }
  for (const [name, schema] of Object.entries(doc.components.schemas)) {
    for (const key of schema.required ?? []) assert.ok(schema.properties?.[key], `${name}.${key} existe`);
  }
  assert.deepEqual(doc.components.schemas.TripInput.properties.fuel.enum, [...FUEL_CODES, null]);
  assert.deepEqual(doc.components.schemas.TripInput.properties.method.enum, [...TRIP_METHODS, null]);
  assert.deepEqual(JSON.parse(JSON.stringify(createOpenApiDocument())), createOpenApiDocument(), 'plain JSON');

  // The schema checker used by every test really rejects bad data.
  assert.ok(schemaErrors(doc.components.schemas.Trip, { id: 'x' }).length > 0);
  assert.ok(schemaErrors(doc.components.schemas.Deleted, { deleted: true, extra: 1 }).some((e) => e.includes('não documentado')));
  assert.ok(schemaErrors(doc.components.schemas.Summary, { period: {} }).length > 0);

  // Behind a tunnel (Cloudflare, Tailscale…), the advertised URL follows Host and X-Forwarded-Proto.
  const forwarded = await rawRequest(server.port, {
    path: '/api/v1/openapi.json',
    headers: { Host: 'obd.example.com', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(JSON.parse(forwarded.text).servers[0].url, 'https://obd.example.com/api/v1');
  const weirdHost = await rawRequest(server.port, { path: '/api/v1/openapi.json', headers: { Host: 'a"b' } });
  assert.equal(JSON.parse(weirdHost.text).servers[0].url, '/api/v1');
});

test('protected routes answer 401 with WWW-Authenticate: Bearer without the right token', async () => {
  const server = await start();
  const calls = [
    ['GET', '/trips'],
    ['POST', '/trips'],
    ['DELETE', '/trips/x'],
    ['GET', '/fillups'],
    ['POST', '/fillups'],
    ['DELETE', '/fillups/x'],
    ['GET', '/summary'],
    ['GET', '/calibration'],
  ];
  for (const [method, route] of calls) {
    const body = method === 'POST' ? { liters: 10 } : undefined;
    const missing = await server.api(route, { method, body, token: null });
    assert.equal(missing.status, 401, `${method} ${route}`);
    assert.equal(missing.json.error.code, 'missing_token');
    assert.match(missing.json.error.message, /Authorization: Bearer/);
    assert.equal(missing.headers.get('www-authenticate'), 'Bearer realm="obd-livre-api"');
    const wrong = await server.api(route, { method, body, token: 'token-errado' });
    assert.equal(wrong.status, 401, `${method} ${route}`);
    assert.equal(wrong.json.error.code, 'invalid_token');
    assert.match(wrong.json.error.message, /inválido/);
    assert.match(wrong.headers.get('www-authenticate'), /^Bearer realm="obd-livre-api", error="invalid_token"$/);
  }
  for (const almost of [TOKEN.slice(0, -1), `${TOKEN}x`, TOKEN.toUpperCase()]) {
    assert.equal((await server.api('/trips', { token: almost })).status, 401);
  }
  const basic = await server.api('/trips', { headers: { Authorization: `Basic ${Buffer.from('a:b').toString('base64')}` }, token: null });
  assert.equal(basic.json.error.code, 'missing_token');
  const lowercase = await server.api('/trips', { headers: { Authorization: `bearer   ${TOKEN}` }, token: null });
  assert.equal(lowercase.status, 200, 'the scheme is case-insensitive');
  assert.equal((await server.api('/fillups')).json.count, 0, 'nothing was stored by the refused POSTs');
});

test('CORS: preflight answers 204 without a token and allows the Authorization header', async () => {
  const server = await start();
  const preflight = await rawRequest(server.port, {
    method: 'OPTIONS',
    path: '/api/v1/trips',
    headers: {
      Origin: 'https://exemplo.github.io',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization, content-type, x-app-version',
      'Access-Control-Request-Private-Network': 'true',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.text, '');
  assert.equal(preflight.headers['access-control-allow-origin'], '*');
  assert.equal(preflight.headers['access-control-allow-methods'], 'GET, HEAD, POST, OPTIONS');
  const allowed = preflight.headers['access-control-allow-headers'].toLowerCase();
  for (const header of ['authorization', 'content-type', 'x-app-version']) assert.ok(allowed.includes(header), allowed);
  assert.equal(preflight.headers['access-control-allow-private-network'], 'true');
  assert.ok(Number(preflight.headers['access-control-max-age']) >= 600);

  const anywhere = await rawRequest(server.port, { method: 'OPTIONS', path: '/api/v1/qualquer-coisa' });
  assert.equal(anywhere.status, 204);
  assert.equal(anywhere.headers['access-control-allow-headers'], 'Authorization, Content-Type');
  assert.match(anywhere.headers['access-control-allow-methods'], /DELETE/);
  assert.equal(anywhere.headers['access-control-allow-private-network'], undefined);
});

test('unknown routes answer 404, known routes with another method 405 with Allow', async () => {
  const server = await start();
  for (const route of ['/', '/favicon.ico', '/api', '/api/v1', '/api/v1/nada', '/api/v2/health', '/api/v1/trips/a/b']) {
    const res = await request(`${server.origin}${route}`);
    assert.equal(res.status, 404, route);
    assert.equal(res.json.error.code, 'not_found');
    assert.match(res.json.error.message, /openapi\.json/);
  }
  const put = await server.api('/trips', { method: 'PUT', body: {} });
  assert.equal(put.status, 405);
  assert.equal(put.json.error.code, 'method_not_allowed');
  assert.equal(put.headers.get('allow'), 'GET, HEAD, POST, OPTIONS');
  assert.match(put.json.error.message, /não é aceito/);
  const getOne = await server.api('/trips/abc', { token: null });
  assert.equal(getOne.status, 405);
  assert.equal(getOne.headers.get('allow'), 'DELETE, OPTIONS');
  assert.equal((await server.api('/health', { method: 'POST', body: {} })).headers.get('allow'), 'GET, HEAD, OPTIONS');
  assert.equal((await server.api('/trips/')).status, 200, 'trailing slash is tolerated');
  const malformed = await rawRequest(server.port, {
    method: 'DELETE',
    path: '/api/v1/trips/%E0%A4%A',
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(malformed.status, 400);
  assert.equal(JSON.parse(malformed.text).error.code, 'invalid_url');
});

// ---------------------------------------------------------------------------------------------
// Trips

test('POST /trips is idempotent by id: 201 for a new trip, 200 when the same id comes again', async () => {
  const server = await start();
  const created = await server.api('/trips', { method: 'POST', body: TRIP });
  assert.equal(created.status, 201);
  const { receivedAt, ...stored } = created.json;
  assert.deepEqual(stored, TRIP);
  assert.ok(Math.abs(Date.parse(receivedAt) - Date.now()) < 60_000);

  const resent = await server.api('/trips', { method: 'POST', body: TRIP });
  assert.equal(resent.status, 200, 'a retry after a network failure updates instead of duplicating');
  const updated = await server.api('/trips', { method: 'POST', body: { ...TRIP, distanceKm: 19.5, fuelUsed: 1.7 } });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.distanceKm, 19.5);
  const list = await server.api('/trips');
  assert.equal(list.json.count, 1);
  assert.equal(list.json.trips[0].fuelUsed, 1.7);

  // Only the required fields: defaults and normalized dates.
  const minimal = await server.api('/trips', {
    method: 'POST',
    body: { id: 'minima-1', startedAt: '2026-12-01T10:00:00-03:00', endedAt: '2026-12-01T10:30:00-03:00', distanceKm: 0 },
  });
  assert.equal(minimal.status, 201);
  assert.deepEqual(
    { ...minimal.json, receivedAt: undefined },
    {
      id: 'minima-1',
      startedAt: '2026-12-01T13:00:00.000Z',
      endedAt: '2026-12-01T13:30:00.000Z',
      distanceKm: 0,
      fuelUsed: null,
      fuelUnit: 'L',
      idleFuelUsed: null,
      durationS: null,
      maxSpeedKmh: null,
      avgKmPerUnit: null,
      cost: null,
      fuel: null,
      ethanolShare: null,
      method: null,
      correction: 1,
      carDistanceStartKm: null,
      carDistanceEndKm: null,
      odometerStartKm: null,
      odometerEndKm: null,
      vehicle: null,
      appVersion: null,
      receivedAt: undefined,
    },
  );

  // GNV defaults to m³; codes are case-insensitive; ethanolShare only for flex; "m3" is accepted.
  const base = { startedAt: TRIP.startedAt, endedAt: TRIP.endedAt, distanceKm: 5 };
  const gnv = await server.api('/trips', { method: 'POST', body: { ...base, id: 'gnv-1', fuel: 'GNV', ethanolShare: 0.4, method: 'MAF' } });
  assert.equal(gnv.json.fuel, 'gnv');
  assert.equal(gnv.json.fuelUnit, 'm³');
  assert.equal(gnv.json.ethanolShare, null);
  assert.equal(gnv.json.method, 'maf');
  const m3 = await server.api('/trips', { method: 'POST', body: { ...base, id: 'gnv-2', fuelUnit: 'm3', vehicle: { label: '  ' } } });
  assert.equal(m3.json.fuelUnit, 'm³');
  assert.equal(m3.json.vehicle, null, 'an empty vehicle is stored as null');
  const withExtras = JSON.stringify({ ...base, id: 'extra-1', campoNovo: 'x' }).replace(/}$/, ',"__proto__":{"poluido":true}}');
  const ignored = await server.api('/trips', { method: 'POST', body: withExtras });
  assert.equal(ignored.status, 201);
  assert.equal(Object.hasOwn(ignored.json, 'campoNovo'), false, 'unknown fields are ignored');
  assert.equal(Object.hasOwn(ignored.json, '__proto__'), false);
  assert.equal({}.poluido, undefined, 'no prototype pollution');
});

test('POST /trips validates every field with Portuguese messages and stores nothing on error', async () => {
  const server = await start();
  const valid = { id: 'v-1', startedAt: TRIP.startedAt, endedAt: TRIP.endedAt, distanceKm: 18.42 };
  const cases = [
    [{ ...valid, id: undefined }, 'id', /^O campo id é obrigatório\.$/],
    [{ ...valid, id: null }, 'id', /obrigatório/],
    [{ ...valid, id: '' }, 'id', /1 a 128 caracteres/],
    [{ ...valid, id: 'com espaço' }, 'id', /1 a 128 caracteres/],
    [{ ...valid, id: '../x' }, 'id', /começando por letra ou número/],
    [{ ...valid, id: 'x'.repeat(129) }, 'id', /1 a 128/],
    [{ ...valid, id: 42 }, 'id', /texto/],
    [{ ...valid, startedAt: undefined }, 'startedAt', /obrigatório/],
    [{ ...valid, startedAt: '05/12/2026 08:02' }, 'startedAt', /ISO 8601/],
    [{ ...valid, startedAt: '2026-02-30T10:00:00Z' }, 'startedAt', /ISO 8601/],
    [{ ...valid, startedAt: 1764921731000 }, 'startedAt', /ISO 8601/],
    [{ ...valid, endedAt: '2026-12-05T08:00:00.000Z' }, 'endedAt', /igual ou posterior a startedAt/],
    [{ ...valid, distanceKm: undefined }, 'distanceKm', /obrigatório/],
    [{ ...valid, distanceKm: -1 }, 'distanceKm', /maior ou igual a 0/],
    [{ ...valid, distanceKm: '18,42' }, 'distanceKm', /número \(com ponto decimal/],
    [{ ...valid, distanceKm: 2e9 }, 'distanceKm', /no máximo/],
    [{ ...valid, fuelUsed: -0.1 }, 'fuelUsed', /maior ou igual a 0/],
    [{ ...valid, fuelUnit: 'gal' }, 'fuelUnit', /"L" \(litros\) ou "m³"/],
    [{ ...valid, idleFuelUsed: true }, 'idleFuelUsed', /número/],
    [{ ...valid, durationS: -5 }, 'durationS', /maior ou igual/],
    [{ ...valid, maxSpeedKmh: 'rápido' }, 'maxSpeedKmh', /número/],
    [{ ...valid, cost: -10 }, 'cost', /maior ou igual/],
    [{ ...valid, fuel: 'diesel' }, 'fuel', /gasolina_c, gasolina_premium, etanol, flex, gnv/],
    [{ ...valid, fuel: 'flex', ethanolShare: 1.5 }, 'ethanolShare', /no máximo 1\.$/],
    [{ ...valid, method: 'chute' }, 'method', /map, maf, pid5e/],
    [{ ...valid, correction: 0 }, 'correction', /maior que 0/],
    [{ ...valid, vehicle: 'Meu carro' }, 'vehicle', /objeto/],
    [{ ...valid, vehicle: { label: 5 } }, 'vehicle.label', /texto/],
    [{ ...valid, vehicle: { vin: 'V'.repeat(33) } }, 'vehicle.vin', /no máximo 32 caracteres/],
    [{ ...valid, appVersion: 'x'.repeat(51) }, 'appVersion', /no máximo 50 caracteres/],
  ];
  for (const [body, field, message] of cases) {
    const res = await server.api('/trips', { method: 'POST', body });
    const label = JSON.stringify(body).slice(0, 120);
    assert.equal(res.status, 400, label);
    assert.equal(res.json.error.code, 'validation_error', label);
    assert.equal(res.json.error.field, field, label);
    assert.match(res.json.error.message, message, label);
  }
  assert.equal((await server.api('/trips')).json.count, 0);
  assert.equal((await server.api('/health', { token: null })).status, 200, 'still alive');
});

test('malformed bodies are 400 with a Portuguese message and never crash the server', async () => {
  const server = await start();
  const cases = [
    ['{"id":', 'invalid_json'],
    ['{id: 1}', 'invalid_json'],
    ['[1, 2, 3]', 'invalid_body'],
    ['null', 'invalid_body'],
    ['"texto"', 'invalid_body'],
    ['42', 'invalid_body'],
    ['', 'invalid_body'],
    ['  \n ', 'invalid_body'],
    [Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xe3, 0x22, 0x7d]), 'invalid_json'], // Latin-1 "ã"
    ['{"liters": 1e400}', 'validation_error'],
  ];
  for (const route of ['/trips', '/fillups']) {
    for (const [body, code] of cases) {
      const res = await server.api(route, { method: 'POST', body });
      assert.equal(res.status, 400, `${route} ${String(body)}`);
      assert.equal(res.json.error.code, code, `${route} ${String(body)}`);
      assert.ok(PORTUGUESE.test(res.json.error.message) || /campo|corpo/.test(res.json.error.message), res.json.error.message);
    }
  }
  // curl -d sends application/x-www-form-urlencoded by default: a JSON body is accepted anyway; a BOM too.
  const curlLike = await server.api('/fillups', {
    method: 'POST',
    body: '{"liters": 10}',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(curlLike.status, 201);
  assert.equal((await server.api('/fillups', { method: 'POST', body: '﻿{"liters": 11}' })).status, 201);
  assert.equal((await server.api('/health', { token: null })).status, 200);
});

test('bodies over 1 MB get 413 and the server keeps working', async () => {
  const server = await start();
  const big = JSON.stringify({ ...TRIP, note: 'x'.repeat(1024 * 1024) });
  const res = await server.api('/trips', { method: 'POST', body: big });
  assert.equal(res.status, 413);
  assert.equal(res.json.error.code, 'payload_too_large');
  assert.match(res.json.error.message, /1 MB/);
  assert.equal((await server.api('/trips')).json.count, 0);

  // Exactly at the limit is still read (and then validated).
  const padding = 1024 * 1024 - JSON.stringify({ liters: 5, note: '' }).length;
  const atLimit = await server.api('/fillups', { method: 'POST', body: JSON.stringify({ liters: 5, note: ' '.repeat(padding) }) });
  assert.equal(atLimit.status, 201);

  // A declared Content-Length far above the limit is refused right after the headers.
  const early = await new Promise((resolve, reject) => {
    let answered = false;
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.port,
        method: 'POST',
        path: '/api/v1/fillups',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'Content-Length': String(64 * 1024 * 1024) },
      },
      (response) => {
        answered = true;
        response.resume();
        resolve({ status: response.statusCode, connection: response.headers.connection });
        req.destroy();
      },
    );
    req.on('error', (err) => {
      if (!answered) reject(err);
    });
    req.flushHeaders();
  });
  assert.deepEqual(early, { status: 413, connection: 'close' });
  assert.equal((await server.api('/health', { token: null })).status, 200);
});

// ---------------------------------------------------------------------------------------------
// Fill-ups

test('POST /fillups computes total or pricePerLiter, generates ids and applies the defaults', async () => {
  const server = await start();
  const before = Date.now();
  const byTotal = await server.api('/fillups', { method: 'POST', body: { liters: 38.5, total: 245.06, fuel: 'Etanol' } });
  assert.equal(byTotal.status, 201);
  assert.match(byTotal.json.id, UUID);
  assert.equal(byTotal.json.pricePerLiter, 6.365, '245.06 / 38.5 = 6.3652 → 3 decimals, like the pump');
  assert.equal(byTotal.json.total, 245.06);
  assert.equal(byTotal.json.fuel, 'etanol');
  assert.equal(byTotal.json.fullTank, true);
  assert.equal(byTotal.json.odometerKm, null);
  const date = Date.parse(byTotal.json.date);
  assert.ok(date >= before - 1000 && date <= Date.now() + 1000, 'date defaults to now');

  const byPrice = await server.api('/fillups', { method: 'POST', body: { liters: 40, pricePerLiter: 6.299, fullTank: false } });
  assert.equal(byPrice.json.total, 251.96, '40 × 6.299 = 251.96');
  assert.equal(byPrice.json.pricePerLiter, 6.299);
  assert.equal(byPrice.json.fullTank, false);

  const both = await server.api('/fillups', { method: 'POST', body: { liters: 30, total: 180, pricePerLiter: 6.5 } });
  assert.equal(both.json.total, 180, 'with both, both are kept as sent (e.g. an app discount)');
  assert.equal(both.json.pricePerLiter, 6.5);

  const neither = await server.api('/fillups', { method: 'POST', body: { liters: 12.5, fuel: 'gnv' } });
  assert.equal(neither.json.total, null);
  assert.equal(neither.json.pricePerLiter, null);

  // An explicit id makes the POST idempotent; an update without date keeps the stored date.
  const first = await server.api('/fillups', {
    method: 'POST',
    body: { id: 'abastecimento-1', date: '2026-12-05T18:20:00-03:00', liters: 38.5, total: 245.06, odometerKm: 48210, station: ' Posto X ', note: 'texto livre' },
  });
  assert.equal(first.status, 201);
  assert.equal(first.json.date, '2026-12-05T21:20:00.000Z');
  assert.equal(first.json.station, 'Posto X');
  assert.equal(first.json.odometerKm, 48210);
  const again = await server.api('/fillups', { method: 'POST', body: { id: 'abastecimento-1', liters: 39 } });
  assert.equal(again.status, 200);
  assert.equal(again.json.date, '2026-12-05T21:20:00.000Z');
  assert.equal(again.json.liters, 39);
  assert.equal(again.json.total, null, 'the record is replaced by the new version');
  assert.equal(again.json.station, null);
  const dateOnly = await server.api('/fillups', { method: 'POST', body: { id: 'so-data', date: '2026-12-05', liters: 5 } });
  assert.equal(dateOnly.json.date, new Date(2026, 11, 5).toISOString(), 'date only = local midnight');
  assert.equal((await server.api('/fillups')).json.count, 6);
});

test('POST /fillups validation', async () => {
  const server = await start();
  const cases = [
    [{}, 'liters', /^O campo liters é obrigatório\.$/],
    [{ liters: 0 }, 'liters', /maior que 0/],
    [{ liters: -5 }, 'liters', /maior que 0/],
    [{ liters: '38,5' }, 'liters', /ponto decimal/],
    [{ liters: 10, total: 0 }, 'total', /maior que 0/],
    [{ liters: 10, pricePerLiter: -6 }, 'pricePerLiter', /maior que 0/],
    [{ liters: 10, fuel: 'querosene' }, 'fuel', /um destes/],
    [{ liters: 10, fullTank: 'sim' }, 'fullTank', /true ou false/],
    [{ liters: 10, odometerKm: -1 }, 'odometerKm', /maior ou igual a 0/],
    [{ liters: 10, date: 'ontem' }, 'date', /ISO 8601/],
    [{ liters: 10, id: 'a/b' }, 'id', /letras sem acento/],
    [{ liters: 10, station: 'P'.repeat(121) }, 'station', /no máximo 120/],
    [{ liters: 10, note: 5 }, 'note', /texto/],
  ];
  for (const [body, field, message] of cases) {
    const res = await server.api('/fillups', { method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal(res.json.error.field, field);
    assert.match(res.json.error.message, message);
  }
  assert.equal((await server.api('/fillups')).json.count, 0);
});

// ---------------------------------------------------------------------------------------------
// Lists and deletes

test('GET /trips and /fillups list newest first, filter by [from, to) and honor limit', async () => {
  const server = await start();
  const ends = ['2026-11-01T10:00:00.000Z', '2026-11-03T10:00:00.000Z', '2026-11-02T10:00:00.000Z', '2026-11-04T10:00:00.000Z'];
  for (const [index, endedAt] of ends.entries()) {
    const res = await server.api('/trips', {
      method: 'POST',
      body: { id: `l-${index}`, startedAt: '2026-10-31T10:00:00Z', endedAt, distanceKm: index },
    });
    assert.equal(res.status, 201);
  }
  const ids = (res) => res.json.trips.map((trip) => trip.id);
  const all = await server.api('/trips');
  assert.deepEqual(ids(all), ['l-3', 'l-1', 'l-2', 'l-0']);
  assert.equal(all.json.count, 4);
  assert.deepEqual(ids(await server.api('/trips?from=2026-11-02T10:00:00Z&to=2026-11-04T10:00:00Z')), ['l-1', 'l-2'], 'to is exclusive');
  assert.deepEqual(ids(await server.api(`/trips?from=${encodeURIComponent('2026-11-02T07:00:00-03:00')}`)), ['l-3', 'l-1', 'l-2']);
  assert.deepEqual(ids(await server.api('/trips?from=2026-11-02T13:00:00+03:00')), ['l-3', 'l-1', 'l-2'], 'unencoded "+" in the offset');
  assert.deepEqual(ids(await server.api('/trips?to=2026-11-02T10:00:00.000Z')), ['l-0']);
  const limited = await server.api('/trips?limit=2');
  assert.deepEqual(ids(limited), ['l-3', 'l-1']);
  assert.equal(limited.json.count, 2);
  const midnight = new Date(2026, 10, 3).getTime(); // date-only values are local midnight
  const expected = ends
    .map((endedAt, index) => ({ endedAt, id: `l-${index}` }))
    .filter(({ endedAt }) => Date.parse(endedAt) >= midnight)
    .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt))
    .map(({ id }) => id);
  assert.deepEqual(ids(await server.api('/trips?from=2026-11-03')), expected);

  const invalid = [
    ['from=ontem', 'from'],
    ['to=2026-02-30', 'to'],
    ['limit=0', 'limit'],
    ['limit=1001', 'limit'],
    ['limit=abc', 'limit'],
    ['limit=2.5', 'limit'],
    ['limit=-1', 'limit'],
    ['from=2026-11-05&to=2026-11-01', 'from'],
    ['from=2026-11-05&to=2026-11-05', 'from'],
  ];
  for (const [query, field] of invalid) {
    for (const route of ['/trips', '/fillups']) {
      const res = await server.api(`${route}?${query}`);
      assert.equal(res.status, 400, `${route}?${query}`);
      assert.equal(res.json.error.code, 'validation_error');
      assert.equal(res.json.error.field, field, `${route}?${query}`);
    }
  }
  assert.equal((await server.api('/trips?limit=1000&from=&outro=1')).status, 200, 'empty and unknown parameters are ignored');

  for (const [index, date] of ['2026-11-01T12:00:00Z', '2026-11-05T12:00:00Z', '2026-11-03T12:00:00Z'].entries()) {
    await server.api('/fillups', { method: 'POST', body: { id: `fl-${index}`, date, liters: 10 + index } });
  }
  const fillups = await server.api('/fillups?from=2026-11-02T00:00:00Z&limit=1');
  assert.deepEqual(
    fillups.json.fillups.map((fillup) => fillup.id),
    ['fl-1'],
  );
  assert.equal(fillups.json.count, 1);
  assert.deepEqual(
    (await server.api('/fillups')).json.fillups.map((fillup) => fillup.id),
    ['fl-1', 'fl-2', 'fl-0'],
  );
});

test('DELETE removes trips and fill-ups by id; unknown ids are 404', async () => {
  const server = await start();
  await server.api('/trips', { method: 'POST', body: TRIP });
  await server.api('/fillups', { method: 'POST', body: { id: 'f-apagar', liters: 20 } });

  const deleted = await server.api(`/trips/${TRIP.id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.json, { deleted: true });
  const again = await server.api(`/trips/${TRIP.id}`, { method: 'DELETE' });
  assert.equal(again.status, 404);
  assert.equal(again.json.error.code, 'not_found');
  assert.equal(again.json.error.message, 'Viagem não encontrada.');

  assert.equal((await server.api('/fillups/f-apagar', { method: 'DELETE', token: null })).status, 401);
  assert.deepEqual((await server.api('/fillups/f-apagar', { method: 'DELETE' })).json, { deleted: true });
  const gone = await server.api('/fillups/f-apagar', { method: 'DELETE' });
  assert.equal(gone.status, 404);
  assert.equal(gone.json.error.message, 'Abastecimento não encontrado.');
  assert.equal((await server.api('/trips/a%2Fb', { method: 'DELETE' })).status, 404);
  assert.equal((await server.api('/trips')).json.count, 0);
  assert.equal((await server.api('/fillups')).json.count, 0);
});

// ---------------------------------------------------------------------------------------------
// Summary and calibration over HTTP

test('GET /summary and /calibration compute real consumption from the stored data', async () => {
  const server = await start();
  const now = Date.now();
  const daysAgo = (days) => new Date(now - days * DAY_MS).toISOString();
  const fillups = [
    { id: 'a', date: daysAgo(10), liters: 35, total: 210, odometerKm: 10000 },
    { id: 'b', date: daysAgo(6), liters: 15, total: 93, fullTank: false },
    { id: 'c', date: daysAgo(2), liters: 25, total: 157, odometerKm: 10400 },
  ];
  for (const body of fillups) assert.equal((await server.api('/fillups', { method: 'POST', body })).status, 201);
  for (const [days, distanceKm, fuelUsed] of [[9, 120, 10.5], [7, 130, 11.5], [3, 150, 13]]) {
    const endedAt = daysAgo(days);
    const startedAt = new Date(Date.parse(endedAt) - 30 * 60_000).toISOString();
    const res = await server.api('/trips', { method: 'POST', body: { id: `s-${days}`, startedAt, endedAt, distanceKm, fuelUsed } });
    assert.equal(res.status, 201);
  }

  const summary = await server.api('/summary');
  assert.equal(summary.status, 200);
  assert.deepEqual(summary.json.real, { kmPerUnit: 10, costPerKm: 0.625, intervals: 1 });
  assert.deepEqual(summary.json.calibration, { suggestedCorrection: 1.143, basedOnIntervals: 1, coverage: 1 });
  assert.equal(summary.json.trips.count, 3);
  assert.equal(summary.json.trips.distanceKm, 400);
  assert.deepEqual(summary.json.fillups, { count: 3, liters: 75, total: 460, avgPricePerLiter: 6.133 });
  assert.deepEqual(summary.json.warnings, []);
  const { from, to } = summary.json.period;
  assert.ok(Math.abs(Date.parse(to) - Date.now()) < 60_000, 'default period ends now');
  assert.equal(Date.parse(to) - Date.parse(from), 30 * DAY_MS, 'and covers 30 days');

  const old = await server.api(`/summary?to=${encodeURIComponent(daysAgo(40))}`);
  assert.equal(old.json.trips.count, 0);
  assert.equal(Date.parse(old.json.period.to) - Date.parse(old.json.period.from), 30 * DAY_MS);
  const recent = await server.api(`/summary?from=${encodeURIComponent(daysAgo(5))}`);
  assert.equal(recent.json.trips.count, 1);
  assert.equal(recent.json.real, null, 'the first full tank is before the period');

  assert.deepEqual((await server.api('/calibration')).json, {
    suggestedCorrection: 1.143,
    currentCorrection: 1,
    basedOnIntervals: 1,
    coverage: 1,
    lastInterval: { from: daysAgo(10), to: daysAgo(2), distanceKm: 400, realFuel: 40, estimatedFuel: 35 },
    unit: 'L',
    warnings: [],
  });

  for (const query of ['from=ontem', 'to=2026-13-01', `from=${encodeURIComponent(new Date(now + DAY_MS).toISOString())}`]) {
    const res = await server.api(`/summary?${query}`);
    assert.equal(res.status, 400, query);
    assert.equal(res.json.error.code, 'validation_error');
  }
});

test('GET /calibration without enough data explains why', async () => {
  const server = await start();
  const empty = await server.api('/calibration');
  assert.equal(empty.status, 200);
  assert.deepEqual(Object.keys(empty.json), ['suggestedCorrection', 'reason']);
  assert.equal(empty.json.suggestedCorrection, null);
  assert.match(empty.json.reason, /Ainda não há abastecimentos registrados/);
  await server.api('/fillups', { method: 'POST', body: { liters: 40 } });
  assert.match((await server.api('/calibration')).json.reason, /Só há um abastecimento com tanque cheio/);
});

// ---------------------------------------------------------------------------------------------
// Storage, configuration and launcher

test('writes are serialized: concurrent requests lose nothing and duplicate nothing', async () => {
  const server = await start();
  const results = await Promise.all([
    ...Array.from({ length: 20 }, (_, index) => server.api('/trips', { method: 'POST', body: { ...TRIP, id: `par-${index}` } })),
    ...Array.from({ length: 5 }, () => server.api('/trips', { method: 'POST', body: { ...TRIP, id: 'mesmo-id' } })),
    ...Array.from({ length: 5 }, (_, index) => server.api('/fillups', { method: 'POST', body: { liters: 10 + index } })),
  ]);
  assert.ok(results.every((res) => res.status === 200 || res.status === 201));
  assert.equal(results.slice(20, 25).filter((res) => res.status === 201).length, 1, 'only the first one creates');
  const db = JSON.parse(await fsp.readFile(path.join(server.dataDir, 'db.json'), 'utf8'));
  assert.equal(db.trips.length, 21);
  assert.equal(db.fillups.length, 5);
  assert.equal((await server.api('/trips?limit=1000')).json.count, 21);
});

test('data survives a restart; db.json has one record per line and no leftover temp file', async () => {
  const dataDir = await makeDataDir();
  const first = await start({ dataDir });
  assert.equal((await first.api('/trips', { method: 'POST', body: TRIP })).status, 201);
  assert.equal((await first.api('/fillups', { method: 'POST', body: { id: 'f-1', liters: 30, total: 180 } })).status, 201);
  await first.close();
  await first.close(); // idempotent

  const text = await fsp.readFile(path.join(dataDir, 'db.json'), 'utf8');
  const db = JSON.parse(text);
  assert.equal(db.version, 1);
  assert.deepEqual(db.trips.map((trip) => trip.id), [TRIP.id]);
  assert.deepEqual(db.fillups.map((fillup) => fillup.id), ['f-1']);
  assert.ok(text.split('\n').some((line) => line.trim().startsWith(`{"id":"${TRIP.id}"`)), 'one record per line');
  assert.equal(fs.existsSync(path.join(dataDir, 'db.json.tmp')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'config.json')), false, 'an explicit token does not create config.json');

  const second = await start({ dataDir });
  const trips = await second.api('/trips');
  assert.equal(trips.json.count, 1);
  assert.equal(trips.json.trips[0].distanceKm, TRIP.distanceKm);
  assert.equal((await second.api('/fillups')).json.fillups[0].pricePerLiter, 6);
  assert.equal((await second.api('/trips', { method: 'POST', body: TRIP })).status, 200, 'still the same id after a restart');
});

test('a corrupt db.json is kept as db.json.corrupt-<timestamp> and the server starts empty', async () => {
  const broken = [
    '{"version": 1, "trips": [',
    '{"version": 1, "trips": {}, "fillups": []}',
    '{"version": 2, "trips": [], "fillups": []}',
    '{"version": 1, "trips": [{"distanceKm": 5}], "fillups": []}',
    '[]',
    '',
  ];
  for (const content of broken) {
    const dataDir = await makeDataDir();
    await fsp.writeFile(path.join(dataDir, 'db.json'), content);
    const server = await start({ dataDir });
    assert.ok(
      server.lines.some((line) => line.includes('corrompido') && line.includes('db.json.corrupt-')),
      `${JSON.stringify(content)} → ${server.lines.join('\n')}`,
    );
    const backups = (await fsp.readdir(dataDir)).filter((name) => name.startsWith('db.json.corrupt-'));
    assert.equal(backups.length, 1);
    assert.match(backups[0], /^db\.json\.corrupt-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/);
    assert.equal(await fsp.readFile(path.join(dataDir, backups[0]), 'utf8'), content, 'the original content is kept');
    assert.equal((await server.api('/trips')).json.count, 0);
    assert.equal((await server.api('/trips', { method: 'POST', body: TRIP })).status, 201);
    assert.equal(JSON.parse(await fsp.readFile(path.join(dataDir, 'db.json'), 'utf8')).trips.length, 1);
    await server.close();
  }

  // A file saved by Notepad with a BOM is not corrupt.
  const dataDir = await makeDataDir();
  await fsp.writeFile(path.join(dataDir, 'db.json'), `﻿${JSON.stringify({ version: 1, trips: [{ ...TRIP, receivedAt: TRIP.endedAt }], fillups: [] })}`);
  const server = await start({ dataDir });
  assert.equal((await server.api('/trips')).json.count, 1);
  assert.ok(!server.lines.some((line) => line.includes('corrompido')));
  await server.close();

  // Trips saved before the car counters existed come back with those fields as null.
  const legacyDir = await makeDataDir();
  const { carDistanceStartKm, carDistanceEndKm, odometerStartKm, odometerEndKm, ...legacyTrip } = TRIP;
  await fsp.writeFile(path.join(legacyDir, 'db.json'), JSON.stringify({ version: 1, trips: [{ ...legacyTrip, receivedAt: TRIP.endedAt }], fillups: [] }));
  const legacy = await start({ dataDir: legacyDir });
  const [listed] = (await legacy.api('/trips')).json.trips; // the response is checked against the OpenAPI document
  assert.deepEqual(
    [listed.carDistanceStartKm, listed.carDistanceEndKm, listed.odometerStartKm, listed.odometerEndKm],
    [null, null, null, null],
  );
  assert.ok(!legacy.lines.some((line) => line.includes('corrompido')));
  await legacy.close();
});

test('the first run creates the token in config.json; later runs reuse it', async () => {
  const dataDir = await makeDataDir();
  const first = await start({ dataDir, token: null });
  assert.equal(first.tokenCreated, true);
  assert.match(first.token, /^[0-9a-f]{48}$/, 'crypto.randomBytes(24) in hex');
  const config = JSON.parse(await fsp.readFile(path.join(dataDir, 'config.json'), 'utf8'));
  assert.equal(config.token, first.token);
  assert.ok(Number.isFinite(Date.parse(config.createdAt)));
  assert.equal((await first.api('/trips')).status, 200);
  assert.equal((await first.api('/trips', { token: TOKEN })).status, 401);
  await first.close();

  const second = await start({ dataDir, token: null });
  assert.equal(second.tokenCreated, false);
  assert.equal(second.token, first.token);
  await second.close();

  const explicit = await start({ dataDir, token: 'outro-token-de-teste-123' });
  assert.equal((await explicit.api('/trips')).status, 200);
  assert.equal(JSON.parse(await fsp.readFile(path.join(dataDir, 'config.json'), 'utf8')).token, first.token, 'config.json untouched');
  await explicit.close();

  await fsp.writeFile(path.join(dataDir, 'config.json'), '{"token": "com espaço"}');
  const third = await start({ dataDir, token: null });
  assert.equal(third.tokenCreated, true);
  assert.notEqual(third.token, first.token);
  assert.ok(third.lines.some((line) => line.includes('config.json') && line.includes('token novo')), third.lines.join('\n'));
  assert.ok((await fsp.readdir(dataDir)).some((name) => name.startsWith('config.json.corrupt-')));

  await assert.rejects(startServer({ port: 0, host: '127.0.0.1', dataDir, token: 'tem espaço', log: () => {} }), /Token inválido/);
});

test('close() lets an in-flight request finish and its write reach the disk', async () => {
  const server = await start();
  const body = JSON.stringify({ id: 'durante-o-encerramento', liters: 42 });
  let closed = false;
  let closedBeforeBodyEnded = null;
  let closing;
  const response = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.port,
        method: 'POST',
        path: '/api/v1/fillups',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      },
    );
    req.on('error', reject);
    req.write(body.slice(0, 10)); // the request is in flight: the body is not complete yet
    setTimeout(() => {
      closing = server.close().then(() => {
        closed = true;
      });
      setTimeout(() => {
        closedBeforeBodyEnded = closed;
        req.end(body.slice(10));
      }, 100);
    }, 50);
  });
  assert.equal(closedBeforeBodyEnded, false, 'close() waits for the request in flight');
  assert.equal(response.status, 201);
  assert.equal(response.json.id, 'durante-o-encerramento');
  await closing;
  const db = JSON.parse(await fsp.readFile(path.join(server.dataDir, 'db.json'), 'utf8'));
  assert.deepEqual(db.fillups.map((fillup) => fillup.id), ['durante-o-encerramento']);
  await assert.rejects(fetch(`${server.url}/health`), 'no new connections after close()');
});

test('startServer reports a busy port with the listen error', async () => {
  const server = await start();
  await assert.rejects(
    startServer({ port: server.port, host: '127.0.0.1', dataDir: await makeDataDir(), token: TOKEN, log: () => {} }),
    { code: 'EADDRINUSE' },
  );
});

test('resolveConfig reads PORT, HOST, OBD_API_DATA and OBD_API_TOKEN', () => {
  assert.equal(REPO_ROOT, ROOT);
  assert.equal(DEFAULT_DATA_DIR, path.join(ROOT, 'server', 'data'));
  assert.equal(DEFAULT_PORT, 8787);
  assert.equal(DEFAULT_HOST, '0.0.0.0');
  assert.deepEqual(resolveConfig({}), { port: 8787, host: '0.0.0.0', dataDir: DEFAULT_DATA_DIR, token: null });
  assert.deepEqual(resolveConfig({ PORT: ' 9000 ', HOST: ' 127.0.0.1 ', OBD_API_DATA: 'dados/api', OBD_API_TOKEN: '  abc123XYZ-_.~+/=  ' }), {
    port: 9000,
    host: '127.0.0.1',
    dataDir: path.join(ROOT, 'dados', 'api'),
    token: 'abc123XYZ-_.~+/=',
  });
  const absolute = path.join(os.tmpdir(), 'obd-dados');
  assert.equal(resolveConfig({ OBD_API_DATA: absolute }).dataDir, absolute);
  assert.equal(resolveConfig({ PORT: '', HOST: '', OBD_API_TOKEN: '   ' }).port, 8787);
  assert.equal(resolveConfig({ OBD_API_TOKEN: '   ' }).token, null);
  assert.throws(() => resolveConfig({ PORT: '70000' }), /PORT/);
  assert.throws(() => resolveConfig({ PORT: 'oitenta' }), /PORT/);
  assert.throws(() => resolveConfig({ OBD_API_TOKEN: 'com espaço' }), /OBD_API_TOKEN inválido/);
  assert.equal(parsePort('0'), 0);
  assert.equal(parsePort('65536'), null);
  assert.equal(checkToken('ok-token'), null);
  assert.match(checkToken('tôken'), /sem espaços/);
  assert.match(checkToken(''), /vazio/);
});

test('parseIsoDate accepts ISO 8601 forms and rejects impossible dates', () => {
  assert.equal(parseIsoDate('2026-12-05T08:30:00-03:00'), Date.UTC(2026, 11, 5, 11, 30));
  assert.equal(parseIsoDate('2026-12-05T08:30:00.123Z'), Date.UTC(2026, 11, 5, 8, 30, 0, 123));
  assert.equal(parseIsoDate('2026-12-05T08:30:00.123456789z'), Date.UTC(2026, 11, 5, 8, 30, 0, 123));
  assert.equal(parseIsoDate('2026-12-05 08:30+0530'), Date.UTC(2026, 11, 5, 3, 0));
  assert.equal(parseIsoDate(' 2026-12-05T08:30Z '), Date.UTC(2026, 11, 5, 8, 30));
  assert.equal(parseIsoDate('2024-02-29T00:00:00Z'), Date.UTC(2024, 1, 29), 'leap day');
  assert.equal(parseIsoDate('2026-12-05'), new Date(2026, 11, 5).getTime(), 'date only = local midnight');
  assert.equal(parseIsoDate('2026-12-05T08:30'), new Date(2026, 11, 5, 8, 30).getTime(), 'no offset = local time');
  const bad = [
    '2026-02-30',
    '2025-02-29T00:00:00Z',
    '2026-13-01',
    '2026-00-10',
    '2026-12-05T24:00',
    '2026-12-05T08:60',
    '2026-12-05T08:30:61Z',
    '2026-12-05Z',
    '2026-12-05T08:30:00+25:00',
    '05/12/2026',
    '2026-12-5',
    '1969-12-31',
    '2026-12-05T08:30:00-03:00 extra',
    '',
    'ontem',
    42,
    null,
    undefined,
  ];
  for (const value of bad) assert.equal(parseIsoDate(value), null, String(value));
});

test('iniciar-api.bat is ASCII, uses CRLF, checks for node and runs server\\server.js from its folder', () => {
  const bytes = fs.readFileSync(path.join(ROOT, 'iniciar-api.bat'));
  assert.ok(bytes.every((byte) => byte < 128), 'ASCII only (console code pages differ)');
  const text = bytes.toString('latin1');
  if (process.platform === 'win32') assert.equal(/(^|[^\r])\n/.test(text), false, 'CRLF line endings');
  assert.match(text, /^@echo off\r?\n/);
  assert.match(text, /cd \/d "%~dp0"/);
  assert.match(text, /where node/i);
  assert.match(text, /https:\/\/nodejs\.org\//);
  assert.match(text, /\nnode server\\server\.js\r?\n/);
  assert.match(text, /\npause\r?\n/);
});
