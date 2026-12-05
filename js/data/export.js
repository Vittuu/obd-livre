/**
 * @file Session export/import (CSV and JSON), file download/share helpers and the plain-text
 * report of the diagnostic wizard.
 *
 * Everything except {@link downloadText} and {@link shareText} is pure and runs in Node.
 * A session is `meta` (see {@link normalizeSessionMeta}) plus `frames`: `[t, ...values]` rows with
 * `t` in epoch milliseconds and values aligned with `meta.columns` (`null` = no data).
 */

import { formatNumberBR } from './stats.js';

/** `format` field of exported session JSON files. */
export const SESSION_FORMAT = 'obd-livre-session';
/** Current version of the session JSON format. */
export const SESSION_VERSION = 1;

/** UTF-8 byte order mark (U+FEFF): makes Excel read the CSV as UTF-8. */
const BOM = String.fromCharCode(0xfeff);
const MAX_COLUMNS = 1000;
const KNOWN_META_KEYS = new Set(['label', 'startedAt', 'endedAt', 'frameCount', 'vehicle', 'columns', 'summary']);
/** Store bookkeeping that must not travel inside exported files. */
const STORE_INTERNAL_KEYS = new Set(['id', 'chunkCount', 'lastT', 'imported', 'importedAt']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

/**
 * @param {unknown} v
 * @returns {v is number}
 */
function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Single-line text: control characters become spaces, trimmed, truncated.
 * @param {unknown} v
 * @param {number} max
 * @returns {string} '' when `v` is not a string
 */
function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, max);
}

/**
 * Deep copy keeping JSON-safe values only (undefined for anything else).
 * @param {unknown} v
 * @param {number} [depth]
 * @returns {any}
 */
function jsonSafe(v, depth = 0) {
  if (depth > 20) return undefined;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (Array.isArray(v)) return v.map((x) => jsonSafe(x, depth + 1) ?? null);
  if (isPlainObject(v)) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(v)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const c = jsonSafe(v[key], depth + 1);
      if (c !== undefined) out[key] = c;
    }
    return out;
  }
  return undefined;
}

/** @param {number} n @param {number} [w] */
function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

/**
 * Local time as `YYYY-MM-DD HH:mm:ss.SSS`.
 * @param {number} t epoch ms
 */
function localTimestamp(t) {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/**
 * Local date-time in pt-BR order: `DD/MM/AAAA HH:mm:ss`.
 * @param {number} t epoch ms
 * @param {string} [invalid] returned when `t` is not a valid date (default '—')
 */
function localDateTimeBR(t, invalid = '—') {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return invalid;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${pad(d.getFullYear(), 4)} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ---------------------------------------------------------------------------------------------
// Session normalization (shared with js/data/store.js)
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {Object} SessionColumn
 * @property {number|string|null} id  PID or pseudo PID (e.g. 0x0C, 0x1001)
 * @property {string} key
 * @property {string} name   pt-BR display name
 * @property {string} unit
 * @property {number|null} decimals  0..10, null = automatic
 */

/**
 * @typedef {Object} SessionMeta
 * @property {number} [id]            store id (only for sessions read from the store)
 * @property {string} label
 * @property {number|null} startedAt  epoch ms
 * @property {number|null} endedAt    epoch ms
 * @property {number} frameCount
 * @property {SessionVehicle} vehicle
 * @property {SessionColumn[]} columns
 * @property {object|null} summary
 */

/**
 * @typedef {Object} SessionVehicle
 * @property {string} label
 * @property {string|null} vin
 * @property {string|null} protocol   protocol description, e.g. 'ISO 15765-4 CAN (11 bits, 500 kbps)'
 * @property {string} [protocolCode]  ELM327 protocol code, e.g. '6' (only present when known)
 */

/** Longest protocol description kept in session metadata. */
const MAX_PROTOCOL_LEN = 100;
/** Longest protocol code accepted (ELM327 codes are 1–2 characters, e.g. '6' or 'A6'). */
const MAX_PROTOCOL_CODE_LEN = 8;

/**
 * Validates and cleans a column list (malformed entries become placeholders so the value
 * positions stay aligned).
 * @param {unknown} columns
 * @returns {SessionColumn[]}
 */
export function normalizeColumns(columns) {
  if (!Array.isArray(columns)) return [];
  return columns.slice(0, MAX_COLUMNS).map((c, i) => {
    const col = isPlainObject(c) ? c : {};
    /** @type {number|string|null} */
    let id = null;
    if (isNum(col.id)) id = col.id;
    else if (typeof col.id === 'string' && cleanText(col.id, 64)) id = cleanText(col.id, 64);
    const key = cleanText(col.key, 64) || (id !== null ? String(id) : `col${i + 1}`);
    const name = cleanText(col.name, 200) || key;
    const unit = cleanText(col.unit, 32);
    const decimals = Number.isInteger(col.decimals) && col.decimals >= 0 && col.decimals <= 10
      ? col.decimals
      : null;
    return { id, key, name, unit, decimals };
  });
}

/**
 * Protocol code: a short string (a non-negative integer is turned into one); '' when absent,
 * empty or longer than {@link MAX_PROTOCOL_CODE_LEN} characters (then it is not a code).
 * @param {unknown} v
 * @returns {string}
 */
function protocolCodeOf(v) {
  const s = Number.isInteger(v) && /** @type {number} */ (v) >= 0 ? String(v) : cleanText(v, Infinity);
  return s.length <= MAX_PROTOCOL_CODE_LEN ? s : '';
}

/**
 * Cleans the vehicle info of a session. `protocol` is the protocol description (up to 100
 * characters); `protocolCode` (e.g. '6') is kept when given — either directly or through a
 * protocol object `{ code, name }` such as `InitResult.protocol`, whose name becomes `protocol`.
 * The `protocolCode` key is omitted when there is no code.
 * @param {unknown} v
 * @returns {SessionVehicle}
 */
function normalizeVehicle(v) {
  const o = isPlainObject(v) ? v : {};
  const vin = typeof o.vin === 'string' ? o.vin.replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 17) : '';
  let protocol = '';
  let protocolCode = protocolCodeOf(o.protocolCode);
  if (typeof o.protocol === 'string') protocol = cleanText(o.protocol, MAX_PROTOCOL_LEN);
  else if (isNum(o.protocol)) protocol = String(o.protocol);
  else if (isPlainObject(o.protocol)) {
    const code = protocolCodeOf(o.protocol.code);
    protocol = cleanText(o.protocol.name, MAX_PROTOCOL_LEN) || code;
    if (!protocolCode) protocolCode = code;
  }
  /** @type {SessionVehicle} */
  const out = { label: cleanText(o.label, 100), vin: vin || null, protocol: protocol || null };
  if (protocolCode) out.protocolCode = protocolCode;
  return out;
}

/**
 * Cleans frame rows: drops rows without a finite timestamp, turns non-finite values into null,
 * pads/truncates each row to `nCols` values and sorts by time when needed (stable).
 * @param {unknown} frames
 * @param {number} [nCols] number of value columns; omitted → keep each row's length
 * @returns {{ frames: Array<Array<number|null>>, skipped: number }}
 */
export function normalizeFrames(frames, nCols) {
  /** @type {Array<Array<number|null>>} */
  const out = [];
  let skipped = 0;
  if (!Array.isArray(frames)) return { frames: out, skipped };
  const n = Number.isInteger(nCols) && /** @type {number} */ (nCols) >= 0 ? /** @type {number} */ (nCols) : null;
  let sorted = true;
  for (const f of frames) {
    if (!Array.isArray(f) || !isNum(f[0])) {
      skipped += 1;
      continue;
    }
    const len = n ?? Math.max(0, f.length - 1);
    const row = new Array(len + 1);
    row[0] = f[0];
    for (let i = 1; i <= len; i++) row[i] = isNum(f[i]) ? f[i] : null;
    if (out.length > 0 && row[0] < /** @type {number} */ (out[out.length - 1][0])) sorted = false;
    out.push(row);
  }
  if (!sorted) out.sort((a, b) => /** @type {number} */ (a[0]) - /** @type {number} */ (b[0]));
  return { frames: out, skipped };
}

/**
 * Builds clean session metadata (used for export, import and the store). Missing start/end
 * times come from the first/last frame; `frameCount` is the number of frames given.
 * Unknown top-level keys with primitive values are kept; store bookkeeping (`id`, …) is dropped.
 * @param {unknown} meta
 * @param {Array<Array<number|null>>} [frames]
 * @returns {SessionMeta}
 */
export function normalizeSessionMeta(meta, frames) {
  const m = isPlainObject(meta) ? meta : {};
  const list = Array.isArray(frames) ? frames : [];
  const first = list[0];
  const last = list[list.length - 1];
  const firstT = Array.isArray(first) && isNum(first[0]) ? first[0] : null;
  const lastT = Array.isArray(last) && isNum(last[0]) ? last[0] : null;
  /** @type {Record<string, any>} */
  const out = {
    label: cleanText(m.label, 200),
    startedAt: isNum(m.startedAt) ? m.startedAt : firstT,
    endedAt: isNum(m.endedAt) ? m.endedAt : lastT,
    frameCount: list.length,
    vehicle: normalizeVehicle(m.vehicle),
    columns: normalizeColumns(m.columns),
    summary: isPlainObject(m.summary) ? jsonSafe(m.summary) : null,
  };
  for (const key of Object.keys(m)) {
    if (KNOWN_META_KEYS.has(key) || STORE_INTERNAL_KEYS.has(key) || FORBIDDEN_KEYS.has(key)) continue;
    const v = m[key];
    if (v === null || typeof v === 'boolean' || isNum(v)) out[key] = v;
    else if (typeof v === 'string') out[key] = v.slice(0, 500);
  }
  return /** @type {SessionMeta} */ (out);
}

// ---------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------

/**
 * Text cell: neutralizes spreadsheet formulas (OWASP CSV injection) and quotes when needed.
 * @param {string} value
 * @param {string} sep
 */
function csvText(value, sep) {
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (s.includes(sep) || /["\r\n]/.test(s) || s !== s.trim()) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * @param {number} v
 * @param {number|null} decimals null → up to 6 decimals, trailing zeros removed
 * @param {string} decSep
 */
function csvNumber(v, decimals, decSep) {
  let s = decimals === null ? v.toFixed(6).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : v.toFixed(decimals);
  if (/^-0(\.0+)?$/.test(s)) s = s.slice(1); // "-0.00" → "0.00"
  return decSep === '.' ? s : s.replace('.', decSep);
}

/**
 * @param {unknown} v
 * @param {number|null} decimals
 * @param {string} decSep
 * @param {string} sep
 */
function csvCell(v, decimals, decSep, sep) {
  if (typeof v === 'number') return Number.isFinite(v) ? csvNumber(v, decimals, decSep) : '';
  if (typeof v === 'string') return csvText(v, sep);
  if (typeof v === 'boolean') return v ? '1' : '0';
  return '';
}

/**
 * Converts a session to CSV.
 *
 * Columns: `data_hora` (local time, format per variant), `t_s` (seconds since the session start,
 * 3 decimals — the sub-second precision lives here), then `<name> (<unit>)` per column (just
 * `<name>` without a unit). Values use each column's `decimals` (automatic when absent);
 * null → empty cell. Rows end with CRLF.
 * - `'br'` (default): UTF-8 BOM, `;` separator, decimal comma, `data_hora` as
 *   `DD/MM/AAAA HH:mm:ss` (Excel in Portuguese reads it as a date-time; with milliseconds or in
 *   ISO order it would be plain text).
 * - `'intl'`: no BOM, `,` separator, decimal point, `data_hora` as `YYYY-MM-DD HH:mm:ss.SSS`.
 *
 * The start is `meta.startedAt`, or the first frame time when `startedAt` is missing or more than
 * 1 s after the first frame (inconsistent clocks).
 * @param {object} meta session metadata (`columns`, `startedAt`)
 * @param {Array<Array<number|null>>} frames `[t, ...values]` rows
 * @param {{ variant?: 'br'|'intl' }} [options]
 * @returns {string}
 */
export function framesToCsv(meta, frames, options) {
  const variant = options?.variant === 'intl' ? 'intl' : 'br';
  const sep = variant === 'br' ? ';' : ',';
  const decSep = variant === 'br' ? ',' : '.';
  /** @type {(t: number) => string} */
  const stamp = variant === 'br' ? (t) => localDateTimeBR(t, '') : localTimestamp;
  const columns = normalizeColumns(/** @type {any} */ (meta)?.columns);
  const rows = Array.isArray(frames) ? frames : [];

  let firstT = null;
  for (const f of rows) {
    if (Array.isArray(f) && isNum(f[0])) {
      firstT = f[0];
      break;
    }
  }
  const startedAt = /** @type {any} */ (meta)?.startedAt;
  const base = isNum(startedAt) && (firstT === null || firstT >= startedAt - 1000) ? startedAt : firstT;

  const header = ['data_hora', 't_s', ...columns.map((c) => (c.unit ? `${c.name} (${c.unit})` : c.name))];
  const lines = [header.map((h) => csvText(h, sep)).join(sep)];
  for (const f of rows) {
    if (!Array.isArray(f) || !isNum(f[0])) continue;
    const t = f[0];
    const cells = [stamp(t), csvNumber((t - /** @type {number} */ (base)) / 1000, 3, decSep)];
    for (let i = 0; i < columns.length; i++) cells.push(csvCell(f[i + 1], columns[i].decimals, decSep, sep));
    lines.push(cells.join(sep));
  }
  return (variant === 'br' ? BOM : '') + lines.map((l) => `${l}\r\n`).join('');
}

// ---------------------------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------------------------

/**
 * Serializes a session as `{ format: 'obd-livre-session', version: 1, meta, frames }`
 * (compact JSON; meta and frames are normalized first).
 * @param {object} meta
 * @param {Array<Array<number|null>>} frames
 * @returns {string}
 */
export function sessionToJson(meta, frames) {
  const columns = normalizeColumns(/** @type {any} */ (meta)?.columns);
  const { frames: clean } = normalizeFrames(frames, columns.length);
  const m = normalizeSessionMeta(meta, clean);
  return JSON.stringify({ format: SESSION_FORMAT, version: SESSION_VERSION, meta: m, frames: clean });
}

/**
 * Parses and validates a session file produced by {@link sessionToJson}.
 * Rows without a valid timestamp are skipped (counted in `skippedFrames`); non-numeric values
 * become null; rows are padded/truncated to the column count and sorted by time.
 * @param {string|ArrayBuffer|Uint8Array} text file contents (a leading BOM is accepted)
 * @returns {{ meta: SessionMeta, frames: Array<Array<number|null>>, skippedFrames: number }}
 * @throws {Error} with a pt-BR message when the file is not a valid session
 */
export function parseSessionJson(text) {
  let s = text;
  if (s instanceof ArrayBuffer || ArrayBuffer.isView(s)) {
    try {
      s = new TextDecoder('utf-8').decode(/** @type {any} */ (s));
    } catch {
      throw new Error('Arquivo inválido: não foi possível ler o texto do arquivo.');
    }
  }
  if (typeof s !== 'string') throw new Error('Arquivo inválido: o conteúdo não é texto.');
  if (s.startsWith(BOM)) s = s.slice(1);
  s = s.trim();
  if (!s) throw new Error('Arquivo vazio.');

  let data;
  try {
    data = JSON.parse(s);
  } catch {
    throw new Error('Arquivo inválido: não é um JSON válido.');
  }
  if (!isPlainObject(data) || data.format !== SESSION_FORMAT) {
    throw new Error('Este arquivo não é uma sessão exportada pelo OBD Livre.');
  }
  if (!Number.isInteger(data.version) || data.version < 1) {
    throw new Error('Arquivo de sessão inválido: versão do formato ausente ou inválida.');
  }
  if (data.version > SESSION_VERSION) {
    throw new Error(`Esta sessão foi criada por uma versão mais nova do OBD Livre (formato v${data.version}). ` +
      'Atualize o aplicativo para importá-la.');
  }
  if (!isPlainObject(data.meta)) throw new Error('Arquivo de sessão inválido: metadados ausentes.');
  if (!Array.isArray(data.meta.columns)) throw new Error('Arquivo de sessão inválido: lista de colunas ausente.');
  if (data.meta.columns.length > MAX_COLUMNS) throw new Error('Arquivo de sessão inválido: colunas demais.');
  if (!Array.isArray(data.frames)) throw new Error('Arquivo de sessão inválido: registros de dados ausentes.');

  const { frames, skipped } = normalizeFrames(data.frames, data.meta.columns.length);
  if (data.frames.length > 0 && frames.length === 0) {
    throw new Error('Arquivo de sessão inválido: nenhum registro de dados válido.');
  }
  return { meta: normalizeSessionMeta(data.meta, frames), frames, skippedFrames: skipped };
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

/**
 * Filename-safe slug: accents removed, other characters → '-', at most 40 characters.
 * @param {unknown} v
 */
function slug(v) {
  if (typeof v !== 'string') return '';
  return v.normalize('NFD').replace(/\p{M}+/gu, '') // drop combining marks (accents)
    .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 40).replace(/[-_]+$/g, '');
}

/**
 * Export filename: `obd-livre_2026-12-04_23-10_<label>.csv` (local start time; label from
 * `meta.label` or `meta.vehicle.label`, accents removed, safe characters only).
 * @param {object} meta
 * @param {'br'|'intl'|'json'} [variant] 'intl' adds `_intl`; 'json' gives a `.json` name
 * @returns {string}
 */
export function csvFilename(meta, variant = 'br') {
  const m = /** @type {any} */ (meta) ?? {};
  const d = isNum(m.startedAt) ? new Date(m.startedAt) : null;
  const date = d && !Number.isNaN(d.getTime())
    ? `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`
    : 'sem-data';
  const label = slug(cleanText(m.label, 200) || cleanText(m.vehicle?.label, 100));
  const base = ['obd-livre', date, label].filter(Boolean).join('_');
  if (variant === 'json') return `${base}.json`;
  return `${base}${variant === 'intl' ? '_intl' : ''}.csv`;
}

/**
 * @param {string} filename
 * @returns {string}
 */
function mimeFor(filename) {
  const ext = String(filename).toLowerCase().split('.').pop();
  if (ext === 'csv') return 'text/csv;charset=utf-8';
  if (ext === 'json') return 'application/json';
  return 'text/plain;charset=utf-8';
}

/**
 * @param {unknown} name
 * @returns {string}
 */
function safeFilename(name) {
  // eslint-disable-next-line no-control-regex
  const s = String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001F]+/g, '_').trim();
  return s || 'obd-livre.txt';
}

/**
 * Saves text as a file through a temporary `<a download>` link (browser only).
 * @param {string} filename
 * @param {string} text
 * @param {string} [mime] default from the extension (csv, json, txt)
 * @throws {Error} (pt-BR) when the environment cannot download files
 */
export function downloadText(filename, text, mime) {
  // Android app: real file in Downloads/OBD Livre through the native bridge.
  const native = /** @type {any} */ (globalThis).AndroidFiles;
  if (native && typeof native.saveText === 'function') {
    const name = safeFilename(filename);
    let r;
    try { r = JSON.parse(native.saveText(name, mime || mimeFor(name), String(text ?? ''))); } catch { r = null; }
    if (!r || !r.ok) throw new Error(`Não foi possível salvar o arquivo${r?.error ? `: ${r.error}` : '.'}`);
    return r.path || name;
  }
  const doc = globalThis.document;
  const url = globalThis.URL;
  if (!doc || typeof globalThis.Blob !== 'function' || !url || typeof url.createObjectURL !== 'function') {
    throw new Error('Não é possível salvar arquivos neste ambiente.');
  }
  const name = safeFilename(filename);
  const blob = new Blob([String(text ?? '')], { type: mime || mimeFor(name) });
  const href = url.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  (doc.body || doc.documentElement).appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    // Revoking immediately can cancel the download on some browsers.
    const timer = setTimeout(() => url.revokeObjectURL(href), 60000);
    /** @type {any} */ (timer)?.unref?.();
  }
}

/**
 * Shares text as a file through the Web Share API (Android share sheet).
 * @param {string} filename
 * @param {string} text
 * @param {string} [mime] default from the extension
 * @returns {Promise<boolean>} true when the share sheet was shown (shared or dismissed by the
 *   user); false when file sharing is unavailable or failed — then fall back to {@link downloadText}
 */
export async function shareText(filename, text, mime) {
  // Android app: saves to Downloads/OBD Livre and opens the Android share sheet.
  const native = /** @type {any} */ (globalThis).AndroidFiles;
  if (native && typeof native.shareText === 'function') {
    const name = safeFilename(filename);
    try { return !!JSON.parse(native.shareText(name, mime || mimeFor(name), String(text ?? ''))).ok; } catch { return false; }
  }
  const nav = /** @type {any} */ (globalThis.navigator);
  if (!nav || typeof nav.share !== 'function' || typeof nav.canShare !== 'function' ||
      typeof globalThis.File !== 'function') return false;
  const name = safeFilename(filename);
  // Web Share checks the MIME type against an allow list: drop parameters such as charset.
  const type = String(mime || mimeFor(name)).split(';')[0].trim();
  let data;
  try {
    data = { files: [new File([String(text ?? '')], name, { type })], title: name };
    if (!nav.canShare(data)) return false;
  } catch {
    return false;
  }
  try {
    await nav.share(data);
    return true;
  } catch (err) {
    return /** @type {any} */ (err)?.name === 'AbortError';
  }
}

// ---------------------------------------------------------------------------------------------
// Diagnostic report
// ---------------------------------------------------------------------------------------------

const VERDICTS = {
  ok: 'Adaptador OK',
  'clone-ok': 'Clone, funciona normalmente',
  'clone-limited': 'Clone com limitações',
  unknown: 'Indeterminado',
};

const ENV_LABELS = {
  appVersion: 'Versão do app',
  version: 'Versão',
  userAgent: 'Navegador',
  browser: 'Navegador',
  platform: 'Plataforma',
  os: 'Sistema',
  language: 'Idioma',
  online: 'On-line',
  standalone: 'Instalado como app',
  serial: 'Web Serial',
  webSerial: 'Web Serial',
  bluetooth: 'Web Bluetooth',
  webBluetooth: 'Web Bluetooth',
  transport: 'Conexão',
  connection: 'Conexão',
  method: 'Método de conexão',
  screen: 'Tela',
};

const ADAPTER_LABELS = {
  idString: 'Identificação (ATI)',
  claimedVersion: 'Versão declarada',
  description: 'Descrição (AT@1)',
  stn: 'Chip STN/OBDLink',
  estimatedVersion: 'Versão estimada pelos testes',
  verdict: 'Avaliação',
  summary: 'Resumo',
};

const INIT_LABELS = {
  connected: 'Comunicação com a ECU',
  adapterId: 'Adaptador',
  version: 'Versão do firmware',
  protocol: 'Protocolo',
  ecus: 'ECUs que responderam',
  engineEcu: 'ECU do motor',
  supported01: 'PIDs suportados (modo 01)',
  optimizations: 'Otimizações',
  voltage: 'Tensão',
  error: 'Erro',
};

const VEHICLE_LABELS = {
  label: 'Veículo',
  vin: 'VIN (chassi)',
  calibrationIds: 'IDs de calibração',
  cvns: 'CVNs',
  ecuName: 'Nome da ECU',
  protocol: 'Protocolo',
};

const OPTIMIZATION_LABELS = {
  multiPid: 'vários PIDs por pedido',
  responseCount: 'contagem de respostas',
  physical: 'endereçamento físico',
};

/**
 * @param {string} s
 * @param {number} [max]
 */
function oneLine(s, max = 500) {
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** @param {number} v */
function fmtNumber(v) {
  if (Number.isInteger(v)) return String(v);
  return formatNumberBR(v, 3).replace(/(,\d*?)0+$/, '$1').replace(/,$/, '');
}

/**
 * Generic single-line rendering of any value.
 * @param {unknown} v
 * @returns {string}
 */
function fmt(v) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'sim' : 'não';
  if (typeof v === 'number') return Number.isFinite(v) ? fmtNumber(v) : '—';
  if (typeof v === 'string') return oneLine(v) || '—';
  if (v instanceof Date) return localDateTimeBR(v.getTime());
  if (Array.isArray(v)) return v.length ? oneLine(v.map(fmt).join(', '), 1000) : '—';
  if (isPlainObject(v) && (typeof v.message === 'string' || typeof v.code === 'string')) {
    const msg = typeof v.message === 'string' ? oneLine(v.message) : '';
    const code = typeof v.code === 'string' ? oneLine(v.code, 40) : '';
    return msg && code ? `${msg} (${code})` : msg || code;
  }
  if (isPlainObject(v)) {
    const keys = Object.keys(v).filter((k) => !FORBIDDEN_KEYS.has(k) && v[k] !== undefined);
    const flat = keys.every((k) => v[k] === null || ['string', 'number', 'boolean'].includes(typeof v[k]));
    if (flat) return keys.length ? oneLine(keys.map((k) => `${k}: ${fmt(v[k])}`).join(', '), 500) : '—';
  }
  try {
    const json = JSON.stringify(jsonSafe(v));
    return json ? oneLine(json, 500) : '—';
  } catch {
    return '—';
  }
}

/** @param {unknown} when */
function fmtWhen(when) {
  if (when instanceof Date) return localDateTimeBR(when.getTime());
  if (isNum(when)) return localDateTimeBR(when);
  if (typeof when === 'string' && when.trim()) return oneLine(when, 100);
  return '—';
}

/** @param {unknown} v */
function fmtVoltage(v) {
  if (isNum(v)) return `${formatNumberBR(v, 1)} V`;
  if (isPlainObject(v) && isNum(v.value)) return `${formatNumberBR(v.value, 1)} V`;
  if (v === null) return 'não medida';
  return fmt(v);
}

/**
 * @param {string} vin
 * @param {boolean} full
 */
function fmtVin(vin, full) {
  const v = vin.replace(/\s+/g, '').toUpperCase();
  if (full || v.length < 12) return v || '—';
  return `${v.slice(0, 11)}${'*'.repeat(v.length - 11)}`;
}

/** @param {unknown} p */
function fmtProtocol(p) {
  if (isPlainObject(p)) {
    const name = typeof p.name === 'string' ? oneLine(p.name, 100) : '';
    const codeStr = typeof p.code === 'string' ? oneLine(p.code, 8) : '';
    let s = name && codeStr ? `${name} [${codeStr}]` : name || codeStr || '—';
    if (p.auto === true) s += ', detectado automaticamente';
    return s;
  }
  if (p === null) return 'não detectado';
  return fmt(p);
}

/** @param {unknown} list */
function fmtPidList(list) {
  if (!Array.isArray(list)) return fmt(list);
  const pids = list.filter((p) => Number.isInteger(p) && p >= 0);
  if (!pids.length) return 'nenhum';
  return `${pids.length}: ${pids.map((p) => p.toString(16).toUpperCase().padStart(2, '0')).join(' ')}`;
}

/** @param {unknown} o */
function fmtOptimizations(o) {
  if (!isPlainObject(o)) return fmt(o);
  const parts = Object.keys(o).map((k) => `${/** @type {any} */ (OPTIMIZATION_LABELS)[k] ?? k} ${o[k] ? 'sim' : 'não'}`);
  return parts.length ? parts.join('; ') : '—';
}

/**
 * Appends "label: value" lines for an object: known keys first (pt-BR labels, special
 * formatters), then the remaining keys with their raw names.
 * @param {string[]} out
 * @param {Record<string, any>} obj
 * @param {Record<string, string>} labels
 * @param {Record<string, (v: any) => string>} [formatters]
 * @param {string[]} [skip]
 */
function appendFields(out, obj, labels, formatters = {}, skip = []) {
  const done = new Set(skip);
  for (const key of Object.keys(labels)) {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined) continue;
    done.add(key);
    const f = formatters[key] ?? fmt;
    out.push(`  ${labels[key]}: ${f(obj[key])}`);
  }
  for (const key of Object.keys(obj)) {
    if (done.has(key) || FORBIDDEN_KEYS.has(key) || obj[key] === undefined || typeof obj[key] === 'function') continue;
    out.push(`  ${oneLine(key, 60)}: ${fmt(obj[key])}`);
  }
}

/** @param {Record<string, any>} step */
function stepStatus(step) {
  const s = typeof step.status === 'string' ? step.status.trim().toLowerCase() : '';
  if (['ok', 'success', 'sucesso', 'done', 'pass', 'passed'].includes(s)) return 'OK';
  if (['fail', 'failed', 'error', 'erro', 'falha'].includes(s)) return 'FALHA';
  if (['warn', 'warning', 'aviso'].includes(s)) return 'AVISO';
  if (['skip', 'skipped', 'pulado'].includes(s)) return 'PULADO';
  if (['pending', 'running', 'pendente'].includes(s)) return 'PENDENTE';
  if (s) return oneLine(s, 12).toUpperCase();
  if (step.ok === true) return 'OK';
  if (step.ok === false || step.error) return 'FALHA';
  return '--';
}

/**
 * @param {unknown} step
 * @param {number} i
 */
function stepLine(step, i) {
  const n = `  ${i + 1}.`;
  if (!isPlainObject(step)) return `${n} ${fmt(step)}`;
  const nameSrc = [step.label, step.name, step.title, step.key, step.step].find((x) => typeof x === 'string' && x.trim());
  const name = nameSrc ? oneLine(/** @type {string} */ (nameSrc), 120) : `Etapa ${i + 1}`;
  const ms = isNum(step.ms) ? step.ms : isNum(step.durationMs) ? step.durationMs : null;
  const time = ms !== null ? ` (${Math.round(ms)} ms)` : '';
  const detailSrc = [step.detail, step.message, step.info, step.result, step.response, step.error]
    .find((x) => x !== undefined && x !== null && x !== '');
  const detail = detailSrc !== undefined ? ` — ${fmt(detailSrc)}` : '';
  return `${n} [${stepStatus(step)}] ${name}${time}${detail}`;
}

/**
 * Plain-text (pt-BR) report of the diagnostic wizard, suitable for sharing.
 * Every field is optional; unknown shapes are printed generically. The VIN serial number (last
 * 6 characters) is masked unless `report.fullVin === true`.
 * @param {{ when?: Date|number|string, environment?: object|string, adapter?: object|string,
 *   init?: object, voltage?: number|null, vehicle?: object, steps?: Array<object|string>,
 *   notes?: string|string[], fullVin?: boolean }} report
 *   `adapter` follows AdapterReport (js/elm/identify.js), `init` InitResult (js/elm/elm327.js),
 *   `vehicle` the result of OBD.readVehicleInfo(); steps: `{ label|name|key, status|ok, ms, detail|message }`.
 * @returns {string} text ending with a newline
 */
export function diagnosticReportText(report) {
  const r = isPlainObject(report) ? report : {};
  /** @type {string[]} */
  const out = [];
  out.push('OBD Livre — Relatório de diagnóstico');
  out.push(`Data: ${fmtWhen(r.when)}`);

  /**
   * @param {string} title
   * @param {(lines: string[]) => void} body
   */
  const section = (title, body) => {
    /** @type {string[]} */
    const lines = [];
    try {
      body(lines);
    } catch {
      lines.push('  (não foi possível formatar esta seção)');
    }
    out.push('', title, ...(lines.length ? lines : ['  —']));
  };

  if (r.environment !== undefined) {
    section('AMBIENTE', (l) => {
      if (isPlainObject(r.environment)) appendFields(l, r.environment, ENV_LABELS);
      else l.push(`  ${fmt(r.environment)}`);
    });
  }

  if (r.adapter !== undefined) {
    section('ADAPTADOR', (l) => {
      const a = r.adapter;
      if (!isPlainObject(a)) {
        l.push(`  ${fmt(a)}`);
        return;
      }
      appendFields(l, a, ADAPTER_LABELS, {
        verdict: (v) => /** @type {any} */ (VERDICTS)[v] ?? fmt(v),
        stn: (v) => (v === null ? 'não' : fmt(v)),
      }, ['tests']);
      if (Array.isArray(a.tests) && a.tests.length) {
        l.push('  Testes de comandos (indicativos):');
        for (const test of a.tests) {
          if (!isPlainObject(test)) {
            l.push(`    - ${fmt(test)}`);
            continue;
          }
          const tag = test.supported === true ? '[OK]' : test.supported === false ? '[NÃO]' : '[?]';
          const since = test.introducedIn ? ` (desde v${fmt(test.introducedIn)})` : '';
          const resp = test.response !== undefined && test.response !== null && test.response !== ''
            ? ` → ${fmt(test.response)}`
            : '';
          l.push(`    ${tag} ${fmt(test.cmd)}${since}${resp}`);
        }
      }
    });
  }

  if (r.init !== undefined) {
    section('CONEXÃO COM O VEÍCULO', (l) => {
      if (!isPlainObject(r.init)) {
        l.push(`  ${fmt(r.init)}`);
        return;
      }
      appendFields(l, r.init, INIT_LABELS, {
        connected: (v) => (v === true ? 'sim' : v === false ? 'não' : fmt(v)),
        protocol: fmtProtocol,
        supported01: fmtPidList,
        optimizations: fmtOptimizations,
        voltage: fmtVoltage,
        engineEcu: (v) => (v === null ? 'não identificada' : fmt(v)),
        error: (v) => (v === null ? 'nenhum' : fmt(v)),
      });
    });
  }

  if (r.voltage !== undefined) {
    section('TENSÃO DA BATERIA', (l) => l.push(`  ${fmtVoltage(r.voltage)}`));
  }

  if (r.vehicle !== undefined) {
    section('VEÍCULO', (l) => {
      if (!isPlainObject(r.vehicle)) {
        l.push(`  ${fmt(r.vehicle)}`);
        return;
      }
      appendFields(l, r.vehicle, VEHICLE_LABELS, {
        vin: (v) => (typeof v === 'string' ? fmtVin(v, r.fullVin === true) : v === null ? 'não informado' : fmt(v)),
        protocol: fmtProtocol,
        ecuName: (v) => (v === null ? 'não informado' : fmt(v)),
      });
    });
  }

  if (r.steps !== undefined) {
    section('ETAPAS', (l) => {
      if (Array.isArray(r.steps)) r.steps.forEach((s, i) => l.push(stepLine(s, i)));
      else l.push(`  ${fmt(r.steps)}`);
    });
  }

  if (r.notes !== undefined) {
    section('OBSERVAÇÕES', (l) => {
      const notes = Array.isArray(r.notes) ? r.notes : [r.notes];
      for (const note of notes) {
        if (typeof note === 'string') {
          for (const line of note.split(/\r?\n/)) if (line.trim()) l.push(`  - ${oneLine(line, 1000)}`);
        } else if (note !== null && note !== undefined) {
          l.push(`  - ${fmt(note)}`);
        }
      }
    });
  }

  out.push('', 'Gerado pelo OBD Livre (aplicativo livre e sem anúncios).');
  return `${out.join('\n')}\n`;
}
