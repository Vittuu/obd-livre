// Turns one polling cycle of OBD readings into the sample the trip computer (fuel.js) integrates.
// Shared by the app (live figures on screen) and the OBD Livre API (trips built from the readings
// the phone streams), so both compute the same distance and fuel from the same readings.

/** A value read longer ago than this is no longer used to fill a cycle that lacks it. */
export const STALE_MS = 15000;

/** PIDs the trip computer uses (mode 01). */
export const TRIP_PIDS = Object.freeze({
  FUEL_SYSTEM: 0x03,
  LOAD: 0x04,
  MAP: 0x0B,
  RPM: 0x0C,
  SPEED: 0x0D,
  IAT: 0x0F,
  MAF: 0x10,
  LAMBDA: 0x44,
  ETHANOL: 0x52,
  FUEL_RATE: 0x5E,
});

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Keeps the last reading of each PID and builds trip computer samples from polling cycles. A cycle
 * usually has only the fast PIDs; the slow ones (IAT, ethanol…) are filled from earlier cycles
 * while they are fresh (STALE_MS).
 */
export class TripSampleBuilder {
  constructor({ staleMs = STALE_MS } = {}) {
    this.staleMs = staleMs;
    /** @type {Map<number, { value: number, t: number }>} */
    this.latest = new Map();
  }

  /**
   * Feeds one cycle and returns the sample for TripComputer#update.
   * @param {number} t epoch ms of the cycle
   * @param {Map<number, unknown>} values PID → value read in this cycle (null/non-numbers invalidate the cached reading)
   * @param {{ flex?: boolean }} [options] flex: the ethanol % (PID 52) is used only for flex fuel
   * @returns {import('./fuel.js').TripSample}
   */
  push(t, values, { flex = false } = {}) {
    for (const [pid, v] of values) {
      if (isNum(v)) this.latest.set(pid, { value: v, t });
      else this.latest.delete(pid);
    }
    const get = (pid) => {
      const v = values.get(pid);
      if (isNum(v)) return v;
      const l = this.latest.get(pid);
      return l && t - l.t < this.staleMs ? l.value : undefined;
    };
    // Deceleration fuel cut-off: with the MAP method the air flow stays positive while coasting
    // in gear, but the injectors are off. Fuel system status 4 (open loop: high load OR fuel cut)
    // only means fuel cut at low load while moving. Use this cycle's reading only — a stale 4 would
    // zero the fuel after coasting ends. A commanded lambda near the 2.0 ceiling also means cut-off.
    const P = TRIP_PIDS;
    const sys = values.get(P.FUEL_SYSTEM);
    const load = get(P.LOAD);
    const speed = get(P.SPEED);
    const lambda = get(P.LAMBDA);
    const fuelCut = (sys === 4 && load != null && load < 30 && speed != null && speed > 10)
      || (lambda != null && lambda >= 1.9);
    return {
      t,
      speedKmh: speed,
      mafGs: get(P.MAF),
      mapKpa: get(P.MAP),
      rpm: get(P.RPM),
      iatC: get(P.IAT),
      lambda: fuelCut ? undefined : lambda,
      fuelRateLph: get(P.FUEL_RATE),
      ethanolPct: flex ? get(P.ETHANOL) : undefined,
      fuelCut,
    };
  }
}

/** PID number → key used in the readings sent to the API ("0D", "1001"). */
export const pidKey = (pid) => pid.toString(16).toUpperCase().padStart(2, '0');

/** Key from the API readings → PID number, or null when it is not a hex PID. */
export function pidFromKey(key) {
  return /^[0-9A-F]{2,4}$/.test(key) ? parseInt(key, 16) : null;
}
