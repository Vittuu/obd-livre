/**
 * @file OBD-II Mode 01 PID catalogue for OBD Livre (SAE J1979 / ISO 15031-5 formulas).
 *
 * Pure module: no DOM, `navigator` or `window` access, so it runs in browsers and in Node 24.
 *
 * Conventions
 *  - `data` given to a decoder = the data bytes AFTER the mode and PID bytes (A, B, C, D, E...).
 *    For `41 0C 1A F8` the data is `[0x1A, 0xF8]`.
 *  - Decoders never throw. They return `null` for "not available" encodings and for malformed
 *    input (not an array, too short, values outside 0..255, non-integers). Extra bytes are ignored.
 *  - Multi-value PIDs decode to their primary value; `decodeExtra(data)` returns every value.
 *  - Enum / bitfield PIDs decode to a raw integer code; `formatValue` turns it into pt-BR text.
 *  - Pseudo PIDs (>= 0x1000) are values computed by the app (adapter voltage, trip computer).
 *    They have `bytes: 0` and their `decode` always returns `null`; they exist so the UI can label them.
 *  - `min` / `max` are the typical display range (gauge / chart scale), not validation limits.
 *  - User-facing text is Brazilian Portuguese; identifiers and comments are English.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Definition of one PID.
 * @typedef {Object} PidDef
 * @property {number} pid          PID number (0x00-0xFF for Mode 01, >= 0x1000 for pseudo PIDs).
 * @property {string} key          Stable, unique camelCase identifier.
 * @property {string} name         Full name (pt-BR).
 * @property {string} short        Short label for dashboard tiles (pt-BR).
 * @property {string} unit         Display unit ('' when dimensionless or coded).
 * @property {number} bytes        Number of data bytes after mode + PID (0 for pseudo PIDs).
 * @property {(d: ArrayLike<number>) => (number|null)} decode   Safe decoder of the primary value.
 * @property {(d: ArrayLike<number>) => (Object|null)} [decodeExtra]  Safe decoder of all values
 *           (multi-value, enum and bitfield PIDs).
 * @property {number} [min]        Typical display minimum (numeric PIDs).
 * @property {number} [max]        Typical display maximum (numeric PIDs).
 * @property {number} decimals     Decimals used by `formatValue`.
 * @property {'number'|'enum'|'bitfield'} type
 * @property {boolean} chartable   Whether plotting / picking it for the dashboard makes sense.
 * @property {string} category     pt-BR group, one of `CATEGORIES`.
 * @property {Readonly<Record<number,string>>} [labels]  pt-BR text for coded values.
 * @property {(value: number) => (string|null)} [format]  Custom pt-BR formatter used by `formatValue`
 *           (extension of the contract: bitmaps, sensor lists, monitor summaries, DTC text).
 * @property {boolean} [pseudo]    True for app-computed pseudo PIDs.
 */

// ---------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------

/**
 * Display order of the PID categories (pt-BR). Every `PidDef.category` is one of these.
 * @type {string[]}
 */
export const CATEGORIES = [
  'Motor',
  'Admissão de ar',
  'Combustível',
  'Sondas lambda',
  'Emissões',
  'Elétrica',
  'Temperaturas',
  'Status e diagnóstico',
  'Distâncias e tempos',
  'Transmissão',
];

const [ENGINE, AIR, FUEL, O2, EMISSIONS, ELECTRICAL, TEMPS, STATUS, DISTANCE, TRANSMISSION] = CATEGORIES;

/**
 * Pseudo PIDs: values the app computes itself (not requested from the car).
 * `PIDS` contains a definition for each of them (bytes 0, decode -> null).
 */
export const PSEUDO = Object.freeze({
  /** Battery voltage measured by the adapter (`ATRV`). */
  ADAPTER_VOLTAGE: 0x1001,
  /** Instantaneous fuel rate from the trip computer, L/h. */
  FUEL_RATE_LH: 0x2001,
  /** Instantaneous fuel economy from the trip computer, km/L. */
  ECONOMY_KML: 0x2002,
  /** Distance of the current trip, km. */
  TRIP_DISTANCE_KM: 0x2003,
});

/**
 * Default dashboard PIDs, in display order.
 * @type {number[]}
 */
export const DEFAULT_DASHBOARD = [0x0C, 0x0D, 0x05, 0x04, 0x11, 0x0B, 0x10, 0x0F, 0x0E, 0x06, 0x07, 0x42, 0x2F];

/**
 * PID 0x1C values: OBD standard the vehicle conforms to (pt-BR).
 * Values not listed are reserved (16, 22, 36+ unknown to this table, 251-255 J1939 special).
 * @type {Readonly<Record<number,string>>}
 */
export const OBD_STANDARDS = Object.freeze({
  1: 'OBD-II (CARB, Califórnia)',
  2: 'OBD (EPA, EUA)',
  3: 'OBD e OBD-II',
  4: 'OBD-I',
  5: 'Não compatível com OBD',
  6: 'EOBD (Europa)',
  7: 'EOBD e OBD-II',
  8: 'EOBD e OBD',
  9: 'EOBD, OBD e OBD-II',
  10: 'JOBD (Japão)',
  11: 'JOBD e OBD-II',
  12: 'JOBD e EOBD',
  13: 'JOBD, EOBD e OBD-II',
  14: 'OBD, EOBD e KOBD',
  15: 'OBD, OBD-II, EOBD e KOBD',
  17: 'EMD (diagnóstico do fabricante do motor)',
  18: 'EMD+ (diagnóstico avançado do fabricante do motor)',
  19: 'HD OBD-C (veículos pesados, parcial)',
  20: 'HD OBD (veículos pesados)',
  21: 'WWH-OBD (harmonizado mundial)',
  23: 'HD EOBD-I (pesados Europa, fase I, sem controle de NOx)',
  24: 'HD EOBD-I N (pesados Europa, fase I, com controle de NOx)',
  25: 'HD EOBD-II (pesados Europa, fase II, sem controle de NOx)',
  26: 'HD EOBD-II N (pesados Europa, fase II, com controle de NOx)',
  27: 'HD ZEV (pesados de emissão zero)',
  28: 'OBDBr-1',
  29: 'OBDBr-2',
  30: 'KOBD (Coreia)',
  31: 'IOBD I (Índia)',
  32: 'IOBD II (Índia)',
  33: 'HD EOBD-IV (pesados Europa, fase VI)',
  34: 'OBD, OBD-II e HD OBD',
  35: 'OBDBr-3',
});

/**
 * PID 0x51 values: fuel type coding (pt-BR). "Bicombustível" here is the SAE "bi-fuel" (two separate
 * fuel systems, e.g. gasoline + GNV), not the Brazilian "flex" gasoline/ethanol engine.
 * @type {Readonly<Record<number,string>>}
 */
export const FUEL_TYPES = Object.freeze({
  0: 'Não disponível',
  1: 'Gasolina',
  2: 'Metanol',
  3: 'Etanol',
  4: 'Diesel',
  5: 'GLP',
  6: 'GNV',
  7: 'Propano',
  8: 'Elétrico',
  9: 'Bicombustível (gasolina)',
  10: 'Bicombustível (metanol)',
  11: 'Bicombustível (etanol)',
  12: 'Bicombustível (GLP)',
  13: 'Bicombustível (GNV)',
  14: 'Bicombustível (propano)',
  15: 'Bicombustível (eletricidade)',
  16: 'Bicombustível (elétrico e combustão)',
  17: 'Híbrido a gasolina',
  18: 'Híbrido a etanol',
  19: 'Híbrido a diesel',
  20: 'Híbrido elétrico',
  21: 'Híbrido (elétrico e combustão)',
  22: 'Híbrido regenerativo',
  23: 'Bicombustível (diesel)',
});

// ---------------------------------------------------------------------------
// Private label tables
// ---------------------------------------------------------------------------

/** PID 0x03 values (fuel system status). */
const FUEL_SYSTEM_STATUS = Object.freeze({
  0: 'Motor desligado',
  1: 'Malha aberta – motor ainda frio',
  2: 'Malha fechada – usando a sonda lambda',
  4: 'Malha aberta – carga do motor ou corte na desaceleração',
  8: 'Malha aberta – falha no sistema',
  16: 'Malha fechada – falha na realimentação da sonda',
});

/** PID 0x12 values (commanded secondary air status). */
const SECONDARY_AIR_STATUS = Object.freeze({
  1: 'Antes do catalisador',
  2: 'Depois do catalisador',
  4: 'Ar externo ou desligado',
  8: 'Bomba ligada para diagnóstico',
});

/** PID 0x1E values (power take-off status, bit A0). */
const PTO_STATUS = Object.freeze({ 0: 'Inativa', 1: 'Ativa' });

/**
 * PID 0x5F values (emission requirements the vehicle is designed to). Only the heavy-duty
 * European values are defined by J1979; anything else is shown as "Código N".
 */
const EMISSION_REQUIREMENTS = Object.freeze({
  14: 'Pesados – EURO IV (B1)',
  15: 'Pesados – EURO V (B2)',
  16: 'Pesados – EURO EEV (C)',
});

/** PID 0xA4 gear labels (0 = neutral). */
const GEAR_LABELS = Object.freeze({ 0: 'N' });

const EM_DASH = '—';

// ---------------------------------------------------------------------------
// Byte helpers (inputs are validated integers 0..255 by the time they get here)
// ---------------------------------------------------------------------------

const u16 = (hi, lo) => hi * 256 + lo;
const s16 = (hi, lo) => {
  const v = hi * 256 + lo;
  return v >= 0x8000 ? v - 0x10000 : v;
};
const u32 = (a, b, c, d) => a * 0x1000000 + b * 0x10000 + c * 0x100 + d;
/** 100/255 % per bit. Written as A*100/255 so that 0xFF gives exactly 100. */
const percent = (a) => (a * 100) / 255;
/** Fuel trim style: 100/128*A - 100 (%). */
const trimPercent = (a) => ((a - 128) * 100) / 128;
const tempC = (a) => a - 40;
const torquePercent = (a) => a - 125;
/** Air-fuel equivalence ratio (lambda): 2/65536 per bit. */
const equivalenceRatio = (hi, lo) => (u16(hi, lo) * 2) / 65536;
const bit = (byte, n) => (byte & (1 << n)) !== 0;
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const labelOf = (labels, code) => (hasOwn(labels, code) ? labels[code] : null);

// ---------------------------------------------------------------------------
// Readiness monitors (PIDs 0x01 and 0x41)
// ---------------------------------------------------------------------------

/** Common tests in byte B: availability bit, incompleteness bit. */
const COMMON_MONITORS = [
  { key: 'misfire', name: 'Falhas de combustão (misfire)', available: 0, incomplete: 4 },
  { key: 'fuelSystem', name: 'Sistema de combustível', available: 1, incomplete: 5 },
  { key: 'components', name: 'Componentes abrangentes', available: 2, incomplete: 6 },
];

/** Spark ignition tests: availability in byte C, incompleteness in byte D (same bit). */
const SPARK_MONITORS = [
  { key: 'catalyst', name: 'Catalisador', bit: 0 },
  { key: 'heatedCatalyst', name: 'Catalisador aquecido', bit: 1 },
  { key: 'evapSystem', name: 'Sistema evaporativo (EVAP)', bit: 2 },
  { key: 'secondaryAir', name: 'Sistema de ar secundário', bit: 3 },
  // Bit 4 was "A/C refrigerant" in early J1979 revisions; current revisions use it for the GPF.
  { key: 'particulateFilter', name: 'Filtro de partículas (GPF)', bit: 4 },
  { key: 'o2Sensor', name: 'Sonda lambda', bit: 5 },
  { key: 'o2Heater', name: 'Aquecedor da sonda lambda', bit: 6 },
  { key: 'egrVvt', name: 'Sistema EGR/VVT', bit: 7 },
];

/** Compression ignition (diesel) tests; bits 2 and 4 are reserved. */
const COMPRESSION_MONITORS = [
  { key: 'nmhcCatalyst', name: 'Catalisador de NMHC', bit: 0 },
  { key: 'noxScr', name: 'Pós-tratamento de NOx/SCR', bit: 1 },
  { key: 'boostPressure', name: 'Pressão de sobrealimentação (turbo)', bit: 3 },
  { key: 'exhaustGasSensor', name: 'Sensor de gases de escape', bit: 5 },
  { key: 'particulateFilter', name: 'Filtro de partículas (DPF)', bit: 6 },
  { key: 'egrVvt', name: 'Sistema EGR/VVT', bit: 7 },
];

/**
 * Decodes the monitor bytes B, C, D shared by PIDs 0x01 and 0x41.
 * `complete` is only true for available monitors (an unavailable monitor is "not applicable").
 * @param {number} b
 * @param {number} c
 * @param {number} d
 * @returns {{ ignition: 'spark'|'compression',
 *             monitors: { key: string, name: string, available: boolean, complete: boolean }[] }}
 */
function decodeMonitors(b, c, d) {
  const ignition = bit(b, 3) ? 'compression' : 'spark';
  const monitors = [];
  for (const m of COMMON_MONITORS) {
    const available = bit(b, m.available);
    monitors.push({ key: m.key, name: m.name, available, complete: available && !bit(b, m.incomplete) });
  }
  for (const m of ignition === 'spark' ? SPARK_MONITORS : COMPRESSION_MONITORS) {
    const available = bit(c, m.bit);
    monitors.push({ key: m.key, name: m.name, available, complete: available && !bit(d, m.bit) });
  }
  return { ignition, monitors };
}

/** Formats the raw 32-bit value of PID 0x41 as "completos/disponíveis". */
function formatMonitorWord(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xFFFFFFFF) return null;
  const { monitors } = decodeMonitors((value >>> 16) & 0xFF, (value >>> 8) & 0xFF, value & 0xFF);
  const available = monitors.filter((m) => m.available);
  if (available.length === 0) return 'Nenhum monitor';
  const complete = available.filter((m) => m.complete).length;
  return `${complete}/${available.length} completos`;
}

// ---------------------------------------------------------------------------
// Oxygen sensors
// ---------------------------------------------------------------------------

/**
 * Sensor locations of PIDs 0x14-0x1B / 0x24-0x2B / 0x34-0x3B with the PID 0x13 layout
 * (2 banks x 4 sensors), which is what almost every car uses. Cars that report PID 0x1D
 * (4 banks x 2 sensors) map the same PIDs to B1S1, B1S2, B2S1, B2S2, B3S1, B3S2, B4S1, B4S2.
 */
const O2_TAGS_2_BANKS = ['B1S1', 'B1S2', 'B1S3', 'B1S4', 'B2S1', 'B2S2', 'B2S3', 'B2S4'];
/** Bit layout of PID 0x1D (A0..A7). */
const O2_TAGS_4_BANKS = ['B1S1', 'B1S2', 'B2S1', 'B2S2', 'B3S1', 'B3S2', 'B4S1', 'B4S2'];

/** 'B1S2' -> 'banco 1, sensor 2'. */
const tagText = (tag) => `banco ${tag[1]}, sensor ${tag[3]}`;

const sensorsPresent = (byte, tags) => tags.filter((_, i) => bit(byte, i));

const sensorsExtra = (tags) => (d) => {
  const sensors = sensorsPresent(d[0], tags);
  return { count: sensors.length, sensors };
};

const sensorsFormatter = (tags) => (value) => {
  if (!Number.isInteger(value) || value < 0 || value > 0xFF) return null;
  const sensors = sensorsPresent(value, tags);
  return sensors.length ? sensors.join(', ') : 'Nenhuma';
};

// ---------------------------------------------------------------------------
// Misc formatters
// ---------------------------------------------------------------------------

/** Formats a 32-bit support bitmap as 8 uppercase hex digits. */
function formatBitmap(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xFFFFFFFF) return null;
  return value.toString(16).toUpperCase().padStart(8, '0');
}

/** 16-bit DTC word (A*256+B) -> 'P0133'. Returns null when out of range. */
function dtcFromWord(word) {
  if (!Number.isInteger(word) || word < 0 || word > 0xFFFF) return null;
  const hi = word >> 8;
  return 'PCBU'[hi >> 6] + ((hi >> 4) & 0x03) + (hi & 0x0F).toString(16).toUpperCase() + hex2(word & 0xFF);
}

// ---------------------------------------------------------------------------
// PID specifications (raw decoders work on validated bytes; buildDef wraps them)
// ---------------------------------------------------------------------------

const SUPPORT_BITMAPS = [0x00, 0x20, 0x40, 0x60, 0x80, 0xA0, 0xC0];

/** @type {Array<Object>} */
const SPECS = [
  // --- Support bitmaps (bit 7 of A = base+1 ... bit 0 of D = base+0x20) -------------------------
  ...SUPPORT_BITMAPS.map((base) => ({
    pid: base,
    key: `supportedPids${hex2(base)}`,
    name: `PIDs suportados (${hex2(base + 1)}–${hex2(base + 0x20)})`,
    short: `PIDs ${hex2(base + 1)}–${hex2(base + 0x20)}`,
    bytes: 4,
    type: 'bitfield',
    category: STATUS,
    decode: (d) => u32(d[0], d[1], d[2], d[3]),
    decodeExtra: (d) => ({ pids: bitmapToPids(base, d) }),
    format: formatBitmap,
  })),

  // --- 0x01-0x03: status ----------------------------------------------------------------------
  {
    pid: 0x01,
    key: 'monitorStatus',
    name: 'Status dos monitores desde a limpeza dos códigos',
    short: 'Nº de DTCs',
    bytes: 4,
    type: 'bitfield',
    category: STATUS,
    // Primary value: number of confirmed emission-related DTCs (A6..A0).
    decode: (d) => d[0] & 0x7F,
    decodeExtra: (d) => ({ mil: bit(d[0], 7), dtcCount: d[0] & 0x7F, ...decodeMonitors(d[1], d[2], d[3]) }),
  },
  {
    // Only meaningful in Mode 02 (freeze frame): the DTC that caused the frame to be stored.
    pid: 0x02,
    key: 'freezeFrameDtc',
    name: 'DTC que gerou o freeze frame',
    short: 'DTC do freeze frame',
    bytes: 2,
    type: 'enum',
    category: STATUS,
    decode: (d) => u16(d[0], d[1]),
    decodeExtra: (d) => ({ code: u16(d[0], d[1]) === 0 ? null : dtcFromWord(u16(d[0], d[1])) }),
    format: (v) => (v === 0 ? 'Nenhum' : dtcFromWord(v)),
  },
  {
    pid: 0x03,
    key: 'fuelSystemStatus',
    name: 'Status do sistema de combustível',
    short: 'Sist. combustível',
    bytes: 2,
    type: 'enum',
    category: FUEL,
    labels: FUEL_SYSTEM_STATUS,
    decode: (d) => d[0],
    // Byte B describes fuel system 2; 0 means there is no second system.
    decodeExtra: (d) => ({
      system1: d[0],
      system1Label: labelOf(FUEL_SYSTEM_STATUS, d[0]),
      system2: d[1] === 0 ? null : d[1],
      system2Label: d[1] === 0 ? null : labelOf(FUEL_SYSTEM_STATUS, d[1]),
    }),
  },

  // --- 0x04-0x11: core engine values ----------------------------------------------------------
  { pid: 0x04, key: 'engineLoad', name: 'Carga calculada do motor', short: 'Carga', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: ENGINE, decode: (d) => percent(d[0]) },
  { pid: 0x05, key: 'coolantTemp', name: 'Temperatura do líquido de arrefecimento', short: 'Arrefecimento', unit: '°C', bytes: 1, decimals: 0, min: -20, max: 130, category: TEMPS, decode: (d) => tempC(d[0]) },
  ...[
    [0x06, 'stftBank1', 'curto', 'STFT', 1],
    [0x07, 'ltftBank1', 'longo', 'LTFT', 1],
    [0x08, 'stftBank2', 'curto', 'STFT', 2],
    [0x09, 'ltftBank2', 'longo', 'LTFT', 2],
  ].map(([pid, key, term, abbr, bank]) => ({
    pid,
    key,
    name: `Correção de combustível de ${term} prazo (banco ${bank})`,
    short: `${abbr} B${bank}`,
    unit: '%',
    bytes: 1,
    decimals: 1,
    min: -25,
    max: 25,
    category: FUEL,
    decode: (d) => trimPercent(d[0]),
  })),
  { pid: 0x0A, key: 'fuelPressure', name: 'Pressão do combustível (manométrica)', short: 'Pressão comb.', unit: 'kPa', bytes: 1, decimals: 0, min: 0, max: 765, category: FUEL, decode: (d) => d[0] * 3 },
  { pid: 0x0B, key: 'map', name: 'Pressão absoluta do coletor de admissão (MAP)', short: 'MAP', unit: 'kPa', bytes: 1, decimals: 0, min: 0, max: 255, category: AIR, decode: (d) => d[0] },
  { pid: 0x0C, key: 'rpm', name: 'Rotação do motor', short: 'RPM', unit: 'rpm', bytes: 2, decimals: 0, min: 0, max: 8000, category: ENGINE, decode: (d) => u16(d[0], d[1]) / 4 },
  { pid: 0x0D, key: 'speed', name: 'Velocidade do veículo', short: 'Velocidade', unit: 'km/h', bytes: 1, decimals: 0, min: 0, max: 240, category: ENGINE, decode: (d) => d[0] },
  { pid: 0x0E, key: 'timingAdvance', name: 'Avanço de ignição (antes do PMS)', short: 'Avanço', unit: '°', bytes: 1, decimals: 1, min: -20, max: 60, category: ENGINE, decode: (d) => d[0] / 2 - 64 },
  { pid: 0x0F, key: 'intakeTemp', name: 'Temperatura do ar de admissão', short: 'Temp. admissão', unit: '°C', bytes: 1, decimals: 0, min: -20, max: 80, category: TEMPS, decode: (d) => tempC(d[0]) },
  { pid: 0x10, key: 'maf', name: 'Fluxo de massa de ar (MAF)', short: 'MAF', unit: 'g/s', bytes: 2, decimals: 2, min: 0, max: 250, category: AIR, decode: (d) => u16(d[0], d[1]) / 100 },
  { pid: 0x11, key: 'throttle', name: 'Posição da borboleta', short: 'Borboleta', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: AIR, decode: (d) => percent(d[0]) },

  // --- 0x12-0x1E: secondary air, O2 sensors, OBD standard, PTO --------------------------------
  { pid: 0x12, key: 'secondaryAirStatus', name: 'Status do ar secundário comandado', short: 'Ar secundário', bytes: 1, type: 'enum', category: EMISSIONS, labels: SECONDARY_AIR_STATUS, decode: (d) => d[0] },
  {
    pid: 0x13,
    key: 'o2SensorsPresent',
    name: 'Sondas lambda presentes (2 bancos)',
    short: 'Sondas presentes',
    bytes: 1,
    type: 'bitfield',
    category: O2,
    decode: (d) => d[0],
    decodeExtra: sensorsExtra(O2_TAGS_2_BANKS),
    format: sensorsFormatter(O2_TAGS_2_BANKS),
  },
  ...O2_TAGS_2_BANKS.map((tag, i) => ({
    pid: 0x14 + i,
    key: `o2${tag}Voltage`,
    name: `Sonda lambda (${tagText(tag)}) – tensão`,
    short: `Sonda ${tag}`,
    unit: 'V',
    bytes: 2,
    decimals: 3,
    min: 0,
    max: 1.275,
    category: O2,
    decode: (d) => d[0] / 200,
    // B = short term fuel trim of this sensor; 0xFF = sensor not used in the trim calculation.
    decodeExtra: (d) => ({ voltage: d[0] / 200, fuelTrim: d[1] === 0xFF ? null : trimPercent(d[1]) }),
  })),
  { pid: 0x1C, key: 'obdStandard', name: 'Norma OBD do veículo', short: 'Norma OBD', bytes: 1, type: 'enum', category: STATUS, labels: OBD_STANDARDS, decode: (d) => d[0] },
  {
    pid: 0x1D,
    key: 'o2SensorsPresent4Banks',
    name: 'Sondas lambda presentes (4 bancos)',
    short: 'Sondas (4 bancos)',
    bytes: 1,
    type: 'bitfield',
    category: O2,
    decode: (d) => d[0],
    decodeExtra: sensorsExtra(O2_TAGS_4_BANKS),
    format: sensorsFormatter(O2_TAGS_4_BANKS),
  },
  // Only bit A0 is defined (PTO active); A1..A7 are reserved and ignored.
  { pid: 0x1E, key: 'ptoStatus', name: 'Status da tomada de força (PTO)', short: 'Tomada de força', bytes: 1, type: 'enum', category: STATUS, labels: PTO_STATUS, decode: (d) => d[0] & 0x01 },
  { pid: 0x1F, key: 'runTime', name: 'Tempo desde a partida do motor', short: 'Tempo ligado', unit: 's', bytes: 2, decimals: 0, min: 0, max: 65535, category: DISTANCE, decode: (d) => u16(d[0], d[1]) },

  // --- 0x21-0x23 ----------------------------------------------------------------------------------
  { pid: 0x21, key: 'distanceWithMil', name: 'Distância percorrida com a luz de injeção (MIL) acesa', short: 'Dist. com MIL', unit: 'km', bytes: 2, decimals: 0, min: 0, max: 65535, category: DISTANCE, decode: (d) => u16(d[0], d[1]) },
  { pid: 0x22, key: 'fuelRailPressureRel', name: 'Pressão do tubo distribuidor (relativa ao vácuo do coletor)', short: 'Pressão rail (rel.)', unit: 'kPa', bytes: 2, decimals: 1, min: 0, max: 1000, category: FUEL, decode: (d) => (u16(d[0], d[1]) * 79) / 1000 },
  { pid: 0x23, key: 'fuelRailGaugePressure', name: 'Pressão manométrica do tubo distribuidor (diesel/injeção direta)', short: 'Pressão rail', unit: 'kPa', bytes: 2, decimals: 0, min: 0, max: 250000, category: FUEL, decode: (d) => u16(d[0], d[1]) * 10 },

  // --- 0x24-0x2B: wide-band O2 sensors, lambda + voltage --------------------------------------------
  ...O2_TAGS_2_BANKS.map((tag, i) => ({
    pid: 0x24 + i,
    key: `o2${tag}LambdaVoltage`,
    name: `Sonda lambda (${tagText(tag)}) – fator lambda e tensão`,
    short: `λ ${tag} (V)`,
    unit: 'λ',
    bytes: 4,
    decimals: 3,
    min: 0,
    max: 2,
    category: O2,
    decode: (d) => equivalenceRatio(d[0], d[1]),
    decodeExtra: (d) => ({ lambda: equivalenceRatio(d[0], d[1]), voltage: (u16(d[2], d[3]) * 8) / 65536 }),
  })),

  // --- 0x2C-0x33 ----------------------------------------------------------------------------------
  { pid: 0x2C, key: 'commandedEgr', name: 'EGR comandada', short: 'EGR comandada', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: EMISSIONS, decode: (d) => percent(d[0]) },
  { pid: 0x2D, key: 'egrError', name: 'Erro da EGR', short: 'Erro EGR', unit: '%', bytes: 1, decimals: 1, min: -100, max: 100, category: EMISSIONS, decode: (d) => trimPercent(d[0]) },
  { pid: 0x2E, key: 'commandedEvapPurge', name: 'Purga do cânister comandada (EVAP)', short: 'Purga cânister', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: EMISSIONS, decode: (d) => percent(d[0]) },
  { pid: 0x2F, key: 'fuelLevel', name: 'Nível de combustível no tanque', short: 'Nível comb.', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: FUEL, decode: (d) => percent(d[0]) },
  { pid: 0x30, key: 'warmupsSinceClear', name: 'Aquecimentos do motor desde a limpeza dos códigos', short: 'Aquecimentos', bytes: 1, decimals: 0, min: 0, max: 255, category: STATUS, decode: (d) => d[0] },
  { pid: 0x31, key: 'distanceSinceClear', name: 'Distância percorrida desde a limpeza dos códigos', short: 'Dist. desde limpeza', unit: 'km', bytes: 2, decimals: 0, min: 0, max: 65535, category: DISTANCE, decode: (d) => u16(d[0], d[1]) },
  // Signed (two's complement), 0.25 Pa per bit.
  { pid: 0x32, key: 'evapVaporPressure', name: 'Pressão de vapor do sistema EVAP', short: 'Pressão EVAP', unit: 'Pa', bytes: 2, decimals: 2, min: -8192, max: 8191.75, category: EMISSIONS, decode: (d) => s16(d[0], d[1]) / 4 },
  { pid: 0x33, key: 'baroPressure', name: 'Pressão barométrica absoluta', short: 'Barométrica', unit: 'kPa', bytes: 1, decimals: 0, min: 50, max: 110, category: AIR, decode: (d) => d[0] },

  // --- 0x34-0x3B: wide-band O2 sensors, lambda + current --------------------------------------------
  ...O2_TAGS_2_BANKS.map((tag, i) => ({
    pid: 0x34 + i,
    key: `o2${tag}LambdaCurrent`,
    name: `Sonda lambda (${tagText(tag)}) – fator lambda e corrente`,
    short: `λ ${tag} (mA)`,
    unit: 'λ',
    bytes: 4,
    decimals: 3,
    min: 0,
    max: 2,
    category: O2,
    decode: (d) => equivalenceRatio(d[0], d[1]),
    decodeExtra: (d) => ({ lambda: equivalenceRatio(d[0], d[1]), currentMa: u16(d[2], d[3]) / 256 - 128 }),
  })),

  // --- 0x3C-0x3F: catalyst temperatures -------------------------------------------------------------
  ...[
    [0x3C, 'B1S1'],
    [0x3D, 'B2S1'],
    [0x3E, 'B1S2'],
    [0x3F, 'B2S2'],
  ].map(([pid, tag]) => ({
    pid,
    key: `catalystTemp${tag}`,
    name: `Temperatura do catalisador (${tagText(tag)})`,
    short: `Catalisador ${tag}`,
    unit: '°C',
    bytes: 2,
    decimals: 1,
    min: 0,
    max: 1000,
    category: TEMPS,
    decode: (d) => u16(d[0], d[1]) / 10 - 40,
  })),

  // --- 0x41-0x4E ----------------------------------------------------------------------------------
  {
    pid: 0x41,
    key: 'monitorStatusThisCycle',
    name: 'Status dos monitores neste ciclo de condução',
    short: 'Monitores (ciclo)',
    bytes: 4,
    type: 'bitfield',
    category: STATUS,
    // Raw 32-bit word; byte A is reserved. `available` = enabled in this drive cycle.
    decode: (d) => u32(d[0], d[1], d[2], d[3]),
    decodeExtra: (d) => decodeMonitors(d[1], d[2], d[3]),
    format: formatMonitorWord,
  },
  { pid: 0x42, key: 'controlModuleVoltage', name: 'Tensão do módulo de controle (ECU)', short: 'Tensão ECU', unit: 'V', bytes: 2, decimals: 2, min: 8, max: 16, category: ELECTRICAL, decode: (d) => u16(d[0], d[1]) / 1000 },
  { pid: 0x43, key: 'absoluteLoad', name: 'Carga absoluta do motor', short: 'Carga absoluta', unit: '%', bytes: 2, decimals: 1, min: 0, max: 200, category: ENGINE, decode: (d) => (u16(d[0], d[1]) * 100) / 255 },
  { pid: 0x44, key: 'commandedLambda', name: 'Lambda comandado (razão de equivalência)', short: 'λ comandado', unit: 'λ', bytes: 2, decimals: 3, min: 0, max: 2, category: FUEL, decode: (d) => equivalenceRatio(d[0], d[1]) },
  { pid: 0x45, key: 'relativeThrottle', name: 'Posição relativa da borboleta', short: 'Borboleta rel.', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: AIR, decode: (d) => percent(d[0]) },
  { pid: 0x46, key: 'ambientTemp', name: 'Temperatura do ar ambiente', short: 'Temp. ambiente', unit: '°C', bytes: 1, decimals: 0, min: -20, max: 50, category: TEMPS, decode: (d) => tempC(d[0]) },
  ...[
    [0x47, 'throttleB', 'Posição absoluta da borboleta B', 'Borboleta B'],
    [0x48, 'throttleC', 'Posição absoluta da borboleta C', 'Borboleta C'],
    [0x49, 'pedalD', 'Posição do pedal do acelerador D', 'Pedal D'],
    [0x4A, 'pedalE', 'Posição do pedal do acelerador E', 'Pedal E'],
    [0x4B, 'pedalF', 'Posição do pedal do acelerador F', 'Pedal F'],
    [0x4C, 'commandedThrottleActuator', 'Atuador da borboleta comandado', 'Borboleta comandada'],
  ].map(([pid, key, name, short]) => ({
    pid, key, name, short, unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: AIR, decode: (d) => percent(d[0]),
  })),
  { pid: 0x4D, key: 'timeWithMil', name: 'Tempo de funcionamento com a luz de injeção (MIL) acesa', short: 'Tempo com MIL', unit: 'min', bytes: 2, decimals: 0, min: 0, max: 65535, category: DISTANCE, decode: (d) => u16(d[0], d[1]) },
  { pid: 0x4E, key: 'timeSinceClear', name: 'Tempo desde a limpeza dos códigos', short: 'Tempo desde limpeza', unit: 'min', bytes: 2, decimals: 0, min: 0, max: 65535, category: DISTANCE, decode: (d) => u16(d[0], d[1]) },

  // --- 0x4F-0x50: scaling constants reported by the ECU ------------------------------------------
  {
    pid: 0x4F,
    key: 'maxReferenceValues',
    name: 'Valores máximos de referência (lambda, sonda e MAP)',
    short: 'λ máximo (ref.)',
    unit: 'λ',
    bytes: 4,
    decimals: 0,
    min: 0,
    max: 255,
    chartable: false,
    category: O2,
    decode: (d) => d[0],
    decodeExtra: (d) => ({ lambdaMax: d[0], o2VoltageMax: d[1], o2CurrentMaxMa: d[2], mapMaxKpa: d[3] * 10 }),
  },
  // B, C, D are reserved.
  { pid: 0x50, key: 'mafMax', name: 'Fluxo máximo do sensor MAF', short: 'MAF máximo', unit: 'g/s', bytes: 4, decimals: 0, min: 0, max: 2550, chartable: false, category: AIR, decode: (d) => d[0] * 10 },

  // --- 0x51-0x5F ----------------------------------------------------------------------------------
  { pid: 0x51, key: 'fuelType', name: 'Tipo de combustível', short: 'Combustível', bytes: 1, type: 'enum', category: FUEL, labels: FUEL_TYPES, decode: (d) => d[0] },
  { pid: 0x52, key: 'ethanolPercent', name: 'Percentual de etanol no combustível', short: 'Etanol', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: FUEL, decode: (d) => percent(d[0]) },
  { pid: 0x53, key: 'evapVaporPressureAbs', name: 'Pressão absoluta de vapor do sistema EVAP', short: 'EVAP absoluta', unit: 'kPa', bytes: 2, decimals: 3, min: 0, max: 327.675, category: EMISSIONS, decode: (d) => u16(d[0], d[1]) / 200 },
  // Signed (two's complement), 1 Pa per bit.
  { pid: 0x54, key: 'evapVaporPressureWide', name: 'Pressão de vapor do sistema EVAP (faixa ampla)', short: 'EVAP (ampla)', unit: 'Pa', bytes: 2, decimals: 0, min: -32768, max: 32767, category: EMISSIONS, decode: (d) => s16(d[0], d[1]) },
  ...[
    [0x55, 'stSecondaryO2TrimB1B3', 'curto', 'STFT', 1, 3],
    [0x56, 'ltSecondaryO2TrimB1B3', 'longo', 'LTFT', 1, 3],
    [0x57, 'stSecondaryO2TrimB2B4', 'curto', 'STFT', 2, 4],
    [0x58, 'ltSecondaryO2TrimB2B4', 'longo', 'LTFT', 2, 4],
  ].map(([pid, key, term, abbr, bankA, bankB]) => ({
    pid,
    key,
    name: `Correção de ${term} prazo da sonda secundária (bancos ${bankA} e ${bankB})`,
    short: `${abbr} sec. B${bankA}`,
    unit: '%',
    bytes: 2,
    decimals: 1,
    min: -25,
    max: 25,
    category: O2,
    decode: (d) => trimPercent(d[0]),
    decodeExtra: (d) => ({ [`bank${bankA}`]: trimPercent(d[0]), [`bank${bankB}`]: trimPercent(d[1]) }),
  })),
  { pid: 0x59, key: 'fuelRailAbsPressure', name: 'Pressão absoluta do tubo distribuidor', short: 'Pressão rail abs.', unit: 'kPa', bytes: 2, decimals: 0, min: 0, max: 250000, category: FUEL, decode: (d) => u16(d[0], d[1]) * 10 },
  { pid: 0x5A, key: 'relativePedal', name: 'Posição relativa do pedal do acelerador', short: 'Pedal rel.', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: AIR, decode: (d) => percent(d[0]) },
  { pid: 0x5B, key: 'hybridBatteryLife', name: 'Vida útil restante da bateria híbrida', short: 'Bateria híbrida', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: ELECTRICAL, decode: (d) => percent(d[0]) },
  { pid: 0x5C, key: 'oilTemp', name: 'Temperatura do óleo do motor', short: 'Temp. óleo', unit: '°C', bytes: 1, decimals: 0, min: -20, max: 150, category: TEMPS, decode: (d) => tempC(d[0]) },
  { pid: 0x5D, key: 'injectionTiming', name: 'Ponto de injeção de combustível', short: 'Ponto de injeção', unit: '°', bytes: 2, decimals: 2, min: -30, max: 60, category: FUEL, decode: (d) => u16(d[0], d[1]) / 128 - 210 },
  { pid: 0x5E, key: 'engineFuelRate', name: 'Vazão de combustível do motor (ECU)', short: 'Vazão comb.', unit: 'L/h', bytes: 2, decimals: 2, min: 0, max: 100, category: FUEL, decode: (d) => u16(d[0], d[1]) / 20 },
  { pid: 0x5F, key: 'emissionRequirements', name: 'Requisitos de emissões do projeto do veículo', short: 'Req. emissões', bytes: 1, type: 'enum', category: EMISSIONS, labels: EMISSION_REQUIREMENTS, decode: (d) => d[0] },

  // --- 0x61-0x67: torque, multi-sensor values ---------------------------------------------------------
  { pid: 0x61, key: 'driverDemandTorque', name: 'Torque solicitado pelo motorista', short: 'Torque solicitado', unit: '%', bytes: 1, decimals: 0, min: -25, max: 100, category: ENGINE, decode: (d) => torquePercent(d[0]) },
  { pid: 0x62, key: 'actualTorque', name: 'Torque real do motor', short: 'Torque real', unit: '%', bytes: 1, decimals: 0, min: -25, max: 100, category: ENGINE, decode: (d) => torquePercent(d[0]) },
  { pid: 0x63, key: 'referenceTorque', name: 'Torque de referência do motor', short: 'Torque ref.', unit: 'N·m', bytes: 2, decimals: 0, min: 0, max: 65535, chartable: false, category: ENGINE, decode: (d) => u16(d[0], d[1]) },
  {
    pid: 0x64,
    key: 'torqueData',
    name: 'Dados de torque percentual do motor (marcha lenta e pontos 1 a 4)',
    short: 'Torque marcha lenta',
    unit: '%',
    bytes: 5,
    decimals: 0,
    min: -125,
    max: 130,
    chartable: false,
    category: ENGINE,
    decode: (d) => torquePercent(d[0]),
    decodeExtra: (d) => ({
      idle: torquePercent(d[0]),
      point1: torquePercent(d[1]),
      point2: torquePercent(d[2]),
      point3: torquePercent(d[3]),
      point4: torquePercent(d[4]),
    }),
  },
  {
    // A0 = sensor A supported, A1 = sensor B supported; 1/32 g/s per bit.
    pid: 0x66,
    key: 'mafSensors',
    name: 'Fluxo de massa de ar (sensores A e B)',
    short: 'MAF A/B',
    unit: 'g/s',
    bytes: 5,
    decimals: 2,
    min: 0,
    max: 250,
    category: AIR,
    decode: (d) => (bit(d[0], 0) ? u16(d[1], d[2]) / 32 : bit(d[0], 1) ? u16(d[3], d[4]) / 32 : null),
    decodeExtra: (d) => ({
      sensorA: bit(d[0], 0) ? u16(d[1], d[2]) / 32 : null,
      sensorB: bit(d[0], 1) ? u16(d[3], d[4]) / 32 : null,
    }),
  },
  {
    // A0 = sensor 1 supported, A1 = sensor 2 supported.
    pid: 0x67,
    key: 'coolantTempSensors',
    name: 'Temperatura do líquido de arrefecimento (sensores 1 e 2)',
    short: 'Arrefecimento 1/2',
    unit: '°C',
    bytes: 3,
    decimals: 0,
    min: -20,
    max: 130,
    category: TEMPS,
    decode: (d) => (bit(d[0], 0) ? tempC(d[1]) : bit(d[0], 1) ? tempC(d[2]) : null),
    decodeExtra: (d) => ({
      sensor1: bit(d[0], 0) ? tempC(d[1]) : null,
      sensor2: bit(d[0], 1) ? tempC(d[2]) : null,
    }),
  },

  // --- 0x8D-0xA6 ----------------------------------------------------------------------------------
  { pid: 0x8D, key: 'throttleG', name: 'Posição da borboleta G', short: 'Borboleta G', unit: '%', bytes: 1, decimals: 1, min: 0, max: 100, category: AIR, decode: (d) => percent(d[0]) },
  { pid: 0x8E, key: 'frictionTorque', name: 'Torque de atrito do motor', short: 'Torque de atrito', unit: '%', bytes: 1, decimals: 0, min: 0, max: 100, category: ENGINE, decode: (d) => torquePercent(d[0]) },
  { pid: 0xA2, key: 'cylinderFuelRate', name: 'Vazão de combustível por cilindro', short: 'Comb. por cilindro', unit: 'mg/curso', bytes: 2, decimals: 2, min: 0, max: 100, category: FUEL, decode: (d) => u16(d[0], d[1]) / 32 },
  {
    // A0 = actual gear supported, A1 = gear ratio supported; B7..B4 = gear (0 = neutral);
    // C,D = gear ratio, 0.001 per bit.
    pid: 0xA4,
    key: 'transmissionGear',
    name: 'Marcha atual da transmissão',
    short: 'Marcha',
    bytes: 4,
    decimals: 0,
    min: 0,
    max: 10,
    category: TRANSMISSION,
    labels: GEAR_LABELS,
    decode: (d) => (bit(d[0], 0) ? d[1] >> 4 : null),
    decodeExtra: (d) => ({
      gear: bit(d[0], 0) ? d[1] >> 4 : null,
      ratio: bit(d[0], 1) ? u16(d[2], d[3]) / 1000 : null,
    }),
  },
  // A0 = supported; B = dosing, 0.5 % per bit. ARLA 32 is the Brazilian name of DEF/AdBlue.
  { pid: 0xA5, key: 'commandedDefDosing', name: 'Dosagem de ARLA 32 comandada', short: 'ARLA 32', unit: '%', bytes: 4, decimals: 1, min: 0, max: 100, category: EMISSIONS, decode: (d) => (bit(d[0], 0) ? d[1] / 2 : null) },
  { pid: 0xA6, key: 'odometer', name: 'Hodômetro', short: 'Hodômetro', unit: 'km', bytes: 4, decimals: 1, min: 0, max: 429496729.5, category: DISTANCE, decode: (d) => u32(d[0], d[1], d[2], d[3]) / 10 },

  // --- Pseudo PIDs (computed by the app) --------------------------------------------------------------
  { pid: PSEUDO.ADAPTER_VOLTAGE, key: 'adapterVoltage', name: 'Tensão da bateria (adaptador)', short: 'Bateria', unit: 'V', bytes: 0, decimals: 1, min: 8, max: 16, category: ELECTRICAL, pseudo: true },
  { pid: PSEUDO.FUEL_RATE_LH, key: 'fuelRateLh', name: 'Consumo instantâneo', short: 'Consumo', unit: 'L/h', bytes: 0, decimals: 2, min: 0, max: 30, category: FUEL, pseudo: true },
  { pid: PSEUDO.ECONOMY_KML, key: 'economyKmL', name: 'Economia', short: 'Economia', unit: 'km/L', bytes: 0, decimals: 1, min: 0, max: 30, category: FUEL, pseudo: true },
  { pid: PSEUDO.TRIP_DISTANCE_KM, key: 'tripDistanceKm', name: 'Distância da viagem', short: 'Viagem', unit: 'km', bytes: 0, decimals: 1, min: 0, max: 1000, category: DISTANCE, pseudo: true },
];

// ---------------------------------------------------------------------------
// Safe wrappers
// ---------------------------------------------------------------------------

/**
 * Validates and copies the first `count` bytes of `data`.
 * @param {unknown} data
 * @param {number} count
 * @returns {number[]|null} null when `data` is not array-like, too short or holds a non-byte value.
 */
function readBytes(data, count) {
  if (data == null || typeof data !== 'object' || typeof data.length !== 'number') return null;
  if (data.length < count) return null;
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const v = data[i];
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    out[i] = v;
  }
  return out;
}

const alwaysNull = () => null;

function makeSafeDecoder(raw, bytes) {
  if (bytes <= 0 || typeof raw !== 'function') return alwaysNull;
  return (data) => {
    const d = readBytes(data, bytes);
    if (d === null) return null;
    try {
      const v = raw(d);
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  };
}

function makeSafeExtraDecoder(raw, bytes) {
  return (data) => {
    const d = readBytes(data, bytes);
    if (d === null) return null;
    try {
      const v = raw(d);
      return v !== null && typeof v === 'object' ? v : null;
    } catch {
      return null;
    }
  };
}

/** Builds the frozen public definition from a spec. */
function buildDef(spec) {
  const type = spec.type ?? 'number';
  const bytes = spec.bytes ?? 0;
  const def = {
    pid: spec.pid,
    key: spec.key,
    name: spec.name,
    short: spec.short,
    unit: spec.unit ?? '',
    bytes,
    decode: makeSafeDecoder(spec.decode, bytes),
    decimals: spec.decimals ?? 0,
    type,
    chartable: spec.chartable ?? type === 'number',
    category: spec.category,
  };
  if (typeof spec.decodeExtra === 'function' && bytes > 0) def.decodeExtra = makeSafeExtraDecoder(spec.decodeExtra, bytes);
  if (spec.min !== undefined) def.min = spec.min;
  if (spec.max !== undefined) def.max = spec.max;
  if (spec.labels) def.labels = spec.labels;
  if (typeof spec.format === 'function') def.format = spec.format;
  if (spec.pseudo) def.pseudo = true;
  return Object.freeze(def);
}

function buildTable(specs) {
  const table = {};
  for (const spec of specs) {
    // Static table: a duplicate is a programming error and must surface in the tests.
    if (hasOwn(table, spec.pid)) throw new Error(`PID duplicado na tabela: 0x${spec.pid.toString(16)}`);
    table[spec.pid] = buildDef(spec);
  }
  return Object.freeze(table);
}

/**
 * All known PID definitions, keyed by PID number: every standardized Mode 01 PID listed in the
 * architecture contract (plus 0x02, 0x64, 0x66, 0x67, 0x8D, 0xA2, 0xA5), the support bitmaps
 * 0x00/0x20/.../0xC0 and the pseudo PIDs of `PSEUDO`. Frozen.
 * @type {Readonly<Record<number, PidDef>>}
 */
export const PIDS = buildTable(SPECS);

// ---------------------------------------------------------------------------
// Public functions
// ---------------------------------------------------------------------------

function getDef(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid)) return undefined;
  return hasOwn(PIDS, pid) ? PIDS[pid] : undefined;
}

/**
 * Decodes the primary value of a PID.
 * @param {number} pid   PID number (e.g. 0x0C).
 * @param {ArrayLike<number>} data  Data bytes after mode and PID (e.g. [0x1A, 0xF8]).
 * @returns {number|null} Value in the unit of `PIDS[pid].unit`; raw code for enum/bitfield PIDs;
 *   null for unknown PIDs, pseudo PIDs, "not available" encodings and malformed data. Never throws.
 */
export function decodePid(pid, data) {
  const def = getDef(pid);
  return def ? def.decode(data) : null;
}

/**
 * Decodes every value of a multi-value, enum or bitfield PID (`PIDS[pid].decodeExtra`).
 * @param {number} pid
 * @param {ArrayLike<number>} data  Data bytes after mode and PID.
 * @returns {Object|null} e.g. `{ voltage, fuelTrim }` for 0x14, `{ mil, dtcCount, ignition, monitors }`
 *   for 0x01; null when the PID has no extra decoder or the data is malformed. Never throws.
 */
export function decodePidExtra(pid, data) {
  const def = getDef(pid);
  return def && def.decodeExtra ? def.decodeExtra(data) : null;
}

/**
 * Lists the PIDs flagged in a 4-byte "PIDs supported" bitmap (PIDs 0x00, 0x20, 0x40...).
 * Bit 7 of A = base+1, ..., bit 0 of D = base+0x20 (meaning the next bitmap is supported).
 * Missing or invalid bytes count as zero; bytes after the 4th are ignored.
 * @param {number} base  Bitmap PID (0x00, 0x20, ...).
 * @param {ArrayLike<number>} data  The 4 data bytes.
 * @returns {number[]} Supported PIDs in ascending order.
 */
export function bitmapToPids(base, data) {
  const out = [];
  if (typeof base !== 'number' || !Number.isInteger(base) || base < 0) return out;
  if (data == null || typeof data !== 'object' || typeof data.length !== 'number') return out;
  const n = Math.min(4, data.length);
  for (let i = 0; i < n; i++) {
    const byte = data[i];
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) continue;
    for (let b = 0; b < 8; b++) {
      if (byte & (0x80 >> b)) out.push(base + i * 8 + b + 1);
    }
  }
  return out;
}

// --- Number formatting ------------------------------------------------------------------------

const formatterCache = new Map();

function numberFormatter(minDecimals, maxDecimals) {
  const cacheKey = `${minDecimals}:${maxDecimals}`;
  if (!formatterCache.has(cacheKey)) {
    let nf = null;
    try {
      nf = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: minDecimals, maximumFractionDigits: maxDecimals });
    } catch {
      nf = null; // Intl unavailable: manual fallback below.
    }
    formatterCache.set(cacheKey, nf);
  }
  return formatterCache.get(cacheKey);
}

/** Manual pt-BR formatting used only when Intl is missing. */
function fallbackFormat(value, decimals) {
  const fixed = Math.abs(value).toFixed(decimals);
  const [intPart, fracPart] = fixed.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const sign = value < 0 && Number(fixed) !== 0 ? '-' : '';
  return sign + grouped + (fracPart ? `,${fracPart}` : '');
}

/**
 * pt-BR number with exactly `decimals` decimals (or 0..2 when `decimals` is null),
 * never printing a negative zero ("-0,0").
 */
function formatNumber(value, decimals) {
  const fixedDigits = Number.isInteger(decimals) ? Math.min(Math.max(decimals, 0), 20) : null;
  const shownDigits = fixedDigits ?? 2;
  let v = value;
  if (Math.abs(v) < 0.5 * 10 ** -shownDigits) v = 0; // rounds to zero: drop the sign
  const nf = numberFormatter(fixedDigits ?? 0, shownDigits);
  return nf ? nf.format(v) : fallbackFormat(v, shownDigits);
}

function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Formats a decoded value for display in pt-BR.
 *  - null / undefined / NaN / non-numeric -> '—' (em dash);
 *  - coded values (enum labels, gear 'N'...) -> their pt-BR label; unknown enum codes -> 'Código N';
 *  - bitmaps -> 8 hex digits, sensor bitfields -> 'B1S1, B1S2', PID 0x41 -> 'x/y completos';
 *  - numbers -> Intl.NumberFormat('pt-BR') with the PID's `decimals` (decimal comma, '.' grouping:
 *    1726 -> '1.726', 14.09 -> '14,09'); unknown PIDs use up to 2 decimals.
 * The unit is NOT included unless `options.withUnit` is true.
 * @param {number} pid
 * @param {number|null|undefined} value
 * @param {{ withUnit?: boolean }} [options]
 * @returns {string}
 */
export function formatValue(pid, value, options = {}) {
  const v = toFiniteNumber(value);
  if (v === null) return EM_DASH;
  const def = getDef(pid);
  if (!def) return formatNumber(v, null);

  let text = null;
  let numeric = false;
  if (def.labels && Number.isInteger(v) && hasOwn(def.labels, v)) {
    text = def.labels[v];
  }
  if (text === null && def.format) {
    try {
      const t = def.format(v);
      if (typeof t === 'string' && t !== '') text = t;
    } catch {
      text = null;
    }
  }
  if (text === null) {
    if (def.type === 'enum' && Number.isInteger(v)) {
      text = `Código ${v}`;
    } else {
      text = formatNumber(v, def.decimals);
      numeric = true;
    }
  }
  if (numeric && options && options.withUnit && def.unit) {
    text += def.unit === '°' ? def.unit : ` ${def.unit}`;
  }
  return text;
}
