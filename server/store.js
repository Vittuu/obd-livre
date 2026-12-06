/**
 * OBD Livre API — JSON file storage: <data>/db.json = { version: 1, trips: [], fillups: [] }.
 *
 * - Loaded once at start. A db.json that is not a valid database stops the server with a pt-BR
 *   CorruptDatabaseError (the file is left untouched; an empty file just starts an empty database).
 * - Before the first write of each day, db.json is copied to db.json.bak-AAAA-MM-DD (7 days kept).
 * - Every change runs through one promise chain, so writes never overlap. Each change writes the whole
 *   database to db.json.tmp (fsync) and renames it over db.json, which is atomic on POSIX and replaces
 *   the file on Windows too (MoveFileEx). Windows refuses the rename while another program holds the
 *   file open (antivirus, indexer), so it is retried with backoff for a few seconds.
 * - The in-memory state changes only after the file is safely on disk: a failed write leaves both the
 *   memory and db.json as they were, and the error reaches the caller (the HTTP layer answers 500).
 * - Records are frozen; callers get read-only snapshots.
 */
import fs from 'node:fs';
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

/** Daily copies of db.json kept next to it (db.json.bak-AAAA-MM-DD). */
export const BACKUP_DAYS = 7;

/** db.json exists but cannot be read as a database: the server must not start (nothing is touched). */
export class CorruptDatabaseError extends Error {
  /**
   * @param {string} file
   * @param {string} problem pt-BR description of what is wrong
   * @param {string|null} latestBackup file name of the most recent daily copy, if any
   */
  constructor(file, problem, latestBackup) {
    super(
      [
        `O arquivo de dados ${file} está danificado (${problem}).`,
        'O servidor não foi iniciado, para não perder nada. Com o servidor fechado:',
        latestBackup
          ? ` - para voltar à cópia de segurança mais recente (${latestBackup}, na mesma pasta), apague o db.json e renomeie essa cópia para db.json;`
          : ' - não há cópia de segurança (db.json.bak-AAAA-MM-DD) nessa pasta;',
        ' - ou, para começar do zero, renomeie o db.json para db.json.velho (os dados antigos ficam guardados nele).',
      ].join('\n'),
    );
    this.name = 'CorruptDatabaseError';
    this.file = file;
    this.problem = problem;
  }
}

/**
 * Opens (or creates) the database in `dataDir`.
 * @param {string} dataDir folder of db.json (created when missing)
 * @param {{ log?: (line: string) => void }} [options] receives warnings (e.g. a failed daily copy)
 * @returns {Promise<Store>}
 * @throws {CorruptDatabaseError} when db.json exists but is not a valid database
 */
export async function openStore(dataDir, { log = () => {} } = {}) {
  await fsp.mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, DB_FILE);
  const data = await loadDatabase(file);
  return new Store(file, data, { log });
}

/** In-memory database backed by db.json. Create it with {@link openStore}. */
export class Store {
  #file;
  #data;
  #queue = Promise.resolve();
  #log;
  /** Local day (AAAA-MM-DD) of the last daily copy of db.json. */
  #backedUp = null;

  /**
   * @param {string} file path of db.json
   * @param {{ trips: object[], fillups: object[] }} data validated, frozen records
   * @param {{ log?: (line: string) => void }} [options]
   */
  constructor(file, data, { log = () => {} } = {}) {
    this.#file = file;
    this.#data = { version: DB_VERSION, trips: data.trips, fillups: data.fillups };
    this.#log = log;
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
    await this.#backupToday();
    await writeFileAtomic(this.#file, serialize(next));
    this.#data = next;
  }

  /**
   * Before the first write of each local day, copies db.json to db.json.bak-AAAA-MM-DD (the data as it
   * was at the start of the day) and keeps the BACKUP_DAYS most recent copies. A failed copy is logged
   * and never blocks the write.
   */
  async #backupToday() {
    const day = localDay();
    if (this.#backedUp === day) return;
    const dir = path.dirname(this.#file);
    try {
      await fsp.copyFile(this.#file, `${this.#file}.bak-${day}`, fs.constants.COPYFILE_EXCL);
    } catch (err) {
      // ENOENT: no db.json yet; EEXIST: today's copy was made by an earlier run.
      if (err?.code !== 'ENOENT' && err?.code !== 'EEXIST') {
        this.#log(`Atenção: não foi possível fazer a cópia de segurança diária de ${this.#file}: ${err?.message ?? err}`);
        return;
      }
    }
    this.#backedUp = day;
    try {
      const copies = (await fsp.readdir(dir)).filter((name) => BACKUP_NAME.test(name)).sort();
      for (const name of copies.slice(0, Math.max(0, copies.length - BACKUP_DAYS))) await fsp.rm(path.join(dir, name), { force: true });
    } catch {
      // old copies stay; nothing is lost
    }
  }
}

const BACKUP_NAME = /^db\.json\.bak-\d{4}-\d{2}-\d{2}$/;

/** AAAA-MM-DD in the server's time zone. */
function localDay(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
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

async function loadDatabase(file) {
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return { trips: [], fillups: [] };
    throw err;
  }
  // An empty file holds nothing to lose: start empty.
  if (text.replace(/^﻿/, '').trim() === '') return { trips: [], fillups: [] };
  const { data, problem } = parseDatabase(text);
  if (data) return data;
  let latest = null;
  try {
    latest = (await fsp.readdir(path.dirname(file))).filter((name) => BACKUP_NAME.test(name)).sort().at(-1) ?? null;
  } catch {
    // no listing: the message just says there is no copy
  }
  throw new CorruptDatabaseError(file, problem, latest);
}

/**
 * @returns {{ data: { trips: object[], fillups: object[] }, problem?: undefined } | { data: null, problem: string }}
 *   problem: pt-BR description of why the content is not a valid database
 */
function parseDatabase(text) {
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, '')); // Notepad may add a BOM
  } catch (err) {
    return { data: null, problem: `o conteúdo não é um JSON válido: ${err?.message ?? err}` };
  }
  if (!isPlainObject(parsed)) return { data: null, problem: 'o conteúdo não é um objeto { "trips": [...], "fillups": [...] }' };
  if (parsed.version !== undefined && parsed.version !== DB_VERSION) {
    return { data: null, problem: `versão ${JSON.stringify(parsed.version)} desconhecida (esperada ${DB_VERSION})` };
  }
  const trips = parseRecords(parsed.trips, LATER_TRIP_FIELDS, fillFirstReceivedAt);
  if (!trips) return { data: null, problem: 'a lista "trips" é inválida ou tem um registro sem "id"' };
  const fillups = parseRecords(parsed.fillups);
  if (!fillups) return { data: null, problem: 'a lista "fillups" é inválida ou tem um registro sem "id"' };
  return { data: { trips, fillups } };
}

/**
 * Validates a record list; duplicated ids (hand edits) keep the last copy.
 * @param {unknown} value
 * @param {readonly string[]} [laterFields] fields that records saved by an older version may lack (→ null)
 * @param {(record: Record<string, unknown>) => void} [fill] fields of an older version whose value is
 *   not null but comes from the record itself (see {@link fillFirstReceivedAt})
 */
function parseRecords(value, laterFields = [], fill = null) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const byId = new Map();
  for (const record of value) {
    if (!isPlainObject(record) || typeof record.id !== 'string' || record.id === '') return null;
    const copy = { ...record };
    for (const field of laterFields) if (!Object.hasOwn(copy, field)) copy[field] = null;
    fill?.(copy);
    byId.delete(record.id); // keeps the order of the last occurrence
    byId.set(record.id, Object.freeze(copy));
  }
  return [...byId.values()];
}

/**
 * Trips stored before `firstReceivedAt` existed take it from their `receivedAt` on load, so every
 * stored record keeps carrying every field. On a trip never corrected that instant *is* the first
 * arrival; on one already corrected it is the only arrival the record ever kept — and from this load
 * on it stops moving, because {@link Store#upsert} never rewrites it (see saveTrip in server/api.js).
 * @param {Record<string, unknown>} trip a copy, not yet frozen
 */
function fillFirstReceivedAt(trip) {
  if (!Object.hasOwn(trip, 'firstReceivedAt')) trip.firstReceivedAt = trip.receivedAt ?? null;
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
