/**
 * @file Diagnostic trouble code (DTC) helpers for OBD Livre: bytes -> text, pt-BR descriptions,
 * system/family names and a severity heuristic. Code structure per SAE J2012 / ISO 15031-6.
 *
 * Pure module (no DOM / navigator access). Descriptions come from `dtc-db.js` (owner A2).
 *
 * DTC text format: letter (P/C/B/U) + digit 0-3 + three hex digits, e.g. 'P0133', 'U0100', 'P2A00'.
 * Manufacturer-controlled ranges: P1xxx, P30xx-P33xx, B1xxx/B2xxx, C1xxx/C2xxx, U1xxx/U2xxx;
 * everything else is ISO/SAE controlled ("generic").
 */
import { DTC_DB } from './dtc-db.js';

/**
 * Result of `describeDtc`.
 * @typedef {Object} DtcInfo
 * @property {string} code          Normalized code ('P0133'); for invalid input, the trimmed uppercase input.
 * @property {string} description   pt-BR description (dictionary text or a generic fallback).
 * @property {string} system        pt-BR subsystem (e.g. 'Sistema de ignição e falhas de combustão');
 *                                  the family name when no finer group is defined.
 * @property {string} family        pt-BR family (same as `dtcFamily(code)`).
 * @property {boolean} generic      true for ISO/SAE (generic) codes, false for manufacturer codes and invalid input.
 * @property {'alta'|'media'|'baixa'|null} severityHint  Heuristic urgency; null when unknown.
 */

/**
 * pt-BR family names by DTC letter.
 * @type {Readonly<{P: string, C: string, B: string, U: string}>}
 */
export const DTC_FAMILIES = Object.freeze({
  P: 'Motor e transmissão',
  C: 'Chassi',
  B: 'Carroceria',
  U: 'Rede de comunicação',
});

const UNKNOWN = 'Desconhecido';
const TEXT_MANUFACTURER = 'Código específico do fabricante – consulte a montadora';
const TEXT_GENERIC_UNKNOWN = 'Código genérico sem descrição no dicionário';
const TEXT_INVALID = 'Código de falha inválido';

const HEX = '0123456789ABCDEF';
const LETTERS = 'PCBU';
const DTC_PATTERN = /^[PCBU][0-3][0-9A-F]{3}$/;

/** The dictionary, tolerating an unexpected export shape (plain object or Map). */
const DB = DTC_DB !== null && typeof DTC_DB === 'object' ? DTC_DB : {};

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** Masks a number to one byte; anything that is not a finite number counts as 0. */
function toByte(x) {
  return typeof x === 'number' && Number.isFinite(x) ? Math.trunc(x) & 0xFF : 0;
}

/** String(x) that never throws (objects with a throwing toString, etc.). */
function safeString(x) {
  try {
    return String(x);
  } catch {
    return '';
  }
}

/**
 * Converts the two DTC bytes of a Mode 03/07/0A (or freeze frame) response into text.
 * Bits 7-6 of b1: 00 P, 01 C, 10 B, 11 U; bits 5-4: first digit (0-3); bits 3-0: second digit (hex);
 * b2: last two hex digits. `01 33` -> 'P0133', `C1 23` -> 'U0123', `00 00` -> 'P0000' (empty slot).
 * Never throws: values are masked to a byte and non-numbers count as 0.
 * @param {number} b1
 * @param {number} b2
 * @returns {string}
 */
export function decodeDtcBytes(b1, b2) {
  const a = toByte(b1);
  const b = toByte(b2);
  return LETTERS[a >> 6] + ((a >> 4) & 0x03) + HEX[a & 0x0F] + HEX[b >> 4] + HEX[b & 0x0F];
}

/**
 * Normalizes a DTC string: removes spaces and NUL bytes, uppercases, validates the format.
 * @param {unknown} code  e.g. ' p0133 '
 * @returns {string|null} 'P0133', or null when it is not a valid DTC.
 */
export function normalizeDtc(code) {
  if (typeof code !== 'string') return null;
  const c = code.replace(/[\s\u0000]+/g, '').toUpperCase();
  return DTC_PATTERN.test(c) ? c : null;
}

/**
 * Family of a DTC by its letter.
 * @param {string} code  e.g. 'P0133' (case and surrounding spaces are ignored).
 * @returns {string} 'Motor e transmissão', 'Chassi', 'Carroceria', 'Rede de comunicação',
 *   or 'Desconhecido' for invalid input.
 */
export function dtcFamily(code) {
  const c = normalizeDtc(code);
  return c ? DTC_FAMILIES[c[0]] : UNKNOWN;
}

/** True for manufacturer-controlled ranges (expects a normalized code). */
function isManufacturerCode(c) {
  if (c[0] === 'P') return c[1] === '1' || (c[1] === '3' && c[2] <= '3');
  return c[1] === '1' || c[1] === '2';
}

// ---------------------------------------------------------------------------
// Subsystems (SAE J2012 groups by the third character)
// ---------------------------------------------------------------------------

const SYS_AIR_FUEL_AUX = 'Medição de ar e combustível e controle auxiliar de emissões';
const SYS_AIR_FUEL = 'Medição de ar e combustível';
const SYS_INJECTORS = 'Medição de ar e combustível (circuito dos injetores)';
const SYS_IGNITION_MISFIRE = 'Sistema de ignição e falhas de combustão';
const SYS_IGNITION = 'Sistema de ignição';
const SYS_AUX_EMISSIONS = 'Controles auxiliares de emissões';
const SYS_SPEED_IDLE = 'Controle de velocidade, marcha lenta e entradas auxiliares';
const SYS_AUX_INPUTS = 'Entradas auxiliares';
const SYS_COMPUTER = 'Módulo de controle e circuitos de saída';
const SYS_TRANSMISSION = 'Transmissão';
const SYS_HYBRID = 'Propulsão híbrida/elétrica';
const SYS_CYLINDER_DEACTIVATION = 'Desativação de cilindros';
const SYS_LOST_COMMUNICATION = 'Perda de comunicação com módulo';

/** P0xxx groups. */
const P0_SYSTEMS = Object.freeze({
  0: SYS_AIR_FUEL_AUX,
  1: SYS_AIR_FUEL,
  2: SYS_INJECTORS,
  3: SYS_IGNITION_MISFIRE,
  4: SYS_AUX_EMISSIONS,
  5: SYS_SPEED_IDLE,
  6: SYS_COMPUTER,
  7: SYS_TRANSMISSION,
  8: SYS_TRANSMISSION,
  9: SYS_TRANSMISSION,
  A: SYS_HYBRID,
  B: SYS_HYBRID,
  C: SYS_HYBRID,
});

/** P2xxx groups. */
const P2_SYSTEMS = Object.freeze({
  0: SYS_AIR_FUEL_AUX,
  1: SYS_AIR_FUEL_AUX,
  2: SYS_AIR_FUEL_AUX,
  3: SYS_IGNITION,
  4: SYS_AUX_EMISSIONS,
  5: SYS_AUX_INPUTS,
  6: SYS_COMPUTER,
  7: SYS_TRANSMISSION,
  8: SYS_TRANSMISSION,
  9: SYS_AIR_FUEL_AUX,
  A: SYS_AIR_FUEL_AUX,
});

/** U0xxx groups. */
const U0_SYSTEMS = Object.freeze({
  0: 'Barramento de comunicação (camada elétrica)',
  1: SYS_LOST_COMMUNICATION,
  2: SYS_LOST_COMMUNICATION,
  3: 'Incompatibilidade de software entre módulos',
  4: 'Dados inválidos recebidos de módulo',
});

/** Subsystem of a normalized code; falls back to the family. */
function dtcSystem(c) {
  const family = DTC_FAMILIES[c[0]];
  if (c[0] === 'P') {
    if (c[1] === '0') return hasOwn(P0_SYSTEMS, c[2]) ? P0_SYSTEMS[c[2]] : family;
    if (c[1] === '2') return hasOwn(P2_SYSTEMS, c[2]) ? P2_SYSTEMS[c[2]] : family;
    if (c[1] === '3' && c[2] === '4') return SYS_CYLINDER_DEACTIVATION;
    return family;
  }
  if (c[0] === 'U' && c[1] === '0') return hasOwn(U0_SYSTEMS, c[2]) ? U0_SYSTEMS[c[2]] : family;
  return family;
}

// ---------------------------------------------------------------------------
// Severity heuristic
// ---------------------------------------------------------------------------

/**
 * Ordered rules [letter, first, last, severity]: the first match wins. Ranges are inclusive and
 * compared on the four characters after the letter read as a hex number (P2A00 -> 0x2A00).
 * Only generic ranges are listed, so manufacturer codes never match.
 *  - alta: risk of engine/catalyst damage, a limp-home mode or a safety system out of service
 *    (misfire, catalyst, oil pressure, overheating, internal control module faults, electronic
 *    throttle control, low coolant, airbag/restraint system).
 *  - baixa: EVAP leaks/valves, fuel level sender, thermostat, A/C, cruise control, warning lamps.
 *  - media: other generic powertrain sensor/actuator circuits and network faults.
 */
const SEVERITY_RULES = [
  ['P', 0x0093, 0x0093, 'alta'], // fuel system large leak detected
  ['P', 0x0217, 0x0219, 'alta'], // engine coolant / transmission fluid over temperature, engine overspeed
  ['P', 0x0234, 0x0234, 'alta'], // turbo/supercharger overboost
  ['P', 0x0298, 0x0298, 'alta'], // engine oil over temperature
  ['P', 0x0300, 0x0314, 'alta'], // misfire: random/multiple, cylinders 1-12, low fuel, single cylinder
  ['P', 0x0316, 0x0316, 'alta'], // misfire on startup
  ['P', 0x0420, 0x0424, 'alta'], // catalyst efficiency/temperature, bank 1
  ['P', 0x0430, 0x0434, 'alta'], // catalyst efficiency/temperature, bank 2
  ['P', 0x0520, 0x0524, 'alta'], // engine oil pressure sensor/switch, oil pressure too low
  ['P', 0x0601, 0x0607, 'alta'], // internal control module (memory, KAM, RAM, ROM, processor, performance)
  ['P', 0x060A, 0x060F, 'alta'], // internal control module monitoring
  ['P', 0x061A, 0x061F, 'alta'], // internal control module torque/RPM/air mass/brake/throttle performance
  ['P', 0x062B, 0x062C, 'alta'], // internal control module injector control / vehicle speed performance
  ['P', 0x062F, 0x062F, 'alta'], // internal control module EEPROM error
  ['P', 0x2100, 0x2108, 'alta'], // throttle actuator control motor/system/module (limp-home)
  ['P', 0x2110, 0x2112, 'alta'], // throttle actuator forced limited RPM, stuck open/closed
  ['P', 0x2118, 0x2119, 'alta'], // throttle actuator motor current, throttle body range/performance
  ['P', 0x2560, 0x2560, 'alta'], // engine coolant level low
  ['B', 0x0001, 0x00FF, 'alta'], // restraint system (airbag deployment loops, seat belt pretensioners)

  ['P', 0x0128, 0x0128, 'baixa'], // thermostat: coolant below regulating temperature
  ['P', 0x0440, 0x0469, 'baixa'], // EVAP leaks/valves/pressure sensor, fuel level sensor, purge flow sensor
  ['P', 0x0496, 0x0499, 'baixa'], // EVAP purge flow, vent valve control
  ['P', 0x0530, 0x0534, 'baixa'], // A/C refrigerant pressure
  ['P', 0x0564, 0x0580, 'baixa'], // cruise control inputs, brake switch
  ['P', 0x0645, 0x0650, 'baixa'], // A/C clutch relay, immobilizer/speed control/MIL lamp circuits
  ['P', 0x2400, 0x2422, 'baixa'], // EVAP leak detection pump, fuel cap sensor, vent/switching valves

  ['P', 0x0001, 0x0999, 'media'], // remaining generic P0 sensor/actuator faults
  ['P', 0x2000, 0x2FFF, 'media'], // generic P2 codes
  ['P', 0x3400, 0x34FF, 'media'], // cylinder deactivation
  ['U', 0x0001, 0x04FF, 'media'], // network: bus, lost communication, software, invalid data
];

/** Words that mark a sensor/circuit fault in a pt-BR dictionary description. */
const SENSOR_CIRCUIT_WORDS = /\b(circuito|sensor|sonda)\b/i;

/**
 * Severity hint of a normalized code. `knownDescription` (dictionary text or null) lets generic
 * codes outside the explicit ranges (C0, B0, P0A...) be recognized as sensor/circuit faults.
 */
function severityOf(c, knownDescription) {
  const letter = c[0];
  const n = parseInt(c.slice(1), 16);
  for (const [ruleLetter, first, last, severity] of SEVERITY_RULES) {
    if (ruleLetter === letter && n >= first && n <= last) return severity;
  }
  if (knownDescription && !isManufacturerCode(c) && SENSOR_CIRCUIT_WORDS.test(knownDescription)) return 'media';
  return null;
}

/** Dictionary text of a normalized code, or null. */
function lookupDescription(c) {
  let text;
  try {
    text = DB instanceof Map ? DB.get(c) : hasOwn(DB, c) ? DB[c] : undefined;
  } catch {
    text = undefined;
  }
  return typeof text === 'string' && text.trim() !== '' ? text.trim() : null;
}

/**
 * Describes a DTC in pt-BR.
 *  - description: dictionary text (`DTC_DB`); unknown codes get
 *    'Código específico do fabricante – consulte a montadora' (manufacturer ranges) or
 *    'Código genérico sem descrição no dicionário' (generic ranges);
 *  - system: SAE J2012 subsystem when defined, else the family;
 *  - severityHint: heuristic ('alta' | 'media' | 'baixa' | null).
 * Invalid input never throws: it returns description 'Código de falha inválido', generic false,
 * severityHint null.
 * @param {string} code  e.g. 'P0133' (case and spaces are ignored).
 * @returns {DtcInfo}
 */
export function describeDtc(code) {
  const c = normalizeDtc(code);
  if (c === null) {
    return {
      code: code == null ? '' : safeString(code).trim().toUpperCase(),
      description: TEXT_INVALID,
      system: UNKNOWN,
      family: UNKNOWN,
      generic: false,
      severityHint: null,
    };
  }
  const known = lookupDescription(c);
  const generic = !isManufacturerCode(c);
  return {
    code: c,
    description: known ?? (generic ? TEXT_GENERIC_UNKNOWN : TEXT_MANUFACTURER),
    system: dtcSystem(c),
    family: DTC_FAMILIES[c[0]],
    generic,
    severityHint: severityOf(c, known),
  };
}
