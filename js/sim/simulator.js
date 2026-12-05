/**
 * @file OBD Livre — simulated ELM327 adapter plus car (engine ECU and transmission ECU).
 *
 * Pure module: no DOM, no timers, no imports from the app. `CarSimulator.handle(line)` takes one
 * command line (without the trailing '\r') and returns the complete adapter output (echo, data
 * lines, line ends and the '>' prompt) plus the delay a real adapter would need. The transport
 * (`js/transport/sim.js`) applies the delay and splits the output into chunks.
 *
 * Fidelity (docs/ARCHITECTURE.md sections 3 and 4.8):
 *  - ELM327 settings state machine: E/L/S/H/D/R/M/CAF/AT/ST, ATSP/ATTP (automatic search with
 *    protocol memory, manual protocols), ATSH physical/functional addressing, ATCRA receive filter,
 *    response-count digit, multi-PID requests, adapter profiles (genuine, limited clone, STN).
 *  - Canonical wire formats: CAN ISO-TP single/first/consecutive frames with per-ECU padding, the
 *    ELM "014 / 0: / 1:" layout with headers off, K-line and J1850 headers with checksum / CRC-8,
 *    non-CAN payloads split into several messages (VIN, CALID, DTC lists).
 *  - A deterministic engine model (3-minute city driving cycle, warm-up, trims, O2 switching).
 *    `state` exposes the true physical values so decoders can be cross-checked against them. The
 *    encoders here are written from the SAE J1979 formulas on purpose and do NOT reuse
 *    js/obd/pids.js: the simulator is an independent check of the decoders.
 */

/** Fake VIN reported by the simulator (never a real vehicle). */
export const SIM_VIN = '9ZZTESTE0XX000001';

// --- Adapter profiles ---------------------------------------------------------------------------

/**
 * maxVersion: newest ELM327 command set the profile implements (commands introduced later answer
 * '?'). The firmware versions in AT_COMMANDS are indicative (ELM327 datasheet history).
 */
const ADAPTERS = {
  // "v1.5" never existed at Elm Electronics: good clones report it and implement the v1.4b command
  // set (no v2.x commands such as AMC/FE/SS), which is what this profile reproduces.
  genuine: { id: 'ELM327 v1.5', maxVersion: 1.4, responseCount: true, stn: false },
  clone: { id: 'ELM327 v2.1', maxVersion: 1.3, responseCount: false, stn: false },
  stn: { id: 'ELM327 v1.4b', maxVersion: 1.4, responseCount: true, stn: true },
};
const DEVICE_DESCRIPTION = 'OBDII to RS232 Interpreter';
const DEVICE_IDENTIFIER = 'OBDLIVRE-SIM';
const STN_ID = 'STN1110 v4.2.0';

/** Protocol descriptions exactly as an ELM327 prints them for ATDP. */
const PROTOCOL_DESCRIPTIONS = {
  1: 'SAE J1850 PWM',
  2: 'SAE J1850 VPW',
  3: 'ISO 9141-2',
  4: 'ISO 14230-4 (KWP 5BAUD)',
  5: 'ISO 14230-4 (KWP FAST)',
  6: 'ISO 15765-4 (CAN 11/500)',
  7: 'ISO 15765-4 (CAN 29/500)',
  8: 'ISO 15765-4 (CAN 11/250)',
  9: 'ISO 15765-4 (CAN 29/250)',
  A: 'SAE J1939 (CAN 29/250)',
  B: 'USER1 (CAN 11/125)',
  C: 'USER2 (CAN 11/50)',
};
const CAN_BITRATE = { 6: 500, 7: 500, 8: 250, 9: 250, A: 250, B: 125, C: 50 };
const isCan = (p) => p in CAN_BITRATE;
const isCan29 = (p) => p === '7' || p === '9' || p === 'A';
const isKline = (p) => p === '3' || p === '4' || p === '5';
const isJ1850 = (p) => p === '1' || p === '2';

// --- ECUs ---------------------------------------------------------------------------------------

/** Response addressing per ECU. Physical request id (11-bit) = response id - 8. */
const ECU_DEFS = {
  engine: {
    key: 'engine', canId11: 0x7e8, canId29: 0x18daf110, address: 0x10, padding: 0xaa,
    modes: [0x01, 0x02, 0x03, 0x04, 0x07, 0x09, 0x0a],
  },
  transmission: {
    key: 'transmission', canId11: 0x7e9, canId29: 0x18daf118, address: 0x18, padding: 0x00,
    modes: [0x01, 0x03, 0x04, 0x07, 0x0a],
  },
};
const FUNCTIONAL_11 = 0x7df;
const FUNCTIONAL_29 = 0x18db33f1;

/** Mode 09 data. CALID / ECU name per the contract; CVN is an arbitrary fixed checksum. */
const CALID = 'SIMCAL0001';
const CVN = [0x5e, 0x1d, 0xc0, 0xa7];
const ECU_NAME_BYTES = padBytes([...ascii('ECM'), 0x00, ...ascii('-EngineControl')], 20);
const MODE09_CAN = [0x02, 0x04, 0x06, 0x0a];
const MODE09_KLINE = [0x01, 0x02, 0x03, 0x04, 0x05, 0x06];

// --- Delays (ms, before delayScale) ------------------------------------------------------------

const DELAY = {
  at: [5, 15],
  reset: [550, 650],
  warmStart: [200, 260],
  obd: [40, 80],
  obdCounted: [20, 40], // response-count digit: the adapter returns as soon as N replies arrived
  search: 1500,
  searchFailed: 3000,
  quickConnect: 300, // automatic mode, remembered protocol works at the first try
  busInitSlow: 1500, // 5-baud init (ISO 9141-2, KWP 5 baud)
  busInitFast: 300,
  canError: [20, 40],
  perFrameCan: 2,
  perMessageKline: 45,
};

// --- Generic helpers ----------------------------------------------------------------------------

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const hex2 = (b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0');

function ascii(text) {
  return Array.from(String(text), (ch) => ch.charCodeAt(0) & 0x7f);
}

function padBytes(bytes, length, value = 0x00) {
  const out = bytes.slice(0, length);
  while (out.length < length) out.push(value);
  return out;
}

/** Integer hash of up to three numbers (deterministic noise and delay jitter). */
function hash32(a, b, c) {
  let h = Math.imul((a | 0) ^ 0x5bd1e995, 0x9e3779b1);
  h = Math.imul(h ^ (b | 0), 0x85ebca77);
  h = Math.imul(h ^ (c | 0), 0xc2b2ae3d);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

const rand01 = (a, b, c) => hash32(a, b, c) / 4294967296;

/** Smooth value noise in [-1, 1]; `t` in arbitrary units (one random knot per unit). */
function noise(seed, channel, t) {
  const i = Math.floor(t);
  const f = t - i;
  const a = rand01(seed, channel, i) * 2 - 1;
  const b = rand01(seed, channel, i + 1) * 2 - 1;
  return a + (b - a) * f * f * (3 - 2 * f);
}

/** CRC-8 SAE J1850: poly 0x1D, init 0xFF, final xor 0xFF, not reflected. */
function crc8J1850(bytes) {
  let crc = 0xff;
  for (const b of bytes) {
    crc ^= b & 0xff;
    for (let i = 0; i < 8; i++) crc = crc & 0x80 ? ((crc << 1) ^ 0x1d) & 0xff : (crc << 1) & 0xff;
  }
  return crc ^ 0xff;
}

/** ISO 9141-2 / ISO 14230-4 checksum: sum of the bytes mod 256. */
function checksum8(bytes) {
  return bytes.reduce((sum, b) => (sum + (b & 0xff)) & 0xff, 0);
}

/** 'P0133' → [0x01, 0x33] (SAE J2012 two-byte encoding). */
function encodeDtc(code) {
  const type = 'PCBU'.indexOf(code[0]);
  const b1 = (type << 6) | (parseInt(code[1], 16) << 4) | parseInt(code[2], 16);
  return [b1, parseInt(code.slice(3), 16)];
}

function normalizeDtcList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const code = String(item ?? '').trim().toUpperCase();
    if (/^[PCBU][0-3][0-9A-F]{3}$/.test(code) && !out.includes(code)) out.push(code);
  }
  return out;
}

function normalizeVin(vin) {
  const clean = String(vin ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 17);
  return clean.length === 17 ? clean : (clean || SIM_VIN).padEnd(17, '0').slice(0, 17);
}

/** Mode 01 / 02 / 09 supported-PID bitmap for the range base+1 .. base+0x20. */
function bitmapFor(pids, base) {
  const out = [0, 0, 0, 0];
  const max = pids.length ? Math.max(...pids) : 0;
  for (let i = 1; i <= 0x20; i++) {
    const on = i === 0x20 ? max > base + 0x20 : pids.includes(base + i);
    if (on) out[(i - 1) >> 3] |= 0x80 >> ((i - 1) & 7);
  }
  return out;
}

/** A bitmap PID is answered when it is 0x00 or when some supported PID lies above it. */
function bitmapAvailable(pids, base) {
  return base === 0 || (pids.length > 0 && Math.max(...pids) > base);
}

/** ISO 15765-2 segmentation of one payload into 8-byte CAN data fields (padded). */
function isoTpFrames(payload, padding) {
  const len = payload.length;
  if (len <= 7) {
    return [{ kind: 'SF', msgLen: len, offset: 0, seq: 0, bytes: padBytes([len, ...payload], 8, padding) }];
  }
  const frames = [{
    kind: 'FF', msgLen: len, offset: 0, seq: 0,
    bytes: padBytes([0x10 | ((len >> 8) & 0x0f), len & 0xff, ...payload.slice(0, 6)], 8, padding),
  }];
  for (let offset = 6, seq = 1; offset < len; offset += 7, seq++) {
    frames.push({
      kind: 'CF', msgLen: len, offset, seq,
      bytes: padBytes([0x20 | (seq & 0x0f), ...payload.slice(offset, offset + 7)], 8, padding),
    });
  }
  return frames;
}

/** ATCRA pattern ('7E8', '7EX', '18DAF110', ...) against a response header in hex. */
function craMatches(pattern, headerHex) {
  if (pattern.length !== headerHex.length) return false;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== 'X' && pattern[i] !== headerHex[i]) return false;
  }
  return true;
}

// --- Engine model -------------------------------------------------------------------------------

const AMBIENT_C = 25;
const BARO_KPA = 93; // typical of the Brazilian plateau (≈ 700 m)
const ODOMETER_START_KM = 48210;
const FUEL_LEVEL_START_PCT = 62;
const CAR = {
  massKg: 1150, crr: 0.013, cdA: 0.68, drivelineEff: 0.88,
  displacementL: 0.999, ve: 0.86, maxTorqueNm: 95, refTorqueNm: 102,
};
/** PID 0x44 during fuel cut-off: 0xFFFF (lean limit) — exact so the true value is encodable. */
const LAMBDA_FUEL_CUT = 65535 / 32768;
const KMH_PER_1000RPM = [0, 7.2, 13.0, 19.5, 26.5, 33.0];
const GEAR_UP_KMH = [16, 30, 47, 70];

/**
 * Repeating city driving cycle: [time s, speed km/h] keyframes joined by cosine easing.
 * Idle, accelerate through the gears to 60, cruise, 90–100 stretch, slow down, cruise, brake, stop.
 */
const CYCLE = [
  [0, 0], [12, 0], [28, 60], [55, 60], [70, 92], [84, 100], [98, 86],
  [108, 62], [136, 54], [152, 0], [180, 0],
];
const CYCLE_PERIOD_S = CYCLE[CYCLE.length - 1][0];

function easedIntegral(v0, v1, d, s) {
  return v0 * s + ((v1 - v0) / 2) * (s - (d / Math.PI) * Math.sin((Math.PI * s) / d));
}

/** Cumulative ∫v dt (km/h·s) at each keyframe. */
const CYCLE_CUM = CYCLE.reduce((acc, [t1, v1], i) => {
  if (i === 0) return [0];
  const [t0, v0] = CYCLE[i - 1];
  acc.push(acc[i - 1] + easedIntegral(v0, v1, t1 - t0, t1 - t0));
  return acc;
}, []);
const CYCLE_KMHS = CYCLE_CUM[CYCLE_CUM.length - 1];

/** Speed (km/h), acceleration (m/s²) and ∫v (km/h·s) at cycle time `tau` (0..period). */
function cyclePoint(tau) {
  for (let i = 1; i < CYCLE.length; i++) {
    const [t1, v1] = CYCLE[i];
    if (tau <= t1) {
      const [t0, v0] = CYCLE[i - 1];
      const d = t1 - t0;
      const s = clamp(tau - t0, 0, d);
      const u = s / d;
      return {
        speed: v0 + ((v1 - v0) * (1 - Math.cos(Math.PI * u))) / 2,
        accel: ((v1 - v0) * Math.PI * Math.sin(Math.PI * u)) / (2 * d) / 3.6,
        kmhs: CYCLE_CUM[i - 1] + easedIntegral(v0, v1, d, s),
      };
    }
  }
  return { speed: 0, accel: 0, kmhs: CYCLE_KMHS };
}

/** Kilometres driven after `runS` seconds of the cycle (closed form, deterministic). */
function drivenKm(runS) {
  if (!(runS > 0)) return 0;
  const cycles = Math.floor(runS / CYCLE_PERIOD_S);
  return (cycles * CYCLE_KMHS + cyclePoint(runS - cycles * CYCLE_PERIOD_S).kmhs) / 3600;
}

function gearFor(speed) {
  if (speed < 1) return 0;
  let gear = 1;
  for (const threshold of GEAR_UP_KMH) if (speed >= threshold) gear++;
  return gear;
}

/**
 * Instantaneous engine values. Pure function of the context (time, thermal state, seed).
 * @param {{ seed: number, t: number, running: boolean, ignition: boolean, runS: number,
 *   coolantC: number, catalystBaseC: number, ltftPct: number, o2Phase: number, hasMaf: boolean }} ctx
 */
function engineValues(ctx) {
  const { seed, t, coolantC, hasMaf } = ctx;
  const nz = (channel, rate) => noise(seed, channel, t * rate);
  const warmth = clamp((65 - coolantC) / 35, 0, 1); // 1 = cold engine, 0 = warm
  const v = {
    rpm: 0, speedKmh: 0, gear: 0, accelMs2: 0,
    coolantC, iatC: AMBIENT_C + (coolantC - AMBIENT_C) * 0.14 + 0.3 * nz(6, 0.2), ambientC: AMBIENT_C,
    mapKpa: BARO_KPA, baroKpa: BARO_KPA, mafGs: hasMaf ? 0 : null,
    throttlePct: 11.8, relThrottlePct: 0, throttleBPct: 30.2, pedalDPct: 15.3, pedalEPct: 7.65,
    commandedThrottlePct: 0, loadPct: 0, absLoadPct: 0, timingAdvanceDeg: 0,
    stftPct: 0, ltftPct: ctx.ltftPct, o2S1V: 0.45, o2S2V: 0.45, lambda: 1,
    fuelSystem: 0, fuelCut: false, closedLoop: false,
    batteryV: 12.4, moduleV: 12.25,
    catalystTempC: ctx.catalystBaseC, evapPurgePct: 0,
    demandTorquePct: 0, actualTorquePct: 0, referenceTorqueNm: CAR.refTorqueNm,
  };
  if (!ctx.running) {
    v.batteryV = (ctx.ignition ? 12.2 : 12.4) + 0.03 * nz(10, 0.5);
    v.moduleV = v.batteryV - 0.15;
    return v;
  }

  // Vehicle motion from the driving cycle.
  const runS = ctx.runS;
  const cp = cyclePoint(runS % CYCLE_PERIOD_S);
  const accel = cp.accel;
  const gear = gearFor(cp.speed);
  const speed = Math.max(0, cp.speed + (cp.speed > 25 ? 0.9 * nz(1, 0.35) : 0));
  const idleRpm = 800 + 350 * warmth + 450 * Math.exp(-runS / 2) + 12 * nz(2, 2);
  const clutchIn = gear === 0 || (cp.speed < 15 && accel < -0.3);
  let rpm = idleRpm;
  if (!clutchIn) {
    rpm = (cp.speed / KMH_PER_1000RPM[gear]) * 1000;
    if (gear === 1 && accel > 0.05) rpm = Math.max(rpm, 1350 + 150 * nz(3, 1));
    rpm = Math.max(rpm, idleRpm + 60);
  }
  rpm = clamp(rpm, 0, 6500);
  const fuelCut = !clutchIn && accel < -0.25 && rpm > 1300;

  // Torque demand from road load: rolling + aero + inertia, against the torque available.
  const vms = cp.speed / 3.6;
  const rho = (BARO_KPA * 1000) / (287.05 * (AMBIENT_C + 273.15));
  const force = (cp.speed > 0.5 ? CAR.massKg * 9.81 * CAR.crr : 0) + 0.5 * rho * CAR.cdA * vms * vms + CAR.massKg * accel;
  const enginePowerW = Math.max(0, force * vms) / CAR.drivelineEff;
  const torqueAvail = CAR.maxTorqueNm * (0.82 + 0.18 * Math.sin(Math.PI * clamp((rpm - 1000) / 5000, 0, 1)));
  const powerAvailW = (torqueAvail * rpm * 2 * Math.PI) / 60;
  const demand = fuelCut || clutchIn ? 0 : clamp(enginePowerW / powerAvailW, 0, 1);

  const mapIdle = 29 + 4 * warmth;
  const map = fuelCut
    ? 21 + 0.6 * nz(4, 1)
    : mapIdle + (BARO_KPA - 2 - mapIdle) * Math.pow(demand, 0.85) + 0.5 * nz(4, 1.5);
  const throttle = fuelCut ? 11.8 : 12.5 + 1.5 * warmth + 73 * Math.pow(demand, 1.1);
  const iat = AMBIENT_C + (coolantC - AMBIENT_C) * 0.14 - Math.min(6, 0.06 * speed) + 0.3 * nz(6, 0.2);
  const closedLoop = coolantC >= 40 && runS > 20 && !fuelCut && demand < 0.85;
  const sw = Math.tanh(3 * Math.sin((2 * Math.PI * t) / 1.15 + ctx.o2Phase)); // O2 switching

  v.rpm = rpm;
  v.speedKmh = speed;
  v.gear = gear;
  v.accelMs2 = accel;
  v.mapKpa = clamp(map, 15, BARO_KPA);
  v.iatC = iat;
  v.throttlePct = clamp(throttle, 0, 100);
  v.relThrottlePct = clamp(v.throttlePct - 12.5, 0, 100);
  v.throttleBPct = clamp(v.throttlePct + 18.4, 0, 100);
  v.commandedThrottlePct = clamp((v.throttlePct - 11.8) * 1.15, 0, 100);
  v.pedalDPct = demand > 0 ? 15.3 + 64 * demand : 15.3;
  v.pedalEPct = v.pedalDPct / 2;
  v.loadPct = clamp((100 * (v.mapKpa - 2)) / (BARO_KPA - 4), 0, 100);
  v.absLoadPct = clamp(((100 * v.mapKpa) / 101.3) * 0.93, 0, 100);
  if (hasMaf) {
    const rhoIn = (v.mapKpa * 1000) / (287.05 * (iat + 273.15));
    v.mafGs = ((rhoIn * CAR.displacementL) / 1000) * CAR.ve * (rpm / 120) * 1000;
  }
  v.timingAdvanceDeg = clamp(
    fuelCut ? 4 : clutchIn ? 10 + 2.5 * nz(9, 1) : 8 + 0.0085 * (rpm - 800) + 14 * (1 - demand) - 8 * demand,
    -10, 45);
  v.fuelCut = fuelCut;
  v.closedLoop = closedLoop;
  v.fuelSystem = coolantC < 40 || runS <= 20 ? 0x01 : fuelCut || demand >= 0.85 ? 0x04 : 0x02;
  v.lambda = fuelCut ? LAMBDA_FUEL_CUT : demand >= 0.85 ? 0.88 : closedLoop ? 1 : 0.92;
  v.o2S1V = closedLoop ? 0.5 + 0.38 * sw : fuelCut ? 0.06 : demand >= 0.85 ? 0.86 : 0.45;
  v.stftPct = closedLoop ? -2.2 * sw + 1.0 * nz(7, 0.5) : 0;
  v.o2S2V = runS < 30 ? 0.45 : fuelCut ? 0.12 : 0.65 + 0.02 * nz(8, 0.1);
  v.batteryV = 14.1 + 0.1 * warmth + 0.06 * Math.sin((2 * Math.PI * t) / 7) + 0.03 * nz(10, 0.5);
  v.moduleV = v.batteryV - 0.15;
  v.catalystTempC = ctx.catalystBaseC + 80 * demand + 5 * nz(11, 0.1);
  v.evapPurgePct = closedLoop && coolantC >= 70 && runS > 60 ? 10 + 7.5 * (1 + Math.sin((2 * Math.PI * t) / 40)) : 0;
  v.demandTorquePct = fuelCut ? 0 : clutchIn ? 9 : clamp(8 + 92 * demand, 0, 100);
  v.actualTorquePct = fuelCut ? -12 : v.demandTorquePct - 1;
  return v;
}

// --- PID encoders (inverse SAE J1979 formulas) -------------------------------------------------

const u8 = (x) => clamp(Math.round(x), 0, 255);
const u16 = (x) => {
  const n = clamp(Math.round(x), 0, 65535);
  return [n >> 8, n & 0xff];
};
const pct255 = (p) => u8((p * 255) / 100); // A * 100 / 255
const trim128 = (p) => u8((p * 128) / 100 + 128); // (A - 128) * 100 / 128
const temp40 = (c) => u8(c + 40); // A - 40

/** Engine ECU mode 01 PIDs (0x10 only when the car has a MAF sensor). */
const ENGINE_PIDS = {
  0x01: (s) => s.monitorStatus.slice(),
  0x03: (s) => [s.fuelSystem, 0x00],
  0x04: (s) => [pct255(s.loadPct)],
  0x05: (s) => [temp40(s.coolantC)],
  0x06: (s) => [trim128(s.stftPct)],
  0x07: (s) => [trim128(s.ltftPct)],
  0x0b: (s) => [u8(s.mapKpa)],
  0x0c: (s) => u16(s.rpm * 4),
  0x0d: (s) => [u8(s.speedKmh)],
  0x0e: (s) => [u8((s.timingAdvanceDeg + 64) * 2)],
  0x0f: (s) => [temp40(s.iatC)],
  0x10: (s) => u16(s.mafGs * 100),
  0x11: (s) => [pct255(s.throttlePct)],
  0x13: () => [0x03], // bank 1 sensors 1 and 2
  0x14: (s) => [u8(s.o2S1V / 0.005), trim128(s.stftPct)],
  0x15: (s) => [u8(s.o2S2V / 0.005), 0xff], // 0xFF: sensor not used for trim
  0x1c: () => [29], // OBDBr-2
  0x1f: (s) => u16(Math.floor(s.runTimeS)),
  0x21: (s) => u16(Math.floor(s.distanceMilKm)),
  0x2e: (s) => [pct255(s.evapPurgePct)],
  0x2f: (s) => [pct255(s.fuelLevelPct)],
  0x30: (s) => [u8(s.warmUps)],
  0x31: (s) => u16(Math.floor(s.distanceSinceClearKm)),
  0x33: (s) => [u8(s.baroKpa)],
  0x3c: (s) => u16((s.catalystTempC + 40) * 10),
  0x41: (s) => s.monitorDriveCycle.slice(),
  0x42: (s) => u16(s.moduleV * 1000),
  0x43: (s) => u16((s.absLoadPct * 255) / 100),
  0x44: (s) => u16(s.lambda * 32768),
  0x45: (s) => [pct255(s.relThrottlePct)],
  0x46: (s) => [temp40(s.ambientC)],
  0x47: (s) => [pct255(s.throttleBPct)],
  0x49: (s) => [pct255(s.pedalDPct)],
  0x4a: (s) => [pct255(s.pedalEPct)],
  0x4c: (s) => [pct255(s.commandedThrottlePct)],
  0x4d: (s) => u16(Math.floor(s.timeMilMin)),
  0x4e: (s) => u16(Math.floor(s.timeSinceClearMin)),
  0x61: (s) => [u8(s.demandTorquePct + 125)],
  0x62: (s) => [u8(s.actualTorquePct + 125)],
  0x63: (s) => u16(s.referenceTorqueNm),
};

/** Transmission ECU: a few PIDs only. */
const TCM_PIDS = {
  0x01: () => [0x00, 0x04, 0x00, 0x00], // no MIL, no DTC, comprehensive components complete
  0x0d: (s) => [u8(s.speedKmh)],
  0x1c: () => [29],
};

/** Freeze-frame PIDs (mode 02) besides 0x02; 0x10 added when the car has a MAF sensor. */
const FREEZE_FRAME_PIDS = [0x03, 0x04, 0x05, 0x06, 0x07, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x11];

const incompleteMask = (s) => (s < 60 ? 0x40 : 0) | (s < 150 ? 0x20 : 0) | (s < 300 ? 0x01 : 0);

// --- Simulator ----------------------------------------------------------------------------------

/**
 * ELM327 adapter + car simulator. Deterministic given `seed` and `clock`.
 *
 * @example
 *   const sim = new CarSimulator({ protocol: '6', clock: () => 0 });
 *   sim.handle('ATE0');   // { response: 'ATE0\rOK\r\r>', delayMs: ~10 }
 *   sim.handle('010C');   // { response: 'SEARCHING...\r41 0C 12 5C \r\r>', delayMs: ~1550 }
 */
export class CarSimulator {
  /**
   * @param {object} [options]
   * @param {string} [options.protocol='6'] car protocol, ELM numbering '1'..'9' (invalid → '6')
   * @param {'genuine'|'clone'|'stn'} [options.adapter='genuine'] adapter profile
   * @param {boolean} [options.ignition=true]
   * @param {boolean} [options.engineRunning=true] implies ignition on
   * @param {string[]} [options.ecus=['engine','transmission']] ECUs present on the bus
   * @param {boolean} [options.hasMaf=false] engine reports PID 0x10 (MAF)
   * @param {string} [options.vin='9ZZTESTE0XX000001']
   * @param {{ stored?: string[], pending?: string[], permanent?: string[] }} [options.dtcs]
   *   missing lists are empty; invalid codes are ignored
   * @param {() => number} [options.clock=Date.now] milliseconds
   * @param {number} [options.seed=1]
   * @param {number} [options.delayScale=1] multiplies every returned delay
   */
  constructor(options = {}) {
    const o = options && typeof options === 'object' ? options : {};
    const protocol = String(o.protocol ?? '6').trim().toUpperCase();
    this._carProtocol = /^[1-9]$/.test(protocol) ? protocol : '6';
    this._adapterKey = Object.hasOwn(ADAPTERS, o.adapter) ? o.adapter : 'genuine';
    this._profile = ADAPTERS[this._adapterKey];
    const ecus = Array.isArray(o.ecus) ? o.ecus : ['engine', 'transmission'];
    this._ecus = Object.keys(ECU_DEFS).filter((k) => ecus.includes(k));
    if (this._ecus.length === 0) this._ecus = ['engine'];
    this._hasMaf = Boolean(o.hasMaf);
    this._vin = normalizeVin(o.vin ?? SIM_VIN);
    const dtcs = o.dtcs && typeof o.dtcs === 'object'
      ? o.dtcs
      : { stored: ['P0133', 'P0420'], pending: ['P0300'], permanent: ['P0420'] };
    this._dtcs = {
      stored: normalizeDtcList(dtcs.stored),
      pending: normalizeDtcList(dtcs.pending),
      permanent: normalizeDtcList(dtcs.permanent),
    };
    this._clock = typeof o.clock === 'function' ? o.clock : () => Date.now();
    const seed = Number(o.seed ?? 1);
    this._seed = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 1;
    const scale = Number(o.delayScale ?? 1);
    this._delayScale = Number.isFinite(scale) && scale >= 0 ? scale : 1;
    this._rng = 0;

    // Physical state. Times in ms from the clock; the engine model is a closed-form function of them.
    this._lastNow = 0;
    const now = this._readClock();
    this._t0 = now;
    // Ignition off wins over engineRunning (the UI keeps engineRunning true while toggling ignition).
    this._ignition = o.ignition !== false;
    this._running = this._ignition && o.engineRunning !== false;
    this._engineStartMs = this._running ? now : null;
    this._runId = this._running ? 1 : 0;
    this._coldStart = this._running;
    this._thermal = { atMs: now, running: this._running, coolantC: 30, catalystC: 30 };
    this._runAccumS = 0;
    this._kmAccum = 0;
    this._ltft = Math.round((1.5 + 3 * rand01(this._seed, 0x17f7, 0)) * 10) / 10;
    this._o2Phase = rand01(this._seed, 0x02, 0) * 2 * Math.PI;
    this._mil = this._dtcs.stored.length > 0;
    this._counters = {
      cleared: false, kmAtClear: 0, runAtClear: 0, distClearKm: 1234, timeClearMin: 4321,
      distMilKm: 37, timeMilMin: 95, warmUps: 12, warmupExcludedRun: -1,
    };
    this._supported = {
      engine: Object.keys(ENGINE_PIDS).map(Number).filter((p) => p !== 0x10 || this._hasMaf).sort((a, b) => a - b),
      transmission: Object.keys(TCM_PIDS).map(Number).sort((a, b) => a - b),
    };
    this._ffPids = [0x02, ...FREEZE_FRAME_PIDS, ...(this._hasMaf ? [0x10] : [])].sort((a, b) => a - b);
    this._freezeFrame = this._captureFreezeFrame();

    // Adapter state. The protocol setting survives ATZ (memory), everything else is reset.
    this._resetSettings();
    this._savedProto = { code: '0', auto: true };
    this._proto = { ...this._savedProto };
    this._busOpen = false;
    this._lastCommand = null;
  }

  /**
   * Processes one command line (the terminating '\r' already removed; stray CR/LF/NUL are ignored).
   * An empty line repeats the previous command, like a real ELM327.
   * @param {string} line
   * @returns {{ response: string, delayMs: number }} full adapter output (echo, lines, '>')
   *   and the time a real adapter would take (already multiplied by delayScale)
   */
  handle(line) {
    const cleaned = String(line ?? '').replace(/[\u0000-\u001f\u007f]/g, '');
    const echo = this._echo ? cleaned + this._eol() : '';
    const cmd = cleaned.replace(/\s+/g, '').toUpperCase();
    let result;
    if (cmd === '') {
      result = this._lastCommand ? this._dispatch(this._lastCommand) : this._unknown();
    } else {
      this._lastCommand = cmd;
      result = this._dispatch(cmd);
    }
    const eol = this._eol();
    const response = echo + result.lines.map((l) => l + eol).join('') + eol + '>';
    return { response, delayMs: result.delay * this._delayScale };
  }

  /**
   * Turns the ignition on/off. Off also stops the engine and drops the bus connection, so the next
   * OBD request searches again (automatic protocol) or fails (manual protocol).
   * @param {boolean} on
   */
  setIgnition(on) {
    if (on) {
      this._ignition = true;
      return;
    }
    if (this._running) this.setEngineRunning(false);
    this._ignition = false;
    this._busOpen = false;
  }

  /**
   * Starts or stops the engine. Starting also turns the ignition on; the driving cycle restarts.
   * @param {boolean} on
   */
  setEngineRunning(on) {
    const run = Boolean(on);
    if (run) this._ignition = true;
    if (run === this._running) return;
    const now = this._readClock();
    const th = this._thermalAt(now);
    if (run) {
      this._running = true;
      this._engineStartMs = now;
      this._runId += 1;
      this._coldStart = th.coolantC < 40;
    } else {
      const runS = this._runS(now);
      if (this._warmupAchieved(th.coolantC)) this._counters.warmUps += 1;
      this._runAccumS += runS;
      this._kmAccum += drivenKm(runS);
      this._running = false;
      this._engineStartMs = null;
    }
    this._thermal = { atMs: now, running: run, coolantC: th.coolantC, catalystC: th.catalystC };
  }

  /**
   * Current true physical values (what the encoders turn into bytes at this instant), plus DTCs,
   * freeze frame and adapter settings. A fresh object on every access.
   * Main keys: rpm, speedKmh, gear, coolantC, iatC, ambientC, mapKpa, baroKpa, mafGs (null without
   * MAF), throttlePct, loadPct, absLoadPct, timingAdvanceDeg, stftPct, ltftPct, o2S1V, o2S2V,
   * lambda, fuelSystem, fuelLevelPct, batteryV (ATRV), moduleV (PID 42), runTimeS,
   * distanceSinceClearKm, distanceMilKm, timeMilMin, timeSinceClearMin, warmUps, catalystTempC,
   * evapPurgePct, demandTorquePct, actualTorquePct, referenceTorqueNm, odometerKm, mil, dtcCount,
   * monitorStatus (PID 01 bytes), ignition, engineRunning, dtcs, freezeFrame, elm.
   * @returns {object}
   */
  get state() {
    const snap = this._snapshot(this._readClock());
    const ff = this._freezeFrame;
    return {
      ...snap,
      ignition: this._ignition,
      engineRunning: this._running,
      dtcs: {
        stored: [...this._dtcs.stored],
        pending: [...this._dtcs.pending],
        permanent: [...this._dtcs.permanent],
      },
      freezeFrame: ff ? { dtc: ff.dtc, values: { ...ff.values } } : null,
      elm: {
        adapter: this._adapterKey, id: this._profile.id, carProtocol: this._carProtocol,
        protocol: this._proto.code, protocolAuto: this._proto.auto, busOpen: this._busOpen,
        echo: this._echo, linefeeds: this._linefeeds, spaces: this._spaces, headers: this._headers,
        dlc: this._dlc, responses: this._responses, caf: this._caf, adaptiveTiming: this._adaptive,
        timeoutMs: this._timeoutMs(), header: this._header ? this._header.map(hex2).join('') : null,
        receiveFilter: this._cra, ecus: [...this._ecus],
      },
    };
  }

  // --- Time, thermal state and the value snapshot -----------------------------------------------

  _readClock() {
    let n;
    try {
      n = Number(this._clock());
    } catch {
      n = NaN;
    }
    if (Number.isFinite(n)) this._lastNow = n;
    return this._lastNow;
  }

  _runS(now) {
    return this._running ? Math.max(0, (now - this._engineStartMs) / 1000) : 0;
  }

  _runTotalS(now) {
    return this._runAccumS + this._runS(now);
  }

  _kmTotal(now) {
    return this._kmAccum + (this._running ? drivenKm(this._runS(now)) : 0);
  }

  /** Coolant / catalyst base temperatures: exponential approach since the last start/stop. */
  _thermalAt(now) {
    const th = this._thermal;
    const dt = Math.max(0, (now - th.atMs) / 1000);
    if (th.running) {
      return {
        coolantC: 90 - (90 - th.coolantC) * Math.exp(-dt / 120),
        catalystC: 600 - (600 - th.catalystC) * Math.exp(-dt / 100),
      };
    }
    return {
      coolantC: AMBIENT_C + (th.coolantC - AMBIENT_C) * Math.exp(-dt / 1800),
      catalystC: AMBIENT_C + (th.catalystC - AMBIENT_C) * Math.exp(-dt / 900),
    };
  }

  _warmupAchieved(coolantBaseC) {
    return this._running && this._coldStart && coolantBaseC >= 70
      && this._runId !== this._counters.warmupExcludedRun;
  }

  _snapshot(now) {
    const th = this._thermalAt(now);
    const t = (now - this._t0) / 1000;
    const runS = this._runS(now);
    let coolant = th.coolantC;
    if (this._running && coolant > 84) {
      coolant += 1.2 * Math.sin((2 * Math.PI * t) / 97) * clamp((coolant - 84) / 4, 0, 1); // thermostat
    }
    const v = engineValues({
      seed: this._seed, t, running: this._running, ignition: this._ignition, runS,
      coolantC: coolant, catalystBaseC: th.catalystC, ltftPct: this._ltft, o2Phase: this._o2Phase,
      hasMaf: this._hasMaf,
    });
    const km = this._kmTotal(now);
    const runTotal = this._runTotalS(now);
    const c = this._counters;
    const slosh = this._running ? 0.6 * Math.sin((2 * Math.PI * t) / 9) * Math.min(1, Math.abs(v.accelMs2)) : 0;
    v.runTimeS = Math.min(runS, 65535);
    v.odometerKm = ODOMETER_START_KM + km;
    v.fuelLevelPct = clamp(FUEL_LEVEL_START_PCT - 0.0016 * runTotal + slosh, 0, 100);
    v.distanceSinceClearKm = c.distClearKm + (km - c.kmAtClear);
    v.timeSinceClearMin = c.timeClearMin + (runTotal - c.runAtClear) / 60;
    v.mil = this._mil;
    v.distanceMilKm = this._mil ? c.distMilKm + km : 0;
    v.timeMilMin = this._mil ? c.timeMilMin + runTotal / 60 : 0;
    v.warmUps = c.warmUps + (this._warmupAchieved(th.coolantC) ? 1 : 0);
    v.dtcCount = this._dtcs.stored.length;
    const sinceClear = c.cleared ? runTotal - c.runAtClear : Infinity;
    // Monitors: misfire/fuel/components complete; catalyst, evap, O2, O2 heater available.
    v.monitorStatus = [(this._mil ? 0x80 : 0) | Math.min(v.dtcCount, 0x7f), 0x07, 0x65, 0x04 | incompleteMask(sinceClear)];
    v.monitorDriveCycle = [0x00, 0x07, 0x65, 0x04 | incompleteMask(runS)];
    return v;
  }

  /** Static snapshot for the first stored DTC: warm engine cruising at 60 km/h. */
  _captureFreezeFrame() {
    const dtc = this._dtcs.stored[0];
    if (!dtc) return null;
    const values = engineValues({
      seed: this._seed, t: 760.3, running: true, ignition: true, runS: 4 * CYCLE_PERIOD_S + 40,
      coolantC: 88.6, catalystBaseC: 590, ltftPct: this._ltft, o2Phase: this._o2Phase, hasMaf: this._hasMaf,
    });
    const data = new Map();
    for (const pid of this._ffPids) if (pid !== 0x02) data.set(pid, ENGINE_PIDS[pid](values));
    return { dtc, dtcBytes: encodeDtc(dtc), data, values };
  }

  // --- Adapter settings and AT commands ---------------------------------------------------------

  _resetSettings() {
    this._echo = true;
    this._linefeeds = false;
    this._spaces = true;
    this._headers = false;
    this._dlc = false;
    this._responses = true;
    this._memory = true;
    this._caf = true;
    this._adaptive = 1;
    this._timeout = 0x32;
    this._header = null; // null = protocol default (functional addressing)
    this._priority = 0x18; // 29-bit CAN priority byte (ATCP)
    this._cra = null;
  }

  _eol() {
    return this._linefeeds ? '\r\n' : '\r';
  }

  _timeoutMs() {
    return this._timeout * 4;
  }

  _jitter([lo, hi]) {
    return lo + (hi - lo) * rand01(this._seed, 0x0de1a7, this._rng++);
  }

  _unknown() {
    return { lines: ['?'], delay: this._jitter(DELAY.at) };
  }

  _dispatch(cmd) {
    if (cmd.length > 64) return this._unknown();
    if (cmd.startsWith('AT')) return this._at(cmd.slice(2));
    if (cmd.startsWith('ST')) return this._st(cmd.slice(2));
    if (/^[0-9A-F]+$/.test(cmd)) return this._obd(cmd);
    return this._unknown();
  }

  _at(body) {
    for (const [re, since, fn] of AT_COMMANDS) {
      const m = re.exec(body);
      if (!m) continue;
      if (since > this._profile.maxVersion) return this._unknown();
      const r = fn(this, m);
      return { lines: r.lines, delay: r.delay ?? this._jitter(DELAY.at) };
    }
    return this._unknown();
  }

  _st(body) {
    if (this._profile.stn && body === 'I') return { lines: [STN_ID], delay: this._jitter(DELAY.at) };
    return this._unknown();
  }

  _reset(warm) {
    this._resetSettings();
    this._busOpen = false;
    this._proto = { ...this._savedProto };
    return { lines: ['', '', this._profile.id], delay: this._jitter(warm ? DELAY.warmStart : DELAY.reset) };
  }

  _setProtocol(code, auto, save) {
    this._proto = { code, auto: auto || code === '0' };
    if (save) this._savedProto = { ...this._proto };
    this._busOpen = false;
    return { lines: ['OK'] };
  }

  _setHeader(hex) {
    const byteAt = (i) => parseInt(hex.slice(i, i + 2), 16);
    if (hex.length === 3) this._header = [0x00, parseInt(hex[0], 16), parseInt(hex.slice(1), 16)];
    else if (hex.length === 6) this._header = [byteAt(0), byteAt(2), byteAt(4)];
    else {
      this._priority = byteAt(0) & 0x1f;
      this._header = [byteAt(2), byteAt(4), byteAt(6)];
    }
    return { lines: ['OK'] };
  }

  _describeProtocol() {
    const { code, auto } = this._proto;
    if (auto) return code === '0' ? 'AUTO' : `AUTO, ${PROTOCOL_DESCRIPTIONS[code]}`;
    return PROTOCOL_DESCRIPTIONS[code];
  }

  _describeProtocolNumber() {
    const { code, auto } = this._proto;
    return auto && code !== '0' ? `A${code}` : code;
  }

  _keywords() {
    if (!this._busOpen || !isKline(this._proto.code)) return '1:00 2:00';
    return this._proto.code === '3' ? '1:08 2:08' : '1:8F 2:E9';
  }

  // --- OBD requests -----------------------------------------------------------------------------

  /** Opens the bus if needed: automatic search, K-line init or protocol mismatch errors. */
  _connect() {
    if (this._busOpen) return { prefix: [], error: null, delay: 0 };
    const car = this._carProtocol;
    const { code, auto } = this._proto;
    if (auto) {
      if (!this._ignition) return { prefix: ['SEARCHING...'], error: 'UNABLE TO CONNECT', delay: DELAY.searchFailed };
      const quick = code === car;
      this._proto = { code: car, auto: true };
      if (this._memory) this._savedProto = { ...this._proto };
      this._busOpen = true;
      return { prefix: ['SEARCHING...'], error: null, delay: quick ? DELAY.quickConnect : DELAY.search };
    }
    const initDelay = code === '5' ? DELAY.busInitFast : DELAY.busInitSlow;
    if (code === car && this._ignition) {
      this._busOpen = true;
      return isKline(code)
        ? { prefix: ['BUS INIT: ...OK'], error: null, delay: initDelay }
        : { prefix: [], error: null, delay: 0 };
    }
    if (isKline(code)) return { prefix: [], error: 'BUS INIT: ...ERROR', delay: initDelay };
    if (isCan(code)) {
      // Same bit rate: frames are acknowledged but nobody answers. Otherwise no ACK / bit errors.
      const sameBus = this._ignition && isCan(car) && CAN_BITRATE[code] === CAN_BITRATE[car];
      return sameBus
        ? { prefix: [], error: 'NO DATA', delay: this._timeoutMs() }
        : { prefix: [], error: 'CAN ERROR', delay: this._jitter(DELAY.canError) };
    }
    return { prefix: [], error: 'NO DATA', delay: this._timeoutMs() };
  }

  _obd(cmd) {
    let hex = cmd;
    let count = 0;
    if (hex.length % 2 === 1) {
      // Response-count digit: limited clones reject it.
      if (!this._profile.responseCount) return this._unknown();
      count = parseInt(hex[hex.length - 1], 16);
      hex = hex.slice(0, -1);
    }
    if (hex.length < 2) return this._unknown();
    const bytes = [];
    for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
    if (bytes.length > (this._caf ? 7 : 8)) return this._unknown();

    const conn = this._connect();
    if (conn.error) return { lines: [...conn.prefix, conn.error], delay: conn.delay };
    const protocol = this._proto.code;
    const can = isCan(protocol);
    let request = bytes;
    if (can && !this._caf) {
      // CAF0: the user supplies the ISO-TP PCI byte; only single frames are understood.
      const pci = bytes[0];
      const len = pci & 0x0f;
      request = pci >> 4 === 0 && len > 0 && len < bytes.length ? bytes.slice(1, 1 + len) : null;
    }
    const snap = this._snapshot(this._readClock());
    const { ecus, physical } = this._targets(protocol);
    let frames = [];
    if (request) {
      for (const key of ecus) {
        for (const msg of this._respond(key, request, can, physical, snap)) frames.push(...this._frames(key, msg, protocol));
      }
    }
    if (can && this._cra) frames = frames.filter((f) => craMatches(this._cra, f.headerHex));
    // The count digit counts received frames / messages (lines), as the datasheet describes.
    if (count > 0) frames = frames.slice(0, count);
    if (!this._responses) return { lines: conn.prefix, delay: conn.delay + this._jitter(DELAY.at) };
    if (frames.length === 0) return { lines: [...conn.prefix, 'NO DATA'], delay: conn.delay + this._timeoutMs() };
    const base = this._jitter(count > 0 ? DELAY.obdCounted : DELAY.obd);
    const extra = (frames.length - 1) * (can ? DELAY.perFrameCan : DELAY.perMessageKline);
    return { lines: [...conn.prefix, ...this._formatFrames(frames, can)], delay: conn.delay + base + extra };
  }

  /** Which ECUs receive the request, from ATSH (null header = functional addressing). */
  _targets(protocol) {
    const all = this._ecus;
    const h = this._header;
    if (!h) return { ecus: all, physical: false };
    if (isCan(protocol)) {
      if (isCan29(protocol)) {
        const id = ((this._priority << 24) | (h[0] << 16) | (h[1] << 8) | h[2]) >>> 0;
        if (id === FUNCTIONAL_29) return { ecus: all, physical: false };
        return { ecus: all.filter((k) => id === (0x18da00f1 | (ECU_DEFS[k].address << 8)) >>> 0), physical: true };
      }
      const id = ((h[1] & 0x07) << 8) | h[2];
      if (id === FUNCTIONAL_11) return { ecus: all, physical: false };
      return { ecus: all.filter((k) => id === ECU_DEFS[k].canId11 - 8), physical: true };
    }
    if (h[1] === 0x6a || h[1] === 0x33) return { ecus: all, physical: false };
    return { ecus: all.filter((k) => ECU_DEFS[k].address === h[1]), physical: true };
  }

  /** Response messages (payload bytes from the response mode byte) of one ECU. */
  _respond(key, req, can, physical, snap) {
    const mode = req[0];
    if (!ECU_DEFS[key].modes.includes(mode)) return physical ? [[0x7f, mode, 0x11]] : [];
    switch (mode) {
      case 0x01:
        return this._mode01(key, req, can, snap);
      case 0x02:
        return this._mode02(req, can);
      case 0x03:
      case 0x07:
      case 0x0a:
        return req.length === 1 ? this._dtcReply(key, mode, can) : [];
      case 0x04:
        if (req.length !== 1) return [];
        if (key === 'engine') this._clearDtcs();
        return [[0x44]];
      case 0x09:
        return this._mode09(req, can);
      default:
        return [];
    }
  }

  _mode01(key, req, can, snap) {
    const pids = req.slice(1);
    if (pids.length === 0 || pids.length > 6 || (!can && pids.length > 1)) return [];
    const table = key === 'engine' ? ENGINE_PIDS : TCM_PIDS;
    const supported = this._supported[key];
    const out = [0x41];
    for (const pid of pids) {
      if (pid % 0x20 === 0) {
        if (bitmapAvailable(supported, pid)) out.push(pid, ...bitmapFor(supported, pid));
      } else if (supported.includes(pid)) {
        out.push(pid, ...table[pid](snap));
      }
    }
    return out.length > 1 ? [out] : [];
  }

  _mode02(req, can) {
    const n = (req.length - 1) / 2;
    if (!Number.isInteger(n) || n < 1 || n > 3 || (!can && n > 1)) return [];
    const ff = this._freezeFrame;
    const out = [0x42];
    for (let i = 0; i < n; i++) {
      const pid = req[1 + 2 * i];
      const frame = req[2 + 2 * i];
      if (frame !== 0x00) continue; // only frame 0 is stored
      if (pid % 0x20 === 0) {
        if (bitmapAvailable(this._ffPids, pid)) out.push(pid, frame, ...bitmapFor(this._ffPids, pid));
      } else if (pid === 0x02) {
        out.push(pid, frame, ...(ff ? ff.dtcBytes : [0x00, 0x00]));
      } else if (ff && ff.data.has(pid)) {
        out.push(pid, frame, ...ff.data.get(pid));
      }
    }
    return out.length > 1 ? [out] : [];
  }

  _dtcReply(key, mode, can) {
    const list = key !== 'engine' ? []
      : mode === 0x03 ? this._dtcs.stored : mode === 0x07 ? this._dtcs.pending : this._dtcs.permanent;
    const bytes = list.flatMap(encodeDtc);
    const rmode = mode + 0x40;
    if (can) return [[rmode, Math.min(list.length, 0xff), ...bytes]];
    if (bytes.length === 0) return [[rmode, 0, 0, 0, 0, 0, 0]];
    const msgs = [];
    for (let i = 0; i < bytes.length; i += 6) msgs.push([rmode, ...padBytes(bytes.slice(i, i + 6), 6)]);
    return msgs;
  }

  _mode09(req, can) {
    if (req.length !== 2) return [];
    const info = req[1];
    const vin = ascii(this._vin);
    const calid = padBytes(ascii(CALID), 16);
    if (can) {
      switch (info) {
        case 0x00: return [[0x49, 0x00, ...bitmapFor(MODE09_CAN, 0)]];
        case 0x02: return [[0x49, 0x02, 0x01, ...vin]];
        case 0x04: return [[0x49, 0x04, 0x01, ...calid]];
        case 0x06: return [[0x49, 0x06, 0x01, ...CVN]];
        case 0x0a: return [[0x49, 0x0a, 0x01, ...ECU_NAME_BYTES]];
        default: return [];
      }
    }
    // Non-CAN: message counter + 4 data bytes per message (VIN zero padded in front to 20 bytes).
    const split4 = (data) => {
      const msgs = [];
      for (let i = 0; i < data.length; i += 4) msgs.push([0x49, info, i / 4 + 1, ...data.slice(i, i + 4)]);
      return msgs;
    };
    switch (info) {
      case 0x00: return [[0x49, 0x00, ...bitmapFor(MODE09_KLINE, 0)]];
      case 0x01: return [[0x49, 0x01, 0x05]];
      case 0x02: return split4([0x00, 0x00, 0x00, ...vin]);
      case 0x03: return [[0x49, 0x03, 0x04]];
      case 0x04: return split4(calid);
      case 0x05: return [[0x49, 0x05, 0x01]];
      case 0x06: return [[0x49, 0x06, 0x01, ...CVN]];
      default: return [];
    }
  }

  /** Mode 04: clears stored + pending DTCs and the freeze frame, MIL off, monitors reset. */
  _clearDtcs() {
    const now = this._readClock();
    const c = this._counters;
    if (this._warmupAchieved(this._thermalAt(now).coolantC)) c.warmupExcludedRun = this._runId;
    this._dtcs.stored = [];
    this._dtcs.pending = [];
    this._mil = false;
    this._freezeFrame = null;
    Object.assign(c, {
      cleared: true, kmAtClear: this._kmTotal(now), runAtClear: this._runTotalS(now),
      distClearKm: 0, timeClearMin: 0, warmUps: 0,
    });
  }

  /** CAN: ISO-TP frames with the ECU response header. Non-CAN: one message (≤ 7 bytes). */
  _frames(key, msg, protocol) {
    const ecu = ECU_DEFS[key];
    if (isCan(protocol)) {
      const headerBytes = isCan29(protocol) ? [0x18, 0xda, 0xf1, ecu.address] : null;
      const headerHex = headerBytes ? headerBytes.map(hex2).join('') : ecu.canId11.toString(16).toUpperCase();
      return isoTpFrames(msg, ecu.padding).map((f) => ({ ...f, ecu: key, headerHex, headerBytes }));
    }
    return [{ kind: 'MSG', ecu: key, protocol, bytes: msg.slice(0, 7) }];
  }

  /** Output lines per H/S/D/CAF settings (section 3.4 canonical formats). */
  _formatFrames(frames, can) {
    const sp = this._spaces ? ' ' : '';
    const text = (bytes) => bytes.map((b) => hex2(b) + sp).join('');
    const lines = [];
    for (const f of frames) {
      if (!can) {
        if (!this._headers) {
          lines.push(text(f.bytes));
          continue;
        }
        const p = f.protocol;
        const addr = ECU_DEFS[f.ecu].address;
        const header = p === '1' ? [0x41, 0x6b, addr]
          : p === '2' || p === '3' ? [0x48, 0x6b, addr]
            : [0x80 | f.bytes.length, 0xf1, addr]; // KWP: format byte carries the length
        const all = [...header, ...f.bytes];
        all.push(isJ1850(p) ? crc8J1850(all) : checksum8(all));
        lines.push(text(all));
      } else if (this._headers || !this._caf) {
        let line = '';
        if (this._headers) {
          line += f.headerBytes ? text(f.headerBytes) : f.headerHex + sp;
          if (this._dlc) line += '8' + sp;
        }
        lines.push(line + text(f.bytes));
      } else if (f.kind === 'SF') {
        lines.push(text(f.bytes.slice(1, 1 + f.msgLen)));
      } else if (f.kind === 'FF') {
        lines.push(f.msgLen.toString(16).toUpperCase().padStart(3, '0'));
        lines.push('0:' + sp + text(f.bytes.slice(2, 8)));
      } else {
        const n = Math.min(7, f.msgLen - f.offset);
        lines.push((f.seq & 0x0f).toString(16).toUpperCase() + ':' + sp + text(f.bytes.slice(1, 1 + n)));
      }
    }
    return lines;
  }
}

// --- AT command table ---------------------------------------------------------------------------

/** Programmable parameters 00..2F (plausible factory values, all disabled 'F'), for ATPPS. */
const PP_DEFAULTS = [
  0xff, 0xff, 0xff, 0x32, 0x01, 0xff, 0xf1, 0x09, 0xff, 0x00, 0x0a, 0xff, 0x68, 0x0d, 0x9a, 0xff,
  0x0d, 0x00, 0xff, 0x55, 0xff, 0x0a, 0xff, 0x92, 0x00, 0x31, 0xff, 0xff, 0xff, 0xff, 0x4a, 0xff,
  0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0xff, 0xff, 0x00, 0x38, 0x02, 0xe0, 0x04, 0x80, 0x0a,
];
const PPS_LINES = Array.from({ length: PP_DEFAULTS.length / 4 }, (_, row) =>
  PP_DEFAULTS.slice(row * 4, row * 4 + 4).map((v, i) => `${hex2(row * 4 + i)}:${hex2(v)} F`).join('  '));

const OK = () => ({ lines: ['OK'] });
const flag = (prop) => (sim, m) => {
  sim[prop] = m[1] === '1';
  return { lines: ['OK'] };
};

/**
 * [regex on the command without 'AT' and spaces, firmware version that introduced it, handler].
 * Versions are indicative (ELM327 datasheet history); the clone profile rejects > 1.3, STN > 1.4.
 * Commands that change baud rate, enter low power or write EEPROM are deliberately absent ('?').
 */
const AT_COMMANDS = [
  [/^Z$/, 1.0, (sim) => sim._reset(false)],
  [/^WS$/, 1.0, (sim) => sim._reset(true)],
  [/^D$/, 1.0, (sim) => {
    sim._resetSettings();
    return { lines: ['OK'] };
  }],
  [/^E([01])$/, 1.0, flag('_echo')],
  [/^L([01])$/, 1.0, flag('_linefeeds')],
  [/^S([01])$/, 1.3, flag('_spaces')],
  [/^H([01])$/, 1.0, flag('_headers')],
  [/^D([01])$/, 1.3, flag('_dlc')],
  [/^R([01])$/, 1.0, flag('_responses')],
  [/^M([01])$/, 1.0, flag('_memory')],
  [/^CAF([01])$/, 1.0, flag('_caf')],
  [/^CFC[01]$/, 1.0, OK],
  [/^AT([012])$/, 1.2, (sim, m) => {
    sim._adaptive = Number(m[1]);
    return { lines: ['OK'] };
  }],
  [/^ST([0-9A-F]{2})$/, 1.0, (sim, m) => {
    sim._timeout = parseInt(m[1], 16) || 0x32;
    return { lines: ['OK'] };
  }],
  [/^(SP|TP)(A?)([0-9A-C])$/, 1.0, (sim, m) => sim._setProtocol(m[3], m[2] === 'A', m[1] === 'SP')],
  [/^SH([0-9A-F]{3}|[0-9A-F]{6})$/, 1.0, (sim, m) => sim._setHeader(m[1])],
  [/^SH([0-9A-F]{8})$/, 2.1, (sim, m) => sim._setHeader(m[1])],
  [/^CRA$/, 1.3, (sim) => {
    sim._cra = null;
    return { lines: ['OK'] };
  }],
  [/^CRA([0-9A-FX]{3}|[0-9A-FX]{8})$/, 1.3, (sim, m) => {
    sim._cra = m[1];
    return { lines: ['OK'] };
  }],
  [/^CP([0-9A-F]{2})$/, 1.0, (sim, m) => {
    sim._priority = parseInt(m[1], 16) & 0x1f;
    return { lines: ['OK'] };
  }],
  [/^DP$/, 1.0, (sim) => ({ lines: [sim._describeProtocol()] })],
  [/^DPN$/, 1.0, (sim) => ({ lines: [sim._describeProtocolNumber()] })],
  [/^RV$/, 1.0, (sim) => ({ lines: [`${sim._snapshot(sim._readClock()).batteryV.toFixed(1)}V`] })],
  [/^I$/, 1.0, (sim) => ({ lines: [sim._profile.id] })],
  [/^@1$/, 1.0, () => ({ lines: [DEVICE_DESCRIPTION] })],
  [/^@2$/, 1.3, () => ({ lines: [DEVICE_IDENTIFIER] })],
  [/^PPS$/, 1.1, () => ({ lines: [...PPS_LINES] })],
  [/^IGN$/, 1.4, (sim) => ({ lines: [sim._ignition ? 'ON' : 'OFF'] })],
  [/^KW$/, 1.3, (sim) => ({ lines: [sim._keywords()] })],
  [/^KW[01]$/, 1.2, OK],
  [/^RD$/, 1.4, () => ({ lines: ['00'] })],
  [/^AMC$/, 2.0, () => ({ lines: ['00'] })],
  [/^CS$/, 1.0, () => ({ lines: ['T:00 R:00'] })],
  [/^PC$/, 1.0, (sim) => {
    sim._busOpen = false;
    return { lines: ['OK'] };
  }],
  [/^(AL|NL)$/, 1.0, OK],
  [/^V[01]$/, 1.3, OK],
  [/^J[ES]$/, 1.3, OK],
  [/^IIA[0-9A-F]{2}$/, 1.2, OK],
  [/^TA[0-9A-F]{2}$/, 1.4, OK],
  [/^CEA([0-9A-F]{2})?$/, 1.4, OK],
  [/^CSM[01]$/, 1.4, OK],
  [/^(FE|SS)$/, 2.1, OK],
];
