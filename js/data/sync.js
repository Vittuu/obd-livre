// Talks to the OBD Livre API (docs/API.md): the address and token, one HTTP request (through the
// native bridge inside the Android app), the connection test, and the vehicle settings the server
// derives from the fill-ups (fuel, ethanol share, price per litre and the calibration factor), which
// the app applies on its own. The live readings go out through js/data/streamer.js; nothing waits
// on the phone's disk.
import { isAndroidApp, nativeHttp } from '../transport/android.js';
import { CORRECTION_MIN, CORRECTION_MAX, FUELS } from '../obd/fuel.js';
import { loadSettings, updateSettings } from './settings.js';
import { formatNumberBR } from './stats.js';

const CONFIG_KEY = 'obd-livre:sync-config';
const SERVER_SETTINGS_KEY = 'obd-livre:server-settings';

/** Longest server text kept with an error. */
const SERVER_TEXT_MAX = 200;
/** Longest body excerpt in an error message. */
const ERROR_EXCERPT_MAX = 120;

/** Address and token of the OBD Livre API. */
export const DEFAULT_SYNC_CONFIG = Object.freeze({ url: '', token: '' });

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
    this.serverText = clip(apiErrorMessage(body), SERVER_TEXT_MAX) || bodyExcerpt(text, SERVER_TEXT_MAX);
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

/** Tokens never contain spaces: drops every whitespace and invisible mark (a token pasted from WhatsApp can break in the middle). */
function cleanToken(input) {
  return String(input ?? '').replace(/[\s\u200b-\u200f\u2060]+/g, '');
}

export function loadSyncConfig() {
  const c = readJson(CONFIG_KEY, {});
  return {
    url: typeof c.url === 'string' ? c.url : '',
    token: typeof c.token === 'string' ? cleanToken(c.token) : '',
  };
}

/** Saves part of the configuration (a URL in the patch is normalized: normalizeUrl). */
export function saveSyncConfig(patch = {}) {
  const merged = { ...loadSyncConfig(), ...patch };
  let url = typeof merged.url === 'string' ? merged.url : '';
  if (patch && Object.hasOwn(patch, 'url')) url = normalizeUrl(patch.url);
  const next = { url, token: cleanToken(merged.token) };
  writeJson(CONFIG_KEY, next);
  return next;
}

/** The API needs the address and the token. */
export function isConfigured(cfg = loadSyncConfig()) {
  return !!(cfg?.url && cfg?.token);
}

/** Joins the base URL (with or without /api/v1) and an API path such as "/trips". */
export function apiUrl(base, path) {
  const b = normalizeUrl(base);
  const root = /\/api\/v1$/i.test(b) ? b : `${b}/api/v1`;
  return `${root}${path.startsWith('/') ? path : `/${path}`}`;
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
function httpErrorMessage(status, data, text) {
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
export async function request(method, path, { body, cfg = loadSyncConfig(), auth = true, timeoutMs = 15000 } = {}) {
  const token = cleanToken(cfg.token);
  if (!cfg.url) throw new SyncError('Informe o endereço do servidor em Ajustes → Integração.', 'NOT_CONFIGURED');
  if (auth && !token) throw new SyncError('Informe o token do servidor em Ajustes → Integração.', 'NOT_CONFIGURED');
  const url = apiUrl(cfg.url, path);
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
  throw new SyncError(httpErrorMessage(status, data, text), code, status, { body: data, text });
}

// ------------------------------------------------------------------ operations

/** Checks the address (health) and the token (an authenticated read). */
export async function testConnection(cfg = loadSyncConfig()) {
  const health = await request('GET', '/health', { cfg, auth: false });
  if (health?.service && health.service !== 'obd-livre-api') {
    throw new SyncError('O endereço respondeu, mas não é a OBD Livre API.', 'INVALID');
  }
  await request('GET', '/trips?limit=1', { cfg });
  return { ok: true, version: health?.version || null };
}

// ------------------------------------------------------------------ settings decided by the server

/**
 * Fields of `settings.vehicle` the server decides, from the fill-ups the bot registers
 * (docs/API.md, GET /vehicle-settings). The server always wins: there is no conflict resolution,
 * and a value it publishes replaces the local one on the next read.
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
 * Reads GET /vehicle-settings and applies it. App#sync calls it at the end of each drive and in the
 * background check while the app is open.
 * @returns {Promise<{ applied: boolean, version: string|null, changes: string[],
 *   patch: Record<string, any>, skipped?: boolean }>}
 */
export async function pullServerSettings(cfg = loadSyncConfig()) {
  if (!isConfigured(cfg)) return { applied: false, version: null, changes: [], patch: {}, skipped: true };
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
 * Calibration suggested by the server from real fill-ups (GET /calibration). The app
 * no longer asks the user to apply it: the factor arrives with the other settings in
 * {@link pullServerSettings} and is applied on its own. This stays as the way to read the whole
 * answer (the intervals it used and its warnings) when something has to be shown or checked.
 */
export function fetchCalibration(cfg = loadSyncConfig()) {
  return request('GET', '/calibration', { cfg });
}

/** "L", "m³" (also "l", "m3"), another non-empty text as is, or null. */
function normalizeUnit(unit) {
  const s = typeof unit === 'string' ? unit.trim() : '';
  if (/^l$/i.test(s)) return 'L';
  if (/^m[³3]$/i.test(s)) return 'm³';
  return s || null;
}
