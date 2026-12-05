// Sends driving trips to the OBD Livre API (docs/API.md) and reads the calibration back.
// Trips wait in a local queue (localStorage) until the server confirms them, so nothing is lost
// while the phone cannot reach the server (in the car, away from home Wi-Fi…).
import { isAndroidApp, nativeHttp } from '../transport/android.js';

const CONFIG_KEY = 'obd-livre:sync-config';
const QUEUE_KEY = 'obd-livre:sync-queue';
const STATE_KEY = 'obd-livre:sync-state';
const MAX_QUEUE = 500;

/**
 * mode "api": the OBD Livre API (docs/API.md) — trips go to <url>/api/v1/trips.
 * mode "webhook": any HTTP endpoint (e.g. the user's own bot) — each trip is POSTed to <url> exactly
 * as typed, same JSON body; the token (optional) goes in "Authorization: Bearer".
 */
export const DEFAULT_SYNC_CONFIG = Object.freeze({ url: '', token: '', auto: true, mode: 'api' });

/** Error with a pt-BR message for the UI. code: NOT_CONFIGURED | NETWORK | AUTH | INVALID | SERVER | TIMEOUT */
export class SyncError extends Error {
  constructor(message, code, status = 0) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.status = status;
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

function writeJson(key, value) {
  try { storage()?.setItem(key, JSON.stringify(value)); } catch { /* storage full or unavailable */ }
}

// ------------------------------------------------------------------ configuration

/** Normalizes what the user typed: trims, adds http:// when missing, drops trailing slashes. */
export function normalizeUrl(input) {
  let url = String(input ?? '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  return url.replace(/\/+$/, '');
}

export function loadSyncConfig() {
  const c = readJson(CONFIG_KEY, {});
  return {
    url: typeof c.url === 'string' ? c.url : '',
    token: typeof c.token === 'string' ? c.token : '',
    auto: typeof c.auto === 'boolean' ? c.auto : DEFAULT_SYNC_CONFIG.auto,
    mode: c.mode === 'webhook' ? 'webhook' : 'api',
  };
}

export function saveSyncConfig(patch) {
  const next = { ...loadSyncConfig(), ...patch };
  next.url = normalizeUrl(next.url);
  next.token = String(next.token ?? '').trim();
  next.auto = !!next.auto;
  next.mode = next.mode === 'webhook' ? 'webhook' : 'api';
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

export function pendingTrips() {
  const q = readJson(QUEUE_KEY, []);
  return Array.isArray(q) ? q.filter((t) => t && typeof t.id === 'string') : [];
}

function saveQueue(q) {
  writeJson(QUEUE_KEY, q.slice(-MAX_QUEUE));
}

/** Adds (or replaces, by id) a trip waiting to be sent. */
export function queueTrip(trip) {
  if (!trip || typeof trip.id !== 'string') return;
  const q = pendingTrips().filter((t) => t.id !== trip.id);
  q.push(trip);
  saveQueue(q);
}

function removeQueued(id) {
  saveQueue(pendingTrips().filter((t) => t.id !== id));
}

export function syncState() {
  const s = readJson(STATE_KEY, {});
  return {
    lastSyncAt: typeof s.lastSyncAt === 'number' ? s.lastSyncAt : null,
    lastError: typeof s.lastError === 'string' ? s.lastError : null,
    lastSent: typeof s.lastSent === 'number' ? s.lastSent : 0,
  };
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

/**
 * One HTTP request to the API. Android app: native bridge (works with http:// servers on the local
 * network). Browser: fetch (the page and the server must allow it: https or localhost).
 * @returns {Promise<any>} parsed JSON body
 */
export async function request(method, path, { body, cfg = loadSyncConfig(), auth = true, timeoutMs = 15000, rawUrl = false } = {}) {
  if (!cfg.url) throw new SyncError('Informe o endereço do servidor em Ajustes → Integração.', 'NOT_CONFIGURED');
  if (auth && !cfg.token && !rawUrl) throw new SyncError('Informe o token do servidor em Ajustes → Integração.', 'NOT_CONFIGURED');
  const url = rawUrl ? normalizeUrl(cfg.url) : apiUrl(cfg.url, path);
  const headers = { Accept: 'application/json' };
  if (auth && cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (payload !== undefined) headers['Content-Type'] = 'application/json';

  let status = 0;
  let text = '';
  if (isAndroidApp() && typeof globalThis.AndroidNet?.request === 'function') {
    const r = await nativeHttp(method, url, headers, payload, timeoutMs);
    if (r.error || !r.status) {
      const timeout = /timeout|timed out/i.test(String(r.error));
      throw new SyncError(timeout
        ? 'O servidor não respondeu a tempo.'
        : 'Não foi possível alcançar o servidor. Confira o endereço e se o celular está na mesma rede (ou se o servidor está acessível pela internet).',
      timeout ? 'TIMEOUT' : 'NETWORK');
    }
    status = r.status;
    text = r.body || '';
  } else {
    if (typeof globalThis.fetch !== 'function') throw new SyncError('Este ambiente não consegue fazer requisições.', 'NETWORK');
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl?.abort(), timeoutMs);
    try {
      const res = await globalThis.fetch(url, { method, headers, body: payload, signal: ctrl?.signal });
      status = res.status;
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
  }

  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (status >= 200 && status < 300) return data ?? {};
  const serverMessage = data?.error?.message;
  const code = status === 401 ? 'AUTH' : status >= 400 && status < 500 ? 'INVALID' : 'SERVER';
  const known = rawUrl && status === 404 ? 'Endereço do webhook não encontrado (404). Confira a URL.' : STATUS_MESSAGES[status];
  throw new SyncError(known || serverMessage || `O servidor respondeu com erro ${status}.`, code, status);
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

let inFlight = null;

/**
 * Sends every queued trip, oldest first. Stops at the first network/auth/server error (the trip
 * stays queued); a trip the server rejects as invalid (400) is dropped so it cannot block the queue.
 * @returns {Promise<{ sent: number, dropped: number, pending: number, error: string|null, skipped?: boolean }>}
 */
export function syncNow() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const cfg = loadSyncConfig();
    const queue = pendingTrips();
    if (!isConfigured(cfg)) return { sent: 0, dropped: 0, pending: queue.length, error: null, skipped: true };
    let sent = 0;
    let dropped = 0;
    let error = null;
    const webhook = cfg.mode === 'webhook';
    for (const trip of queue) {
      try {
        if (webhook) await request('POST', '', { cfg, rawUrl: true, body: { type: 'trip', source: 'obd-livre', trip } });
        else await request('POST', '/trips', { body: trip, cfg });
        removeQueued(trip.id);
        sent++;
      } catch (err) {
        if (err?.code === 'INVALID' && err.status === 400) {
          removeQueued(trip.id);
          dropped++;
          continue;
        }
        error = err?.message || String(err);
        break;
      }
    }
    if (error) saveState({ lastError: error });
    else saveState({ lastError: null, lastSyncAt: Date.now(), lastSent: sent });
    return { sent, dropped, pending: pendingTrips().length, error };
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
