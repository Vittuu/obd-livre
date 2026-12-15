/**
 * OBD Livre API — live readings from the app and the trips the server builds from them.
 *
 * The app is only a bridge between the ELM327 adapter and this server: it streams every polling cycle
 * in batches (POST /trips/{tripId}/readings) and the server stores them, builds the trip and computes
 * the fuel with the same code the app shows on screen (js/obd/trip-sample.js + js/obd/fuel.js).
 *
 * Storage, outside db.json (which is rewritten whole on every change):
 * - <data>/readings/<id>.ndjson: one JSON line per accepted batch, append-only. Each append is
 *   fsynced before the batch is answered, so a 200 means the readings are on disk.
 * - <data>/readings/<id>.closed: marker of a trip already closed (its record in `trips` is final).
 *   Trips without it are still open: the start-up sweep closes those idle for 5 minutes and sets the
 *   timer of the others, so a trip open when the server stopped still closes.
 * - A last line cut short by a crash in the middle of a write is never acknowledged: it is ignored
 *   when reading and cut off before the next append, so it never corrupts the next batch.
 * - File names escape every character other than a-z, 0-9, - and _ as %XX (":" is not allowed on
 *   Windows, and "A"/"a" would be the same file on a case-insensitive disk). Names that would exceed
 *   the 255-byte component limit use a SHA-256 name; startup recovers the id from the stored batch.
 *
 * Each trip has its own queue: batches, closing and deletion of one trip never overlap, and the seq
 * index (which batches are stored) is rebuilt from the file the first time the trip is touched.
 */
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { TripComputer } from '../js/obd/fuel.js';
import { TripSampleBuilder, pidFromKey } from '../js/obd/trip-sample.js';

/** Folder of the readings, inside the data folder. */
export const READINGS_DIR = 'readings';
/** A trip without a new batch for this long is closed (ms). */
export const IDLE_CLOSE_MS = 5 * 60_000;
/** While a trip is open, its record in `trips` is rebuilt at most this often (ms). */
export const LIVE_UPDATE_MS = 60_000;
/** Same rule as buildTripRecord in js/main.js: below both, the drive is not a trip. */
export const SHORT_TRIP = Object.freeze({ distanceKm: 0.1, durationS: 120 });

const PID = Object.freeze({ SPEED: 0x0d, CAR_DISTANCE: 0x31, ODOMETER: 0xa6 });
const DATA_SUFFIX = '.ndjson';
const CLOSED_SUFFIX = '.closed';

/** Case-safe trip file name, bounded for every id accepted by the API. */
export function fileNameFor(id) {
  const escaped = id.replace(/[^a-z0-9_-]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  if (escaped.length + Math.max(DATA_SUFFIX.length, CLOSED_SUFFIX.length) <= 255) return escaped;
  return `~${createHash('sha256').update(id).digest('hex')}`;
}

/** Decode legacy names, or verify a hashed name against the id stored in its first valid batch. */
export function idFromFileName(name, storedId = null) {
  if (name.startsWith('~')) return typeof storedId === 'string' && fileNameFor(storedId) === name ? storedId : null;
  try {
    return decodeURIComponent(name);
  } catch {
    return null;
  }
}

/**
 * Builds the trip record (the fields of POST /trips) from the stored batches, or null when the drive
 * is too short to be a trip. Pure: same batches, same record.
 * @param {string} id
 * @param {Array<{ seq: number, startedAt: string, vehicle?: object|null, config?: object|null,
 *   appVersion?: string|null, samples: Array<{ t: number, v: Record<string, number|null> }> }>} batches
 *   in the order they arrived (the first one gives startedAt)
 * @returns {Record<string, unknown>|null}
 */
export function buildTrip(id, batches) {
  if (batches.length === 0) return null;
  const startedMs = Date.parse(batches[0].startedAt);
  // "The most recent" is the app's order (seq), not the arrival order: a batch resent after a
  // network failure arrives late but is older.
  const bySeq = [...batches].sort((a, b) => a.seq - b.seq);
  const latest = (key) => bySeq.findLast((batch) => batch[key] !== null && batch[key] !== undefined)?.[key] ?? null;
  const config = latest('config');
  const vehicle = latest('vehicle');
  const appVersion = latest('appVersion');

  const samples = sortedSamples(bySeq);
  const flex = config?.fuel === 'flex';
  const computer = new TripComputer(config ?? undefined, { now: () => startedMs });
  const builder = new TripSampleBuilder();
  let maxSpeed = null;
  let lastT = null;
  const counters = { carDistanceStartKm: null, carDistanceEndKm: null, odometerStartKm: null, odometerEndKm: null };
  for (const { t, v } of samples) {
    const values = new Map();
    for (const [key, value] of Object.entries(v)) {
      const pid = pidFromKey(key);
      if (pid !== null) values.set(pid, value);
    }
    computer.update(builder.push(t, values, { flex }));
    lastT = lastT === null ? t : Math.max(lastT, t);
    const speed = values.get(PID.SPEED);
    if (typeof speed === 'number' && speed >= 0 && (maxSpeed === null || speed > maxSpeed)) maxSpeed = speed;
    const distance = values.get(PID.CAR_DISTANCE);
    if (typeof distance === 'number' && distance >= 0) {
      counters.carDistanceStartKm ??= distance;
      counters.carDistanceEndKm = distance;
    }
    const odometer = values.get(PID.ODOMETER);
    if (typeof odometer === 'number' && odometer >= 0) {
      counters.odometerStartKm ??= odometer;
      counters.odometerEndKm = odometer;
    }
  }

  const state = computer.state;
  const endMs = Math.max(lastT ?? startedMs, startedMs);
  const elapsedS = (endMs - startedMs) / 1000;
  if (state.distanceKm < SHORT_TRIP.distanceKm && Math.max(elapsedS, state.durationS) < SHORT_TRIP.durationS) return null;
  const used = computer.config;
  const price = config && typeof config.pricePerUnit === 'number' ? config.pricePerUnit : null;
  const r = (x, n) => Math.round(x * 10 ** n) / 10 ** n;
  return {
    id,
    startedAt: new Date(startedMs).toISOString(),
    endedAt: new Date(endMs).toISOString(),
    distanceKm: r(state.distanceKm, 3),
    fuelUsed: r(state.fuelUsed, 3),
    fuelUnit: state.unit === 'm³' ? 'm³' : 'L',
    idleFuelUsed: r(state.idleFuelUsed, 3),
    durationS: Math.round(state.durationS || elapsedS),
    maxSpeedKmh: maxSpeed === null ? null : Math.round(maxSpeed),
    // Same rule as the app's trip record (buildTripRecord): all km over all fuel.
    avgKmPerUnit: state.fuelUsed > 0.01 ? r(state.distanceKm / state.fuelUsed, 2) : null,
    cost: price === null ? null : r(state.fuelUsed * price, 2),
    fuel: config?.fuel ?? null,
    ethanolShare: config?.fuel === 'flex' ? used.ethanolShare : null,
    // The live rate may be stale at the end of the drive: the last method used is what counts.
    method: state.method ?? computer.snapshot().method ?? null,
    correction: used.correction,
    ...counters,
    vehicle: vehicle ? { label: vehicle.label ?? null, vin: vehicle.vin ?? null } : null,
    appVersion,
  };
}

/** Every sample of the batches, ordered by t (ties: batch order, then position in the batch). */
function sortedSamples(batches) {
  const all = [];
  for (const batch of batches) for (const sample of batch.samples) all.push(sample);
  return all.sort((a, b) => a.t - b.t); // stable
}

/**
 * Reads a readings file: the valid batches in arrival order (one per seq, the first stored wins) and
 * the byte length of the complete lines. A line cut short (no final newline) or unreadable is skipped.
 * @param {string} file
 * @returns {Promise<{ batches: object[], validLength: number, size: number, badLines: number }|null>}
 *   null when the file does not exist
 */
async function readBatches(file) {
  let buffer;
  try {
    buffer = await fsp.readFile(file);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
  const end = buffer.lastIndexOf(0x0a) + 1; // after the last newline: only complete lines count
  const text = buffer.subarray(0, end).toString('utf8');
  const batches = [];
  const seen = new Set();
  let badLines = end < buffer.length ? 1 : 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let batch;
    try {
      batch = JSON.parse(line);
    } catch {
      badLines++;
      continue;
    }
    if (!isStoredBatch(batch)) {
      badLines++;
      continue;
    }
    if (seen.has(batch.seq)) continue;
    seen.add(batch.seq);
    batches.push(batch);
  }
  return { batches, validLength: end, size: buffer.length, badLines };
}

function isStoredBatch(batch) {
  return (
    batch !== null &&
    typeof batch === 'object' &&
    Number.isInteger(batch.seq) &&
    typeof batch.startedAt === 'string' &&
    Number.isFinite(Date.parse(batch.startedAt)) &&
    Array.isArray(batch.samples)
  );
}

/**
 * The open trips and their readings. Create with {@link openLiveTrips}.
 */
export class LiveTrips {
  #dir;
  #now;
  #timers;
  #log;
  #writeTrip;
  #removeTrip;
  /** @type {Map<string, TripEntry>} */
  #trips = new Map();
  /** Work started by timers, awaited by flush(). */
  #pending = new Set();
  #closed = false;

  /**
   * @param {{ dir: string, writeTrip: (record: object) => Promise<unknown>,
   *   now?: () => number, timers?: { setTimeout: Function, clearTimeout: Function },
   *   log?: (line: string) => void }} options `writeTrip` stores a trip record through the same path
   *   as POST /trips; `timers` and `now` are the clock (tests use a manual one).
   */
  constructor({ dir, writeTrip, now = Date.now, timers = globalThis, log = () => {} }) {
    this.#dir = dir;
    this.#writeTrip = writeTrip;
    this.#now = now;
    this.#timers = timers;
    this.#log = log;
  }

  /** Folder of the readings files. */
  get dir() {
    return this.#dir;
  }

  /**
   * Start-up sweep: every trip without the closed marker is open. The ones idle for IDLE_CLOSE_MS are
   * closed now; the others get their timer.
   * @returns {Promise<void>}
   */
  async start() {
    await fsp.mkdir(this.#dir, { recursive: true });
    const names = await fsp.readdir(this.#dir);
    const closed = new Set(names.filter((n) => n.endsWith(CLOSED_SUFFIX)).map((n) => n.slice(0, -CLOSED_SUFFIX.length)));
    for (const name of names) {
      if (!name.endsWith(DATA_SUFFIX)) continue;
      const base = name.slice(0, -DATA_SUFFIX.length);
      if (closed.has(base)) continue;
      let id = null;
      try {
        let storedId = null;
        if (base.startsWith('~')) {
          const read = await readBatches(path.join(this.#dir, name));
          storedId = read?.batches[0]?.tripId;
        }
        id = idFromFileName(base, storedId);
        if (id === null || fileNameFor(id) !== base) {
          this.#log(`Atenção: arquivo de leituras com nome inesperado ignorado: ${name}`);
          continue;
        }
        await this.#run(id, async (entry) => {
          await this.#load(entry);
          const idleFor = this.#now() - (entry.lastReceivedAt ?? 0);
          if (idleFor >= IDLE_CLOSE_MS) await this.#finishLogged(entry);
          else this.#schedule(entry, IDLE_CLOSE_MS - idleFor);
        });
      } catch (err) {
        this.#log(`Erro ao fechar a viagem ${id ?? name} que estava aberta: ${err?.stack ?? err}`);
      }
    }
  }

  /**
   * Stores one batch (already validated) and updates the trip.
   * @param {string} id
   * @param {{ seq: number, startedAt: string, final: boolean, vehicle: object|null, config: object|null,
   *   appVersion: string|null, samples: Array<{ t: number, v: Record<string, number|null> }> }} batch
   * @returns {Promise<{ duplicate: boolean, stored: number }>} resolves once the batch is on disk
   */
  addBatch(id, batch) {
    return this.#run(id, async (entry) => {
      await this.#load(entry);
      if (entry.seqs.has(batch.seq)) {
        // A final batch resent because closing failed the first time: try again.
        if (batch.final && !entry.closed) await this.#finishLogged(entry);
        return { duplicate: true, stored: entry.seqs.get(batch.seq) };
      }
      const wasClosed = entry.closed;
      if (wasClosed) {
        // Reopened: if the server stops before closing it again, the start-up sweep closes it.
        await fsp.rm(this.#closedFile(id), { force: true });
        entry.closed = false;
      }
      const receivedAt = this.#now();
      const line = {
        tripId: id,
        seq: batch.seq,
        receivedAt: new Date(receivedAt).toISOString(),
        startedAt: batch.startedAt,
        final: batch.final,
        vehicle: batch.vehicle,
        config: batch.config,
        appVersion: batch.appVersion,
        samples: batch.samples,
      };
      try {
        await appendLine(this.#dataFile(id), `${JSON.stringify(line)}\n`);
      } catch (err) {
        entry.loaded = false; // a half-written line is cut off by the next load
        throw err;
      }
      entry.seqs.set(batch.seq, batch.samples.length);
      entry.lastReceivedAt = receivedAt;
      if (batch.final) {
        await this.#finishLogged(entry);
      } else {
        this.#schedule(entry, IDLE_CLOSE_MS);
        const due = entry.lastBuiltAt === null || receivedAt - entry.lastBuiltAt >= LIVE_UPDATE_MS;
        if (wasClosed || due) {
          try {
            await this.#rebuild(entry);
          } catch (err) {
            this.#log(`Erro ao atualizar a viagem ${id} com as leituras: ${err?.stack ?? err}`);
          }
        }
      }
      return { duplicate: false, stored: batch.samples.length };
    });
  }

  /**
   * The stored readings of a trip, ordered by t, optionally in [from, to).
   * @param {string} id
   * @param {{ from?: number|null, to?: number|null }} [range] epoch ms
   * @returns {Promise<{ tripId: string, startedAt: string, samples: Array<{ t: number, v: object }> }|null>}
   *   null when there are no readings
   */
  async readings(id, { from = null, to = null } = {}) {
    const read = await readBatches(this.#dataFile(id));
    if (!read || read.batches.length === 0) return null;
    const samples = sortedSamples(read.batches).filter(({ t }) => (from === null || t >= from) && (to === null || t < to));
    return { tripId: id, startedAt: read.batches[0].startedAt, samples };
  }

  /**
   * Deletes the readings of a trip and, in the same turn of its queue, runs `alsoRemove` (the trip
   * record), so a batch or a timer of this trip never writes it back in between.
   * @param {string} id
   * @param {() => Promise<boolean>} [alsoRemove]
   * @returns {Promise<{ readings: boolean, record: boolean }>}
   */
  remove(id, alsoRemove = async () => false) {
    return this.#run(id, async (entry) => {
      this.#cancel(entry);
      let readings = false;
      try {
        await fsp.rm(this.#dataFile(id));
        readings = true;
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      await fsp.rm(this.#closedFile(id), { force: true });
      entry.loaded = false;
      const record = await alsoRemove();
      return { readings, record };
    });
  }

  /**
   * Waits for every queued batch and every closing started by a timer.
   * @returns {Promise<void>}
   */
  async flush() {
    for (;;) {
      const waiting = [...this.#pending, ...[...this.#trips.values()].map((entry) => entry.queue)];
      if (waiting.length === 0) return;
      await Promise.allSettled(waiting);
      if (this.#pending.size === 0 && [...this.#trips.values()].every((entry) => entry.idle)) return;
    }
  }

  /**
   * Stops the timers (on shutdown) and waits for the work in progress. Open trips stay open on disk:
   * the next start-up closes them.
   * @returns {Promise<void>}
   */
  async close() {
    this.#closed = true;
    for (const entry of this.#trips.values()) this.#cancel(entry);
    await this.flush();
  }

  // -------------------------------------------------------------------------------------------

  #dataFile(id) {
    return path.join(this.#dir, `${fileNameFor(id)}${DATA_SUFFIX}`);
  }

  #closedFile(id) {
    return path.join(this.#dir, `${fileNameFor(id)}${CLOSED_SUFFIX}`);
  }

  /** Runs `operation` in the trip's queue; entries of closed trips leave memory when idle. */
  #run(id, operation) {
    let entry = this.#trips.get(id);
    if (!entry) {
      entry = new TripEntry(id);
      this.#trips.set(id, entry);
    }
    const current = entry;
    current.idle = false;
    const result = current.queue.then(() => operation(current));
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    current.queue = tail;
    void tail.then(() => {
      if (current.queue !== tail) return; // more work queued
      current.idle = true;
      if (current.timer === null && (!current.loaded || current.closed) && this.#trips.get(id) === current) {
        this.#trips.delete(id);
      }
    });
    return result;
  }

  /** First touch of a trip: rebuilds the seq index from its file (cutting off a half-written line). */
  async #load(entry) {
    if (entry.loaded) return;
    const file = this.#dataFile(entry.id);
    const read = await readBatches(file);
    entry.seqs = new Map();
    entry.lastReceivedAt = null;
    entry.lastBuiltAt = null;
    if (read) {
      if (read.validLength < read.size) {
        await fsp.truncate(file, read.validLength);
        this.#log(`Leituras da viagem ${entry.id}: a última linha estava incompleta (gravação interrompida) e foi descartada.`);
      } else if (read.badLines > 0) {
        this.#log(`Leituras da viagem ${entry.id}: ${read.badLines} linha(s) ilegível(is) ignorada(s).`);
      }
      for (const batch of read.batches) {
        entry.seqs.set(batch.seq, batch.samples.length);
        const at = Date.parse(batch.receivedAt);
        if (Number.isFinite(at) && (entry.lastReceivedAt === null || at > entry.lastReceivedAt)) entry.lastReceivedAt = at;
      }
    }
    entry.closed = await exists(this.#closedFile(entry.id));
    entry.loaded = true;
  }

  /** Rebuilds the record in `trips` from every stored batch (nothing when the drive is too short). */
  async #rebuild(entry) {
    entry.lastBuiltAt = this.#now();
    const read = await readBatches(this.#dataFile(entry.id));
    const record = read ? buildTrip(entry.id, read.batches) : null;
    if (!record) return;
    try {
      await this.#writeTrip(record);
    } catch (err) {
      // Refused by the validation of POST /trips: trying again would give the same answer. Disk
      // errors propagate (the idle timer tries again).
      if (!(typeof err?.status === 'number' && err.status < 500)) throw err;
      this.#log(`A viagem ${entry.id} montada a partir das leituras foi recusada: ${err.message}`);
    }
  }

  /** Closes the trip: final record, then the marker. */
  async #finish(entry) {
    this.#cancel(entry);
    await this.#rebuild(entry);
    await fsp.writeFile(this.#closedFile(entry.id), `${new Date(this.#now()).toISOString()}\n`);
    entry.closed = true;
  }

  /** {@link LiveTrips#finish} for a batch already on disk: a failure is logged and retried by the idle timer. */
  async #finishLogged(entry) {
    try {
      await this.#finish(entry);
    } catch (err) {
      this.#log(`Erro ao fechar a viagem ${entry.id}: ${err?.stack ?? err}`);
      this.#schedule(entry, IDLE_CLOSE_MS);
    }
  }

  #schedule(entry, delay) {
    this.#cancel(entry);
    if (this.#closed) return;
    const timer = this.#timers.setTimeout(() => {
      if (entry.timer !== timer) return;
      entry.timer = null;
      const work = this.#run(entry.id, async (current) => {
        await this.#load(current);
        if (current.closed || current.timer !== null) return; // reopened or rescheduled meanwhile
        await this.#finishLogged(current);
      }).catch((err) => {
        this.#log(`Erro ao fechar a viagem ${entry.id} por inatividade: ${err?.stack ?? err}`);
      });
      this.#pending.add(work);
      void work.finally(() => this.#pending.delete(work));
    }, delay);
    timer?.unref?.();
    entry.timer = timer;
  }

  #cancel(entry) {
    if (entry.timer !== null) {
      this.#timers.clearTimeout(entry.timer);
      entry.timer = null;
    }
  }
}

/** In-memory state of one trip (loaded from its file on first touch). */
class TripEntry {
  constructor(id) {
    this.id = id;
    this.queue = Promise.resolve();
    this.idle = true;
    this.loaded = false;
    this.closed = false;
    /** @type {Map<number, number>} seq → samples stored */
    this.seqs = new Map();
    /** @type {number|null} epoch ms of the last batch received */
    this.lastReceivedAt = null;
    /** @type {number|null} epoch ms of the last rebuild of the record */
    this.lastBuiltAt = null;
    this.timer = null;
  }
}

/**
 * Opens the readings of `dataDir` and runs the start-up sweep.
 * @param {string} dataDir
 * @param {ConstructorParameters<typeof LiveTrips>[0] extends infer O ? Omit<O, 'dir'> : never} options
 * @returns {Promise<LiveTrips>}
 */
export async function openLiveTrips(dataDir, options) {
  const live = new LiveTrips({ ...options, dir: path.join(dataDir, READINGS_DIR) });
  await live.start();
  return live;
}

async function appendLine(file, text) {
  const handle = await fsp.open(file, 'a', 0o600);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function exists(file) {
  try {
    await fsp.access(file);
    return true;
  } catch {
    return false;
  }
}
