// Sends the live readings of each drive to the OBD Livre API (POST /api/v1/trips/{id}/readings,
// docs/API.md), which keeps them, builds the trips and computes the consumption. The phone keeps
// nothing on disk: while the server cannot be reached the readings wait in memory only, up to a
// limit (the newest BUFFER_MAX_MS of readings or BUFFER_MAX_CYCLES cycles); past it the oldest go
// first and are counted. When the server answers again the batches go out one at a time, oldest
// first, each with the same seq and the same content as before, so a batch the server already got
// (an answer lost on the way back) is recognised as a duplicate and never counted twice.
//
// Runs in Node: the clock, the timers and the sending are injectable (tests/streamer.test.js).
import { pidKey } from '../obd/trip-sample.js';
import { request, isConfigured, SyncError } from './sync.js';
import { formatNumberBR } from './stats.js';

/** A batch is closed (and sent) this often while a drive goes on. */
export const BATCH_EVERY_MS = 5000;
/** Most reading cycles in one batch (the API's own limit). */
export const MAX_BATCH_CYCLES = 1000;
/** The memory buffer keeps at most this much of readings (by their time)… */
export const BUFFER_MAX_MS = 10 * 60 * 1000;
/** …and at most this many cycles, whichever comes first. */
export const BUFFER_MAX_CYCLES = 20000;
/** Longest wait between two tries while the server cannot be reached. */
export const RETRY_MAX_MS = 60 * 1000;

/** A server that answers 404 on the readings route is the API from before the live sending. */
const OUTDATED_SERVER = 'O servidor respondeu, mas não recebe as leituras ao vivo (rota /trips/{id}/readings). Atualize a OBD Livre API no servidor; até lá, as leituras esperam na memória do celular.';

/** PIDs the app derives itself (instant consumption, km/L, trip distance) never go: the server derives its own. */
const FIRST_DERIVED_PID = 0x2000;

/**
 * The readings of one cycle as the API takes them: { "0D": 42, "1001": 12.6 }, numbers only, without
 * the PIDs the app derives itself; null when nothing is left.
 * @param {Map<number, unknown>|Iterable<[number, unknown]>} values
 * @returns {Record<string, number>|null}
 */
export function readingsOf(values) {
  const out = {};
  let any = false;
  for (const [pid, v] of values ?? []) {
    if (!Number.isInteger(pid) || pid < 0 || pid >= FIRST_DERIVED_PID) continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    out[pidKey(pid)] = v;
    any = true;
  }
  return any ? out : null;
}

/**
 * True when the server refused the batch for what it is, so sending it again can never help: its
 * own validation error (400 validation_error), 413 (too large) or 422. Anything else — no network,
 * a timeout, 5xx, a wrong token (401), an address that is not the API (404), a proxy answering 400 —
 * may be fixed by waiting or by the user, so the batch stays in memory and is tried again.
 */
export function isDefinitiveRejection(err) {
  if (!(err instanceof SyncError) || !err.status) return false;
  if (err.status === 413 || err.status === 422) return true;
  return err.status === 400 && err.serverCode === 'validation_error';
}

/** POST /trips/{id}/readings through sync.js (the native bridge inside the Android app). */
function defaultSend(tripId, body) {
  return request('POST', `/trips/${encodeURIComponent(tripId)}/readings`, { body });
}

/**
 * @typedef {{ t: number, v: Record<string, number> }} Cycle
 * @typedef {{ tripId: string, seq: number, final: boolean, body: object }} Batch  body = what is POSTed
 * @typedef {Object} StreamStatus
 * @property {'not-configured'|'idle'|'live'|'sending'|'error'} state
 *   idle: no drive and nothing waiting; live: the last send went through (or none was needed yet)
 * @property {boolean} configured
 * @property {string|null} tripId     drive in progress
 * @property {number|null} lastSentAt epoch ms of the last batch the server accepted
 * @property {string|null} lastError  why the last try failed (cleared by the next success)
 * @property {number} bufferedCycles  cycles in memory not yet accepted by the server
 * @property {number} bufferedSeconds time span of those cycles
 * @property {number} pendingBatches  closed batches waiting to go
 * @property {number} dropped         cycles discarded because the memory limit was reached
 * @property {number} rejected        cycles in batches the server refused for good
 */

export class ReadingStreamer {
  /**
   * @param {Object} [options]
   * @param {(tripId: string, body: object) => Promise<any>} [options.send]
   * @param {() => boolean} [options.configured] whether the API address and token are set
   * @param {() => { vehicle?: object, config?: object, appVersion?: string }} [options.context]
   *   read when each batch is closed
   * @param {(status: StreamStatus) => void} [options.onStatus]
   * @param {(dir: 'info'|'error', text: string) => void} [options.onLog]
   * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timers]
   * @param {() => number} [options.now]
   */
  constructor({
    send = defaultSend,
    configured = () => isConfigured(),
    context = () => ({}),
    onStatus = () => {},
    onLog = () => {},
    timers = globalThis,
    now = () => Date.now(),
    everyMs = BATCH_EVERY_MS,
    maxBatchCycles = MAX_BATCH_CYCLES,
    maxBufferMs = BUFFER_MAX_MS,
    maxBufferCycles = BUFFER_MAX_CYCLES,
    retryMaxMs = RETRY_MAX_MS,
  } = {}) {
    Object.assign(this, { send, configured, context, onStatus, onLog, timers, now });
    Object.assign(this, { everyMs, maxBatchCycles, maxBufferMs, maxBufferCycles, retryMaxMs });
    /** @type {{ id: string, startedAt: number, nextSeq: number, cycles: Cycle[] }|null} */
    this.trip = null;
    /** @type {Batch[]} closed batches, oldest first */
    this.queue = [];
    /** Next seq of the drives already ended that still have batches waiting (a split needs one). */
    this.nextSeqs = new Map();
    /** @type {Batch|null} */
    this.inFlight = null;
    this.lastSentAt = null;
    this.lastError = null;
    this.failures = 0;
    this.retryAt = 0;
    this.dropped = 0;
    this.rejected = 0;
    this._timer = null;
    this._flushing = null;
  }

  /** True while there is a drive or something waiting to go. */
  get active() { return !!this.trip || this.queue.length > 0; }

  /** Opens a drive: from now on the cycles pushed are its readings (seq starts at 0). */
  startTrip(id, startedAt = this.now()) {
    if (this.trip) this.endTrip();
    this.trip = { id, startedAt, nextSeq: 0, cycles: [] };
    this._schedule();
    this._emit();
  }

  /**
   * Adds one reading cycle to the drive in progress (nothing without one).
   * @param {number} t epoch ms
   * @param {Map<number, unknown>} values
   * @returns {boolean} true when something was kept
   */
  push(t, values) {
    if (!this.trip || !Number.isFinite(t)) return false;
    const v = readingsOf(values);
    if (!v) return false;
    this.trip.cycles.push({ t, v });
    this._enforceLimit();
    return true;
  }

  /**
   * Ends the drive: what is left goes in its last batch, marked final (an empty one when everything
   * already went), and the sending starts at once.
   * @returns {{ id: string, batches: number }|null}
   */
  endTrip() {
    const trip = this.trip;
    if (!trip) return null;
    this._seal(trip, true);
    this.trip = null;
    this.flush();
    this._emit();
    return { id: trip.id, batches: trip.nextSeq };
  }

  /** The connection may be back (network back, app in front, address or token changed): try now. */
  retryNow() {
    this.failures = 0;
    this.retryAt = 0;
    if (this.trip) this._seal(this.trip, false);
    this.flush();
    this._emit();
  }

  /** Stops the timer (the buffer stays as it is). */
  dispose() {
    if (this._timer != null) this.timers.clearTimeout(this._timer);
    this._timer = null;
  }

  // ------------------------------------------------------------------ status

  /** @returns {StreamStatus} */
  status() {
    const configured = !!this.configured();
    let state = 'idle';
    if (!configured) state = 'not-configured';
    else if (this.failures > 0 && this.lastError) state = 'error';
    else if (this.inFlight) state = 'sending';
    else if (this.active) state = 'live';
    const cycles = this._bufferedCycles();
    const span = this._span(true);
    return {
      state,
      configured,
      tripId: this.trip?.id ?? null,
      lastSentAt: this.lastSentAt,
      lastError: this.lastError,
      bufferedCycles: cycles,
      bufferedSeconds: cycles ? Math.round(span / 1000) : 0,
      pendingBatches: this.queue.length,
      dropped: this.dropped,
      rejected: this.rejected,
    };
  }

  _emit() {
    try { this.onStatus(this.status()); } catch (err) { console.error(err); }
  }

  // ------------------------------------------------------------------ batches

  /** Closes the cycles of the drive into batches of at most maxBatchCycles (an empty final one too). */
  _seal(trip, final) {
    const cycles = trip.cycles;
    trip.cycles = [];
    if (!cycles.length && !final) return;
    const ctx = this._context();
    for (let i = 0; i < cycles.length || (final && i === 0); i += this.maxBatchCycles) {
      const samples = cycles.slice(i, i + this.maxBatchCycles);
      const last = i + this.maxBatchCycles >= cycles.length;
      this.queue.push(this._batch(trip.id, trip.startedAt, trip.nextSeq++, final && last, samples, ctx));
    }
    if (final) this.nextSeqs.set(trip.id, trip.nextSeq);
  }

  _context() {
    try { return this.context() || {}; } catch (err) { console.error(err); return {}; }
  }

  _batch(tripId, startedAt, seq, final, samples, ctx) {
    const body = { seq, startedAt: new Date(startedAt).toISOString(), final };
    if (ctx.vehicle) body.vehicle = ctx.vehicle;
    if (ctx.config) body.config = ctx.config;
    if (ctx.appVersion) body.appVersion = ctx.appVersion;
    body.samples = samples;
    return { tripId, seq, final, startedAt, body };
  }

  /** A new seq for a drive (the one in progress or one already ended). */
  _takeSeq(tripId) {
    if (this.trip?.id === tripId) return this.trip.nextSeq++;
    const seq = this.nextSeqs.get(tripId) ?? 0;
    this.nextSeqs.set(tripId, seq + 1);
    return seq;
  }

  /** The same batch without its readings (a final marker must still reach the server). */
  _emptied(batch) {
    const { samples, ...rest } = batch.body;
    return { ...batch, body: { ...rest, samples: [] } };
  }

  // ------------------------------------------------------------------ memory limit

  _bufferedCycles() {
    let n = this.trip?.cycles.length ?? 0;
    for (const b of this.queue) n += b.body.samples.length;
    return n;
  }

  /** Time span of the cycles in memory (the batch on its way left out unless `withInFlight`). */
  _span(withInFlight = false) {
    let min = Infinity;
    let max = -Infinity;
    const see = (cycles) => {
      if (!cycles.length) return;
      min = Math.min(min, cycles[0].t);
      max = Math.max(max, cycles.at(-1).t);
    };
    for (const b of this.queue) if (withInFlight || b !== this.inFlight) see(b.body.samples);
    if (this.trip) see(this.trip.cycles);
    return max > min ? max - min : 0;
  }

  /** Discards the oldest readings while the memory holds more than allowed. */
  _enforceLimit() {
    let lost = 0;
    for (;;) {
      const overCount = this._bufferedCycles() > this.maxBufferCycles;
      if (!overCount && this._span() <= this.maxBufferMs) break;
      const i = this.queue.findIndex((b) => b !== this.inFlight && b.body.samples.length > 0);
      if (i >= 0) {
        const b = this.queue[i];
        lost += b.body.samples.length;
        // The final marker stays (empty): the server still learns the drive is over.
        if (b.final) this.queue[i] = this._emptied(b);
        else this.queue.splice(i, 1);
        continue;
      }
      const cycles = this.trip?.cycles;
      if (!cycles?.length) break;
      let cut = 1;
      if (overCount) cut = Math.max(cut, this._bufferedCycles() - this.maxBufferCycles);
      else {
        const newest = cycles.at(-1).t;
        while (cut < cycles.length && newest - cycles[cut].t > this.maxBufferMs) cut++;
      }
      cycles.splice(0, cut);
      lost += cut;
    }
    if (lost) {
      if (this.dropped === 0) this.onLog('error', 'Envio ao vivo: a memória de espera encheu; as leituras mais antigas estão sendo descartadas.');
      this.dropped += lost;
    }
  }

  // ------------------------------------------------------------------ timer and sending

  _schedule() {
    if (this._timer != null || !this.active) return;
    this._timer = this.timers.setTimeout(() => {
      this._timer = null;
      this._tick();
    }, this.everyMs);
    this._timer?.unref?.();
  }

  _tick() {
    if (this.trip) this._seal(this.trip, false);
    this._enforceLimit();
    this.flush();
    this._emit();
    this._schedule();
  }

  /**
   * Sends the waiting batches one at a time, oldest first, until one fails or none is left.
   * @returns {Promise<void>}
   */
  flush() {
    if (this._flushing) return this._flushing;
    if (!this.queue.length || !this.configured() || this.now() < this.retryAt) return Promise.resolve();
    this._flushing = this._drain().finally(() => {
      this._flushing = null;
      this._schedule();
      this._emit();
    });
    return this._flushing;
  }

  async _drain() {
    while (this.queue.length && this.configured() && this.now() >= this.retryAt) {
      const batch = this.queue[0];
      this.inFlight = batch;
      this._emit();
      let error = null;
      try {
        await this.send(batch.tripId, batch.body);
      } catch (err) {
        error = err;
      }
      this.inFlight = null;
      if (this.queue[0] !== batch) continue; // cannot happen (the batch on its way is never dropped)
      if (!error) {
        this.queue.shift();
        this.lastSentAt = this.now();
        this.lastError = null;
        this.failures = 0;
        this.retryAt = 0;
        this._forgetEnded(batch.tripId);
        continue;
      }
      if (isDefinitiveRejection(error)) {
        this._refused(batch, error);
        continue;
      }
      this.failures++;
      this.lastError = error instanceof SyncError && error.status === 404 && error.serverCode !== null
        ? OUTDATED_SERVER
        : error?.message || String(error);
      this.retryAt = this.now() + Math.min(this.everyMs * 2 ** (this.failures - 1), this.retryMaxMs);
      if (this.failures === 1) this.onLog('error', `Envio ao vivo: ${this.lastError}`);
      return;
    }
  }

  /** The server refused the batch for good: split it (413) or drop its readings, keeping the order. */
  _refused(batch, error) {
    const samples = batch.body.samples;
    if (error.status === 413 && samples.length > 1) {
      const half = Math.ceil(samples.length / 2);
      const ctx = { vehicle: batch.body.vehicle, config: batch.body.config, appVersion: batch.body.appVersion };
      // Nothing was kept under this seq (a refused batch is refused whole), so the first half reuses it.
      const first = this._batch(batch.tripId, batch.startedAt, batch.seq, false, samples.slice(0, half), ctx);
      const second = this._batch(batch.tripId, batch.startedAt, this._takeSeq(batch.tripId), batch.final, samples.slice(half), ctx);
      this.queue.splice(0, 1, first, second);
      return;
    }
    this.rejected += samples.length;
    const reason = error.serverText || error.message;
    this.lastError = `o servidor recusou ${formatNumberBR(samples.length)} ${samples.length === 1 ? 'leitura' : 'leituras'}: ${reason}`;
    this.onLog('error', `Envio ao vivo: ${this.lastError}`);
    if (batch.final && samples.length) this.queue[0] = this._emptied(batch);
    else {
      this.queue.shift();
      this._forgetEnded(batch.tripId);
    }
  }

  _forgetEnded(tripId) {
    if (this.trip?.id !== tripId && !this.queue.some((b) => b.tripId === tripId)) this.nextSeqs.delete(tripId);
  }
}

// ------------------------------------------------------------------ texts for the UI

/** "12 leituras", "1.234 leituras" */
const readingsText = (n) => `${formatNumberBR(n)} ${n === 1 ? 'leitura' : 'leituras'}`;

/** "45 s", "3 min 20 s" */
function secondsText(s) {
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
}

/**
 * Texts of the live sending for the Integração card and the Painel.
 * @param {StreamStatus} st
 * @param {{ formatDate?: (ms: number) => string }} [options]
 * @returns {{ line: string, short: string, error: boolean, warning: string|null }}
 *   line: the whole state; short: a few words for a pill; warning: readings lost
 */
export function describeStreamStatus(st, { formatDate = (ms) => new Date(ms).toLocaleString('pt-BR') } = {}) {
  const warnings = [];
  if (st.dropped) warnings.push(`${readingsText(st.dropped)} ${st.dropped === 1 ? 'descartada' : 'descartadas'} porque o celular ficou tempo demais sem alcançar o servidor (a memória guarda só os últimos ${BUFFER_MAX_MS / 60000} minutos).`);
  if (st.rejected) warnings.push(`${readingsText(st.rejected)} ${st.rejected === 1 ? 'recusada' : 'recusadas'} pelo servidor.`);
  const warning = warnings.length ? warnings.join(' ') : null;
  if (st.state === 'not-configured') {
    return {
      line: 'Servidor não configurado: as leituras do carro não estão indo para lugar nenhum (o app não guarda nada no celular). Informe o endereço e o token do servidor.',
      short: 'Sem servidor',
      error: true,
      warning,
    };
  }
  const waiting = st.bufferedCycles
    ? ` ${readingsText(st.bufferedCycles)} (${secondsText(st.bufferedSeconds)}) esperando na memória para reenvio.`
    : '';
  const last = st.lastSentAt ? ` Último envio: ${formatDate(st.lastSentAt)}.` : '';
  if (st.state === 'error') {
    return {
      line: `Sem conseguir enviar: ${st.lastError}${/[.!?…]$/.test(st.lastError) ? '' : '.'}${waiting}${last}`,
      short: 'Sem rede',
      error: true,
      warning,
    };
  }
  if (st.tripId) {
    return { line: `Enviando as leituras ao vivo para o servidor.${waiting}${last}`, short: 'Enviando', error: false, warning };
  }
  if (st.pendingBatches) {
    return { line: `Terminando de enviar a última viagem.${waiting}${last}`, short: 'Enviando', error: false, warning };
  }
  return { line: `Nenhuma viagem em andamento: as leituras vão para o servidor assim que o carro responder.${last}`, short: '', error: false, warning };
}
