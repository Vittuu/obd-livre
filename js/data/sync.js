// Sends driving trips to the OBD Livre API (docs/API.md) or to a webhook, and reads the calibration back.
// Trips wait in a local queue (localStorage) until the server confirms them, so nothing is lost
// while the phone cannot reach the server (in the car, away from home Wi-Fi…). A trip is never
// deleted silently: one the server refuses for good (or that a full queue pushes out) moves to the
// rejected list, where the user sends it again or discards it (Ajustes → Integração).
import { isAndroidApp, nativeHttp } from '../transport/android.js';
import { CORRECTION_MIN, CORRECTION_MAX } from '../obd/fuel.js';
import { formatNumberBR } from './stats.js';

const CONFIG_KEY = 'obd-livre:sync-config';
const QUEUE_KEY = 'obd-livre:sync-queue';
const STATE_KEY = 'obd-livre:sync-state';
const REJECTED_KEY = 'obd-livre:sync-rejected';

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
 * Sends every queued trip, oldest first. A trip the server refuses for good (see isRejection) moves
 * to the rejected list with the server's reason, so it cannot block the queue; any other failure
 * (network, token, server, proxy) stops the run and keeps the trip queued. The run also stops when
 * the rejected list is full. `error` is what the run saved as lastError: the failure that stopped it,
 * or the rejection report when trips were refused and none was sent.
 * @returns {Promise<{ sent: number, dropped: number, pending: number, rejected: number,
 *   error: string|null, skipped?: boolean }>} dropped: moved to the rejected list in this run;
 *   rejected: total in the rejected list
 */
export function syncNow() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const cfg = loadSyncConfig();
    const queue = pendingTrips();
    if (!isConfigured(cfg)) return { sent: 0, dropped: 0, pending: queue.length, rejected: rejectedTrips().length, error: null, skipped: true };
    let sent = 0;
    let dropped = 0;
    let error = null;
    let last = null; // newest entry set aside in this run
    for (const trip of queue) {
      try {
        await sendTrip(trip, cfg);
        removeQueued(trip.id);
        sent++;
      } catch (err) {
        if (!isRejection(err, cfg.mode)) {
          error = err?.message || String(err);
          break;
        }
        if (rejectedTrips().length >= MAX_REJECTED) {
          error = REJECTED_FULL_MESSAGE;
          break;
        }
        const entry = { trip, message: err.serverText || err.message, status: err.status, at: Date.now() };
        if (!setAside([entry])) {
          error = STORAGE_FULL_MESSAGE;
          break;
        }
        removeQueued(trip.id);
        dropped++;
        last = entry;
      }
    }
    if (last) saveState({ lastRejected: { count: dropped, message: last.message, at: last.at } });
    if (!error && !sent && dropped) error = rejectionReport(dropped, last.message);
    if (error) saveState({ lastError: error });
    else saveState({ lastError: null, lastSyncAt: Date.now(), lastSent: sent });
    return { sent, dropped, pending: pendingTrips().length, rejected: rejectedTrips().length, error };
  })().finally(() => { inFlight = null; });
  return inFlight;
}

/** Calibration suggested by the server from real fill-ups (GET /calibration; API mode only). */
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
  if (!parts.length) {
    return { text: r?.rejected ? 'Nada na fila para enviar.' : 'Nada para enviar: todas as viagens já estão no servidor.', type: 'info' };
  }
  return { text: parts.join(' '), type: failure ? 'error' : refused ? 'warn' : 'ok' };
}

const UNIT_NAMES = { L: 'litros (L)', 'm³': 'm³ (GNV)' };

/** "L", "m³" (also "l", "m3"), another non-empty text as is, or null. */
function normalizeUnit(unit) {
  const s = typeof unit === 'string' ? unit.trim() : '';
  if (/^l$/i.test(s)) return 'L';
  if (/^m[³3]$/i.test(s)) return 'm³';
  return s || null;
}

/**
 * Checks the answer of GET /calibration before applying it: there must be a suggestion, in the unit
 * of the app's fuel (GNV → m³, the others → L) and inside CORRECTION_MIN..CORRECTION_MAX.
 * @param {object} c answer of fetchCalibration()
 * @param {{ fuel?: string, correction?: number }} [vehicle] app.settings.vehicle
 * @returns {{ ok: true, correction: number, current: number, message: string, warnings: string[] }
 *   | { ok: false, message: string }} message (pt-BR): the confirmation text, or why it cannot be
 *   applied; warnings: the server's warnings, to show with the confirmation
 */
export function checkCalibration(c, vehicle = {}) {
  const suggested = Number(c?.suggestedCorrection);
  if (!Number.isFinite(suggested) || suggested <= 0) {
    const reason = typeof c?.reason === 'string' && c.reason.trim() ? c.reason.trim() : '';
    return { ok: false, message: reason || 'O servidor ainda não tem dados para calibrar: são precisos dois tanques cheios com viagens registradas entre eles.' };
  }
  const appUnit = vehicle?.fuel === 'gnv' ? 'm³' : 'L';
  const unit = normalizeUnit(c.unit);
  if (!unit) return { ok: false, message: 'O servidor não informou a unidade da calibração (L ou m³). Atualize o servidor e tente de novo.' };
  if (unit !== appUnit) {
    return { ok: false, message: `A calibração do servidor foi calculada em ${UNIT_NAMES[unit] || unit}, mas o combustível do app é medido em ${UNIT_NAMES[appUnit]}. Confira o combustível em Consumo antes de calibrar.` };
  }
  if (suggested < CORRECTION_MIN || suggested > CORRECTION_MAX) {
    return { ok: false, message: `O servidor sugere ${formatNumberBR(suggested, 2)}, fora da faixa de ${formatNumberBR(CORRECTION_MIN, 1)} a ${formatNumberBR(CORRECTION_MAX, 0)}. Confira a cilindrada e o combustível em Consumo antes de calibrar.` };
  }
  const correction = Math.round(suggested * 1000) / 1000;
  const current = Number(vehicle?.correction) || 1;
  const intervals = Number.isInteger(c.basedOnIntervals) && c.basedOnIntervals > 0 ? c.basedOnIntervals : 1;
  const coverage = Number.isFinite(c.coverage) ? ` Cobertura dos trajetos: ${formatNumberBR(c.coverage * 100, 0)}%.` : '';
  const warnings = Array.isArray(c.warnings) ? c.warnings.filter((w) => typeof w === 'string' && w.trim()).map((w) => w.trim()) : [];
  return {
    ok: true,
    correction,
    current,
    warnings,
    message: `Com base em ${countText(intervals, 'intervalo', 'intervalos')} entre tanques cheios, o fator de correção vai de ${formatNumberBR(current, 3)} para ${formatNumberBR(correction, 3)}.${coverage}`,
  };
}
