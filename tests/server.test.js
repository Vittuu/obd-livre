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
  parsePublicUrl,
  checkToken,
  REPO_ROOT,
  DEFAULT_DATA_DIR,
  DEFAULT_PORT,
  DEFAULT_HOST,
  describeBusyPort,
  lanAddresses,
  isTailscaleAddress,
  newToken,
  nodeVersionProblem,
  MIN_NODE_MAJOR,
} from '../server/server.js';
import { ROUTES, parseIsoDate } from '../server/api.js';
import { createOpenApiDocument, API_VERSION, FUEL_CODES, TRIP_METHODS } from '../server/openapi.js';
import { IDLE_CLOSE_MS, LIVE_UPDATE_MS, READINGS_DIR, buildTrip, fileNameFor, LiveTrips } from '../server/readings.js';
import { TripComputer } from '../js/obd/fuel.js';
import { TripSampleBuilder, pidFromKey } from '../js/obd/trip-sample.js';

// The ready-made sentences carry dates in the server's time zone, so the expected strings only
// hold if the test declares the same zone the server runs in (TZ in docker-compose.yml, which
// defaults to America/Sao_Paulo); without it the suite passes in Brazil and fails in UTC. It sits
// after the imports because that is where it runs: in a module the imports are evaluated first.
process.env.TZ = 'America/Sao_Paulo';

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
  assert.deepEqual(health.json, { ok: true, service: 'obd-livre-api', version: '1.4.0' });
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
  // The address the server prints, opened in a browser, says the API is there (no token needed).
  for (const route of ['/', '/api/v1', '/api/v1/']) {
    const res = await rawRequest(server.port, { path: route });
    assert.equal(res.status, 200, route);
    const body = JSON.parse(res.text);
    assert.equal(body.service, 'obd-livre-api');
    assert.match(body.message, /Ajustes → Integração/);
    assert.match(res.headers['content-type'], /charset=utf-8/);
  }
  for (const route of ['/favicon.ico', '/api', '/api/v1/nada', '/api/v2/health', '/api/v1/trips/a/b']) {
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
  const putOne = await server.api('/trips/abc', { method: 'PUT', body: {} });
  assert.equal(putOne.status, 405);
  assert.equal(putOne.headers.get('allow'), 'GET, HEAD, DELETE, OPTIONS');
  const noToken = await server.api('/trips/abc', { token: null });
  assert.equal(noToken.status, 401, 'reading one trip needs the token, like the list');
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
  const { receivedAt, firstReceivedAt, ...stored } = created.json;
  assert.deepEqual(stored, TRIP);
  assert.ok(Math.abs(Date.parse(receivedAt) - Date.now()) < 60_000);
  assert.equal(firstReceivedAt, receivedAt, 'on a brand-new trip the two arrivals are the same instant');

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
    { ...minimal.json, receivedAt: undefined, firstReceivedAt: undefined },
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
      firstReceivedAt: undefined,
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

test('POST /trips merges like POST /fillups: only the fields sent change, null clears, defaults stay', async () => {
  const server = await start();
  const created = await server.api('/trips', { method: 'POST', body: TRIP });
  assert.equal(created.status, 201);

  // The correction pattern docs/BOT.md teaches: resend the same id with only what changed.
  const fixed = await server.api('/trips', { method: 'POST', body: { id: TRIP.id, distanceKm: 19.5 } });
  assert.equal(fixed.status, 200);
  assert.deepEqual(
    { ...fixed.json, receivedAt: undefined, firstReceivedAt: undefined },
    { ...TRIP, distanceKm: 19.5, receivedAt: undefined, firstReceivedAt: undefined },
  );
  assert.ok(Date.parse(fixed.json.receivedAt) >= Date.parse(TRIP.startedAt), 'receivedAt is always the moment of this version');
  assert.equal(fixed.json.firstReceivedAt, created.json.firstReceivedAt, 'a correction never moves the first arrival');

  // null clears an optional field; the vehicle merges field by field, and an empty one becomes null.
  const cleared = await server.api('/trips', { method: 'POST', body: { id: TRIP.id, maxSpeedKmh: null, cost: null, vehicle: { vin: null } } });
  assert.deepEqual([cleared.json.maxSpeedKmh, cleared.json.cost], [null, null]);
  assert.deepEqual(cleared.json.vehicle, { label: 'Meu carro', vin: null });
  assert.equal(cleared.json.fuelUsed, TRIP.fuelUsed, 'the rest is untouched');
  assert.equal((await server.api('/trips', { method: 'POST', body: { id: TRIP.id, vehicle: { label: null } } })).json.vehicle, null);

  // fuelUnit and correction have a default and are not nullable: null keeps what is stored.
  const kept = await server.api('/trips', { method: 'POST', body: { id: TRIP.id, fuelUnit: null, correction: null } });
  assert.deepEqual([kept.json.fuelUnit, kept.json.correction], ['L', 1]);
  const factor = await server.api('/trips', { method: 'POST', body: { id: TRIP.id, correction: 1.12 } });
  assert.equal(factor.json.correction, 1.12);
  assert.equal((await server.api('/trips', { method: 'POST', body: { id: TRIP.id, correction: null } })).json.correction, 1.12);

  // The unit follows the fuel when the request does not say it, and ethanolShare only lives in a flex tank.
  const gnv = await server.api('/trips', { method: 'POST', body: { id: TRIP.id, fuel: 'gnv' } });
  assert.deepEqual([gnv.json.fuel, gnv.json.fuelUnit, gnv.json.ethanolShare], ['gnv', 'm³', null]);
  const flex = await server.api('/trips', { method: 'POST', body: { id: TRIP.id, fuel: 'flex', ethanolShare: 0.8 } });
  assert.deepEqual([flex.json.fuelUnit, flex.json.ethanolShare], ['L', 0.8]);
  assert.equal((await server.api('/trips', { method: 'POST', body: { id: TRIP.id, idleFuelUsed: 0.3 } })).json.fuelUnit, 'L', 'kept as stored');

  // What a trip cannot live without: required only when it is created, and never cleared.
  for (const field of ['startedAt', 'endedAt', 'distanceKm']) {
    const res = await server.api('/trips', { method: 'POST', body: { id: TRIP.id, [field]: null } });
    assert.equal(res.status, 400, field);
    assert.equal(res.json.error.field, field);
    assert.match(res.json.error.message, /não pode ser apagado/);
  }
  // The merged record has to make sense, not only what this request sent.
  const back = await server.api('/trips', { method: 'POST', body: { id: TRIP.id, endedAt: '2026-12-05T07:00:00.000Z' } });
  assert.equal(back.status, 400);
  assert.match(back.json.error.message, /igual ou posterior a startedAt/);
  assert.equal((await server.api(`/trips/${TRIP.id}`)).json.endedAt, TRIP.endedAt, 'nothing was stored on error');

  // An id that does not exist yet still needs the required fields.
  const missing = await server.api('/trips', { method: 'POST', body: { id: 'nova-1', distanceKm: 10 } });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.error.field, 'startedAt');
  assert.equal((await server.api('/trips')).json.count, 1);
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
    body: '{"liters": 10, "fullTank": true}',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(curlLike.status, 201);
  assert.equal((await server.api('/fillups', { method: 'POST', body: '﻿{"liters": 11, "fullTank": false}' })).status, 201);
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
  const padding = 1024 * 1024 - JSON.stringify({ liters: 5, fullTank: true, note: '' }).length;
  const atLimit = await server.api('/fillups', { method: 'POST', body: JSON.stringify({ liters: 5, fullTank: true, note: ' '.repeat(padding) }) });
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
  const byTotal = await server.api('/fillups', { method: 'POST', body: { liters: 38.5, total: 245.06, fuel: 'Etanol', fullTank: true } });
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

  const both = await server.api('/fillups', { method: 'POST', body: { liters: 30, total: 180, pricePerLiter: 6.5, fullTank: true } });
  assert.equal(both.json.total, 180, 'with both, both are kept as sent (e.g. an app discount)');
  assert.equal(both.json.pricePerLiter, 6.5);

  const neither = await server.api('/fillups', { method: 'POST', body: { liters: 12.5, fuel: 'gnv', fullTank: true } });
  assert.equal(neither.json.total, null);
  assert.equal(neither.json.pricePerLiter, null);

  // Liters not noted: registered with liters null (the money still counts).
  const unknown = await server.api('/fillups', { method: 'POST', body: { liters: null, total: 200, fullTank: true } });
  assert.equal(unknown.status, 201);
  assert.deepEqual([unknown.json.liters, unknown.json.total, unknown.json.pricePerLiter], [null, 200, null]);

  // An explicit id makes the POST idempotent; an update changes only what it sends.
  const first = await server.api('/fillups', {
    method: 'POST',
    body: {
      id: 'abastecimento-1',
      date: '2026-12-05T18:20:00-03:00',
      liters: 38.5,
      total: 245.06,
      fullTank: false,
      odometerKm: 48210,
      station: ' Posto X ',
      note: 'texto livre',
    },
  });
  assert.equal(first.status, 201);
  assert.equal(first.json.date, '2026-12-05T21:20:00.000Z');
  assert.equal(first.json.station, 'Posto X');
  assert.equal(first.json.odometerKm, 48210);
  const again = await server.api('/fillups', { method: 'POST', body: { id: 'abastecimento-1', liters: 39 } });
  assert.equal(again.status, 200);
  const { receivedAt, ...corrected } = again.json;
  assert.deepEqual(corrected, {
    id: 'abastecimento-1',
    date: '2026-12-05T21:20:00.000Z',
    liters: 39,
    total: 245.06, // the amount paid stays…
    pricePerLiter: 6.284, // …and the price follows the corrected liters: 245.06 / 39
    fuel: null,
    fullTank: false, // a partial fill-up stays partial
    odometerKm: 48210,
    station: 'Posto X',
    note: 'texto livre',
  });
  const cleared = await server.api('/fillups', { method: 'POST', body: { id: 'abastecimento-1', note: null, total: 250 } });
  assert.deepEqual([cleared.json.note, cleared.json.total, cleared.json.pricePerLiter, cleared.json.station], [null, 250, 6.41, 'Posto X']);

  // The time decides which trips belong to each tank: a date alone is refused.
  const dateOnly = await server.api('/fillups', { method: 'POST', body: { id: 'so-data', date: '2026-12-05', liters: 5, fullTank: true } });
  assert.equal(dateOnly.status, 400);
  assert.equal(dateOnly.json.error.field, 'date');
  assert.match(dateOnly.json.error.message, /hora do abastecimento/);
  assert.equal((await server.api('/fillups')).json.count, 6);
});

test('POST /fillups validation', async () => {
  const server = await start();
  const cases = [
    [{}, 'liters', /^O campo liters é obrigatório\. Se os litros não foram anotados, envie "liters": null\.$/],
    [{ liters: 10 }, 'fullTank', /fullTank: true se encheu até a bomba desarmar, false se foi parcial/],
    [{ liters: 10, fullTank: null }, 'fullTank', /fullTank/],
    [{ liters: 10, fullTank: true, date: ' 2026-12-05 ' }, 'date', /hora do abastecimento/],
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
  assert.equal(limited.json.hasMore, true, 'there are 4 trips: the bot knows the list was cut');
  assert.equal((await server.api('/trips?limit=4')).json.hasMore, false);
  assert.equal((await server.api('/trips')).json.hasMore, false);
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
    await server.api('/fillups', { method: 'POST', body: { id: `fl-${index}`, date, liters: 10 + index, fullTank: true } });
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

test('GET /trips/{id} and GET /fillups/{id} read one record, 404 when there is none', async () => {
  const server = await start();
  assert.equal((await server.api('/trips', { method: 'POST', body: TRIP })).status, 201);
  const fillup = await server.api('/fillups', { method: 'POST', body: { id: 'abast-1', liters: 38.5, total: 245.06, fullTank: true } });
  assert.equal(fillup.status, 201);

  // The same record the POST answered, so the bot can confirm a correction without listing.
  const trip = await server.api(`/trips/${TRIP.id}`);
  assert.equal(trip.status, 200);
  assert.deepEqual(trip.json, (await server.api('/trips')).json.trips[0]);
  const read = await server.api('/fillups/abast-1');
  assert.equal(read.status, 200);
  assert.deepEqual(read.json, fillup.json);
  assert.equal((await server.api('/fillups/abast-1', { method: 'HEAD' })).status, 200);

  for (const [route, message] of [['/trips/nao-existe', /Viagem não encontrada/], ['/fillups/nao-existe', /Abastecimento não encontrado/]]) {
    const res = await server.api(route);
    assert.equal(res.status, 404, route);
    assert.equal(res.json.error.code, 'not_found');
    assert.match(res.json.error.message, message);
  }
  // An id with characters the records never have is just a 404, never a 500.
  assert.equal((await server.api('/trips/a%20b')).status, 404);
});

test('DELETE removes trips and fill-ups by id; unknown ids are 404', async () => {
  const server = await start();
  await server.api('/trips', { method: 'POST', body: TRIP });
  await server.api('/fillups', { method: 'POST', body: { id: 'f-apagar', liters: 20, fullTank: true } });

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
    { id: 'a', date: daysAgo(10), liters: 35, total: 210, fullTank: true, odometerKm: 10000 },
    { id: 'b', date: daysAgo(6), liters: 15, total: 93, fullTank: false },
    { id: 'c', date: daysAgo(2), liters: 25, total: 157, fullTank: true, odometerKm: 10400 },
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
  await server.api('/fillups', { method: 'POST', body: { liters: 40, fullTank: true } });
  assert.match((await server.api('/calibration')).json.reason, /Só há um abastecimento com tanque cheio/);
});

test('GET /briefing answers in one call what the bot would ask in four', async () => {
  const server = await start();
  const now = Date.now();
  const daysAgo = (days) => new Date(now - days * DAY_MS).toISOString();
  for (const body of [
    { id: 'b-a', date: daysAgo(10), liters: 35, total: 210, fuel: 'etanol', fullTank: true, odometerKm: 10000 },
    { id: 'b-b', date: daysAgo(2), liters: 40, pricePerLiter: 4.199, fuel: 'etanol', fullTank: true, odometerKm: 10400 },
  ]) {
    assert.equal((await server.api('/fillups', { method: 'POST', body })).status, 201);
  }
  for (const [days, distanceKm, fuelUsed, from, to] of [[9, 200, 17, 5000, 5200], [4, 190, 16, 5205, 5395]]) {
    const endedAt = daysAgo(days);
    const body = {
      id: `b-${days}`,
      startedAt: new Date(Date.parse(endedAt) - 2 * 60 * 60_000).toISOString(),
      endedAt,
      distanceKm,
      fuelUsed,
      fuel: 'etanol',
      carDistanceStartKm: from,
      carDistanceEndKm: to,
    };
    assert.equal((await server.api('/trips', { method: 'POST', body })).status, 201);
  }

  // A fixed window, so the briefing and the summary cover exactly the same period.
  const window = `from=${encodeURIComponent(daysAgo(30))}&to=${encodeURIComponent(new Date(now).toISOString())}`;
  const res = await server.api(`/briefing?${window}`);
  assert.equal(res.status, 200);
  const b = res.json;
  // The same numbers as the four calls it replaces, so there is one truth.
  assert.deepEqual(b.summary, (await server.api(`/summary?${window}`)).json);
  assert.deepEqual(b.calibration.suggestion, (await server.api('/calibration')).json);
  assert.equal(b.calibration.appliedAutomatically, true);
  assert.match(b.calibration.text, /O app aplica isso sozinho/);
  assert.deepEqual(b.lastFillup.fillup, (await server.api('/fillups/b-b')).json);
  assert.equal(b.unit, 'L');
  assert.equal(b.unitName, 'litros');
  assert.ok(Math.abs(Date.parse(b.generatedAt) - Date.now()) < 60_000);

  // The km of the route: the car's own counter, rounded to 1 decimal as docs/BOT.md asks.
  assert.equal(b.route.kmSource, 'car_counter');
  assert.equal(b.route.km, 395);
  assert.equal(b.route.trips, 2);
  assert.equal(b.route.kmWithoutApp, 5);
  assert.match(b.route.text, /^2 viagens entre .+: 395,0 km contados pelo próprio carro e 4 h com o carro ligado\./);
  assert.match(b.route.text, /rodou cerca de 5 km sem o app entre as viagens/);

  // Consumption: real figure, rounded, with the raw value beside it and a ready sentence.
  assert.equal(b.consumption.kmPerUnitLabel, 'km/L');
  assert.equal(b.consumption.realKmPerUnit, 10);
  assert.equal(b.consumption.realKmPerUnitExact, b.summary.real.kmPerUnit);
  assert.equal(b.consumption.tanksUsed, 1);
  assert.match(b.consumption.text, /^Consumo real: 10,0 km\/L/);
  assert.match(b.lastFillup.text, /^Último abastecimento registrado: 40,00 L de etanol em .+, R\$ 167,96 a R\$ 4,199 por litro, tanque cheio\.$/);
  assert.deepEqual(b.lastClosedTank.interval, b.summary.intervals.at(-1));
  assert.match(b.lastClosedTank.text, /^Último tanque fechado, de .+: 400,0 km com 40,00 L = 10,0 km\/L, R\$ 0,42 por km\.$/);

  // Whether the phone sent everything: the reasoning docs/BOT.md used to describe by hand.
  assert.equal(b.dataCompleteness.tripsInPeriod, 2);
  assert.equal(b.dataCompleteness.lastTripEndedAt, daysAgo(4));
  assert.equal(b.dataCompleteness.mayBeMissingTrips, false, 'the phone was heard from after the window ended');
  assert.equal(b.dataCompleteness.minutesSinceLastTripReceived, 0);
  assert.match(b.dataCompleteness.text, /tudo o que ele mandou dessa janela já chegou/);
  assert.deepEqual(b.warnings, b.summary.warnings, 'nothing to add here');

  // A window of a route already closed, with no trip of its own: it says what to do, never a km.
  const quiet = await server.api(`/briefing?from=${encodeURIComponent(daysAgo(7))}&to=${encodeURIComponent(daysAgo(6))}`);
  assert.equal(quiet.json.route.km, null);
  assert.equal(quiet.json.route.kmSource, null);
  assert.equal(quiet.json.route.trips, 0);
  assert.match(quiet.json.route.text, /^Nenhuma viagem terminou entre .+: não há km para lançar\./);
  assert.match(quiet.json.route.text, /nunca invente km/i);
  assert.equal(quiet.json.dataCompleteness.mayBeMissingTrips, false);
  assert.equal(quiet.json.consumption.realKmPerUnit, null);
  assert.match(quiet.json.consumption.text, /^Ainda não há consumo real nessa janela/);

  // An empty server explains itself instead of answering with holes.
  const fresh = await start();
  const empty = await fresh.api('/briefing');
  assert.equal(empty.status, 200);
  assert.deepEqual([empty.json.lastFillup, empty.json.lastClosedTank], [null, null]);
  assert.equal(empty.json.calibration.suggestion.suggestedCorrection, null);
  assert.match(empty.json.dataCompleteness.text, /^O servidor ainda não recebeu nenhuma viagem do celular\./);
  assert.equal(empty.json.dataCompleteness.mayBeMissingTrips, true);
  assert.ok(empty.json.warnings.includes(empty.json.dataCompleteness.text), 'the bot reads the warnings');

  // Same period rules (and messages) as /summary.
  for (const query of ['from=ontem', `from=${encodeURIComponent(new Date(now + DAY_MS).toISOString())}`]) {
    const bad = await server.api(`/briefing?${query}`);
    assert.equal(bad.status, 400, query);
    assert.equal(bad.json.error.code, 'validation_error');
  }
});

// Issue #7: the phone was offline at the end of the window and, right after it closed, the bot
// corrected an old trip the way docs/BOT.md teaches (same id, one field). The correction rewrites that
// trip's receivedAt; if that counted as a delivery, mayBeMissingTrips would turn false while the
// readings the phone holds without network (the last ~10 minutes) can still arrive.
test('GET /briefing: a correction after the window does not clear the warning of readings still on the way', async () => {
  const now = Date.now();
  const daysAgo = (days) => new Date(now - days * DAY_MS).toISOString();
  // Two trips the phone delivered when they ended, before the window. One of them was stored by a
  // version that did not know firstReceivedAt: the server fills it from receivedAt on load.
  const stored = (id, days, extra = {}) => ({
    ...TRIP,
    id,
    startedAt: daysAgo(days),
    endedAt: daysAgo(days),
    distanceKm: 20,
    receivedAt: daysAgo(days),
    ...extra,
  });
  const dataDir = await makeDataDir();
  await fsp.writeFile(
    path.join(dataDir, 'db.json'),
    JSON.stringify({
      version: 1,
      trips: [stored('viagem-nova', 3, { firstReceivedAt: daysAgo(3) }), stored('viagem-antiga', 5)],
      fillups: [],
    }),
  );
  const server = await start({ dataDir });

  // The window is a route that ended 5 minutes ago: no trip of its own, and nothing arrived after it.
  const route = `from=${encodeURIComponent(daysAgo(1))}&to=${encodeURIComponent(new Date(now - 5 * 60_000).toISOString())}`;
  const before = await server.api(`/briefing?${route}`);
  assert.equal(before.status, 200);
  assert.equal(before.json.dataCompleteness.mayBeMissingTrips, true);
  assert.equal(before.json.dataCompleteness.lastTripReceivedAt, daysAgo(3));

  // The bot corrects both old trips now, resending one field each. A client cannot forge the arrival
  // either: firstReceivedAt in the body is an unknown field, and is ignored like any other.
  for (const id of ['viagem-nova', 'viagem-antiga']) {
    const fixed = await server.api('/trips', { method: 'POST', body: { id, distanceKm: 21, firstReceivedAt: new Date(now).toISOString() } });
    assert.equal(fixed.status, 200, id);
    assert.ok(Math.abs(Date.parse(fixed.json.receivedAt) - now) < 60_000, `${id}: receivedAt is this version`);
  }
  assert.equal((await server.api('/trips/viagem-nova')).json.firstReceivedAt, daysAgo(3));
  assert.equal((await server.api('/trips/viagem-antiga')).json.firstReceivedAt, daysAgo(5), 'filled in from the receivedAt it had');

  // Same answer as before the correction: the warning survives, and the sentence still talks about
  // the phone's last delivery, not about the bot's last write.
  const after = await server.api(`/briefing?${route}`);
  assert.equal(after.json.dataCompleteness.mayBeMissingTrips, true, 'a write by the bot is not a delivery by the phone');
  assert.equal(after.json.dataCompleteness.lastTripReceivedAt, daysAgo(3));
  assert.equal(after.json.dataCompleteness.minutesSinceLastTripReceived, 3 * 24 * 60);
  assert.match(after.json.dataCompleteness.text, /O celular enviou leituras pela última vez há 3 dias\./);
  assert.match(after.json.dataCompleteness.text, /Tailscale/);
  assert.ok(after.json.warnings.includes(after.json.dataCompleteness.text), 'the bot still reads it in the warnings');

  // And a trip that really arrives after the window still closes it, as it always did.
  const late = await server.api('/trips', { method: 'POST', body: { ...TRIP, id: 'viagem-atrasada', startedAt: daysAgo(2), endedAt: daysAgo(2) } });
  assert.equal(late.status, 201);
  const synced = await server.api(`/briefing?${route}`);
  assert.equal(synced.json.dataCompleteness.mayBeMissingTrips, false);
  assert.match(synced.json.dataCompleteness.text, /tudo o que ele mandou dessa janela já chegou/);
  await server.close();
});

test('GET /vehicle-settings derives the app settings from the fill-ups, with a version that only changes with them', async () => {
  const server = await start();
  const empty = await server.api('/vehicle-settings');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json.vehicle, { fuel: null, ethanolShare: null, pricePerUnit: null, correction: null });
  assert.equal(empty.json.correctionUnit, null);
  assert.equal(empty.json.basedOn.fillupsInTank, 0);
  assert.match(empty.json.reasons.fuel, /^Ainda não há abastecimentos registrados/);
  assert.match(empty.json.version, /^[0-9a-f]{12}$/);

  // One full tank of ethanol: the fuel and the price come out of it, with no new field to fill in.
  await server.api('/fillups', { method: 'POST', body: { id: 'v-1', date: '2026-12-01T18:00:00-03:00', liters: 35, pricePerLiter: 4.199, fuel: 'etanol', fullTank: true } });
  const ethanol = await server.api('/vehicle-settings');
  assert.deepEqual(ethanol.json.vehicle, { fuel: 'etanol', ethanolShare: null, pricePerUnit: 4.199, correction: null });
  assert.equal(ethanol.json.basedOn.lastFillupId, 'v-1');
  assert.equal(ethanol.json.basedOn.tankFromDate, '2026-12-01T21:00:00.000Z');
  assert.match(ethanol.json.reasons.fuel, /^Etanol: é o único combustível abastecido desde o último tanque cheio \(1 abastecimento\)\.$/);
  assert.match(ethanol.json.reasons.pricePerUnit, /^R\$ 4,199 por litro, do abastecimento de 01\/12\/2026 18:00\.$/);
  assert.notEqual(ethanol.json.version, empty.json.version);

  // Reading it again changes nothing: the app does nothing while the version is the same.
  assert.equal((await server.api('/vehicle-settings')).json.version, ethanol.json.version);

  // Gasoline on top of the ethanol: the tank becomes a flex mix, with its share by volume.
  await server.api('/fillups', { method: 'POST', body: { id: 'v-2', date: '2026-12-04T12:00:00-03:00', liters: 15, pricePerLiter: 6.29, fuel: 'gasolina_c', fullTank: false } });
  const mix = await server.api('/vehicle-settings');
  assert.equal(mix.json.vehicle.fuel, 'flex');
  assert.equal(mix.json.vehicle.ethanolShare, 0.7, '35 L de etanol em 50 L');
  assert.equal(mix.json.vehicle.pricePerUnit, 6.29, 'the price of the most recent one');
  assert.match(mix.json.reasons.ethanolShare, /^70% de etanol hidratado no tanque, por volume \(35,00 L de etanol \+ 15,00 L de gasolina comum\/aditivada\); com a gasolina C já sendo E30, isso dá 79% de etanol no total\.$/);
  assert.notEqual(mix.json.version, ethanol.json.version);

  // A fill-up with the same values keeps the version: between fill-ups the app stays quiet.
  await server.api('/fillups', { method: 'POST', body: { id: 'v-2', note: 'posto da esquina' } });
  assert.equal((await server.api('/vehicle-settings')).json.version, mix.json.version);

  // GNV is sold per m³: it takes over the fuel and says the unit of the factor.
  await server.api('/fillups', { method: 'POST', body: { id: 'v-3', date: '2026-12-05T09:00:00-03:00', liters: 12, pricePerLiter: 4.99, fuel: 'gnv', fullTank: true } });
  const gnv = await server.api('/vehicle-settings');
  assert.deepEqual(gnv.json.vehicle, { fuel: 'gnv', ethanolShare: null, pricePerUnit: 4.99, correction: null });
  assert.match(gnv.json.reasons.pricePerUnit, /por m³/);
  assert.match(gnv.json.reasons.fuel, /^GNV: o abastecimento mais recente do tanque atual \(05\/12\/2026 09:00\) foi de GNV, medido em m³\.$/);

  // Without a full tank there is no way to know the mix: it says so instead of guessing.
  const partial = await start();
  await partial.api('/fillups', { method: 'POST', body: { id: 'p-1', liters: 20, pricePerLiter: 6.09, fuel: 'gasolina_c', fullTank: false } });
  const guess = await partial.api('/vehicle-settings');
  assert.equal(guess.json.vehicle.fuel, 'gasolina_c');
  assert.ok(guess.json.warnings.some((w) => /Nenhum abastecimento foi registrado como tanque cheio/.test(w)));

  // With two full tanks and trips between them, the calibration factor comes too.
  const full = await start();
  const now = Date.now();
  const daysAgo = (days) => new Date(now - days * DAY_MS).toISOString();
  await full.api('/fillups', { method: 'POST', body: { id: 'c-1', date: daysAgo(8), liters: 30, pricePerLiter: 4.1, fuel: 'etanol', fullTank: true } });
  await full.api('/trips', { method: 'POST', body: { id: 'c-t', startedAt: daysAgo(5), endedAt: daysAgo(5), distanceKm: 300, fuelUsed: 27, fuel: 'etanol' } });
  await full.api('/fillups', { method: 'POST', body: { id: 'c-2', date: daysAgo(1), liters: 30, pricePerLiter: 4.2, fuel: 'etanol', fullTank: true } });
  const calibrated = await full.api('/vehicle-settings');
  assert.equal(calibrated.json.vehicle.correction, (await full.api('/calibration')).json.suggestedCorrection);
  assert.equal(calibrated.json.correctionUnit, 'L');
  assert.match(calibrated.json.reasons.correction, /^Fator 1,111: litros da bomba ÷ o que o app estimou, em 1 intervalo entre tanques cheios \(o app vinha usando 1,000\)\.$/);

  // A factor the app would refuse is not published, and the warning explains why.
  await full.api('/trips', { method: 'POST', body: { id: 'c-t', fuelUsed: 5 } });
  const wild = await full.api('/vehicle-settings');
  assert.equal(wild.json.vehicle.correction, null);
  assert.equal(wild.json.correctionUnit, 'L');
  assert.match(wild.json.reasons.correction, /fora da faixa aceita pelo app \(0,5 a 2\)/);
  assert.ok(wild.json.warnings.some((w) => /fora da faixa que o app aceita/.test(w)));
});

// ---------------------------------------------------------------------------------------------
// Storage, configuration and launcher

test('writes are serialized: concurrent requests lose nothing and duplicate nothing', async () => {
  const server = await start();
  const results = await Promise.all([
    ...Array.from({ length: 20 }, (_, index) => server.api('/trips', { method: 'POST', body: { ...TRIP, id: `par-${index}` } })),
    ...Array.from({ length: 5 }, () => server.api('/trips', { method: 'POST', body: { ...TRIP, id: 'mesmo-id' } })),
    ...Array.from({ length: 5 }, (_, index) => server.api('/fillups', { method: 'POST', body: { liters: 10 + index, fullTank: true } })),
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
  assert.equal((await first.api('/fillups', { method: 'POST', body: { id: 'f-1', liters: 30, total: 180, fullTank: true } })).status, 201);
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

test('a damaged db.json stops the server with instructions and is left untouched; an empty one starts empty', async () => {
  const broken = [
    ['{"version": 1, "trips": [', /não é um JSON válido/],
    ['{"version": 1, "trips": {}, "fillups": []}', /lista "trips" é inválida/],
    ['{"version": 2, "trips": [], "fillups": []}', /versão 2 desconhecida/],
    ['{"version": 1, "trips": [{"distanceKm": 5}], "fillups": []}', /registro sem "id"/],
    ['{"version": 1, "trips": [], "fillups": [{"liters": 5}]}', /lista "fillups"/],
    ['[]', /não é um objeto/],
  ];
  for (const [content, problem] of broken) {
    const dataDir = await makeDataDir();
    const file = path.join(dataDir, 'db.json');
    await fsp.writeFile(file, content);
    await assert.rejects(startServer({ port: 0, host: '127.0.0.1', dataDir, token: TOKEN, log: () => {} }), (err) => {
      assert.equal(err.name, 'CorruptDatabaseError', content);
      assert.match(err.message, problem, content);
      assert.match(err.message, /O servidor não foi iniciado, para não perder nada/);
      assert.match(err.message, /não há cópia de segurança/);
      assert.match(err.message, /renomeie o db\.json para db\.json\.velho/);
      return true;
    });
    assert.equal(await fsp.readFile(file, 'utf8'), content, 'the file is left as it was');
    assert.deepEqual(await fsp.readdir(dataDir), ['db.json'], 'nothing else is written');
  }
  // With a daily copy next to it, the message points to the most recent one.
  const withCopies = await makeDataDir();
  await fsp.writeFile(path.join(withCopies, 'db.json'), '{"trips": [');
  await fsp.writeFile(path.join(withCopies, 'db.json.bak-2026-12-01'), '{}');
  await fsp.writeFile(path.join(withCopies, 'db.json.bak-2026-12-04'), '{}');
  await assert.rejects(startServer({ port: 0, host: '127.0.0.1', dataDir: withCopies, token: TOKEN, log: () => {} }), /cópia de segurança mais recente \(db\.json\.bak-2026-12-04/);

  // An empty file has nothing to lose: the server starts with no data.
  const emptyDir = await makeDataDir();
  await fsp.writeFile(path.join(emptyDir, 'db.json'), '  \n');
  const empty = await start({ dataDir: emptyDir });
  assert.equal((await empty.api('/trips')).json.count, 0);
  assert.equal((await empty.api('/trips', { method: 'POST', body: TRIP })).status, 201);
  await empty.close();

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

test('before the first write of the day, db.json is copied to db.json.bak-<date>; 7 copies are kept', async () => {
  const dataDir = await makeDataDir();
  const day = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const original = JSON.stringify({ version: 1, trips: [], fillups: [{ id: 'f-antigo', date: '2026-11-01T12:00:00.000Z', liters: 30 }] });
  await fsp.writeFile(path.join(dataDir, 'db.json'), original);
  for (let d = 1; d <= 8; d++) await fsp.writeFile(path.join(dataDir, `db.json.bak-2026-11-0${d}`), '{}');
  const server = await start({ dataDir });
  assert.equal((await server.api('/fillups', { method: 'POST', body: { id: 'f-novo', liters: 20, fullTank: true } })).status, 201);
  assert.equal((await server.api('/fillups', { method: 'POST', body: { id: 'f-outro', liters: 25, fullTank: false } })).status, 201);
  await server.close();
  const copies = (await fsp.readdir(dataDir)).filter((name) => name.startsWith('db.json.bak-')).sort();
  const today = `db.json.bak-${day(new Date())}`;
  assert.equal(copies.length, 7, copies.join(', '));
  assert.ok(copies.includes(today), copies.join(', '));
  assert.ok(!copies.includes('db.json.bak-2026-11-01') && !copies.includes('db.json.bak-2026-11-02'), 'the oldest copies go');
  assert.equal(await fsp.readFile(path.join(dataDir, today), 'utf8'), original, 'the copy holds the data from before the first write of the day');
  // The first run of a data folder (no db.json yet) has nothing to copy.
  const fresh = await start();
  assert.equal((await fresh.api('/trips', { method: 'POST', body: TRIP })).status, 201);
  await fresh.close();
  assert.deepEqual((await fsp.readdir(fresh.dataDir)).filter((name) => name.startsWith('db.json.bak-')), []);
});

test('the first run creates the token in config.json; later runs reuse it', async () => {
  const dataDir = await makeDataDir();
  const first = await start({ dataDir, token: null });
  assert.equal(first.tokenCreated, true);
  // Easy to type on a phone: five groups of four, lowercase, no look-alike characters (0/o, 1/l/i).
  assert.match(first.token, /^[2-9a-hjkmnp-z]{4}(-[2-9a-hjkmnp-z]{4}){4}$/);
  assert.equal(checkToken(first.token), null);
  const many = new Set(Array.from({ length: 200 }, () => newToken()));
  assert.equal(many.size, 200, 'no repeats');
  for (const token of many) assert.doesNotMatch(token, /[01ilo]/);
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
  const body = JSON.stringify({ id: 'durante-o-encerramento', liters: 42, fullTank: true });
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
    // close() only once the server has the request in hand (its own 'request' listener ran first, so
    // the request already counts as in flight). Waiting a fixed 50 ms instead failed under load: the
    // headers had not been parsed yet, so there was no request in flight to wait for and close() cut
    // the connection — a different scenario from the one this test is about.
    server.server.once('request', () => {
      closing = server.close().then(() => {
        closed = true;
      });
      // Give close() 100 ms to (wrongly) finish while the body is still incomplete. A slow machine
      // can only make this window shorter in effect, never turn a correct close() into a failure.
      setTimeout(() => {
        closedBeforeBodyEnded = closed;
        req.end(body.slice(10));
      }, 100);
    });
    req.write(body.slice(0, 10)); // the request is in flight: the body is not complete yet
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

test('a busy port is explained: another window of this API, or another program and how to pick a new port', async () => {
  // The real probe: this API answers on its port, a plain HTTP server does not.
  const api = await start();
  assert.match(await describeBusyPort(api.port), /já está aberta em outra janela, na porta \d+/);
  const other = http.createServer((req, res) => res.end('outro programa'));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  try {
    const message = await describeBusyPort(other.address().port);
    assert.match(message, /^Outro programa deste computador já usa a porta \d+\./);
    assert.ok(message.includes(`rem set "PORT=${DEFAULT_PORT}"`), 'quotes the line of iniciar-api.bat to change');
    assert.ok(message.includes('set "PORT=8650"'));
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
  // Nothing listening at all (the probe fails): the other-program text, never a crash.
  assert.match(await describeBusyPort(8650, { probe: async () => false }), /set "PORT=8651"/);
  // The .bat really has the line the message quotes.
  assert.ok(fs.readFileSync(path.join(ROOT, 'iniciar-api.bat'), 'latin1').includes(`rem set "PORT=${DEFAULT_PORT}"`));
});

test('the startup banner lists the addresses with their network names, Wi-Fi first and Tailscale last', () => {
  const interfaces = {
    Tailscale: [{ family: 'IPv4', address: '100.98.76.13', internal: false }],
    'vEthernet (WSL)': [{ family: 'IPv4', address: '172.18.176.1', internal: false }],
    'Wi-Fi': [
      { family: 'IPv6', address: 'fe80::1', internal: false },
      { family: 'IPv4', address: '192.168.0.113', internal: false },
    ],
    'Loopback Pseudo-Interface 1': [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    'Radmin VPN': [{ family: 4, address: '26.158.80.82', internal: false }],
  };
  assert.deepEqual(lanAddresses(interfaces), [
    { address: '192.168.0.113', name: 'Wi-Fi' },
    { address: '172.18.176.1', name: 'vEthernet (WSL)' },
    { address: '26.158.80.82', name: 'Radmin VPN' },
    { address: '100.98.76.13', name: 'Tailscale' },
  ]);
  assert.equal(isTailscaleAddress('100.64.0.1'), true);
  assert.equal(isTailscaleAddress('100.127.255.254'), true);
  assert.equal(isTailscaleAddress('100.128.0.1'), false);
  assert.equal(isTailscaleAddress('100.63.0.1'), false);
  assert.equal(isTailscaleAddress('192.168.0.100'), false);
});

test('an old Node.js is refused at startup with a Portuguese message, and package.json says which', () => {
  assert.equal(nodeVersionProblem(process.versions.node), null, 'the Node running these tests is new enough');
  assert.equal(nodeVersionProblem(`${MIN_NODE_MAJOR}.0.0`), null);
  assert.match(nodeVersionProblem('20.11.1'), /precisa do Node\.js 22 ou mais novo, e este computador tem o 20\.11\.1\. Instale a versão LTS/);
  assert.match(nodeVersionProblem('18.20.0'), /nodejs\.org/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.engines?.node, `>=${MIN_NODE_MAJOR}`);
});

test('resolveConfig reads PORT, HOST, OBD_API_DATA and OBD_API_TOKEN', () => {
  assert.equal(REPO_ROOT, ROOT);
  assert.equal(DEFAULT_DATA_DIR, path.join(ROOT, 'server', 'data'));
  assert.equal(DEFAULT_PORT, 8642);
  assert.equal(DEFAULT_HOST, '0.0.0.0');
  assert.deepEqual(resolveConfig({}), { port: 8642, host: '0.0.0.0', dataDir: DEFAULT_DATA_DIR, token: null, publicUrl: null });
  assert.deepEqual(resolveConfig({ PORT: ' 9000 ', HOST: ' 127.0.0.1 ', OBD_API_DATA: 'dados/api', OBD_API_TOKEN: '  abc123XYZ-_.~+/=  ' }), {
    port: 9000,
    host: '127.0.0.1',
    dataDir: path.join(ROOT, 'dados', 'api'),
    token: 'abc123XYZ-_.~+/=',
    publicUrl: null,
  });
  assert.equal(resolveConfig({ OBD_API_PUBLIC_URL: ' https://servidor.exemplo.ts.net:8642/ ' }).publicUrl, 'https://servidor.exemplo.ts.net:8642');
  assert.throws(() => resolveConfig({ OBD_API_PUBLIC_URL: 'servidor:8642' }), /OBD_API_PUBLIC_URL inválido/);
  const absolute = path.join(os.tmpdir(), 'obd-dados');
  assert.equal(resolveConfig({ OBD_API_DATA: absolute }).dataDir, absolute);
  assert.equal(resolveConfig({ PORT: '', HOST: '', OBD_API_TOKEN: '   ' }).port, 8642);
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

test('parsePublicUrl keeps only the server address and refuses anything else', () => {
  assert.equal(parsePublicUrl(undefined), null);
  assert.equal(parsePublicUrl('   '), null);
  assert.equal(parsePublicUrl('https://servidor.exemplo.ts.net:8642'), 'https://servidor.exemplo.ts.net:8642');
  assert.equal(parsePublicUrl('https://servidor.exemplo.ts.net:8642/api/v1/'), 'https://servidor.exemplo.ts.net:8642', 'drops /api/v1');
  assert.equal(parsePublicUrl('HTTPS://Servidor.Exemplo.ts.net:443/'), 'https://servidor.exemplo.ts.net', 'normalized origin');
  assert.equal(parsePublicUrl('http://100.75.1.2:8642'), 'http://100.75.1.2:8642');
  assert.equal(parsePublicUrl('https://exemplo.com/obd/api/v1'), 'https://exemplo.com/obd', 'keeps a path prefix');
  for (const bad of ['servidor.exemplo.ts.net:8642', 'ftp://exemplo.com', 'https://user:senha@exemplo.com', 'https://exemplo.com/?a=1', 'https://exemplo.com/#x', 'não é url']) {
    assert.throws(() => parsePublicUrl(bad), /OBD_API_PUBLIC_URL inválido: .*https:\/\/servidor\.exemplo\.ts\.net:8642/, bad);
  }
});

test('the ready banner shows only OBD_API_PUBLIC_URL when it is set', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'obd-banner-'));
  const script = path.join(ROOT, 'server', 'server.js');
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, PORT: '0', HOST: '0.0.0.0', OBD_API_DATA: dir, OBD_API_TOKEN: TOKEN, OBD_API_PUBLIC_URL: 'https://servidor.exemplo.ts.net:8642/' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no banner in 10 s:\n${out}`)), 10_000);
      child.stdout.on('data', (chunk) => {
        out += chunk;
        if (/Token: .*\n/.test(out)) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on('data', (chunk) => (out += chunk));
      child.once('exit', (code) => reject(new Error(`exited with ${code}:\n${out}`)));
    });
  } finally {
    child.kill();
    await fsp.rm(dir, { recursive: true, force: true });
  }
  assert.match(out, /Endereço do app: {3}https:\/\/servidor\.exemplo\.ts\.net:8642 {2}\(Ajustes → Integração\)/);
  assert.match(out, /Endereço do bot: {3}https:\/\/servidor\.exemplo\.ts\.net:8642\/api\/v1\n/);
  assert.match(out, /Especificação: {5}https:\/\/servidor\.exemplo\.ts\.net:8642\/api\/v1\/openapi\.json/);
  assert.doesNotMatch(out, /Na rede local|Neste computador|192\.168/, 'no local addresses behind a proxy');
  assert.doesNotMatch(out, /Ctrl\+C|janela/, 'in a container Ctrl+C only stops "docker logs"');
  assert.doesNotMatch(out, new RegExp(TOKEN), 'the token is never printed');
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

// ---------------------------------------------------------------------------------------------
// Live readings: POST/GET /trips/{tripId}/readings and the trips the server builds from them

/**
 * Clock driven by the test: `advance(ms)` moves time and runs the timers that came due, in order.
 * Nothing waits for the real clock, and a busy machine cannot change which timer fires first.
 */
function manualClock(start = Date.parse('2026-12-05T08:00:00.000Z')) {
  let now = start;
  let seq = 0;
  const timers = new Set();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const timer = { at: now + Math.max(1, Number(ms) || 0), seq: seq++, fn };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) {
      timers.delete(timer);
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
        if (!due) break;
        timers.delete(due);
        now = Math.max(now, due.at);
        due.fn();
      }
      now = until;
    },
    get pending() {
      return timers.size;
    },
  };
}

const DRIVE_START = Date.parse('2026-12-05T08:00:00.000Z');
const LIVE_CONFIG = Object.freeze({ fuel: 'gasolina_c', displacementL: 1.6, ve: 0.85, correction: 1.05, pricePerUnit: 6.29, method: 'auto' });

/** One reading per second: steady speed, MAF, rpm, IAT, battery, the car's km counter and odometer. */
function driveSamples({ from = DRIVE_START, seconds, speed = 60, counterStart = 12034 }) {
  const samples = [];
  for (let i = 0; i < seconds; i++) {
    const km = (speed * i) / 3600;
    samples.push({
      t: from + i * 1000,
      v: { '0D': speed + (i % 7 === 0 ? 5 : 0), '0C': 2100, 10: 11.5, '0F': 27, 1001: 13.9, 31: counterStart + Math.floor(km), A6: 48000 + Math.floor(km) },
    });
  }
  return samples;
}

/** What the app shows for the same readings: TripSampleBuilder + TripComputer fed in order of t. */
function appFigures(samples, config = LIVE_CONFIG) {
  const computer = new TripComputer(config);
  const builder = new TripSampleBuilder();
  for (const { t, v } of [...samples].sort((a, b) => a.t - b.t)) {
    const values = new Map(Object.entries(v).map(([key, value]) => [pidFromKey(key), value]));
    computer.update(builder.push(t, values, { flex: config.fuel === 'flex' }));
  }
  const r = (x, n) => Math.round(x * 10 ** n) / 10 ** n;
  return { distanceKm: r(computer.state.distanceKm, 3), fuelUsed: r(computer.state.fuelUsed, 3), state: computer.state };
}

function batch(seq, samples, extra = {}) {
  return {
    seq,
    startedAt: new Date(DRIVE_START).toISOString(),
    final: false,
    vehicle: { label: 'Meu carro', vin: '9ZZTESTE0XX000001' },
    config: LIVE_CONFIG,
    appVersion: '0.4.0',
    samples,
    ...extra,
  };
}

const readingsFile = (server, id) => path.join(server.dataDir, READINGS_DIR, `${fileNameFor(id)}.ndjson`);
const closedFile = (server, id) => path.join(server.dataDir, READINGS_DIR, `${fileNameFor(id)}.closed`);
const fileLines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);

test('POST /readings stores a batch on disk before answering; the same seq again changes nothing', async () => {
  const server = await start({ clock: manualClock() });
  const id = 'drive-0001';
  const samples = driveSamples({ seconds: 20 });
  const first = await server.api(`/trips/${id}/readings`, { method: 'POST', body: batch(0, samples) });
  assert.equal(first.status, 200);
  assert.deepEqual(first.json, { ok: true, tripId: id, seq: 0, duplicate: false, stored: 20 });
  const lines = fileLines(readingsFile(server, id));
  assert.equal(lines.length, 1);
  const stored = JSON.parse(lines[0]);
  assert.equal(stored.seq, 0);
  assert.equal(stored.receivedAt, new Date(DRIVE_START).toISOString());
  assert.deepEqual(stored.samples, samples);
  assert.deepEqual(stored.config, LIVE_CONFIG);

  const again = await server.api(`/trips/${id}/readings`, { method: 'POST', body: batch(0, samples.slice(0, 3)) });
  assert.equal(again.status, 200);
  assert.deepEqual(again.json, { ok: true, tripId: id, seq: 0, duplicate: true, stored: 20 });
  assert.equal(fileLines(readingsFile(server, id)).length, 1, 'nothing written again');
  const read = await server.api(`/trips/${id}/readings`);
  assert.equal(read.json.samples.length, 20);
});

test('concurrent batches of one trip are all stored once, even the same seq sent twice at the same time', async () => {
  const server = await start({ clock: manualClock() });
  const samples = driveSamples({ seconds: 100 });
  const sends = [];
  for (let seq = 0; seq < 10; seq++) {
    const body = batch(seq, samples.slice(seq * 10, seq * 10 + 10));
    sends.push(server.api('/trips/paralela-1/readings', { method: 'POST', body }));
    sends.push(server.api('/trips/paralela-1/readings', { method: 'POST', body }));
  }
  const answers = await Promise.all(sends);
  assert.ok(answers.every((res) => res.status === 200));
  assert.equal(answers.filter((res) => res.json.duplicate).length, 10);
  assert.equal(fileLines(readingsFile(server, 'paralela-1')).length, 10);
  assert.deepEqual((await server.api('/trips/paralela-1/readings')).json.samples, samples);
});

test('POST /readings refuses an invalid batch whole, with the field and a message in Portuguese', async () => {
  const server = await start({ clock: manualClock() });
  const good = driveSamples({ seconds: 2 });
  const cases = [
    [{ ...batch(0, good), seq: undefined }, 'seq'],
    [batch(-1, good), 'seq'],
    [batch(1.5, good), 'seq'],
    [batch('3', good), 'seq'],
    [{ ...batch(0, good), startedAt: undefined }, 'startedAt'],
    [{ ...batch(0, good), startedAt: 'ontem' }, 'startedAt'],
    [{ ...batch(0, good), final: 'sim' }, 'final'],
    [{ ...batch(0, good), samples: undefined }, 'samples'],
    [batch(0, [...good, { t: '1765000000000', v: {} }]), 'samples[2].t'],
    [batch(0, [{ t: -5, v: {} }]), 'samples[0].t'],
    [batch(0, [{ t: DRIVE_START }]), 'samples[0].v'],
    [batch(0, [{ t: DRIVE_START, v: { '0d': 42 } }]), 'samples[0].v'],
    [batch(0, [{ t: DRIVE_START, v: { SPEED: 42 } }]), 'samples[0].v'],
    [batch(0, [{ t: DRIVE_START, v: { 12345: 1 } }]), 'samples[0].v'],
    [batch(0, [{ t: DRIVE_START, v: { '0D': '42' } }]), 'samples[0].v.0D'],
    [batch(0, [{ t: DRIVE_START, v: { '0D': false } }]), 'samples[0].v.0D'],
    [batch(0, Array.from({ length: 1001 }, (_, i) => ({ t: DRIVE_START + i, v: {} }))), 'samples'],
    [{ ...batch(0, good), config: { fuel: 'diesel' } }, 'config.fuel'],
    [{ ...batch(0, good), config: { method: 'chute' } }, 'config.method'],
    [{ ...batch(0, good), config: { ethanolShare: 2 } }, 'config.ethanolShare'],
    [{ ...batch(0, good), vehicle: 'carro' }, 'vehicle'],
    [{ ...batch(0, good), appVersion: 'x'.repeat(51) }, 'appVersion'],
  ];
  for (const [body, field] of cases) {
    const res = await server.api('/trips/drive-0002/readings', { method: 'POST', body });
    assert.equal(res.status, 400, `${field}: ${res.text}`);
    assert.equal(res.json.error.code, 'validation_error');
    assert.equal(res.json.error.field, field);
    assert.ok(res.json.error.message.includes(field.split('.')[0].split('[')[0]), `${field}: ${res.json.error.message}`);
  }
  const badId = await server.api(`/trips/${encodeURIComponent('-sem-letra')}/readings`, { method: 'POST', body: batch(0, good) });
  assert.equal(badId.status, 400);
  assert.equal(badId.json.error.field, 'tripId');
  const huge = await server.api('/trips/drive-0002/readings', { method: 'POST', body: JSON.stringify({ ...batch(0, []), pad: 'x'.repeat(1024 * 1024) }) });
  assert.equal(huge.status, 413);
  // 1000 samples with every PID fit in one batch.
  const full = await server.api('/trips/drive-0003/readings', { method: 'POST', body: batch(0, driveSamples({ seconds: 1000 })) });
  assert.equal(full.status, 200);
  assert.equal(full.json.stored, 1000);

  assert.equal((await server.api('/trips/drive-0002/readings')).status, 404, 'nothing of the refused batches was stored');
  assert.equal(fs.existsSync(readingsFile(server, 'drive-0002')), false);
});

test('final: true builds the trip in /trips with the same km and liters the app computes from the same readings', async () => {
  const server = await start({ clock: manualClock(DRIVE_START + 700_000) });
  const id = '2f6c3a1e-8d4b-4c1e-9a7f-0b1c2d3e4f51';
  const samples = driveSamples({ seconds: 600, speed: 72 });
  // Batches of 100 cycles, sent out of order (a resend after a network failure arrives late).
  const batches = [0, 1, 2, 3, 4, 5].map((seq) => batch(seq, samples.slice(seq * 100, seq * 100 + 100)));
  for (const seq of [0, 2, 1, 4, 3]) assert.equal((await server.api(`/trips/${id}/readings`, { method: 'POST', body: batches[seq] })).status, 200);
  const last = await server.api(`/trips/${id}/readings`, { method: 'POST', body: { ...batches[5], final: true } });
  assert.equal(last.status, 200);
  assert.equal(last.json.duplicate, false);

  const expected = appFigures(samples);
  const res = await server.api(`/trips/${id}`);
  assert.equal(res.status, 200);
  const trip = res.json;
  assert.ok(expected.distanceKm > 11 && expected.fuelUsed > 0.5, 'a real drive');
  assert.equal(trip.distanceKm, expected.distanceKm);
  assert.equal(trip.fuelUsed, expected.fuelUsed);
  assert.equal(trip.fuelUnit, 'L');
  assert.equal(trip.method, 'maf');
  assert.equal(trip.startedAt, new Date(DRIVE_START).toISOString());
  assert.equal(trip.endedAt, new Date(samples.at(-1).t).toISOString());
  assert.equal(trip.durationS, Math.round(expected.state.durationS));
  assert.equal(trip.maxSpeedKmh, 77);
  assert.equal(trip.avgKmPerUnit, Math.round((expected.state.distanceKm / expected.state.fuelUsed) * 100) / 100);
  assert.equal(trip.cost, Math.round(expected.state.fuelUsed * 6.29 * 100) / 100);
  assert.equal(trip.fuel, 'gasolina_c');
  assert.equal(trip.ethanolShare, null);
  assert.equal(trip.correction, 1.05);
  assert.equal(trip.carDistanceStartKm, 12034);
  assert.equal(trip.carDistanceEndKm, samples.at(-1).v['31']);
  assert.equal(trip.odometerStartKm, 48000);
  assert.equal(trip.odometerEndKm, samples.at(-1).v.A6);
  assert.deepEqual(trip.vehicle, { label: 'Meu carro', vin: '9ZZTESTE0XX000001' });
  assert.equal(trip.appVersion, '0.4.0');
  assert.equal(trip.firstReceivedAt, new Date(DRIVE_START + 700_000).toISOString());
  assert.equal(trip.receivedAt, trip.firstReceivedAt);
  assert.ok(fs.existsSync(closedFile(server, id)), 'closed');
  assert.equal((await server.api('/trips')).json.count, 1);

  // GET readings: ordered by t, without duplicates, and the from/to filter on t.
  const read = await server.api(`/trips/${id}/readings`);
  assert.equal(read.status, 200);
  assert.equal(read.json.tripId, id);
  assert.equal(read.json.startedAt, new Date(DRIVE_START).toISOString());
  assert.deepEqual(read.json.samples, samples);
  const window = await server.api(
    `/trips/${id}/readings?from=${new Date(DRIVE_START + 10_000).toISOString()}&to=${new Date(DRIVE_START + 20_000).toISOString()}`,
  );
  assert.deepEqual(window.json.samples, samples.slice(10, 20));
  assert.equal((await server.api(`/trips/${id}/readings?from=amanha`)).status, 400);
  assert.equal((await server.api('/trips/nao-existe/readings')).status, 404);
  assert.match((await server.api('/trips/nao-existe/readings')).json.error.message, PORTUGUESE);
});

test('flex: the ethanol PID is used, and buildTrip gives the same figures as the app for a flex tank', () => {
  const config = { fuel: 'flex', ethanolShare: 0.4, pricePerUnit: null };
  const samples = driveSamples({ seconds: 300 }).map((s) => ({ ...s, v: { ...s.v, 52: 60 } }));
  const trip = buildTrip('flex-1', [{ ...batch(0, samples), config }]);
  const expected = appFigures(samples, config);
  assert.equal(trip.distanceKm, expected.distanceKm);
  assert.equal(trip.fuelUsed, expected.fuelUsed);
  assert.equal(trip.fuel, 'flex');
  assert.equal(trip.ethanolShare, 0.4);
  assert.equal(trip.cost, null, 'no price, no cost');
  // Without the ethanol PID the share in the config decides: a different (larger) amount of fuel.
  assert.notEqual(buildTrip('flex-2', [{ ...batch(0, driveSamples({ seconds: 300 })), config }]).fuelUsed, trip.fuelUsed);
});

test('a drive too short to be a trip stays out of /trips, but its readings are kept', async () => {
  const server = await start({ clock: manualClock() });
  const id = 'curta-1';
  const samples = driveSamples({ seconds: 90, speed: 0 });
  const res = await server.api(`/trips/${id}/readings`, { method: 'POST', body: batch(0, samples, { final: true }) });
  assert.equal(res.status, 200);
  assert.equal((await server.api(`/trips/${id}`)).status, 404);
  assert.equal((await server.api(`/trips/${id}/readings`)).json.samples.length, 90);
  // final with no samples at all, too.
  assert.equal((await server.api('/trips/vazia-1/readings', { method: 'POST', body: batch(0, [], { final: true }) })).status, 200);
  assert.equal((await server.api('/trips/vazia-1')).status, 404);
  assert.equal((await server.api('/trips')).json.count, 0);
});

test('an open trip is updated at most once a minute and closes after 5 minutes without a batch', async () => {
  const clock = manualClock(DRIVE_START + 180_000);
  const server = await start({ clock });
  const id = 'aberta-1';
  const samples = driveSamples({ seconds: 240 });
  await server.api(`/trips/${id}/readings`, { method: 'POST', body: batch(0, samples.slice(0, 180)) });
  const live = (await server.api(`/trips/${id}`)).json;
  assert.equal(live.distanceKm, appFigures(samples.slice(0, 180)).distanceKm, 'the bot sees the trip in progress');
  assert.equal(fs.existsSync(closedFile(server, id)), false);

  clock.advance(30_000); // less than a minute: stored, but the record waits
  await server.api(`/trips/${id}/readings`, { method: 'POST', body: batch(1, samples.slice(180, 210)) });
  assert.deepEqual((await server.api(`/trips/${id}`)).json, live);

  clock.advance(LIVE_UPDATE_MS - 30_000); // a minute after the last update
  await server.api(`/trips/${id}/readings`, { method: 'POST', body: batch(2, samples.slice(210, 240)) });
  const updated = (await server.api(`/trips/${id}`)).json;
  assert.equal(updated.distanceKm, appFigures(samples).distanceKm);
  assert.equal(updated.firstReceivedAt, live.firstReceivedAt);
  assert.equal(updated.receivedAt, new Date(clock.now()).toISOString());

  clock.advance(IDLE_CLOSE_MS - 1);
  await server.live.flush();
  assert.equal(fs.existsSync(closedFile(server, id)), false, 'not yet');
  clock.advance(1);
  await server.live.flush();
  assert.ok(fs.existsSync(closedFile(server, id)), 'closed after 5 minutes without a batch');
  const closed = (await server.api(`/trips/${id}`)).json;
  assert.equal(closed.distanceKm, appFigures(samples).distanceKm);
  assert.equal(closed.receivedAt, new Date(clock.now()).toISOString(), 'the closing always writes');
  assert.equal(clock.pending, 0, 'no timer left behind');
});

test('a batch after the trip closed recomputes the same trip, without duplicating it', async () => {
  const clock = manualClock(DRIVE_START + 400_000);
  const server = await start({ clock });
  const id = 'reaberta-1';
  const samples = driveSamples({ seconds: 360 });
  await server.api(`/trips/${id}/readings`, { method: 'POST', body: batch(0, samples.slice(0, 120)) });
  await server.api(`/trips/${id}/readings`, { method: 'POST', body: batch(2, samples.slice(240), { final: true }) });
  const first = (await server.api(`/trips/${id}`)).json;
  assert.ok(fs.existsSync(closedFile(server, id)));

  clock.advance(10 * 60_000); // the missing batch arrives long after
  const late = await server.api(`/trips/${id}/readings`, { method: 'POST', body: batch(1, samples.slice(120, 240)) });
  assert.equal(late.json.duplicate, false);
  const trip = (await server.api(`/trips/${id}`)).json;
  assert.ok(trip.distanceKm > first.distanceKm);
  assert.equal(trip.distanceKm, appFigures(samples).distanceKm);
  assert.equal(trip.firstReceivedAt, first.firstReceivedAt);
  assert.equal((await server.api('/trips')).json.count, 1);
  assert.equal(fs.existsSync(closedFile(server, id)), false, 'reopened');
  clock.advance(IDLE_CLOSE_MS);
  await server.live.flush();
  assert.ok(fs.existsSync(closedFile(server, id)), 'and closed again');
});

test('a trip open when the server stopped is closed after the restart (at once, or when its 5 minutes are up)', async () => {
  const clock = manualClock(DRIVE_START + 200_000);
  const dataDir = await makeDataDir();
  const one = await start({ clock, dataDir });
  const samples = driveSamples({ seconds: 180 });
  // Two trips stay open: the record goes out with their first batch, the second batch (less than a
  // minute later) only reaches the disk.
  await one.api('/trips/r-velha/readings', { method: 'POST', body: batch(0, samples.slice(0, 150)) });
  clock.advance(1000);
  await one.api('/trips/r-velha/readings', { method: 'POST', body: batch(1, samples.slice(150)) });
  clock.advance(3 * 60_000);
  await one.api('/trips/r-nova/readings', { method: 'POST', body: batch(0, samples.slice(0, 150)) });
  clock.advance(1000);
  await one.api('/trips/r-nova/readings', { method: 'POST', body: batch(1, samples.slice(150)) });
  await one.close();
  assert.equal(clock.pending, 0, 'close() stops the timers');

  clock.advance(2 * 60_000 - 1000); // r-velha: 5 min since its last batch; r-nova: 2 min
  const two = await start({ clock, dataDir });
  const full = appFigures(samples).distanceKm;
  assert.equal((await two.api('/trips/r-velha')).json.distanceKm, full, 'closed by the start-up sweep');
  assert.ok(fs.existsSync(closedFile(two, 'r-velha')));
  assert.ok((await two.api('/trips/r-nova')).json.distanceKm < full, 'still open');
  clock.advance(IDLE_CLOSE_MS - 119_000 - 1);
  await two.live.flush();
  assert.equal(fs.existsSync(closedFile(two, 'r-nova')), false, 'its 5 minutes count from its last batch, not from the restart');
  clock.advance(1);
  await two.live.flush();
  assert.equal((await two.api('/trips/r-nova')).json.distanceKm, full);
  assert.ok(fs.existsSync(closedFile(two, 'r-nova')));
  // The seq index comes back from the file: a resend after the restart is still a duplicate.
  const resend = await two.api('/trips/r-velha/readings', { method: 'POST', body: batch(1, samples.slice(150)) });
  assert.equal(resend.json.duplicate, true);
  assert.equal(fileLines(readingsFile(two, 'r-velha')).length, 2);
});

test('DELETE /trips/{id} also deletes the readings; a drive with readings only can be deleted too', async () => {
  const server = await start({ clock: manualClock(DRIVE_START + 400_000) });
  await server.api('/trips/apagar-1/readings', { method: 'POST', body: batch(0, driveSamples({ seconds: 300 }), { final: true }) });
  assert.equal((await server.api('/trips/apagar-1')).status, 200);
  const res = await server.api('/trips/apagar-1', { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { deleted: true });
  assert.equal((await server.api('/trips/apagar-1')).status, 404);
  assert.equal((await server.api('/trips/apagar-1/readings')).status, 404);
  assert.equal(fs.existsSync(readingsFile(server, 'apagar-1')), false);
  assert.equal(fs.existsSync(closedFile(server, 'apagar-1')), false);

  await server.api('/trips/apagar-2/readings', { method: 'POST', body: batch(0, driveSamples({ seconds: 10, speed: 0 })) });
  assert.equal((await server.api('/trips/apagar-2', { method: 'DELETE' })).status, 200, 'short drive: readings only');
  assert.equal((await server.api('/trips/apagar-2/readings')).status, 404);
  assert.equal((await server.api('/trips/apagar-2', { method: 'DELETE' })).status, 404);
  // Trips sent with POST /trips (bot, older apps) are deleted as before.
  await server.api('/trips', { method: 'POST', body: TRIP });
  assert.equal((await server.api(`/trips/${TRIP.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await server.api(`/trips/${TRIP.id}`)).status, 404);
});

test('a last line cut short by a crash is ignored and cut off; the server starts and goes on', async () => {
  const dataDir = await makeDataDir();
  const dir = path.join(dataDir, READINGS_DIR);
  await fsp.mkdir(dir, { recursive: true });
  const id = 'Queda:1';
  const samples = driveSamples({ seconds: 60 });
  const line = JSON.stringify({ tripId: id, seq: 0, receivedAt: new Date(DRIVE_START).toISOString(), ...batch(0, samples.slice(0, 30)) });
  const file = path.join(dir, `${fileNameFor(id)}.ndjson`);
  assert.equal(path.basename(file), '%51ueda%3A1.ndjson', 'no ":" (Windows) and no capital letters (case-insensitive disks)');
  await fsp.writeFile(file, `${line}\n${line.slice(0, 80)}`);

  const clock = manualClock(DRIVE_START + 60_000);
  const server = await start({ clock, dataDir });
  const path1 = `/trips/${encodeURIComponent(id)}/readings`;
  assert.equal((await server.api(path1)).json.samples.length, 30, 'the half line is ignored');
  const next = await server.api(path1, { method: 'POST', body: batch(1, samples.slice(30), { final: true }) });
  assert.equal(next.status, 200);
  const lines = fileLines(file);
  assert.equal(lines.length, 2);
  for (const text of lines) JSON.parse(text); // both complete
  assert.equal((await server.api(path1)).json.samples.length, 60);
  assert.ok(server.lines.some((l) => /incompleta/.test(l)), 'the cut is logged');
  assert.equal((await server.api(`/trips/${encodeURIComponent(id)}`)).json.distanceKm, appFigures(samples).distanceKm);
});


test('retry idle closure after a transient write failure, including startup recovery', async (t) => {
  for (const recovery of [false, true]) {
    const clock = manualClock(DRIVE_START + 200_000);
    const dir = path.join(await makeDataDir(), READINGS_DIR);
    const records = [];
    let fail = false;
    const writeTrip = async (record) => {
      if (fail) { fail = false; throw new Error('temporary disk failure'); }
      records.push(record);
    };
    let live = new LiveTrips({ dir, writeTrip, now: clock.now, timers: clock });
    t.after(() => live.close());
    await live.start();
    const id = 'idle-retry';
    const samples = driveSamples({ seconds: 180 });
    await live.addBatch(id, batch(0, samples.slice(0, 150)));
    clock.advance(1000);
    await live.addBatch(id, batch(1, samples.slice(150)));
    fail = true;
    if (recovery) {
      await live.close();
      clock.advance(IDLE_CLOSE_MS);
      live = new LiveTrips({ dir, writeTrip, now: clock.now, timers: clock });
      await live.start();
    } else {
      clock.advance(IDLE_CLOSE_MS);
      await live.flush();
    }
    assert.equal(fs.existsSync(path.join(dir, `${fileNameFor(id)}.closed`)), false);
    assert.equal(clock.pending, 1, 'retry remains scheduled after the failed closure');
    clock.advance(IDLE_CLOSE_MS);
    await live.flush();
    assert.equal(records.at(-1).distanceKm, appFigures(samples).distanceKm);
    assert.ok(fs.existsSync(path.join(dir, `${fileNameFor(id)}.closed`)));
    assert.equal(clock.pending, 0);
    await live.close();
  }
});

test('long trip IDs support readings, recovery, duplicate batches and deletion', async () => {
  const clock = manualClock(DRIVE_START + 200_000);
  const dataDir = await makeDataDir();
  const one = await start({ clock, dataDir });
  const ids = ['A'.repeat(128), 'a'.repeat(128), 'A' + ':'.repeat(127)];
  const samples = driveSamples({ seconds: 30 });
  for (const id of ids) {
    const route = `/trips/${encodeURIComponent(id)}/readings`;
    assert.equal((await one.api(route, { method: 'POST', body: batch(0, samples.slice(0, 15)) })).status, 200);
    assert.equal((await one.api(route, { method: 'POST', body: batch(1, samples.slice(15)) })).status, 200);
    assert.ok(Buffer.byteLength(path.basename(readingsFile(one, id))) <= 255);
    assert.equal((await one.api(route)).json.samples.length, 30);
  }
  assert.equal(new Set(ids.map((id) => fileNameFor(id).toLowerCase())).size, ids.length);
  for (const id of ids) await fsp.appendFile(readingsFile(one, id), '{"tripId":');
  await one.close();
  clock.advance(IDLE_CLOSE_MS);
  const two = await start({ clock, dataDir });
  for (const id of ids) {
    const route = `/trips/${encodeURIComponent(id)}`;
    assert.equal((await two.api(route)).json.distanceKm, appFigures(samples).distanceKm);
    assert.ok(fs.existsSync(closedFile(two, id)));
    const again = await two.api(`${route}/readings`, { method: 'POST', body: batch(1, samples.slice(15)) });
    assert.equal(again.json.duplicate, true);
    assert.equal((await two.api(route, { method: 'DELETE' })).status, 200);
    assert.equal((await two.api(`${route}/readings`)).status, 404);
    assert.equal(fs.existsSync(readingsFile(two, id)), false);
    assert.equal(fs.existsSync(closedFile(two, id)), false);
  }
});

test('explicit failed readings survive the API and do not inflate a stored trip', async () => {
  const server = await start({ clock: manualClock(DRIVE_START + 200_000) });
  const samples = [{ t: DRIVE_START, v: { '0D': 72, 10: 8, 31: 100, A6: 1000 } }];
  for (let second = 1; second <= 120; second++) {
    samples.push({ t: DRIVE_START + second * 1000, v: { '0D': null, 10: null, 31: null, A6: null } });
  }
  const response = await server.api('/trips/failed-pids/readings', { method: 'POST', body: batch(0, samples, { final: true }) });
  assert.equal(response.status, 200);
  assert.deepEqual((await server.api('/trips/failed-pids/readings')).json.samples, samples);
  const trip = (await server.api('/trips/failed-pids')).json;
  assert.equal(trip.distanceKm, 0.1);
  assert.equal(trip.maxSpeedKmh, 72);
  assert.equal(trip.carDistanceStartKm, 100);
  assert.equal(trip.carDistanceEndKm, 100);
  assert.equal(trip.odometerStartKm, 1000);
  assert.equal(trip.odometerEndKm, 1000);
  const failedOnly = samples.slice(1);
  assert.equal((await server.api('/trips/only-failed-pids/readings', {
    method: 'POST', body: batch(0, failedOnly, { final: true }),
  })).status, 200);
  const only = (await server.api('/trips/only-failed-pids')).json;
  assert.equal(only.distanceKm, 0);
  assert.equal(only.maxSpeedKmh, null);
  assert.equal(only.carDistanceStartKm, null);
  assert.equal(only.carDistanceEndKm, null);
});
