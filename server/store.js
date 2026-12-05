/**
 * OBD Livre API — JSON file storage: <data>/db.json = { version: 1, trips: [], fillups: [] }.
 *
 * - Loaded once at start. A corrupt file is renamed to db.json.corrupt-<timestamp> (nothing is lost)
 *   and the store starts empty, with a warning through `log`.
 * - Every change runs through one promise chain, so writes never overlap. Each change writes the whole
 *   database to db.json.tmp (fsync) and renames it over db.json, which is atomic on POSIX and replaces
 *   the file on Windows too (MoveFileEx). Windows refuses the rename while another program holds the
 *   file open (antivirus, indexer), so it is retried with backoff for a few seconds.
 * - The in-memory state changes only after the file is safely on disk: a failed write leaves both the
 *   memory and db.json as they were, and the error reaches the caller (the HTTP layer answers 500).
 * - Records are frozen; callers get read-only snapshots.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const DB_FILE = 'db.json';
export const DB_VERSION = 1;
/** Time field that orders and filters each collection. */
export const TIME_FIELDS = Object.freeze({ trips: 'endedAt', fillups: 'date' });
/**
 * Trip fields added after the first release (the car's own distance counters). Trips stored before
 * them get null on load, so every stored record keeps carrying every field.
 */
export const LATER_TRIP_FIELDS = Object.freeze(['carDistanceStartKm', 'carDistanceEndKm', 'odometerStartKm', 'odometerEndKm']);

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_ATTEMPTS = 8; // waits 20, 40, …, 1280 ms between attempts: about 2.5 s in total

/**
 * Opens (or creates) the database in `dataDir`.
 * @param {string} dataDir folder of db.json (created when missing)
 * @param {{ log?: (line: string) => void }} [options] receives the corrupt-file warning
 * @returns {Promise<Store>}
 */
export async function openStore(dataDir, { log = () => {} } = {}) {
  await fsp.mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, DB_FILE);
  const data = await loadDatabase(file, log);
  return new Store(file, data);
}

/** In-memory database backed by db.json. Create it with {@link openStore}. */
export class Store {
  #file;
  #data;
  #queue = Promise.resolve();

  /**
   * @param {string} file path of db.json
   * @param {{ trips: object[], fillups: object[] }} data validated, frozen records
   */
  constructor(file, data) {
    this.#file = file;
    this.#data = { version: DB_VERSION, trips: data.trips, fillups: data.fillups };
  }

  /** Path of db.json. */
  get file() {
    return this.#file;
  }

  /**
   * Every record of a collection, in insertion order (read-only snapshot).
   * @param {'trips'|'fillups'} kind
   * @returns {ReadonlyArray<object>}
   */
  all(kind) {
    return this.#data[collection(kind)];
  }

  /**
   * One record by id.
   * @param {'trips'|'fillups'} kind
   * @param {string} id
   * @returns {object|null}
   */
  get(kind, id) {
    return this.all(kind).find((record) => record.id === id) ?? null;
  }

  /**
   * Records whose time field (trips: endedAt, fillups: date) is in [from, to), newest first.
   * @param {'trips'|'fillups'} kind
   * @param {{ from?: number|null, to?: number|null, limit?: number }} [range] epoch ms; null = unbounded
   * @returns {object[]}
   */
  list(kind, { from = null, to = null, limit = Infinity } = {}) {
    const field = TIME_FIELDS[collection(kind)];
    return this.all(kind)
      .map((record, index) => ({ record, index, time: Date.parse(record[field]) }))
      .filter(({ time }) => Number.isFinite(time) && (from === null || time >= from) && (to === null || time < to))
      .sort((a, b) => b.time - a.time || b.index - a.index)
      .slice(0, Math.max(0, limit))
      .map(({ record }) => record);
  }

  /**
   * Inserts or replaces the record with this id. `build` runs inside the write queue, so it sees the
   * record as stored right now (useful to keep values the new version does not carry).
   * @param {'trips'|'fillups'} kind
   * @param {string} id
   * @param {(existing: object|null) => object} build returns the full record to store (its id must be `id`)
   * @returns {Promise<{ created: boolean, record: object }>} resolves after the file is written
   */
  upsert(kind, id, build) {
    const name = collection(kind);
    return this.#enqueue(async () => {
      const list = this.#data[name];
      const index = list.findIndex((record) => record.id === id);
      const existing = index >= 0 ? list[index] : null;
      const record = Object.freeze({ ...build(existing), id });
      const next = index >= 0 ? list.with(index, record) : [...list, record];
      await this.#commit({ ...this.#data, [name]: next });
      return { created: existing === null, record };
    });
  }

  /**
   * Deletes the record with this id.
   * @param {'trips'|'fillups'} kind
   * @param {string} id
   * @returns {Promise<boolean>} false when there was no such record
   */
  remove(kind, id) {
    const name = collection(kind);
    return this.#enqueue(async () => {
      const list = this.#data[name];
      const index = list.findIndex((record) => record.id === id);
      if (index < 0) return false;
      await this.#commit({ ...this.#data, [name]: list.toSpliced(index, 1) });
      return true;
    });
  }

  /**
   * Waits for every queued write (used on shutdown).
   * @returns {Promise<void>} never rejects
   */
  flush() {
    return this.#queue;
  }

  #enqueue(operation) {
    const result = this.#queue.then(operation);
    this.#queue = result.then(
      () => undefined,
      () => undefined, // a failed write must not block the next ones
    );
    return result;
  }

  async #commit(next) {
    await writeFileAtomic(this.#file, serialize(next));
    this.#data = next;
  }
}

/**
 * Writes a text file atomically: `<file>.tmp` + fsync, then rename over `file` (retried on Windows
 * while another program holds the file open).
 * @param {string} file
 * @param {string} text UTF-8 content
 * @returns {Promise<void>}
 */
export async function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp`;
  const handle = await fsp.open(tmp, 'w', 0o600);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await renameWithRetry(tmp, file);
}

/**
 * Renames, retrying the transient Windows errors (EPERM/EACCES/EBUSY while the target is open).
 * @param {string} from
 * @param {string} to
 * @returns {Promise<void>}
 */
export async function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      if (attempt >= RENAME_ATTEMPTS || !RENAME_RETRY_CODES.has(err?.code)) throw err;
      await delay(10 * 2 ** attempt);
    }
  }
}

/**
 * File-name-safe timestamp, e.g. 2026-12-05T08-30-00-000Z (Windows forbids ':' in file names).
 * @param {Date} [date]
 * @returns {string}
 */
export function fileTimestamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

function collection(kind) {
  if (kind !== 'trips' && kind !== 'fillups') throw new TypeError(`Coleção desconhecida: ${String(kind)}`);
  return kind;
}

async function loadDatabase(file, log) {
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return { trips: [], fillups: [] };
    throw err;
  }
  const data = parseDatabase(text);
  if (data) return data;
  const backup = `${file}.corrupt-${fileTimestamp()}`;
  await renameWithRetry(file, backup); // if even this fails, refuse to start rather than overwrite the data
  log(
    `Atenção: o arquivo ${file} estava corrompido ou em um formato desconhecido. ` +
      `Ele foi guardado como ${backup} e o servidor começou com os dados vazios.`,
  );
  return { trips: [], fillups: [] };
}

/** @returns {{ trips: object[], fillups: object[] } | null} null when the content is not a valid database */
function parseDatabase(text) {
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, '')); // Notepad may add a BOM
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || (parsed.version !== undefined && parsed.version !== DB_VERSION)) return null;
  const trips = parseRecords(parsed.trips, LATER_TRIP_FIELDS);
  const fillups = parseRecords(parsed.fillups);
  return trips && fillups ? { trips, fillups } : null;
}

/**
 * Validates a record list; duplicated ids (hand edits) keep the last copy.
 * @param {unknown} value
 * @param {readonly string[]} [laterFields] fields that records saved by an older version may lack (→ null)
 */
function parseRecords(value, laterFields = []) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const byId = new Map();
  for (const record of value) {
    if (!isPlainObject(record) || typeof record.id !== 'string' || record.id === '') return null;
    const copy = { ...record };
    for (const field of laterFields) if (!Object.hasOwn(copy, field)) copy[field] = null;
    byId.delete(record.id); // keeps the order of the last occurrence
    byId.set(record.id, Object.freeze(copy));
  }
  return [...byId.values()];
}

/** One record per line: readable, diff-friendly and still compact. */
function serialize({ trips, fillups }) {
  const list = (records) =>
    records.length === 0 ? '[]' : `[\n    ${records.map((record) => JSON.stringify(record)).join(',\n    ')}\n  ]`;
  return `{\n  "version": ${DB_VERSION},\n  "trips": ${list(trips)},\n  "fillups": ${list(fillups)}\n}\n`;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
