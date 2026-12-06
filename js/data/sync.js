// Sends driving trips to the OBD Livre API (docs/API.md) or to a webhook, and reads back the vehicle
// settings the server derives from the fill-ups (fuel, ethanol share, price per litre and the
// calibration factor), applying them on their own.
// Trips wait in a local queue (localStorage) until the server confirms them, so nothing is lost
// while the phone cannot reach the server (in the car, away from home Wi-Fi…). A trip is never
// deleted silently: one the server refuses for good (or that a full queue pushes out) moves to the
// rejected list, where the user sends it again or discards it (Ajustes → Integração).
import { isAndroidApp, nativeHttp } from '../transport/android.js';
import { CORRECTION_MIN, CORRECTION_MAX, FUELS } from '../obd/fuel.js';
import { loadSettings, updateSettings } from './settings.js';
import { formatNumberBR } from './stats.js';

const CONFIG_KEY = 'obd-livre:sync-config';
const QUEUE_KEY = 'obd-livre:sync-queue';
const STATE_KEY = 'obd-livre:sync-state';
const REJECTED_KEY = 'obd-livre:sync-rejected';
const SERVER_SETTINGS_KEY = 'obd-livre:server-settings';

/** Most trips waiting in the queue: adding one more moves the oldest to the rejected list. */
export const MAX_QUEUE = 3000;
/** Most entries in the rejected list (the oldest is dropped first). */
export const MAX_REJECTED = 200;
/** The card warns when the queue holds more than this share of MAX_QUEUE. */
const QUEUE_WARN_RATIO = 0.8;
/** Longest server text kept with a rejected trip. */
const REJECTED_TEXT_MAX = 200;
/** Longest body excerpt in an error message. */
const ERROR_EXCERPT_MAX = 120;

const QUEUE_FULL_MESSAGE = 'Fila cheia: viagem antiga separada para não perder';
const REJECTED_FULL_MESSAGE = `A lista de viagens recusadas está cheia (${MAX_REJECTED}). Reenvie ou descarte as recusadas para continuar o envio.`;
const STORAGE_FULL_MESSAGE = 'Sem espaço no aparelho para guardar a viagem recusada; ela continua na fila.';

/** Webhook answers that mean "this trip will never be accepted as it is" (sending again cannot help). */
const WEBHOOK_REJECT_STATUSES = new Set([400, 409, 410, 413, 415, 422]);

/**
 * mode "api": the OBD Livre API (docs/API.md) — trips go to <url>/api/v1/trips.
 * mode "webhook": any HTTP endpoint (e.g. the user's own bot) — each trip is POSTed to <url> exactly
 * as typed, same JSON body; the token (optional) goes in "Authorization: Bearer".
 */
export const DEFAULT_SYNC_CONFIG = Object.freeze({ url: '', token: '', auto: true, mode: 'api' });

/**
 * Error with a pt-BR message for the UI. code: NOT_CONFIGURED | NETWORK | AUTH | INVALID | SERVER | TIMEOUT.
 * `status` is the HTTP status (0 when there was no answer). For an answer, `body` is the parsed JSON
 * (null when it was not JSON), `serverCode` and `field` come from the API's
 * { error: { code, message, field } }, and `serverText` is what the server said: its error message,
 * or the start of the body (max 200 chars; '' when the body was empty).
 */
export class SyncError extends Error {
  constructor(message, code, status = 0, { body = null, text = '' } = {}) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.status = status;
    this.body = body ?? null;
    const error = body && typeof body === 'object' ? body.error : null;
    this.serverCode = typeof error?.code === 'string' ? error.code : null;
    this.field = typeof error?.field === 'string' ? error.field : null;
    this.serverText = clip(apiErrorMessage(body), REJECTED_TEXT_MAX) || bodyExcerpt(text, REJECTED_TEXT_MAX);
  }
}

// ------------------------------------------------------------------ storage helpers

function storage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

function readJson(key, fallback) {
  try {
    const raw = storage()?.getItem(key);
    if (raw == null) return fallback;
    const v = JSON.parse(raw);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

/** @returns {boolean} false when the value could not be stored (storage full or unavailable) */
function writeJson(key, value) {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ configuration

/** API address as the user typed it: trims, adds http:// when missing, drops trailing slashes. */
export function normalizeUrl(input) {
  let url = String(input ?? '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  return url.replace(/\/+$/, '');
}

/** Webhook address: kept exactly as typed (its route may end with "/"); only trims and adds http:// when missing. */
export function normalizeWebhookUrl(input) {
  const url = String(input ?? '').trim();
  if (!url) return '';
  return /^https?:\/\//i.test(url) ? url : `http://${url}`;
}

/** Tokens never contain spaces: drops every whitespace and invisible mark (a token pasted from WhatsApp can break in the middle). */
function cleanToken(input) {
  return String(input ?? '').replace(/[\s\u200b-\u200f\u2060]+/g, '');
}

export function loadSyncConfig() {
  const c = readJson(CONFIG_KEY, {});
  return {
    url: typeof c.url === 'string' ? c.url : '',
    token: typeof c.token === 'string' ? cleanToken(c.token) : '',
    auto: typeof c.auto === 'boolean' ? c.auto : DEFAULT_SYNC_CONFIG.auto,
    mode: c.mode === 'webhook' ? 'webhook' : 'api',
  };
}

/**
 * Saves part of the configuration. A URL in the patch is normalized for the resulting mode (webhook:
 * as typed; API: normalizeUrl); changing only the mode keeps the stored URL as it is.
 */
export function saveSyncConfig(patch = {}) {
  const merged = { ...loadSyncConfig(), ...patch };
  const mode = merged.mode === 'webhook' ? 'webhook' : 'api';
  let url = typeof merged.url === 'string' ? merged.url : '';
  if (patch && Object.hasOwn(patch, 'url')) url = mode === 'webhook' ? normalizeWebhookUrl(patch.url) : normalizeUrl(patch.url);
  const next = { url, token: cleanToken(merged.token), auto: !!merged.auto, mode };
  writeJson(CONFIG_KEY, next);
  return next;
}

/** API mode needs URL + token; webhook mode only the URL (the token is optional there). */
export function isConfigured(cfg = loadSyncConfig()) {
  return cfg.mode === 'webhook' ? !!cfg.url : !!(cfg.url && cfg.token);
}

/** Joins the base URL (with or without /api/v1) and an API path such as "/trips". */
export function apiUrl(base, path) {
  const b = normalizeUrl(base);
  const root = /\/api\/v1$/i.test(b) ? b : `${b}/api/v1`;
  return `${root}${path.startsWith('/') ? path : `/${path}`}`;
}

// ------------------------------------------------------------------ queue

const isTrip = (t) => !!t && typeof t === 'object' && typeof t.id === 'string';

export function pendingTrips() {
  const q = readJson(QUEUE_KEY, []);
  return Array.isArray(q) ? q.filter(isTrip) : [];
}

const isNearlyFull = (pending, max) => pending > max * QUEUE_WARN_RATIO;

/** How full the queue is: { pending, max, nearlyFull } (nearlyFull above 80% of max). */
export function queueStatus() {
  const pending = pendingTrips().length;
  return { pending, max: MAX_QUEUE, nearlyFull: isNearlyFull(pending, MAX_QUEUE) };
}

/**
 * Adds (or replaces, by id) a trip waiting to be sent. On a full queue the oldest trips move to the
 * rejected list ("Fila cheia…"), where they can still be sent later.
 * @returns {boolean} false when the trip is invalid or could not be stored
 */
export function queueTrip(trip) {
  if (!isTrip(trip)) return false;
  const q = pendingTrips().filter((t) => t.id !== trip.id);
  q.push(trip);
  const extra = q.length - MAX_QUEUE;
  if (extra > 0) {
    const at = Date.now();
    // Kept in the queue (over the cap) if the rejected list cannot be written: never lost.
    if (setAside(q.slice(0, extra).map((t) => ({ trip: t, message: QUEUE_FULL_MESSAGE, status: 0, at })))) q.splice(0, extra);
  }
  return writeJson(QUEUE_KEY, q);
}

function removeQueued(id) {
  return writeJson(QUEUE_KEY, pendingTrips().filter((t) => t.id !== id));
}

// ------------------------------------------------------------------ rejected trips

/**
 * Trips set aside, oldest first: refused by the server for good, or pushed out of a full queue.
 * @returns {{ trip: object, message: string, status: number, at: number }[]} message: what the server
 *   said (or why it was set aside); status: HTTP status, 0 = full queue; at: epoch ms
 */
export function rejectedTrips() {
  const list = readJson(REJECTED_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter((r) => r && isTrip(r.trip)).map((r) => ({
    trip: r.trip,
    message: typeof r.message === 'string' ? r.message : '',
    status: Number.isInteger(r.status) ? r.status : 0,
    at: typeof r.at === 'number' ? r.at : 0,
  }));
}

/** Adds entries to the rejected list (an entry for the same trip id is replaced), keeping the newest MAX_REJECTED. */
function setAside(entries) {
  const ids = new Set(entries.map((e) => e.trip.id));
  const list = rejectedTrips().filter((r) => !ids.has(r.trip.id)).concat(entries);
  return writeJson(REJECTED_KEY, list.slice(-MAX_REJECTED));
}

/**
 * Moves every rejected trip back to the end of the queue (same ids, so the API updates the trip
 * instead of duplicating it) and empties the list. Call syncNow() afterwards to send them. The queue
 * may go over MAX_QUEUE by these trips; the next queueTrip() sets the oldest aside again.
 * @returns {number} trips moved back (0 when the list was empty or the queue could not be written)
 */
export function retryRejected() {
  const list = rejectedTrips();
  if (!list.length) return 0;
  const ids = new Set(list.map((r) => r.trip.id));
  const q = pendingTrips().filter((t) => !ids.has(t.id)).concat(list.map((r) => r.trip));
  if (!writeJson(QUEUE_KEY, q)) return 0;
  forgetRejected();
  return list.length;
}

/** Discards every rejected trip: they are never sent. @returns {number} trips discarded */
export function clearRejected() {
  const n = rejectedTrips().length;
  forgetRejected();
  return n;
}

/** Empties the rejected list and the state that reported it. */
function forgetRejected() {
  try { storage()?.removeItem(REJECTED_KEY); } catch { /* unavailable */ }
  const st = syncState();
  const patch = { lastRejected: null };
  if (st.lastRejected && st.lastError === rejectionReport(st.lastRejected.count, st.lastRejected.message)) patch.lastError = null;
  saveState(patch);
}

// ------------------------------------------------------------------ state

/**
 * @returns {{ lastSyncAt: number|null, lastError: string|null, lastSent: number,
 *   lastRejected: { count: number, message: string, at: number }|null }} lastRejected: the trips the
 *   last run that refused any set aside (count, newest server message, epoch ms); null after the
 *   rejected list is emptied
 */
export function syncState() {
  const s = readJson(STATE_KEY, {});
  return {
    lastSyncAt: typeof s.lastSyncAt === 'number' ? s.lastSyncAt : null,
    lastError: typeof s.lastError === 'string' ? s.lastError : null,
    lastSent: typeof s.lastSent === 'number' ? s.lastSent : 0,
    lastRejected: readLastRejected(s.lastRejected),
  };
}

function readLastRejected(r) {
  if (!r || typeof r !== 'object' || !Number.isInteger(r.count) || r.count < 1) return null;
  return { count: r.count, message: typeof r.message === 'string' ? r.message : '', at: typeof r.at === 'number' ? r.at : 0 };
}

function saveState(patch) {
  writeJson(STATE_KEY, { ...syncState(), ...patch });
}

// ------------------------------------------------------------------ HTTP

const STATUS_MESSAGES = {
  401: 'O servidor recusou o token. Confira o token em Ajustes → Integração.',
  404: 'Endereço encontrado, mas não é a OBD Livre API (confira a porta e o caminho).',
  413: 'Dados grandes demais para o servidor.',
};

/** Cuts a text to `max` chars, ending with "…" when it was longer. */
function clip(text, max) {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

const HTML_ENTITIES = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

/** The start of a response body as one line of plain text (HTML tags removed), at most `max` chars. */
function bodyExcerpt(text, max) {
  let s = String(text ?? '').slice(0, 20000);
  if (/^\s*</.test(s)) {
    s = s.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<[^>]*>/g, ' ')
      .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (m) => HTML_ENTITIES[m]);
  }
  return clip(s.replace(/\s+/g, ' '), max);
}

/** The pt-BR message of an OBD Livre API error body ({ error: { code, message } }), or ''. */
function apiErrorMessage(data) {
  const m = data && typeof data === 'object' ? data.error?.message : null;
  return typeof m === 'string' ? m.trim() : '';
}

/** Message for a non-2xx answer: a known pt-BR text, the API's message, or the status with the start of the body. */
function httpErrorMessage(status, data, text, webhook) {
  if (webhook && status === 404) return 'Endereço do webhook não encontrado (404). Confira a URL.';
  if (STATUS_MESSAGES[status]) return STATUS_MESSAGES[status];
  if (status >= 300 && status < 400) return `O endereço redireciona para outro (código ${status}). Use o endereço final, por exemplo começando com https://.`;
  const server = apiErrorMessage(data);
  if (server) return server;
  const excerpt = bodyExcerpt(text, ERROR_EXCERPT_MAX);
  return excerpt ? `O servidor respondeu com erro ${status}: ${excerpt}` : `O servidor respondeu com erro ${status}.`;
}

/**
 * One HTTP request to the API. Android app: native bridge (works with http:// servers on the local
 * network). Browser: fetch (the page and the server must allow it: https or localhost).
 * @returns {Promise<any>} parsed JSON body
 */
export async function request(method, path, { body, cfg = loadSyncConfig(), auth = true, timeoutMs = 15000, rawUrl = false } = {}) {
  const token = cleanToken(cfg.token);
  if (!cfg.url) throw new SyncError('Informe o endereço do servidor em Ajustes → Integração.', 'NOT_CONFIGURED');
  if (auth && !token && !rawUrl) throw new SyncError('Informe o token do servidor em Ajustes → Integração.', 'NOT_CONFIGURED');
  const url = rawUrl ? normalizeWebhookUrl(cfg.url) : apiUrl(cfg.url, path);
  const headers = { Accept: 'application/json' };
  if (auth && token) headers.Authorization = `Bearer ${token}`;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (payload !== undefined) headers['Content-Type'] = 'application/json';

  let status = 0;
  let text = '';
  if (isAndroidApp() && typeof globalThis.AndroidNet?.request === 'function') {
    const r = await nativeHttp(method, url, headers, payload, timeoutMs);
    if (r.error || !r.status) {
      const timeout = /timeout|timed out/i.test(String(r.error));
      // A Windows firewall drops the packets (timeout); a closed server refuses them (network error).
      throw new SyncError(timeout
        ? 'O servidor não respondeu a tempo. Confira se o PC está ligado com o servidor aberto e, no Windows, se a rede Wi-Fi está como "Rede privada" (numa rede pública o firewall bloqueia o celular).'
        : 'Não foi possível alcançar o servidor. Confira o endereço, se o servidor está aberto no PC e se o celular está na mesma rede Wi-Fi (ou no Tailscale).',
      timeout ? 'TIMEOUT' : 'NETWORK');
    }
    status = r.status;
    text = r.body || '';
  } else {
    if (typeof globalThis.fetch !== 'function') throw new SyncError('Este ambiente não consegue fazer requisições.', 'NETWORK');
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl?.abort(), timeoutMs);
    let res;
    try {
      res = await globalThis.fetch(url, { method, headers, body: payload, signal: ctrl?.signal });
      text = await res.text();
    } catch (err) {
      const timeout = err?.name === 'AbortError';
      throw new SyncError(timeout
        ? 'O servidor não respondeu a tempo.'
        : 'Não foi possível alcançar o servidor. Confira o endereço (no navegador, use https ou abra o app por localhost).',
      timeout ? 'TIMEOUT' : 'NETWORK');
    } finally {
      clearTimeout(timer);
    }
    // A followed 301/302 turns the POST into a GET: the final address may answer 200 without ever
    // receiving the trip, so a redirect is never taken as a success.
    if (res.redirected) {
      throw new SyncError(`O endereço redireciona${res.url ? ` para ${res.url}` : ''}. Use o endereço final em Ajustes → Integração (por exemplo, com https://).`, 'INVALID');
    }
    status = res.status;
  }

  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (status >= 200 && status < 300) return data ?? {};
  const code = status === 401 ? 'AUTH' : status >= 400 && status < 500 ? 'INVALID' : 'SERVER';
  throw new SyncError(httpErrorMessage(status, data, text, rawUrl), code, status, { body: data, text });
}

// ------------------------------------------------------------------ operations

/**
 * API mode: checks the address (health) and the token (an authenticated read).
 * Webhook mode: sends a small test message ({ "type": "ping", "source": "obd-livre" }).
 */
export async function testConnection(cfg = loadSyncConfig()) {
  if (cfg.mode === 'webhook') {
    await request('POST', '', { cfg, rawUrl: true, body: { type: 'ping', source: 'obd-livre', sentAt: new Date().toISOString() } });
    return { ok: true, version: null };
  }
  const health = await request('GET', '/health', { cfg, auth: false });
  if (health?.service && health.service !== 'obd-livre-api') {
    throw new SyncError('O endereço respondeu, mas não é a OBD Livre API.', 'INVALID');
  }
  await request('GET', '/trips?limit=1', { cfg });
  return { ok: true, version: health?.version || null };
}

function sendTrip(trip, cfg) {
  return cfg.mode === 'webhook'
    ? request('POST', '', { cfg, rawUrl: true, body: { type: 'trip', source: 'obd-livre', trip } })
    : request('POST', '/trips', { body: trip, cfg });
}

/**
 * True when the server refused this trip for good, so sending it again cannot help. API: only its own
 * validation error (400 + error.code "validation_error"); any other answer may come from a proxy or the
 * wrong service. Webhook: permanent client errors (400, 409, 410, 413, 415, 422).
 */
function isRejection(err, mode) {
  if (!(err instanceof SyncError) || !err.status) return false;
  if (mode === 'webhook') return WEBHOOK_REJECT_STATUSES.has(err.status);
  return err.status === 400 && err.serverCode === 'validation_error';
}

let inFlight = null;

/**
 * Sends every queued trip, oldest first, and then reads the vehicle settings the server derives from
 * the fill-ups (API mode), applying them on their own. A trip the server refuses for good (see
 * isRejection) moves to the rejected list with the server's reason, so it cannot block the queue; any
 * other failure (network, token, server, proxy) stops the run and keeps the trip queued. The run also
 * stops when the rejected list is full. `error` is what the run saved as lastError: the failure that
 * stopped it, or the rejection report when trips were refused and none was sent. Reading the settings
 * is secondary: it is skipped when the sending already failed, and a failure there changes nothing and
 * is never reported as an error of the queue.
 * @returns {Promise<{ sent: number, dropped: number, pending: number, rejected: number,
 *   error: string|null, vehicle: { applied: boolean, version: string|null, changes: string[],
 *   patch: object, skipped?: boolean }|null, skipped?: boolean }>} dropped: moved to the rejected
 *   list in this run; rejected: total in the rejected list; vehicle: what the server's settings
 *   changed (null when they were not read)
 */
export function syncNow() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const cfg = loadSyncConfig();
    const queue = pendingTrips();
    if (!isConfigured(cfg)) {
      return { sent: 0, dropped: 0, pending: queue.length, rejected: rejectedTrips().length, error: null, vehicle: null, skipped: true };
    }
    let sent = 0;
    let dropped = 0;
    let error = null;
    let halted = false; // the run stopped: the server is unreachable or the rejected list is full
    let last = null; // newest entry set aside in this run
    for (const trip of queue) {
      try {
        await sendTrip(trip, cfg);
        removeQueued(trip.id);
        sent++;
      } catch (err) {
        if (!isRejection(err, cfg.mode)) {
          error = err?.message || String(err);
          halted = true;
          break;
        }
        if (rejectedTrips().length >= MAX_REJECTED) {
          error = REJECTED_FULL_MESSAGE;
          halted = true;
          break;
        }
        const entry = { trip, message: err.serverText || err.message, status: err.status, at: Date.now() };
        if (!setAside([entry])) {
          error = STORAGE_FULL_MESSAGE;
          halted = true;
          break;
        }
        removeQueued(trip.id);
        dropped++;
        last = entry;
      }
    }
    let vehicle = null;
    if (!halted) {
      try {
        vehicle = await pullServerSettings(cfg);
      } catch {
        vehicle = null; // the settings are secondary: the queue is what matters
      }
    }
    if (last) saveState({ lastRejected: { count: dropped, message: last.message, at: last.at } });
    if (!error && !sent && dropped) error = rejectionReport(dropped, last.message);
    // "Último envio" is about trips: a run of the cycle with the queue already empty (which only
    // reads the settings) clears a previous error, but is not a send.
    if (error) saveState({ lastError: error });
    else if (sent) saveState({ lastError: null, lastSyncAt: Date.now(), lastSent: sent });
    else saveState({ lastError: null });
    return { sent, dropped, pending: pendingTrips().length, rejected: rejectedTrips().length, error, vehicle };
  })().finally(() => { inFlight = null; });
  return inFlight;
}

// ------------------------------------------------------------------ settings decided by the server

/**
 * Fields of `settings.vehicle` the server decides, from the fill-ups the bot registers
 * (docs/API.md, GET /vehicle-settings). The server always wins: there is no conflict resolution,
 * and a value it publishes replaces the local one on the next sync.
 */
export const SERVER_VEHICLE_FIELDS = Object.freeze(['fuel', 'ethanolShare', 'pricePerUnit', 'correction']);

/** pt-BR name of each of those fields, for the Integração card. */
export const SERVER_VEHICLE_LABELS = Object.freeze({
  fuel: 'Combustível',
  ethanolShare: 'Etanol no tanque',
  pricePerUnit: 'Preço por litro',
  correction: 'Fator de correção',
});

/**
 * The settings the server decided and this app already applied, or null before the first one.
 * @returns {{ version: string, at: number, vehicle: Record<string, any>,
 *   reasons: Record<string, string>, warnings: string[] }|null}
 */
export function appliedServerSettings() {
  const r = readJson(SERVER_SETTINGS_KEY, null);
  if (!r || typeof r !== 'object' || typeof r.version !== 'string' || !r.version) return null;
  return {
    version: r.version,
    at: typeof r.at === 'number' ? r.at : 0,
    vehicle: r.vehicle && typeof r.vehicle === 'object' ? r.vehicle : {},
    reasons: r.reasons && typeof r.reasons === 'object' ? r.reasons : {},
    warnings: Array.isArray(r.warnings) ? r.warnings.filter((w) => typeof w === 'string') : [],
  };
}

/** Only the values the app can really use: anything else is dropped (the server may be newer). */
function readServerVehicle(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  if (typeof v.fuel === 'string' && Object.hasOwn(FUELS, v.fuel)) out.fuel = v.fuel;
  const share = n(v.ethanolShare);
  if (share !== null && share >= 0 && share <= 1) out.ethanolShare = share;
  const price = n(v.pricePerUnit);
  if (price !== null && price > 0 && price <= 1000) out.pricePerUnit = price;
  const correction = n(v.correction);
  if (correction !== null && correction >= CORRECTION_MIN && correction <= CORRECTION_MAX) out.correction = correction;
  return out;
}

function readTexts(value) {
  if (!value || typeof value !== 'object') return {};
  const out = {};
  for (const key of SERVER_VEHICLE_FIELDS) if (typeof value[key] === 'string' && value[key].trim()) out[key] = value[key].trim();
  return out;
}

/** "Gasolina comum/aditivada (E30)", "65%", "R$ 6,29", "1,109" or "não definido". */
export function formatVehicleValue(key, value) {
  if (value === null || value === undefined || value === '') return 'não definido';
  if (key === 'fuel') return FUELS[value]?.label ?? String(value);
  if (key === 'ethanolShare') return `${formatNumberBR(value * 100, 0)}%`;
  if (key === 'pricePerUnit') return `R$ ${formatNumberBR(value, 2)}`;
  if (key === 'correction') return formatNumberBR(value, 3);
  return String(value);
}

/**
 * What to do with an answer of GET /vehicle-settings, without touching anything: the version, the
 * values the app accepts and what would change. `isNew` is false while the version is the one
 * already applied — between fill-ups nothing changes, so the app stays quiet.
 * @param {object} data answer of GET /vehicle-settings
 * @param {{ appliedVersion?: string|null, vehicle?: object }} [current]
 * @returns {{ version: string|null, isNew: boolean, patch: Record<string, any>, changes: string[],
 *   reasons: Record<string, string>, warnings: string[] }} changes: pt-BR lines "Campo: antes → depois"
 */
export function planServerSettings(data, { appliedVersion = appliedServerSettings()?.version ?? null, vehicle = loadSettings().vehicle } = {}) {
  const version = typeof data?.version === 'string' && data.version ? data.version : null;
  const patch = readServerVehicle(data?.vehicle);
  // A factor measured in m³ (GNV) must never be applied to a car running on litres, and vice versa.
  const factorUnit = normalizeUnit(data?.correctionUnit);
  const appUnit = (patch.fuel ?? vehicle?.fuel) === 'gnv' ? 'm³' : 'L';
  if (Object.hasOwn(patch, 'correction') && factorUnit !== null && factorUnit !== appUnit) delete patch.correction;
  const reasons = readTexts(data?.reasons);
  const warnings = Array.isArray(data?.warnings) ? data.warnings.filter((w) => typeof w === 'string' && w.trim()).map((w) => w.trim()) : [];
  const isNew = !!version && version !== appliedVersion;
  const changes = [];
  if (isNew) {
    for (const key of SERVER_VEHICLE_FIELDS) {
      if (!Object.hasOwn(patch, key) || patch[key] === vehicle?.[key]) continue;
      changes.push(`${SERVER_VEHICLE_LABELS[key]}: ${formatVehicleValue(key, vehicle?.[key])} → ${formatVehicleValue(key, patch[key])}`);
    }
  }
  return { version, isNew, patch, changes, reasons, warnings };
}

/**
 * Applies an answer of GET /vehicle-settings: saves the values in the settings and remembers the
 * version, so the next syncs do nothing until the server has news. The server always wins — a value
 * the user changed in the app goes back to the server's on the next change there.
 * @param {object} data answer of GET /vehicle-settings
 * @returns {{ applied: boolean, version: string|null, changes: string[], patch: Record<string, any> }}
 */
export function applyServerSettings(data) {
  const plan = planServerSettings(data);
  if (!plan.isNew) return { applied: false, version: plan.version, changes: [], patch: {} };
  if (Object.keys(plan.patch).length > 0) updateSettings({ vehicle: plan.patch });
  writeJson(SERVER_SETTINGS_KEY, {
    version: plan.version,
    at: Date.now(),
    vehicle: plan.patch,
    reasons: plan.reasons,
    warnings: plan.warnings,
  });
  return { applied: true, version: plan.version, changes: plan.changes, patch: plan.patch };
}

/**
 * Reads GET /vehicle-settings and applies it (API mode only). Called by {@link syncNow}, so it runs
 * in the cycle the app already has: at the end of each drive, when the queue is sent and in the
 * background check while the app is open.
 * @returns {Promise<{ applied: boolean, version: string|null, changes: string[],
 *   patch: Record<string, any>, skipped?: boolean }>}
 */
export async function pullServerSettings(cfg = loadSyncConfig()) {
  if (cfg.mode !== 'api' || !isConfigured(cfg)) return { applied: false, version: null, changes: [], patch: {}, skipped: true };
  return applyServerSettings(await request('GET', '/vehicle-settings', { cfg }));
}

/**
 * Text for the Integração card about the settings the server decides: which ones came from the
 * server, when, and why each value is what it is.
 * @param {{ record?: ReturnType<typeof appliedServerSettings>, vehicle?: object,
 *   formatDate?: (ms: number) => string }} [data]
 * @returns {{ line: string, items: { label: string, value: string, reason: string }[], warnings: string[] }}
 */
export function describeServerSettings({
  record = appliedServerSettings(),
  vehicle = loadSettings().vehicle,
  formatDate = (ms) => new Date(ms).toLocaleString('pt-BR'),
} = {}) {
  const fields = SERVER_VEHICLE_FIELDS.filter((key) => record && Object.hasOwn(record.vehicle, key));
  const items = fields.map((key) => ({
    label: SERVER_VEHICLE_LABELS[key],
    value: formatVehicleValue(key, record.vehicle[key]),
    reason: record.reasons[key] || '',
  }));
  if (!record) {
    return {
      line: 'O servidor ainda não mandou ajustes do veículo. Quando houver abastecimentos registrados, ele passa a definir o combustível, o etanol no tanque, o preço por litro e o fator de correção, e o app aplica sozinho.',
      items: [],
      warnings: [],
    };
  }
  const changed = fields.filter((key) => record.vehicle[key] !== vehicle?.[key]);
  const line = items.length
    ? `${items.length === 1 ? 'Ajuste vindo' : 'Ajustes vindos'} do servidor em ${formatDate(record.at)}, pelos abastecimentos registrados. ` +
      'Você pode mudar esses valores aqui no app, mas o servidor sobrepõe na próxima sincronização depois de um novo abastecimento.' +
      (changed.length ? ` Agora ${changed.length === 1 ? 'um deles está' : `${changed.length} deles estão`} diferente do que o servidor mandou.` : '')
    : `O servidor conferiu os ajustes em ${formatDate(record.at)}, mas os abastecimentos ainda não dizem nenhum deles: os valores do app ficam como estão.`;
  return { line, items, warnings: record.warnings };
}

/**
 * Calibration suggested by the server from real fill-ups (GET /calibration; API mode only). The app
 * no longer asks the user to apply it: the factor arrives with the other settings in
 * {@link pullServerSettings} and is applied on its own. This stays as the way to read the whole
 * answer (the intervals it used and its warnings) when something has to be shown or checked.
 */
export function fetchCalibration(cfg = loadSyncConfig()) {
  if (cfg.mode === 'webhook') {
    return Promise.reject(new SyncError('A calibração automática só existe com a OBD Livre API (no modo webhook, quem guarda os dados é o seu bot).', 'NOT_CONFIGURED'));
  }
  return request('GET', '/calibration', { cfg });
}

// ------------------------------------------------------------------ texts for the Integração card

/** "1 viagem enviada" / "2.450 viagens enviadas" */
function countText(n, one, many) {
  return `${formatNumberBR(n)} ${n === 1 ? one : many}`;
}

/** Ends a text with a period unless it already ends with punctuation. */
function sentence(text) {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/** "2 viagens recusadas pelo servidor: <message>" */
function rejectionReport(count, message) {
  const head = `${countText(count, 'viagem recusada', 'viagens recusadas')} pelo servidor`;
  return message ? `${head}: ${message}` : head;
}

/**
 * Status text for the rejected list, or null when it is empty: the trips the server refused (with
 * the newest reason) and the ones set aside because the queue was full.
 * @param {{ status: number, message: string }[]} [list] defaults to rejectedTrips()
 */
export function describeRejected(list = rejectedTrips()) {
  if (!Array.isArray(list) || !list.length) return null;
  const refused = list.filter((r) => r?.status > 0);
  const parts = [];
  if (refused.length) parts.push(sentence(rejectionReport(refused.length, refused.at(-1).message)));
  const full = list.length - refused.length;
  if (full) parts.push(`${countText(full, 'viagem antiga separada', 'viagens antigas separadas')} porque a fila encheu.`);
  return parts.join(' ');
}

function queueWarning(pending, max) {
  if (!isNearlyFull(pending, max)) return null;
  return `${pending >= max ? 'Fila cheia' : 'Fila quase cheia'}: ${formatNumberBR(pending)} de ${formatNumberBR(max)} viagens aguardando envio. Conecte-se ao servidor para enviá-las.`;
}

/**
 * Texts for the status area of the Integração card. The defaults read the stored queue, rejected
 * list and state.
 * @param {{ pending?: number, max?: number, rejected?: { status: number, message: string }[],
 *   state?: ReturnType<typeof syncState>, formatDate?: (ms: number) => string }} [data]
 * @returns {{ line: string, error: boolean, warning: string|null, rejected: string|null }}
 *   line: queue, last send and last error ("Último erro" is left out when `rejected` already tells
 *   it); error: the line shows an error; warning: queue above 80% of max; rejected: describeRejected()
 */
export function describeSyncStatus({
  pending = pendingTrips().length,
  max = MAX_QUEUE,
  rejected = rejectedTrips(),
  state = syncState(),
  formatDate = (ms) => new Date(ms).toLocaleString('pt-BR'),
} = {}) {
  const parts = [pending ? `${countText(pending, 'viagem aguardando', 'viagens aguardando')} envio` : 'Nenhuma viagem aguardando envio'];
  if (state.lastSyncAt) parts.push(`último envio ${formatDate(state.lastSyncAt)}`);
  const rejectedText = describeRejected(rejected);
  const told = !!rejectedText && !!state.lastRejected
    && state.lastError === rejectionReport(state.lastRejected.count, state.lastRejected.message);
  const error = state.lastError && !told ? state.lastError : null;
  return {
    line: parts.join(' · ') + (error ? `. Último erro: ${error}` : '.'),
    error: !!error,
    warning: queueWarning(pending, max),
    rejected: rejectedText,
  };
}

/**
 * Toast for the result of syncNow() (buttons "Enviar agora" and "Reenviar recusadas").
 * @param {{ sent?: number, dropped?: number, rejected?: number, error?: string|null, skipped?: boolean }} r
 * @param {{ message: string }|null} [lastRejected] what that run set aside (syncState().lastRejected)
 * @returns {{ text: string, type: 'ok'|'info'|'warn'|'error' }}
 */
export function describeSyncResult(r, lastRejected = syncState().lastRejected) {
  if (r?.skipped) return { text: 'Informe o servidor em Ajustes → Integração para enviar as viagens.', type: 'warn' };
  const sent = r?.sent || 0;
  const dropped = r?.dropped || 0;
  // A run with refusals only has their report as its error: say it once.
  const isReport = !!(dropped && r?.error?.startsWith(rejectionReport(dropped, '')));
  const refused = !dropped ? null : isReport ? r.error : rejectionReport(dropped, lastRejected?.message || '');
  const failure = r?.error && !isReport ? r.error : null;
  const parts = [];
  if (sent) parts.push(`${countText(sent, 'viagem enviada', 'viagens enviadas')}.`);
  if (refused) parts.push(sentence(refused));
  if (failure) parts.push(failure);
  // Settings the server decided and the app applied on its own: the user has to know what changed.
  const applied = r?.vehicle?.applied ? r.vehicle.changes : [];
  if (applied.length) parts.push(`Ajustes do servidor aplicados — ${applied.join('; ')}.`);
  if (!parts.length) {
    return { text: r?.rejected ? 'Nada na fila para enviar.' : 'Nada para enviar: todas as viagens já estão no servidor.', type: 'info' };
  }
  return { text: parts.join(' '), type: failure ? 'error' : refused ? 'warn' : 'ok' };
}

/** "L", "m³" (also "l", "m3"), another non-empty text as is, or null. */
function normalizeUnit(unit) {
  const s = typeof unit === 'string' ? unit.trim() : '';
  if (/^l$/i.test(s)) return 'L';
  if (/^m[³3]$/i.test(s)) return 'm³';
  return s || null;
}
