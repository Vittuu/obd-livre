/**
 * @file User settings persisted as JSON in localStorage (key "obd-livre:settings").
 *
 * Pure module: works in Node and in browsers without localStorage (private modes, sandboxed
 * frames) through an in-memory fallback. Stored data is never trusted: it is deep-merged over
 * {@link DEFAULT_SETTINGS}, values whose type does not match the default are ignored, known
 * fields are range/enum checked, corrupted JSON falls back to the defaults, and keys that are not
 * in the defaults are kept (JSON-safe values only) so newer UI code can store extra preferences.
 */

/** localStorage key of the settings JSON. */
export const SETTINGS_KEY = 'obd-livre:settings';

/** Default dashboard PIDs (same list as `DEFAULT_DASHBOARD` in js/obd/pids.js, inlined). */
const DEFAULT_DASHBOARD_PIDS = [0x0C, 0x0D, 0x05, 0x04, 0x11, 0x0B, 0x10, 0x0F, 0x0E, 0x06, 0x07, 0x42, 0x2F];

/** Fuel keys accepted in `vehicle.fuel` — keep in sync with `FUELS` in js/obd/fuel.js. */
const FUEL_KEYS = ['gasolina_c', 'gasolina_premium', 'etanol', 'flex', 'gnv'];

/** Keys that must never be copied from untrusted data (prototype pollution). */
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * @template T
 * @param {T} obj
 * @returns {T}
 */
function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj)) deepFreeze(v);
    Object.freeze(obj);
  }
  return obj;
}

/**
 * Default settings (deeply frozen; {@link loadSettings} always returns a mutable copy).
 */
export const DEFAULT_SETTINGS = deepFreeze({
  connection: {
    method: 'serial-bt', // 'serial-bt' | 'serial-any' | 'ble' | 'sim'
    baudRate: 38400,
    protocol: '0',
    lastProtocol: null,
    multiPid: true,
    responseCount: true,
    physical: true,
    headers: true,
  },
  dashboard: {
    pids: [...DEFAULT_DASHBOARD_PIDS],
    slowPids: [0x05, 0x0F, 0x2F, 0x46, 0x33, 0x1001],
  },
  vehicle: {
    label: '',
    fuel: 'flex',
    ethanolShare: 0.5,
    displacementL: 1.0,
    ve: 0.85,
    correction: 1.0,
    pricePerUnit: 6.29,
  },
  ui: { keepScreenOn: true, chartWindowS: 60 },
  sim: { adapter: 'genuine', protocol: '6' },
});

/**
 * @typedef {typeof DEFAULT_SETTINGS} Settings
 * @typedef {{ getItem(key: string): string|null, setItem(key: string, value: string): void,
 *             removeItem(key: string): void }} SettingsStorage
 */

// ---------------------------------------------------------------------------------------------
// Storage backends
// ---------------------------------------------------------------------------------------------

/** @returns {SettingsStorage} */
function createMemoryStorage() {
  /** @type {Map<string, string>} */
  const map = new Map();
  return {
    getItem: (key) => (map.has(String(key)) ? /** @type {string} */ (map.get(String(key))) : null),
    setItem: (key, value) => { map.set(String(key), String(value)); },
    removeItem: (key) => { map.delete(String(key)); },
  };
}

const memoryStorage = createMemoryStorage();
/** @type {SettingsStorage|null} */
let storageOverride = null;
/** @type {SettingsStorage|null} */
let detectedStorage = null;

/**
 * Returns a working localStorage or null (missing, disabled, throwing or full).
 * @returns {SettingsStorage|null}
 */
function detectLocalStorage() {
  try {
    const ls = globalThis.localStorage;
    if (!ls || typeof ls.getItem !== 'function' || typeof ls.setItem !== 'function' ||
        typeof ls.removeItem !== 'function') return null;
    const probe = '__obd-livre-probe__';
    ls.setItem(probe, '1');
    ls.removeItem(probe);
    return ls;
  } catch {
    return null;
  }
}

/** @returns {SettingsStorage} */
function activeStorage() {
  if (storageOverride) return storageOverride;
  if (!detectedStorage) detectedStorage = detectLocalStorage() ?? memoryStorage;
  return detectedStorage;
}

/**
 * Replaces the persistence backend (tests, custom storage). Pass `null` to go back to automatic
 * detection (localStorage when usable, otherwise memory).
 * @param {SettingsStorage|null} storage object with getItem/setItem/removeItem
 */
export function setSettingsStorage(storage) {
  const valid = storage && typeof storage.getItem === 'function' &&
    typeof storage.setItem === 'function' && typeof storage.removeItem === 'function';
  storageOverride = valid ? storage : null;
  detectedStorage = null;
}

/** @returns {string|null} */
function readRaw() {
  try {
    const raw = activeStorage().getItem(SETTINGS_KEY);
    return typeof raw === 'string' ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Writes the JSON; when the backend fails (quota, security), keeps the settings in memory for
 * the rest of the session so the app stays consistent.
 * @param {string} json
 */
function writeRaw(json) {
  try {
    activeStorage().setItem(SETTINGS_KEY, json);
  } catch {
    if (!storageOverride) detectedStorage = memoryStorage;
    try { memoryStorage.setItem(SETTINGS_KEY, json); } catch { /* memory never fails */ }
  }
}

function removeRaw() {
  try { activeStorage().removeItem(SETTINGS_KEY); } catch { /* ignore */ }
  try { memoryStorage.removeItem(SETTINGS_KEY); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------------------------
// Merge and validation
// ---------------------------------------------------------------------------------------------

/**
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Deep copy keeping only JSON-safe values (finite numbers, strings, booleans, null, arrays and
 * plain objects). Returns undefined for unsupported values.
 * @param {unknown} v
 * @param {number} [depth]
 * @returns {any}
 */
function jsonSafe(v, depth = 0) {
  if (depth > 20) return undefined;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (Array.isArray(v)) {
    const out = [];
    for (const item of v) {
      const c = jsonSafe(item, depth + 1);
      if (c !== undefined) out.push(c);
    }
    return out;
  }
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

/**
 * Merges untrusted `patch` into `target` (mutated). `defaults` is the matching subtree of
 * DEFAULT_SETTINGS and acts as the type schema; `undefined` means an unknown subtree.
 * @param {Record<string, any>} target
 * @param {unknown} patch
 * @param {Record<string, any>|undefined} defaults
 */
function mergeInto(target, patch, defaults) {
  if (!isPlainObject(patch)) return target;
  for (const key of Object.keys(patch)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const pv = patch[key];
    if (pv === undefined) continue;
    if (!defaults || !Object.hasOwn(defaults, key)) {
      // Unknown key: keep JSON-safe data; merge objects into existing unknown objects.
      if (isPlainObject(pv) && isPlainObject(target[key])) {
        mergeInto(target[key], pv, undefined);
      } else {
        const safe = jsonSafe(pv);
        if (safe !== undefined) target[key] = safe;
      }
      continue;
    }
    const dv = defaults[key];
    if (isPlainObject(dv)) {
      if (isPlainObject(pv)) {
        if (!isPlainObject(target[key])) target[key] = structuredClone(dv);
        mergeInto(target[key], pv, dv);
      }
    } else if (Array.isArray(dv)) {
      if (Array.isArray(pv)) {
        const sample = dv[0];
        target[key] = dv.length === 0
          ? jsonSafe(pv)
          : pv.filter((item) => typeof item === typeof sample &&
              (typeof item !== 'number' || Number.isFinite(item)));
      }
    } else if (dv === null) {
      const ok = pv === null || typeof pv === 'string' || typeof pv === 'boolean' ||
        (typeof pv === 'number' && Number.isFinite(pv));
      if (ok) target[key] = pv;
    } else if (typeof dv === 'number') {
      if (typeof pv === 'number' && Number.isFinite(pv)) target[key] = pv;
    } else if (typeof pv === typeof dv) {
      target[key] = pv;
    }
  }
  return target;
}

/**
 * @typedef {(value: any, fallback: any) => any} Rule
 */

/** @param {readonly string[]} allowed @returns {Rule} */
const oneOf = (allowed) => (v, fb) => (allowed.includes(v) ? v : fb);

/**
 * Numeric rule: non-finite → default; `positive` fields ≤ 0 → default; otherwise clamped.
 * @param {number} min @param {number} max
 * @param {{ integer?: boolean, positive?: boolean }} [opts]
 * @returns {Rule}
 */
const num = (min, max, opts = {}) => (v, fb) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fb;
  if (opts.positive && v <= 0) return fb;
  let x = Math.min(max, Math.max(min, v));
  if (opts.integer) x = Math.round(x);
  return x;
};

/** Integer in range, otherwise the default (no clamping: an out-of-range value is a typo). */
const intStrict = (min, max) => (v, fb) => (Number.isInteger(v) && v >= min && v <= max ? v : fb);

/** @param {RegExp} re @param {boolean} [nullable] @returns {Rule} */
const code = (re, nullable = false) => (v, fb) => {
  if (v === null && nullable) return null;
  return typeof v === 'string' && re.test(v.trim()) ? v.trim().toUpperCase() : fb;
};

/** @param {number} max @returns {Rule} */
const text = (max) => (v, fb) => (typeof v === 'string' ? v.slice(0, max) : fb);

/** List of PIDs: integers 0..0xFFFF, duplicates removed, at most `max` entries. */
const pidList = (max) => (v, fb) => {
  if (!Array.isArray(v)) return fb;
  const out = [];
  for (const p of v) {
    if (Number.isInteger(p) && p >= 0 && p <= 0xFFFF && !out.includes(p)) out.push(p);
    if (out.length >= max) break;
  }
  return out;
};

/** @type {Record<string, Rule>} path → rule, applied after merging */
const RULES = {
  'connection.method': oneOf(['serial-bt', 'serial-any', 'ble', 'sim']),
  'connection.baudRate': intStrict(300, 4000000),
  'connection.protocol': code(/^[0-9A-C]$/i),
  'connection.lastProtocol': code(/^A?[0-9A-C]$/i, true),
  'dashboard.pids': pidList(64),
  'dashboard.slowPids': pidList(64),
  'vehicle.label': text(100),
  'vehicle.fuel': oneOf(FUEL_KEYS),
  'vehicle.ethanolShare': num(0, 1),
  'vehicle.displacementL': num(0.05, 10, { positive: true }),
  'vehicle.ve': num(0.3, 1.5, { positive: true }),
  'vehicle.correction': num(0.5, 2, { positive: true }),
  'vehicle.pricePerUnit': num(0, 1000),
  'ui.chartWindowS': num(5, 3600, { integer: true }),
  'sim.adapter': oneOf(['genuine', 'clone', 'stn']),
  'sim.protocol': code(/^[1-9A-C]$/i),
};

/**
 * Applies {@link RULES} in place.
 * @param {Record<string, any>} s
 */
function validate(s) {
  for (const [path, rule] of Object.entries(RULES)) {
    const [section, key] = path.split('.');
    const fallback = /** @type {any} */ (DEFAULT_SETTINGS)[section][key];
    if (!isPlainObject(s[section])) s[section] = structuredClone(/** @type {any} */ (DEFAULT_SETTINGS)[section]);
    const v = rule(s[section][key], fallback);
    s[section][key] = Array.isArray(v) ? [...v] : v;
  }
  return s;
}

/**
 * Fresh, validated settings: defaults ← `base` (optional) ← `patch` (optional).
 * @param {unknown} base
 * @param {unknown} [patch]
 * @returns {Settings}
 */
function buildSettings(base, patch) {
  /** @type {Record<string, any>} */
  const s = structuredClone(DEFAULT_SETTINGS);
  mergeInto(s, base, DEFAULT_SETTINGS);
  if (patch !== undefined) mergeInto(s, patch, DEFAULT_SETTINGS);
  return /** @type {Settings} */ (validate(s));
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

/**
 * Loads the settings, deep-merged over the defaults. Missing, corrupted or invalid stored data
 * never throws: the affected values fall back to the defaults.
 * @returns {Settings} a new mutable object (changing it does not persist anything)
 */
export function loadSettings() {
  const raw = readRaw();
  let stored = null;
  if (raw) {
    try {
      stored = JSON.parse(raw);
    } catch {
      stored = null; // corrupted JSON: defaults
    }
  }
  return buildSettings(stored);
}

/**
 * Validates and persists a full settings object (missing parts take the default values).
 * Never throws; if storage fails the settings live in memory until the page closes.
 * @param {Partial<Settings>} s
 */
export function saveSettings(s) {
  writeRaw(JSON.stringify(buildSettings(s)));
}

/**
 * Deep-merges `patch` into the current settings, validates and persists them. Arrays are
 * replaced, not merged; values whose type does not match the default are ignored.
 * @param {object} patch e.g. `{ vehicle: { fuel: 'etanol' } }`
 * @returns {Settings} the new settings (fresh copy)
 */
export function updateSettings(patch) {
  const next = buildSettings(loadSettings(), patch);
  writeRaw(JSON.stringify(next));
  return structuredClone(next);
}

/**
 * Removes the stored settings.
 * @returns {Settings} a fresh copy of the defaults
 */
export function resetSettings() {
  removeRaw();
  return /** @type {Settings} */ (structuredClone(DEFAULT_SETTINGS));
}
