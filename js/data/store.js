/**
 * @file Session recording in IndexedDB (browser) and the {@link Recorder} that buffers live
 * samples and writes them in chunks.
 *
 * Database `obd-livre`, version 1:
 * - `sessions`: keyPath `id` (autoIncrement) — session metadata ({@link SessionMeta}).
 * - `chunks`: keyPath `['sessionId', 'seq']`, index `bySession` — `{ sessionId, seq, frames }`,
 *   each with up to {@link CHUNK_FRAMES} frames `[t, ...values]`.
 *
 * The module imports cleanly in Node: `indexedDB`, `IDBKeyRange` and `navigator` are only touched
 * inside functions. Every transaction is short (one operation); errors are rethrown as `Error`s
 * with pt-BR messages (the original error is in `cause`).
 */

import { normalizeColumns, normalizeFrames, normalizeSessionMeta } from './export.js';

const DB_NAME = 'obd-livre';
const DB_VERSION = 1;
const SESSIONS = 'sessions';
const CHUNKS = 'chunks';
const BY_SESSION = 'bySession';

/** Maximum frames per stored chunk; the Recorder also flushes when its buffer reaches this. */
export const CHUNK_FRAMES = 500;
/** Frames kept in memory while the database keeps failing (older ones are dropped beyond this). */
const MAX_BUFFERED_FRAMES = 100 * CHUNK_FRAMES;

/**
 * @typedef {import('./export.js').SessionMeta} SessionMeta
 * @typedef {import('./export.js').SessionColumn} SessionColumn
 * @typedef {Array<number|null>} Frame  `[t, ...values]`
 */

/**
 * @typedef {Object} Store
 * @property {(info: { startedAt?: number, vehicle?: { label?: string, vin?: string|null, protocol?: string|null },
 *   columns: Array<{ id: number|string, key: string, name: string, unit: string, decimals?: number }> }) => Promise<number>} createSession
 * @property {(sessionId: number, seq: number, frames: Frame[]) => Promise<void>} appendFrames
 * @property {(sessionId: number, info: { endedAt?: number, frameCount?: number, summary?: object|null }) => Promise<void>} endSession
 * @property {() => Promise<SessionMeta[]>} listSessions   newest first
 * @property {(id: number) => Promise<SessionMeta|null>} getSession  null when not found
 * @property {(sessionId: number) => Promise<Frame[]>} getFrames
 * @property {(id: number, label: string) => Promise<void>} renameSession
 * @property {(id: number) => Promise<void>} deleteSession
 * @property {(meta: object, frames: Frame[]) => Promise<number>} importSession  returns the new id
 * @property {() => Promise<{ usage: number|null, quota: number|null } | null>} estimate
 * @property {() => Promise<boolean>} persist   asks the browser not to evict the data
 * @property {() => Promise<void>} clearAll     deletes every session
 */

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/**
 * @param {unknown} v
 * @returns {v is number}
 */
function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * @param {unknown} id
 * @returns {id is number}
 */
function isId(id) {
  return Number.isInteger(id) && /** @type {number} */ (id) > 0;
}

/** Error raised by this module (message already in pt-BR). */
class StoreError extends Error {}

/**
 * Wraps a DOMException/Error into an Error with a pt-BR message. Errors already produced by this
 * module are returned unchanged.
 * @param {unknown} err
 * @param {string} context pt-BR description of the failed operation
 * @returns {Error}
 */
function storageError(err, context) {
  if (err instanceof StoreError) return err;
  const name = /** @type {any} */ (err)?.name;
  const reasons = {
    QuotaExceededError: 'o espaço de armazenamento do navegador acabou. Exporte e apague sessões antigas',
    InvalidStateError: 'o banco de dados foi fechado. Recarregue a página',
    VersionError: 'a versão do banco de dados é incompatível. Recarregue a página',
    NotFoundError: 'dados não encontrados',
    DataError: 'dados inválidos',
    ReadOnlyError: 'o banco de dados está somente leitura',
    AbortError: 'a operação foi cancelada',
    TransactionInactiveError: 'a operação expirou',
    UnknownError: 'erro desconhecido do navegador (o disco pode estar cheio)',
    SecurityError: 'o navegador bloqueou o armazenamento local (modo privado?)',
  };
  const reason = /** @type {Record<string, string>} */ (reasons)[name] ?? 'erro no armazenamento local';
  const error = new StoreError(`${context}: ${reason}.`, { cause: err });
  if (name) /** @type {any} */ (error).code = name;
  return error;
}

/**
 * @template T
 * @param {IDBRequest<T>} request
 * @returns {Promise<T>}
 */
function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Runs `fn` in a transaction and resolves with its result once the transaction completes.
 * `fn` may only await IndexedDB requests of this transaction.
 * @template T
 * @param {IDBDatabase} db
 * @param {string|string[]} stores
 * @param {IDBTransactionMode} mode
 * @param {(tx: IDBTransaction) => Promise<T>|T} fn
 * @param {string} context pt-BR description for errors
 * @returns {Promise<T>}
 */
async function run(db, stores, mode, fn, context) {
  /** @type {IDBTransaction} */
  let tx;
  try {
    tx = db.transaction(stores, mode);
  } catch (err) {
    throw storageError(err, context);
  }
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new DOMException('Transação cancelada', 'AbortError'));
  });
  done.catch(() => {}); // handled below; avoids "unhandled rejection" when fn throws first
  let result;
  try {
    result = await fn(tx);
  } catch (err) {
    try { tx.abort(); } catch { /* already finished */ }
    throw storageError(err, context);
  }
  try {
    await done;
  } catch (err) {
    throw storageError(err, context);
  }
  return result;
}

/**
 * Key range covering every chunk of a session (primary keys `[sessionId, seq]`).
 * @param {number} sessionId
 */
function chunkRange(sessionId) {
  return globalThis.IDBKeyRange.bound([sessionId, -Infinity], [sessionId, Infinity]);
}

/**
 * Session record as stored (internal bookkeeping fields included).
 * @param {object} meta normalized meta
 * @param {Record<string, unknown>} extra
 */
function sessionRecord(meta, extra) {
  const rec = { ...meta, ...extra };
  delete /** @type {any} */ (rec).id;
  return rec;
}

// ---------------------------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------------------------

/** @type {Promise<IDBDatabase>|null} */
let dbPromise = null;

/** @returns {Promise<IDBDatabase>} */
function openDatabase() {
  return new Promise((resolve, reject) => {
    let idb;
    try {
      idb = globalThis.indexedDB;
    } catch (err) {
      reject(storageError(err, 'Não foi possível abrir o banco de dados local'));
      return;
    }
    if (!idb || typeof idb.open !== 'function') {
      reject(new StoreError('Este navegador não oferece armazenamento local (IndexedDB); não é possível gravar sessões.'));
      return;
    }
    /** @type {IDBOpenDBRequest} */
    let request;
    try {
      request = idb.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(storageError(err, 'Não foi possível abrir o banco de dados local'));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SESSIONS)) {
        db.createObjectStore(SESSIONS, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(CHUNKS)) {
        const chunks = db.createObjectStore(CHUNKS, { keyPath: ['sessionId', 'seq'] });
        chunks.createIndex(BY_SESSION, 'sessionId', { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab wants a newer version: step aside so it can upgrade.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      // The browser closed the connection (storage cleared, disk errors): reopen next time.
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(storageError(request.error, 'Não foi possível abrir o banco de dados local'));
    request.onblocked = () => {
      // An older connection in another tab has not closed yet; the request stays pending until
      // it does (handled by its onversionchange).
    };
  });
}

/**
 * Opens (once) the session database.
 * @returns {Promise<Store>}
 * @throws {Error} (pt-BR) when IndexedDB is unavailable or cannot be opened
 */
export async function openStore() {
  if (!dbPromise) {
    dbPromise = openDatabase();
    dbPromise.catch(() => {
      dbPromise = null; // allow a retry
    });
  }
  const db = await dbPromise;
  return createStore(db);
}

/**
 * @param {IDBDatabase} db
 * @returns {Store}
 */
function createStore(db) {
  /** @type {Store} */
  const store = {
    async createSession(info) {
      const i = info ?? {};
      const meta = normalizeSessionMeta({
        startedAt: isNum(i.startedAt) ? i.startedAt : Date.now(),
        endedAt: null,
        vehicle: i.vehicle,
        columns: i.columns,
      }, []);
      const record = sessionRecord(meta, { endedAt: null, frameCount: 0, chunkCount: 0, lastT: null });
      return run(db, SESSIONS, 'readwrite',
        (tx) => req(tx.objectStore(SESSIONS).add(record)).then((key) => Number(key)),
        'Não foi possível criar a sessão');
    },

    async appendFrames(sessionId, seq, frames) {
      if (!isId(sessionId) || !Number.isInteger(seq) || seq < 0) {
        throw new StoreError('Não foi possível gravar os dados: sessão ou bloco inválido.');
      }
      const rows = Array.isArray(frames) ? frames.filter((f) => Array.isArray(f) && isNum(f[0])) : [];
      if (rows.length === 0) return;
      await run(db, [SESSIONS, CHUNKS], 'readwrite', async (tx) => {
        const sessions = tx.objectStore(SESSIONS);
        const chunks = tx.objectStore(CHUNKS);
        const session = await req(sessions.get(sessionId));
        if (!session) throw new StoreError('Não foi possível gravar os dados: a sessão não existe mais.');
        const existing = await req(chunks.get([sessionId, seq]));
        chunks.put({ sessionId, seq, frames: rows });
        const replaced = existing && Array.isArray(existing.frames) ? existing.frames.length : 0;
        session.frameCount = Math.max(0, (session.frameCount || 0) + rows.length - replaced);
        if (!existing) session.chunkCount = (session.chunkCount || 0) + 1;
        const lastT = /** @type {number} */ (rows[rows.length - 1][0]);
        if (!isNum(session.lastT) || lastT > session.lastT) session.lastT = lastT;
        sessions.put(session);
      }, 'Não foi possível gravar os dados da sessão');
    },

    async endSession(sessionId, info) {
      const i = info ?? {};
      await run(db, SESSIONS, 'readwrite', async (tx) => {
        const sessions = tx.objectStore(SESSIONS);
        const session = await req(sessions.get(sessionId));
        if (!session) throw new StoreError('Não foi possível finalizar a sessão: ela não existe mais.');
        session.endedAt = isNum(i.endedAt) ? i.endedAt : Date.now();
        if (Number.isInteger(i.frameCount) && i.frameCount >= 0) session.frameCount = i.frameCount;
        if (i.summary !== undefined) {
          session.summary = normalizeSessionMeta({ summary: i.summary }, []).summary;
        }
        sessions.put(session);
      }, 'Não foi possível finalizar a sessão');
    },

    async listSessions() {
      const all = await run(db, SESSIONS, 'readonly',
        (tx) => req(tx.objectStore(SESSIONS).getAll()), 'Não foi possível listar as sessões');
      return (all || []).sort((a, b) => ((b.startedAt ?? 0) - (a.startedAt ?? 0)) || (b.id - a.id));
    },

    async getSession(id) {
      if (!isId(id)) return null;
      const s = await run(db, SESSIONS, 'readonly',
        (tx) => req(tx.objectStore(SESSIONS).get(id)), 'Não foi possível ler a sessão');
      return s ?? null;
    },

    async getFrames(sessionId) {
      if (!isId(sessionId)) return [];
      const chunks = await run(db, CHUNKS, 'readonly',
        (tx) => req(tx.objectStore(CHUNKS).index(BY_SESSION).getAll(sessionId)),
        'Não foi possível ler os dados da sessão');
      /** @type {Frame[]} */
      const frames = [];
      for (const chunk of (chunks || []).sort((a, b) => a.seq - b.seq)) {
        if (Array.isArray(chunk.frames)) for (const f of chunk.frames) frames.push(f);
      }
      return frames;
    },

    async renameSession(id, label) {
      if (!isId(id)) throw new StoreError('Não foi possível renomear: sessão inválida.');
      const clean = normalizeSessionMeta({ label }, []).label;
      await run(db, SESSIONS, 'readwrite', async (tx) => {
        const sessions = tx.objectStore(SESSIONS);
        const session = await req(sessions.get(id));
        if (!session) throw new StoreError('Não foi possível renomear: a sessão não existe mais.');
        session.label = clean;
        sessions.put(session);
      }, 'Não foi possível renomear a sessão');
    },

    async deleteSession(id) {
      if (!isId(id)) return;
      await run(db, [SESSIONS, CHUNKS], 'readwrite', (tx) => {
        tx.objectStore(CHUNKS).delete(chunkRange(id));
        tx.objectStore(SESSIONS).delete(id);
      }, 'Não foi possível apagar a sessão');
    },

    async importSession(meta, frames) {
      const columns = normalizeColumns(/** @type {any} */ (meta)?.columns);
      const { frames: rows } = normalizeFrames(frames, columns.length);
      const clean = normalizeSessionMeta(meta, rows);
      if (!isNum(clean.startedAt)) clean.startedAt = Date.now();
      const chunkCount = Math.ceil(rows.length / CHUNK_FRAMES);
      const record = sessionRecord(clean, {
        frameCount: rows.length,
        chunkCount,
        lastT: rows.length ? rows[rows.length - 1][0] : null,
        imported: true,
        importedAt: Date.now(),
      });
      return run(db, [SESSIONS, CHUNKS], 'readwrite', async (tx) => {
        const id = Number(await req(tx.objectStore(SESSIONS).add(record)));
        const chunks = tx.objectStore(CHUNKS);
        for (let seq = 0; seq < chunkCount; seq++) {
          chunks.put({ sessionId: id, seq, frames: rows.slice(seq * CHUNK_FRAMES, (seq + 1) * CHUNK_FRAMES) });
        }
        return id;
      }, 'Não foi possível importar a sessão');
    },

    async estimate() {
      try {
        const est = await /** @type {any} */ (globalThis.navigator)?.storage?.estimate?.();
        if (!est) return null;
        return { usage: isNum(est.usage) ? est.usage : null, quota: isNum(est.quota) ? est.quota : null };
      } catch {
        return null;
      }
    },

    async persist() {
      try {
        const storage = /** @type {any} */ (globalThis.navigator)?.storage;
        if (!storage || typeof storage.persist !== 'function') return false;
        if (typeof storage.persisted === 'function' && await storage.persisted()) return true;
        return Boolean(await storage.persist());
      } catch {
        return false;
      }
    },

    async clearAll() {
      await run(db, [SESSIONS, CHUNKS], 'readwrite', (tx) => {
        tx.objectStore(CHUNKS).clear();
        tx.objectStore(SESSIONS).clear();
      }, 'Não foi possível apagar as sessões');
    },
  };
  return store;
}

// ---------------------------------------------------------------------------------------------
// Recorder
// ---------------------------------------------------------------------------------------------

/**
 * Records live samples into a {@link Store}: frames are buffered in memory and written as chunks
 * every `flushEveryMs` and whenever the buffer reaches {@link CHUNK_FRAMES} frames. Chunks already
 * written survive a page reload. If the database fails, frames stay buffered and are retried on
 * the next flush (beyond 50 000 buffered frames the oldest are dropped and counted).
 */
export class Recorder {
  /**
   * @param {Pick<Store, 'createSession'|'appendFrames'|'endSession'|'getSession'>} store
   * @param {{ vehicle?: { label?: string, vin?: string|null, protocol?: string|null },
   *   columns: Array<{ id: number|string, key: string, name: string, unit: string, decimals?: number }>,
   *   flushEveryMs?: number, now?: () => number, onError?: (err: Error) => void }} options
   *   `now` (default Date.now) gives `startedAt`/`endedAt`; `onError` reports write failures.
   */
  constructor(store, options) {
    if (!store || typeof store.createSession !== 'function' || typeof store.appendFrames !== 'function' ||
        typeof store.endSession !== 'function' || typeof store.getSession !== 'function') {
      throw new TypeError('Recorder: armazenamento inválido.');
    }
    const o = options ?? {};
    this._store = store;
    this._vehicle = o.vehicle ?? {};
    this._columns = normalizeColumns(o.columns);
    this._flushEveryMs = isNum(o.flushEveryMs) && o.flushEveryMs >= 50 ? o.flushEveryMs : 5000;
    this._now = typeof o.now === 'function' ? o.now : () => Date.now();
    this._onError = typeof o.onError === 'function' ? o.onError : null;
    /** @type {'idle'|'starting'|'recording'|'stopping'|'stopped'} */
    this._state = 'idle';
    /** @type {number|null} */
    this._sessionId = null;
    /** @type {number|null} */
    this._startedAt = null;
    /** @type {Promise<number>|null} */
    this._startPromise = null;
    /** @type {Promise<SessionMeta|null>|null} */
    this._stopPromise = null;
    /** @type {ReturnType<typeof setInterval>|null} */
    this._timer = null;
    /** @type {Promise<void>} */
    this._chain = Promise.resolve();
    this._resetCounters();
  }

  _resetCounters() {
    /** @type {Frame[]} */
    this._buffer = [];
    this._seq = 0;
    this._frameCount = 0;
    this._persisted = 0;
    this._dropped = 0;
    /** @type {Error|null} */
    this._lastError = null;
    this._sizeFlushPending = false;
    /** No size-triggered flush before this time (ms, Date.now()) — set after a failure. */
    this._retryAfter = 0;
  }

  /** @returns {number|null} id of the current/last session */
  get sessionId() {
    return this._sessionId;
  }

  /** @returns {number} frames accepted in this session (buffered + written, minus dropped) */
  get frameCount() {
    return this._frameCount;
  }

  /** @returns {number|null} start time (from `now()`) */
  get startedAt() {
    return this._startedAt;
  }

  /** @returns {boolean} true between start() and stop() */
  get recording() {
    return this._state === 'recording';
  }

  /** @returns {number} frames lost because the database kept failing */
  get droppedFrames() {
    return this._dropped;
  }

  /** @returns {Error|null} last write error, if any */
  get lastError() {
    return this._lastError;
  }

  /**
   * Creates the session and starts the periodic flush. Calling it while recording returns the
   * current id; after stop() it starts a new session.
   * @returns {Promise<number>} session id
   */
  async start() {
    if (this._state === 'recording') return /** @type {number} */ (this._sessionId);
    if (this._state === 'starting' && this._startPromise) return this._startPromise;
    if (this._state === 'stopping' && this._stopPromise) await this._stopPromise.catch(() => {});
    this._state = 'starting';
    this._startPromise = (async () => {
      const startedAt = this._now();
      try {
        const id = await this._store.createSession({ startedAt, vehicle: this._vehicle, columns: this._columns });
        this._resetCounters();
        this._sessionId = id;
        this._startedAt = startedAt;
        this._chain = Promise.resolve();
        this._state = 'recording';
        this._timer = setInterval(() => {
          this.flush().catch(() => {});
        }, this._flushEveryMs);
        /** @type {any} */ (this._timer)?.unref?.(); // never keep a Node process alive
        return id;
      } catch (err) {
        this._state = 'idle';
        throw err;
      }
    })();
    return this._startPromise;
  }

  /**
   * Adds one sample (ignored when not recording or when `t` is not a finite number).
   * @param {number} t timestamp in epoch ms
   * @param {Array<number|null>|Map<number|string, number|null>} values aligned with the columns,
   *   or a Map keyed by column id (as delivered by LivePoller); non-numbers are stored as null
   */
  push(t, values) {
    if (this._state !== 'recording' || !isNum(t)) return;
    const n = this._columns.length;
    /** @type {Frame} */
    const frame = new Array(n + 1);
    frame[0] = t;
    for (let i = 0; i < n; i++) {
      const v = values instanceof Map ? values.get(/** @type {any} */ (this._columns[i].id))
        : Array.isArray(values) ? values[i] : null;
      frame[i + 1] = isNum(v) ? v : null;
    }
    this._buffer.push(frame);
    this._frameCount += 1;
    // One pending size-triggered flush at a time; after a failure wait for the periodic retry.
    if (this._buffer.length >= CHUNK_FRAMES && !this._sizeFlushPending && Date.now() >= this._retryAfter) {
      this._sizeFlushPending = true;
      this.flush().catch(() => {}).then(() => {
        this._sizeFlushPending = false;
      });
    }
  }

  /**
   * Writes the buffered frames now (serialized with other flushes).
   * @returns {Promise<void>} rejects with the storage error (frames stay buffered for a retry)
   */
  flush() {
    const next = this._chain.then(() => this._flushNow());
    this._chain = next.catch(() => {});
    return next;
  }

  async _flushNow() {
    const id = this._sessionId;
    if (id === null) return;
    while (this._buffer.length > 0) {
      const frames = this._buffer.splice(0, CHUNK_FRAMES);
      try {
        await this._store.appendFrames(id, this._seq, frames);
      } catch (err) {
        this._buffer.unshift(...frames);
        this._trimBuffer();
        this._retryAfter = Date.now() + this._flushEveryMs;
        this._lastError = err instanceof Error ? err : new Error(String(err));
        this._report(this._lastError);
        throw this._lastError;
      }
      this._seq += 1;
      this._persisted += frames.length;
    }
  }

  _trimBuffer() {
    const excess = this._buffer.length - MAX_BUFFERED_FRAMES;
    if (excess > 0) {
      this._buffer.splice(0, excess);
      this._dropped += excess;
      this._frameCount -= excess;
    }
  }

  /** @param {Error} err */
  _report(err) {
    if (!this._onError) return;
    try {
      this._onError(err);
    } catch {
      /* a failing UI callback must not break recording */
    }
  }

  /**
   * Stops recording: writes the remaining frames, finalizes the session (`endedAt`, final
   * `frameCount` = frames actually written) and returns its metadata. Idempotent.
   * @param {object} [summary] optional JSON-safe summary (e.g. trip computer state)
   * @returns {Promise<SessionMeta|null>} null when nothing was recorded
   */
  async stop(summary) {
    if (this._state === 'starting' && this._startPromise) {
      try {
        await this._startPromise;
      } catch {
        return null;
      }
    }
    if (this._state === 'stopping' && this._stopPromise) return this._stopPromise;
    if (this._state !== 'recording') {
      if (this._sessionId === null) return null;
      return this._store.getSession(this._sessionId).catch(() => null);
    }
    this._state = 'stopping';
    if (this._timer !== null) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this._stopPromise = (async () => {
      const id = /** @type {number} */ (this._sessionId);
      try {
        await this.flush();
      } catch {
        // Already reported through onError; the unwritten frames are lost.
        this._dropped += this._buffer.length;
        this._frameCount -= this._buffer.length;
        this._buffer = [];
      }
      try {
        await this._store.endSession(id, {
          endedAt: this._now(),
          frameCount: this._persisted,
          summary: summary === undefined ? null : summary,
        });
      } finally {
        this._state = 'stopped';
      }
      return this._store.getSession(id);
    })();
    return this._stopPromise;
  }
}
