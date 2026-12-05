// OBD Livre — OBD-II service (modes 01, 02, 03, 04, 07, 09, 0A) and the live poller.
//
// Pure with respect to the platform: talks to an ELM327 driver (js/elm/elm327.js) and decodes with
// pids.js / dtc.js. Runs in Node and in the browser (timers only in LivePoller).
//
// Notes
//  - Multi-PID (CAN only, SAE J1979 / ISO 15031-5): up to 6 PIDs per mode 01 request; the reply is
//    `41 p1 data p2 data…`, possibly in a different order than requested. It is walked with
//    PIDS[p].bytes and the walk stops safely at an unknown PID or truncated data. Requested PIDs the
//    ECU omits get value null (unsupported, not an error).
//  - Requests for "PIDs supported" bitmaps (00, 20, 40…) are never mixed with data PIDs.
//  - When several ECUs answer, the engine ECU's data wins (elm.engineEcu).
//  - getSupportedPids(1) also keeps what each ECU supports (supportedByEcu). With physical
//    addressing a scope 'engine' request reaches the engine ECU alone, so PIDs that only another ECU
//    supports are asked separately with scope 'all' (functional addressing, no response-count digit).
//  - LivePoller: the adapter answers ATRV by itself (pin 16), even with the ignition off. While OBD
//    PIDs are polled only their replies count as "the car answers" for the failure streak/backoff.

import { PIDS, decodePid, PSEUDO } from './pids.js';
import { describeDtc } from './dtc.js';
import { parseDtcPayload, decodeDtc, decodeSupportedBitmap, makeError } from '../elm/parse.js';

const VOLTAGE_PID = PSEUDO && Number.isInteger(PSEUDO.ADAPTER_VOLTAGE) ? PSEUDO.ADAPTER_VOLTAGE : 0x1001;
const MAX_PIDS_PER_REQUEST = 6;
const BITMAP_PIDS = new Set([0x00, 0x20, 0x40, 0x60, 0x80, 0xa0, 0xc0, 0xe0]);
const CLEAR_TIMEOUT_MS = 10000;

const DTC_MODES = Object.freeze({
  stored: { hex: '03', name: 'confirmados' },
  pending: { hex: '07', name: 'pendentes' },
  permanent: { hex: '0A', name: 'permanentes' },
});

const MSG = Object.freeze({
  dtcNoData: 'Nenhuma central respondeu ao pedido de códigos (NO DATA). Em muitos carros isso significa que não há códigos; confira se a ignição está ligada.',
  permanentNoData: 'Este carro não informa códigos permanentes (pedido não suportado) ou não há nenhum.',
  invalidKind: 'Tipo de código inválido: use "stored", "pending" ou "permanent".',
  clearRefused: 'A central não confirmou o apagamento dos códigos. Algumas centrais só apagam com a ignição ligada e o motor desligado: desligue o motor, deixe a ignição ligada e tente de novo.',
  noVoltage: 'O adaptador não informou a tensão (ATRV).',
  internal: 'Erro inesperado ao ler os dados. Tente de novo.',
});

// --- Readiness monitors (SAE J1979 PID 01) ----------------------------------------------------

const CONTINUOUS_MONITORS = Object.freeze([
  { key: 'misfire', name: 'Falha de ignição', bit: 0 },
  { key: 'fuelSystem', name: 'Sistema de combustível', bit: 1 },
  { key: 'components', name: 'Componentes', bit: 2 },
]);
const SPARK_MONITORS = Object.freeze([
  { key: 'catalyst', name: 'Catalisador', bit: 0 },
  { key: 'heatedCatalyst', name: 'Catalisador aquecido', bit: 1 },
  { key: 'evap', name: 'Sistema EVAP', bit: 2 },
  { key: 'secondaryAir', name: 'Ar secundário', bit: 3 },
  { key: 'acRefrigerant', name: 'Gás do ar-condicionado', bit: 4 },
  { key: 'oxygenSensor', name: 'Sonda lambda', bit: 5 },
  { key: 'oxygenSensorHeater', name: 'Aquecedor da sonda', bit: 6 },
  { key: 'egrVvt', name: 'EGR/VVT', bit: 7 },
]);
const COMPRESSION_MONITORS = Object.freeze([
  { key: 'nmhcCatalyst', name: 'Catalisador NMHC', bit: 0 },
  { key: 'noxScr', name: 'NOx/SCR', bit: 1 },
  { key: 'boostPressure', name: 'Pressão do turbo', bit: 3 },
  { key: 'exhaustGasSensor', name: 'Sensor de gases de escape', bit: 5 },
  { key: 'pmFilter', name: 'Filtro de partículas', bit: 6 },
  { key: 'egrVvt', name: 'EGR/VVT', bit: 7 },
]);

/**
 * Decodes PID 01 (monitor status since DTCs cleared) per SAE J1979.
 * A: bit 7 MIL, bits 0-6 confirmed DTC count. B: bits 0-2 continuous monitors available (misfire,
 * fuel system, components), bit 3 compression ignition, bits 4-6 the same monitors incomplete.
 * C/D: non-continuous monitors available/incomplete (meaning depends on spark vs compression).
 * With several ECUs: MIL = any, dtcCount = sum, a monitor is available if any ECU supports it and
 * complete only if every ECU that supports it reports it complete.
 * @param {number[]|number[][]} input  data bytes [A, B, C, D] of one ECU, or a list of them (engine first)
 * @returns {{ mil: boolean, dtcCount: number, ignition: 'spark'|'compression',
 *   monitors: { key: string, name: string, available: boolean, complete: boolean, continuous: boolean }[] }|null}
 */
export function decodeMonitorStatus(input) {
  const list = Array.isArray(input) && Array.isArray(input[0]) ? input : [input];
  const valid = list.filter((d) => Array.isArray(d) && d.length >= 4 && d.slice(0, 4).every(isByte));
  if (!valid.length) return null;
  const compression = (valid[0][1] & 0x08) !== 0;
  const specific = compression ? COMPRESSION_MONITORS : SPARK_MONITORS;
  const state = new Map();
  for (const d of [...CONTINUOUS_MONITORS, ...specific]) state.set(d.key, { available: false, incomplete: false });
  const mark = (key, available, incomplete) => {
    if (!available) return;
    const s = state.get(key);
    s.available = true;
    if (incomplete) s.incomplete = true;
  };
  let mil = false;
  let dtcCount = 0;
  for (const [a, b, c, d] of valid) {
    mil = mil || (a & 0x80) !== 0;
    dtcCount += a & 0x7f;
    if (((b & 0x08) !== 0) !== compression) continue; // other ignition type: monitor bits mean something else
    for (const m of CONTINUOUS_MONITORS) mark(m.key, (b >> m.bit) & 1, (b >> (m.bit + 4)) & 1);
    for (const m of specific) mark(m.key, (c >> m.bit) & 1, (d >> m.bit) & 1);
  }
  const monitors = [
    ...CONTINUOUS_MONITORS.map((m) => ({ m, continuous: true })),
    ...specific.map((m) => ({ m, continuous: false })),
  ].map(({ m, continuous }) => {
    const s = state.get(m.key);
    return { key: m.key, name: m.name, available: s.available, complete: s.available && !s.incomplete, continuous };
  });
  return { mil, dtcCount, ignition: compression ? 'compression' : 'spark', monitors };
}

/**
 * Splits a mode 01 multi-PID payload (`41 p1 data p2 data…`) using PIDS[p].bytes. Stops at an unknown
 * PID (its size cannot be known) or at truncated data. The first occurrence of a PID wins.
 * @param {number[]} bytes  payload starting at the mode byte (0x41)
 * @returns {Map<number, number[]>} pid → data bytes
 */
export function splitPidPayload(bytes) {
  const out = new Map();
  if (!Array.isArray(bytes)) return out;
  let i = 1;
  while (i < bytes.length) {
    const pid = bytes[i];
    const len = pidLength(pid);
    if (len === null || i + 1 + len > bytes.length) break;
    if (!out.has(pid)) out.set(pid, bytes.slice(i + 1, i + 1 + len));
    i += 1 + len;
  }
  return out;
}

// --- OBD service ------------------------------------------------------------------------------

/**
 * @typedef {{ value: number|null, raw: number[], ecu: string|null }} PidReading
 */

/**
 * One mode 01 request planned by _planPidRequests: scope 'engine' (physical addressing and count
 * digit when enabled) or 'all' (functional addressing, no count digit).
 * @typedef {{ pids: number[], scope: 'engine'|'all' }} PidGroup
 */

/**
 * High-level OBD-II service on top of the ELM327 driver.
 */
export class OBD {
  /**
   * @param {import('../elm/elm327.js').ELM327} elm
   * @param {{ now?: () => number }} [options]
   */
  constructor(elm, { now } = {}) {
    if (!elm || typeof elm.request !== 'function') throw new TypeError('OBD: driver ELM327 inválido.');
    this.elm = elm;
    this._now = typeof now === 'function' ? now : () => Date.now();
    /**
     * Mode 01 PIDs supported by each ECU (ascending), from the last getSupportedPids(1) that got an
     * answer. Key: responder ('7E8', '7E9', '18DAF110', '10'…), or null with headers off (responders
     * cannot be told apart). Empty until then.
     * @type {Map<string|null, number[]>}
     */
    this.supportedByEcu = new Map();
  }

  /** @returns {string|null} responder used as the engine ECU (the driver's engineEcu). */
  get engineEcu() {
    const e = this.elm.engineEcu;
    return typeof e === 'string' && e ? e : null;
  }

  /**
   * Walks the "supported PIDs" bitmaps (00, 20, 40…) and returns the union over all ECUs.
   * Bitmap PIDs flagged as supported (0x20, 0x40…) are included, as the bitmaps report them.
   * Mode 1 also records each ECU's own list in `supportedByEcu` (used by readPids to reach PIDs
   * that only another ECU supports).
   * @param {number} [mode=1]  1 (current data), 2 (freeze frame 0) or 9 (vehicle information)
   * @returns {Promise<number[]>} ascending
   */
  async getSupportedPids(mode = 1) {
    const m = Number(mode);
    if (m !== 1 && m !== 2 && m !== 9) return [];
    const set = new Set();
    /** @type {Map<string|null, Set<number>>} */
    const perEcu = new Map();
    for (let base = 0x00; base <= 0xe0; base += 0x20) {
      const hex = hex2(m) + hex2(base) + (m === 2 ? '00' : '');
      const res = await this.elm.request(hex, { scope: 'all' });
      if (res.error || !res.messages.length) break;
      let answered = false;
      for (const msg of res.messages) {
        const b = msg.bytes;
        if (b[1] !== base) continue;
        let offset = 2;
        if (m === 2) {
          if (b[2] !== 0x00) continue;
          offset = 3;
        } else if (m === 9 && !this.elm.isCan && b.length >= 7) {
          offset = 3; // non-CAN mode 09 replies carry a message count byte
        }
        if (b.length < offset + 4) continue;
        answered = true;
        const ecu = typeof msg.ecu === 'string' && msg.ecu ? msg.ecu : null;
        if (!perEcu.has(ecu)) perEcu.set(ecu, new Set());
        const own = perEcu.get(ecu);
        for (const pid of decodeSupportedBitmap(base, b.slice(offset, offset + 4))) {
          set.add(pid);
          own.add(pid);
        }
      }
      if (!answered || !set.has(base + 0x20)) break;
    }
    if (m === 1 && perEcu.size) {
      this.supportedByEcu = new Map([...perEcu].map(([ecu, pids]) => [ecu, [...pids].sort((a, b) => a - b)]));
    }
    return [...set].sort((a, b) => a - b);
  }

  /**
   * Reads mode 01 PIDs. CAN + multiPid: groups of up to 6 per request; otherwise one request per PID.
   * With physical addressing, PIDs that the engine ECU does not support but another ECU does (per
   * supportedByEcu, i.e. after getSupportedPids(1)) are asked in separate requests to all ECUs.
   * Pseudo PID 0x1001 reads the adapter voltage (ATRV). Every requested PID gets an entry; missing or
   * unsupported ones have value null. Rejects only when the link drops (DISCONNECTED).
   * @param {number[]} pids
   * @returns {Promise<Map<number, PidReading>>}
   */
  async readPids(pids) {
    const list = normalizePidList(pids);
    const values = new Map();
    const plan = this._planPidRequests(list);
    for (const group of plan.groups) {
      const r = await this._requestPidGroup(group);
      for (const [pid, v] of r.values) values.set(pid, v);
    }
    if (plan.voltage) {
      const v = await this.elm.readVoltage();
      values.set(VOLTAGE_PID, { value: typeof v === 'number' && Number.isFinite(v) ? v : null, raw: [], ecu: null });
    }
    for (const pid of list) if (!values.has(pid)) values.set(pid, { value: null, raw: [], ecu: null });
    return values;
  }

  /**
   * Splits PIDs into requests. Internal, shared with LivePoller.
   * CAN + multiPid: groups of up to 6 PIDs of known size, the others alone; otherwise one per PID.
   * Engine groups come first; with physical addressing the PIDs that only other ECUs support follow
   * in their own groups with scope 'all'.
   * @param {number[]} list  normalized PIDs
   * @returns {{ groups: PidGroup[], voltage: boolean, other: number[] }}
   */
  _planPidRequests(list) {
    const real = [];
    const other = [];
    let voltage = false;
    for (const pid of list) {
      if (pid === VOLTAGE_PID) voltage = true;
      else if (pid >= 0 && pid <= 0xff) real.push(pid);
      else other.push(pid); // other pseudo PIDs are computed elsewhere (trip computer)
    }
    const opt = this.elm.optimizations || {};
    const multi = !!(this.elm.isCan && opt.multiPid);
    // Without physical addressing every ECU already hears scope 'engine' requests.
    const elsewhere = opt.physical ? this._pidsOnlyOnOtherEcus() : new Set();
    const groups = [
      ...groupPids(real.filter((p) => !elsewhere.has(p)), multi).map((pids) => ({ pids, scope: 'engine' })),
      ...groupPids(real.filter((p) => elsewhere.has(p)), multi).map((pids) => ({ pids, scope: 'all' })),
    ];
    return { groups, voltage, other };
  }

  /**
   * Mode 01 PIDs that some other ECU supports and the engine ECU does not (per supportedByEcu).
   * Empty while the engine ECU's own list is unknown.
   * @returns {Set<number>}
   */
  _pidsOnlyOnOtherEcus() {
    const out = new Set();
    const engine = this.engineEcu;
    const map = this.supportedByEcu;
    if (!engine || !(map instanceof Map) || !Array.isArray(map.get(engine))) return out;
    const own = new Set(map.get(engine));
    for (const [ecu, pids] of map) {
      if (ecu === engine || ecu === null || !Array.isArray(pids)) continue;
      for (const pid of pids) if (!own.has(pid)) out.add(pid);
    }
    return out;
  }

  /**
   * One mode 01 request for a group of PIDs. Internal, shared with LivePoller.
   * @param {PidGroup|number[]} group  a plain list of PIDs means scope 'engine'
   * @returns {Promise<{ values: Map<number, PidReading>, error: null|{code: string, message: string}, ms: number }>}
   */
  async _requestPidGroup(group) {
    const pids = groupPidList(group);
    const scope = !Array.isArray(group) && group && group.scope === 'all' ? 'all' : 'engine';
    const values = new Map();
    for (const pid of pids) values.set(pid, { value: null, raw: [], ecu: null });
    if (!pids.length) return { values, error: null, ms: 0 };
    const lengths = pids.map(pidLength);
    const known = lengths.every((n) => n !== null);
    const maxPayloadBytes = known ? 1 + lengths.reduce((sum, n) => sum + 1 + n, 0) : undefined;
    const res = await this.elm.request('01' + pids.map(hex2).join(''), { scope, maxPayloadBytes });
    if (res.error) return { values, error: res.error, ms: res.ms };

    const wanted = new Set(pids);
    const filled = new Set();
    for (const msg of orderByEngine(res.messages, this.elm.engineEcu)) {
      let found;
      if (pids.length === 1 && !known) {
        // Single PID of unknown size: everything after the PID byte.
        found = new Map(msg.bytes[1] === pids[0] ? [[pids[0], msg.bytes.slice(2)]] : []);
      } else {
        found = splitPidPayload(msg.bytes);
      }
      for (const [pid, data] of found) {
        if (!wanted.has(pid) || filled.has(pid)) continue;
        filled.add(pid);
        values.set(pid, { value: safeDecode(pid, data), raw: data, ecu: msg.ecu === undefined ? null : msg.ecu });
      }
    }
    return { values, error: null, ms: res.ms };
  }

  /**
   * Reads diagnostic trouble codes from all ECUs (mode 03 stored, 07 pending, 0A permanent).
   * Codes are deduplicated per ECU + code and described with dtc.js.
   * @param {'stored'|'pending'|'permanent'} [kind='stored']
   * @returns {Promise<{ codes: { code: string, ecu: string|null, description: string, system: string|null,
   *   severityHint: string|null }[], error: null|{code: string, message: string} }>}
   */
  async readDtcs(kind = 'stored') {
    const entry = Object.prototype.hasOwnProperty.call(DTC_MODES, kind) ? DTC_MODES[kind] : null;
    if (!entry) return { codes: [], error: { code: 'INVALID_REQUEST', message: MSG.invalidKind } };
    const res = await this.elm.request(entry.hex, { scope: 'all' });
    if (res.error) {
      if (res.error.code === 'NO_DATA') {
        return { codes: [], error: { code: 'NO_DATA', message: kind === 'permanent' ? MSG.permanentNoData : MSG.dtcNoData } };
      }
      return { codes: [], error: res.error };
    }
    const can = !!this.elm.isCan;
    const seen = new Set();
    const codes = [];
    for (const msg of orderByEngine(res.messages, this.elm.engineEcu)) {
      const ecu = msg.ecu === undefined ? null : msg.ecu;
      for (const code of parseDtcPayload(msg.bytes, { can })) {
        const key = `${ecu || ''}|${code}`;
        if (seen.has(key)) continue;
        seen.add(key);
        codes.push({ code, ecu, ...describe(code) });
      }
    }
    return { codes, error: null };
  }

  /**
   * Clears stored/pending DTCs and freeze frames on all ECUs (mode 04).
   * ok is true only when some ECU confirmed (44) and none refused. Some ECUs confirmed while others
   * refused with a final `7F 04 xx` (`7F 04 78`, "response pending", is not a refusal) → ok false,
   * partial true, error PARTIAL whose pt-BR message names the refusing ECUs, plus `cleared` (ECUs that
   * confirmed, when known) and `refused` ([{ ecu, nrc }], ecu null with headers off).
   * NO_DATA or refusals only → ok false with a pt-BR explanation (and `refused` when there were refusals).
   * @returns {Promise<{ ok: boolean, partial?: boolean, error: null|{code: string, message: string, nrc?: number},
   *   cleared?: string[], refused?: { ecu: string|null, nrc: number }[] }>}
   */
  async clearDtcs() {
    const res = await this.elm.request('04', { scope: 'all', timeoutMs: CLEAR_TIMEOUT_MS });
    const positives = !res.error && Array.isArray(res.messages) ? res.messages : [];
    const cleared = [...new Set(positives.map((m) => m.ecu).filter((e) => typeof e === 'string' && e))];
    const refused = (Array.isArray(res.negatives) ? res.negatives : [])
      .filter((n) => n && isByte(n.nrc) && n.nrc !== 0x78 && !(typeof n.ecu === 'string' && cleared.includes(n.ecu)))
      .map((n) => ({ ecu: typeof n.ecu === 'string' && n.ecu ? n.ecu : null, nrc: n.nrc }));
    if (positives.length) {
      if (!refused.length) return { ok: true, error: null };
      return {
        ok: false,
        partial: true,
        error: { code: 'PARTIAL', message: partialClearMessage(refused), nrc: refused[0].nrc },
        cleared,
        refused,
      };
    }
    const err = res.error || makeError('INVALID_RESPONSE');
    if (err.code === 'NO_DATA' || err.code === 'NEGATIVE_RESPONSE') {
      const out = { code: err.code, message: MSG.clearRefused };
      if (err.nrc !== undefined) out.nrc = err.nrc;
      return refused.length ? { ok: false, error: out, refused } : { ok: false, error: out };
    }
    return { ok: false, error: err };
  }

  /**
   * Readiness monitors, MIL and DTC count (PID 01, all ECUs merged; see decodeMonitorStatus).
   * @returns {Promise<ReturnType<typeof decodeMonitorStatus>>} null when no ECU answered
   */
  async readMonitorStatus() {
    const res = await this.elm.request('0101', { scope: 'all' });
    if (res.error) return null;
    const data = orderByEngine(res.messages, this.elm.engineEcu)
      .filter((m) => m.bytes[1] === 0x01 && m.bytes.length >= 6)
      .map((m) => m.bytes.slice(2, 6));
    return data.length ? decodeMonitorStatus(data) : null;
  }

  /**
   * Freeze frame 0: the DTC that stored it ("020200") and every supported PID ("02" + pid + "00").
   * @returns {Promise<{ dtc: string|null, values: Map<number, { value: number|null, raw: number[] }> }|null>}
   *   null when the ECU has no freeze frame (no reply or DTC 0000)
   */
  async readFreezeFrame() {
    const engine = this.elm.engineEcu;
    const head = await this.elm.request('020200', { scope: 'engine', maxPayloadBytes: 5 });
    if (head.error) return null;
    const msg = orderByEngine(head.messages, engine).find((m) => m.bytes[1] === 0x02 && m.bytes.length >= 5);
    if (!msg) return null;
    if (msg.bytes[3] === 0 && msg.bytes[4] === 0) return null;
    const dtc = decodeDtc(msg.bytes[3], msg.bytes[4]);

    const values = new Map();
    for (const pid of await this._freezeFrameSupported(engine)) {
      if (pid === 0x02 || BITMAP_PIDS.has(pid)) continue;
      const n = pidLength(pid);
      const res = await this.elm.request('02' + hex2(pid) + '00', { scope: 'engine', maxPayloadBytes: n === null ? undefined : 3 + n });
      const m = res.error
        ? null
        : orderByEngine(res.messages, engine).find((x) => x.bytes[1] === pid && x.bytes[2] === 0x00 && x.bytes.length > 3);
      if (!m) {
        values.set(pid, { value: null, raw: [] });
        continue;
      }
      const data = n === null ? m.bytes.slice(3) : m.bytes.slice(3, 3 + n);
      values.set(pid, { value: n !== null && data.length < n ? null : safeDecode(pid, data), raw: data });
    }
    return { dtc, values };
  }

  async _freezeFrameSupported(engine) {
    const set = new Set();
    for (let base = 0x00; base <= 0xe0; base += 0x20) {
      const res = await this.elm.request('02' + hex2(base) + '00', { scope: 'engine', maxPayloadBytes: 7 });
      if (res.error) break;
      const m = orderByEngine(res.messages, engine).find((x) => x.bytes[1] === base && x.bytes[2] === 0x00 && x.bytes.length >= 7);
      if (!m) break;
      const pids = decodeSupportedBitmap(base, m.bytes.slice(3, 7));
      for (const pid of pids) set.add(pid);
      if (!pids.includes(base + 0x20)) break;
    }
    return [...set].sort((a, b) => a - b);
  }

  /**
   * Vehicle information (mode 09): VIN (0902), calibration IDs (0904), CVNs (0906) and ECU name (090A).
   * Each item is asked to the engine ECU first and, when physical addressing is in use and nothing
   * came back, to all ECUs.
   * @returns {Promise<{ vin: string|null, calibrationIds: string[], cvns: string[], ecuName: string|null }>}
   */
  async readVehicleInfo() {
    const vin = await this._readInfo(0x02, extractVin);
    const calibrationIds = await this._readInfo(0x04, extractCalibrationIds);
    const cvns = await this._readInfo(0x06, extractCvns);
    const ecuName = await this._readInfo(0x0a, extractEcuName);
    return { vin, calibrationIds, cvns, ecuName };
  }

  async _readInfo(type, extract) {
    const hex = '09' + hex2(type);
    const engine = this.elm.engineEcu;
    const first = await this.elm.request(hex, { scope: 'engine' });
    let value = extract(first.error ? [] : infotypeEntries(orderByEngine(first.messages, engine), type));
    const physical = !!(this.elm.optimizations && this.elm.optimizations.physical);
    if (isEmptyValue(value) && physical) {
      const all = await this.elm.request(hex, { scope: 'all' });
      value = extract(all.error ? [] : infotypeEntries(orderByEngine(all.messages, engine), type));
    }
    return value;
  }
}

// --- Live poller ------------------------------------------------------------------------------

const SLOW_EVERY = 10;
const VOLTAGE_MIN_INTERVAL_MS = 5000;
const FAILURES_BEFORE_ERROR = 5;
const IDLE_SLEEP_MS = 250;
const SLOW_ONLY_CYCLE_MS = 1000;
const MAX_BACKOFF_MS = 5000;
const STATS_WINDOW_MS = 5000;

/**
 * Continuous polling loop for the dashboard: fast PIDs every cycle, slow PIDs every 10th cycle,
 * adapter voltage (0x1001, ATRV) at most every 5 s. Yields to the event loop (setTimeout 0) between
 * cycles. After 5 consecutive failed requests it calls onError (DISCONNECTED or the last error) and
 * keeps trying with backoff; when the link drops it calls onError({ code: 'DISCONNECTED' }) and stops.
 * The adapter answers ATRV by itself even with the ignition off, so while OBD PIDs are polled a
 * voltage reading never resets the failure streak (only OBD replies count as the car answering; the
 * voltage is still delivered in onSample). An ATRV success counts only when nothing else is polled.
 */
export class LivePoller {
  /**
   * @param {OBD} obd
   * @param {Object} [options]
   * @param {(t: number, values: Map<number, number|null>) => void} [options.onSample]  values of the PIDs read in this cycle
   * @param {(s: { cyclesPerSec: number, requestsPerSec: number, lastCycleMs: number, errors: number }) => void} [options.onStats]
   * @param {(err: { code: string, message: string }) => void} [options.onError]
   * @param {() => number} [options.now]
   */
  constructor(obd, { onSample, onStats, onError, now } = {}) {
    if (!obd || typeof obd._requestPidGroup !== 'function' || typeof obd._planPidRequests !== 'function') {
      throw new TypeError('LivePoller: serviço OBD inválido.');
    }
    this._obd = obd;
    this._onSample = typeof onSample === 'function' ? onSample : null;
    this._onStats = typeof onStats === 'function' ? onStats : null;
    this._onError = typeof onError === 'function' ? onError : null;
    this._now = typeof now === 'function' ? now : (typeof obd._now === 'function' ? obd._now : () => Date.now());
    this._fast = [];
    this._slow = [];
    this._running = false;
    this._paused = false;
    this._stopRequested = false;
    this._restartRequested = false;
    this._loopPromise = null;
    this._busy = false;
    this._idleWaiters = [];
    this._sleeper = null;
    this._resetCounters();
  }

  _resetCounters() {
    this._cycle = 0;
    this._lastVoltageAt = null;
    this._failStreak = 0;
    this._errors = 0;
    this._window = [];
  }

  /**
   * Sets the PIDs to poll. PIDs in both lists count as fast. Takes effect on the next cycle (slow
   * PIDs are read on that cycle too).
   * @param {number[]} fastPids
   * @param {number[]} [slowPids=[]]
   */
  setPids(fastPids, slowPids = []) {
    const fast = normalizePidList(fastPids).filter(isPollable);
    const fastSet = new Set(fast);
    this._fast = fast;
    this._slow = normalizePidList(slowPids).filter((p) => isPollable(p) && !fastSet.has(p));
    this._cycle = 0;
    this._wake('idle');
  }

  /** Starts the loop (no-op when already running; resumes when paused). */
  start() {
    if (this._running) {
      if (this._stopRequested) this._restartRequested = true;
      else if (this._paused) this.resume();
      return;
    }
    this._running = true;
    this._stopRequested = false;
    this._paused = false;
    this._resetCounters();
    this._loopPromise = this._loop()
      .catch((err) => {
        this._safeCall(this._onError, { code: 'INTERNAL_ERROR', message: `${MSG.internal} (${err && err.message ? err.message : err})` });
      })
      .finally(() => {
        this._running = false;
        this._loopPromise = null;
        this._setBusy(false);
        if (this._restartRequested) {
          this._restartRequested = false;
          this.start();
        }
      });
  }

  /**
   * Stops the loop; resolves after the request in flight (if any) has finished.
   * @returns {Promise<void>}
   */
  async stop() {
    this._restartRequested = false;
    if (!this._running || !this._loopPromise) return;
    this._stopRequested = true;
    this._wake();
    await this._loopPromise;
  }

  /**
   * Pauses the loop; resolves after the request in flight (if any). Idle until resume().
   * @returns {Promise<void>}
   */
  async pause() {
    if (!this._running) return;
    this._paused = true;
    if (!this._busy) return;
    await new Promise((resolve) => this._idleWaiters.push(resolve));
  }

  /** Resumes after pause(). */
  resume() {
    if (!this._paused) return;
    this._paused = false;
    this._wake('pause');
  }

  /** @returns {boolean} true while the loop exists (also when paused). */
  get running() {
    return this._running;
  }

  /** @returns {boolean} true while paused. */
  get paused() {
    return this._running && this._paused;
  }

  async _loop() {
    while (!this._stopRequested) {
      if (this._paused) {
        await this._sleep(Infinity, 'pause');
        continue;
      }
      const plan = this._buildCycle();
      if (!plan.groups.length && !plan.voltage) {
        await this._sleep(IDLE_SLEEP_MS, 'idle');
        continue;
      }
      const disconnected = await this._runCycle(plan);
      if (disconnected || this._stopRequested) break;
      await this._sleep(this._delayAfterCycle(), 'yield');
    }
  }

  _buildCycle() {
    const includeSlow = this._fast.length === 0 || this._cycle % SLOW_EVERY === 0;
    const pids = includeSlow ? [...this._fast, ...this._slow] : [...this._fast];
    const now = this._now();
    let voltage = false;
    const real = [];
    for (const pid of pids) {
      if (pid === VOLTAGE_PID) {
        if (this._lastVoltageAt === null || now - this._lastVoltageAt >= VOLTAGE_MIN_INTERVAL_MS) voltage = true;
      } else {
        real.push(pid);
      }
    }
    // Whether the car itself is polled (also on the cycles that skip the slow PIDs).
    const carPolled = this._fast.some((p) => p !== VOLTAGE_PID) || this._slow.some((p) => p !== VOLTAGE_PID);
    return { groups: this._obd._planPidRequests(real).groups, voltage, carPolled };
  }

  /** @returns {Promise<boolean>} true when the link dropped */
  async _runCycle(plan) {
    const t0 = this._now();
    const values = new Map();
    let requests = 0;
    const interrupted = () => this._stopRequested || this._paused;
    for (const group of plan.groups) {
      if (interrupted()) break;
      let r;
      this._setBusy(true);
      try {
        r = await this._obd._requestPidGroup(group);
      } catch (err) {
        if (isDisconnect(err) || this._linkClosed()) return this._disconnected();
        r = { values: new Map(groupPidList(group).map((p) => [p, { value: null }])), error: { code: 'INTERNAL_ERROR', message: MSG.internal } };
      } finally {
        this._setBusy(false);
      }
      requests++;
      for (const [pid, v] of r.values) values.set(pid, v && typeof v.value === 'number' ? v.value : null);
      if (r.error) this._recordFailure(r.error);
      else this._recordSuccess();
    }
    if (plan.voltage && !interrupted()) {
      let v = null;
      this._setBusy(true);
      try {
        v = await this._obd.elm.readVoltage();
      } catch (err) {
        if (isDisconnect(err) || this._linkClosed()) return this._disconnected();
      } finally {
        this._setBusy(false);
      }
      requests++;
      this._lastVoltageAt = this._now();
      const ok = typeof v === 'number' && Number.isFinite(v);
      values.set(VOLTAGE_PID, ok ? v : null);
      // The adapter answers ATRV from its own supply pin, also with the ignition off: while OBD PIDs
      // are polled only their replies prove that the car answers, so an ATRV success must not reset
      // the failure streak (onError would repeat and the backoff restart). A failure still counts.
      if (!ok) this._recordFailure({ code: 'NO_VOLTAGE', message: MSG.noVoltage });
      else if (!plan.carPolled) this._recordSuccess();
    }
    const t1 = this._now();
    if (requests > 0) {
      this._cycle++;
      if (values.size) this._safeCall(this._onSample, t1, values);
      this._emitStats(t1, Math.max(0, t1 - t0), requests);
    }
    return false;
  }

  _linkClosed() {
    const elm = this._obd.elm;
    return !!elm && elm.isOpen === false;
  }

  _disconnected() {
    this._stopRequested = true;
    this._safeCall(this._onError, makeError('DISCONNECTED'));
    return true;
  }

  _recordFailure(error) {
    this._errors++;
    this._failStreak++;
    if (this._failStreak === FAILURES_BEFORE_ERROR) {
      this._safeCall(this._onError, this._linkClosed() ? makeError('DISCONNECTED') : error);
    }
  }

  _recordSuccess() {
    this._failStreak = 0;
  }

  _delayAfterCycle() {
    if (this._failStreak >= FAILURES_BEFORE_ERROR) {
      const exp = Math.min(this._failStreak - FAILURES_BEFORE_ERROR, 5);
      return Math.min(MAX_BACKOFF_MS, 250 * 2 ** exp);
    }
    return this._fast.length ? 0 : SLOW_ONLY_CYCLE_MS;
  }

  _emitStats(t, cycleMs, requests) {
    this._window.push({ t, requests });
    while (this._window.length > 2 && t - this._window[0].t > STATS_WINDOW_MS) this._window.shift();
    let cyclesPerSec = 0;
    let requestsPerSec = 0;
    const span = (t - this._window[0].t) / 1000;
    if (this._window.length >= 2 && span > 0) {
      cyclesPerSec = (this._window.length - 1) / span;
      requestsPerSec = this._window.slice(1).reduce((sum, w) => sum + w.requests, 0) / span;
    } else if (cycleMs > 0) {
      cyclesPerSec = 1000 / cycleMs;
      requestsPerSec = (requests * 1000) / cycleMs;
    }
    this._safeCall(this._onStats, { cyclesPerSec, requestsPerSec, lastCycleMs: cycleMs, errors: this._errors });
  }

  _setBusy(busy) {
    this._busy = busy;
    if (!busy && this._idleWaiters.length) {
      const waiters = this._idleWaiters;
      this._idleWaiters = [];
      for (const fn of waiters) fn();
    }
  }

  _sleep(ms, kind) {
    return new Promise((resolve) => {
      let timer = null;
      const sleeper = {
        kind,
        done: () => {
          clearTimeout(timer);
          if (this._sleeper === sleeper) this._sleeper = null;
          resolve();
        },
      };
      this._sleeper = sleeper;
      if (ms !== Infinity) timer = setTimeout(sleeper.done, Math.max(0, ms));
    });
  }

  /** Ends the current sleep early (only sleeps of the given kinds; all when none given). */
  _wake(...kinds) {
    const s = this._sleeper;
    if (s && (kinds.length === 0 || kinds.includes(s.kind))) s.done();
  }

  _safeCall(fn, ...args) {
    if (!fn) return;
    try {
      fn(...args);
    } catch {
      // listener errors must not stop the loop
    }
  }
}

// --- Helpers ----------------------------------------------------------------------------------

function hex2(b) {
  return (Number(b) & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function isByte(v) {
  return Number.isInteger(v) && v >= 0 && v <= 0xff;
}

function isDisconnect(err) {
  return !!err && err.code === 'DISCONNECTED';
}

function isPollable(pid) {
  return (pid >= 0 && pid <= 0xff) || pid === VOLTAGE_PID;
}

/** Data length of a mode 01 PID from pids.js, or null when unknown. */
function pidLength(pid) {
  const def = PIDS && Number.isInteger(pid) ? PIDS[pid] : undefined;
  const n = def ? def.bytes : undefined;
  return Number.isInteger(n) && n > 0 && n <= 64 ? n : null;
}

/**
 * Splits PIDs into requests: with multi-PID, groups of up to 6 PIDs of known size (bitmap PIDs and
 * unknown sizes alone, after them); otherwise one PID per request.
 * @param {number[]} list
 * @param {boolean} multi
 * @returns {number[][]}
 */
function groupPids(list, multi) {
  const groups = [];
  if (!multi) {
    for (const p of list) groups.push([p]);
    return groups;
  }
  const groupable = list.filter((p) => !BITMAP_PIDS.has(p) && pidLength(p) !== null);
  for (let i = 0; i < groupable.length; i += MAX_PIDS_PER_REQUEST) groups.push(groupable.slice(i, i + MAX_PIDS_PER_REQUEST));
  for (const p of list) if (!groupable.includes(p)) groups.push([p]);
  return groups;
}

/** PIDs of a planned group ({ pids, scope } or a plain list). */
function groupPidList(group) {
  if (Array.isArray(group)) return group;
  return group && Array.isArray(group.pids) ? group.pids : [];
}

/** 'a' · 'a e b' · 'a, b e c' */
function joinPt(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}

/** Why an ECU refused mode 04 (pt-BR, for the PARTIAL message). */
function clearRefusalReason(nrc) {
  switch (nrc) {
    case 0x10: return 'recusa geral; tente de novo';
    case 0x11:
    case 0x12: return 'pedido não suportado por ela';
    case 0x21: return 'central ocupada; tente de novo em instantes';
    case 0x22: return 'condições não atendidas: desligue o motor e mantenha a ignição ligada';
    case 0x33: return 'exige acesso de segurança';
    default: return `código 0x${hex2(nrc)}`;
  }
}

/**
 * pt-BR message for a mode 04 that some ECUs confirmed and others refused, naming the refusing ECUs.
 * @param {{ ecu: string|null, nrc: number }[]} refused  not empty
 * @returns {string}
 */
function partialClearMessage(refused) {
  const ecus = [...new Set(refused.map((r) => r.ecu).filter((e) => typeof e === 'string' && e))];
  const reasons = [...new Set(refused.map((r) => clearRefusalReason(r.nrc)))];
  let who;
  if (!ecus.length) who = refused.length > 1 ? 'Algumas centrais recusaram' : 'Uma das centrais recusou';
  else if (ecus.length === 1) who = `A central ${ecus[0]} recusou`;
  else who = `As centrais ${joinPt(ecus)} recusaram`;
  return `${who} apagar os códigos (${reasons.join('; ')}). As outras centrais confirmaram o apagamento.`;
}

function safeDecode(pid, data) {
  try {
    const v = decodePid(pid, data);
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

function describe(code) {
  try {
    const d = describeDtc(code);
    if (d && typeof d.description === 'string' && d.description) {
      return {
        description: d.description,
        system: typeof d.system === 'string' ? d.system : null,
        severityHint: d.severityHint === undefined ? null : d.severityHint,
      };
    }
  } catch {
    // fall through to the generic text
  }
  return { description: 'Código de falha sem descrição disponível.', system: null, severityHint: null };
}

function normalizePidList(pids) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(pids) ? pids : []) {
    const n = typeof p === 'number' ? p : Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 0xffff || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

/** Engine ECU messages first, others after, keeping the original order otherwise. */
function orderByEngine(messages, engine) {
  const list = Array.isArray(messages) ? messages.filter((m) => m && Array.isArray(m.bytes)) : [];
  if (!engine) return list;
  return [...list.filter((m) => m.ecu === engine), ...list.filter((m) => m.ecu !== engine)];
}

function isEmptyValue(v) {
  return v === null || v === undefined || (Array.isArray(v) && v.length === 0);
}

/**
 * Collects mode 09 payloads per ECU. One long message (CAN: `49 tt NN data…`) gives one entry with
 * count = NN; several short messages (non-CAN: `49 tt <msg#> 4 bytes`) are ordered by message number
 * and concatenated (count null).
 */
function infotypeEntries(messages, type) {
  const groups = new Map();
  for (const m of messages) {
    const b = m.bytes;
    if (b.length < 3 || b[1] !== type) continue;
    const key = m.ecu || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }
  const out = [];
  for (const [key, list] of groups) {
    const ecu = key || null;
    if (list.length > 1 && list.every((b) => b.length <= 7)) {
      const byNumber = new Map();
      for (const b of list) if (!byNumber.has(b[2])) byNumber.set(b[2], b.slice(3));
      const numbers = [...byNumber.keys()].sort((x, y) => x - y);
      out.push({ ecu, count: null, data: numbers.flatMap((n) => byNumber.get(n)) });
    } else {
      for (const b of list) out.push({ ecu, count: b[2], data: b.slice(3) });
    }
  }
  return out;
}

function printableAscii(bytes) {
  let s = '';
  for (const b of bytes) if (b >= 0x20 && b <= 0x7e) s += String.fromCharCode(b);
  return s;
}

function extractVin(entries) {
  for (const e of entries) {
    const text = printableAscii(e.data).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
    if (text) return text.slice(-17);
  }
  return null;
}

function chunked(entry, size) {
  const n = entry.count && entry.count > 0 && entry.count * size <= entry.data.length + size - 1
    ? entry.count
    : Math.ceil(entry.data.length / size);
  const out = [];
  for (let i = 0; i < n; i++) {
    const part = entry.data.slice(i * size, i * size + size);
    if (part.length) out.push(part);
  }
  return out;
}

function extractCalibrationIds(entries) {
  const out = [];
  for (const e of entries) {
    for (const part of chunked(e, 16)) {
      const s = printableAscii(part).trim();
      if (s && !out.includes(s)) out.push(s);
    }
  }
  return out;
}

function extractCvns(entries) {
  const out = [];
  for (const e of entries) {
    for (const part of chunked(e, 4)) {
      if (part.length !== 4) continue;
      const s = part.map(hex2).join('');
      if (!out.includes(s)) out.push(s);
    }
  }
  return out;
}

function extractEcuName(entries) {
  for (const e of entries) {
    const s = printableAscii(e.data).replace(/\s+/g, ' ').trim();
    if (s) return s;
  }
  return null;
}
