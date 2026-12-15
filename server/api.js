/**
 * OBD Livre API — HTTP layer: routing, bearer-token check, CORS, JSON bodies (1 MB limit), validation
 * with pt-BR messages and the handlers of every endpoint in docs/API.md.
 *
 * The request handler never throws and never leaves a request unanswered: invalid input becomes a
 * 4xx JSON error ({ error: { code, message, field? } }), unexpected failures a logged 500.
 */
import crypto from 'node:crypto';
import {
  API_BASE_PATH,
  API_VERSION,
  FUEL_CODES,
  ID_PATTERN,
  LIST_LIMIT,
  MAX_BODY_BYTES,
  MAX_NUMBER,
  MAX_READING_SAMPLES,
  MAX_READING_SEQ,
  READING_KEY_PATTERN,
  SERVICE_NAME,
  TEXT_LIMITS,
  TRIP_METHODS,
  createOpenApiDocument,
} from './openapi.js';
import {
  DAY_MS,
  DEFAULT_PERIOD_DAYS,
  computeBriefing,
  computeCalibration,
  computeSummary,
  computeVehicleSettings,
  round,
} from './summary.js';

/** Oversized bodies up to this size are read to the end before the 413, so the client reliably gets the answer. */
const DRAIN_LIMIT = 8 * MAX_BODY_BYTES;
const ID_REGEX = new RegExp(ID_PATTERN);
const PID_KEY_REGEX = new RegExp(READING_KEY_PATTERN);
/** Methods of the app's trip configuration (TripConfig in js/obd/fuel.js). */
const CONFIG_METHODS = Object.freeze(['auto', ...TRIP_METHODS]);
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const API_SEGMENTS = API_BASE_PATH.split('/').filter(Boolean);
const AUTH_REALM = 'Bearer realm="obd-livre-api"';
const BASE_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
});
const ALL_METHODS = 'GET, HEAD, POST, DELETE, OPTIONS';
const DEFAULT_ALLOWED_HEADERS = 'Authorization, Content-Type';
const REQUEST_HEADER_LIST = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+(?:\s*,\s*[A-Za-z0-9!#$%&'*+.^_`|~-]+)*$/;
const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?(?:([Zz])|([+-])(\d{2}):?(\d{2}))?)?$/;

/** An error that becomes a JSON error response. */
class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message pt-BR
   * @param {{ field?: string, headers?: Record<string, string>, close?: boolean }} [extra]
   */
  constructor(status, code, message, { field, headers, close = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
    this.headers = headers;
    this.close = close;
  }
}

/** The client went away before the request body arrived: there is nobody to answer. */
class ClientGoneError extends Error {}

const route = (method, path, operationId, auth, run) =>
  Object.freeze({ method, path, operationId, auth, segments: path.split('/').filter(Boolean), run });

/**
 * Every route: method, path (OpenAPI template, relative to /api/v1), operationId and whether it needs
 * the token. tests/server.test.js checks this table against the OpenAPI document.
 * @type {ReadonlyArray<{ method: string, path: string, operationId: string, auth: boolean }>}
 */
export const ROUTES = Object.freeze([
  route('GET', '/health', 'getHealth', false, ({ version }) => ok({ ok: true, service: SERVICE_NAME, version })),
  route('GET', '/openapi.json', 'getOpenApi', false, ({ version, req }) =>
    ok(createOpenApiDocument({ version, serverUrl: publicBaseUrl(req) })),
  ),
  route('GET', '/trips', 'listTrips', true, (ctx) => listRecords(ctx, 'trips')),
  route('POST', '/trips', 'saveTrip', true, saveTrip),
  route('GET', '/trips/{id}', 'getTrip', true, (ctx) => getRecord(ctx, 'trips')),
  route('DELETE', '/trips/{id}', 'deleteTrip', true, deleteTrip),
  route('POST', '/trips/{tripId}/readings', 'saveTripReadings', true, saveReadings),
  route('GET', '/trips/{tripId}/readings', 'getTripReadings', true, getReadings),
  route('GET', '/fillups', 'listFillups', true, (ctx) => listRecords(ctx, 'fillups')),
  route('POST', '/fillups', 'saveFillup', true, saveFillup),
  route('GET', '/fillups/{id}', 'getFillup', true, (ctx) => getRecord(ctx, 'fillups')),
  route('DELETE', '/fillups/{id}', 'deleteFillup', true, (ctx) => deleteRecord(ctx, 'fillups')),
  route('GET', '/summary', 'getSummary', true, getSummary),
  route('GET', '/briefing', 'getBriefing', true, getBriefing),
  route('GET', '/calibration', 'getCalibration', true, ({ store }) =>
    ok(computeCalibration({ trips: store.all('trips'), fillups: store.all('fillups') })),
  ),
  route('GET', '/vehicle-settings', 'getVehicleSettings', true, getVehicleSettings),
]);

/**
 * Creates the request handler.
 * @param {{ store: import('./store.js').Store, token: string, version?: string,
 *   live?: import('./readings.js').LiveTrips, log?: (line: string) => void, now?: () => number }} options
 *   `live` keeps the readings the app streams (without it the readings routes answer 500); `log` gets
 *   one line per request (never the token) plus the details of 500s; `now` is the clock (epoch ms).
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 *   never rejects
 */
export function createHandler({ store, token, version = API_VERSION, live = null, log = () => {}, now = Date.now } = {}) {
  if (!store || typeof store.all !== 'function') throw new TypeError('createHandler: informe o store.');
  if (typeof token !== 'string' || token === '') throw new TypeError('createHandler: informe o token.');
  const expectedDigest = sha256(token);
  const shared = { store, version, now, live };

  return async function handleRequest(req, res) {
    const started = Date.now();
    const method = typeof req.method === 'string' ? req.method.toUpperCase() : 'GET';
    const target = typeof req.url === 'string' ? req.url.slice(0, 300) : '?';
    let response;
    try {
      response = await dispatch(req, method, shared, expectedDigest);
    } catch (err) {
      if (err instanceof ClientGoneError) {
        safeLog(log, `--- ${method} ${target}: o cliente desconectou antes de enviar tudo`);
        return;
      }
      response = errorResponse(err);
      if (response.status >= 500) safeLog(log, `Erro em ${method} ${target}: ${err?.stack ?? err}`);
    }
    try {
      send(res, response);
    } catch (err) {
      safeLog(log, `Erro ao responder ${method} ${target}: ${err?.message ?? err}`);
    }
    safeLog(log, `${response.status} ${method} ${target} (${Date.now() - started} ms)`);
  };
}

/**
 * Parses an ISO 8601 date: 2026-12-05, 2026-12-05T08:30, 2026-12-05T08:30:00.123Z,
 * 2026-12-05T08:30:00-03:00 (space instead of T and offsets without ':' also work). Without an offset
 * the time is in the server's time zone (date only = local midnight). Impossible dates (Feb 30,
 * 24:00) and years before 1970 are rejected.
 * @param {unknown} value
 * @returns {number|null} epoch ms, or null when invalid
 */
export function parseIsoDate(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const match = ISO_DATE.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0', fraction = '', zulu, sign, offsetH, offsetM] = match;
  const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, s].map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const ms = fraction ? Math.floor(Number(`0.${fraction}`) * 1000) : 0;
  if (sign) {
    if (Number(offsetH) > 23 || Number(offsetM) > 59) return null;
    const offsetMinutes = (sign === '-' ? -1 : 1) * (Number(offsetH) * 60 + Number(offsetM));
    return Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
  }
  if (zulu) return Date.UTC(year, month - 1, day, hour, minute, second, ms);
  return new Date(year, month - 1, day, hour, minute, second, ms).getTime();
}

// ---------------------------------------------------------------------------------------------
// Dispatch

async function dispatch(req, method, shared, expectedDigest) {
  const target = parseTarget(req.url);
  const matches = target ? matchRoutes(target.segments) : [];
  if (method === 'OPTIONS') return preflight(req, matches);
  if (!target) throw new HttpError(400, 'invalid_url', 'URL inválida.');
  // The address the server prints (…/api/v1) or the bare server address, opened in a browser: a
  // friendly answer instead of a 404, so it is easy to check that the phone reaches the PC.
  const atRoot = target.segments === null ? target.pathname === '/' : target.segments.length === 0;
  if (atRoot && (method === 'GET' || method === 'HEAD')) {
    return ok({
      ok: true,
      service: SERVICE_NAME,
      version: shared.version,
      message: `OBD Livre API no ar. No app OBD Livre, use este endereço em Ajustes → Integração. Especificação: ${API_BASE_PATH}/openapi.json.`,
    });
  }
  if (matches.length === 0) {
    throw new HttpError(
      404,
      'not_found',
      `Rota não encontrada: ${method} ${target.pathname.slice(0, 200)}. As rotas estão em ${API_BASE_PATH}/openapi.json.`,
    );
  }
  const wanted = method === 'HEAD' ? 'GET' : method;
  const match = matches.find((candidate) => candidate.route.method === wanted);
  if (!match) {
    const allowed = allowedMethods(matches);
    throw new HttpError(
      405,
      'method_not_allowed',
      `O método ${method} não é aceito em ${target.pathname.slice(0, 200)}. Use: ${allowed}.`,
      { headers: { Allow: allowed } },
    );
  }
  if (match.route.auth) authorize(req, expectedDigest);
  const body = wanted === 'POST' ? await readJsonBody(req) : undefined;
  return match.route.run({ ...shared, req, params: match.params, query: target.query, body });
}

function parseTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl === '' || rawUrl.length > 8192) return null;
  let url;
  try {
    url = new URL(rawUrl.startsWith('/') ? `http://localhost${rawUrl}` : rawUrl);
  } catch {
    return null;
  }
  let segments;
  try {
    segments = url.pathname.split('/').filter(Boolean).map((segment) => decodeURIComponent(segment));
  } catch {
    return null; // malformed percent-encoding
  }
  const underApi = API_SEGMENTS.every((part, index) => segments[index] === part);
  return { pathname: url.pathname, query: url.searchParams, segments: underApi ? segments.slice(API_SEGMENTS.length) : null };
}

function matchRoutes(segments) {
  if (!segments) return [];
  const matches = [];
  for (const candidate of ROUTES) {
    if (candidate.segments.length !== segments.length) continue;
    const params = {};
    const fits = candidate.segments.every((part, index) => {
      if (part.startsWith('{')) {
        params[part.slice(1, -1)] = segments[index];
        return true;
      }
      return part === segments[index];
    });
    if (fits) matches.push({ route: candidate, params });
  }
  return matches;
}

function allowedMethods(matches) {
  const methods = matches.map((match) => match.route.method);
  if (methods.includes('GET')) methods.splice(methods.indexOf('GET') + 1, 0, 'HEAD');
  return [...methods, 'OPTIONS'].join(', ');
}

/** CORS preflight (and plain OPTIONS): 204, no token needed. */
function preflight(req, matches) {
  const requested = req.headers['access-control-request-headers'];
  const headers = {
    'Access-Control-Allow-Methods': matches.length > 0 ? allowedMethods(matches) : ALL_METHODS,
    'Access-Control-Allow-Headers':
      typeof requested === 'string' && requested.length <= 1000 && REQUEST_HEADER_LIST.test(requested.trim())
        ? `${DEFAULT_ALLOWED_HEADERS}, ${requested.trim()}`
        : DEFAULT_ALLOWED_HEADERS,
    'Access-Control-Max-Age': '86400',
    Vary: 'Access-Control-Request-Headers',
  };
  if (matches.length > 0) headers.Allow = allowedMethods(matches);
  // Chrome's Private Network Access: lets a public page (the web app) reach this server on the LAN.
  if (String(req.headers['access-control-request-private-network'] ?? '').toLowerCase() === 'true') {
    headers['Access-Control-Allow-Private-Network'] = 'true';
  }
  return { status: 204, headers };
}

function authorize(req, expectedDigest) {
  const header = req.headers.authorization;
  const match = typeof header === 'string' ? /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header) : null;
  if (!match) {
    throw new HttpError(401, 'missing_token', 'Falta o token de acesso. Envie o cabeçalho Authorization: Bearer <token>.', {
      headers: { 'WWW-Authenticate': AUTH_REALM },
    });
  }
  // Comparing fixed-size digests keeps the check constant-time whatever the token length.
  if (!crypto.timingSafeEqual(sha256(match[1]), expectedDigest)) {
    throw new HttpError(
      401,
      'invalid_token',
      'Token de acesso inválido. O token certo está em server/data/config.json (ou na variável OBD_API_TOKEN do servidor).',
      { headers: { 'WWW-Authenticate': `${AUTH_REALM}, error="invalid_token"` } },
    );
  }
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest();
}

/** API base URL as the client sees it (Host + X-Forwarded-Proto from a tunnel), for the OpenAPI `servers`. */
function publicBaseUrl(req) {
  const host = req.headers.host;
  if (typeof host !== 'string' || !/^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(host)) return API_BASE_PATH;
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  return `${proto === 'https' ? 'https' : 'http'}://${host}${API_BASE_PATH}`;
}

// ---------------------------------------------------------------------------------------------
// Bodies and responses

/**
 * Reads the body (at most MAX_BODY_BYTES). Larger bodies are drained up to DRAIN_LIMIT and then
 * answered with 413, so the client reads the error instead of a connection reset; beyond that (or when
 * Content-Length already says so) the 413 goes out at once and the connection is closed.
 */
function readBody(req) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > DRAIN_LIMIT) return Promise.reject(tooLarge(true));
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onGone);
      req.off('close', onGone);
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > DRAIN_LIMIT) {
        req.pause();
        finish(tooLarge(true));
      } else if (size <= MAX_BODY_BYTES) {
        chunks.push(chunk);
      }
    };
    const onEnd = () => (size > MAX_BODY_BYTES ? finish(tooLarge(false)) : finish(null, Buffer.concat(chunks, size)));
    const onGone = () => finish(new ClientGoneError('cliente desconectou'));
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onGone);
    req.on('close', onGone); // fires after 'end' normally (then ignored), or alone when the client aborts
  });
}

function tooLarge(close) {
  return new HttpError(413, 'payload_too_large', 'O corpo da requisição passa do limite de 1 MB.', { close });
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  let text;
  try {
    text = UTF8.decode(raw); // also drops a UTF-8 BOM
  } catch {
    throw new HttpError(400, 'invalid_json', 'O corpo da requisição não está em UTF-8 válido.');
  }
  if (text.trim() === '') throw new HttpError(400, 'invalid_body', 'O corpo da requisição está vazio: envie um objeto JSON.');
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json', 'O corpo da requisição não é um JSON válido. Confira aspas, vírgulas e chaves.');
  }
  if (!isPlainObject(value)) {
    throw new HttpError(400, 'invalid_body', 'O corpo da requisição deve ser um objeto JSON, por exemplo {"liters": 38.5}.');
  }
  return value;
}

function ok(body, status = 200) {
  return { status, body };
}

function errorResponse(err) {
  if (err instanceof HttpError) {
    const error = { code: err.code, message: err.message };
    if (err.field) error.field = err.field;
    return { status: err.status, body: { error }, headers: err.headers, close: err.close };
  }
  if (err?.code && typeof err.syscall === 'string') {
    return {
      status: 500,
      body: { error: { code: 'storage_error', message: 'Não foi possível gravar os dados no disco do servidor. Tente de novo.' } },
    };
  }
  return {
    status: 500,
    body: { error: { code: 'internal_error', message: 'Erro interno do servidor. Tente de novo; se continuar, veja o terminal do servidor.' } },
  };
}

function send(res, { status, body, headers, close = false }) {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const all = { ...BASE_HEADERS, ...headers };
  if (payload) {
    all['Content-Type'] = 'application/json; charset=utf-8';
    all['Content-Length'] = String(payload.length);
  }
  if (close) all.Connection = 'close';
  res.writeHead(status, all);
  res.end(payload ?? undefined);
}

function safeLog(log, line) {
  try {
    log(line);
  } catch {
    // logging must never break a response
  }
}

// ---------------------------------------------------------------------------------------------
// Handlers

function listRecords({ store, query }, kind) {
  const { from, to } = readRange(query);
  const limit = readLimit(query);
  const items = store.list(kind, { from, to, limit: limit + 1 });
  const hasMore = items.length > limit;
  if (hasMore) items.length = limit;
  return ok({ [kind]: items, count: items.length, hasMore });
}

function getRecord({ store, params }, kind) {
  const record = store.get(kind, params.id);
  if (!record) throw notFound(kind);
  return ok(record);
}

async function deleteRecord({ store, params }, kind) {
  const removed = await store.remove(kind, params.id);
  if (!removed) throw notFound(kind);
  return ok({ deleted: true });
}

function notFound(kind) {
  return new HttpError(404, 'not_found', kind === 'trips' ? 'Viagem não encontrada.' : 'Abastecimento não encontrado.');
}

async function saveTrip({ store, body, now }) {
  const { created, record } = await storeTrip(store, body, now);
  return ok(record, created ? 201 : 200);
}

/**
 * Validates and stores a trip with the rules of POST /trips (merge with the stored record,
 * firstReceivedAt/receivedAt). The trips the server builds from the live readings go through here too,
 * so they cannot differ from a trip the app sent.
 * @param {import('./store.js').Store} store
 * @param {Record<string, unknown>} body the JSON of POST /trips
 * @param {() => number} now
 * @returns {Promise<{ created: boolean, record: object }>} rejects with a 400 HttpError when invalid
 */
export async function storeTrip(store, body, now) {
  const { id, fields } = parseTrip(body);
  const receivedAt = new Date(now()).toISOString();
  const { created, record } = await store.upsert('trips', id, (existing) => ({
    id,
    ...mergeTrip(fields, existing),
    // Written once, when the record first arrives: a correction moves receivedAt and never this one,
    // which is what lets briefingCompleteness tell a delivery from the phone apart from a later
    // rewrite (docs/API.md). Trips stored before the field get it from the store, on load.
    firstReceivedAt: existing ? (existing.firstReceivedAt ?? null) : receivedAt,
    receivedAt,
  }));
  return { created, record };
}

/** DELETE /trips/{id}: the record and the readings it was built from. */
async function deleteTrip(ctx) {
  const { store, params, live } = ctx;
  if (!live) return deleteRecord(ctx, 'trips');
  if (!ID_REGEX.test(params.id)) throw notFound('trips');
  const removed = await live.remove(params.id, () => store.remove('trips', params.id));
  if (!removed.record && !removed.readings) throw notFound('trips');
  return ok({ deleted: true });
}

/** POST /trips/{tripId}/readings: one batch of the readings the app streams. */
async function saveReadings({ live, params, body }) {
  const id = readTripId(params);
  const batch = parseReadings(body);
  const { duplicate, stored } = await requireLive(live).addBatch(id, batch);
  return ok({ ok: true, tripId: id, seq: batch.seq, duplicate, stored });
}

/** GET /trips/{tripId}/readings */
async function getReadings({ live, params, query }) {
  const id = readTripId(params);
  const { from, to } = readRange(query);
  const readings = await requireLive(live).readings(id, { from, to });
  if (!readings) throw new HttpError(404, 'not_found', 'Não há leituras guardadas para esta viagem.');
  return ok(readings);
}

function readTripId(params) {
  if (!ID_REGEX.test(params.tripId)) {
    throw invalid(
      'tripId',
      'O id da viagem no endereço deve ter de 1 a 128 caracteres, começando por letra ou número, ' +
        'só com letras sem acento, números e os símbolos - _ . :',
    );
  }
  return params.tripId;
}

function requireLive(live) {
  if (!live) throw new Error('createHandler: as leituras ao vivo não foram configuradas (opção live).');
  return live;
}

/** Trip fields in the order of docs/API.md, with the value a brand-new trip gets without them. */
const TRIP_DEFAULTS = Object.freeze({
  startedAt: null,
  endedAt: null,
  distanceKm: null,
  fuelUsed: null,
  fuelUnit: null,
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
});
const TRIP_FIELDS = Object.freeze(Object.keys(TRIP_DEFAULTS));
/** What a trip cannot live without: required when it is created, never cleared with null. */
const TRIP_REQUIRED = Object.freeze(['startedAt', 'endedAt', 'distanceKm']);
/** Fields whose default is not null: `null` keeps the stored value (the default in a new trip). */
const TRIP_KEEP_ON_NULL = Object.freeze(['fuelUnit', 'correction']);

/**
 * The trip to store: a new one from the fields sent (with the defaults), or the stored one with only
 * the fields sent replaced — the same rule as {@link mergeFillup}, so a correction of one field never
 * erases the others. `null` clears a field; the fields a trip cannot live without
 * (TRIP_REQUIRED) are required only when it is created and cannot be cleared; fuelUnit and
 * correction ignore `null`. The derived fields follow their source: fuelUnit comes from the fuel when
 * it is not sent, and ethanolShare only exists in a flex tank. Runs inside the store's write queue
 * (`existing` is the record as stored right now).
 */
function mergeTrip(fields, existing) {
  for (const key of TRIP_REQUIRED) {
    if (fields[key] === null) {
      throw invalid(key, `O campo ${key} não pode ser apagado: envie um valor ou não envie o campo.`);
    }
    if (!existing && fields[key] === undefined) throw invalid(key, `O campo ${key} é obrigatório.`);
  }
  const sent = { ...fields };
  for (const key of TRIP_KEEP_ON_NULL) if (sent[key] === null) delete sent[key];
  const record = { ...TRIP_DEFAULTS, ...pickFields(existing, TRIP_FIELDS), ...sent };
  if (isPlainObject(sent.vehicle)) {
    const stored = isPlainObject(existing?.vehicle) ? existing.vehicle : null;
    const vehicle = { label: stored?.label ?? null, vin: stored?.vin ?? null, ...sent.vehicle };
    record.vehicle = vehicle.label === null && vehicle.vin === null ? null : vehicle;
  }
  // The merged record has to make sense, not only the fields this request sent.
  if (Date.parse(record.endedAt) < Date.parse(record.startedAt)) {
    throw invalid('endedAt', 'O campo endedAt deve ser igual ou posterior a startedAt.');
  }
  if ((sent.fuelUnit === undefined && (sent.fuel !== undefined || !existing)) || record.fuelUnit === null) {
    record.fuelUnit = record.fuel === 'gnv' ? 'm³' : 'L';
  }
  if (record.fuel !== 'flex') record.ethanolShare = null;
  if (record.correction === null) record.correction = TRIP_DEFAULTS.correction;
  return record;
}

async function saveFillup({ store, body, now }) {
  const { id: sentId, fields } = parseFillup(body);
  const receivedAt = new Date(now()).toISOString();
  const id = sentId ?? crypto.randomUUID();
  const { created, record } = await store.upsert('fillups', id, (existing) => ({
    id,
    ...mergeFillup(fields, existing, receivedAt),
    receivedAt,
  }));
  return ok(record, created ? 201 : 200);
}

/**
 * The fill-up to store: a new one from the fields sent (with the defaults), or the stored one with
 * only the fields sent replaced, so a correction of one field keeps the others. With total or
 * pricePerLiter alone the other is computed from the liters (total to the cent, price with 3
 * decimals like the pump); a correction of the liters alone keeps the amount paid and recomputes the
 * price. Runs inside the store's write queue (`existing` is the record as stored right now).
 */
function mergeFillup(fields, existing, receivedAt) {
  if (!existing && !Object.hasOwn(fields, 'liters')) {
    throw invalid('liters', 'O campo liters é obrigatório. Se os litros não foram anotados, envie "liters": null.');
  }
  // A partial fill-up taken for a full tank corrupts two intervals; the other way round is harmless.
  // So there is no default: the bot has to say which one it was.
  if (!existing && (fields.fullTank === undefined || fields.fullTank === null)) {
    throw invalid('fullTank', 'Informe fullTank: true se encheu até a bomba desarmar, false se foi parcial.');
  }
  const record = {
    date: null,
    liters: null,
    total: null,
    pricePerLiter: null,
    fuel: null,
    fullTank: true,
    odometerKm: null,
    station: null,
    note: null,
    ...pickFields(existing, FILLUP_FIELDS),
    ...fields,
  };
  // "date: padrão agora" is the moment it was first registered: an update without date keeps it.
  record.date = fields.date ?? existing?.date ?? receivedAt;
  if (record.fullTank === null) record.fullTank = existing?.fullTank ?? true;
  const sentTotal = fields.total != null;
  const sentPrice = fields.pricePerLiter != null;
  if (sentTotal && !sentPrice) record.pricePerLiter = priceFor(record.total, record.liters);
  else if (sentPrice && !sentTotal) record.total = totalFor(record.pricePerLiter, record.liters);
  else if (!sentTotal && !sentPrice && existing && Object.hasOwn(fields, 'liters')) {
    if (record.total !== null) record.pricePerLiter = priceFor(record.total, record.liters);
    else if (record.pricePerLiter !== null) record.total = totalFor(record.pricePerLiter, record.liters);
  }
  return record;
}

const FILLUP_FIELDS = Object.freeze(['date', 'liters', 'total', 'pricePerLiter', 'fuel', 'fullTank', 'odometerKm', 'station', 'note']);

/** The values a stored record carries for `keys` (absent keys are left out, so the defaults win). */
function pickFields(record, keys) {
  const picked = {};
  if (record) for (const key of keys) if (Object.hasOwn(record, key)) picked[key] = record[key];
  return picked;
}

/** Price per liter (3 decimals, like the pump); null when the liters are unknown. */
function priceFor(total, liters) {
  return total !== null && liters !== null && liters > 0 ? round(total / liters, 3) : null;
}

/** Amount paid (to the cent); null when the liters are unknown. */
function totalFor(pricePerLiter, liters) {
  return pricePerLiter !== null && liters !== null && liters > 0 ? round(pricePerLiter * liters, 2) : null;
}

function getSummary({ store, query, now }) {
  const { from, to } = readPeriod(query, now);
  return ok(computeSummary({ trips: store.all('trips'), fillups: store.all('fillups'), from, to }));
}

function getBriefing({ store, query, now }) {
  const { from, to } = readPeriod(query, now);
  return ok(computeBriefing({ trips: store.all('trips'), fillups: store.all('fillups'), from, to, now: now() }));
}

function getVehicleSettings({ store }) {
  const derived = computeVehicleSettings({ trips: store.all('trips'), fillups: store.all('fillups') });
  return ok({ version: settingsVersion(derived.vehicle), ...derived });
}

/**
 * Identifier of a set of derived vehicle settings: it changes only when one of the values changes,
 * so the app can read GET /vehicle-settings on every sync and do nothing until there is news.
 */
function settingsVersion(vehicle) {
  const values = JSON.stringify([vehicle.fuel, vehicle.ethanolShare, vehicle.pricePerUnit, vehicle.correction]);
  return sha256(values).toString('hex').slice(0, 12);
}

/** Period of GET /summary and GET /briefing: [from, to), 30 days by default. */
function readPeriod(query, now) {
  const range = readRange(query);
  const to = range.to ?? now();
  const from = range.from ?? to - DEFAULT_PERIOD_DAYS * DAY_MS;
  if (from >= to) {
    throw invalid('from', 'O parâmetro from deve ser anterior a to (sem to, vale o momento atual).');
  }
  return { from, to };
}

function readRange(query) {
  const from = readDateParam(query, 'from');
  const to = readDateParam(query, 'to');
  if (from !== null && to !== null && from >= to) throw invalid('from', 'O parâmetro from deve ser anterior a to.');
  return { from, to };
}

function readDateParam(query, name) {
  const raw = query.get(name);
  if (raw === null || raw.trim() === '') return null;
  // An unencoded '+' in a query string arrives as a space: "…T08:30:00 03:00" means "+03:00".
  const value = raw.trim().replace(/(\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?) (\d{2}:?\d{2})$/, '$1+$2');
  const time = parseIsoDate(value);
  if (time === null) {
    throw invalid(name, `O parâmetro ${name} deve ser uma data ISO 8601, por exemplo 2026-12-01 ou 2026-12-01T00:00:00-03:00.`);
  }
  return time;
}

function readLimit(query) {
  const raw = query.get('limit');
  if (raw === null || raw.trim() === '') return LIST_LIMIT.default;
  const limit = /^\d{1,7}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!(limit >= LIST_LIMIT.min && limit <= LIST_LIMIT.max)) {
    throw invalid('limit', `O parâmetro limit deve ser um número inteiro de ${LIST_LIMIT.min} a ${LIST_LIMIT.max}.`);
  }
  return limit;
}

// ---------------------------------------------------------------------------------------------
// Validation

/** Largest instant accepted in the readings (the largest valid Date). */
const MAX_EPOCH_MS = 8.64e15;

function invalid(field, message) {
  return new HttpError(400, 'validation_error', message, { field });
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Reads typed fields of a JSON object; null and absent are the same. Throws 400 with pt-BR messages. */
function fieldReader(body, prefix = '') {
  const present = (key) => Object.hasOwn(body, key) && body[key] !== null && body[key] !== undefined;
  const absent = (key, required) => {
    if (required) throw invalid(prefix + key, `O campo ${prefix + key} é obrigatório.`);
    return null;
  };
  return {
    id(key, { required = false } = {}) {
      if (!present(key)) return absent(key, required);
      if (typeof body[key] !== 'string' || !ID_REGEX.test(body[key])) {
        throw invalid(
          prefix + key,
          `O campo ${prefix + key} deve ser um texto de 1 a 128 caracteres, começando por letra ou número, ` +
            'só com letras sem acento, números e os símbolos - _ . :',
        );
      }
      return body[key];
    },
    date(key, { required = false } = {}) {
      if (!present(key)) return absent(key, required);
      const time = parseIsoDate(body[key]);
      if (time === null) {
        throw invalid(prefix + key, `O campo ${prefix + key} deve ser uma data ISO 8601, por exemplo 2026-12-05T08:30:00-03:00.`);
      }
      return new Date(time).toISOString();
    },
    number(key, { required = false, min = 0, exclusiveMin = false, max = MAX_NUMBER } = {}) {
      if (!present(key)) return absent(key, required);
      const value = body[key];
      const name = prefix + key;
      if (typeof value !== 'number') throw invalid(name, `O campo ${name} deve ser um número (com ponto decimal, por exemplo 12.5).`);
      if (!Number.isFinite(value) || value > max) throw invalid(name, `O campo ${name} deve ser no máximo ${max}.`);
      if (exclusiveMin ? value <= min : value < min) {
        throw invalid(name, `O campo ${name} deve ser ${exclusiveMin ? 'maior que' : 'maior ou igual a'} ${min}.`);
      }
      return value;
    },
    choice(key, values) {
      if (!present(key)) return null;
      const value = typeof body[key] === 'string' ? body[key].trim().toLowerCase() : body[key];
      if (!values.includes(value)) throw invalid(prefix + key, `O campo ${prefix + key} deve ser um destes: ${values.join(', ')}.`);
      return value;
    },
    unit(key) {
      if (!present(key)) return null;
      const value = typeof body[key] === 'string' ? body[key].trim() : '';
      if (/^l$/i.test(value)) return 'L';
      if (/^m[³3]$/i.test(value)) return 'm³';
      throw invalid(prefix + key, `O campo ${prefix + key} deve ser "L" (litros) ou "m³" (GNV).`);
    },
    flag(key) {
      if (!present(key)) return null;
      if (typeof body[key] !== 'boolean') throw invalid(prefix + key, `O campo ${prefix + key} deve ser true ou false.`);
      return body[key];
    },
    text(key, maxLength) {
      if (!present(key)) return null;
      if (typeof body[key] !== 'string') throw invalid(prefix + key, `O campo ${prefix + key} deve ser um texto.`);
      const value = body[key].trim();
      if (value.length > maxLength) throw invalid(prefix + key, `O campo ${prefix + key} deve ter no máximo ${maxLength} caracteres.`);
      return value === '' ? null : value;
    },
    object(key) {
      if (!present(key)) return null;
      if (!isPlainObject(body[key])) {
        throw invalid(prefix + key, `O campo ${prefix + key} deve ser um objeto, por exemplo {"label": "Meu carro"}.`);
      }
      return fieldReader(body[key], `${prefix + key}.`);
    },
  };
}

/**
 * Validates a trip request: the id, and only the fields the request sent (an explicit null clears a
 * field). Defaults, derived values and the merge with a stored trip are in {@link mergeTrip}; fields
 * in the order of docs/API.md and unknown fields ignored.
 * @returns {{ id: string, fields: Record<string, unknown> }}
 */
function parseTrip(body) {
  const read = fieldReader(body);
  const sent = (key) => Object.hasOwn(body, key) && body[key] !== undefined;
  const id = read.id('id', { required: true });
  const fields = {};
  if (sent('startedAt')) fields.startedAt = read.date('startedAt');
  if (sent('endedAt')) fields.endedAt = read.date('endedAt');
  if (sent('distanceKm')) fields.distanceKm = read.number('distanceKm');
  if (sent('fuelUsed')) fields.fuelUsed = read.number('fuelUsed');
  if (sent('fuelUnit')) fields.fuelUnit = read.unit('fuelUnit');
  if (sent('idleFuelUsed')) fields.idleFuelUsed = read.number('idleFuelUsed');
  if (sent('durationS')) fields.durationS = read.number('durationS');
  if (sent('maxSpeedKmh')) fields.maxSpeedKmh = read.number('maxSpeedKmh');
  if (sent('avgKmPerUnit')) fields.avgKmPerUnit = read.number('avgKmPerUnit');
  if (sent('cost')) fields.cost = read.number('cost');
  if (sent('fuel')) fields.fuel = read.choice('fuel', FUEL_CODES);
  if (sent('ethanolShare')) fields.ethanolShare = read.number('ethanolShare', { max: 1 });
  if (sent('method')) fields.method = read.choice('method', TRIP_METHODS);
  if (sent('correction')) fields.correction = read.number('correction', { exclusiveMin: true });
  if (sent('carDistanceStartKm')) fields.carDistanceStartKm = read.number('carDistanceStartKm');
  if (sent('carDistanceEndKm')) fields.carDistanceEndKm = read.number('carDistanceEndKm');
  if (sent('odometerStartKm')) fields.odometerStartKm = read.number('odometerStartKm');
  if (sent('odometerEndKm')) fields.odometerEndKm = read.number('odometerEndKm');
  if (sent('vehicle')) {
    const vehicle = read.object('vehicle');
    if (vehicle === null) fields.vehicle = null;
    else {
      // The vehicle merges field by field too: { "label": "X" } keeps the stored vin.
      const picked = {};
      if (Object.hasOwn(body.vehicle, 'label')) picked.label = vehicle.text('label', TEXT_LIMITS.label);
      if (Object.hasOwn(body.vehicle, 'vin')) picked.vin = vehicle.text('vin', TEXT_LIMITS.vin);
      fields.vehicle = picked;
    }
  }
  if (sent('appVersion')) fields.appVersion = read.text('appVersion', TEXT_LIMITS.appVersion);
  return { id, fields };
}

/**
 * Validates a fill-up request: the id, and only the fields the request sent (an explicit null clears
 * a field; "liters": null means the liters were not noted). Defaults, derived values and the merge
 * with a stored fill-up are in mergeFillup.
 * @returns {{ id: string|null, fields: Record<string, unknown> }}
 */
function parseFillup(body) {
  const read = fieldReader(body);
  const sent = (key) => Object.hasOwn(body, key) && body[key] !== undefined;
  const id = read.id('id');
  const fields = {};
  // The time decides which trips belong to each tank: a date alone would mean midnight.
  if (sent('date') && typeof body.date === 'string' && /^\s*\d{4}-\d{2}-\d{2}\s*$/.test(body.date)) {
    throw invalid('date', 'Informe também a hora do abastecimento, por exemplo 2026-12-05T18:20:00-03:00: a hora decide quais viagens entram em cada tanque.');
  }
  if (sent('date')) fields.date = read.date('date');
  if (sent('liters')) fields.liters = read.number('liters', { exclusiveMin: true });
  if (sent('total')) fields.total = read.number('total', { exclusiveMin: true });
  if (sent('pricePerLiter')) fields.pricePerLiter = read.number('pricePerLiter', { exclusiveMin: true });
  if (sent('fuel')) fields.fuel = read.choice('fuel', FUEL_CODES);
  if (sent('fullTank')) fields.fullTank = read.flag('fullTank');
  if (sent('odometerKm')) fields.odometerKm = read.number('odometerKm');
  if (sent('station')) fields.station = read.text('station', TEXT_LIMITS.station);
  if (sent('note')) fields.note = read.text('note', TEXT_LIMITS.note);
  return { id, fields };
}

/**
 * Validates a batch of live readings (POST /trips/{tripId}/readings). An invalid batch is refused
 * whole; unknown fields are ignored.
 * @returns {{ seq: number, startedAt: string, final: boolean, vehicle: { label: string|null, vin: string|null }|null,
 *   config: Record<string, unknown>|null, appVersion: string|null, samples: Array<{ t: number, v: Record<string, number> }> }}
 */
function parseReadings(body) {
  const read = fieldReader(body);
  if (!Object.hasOwn(body, 'seq') || body.seq === null) throw invalid('seq', 'O campo seq é obrigatório.');
  if (!Number.isInteger(body.seq) || body.seq < 0 || body.seq > MAX_READING_SEQ) {
    throw invalid('seq', `O campo seq deve ser um número inteiro de 0 a ${MAX_READING_SEQ} (o número do lote na viagem: 0, 1, 2…).`);
  }
  const startedAt = read.date('startedAt', { required: true });
  const final = read.flag('final') ?? false;
  let vehicle = null;
  const vehicleReader = read.object('vehicle');
  if (vehicleReader) {
    vehicle = { label: vehicleReader.text('label', TEXT_LIMITS.label), vin: vehicleReader.text('vin', TEXT_LIMITS.vin) };
    if (vehicle.label === null && vehicle.vin === null) vehicle = null;
  }
  let config = null;
  const configReader = read.object('config');
  if (configReader) {
    config = {
      fuel: configReader.choice('fuel', FUEL_CODES),
      ethanolShare: configReader.number('ethanolShare', { max: 1 }),
      displacementL: configReader.number('displacementL', { exclusiveMin: true, max: 20 }),
      ve: configReader.number('ve', { exclusiveMin: true, max: 2 }),
      correction: configReader.number('correction', { exclusiveMin: true, max: 10 }),
      pricePerUnit: configReader.number('pricePerUnit'),
      method: configReader.choice('method', CONFIG_METHODS),
    };
    for (const key of Object.keys(config)) if (config[key] === null) delete config[key];
  }
  const appVersion = read.text('appVersion', TEXT_LIMITS.appVersion);
  if (!Array.isArray(body.samples)) {
    throw invalid('samples', 'O campo samples é obrigatório: uma lista de leituras, por exemplo [{"t": 1765000000000, "v": {"0D": 42}}] (pode ser vazia).');
  }
  if (body.samples.length > MAX_READING_SAMPLES) {
    throw invalid('samples', `O campo samples pode ter no máximo ${MAX_READING_SAMPLES} leituras por lote; este tem ${body.samples.length}. Divida em lotes menores.`);
  }
  const samples = body.samples.map((sample, index) => parseSample(sample, `samples[${index}]`));
  return { seq: body.seq, startedAt, final, vehicle, config, appVersion, samples };
}

function parseSample(sample, at) {
  if (!isPlainObject(sample)) throw invalid(at, `Cada item de samples deve ser um objeto {"t": …, "v": {…}} (problema em ${at}).`);
  const { t, v } = sample;
  if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > MAX_EPOCH_MS) {
    throw invalid(`${at}.t`, `O campo ${at}.t deve ser o instante da leitura em milissegundos desde 1970 (por exemplo 1765000000000).`);
  }
  if (!isPlainObject(v)) throw invalid(`${at}.v`, `O campo ${at}.v deve ser um objeto com as leituras, por exemplo {"0D": 42}.`);
  const values = {};
  for (const [key, value] of Object.entries(v)) {
    if (!PID_KEY_REGEX.test(key)) {
      throw invalid(`${at}.v`, `A chave "${key.slice(0, 20)}" em ${at}.v não é um PID: use hexadecimal maiúsculo, de 2 a 4 dígitos, como "0D" ou "1001".`);
    }
    if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > MAX_NUMBER)) {
      throw invalid(`${at}.v.${key}`, `O valor de ${at}.v.${key} deve ser um número ou null quando a leitura falhou.`);
    }
    values[key] = value;
  }
  return { t, v: values };
}
