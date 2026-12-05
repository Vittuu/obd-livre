// Tests for js/obd/pids.js (owner A1). Run: node --test tests/pids.test.js
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PIDS,
  PSEUDO,
  CATEGORIES,
  DEFAULT_DASHBOARD,
  OBD_STANDARDS,
  FUEL_TYPES,
  decodePid,
  decodePidExtra,
  formatValue,
  bitmapToPids,
} from '../js/obd/pids.js';

const EM_DASH = '—';

/** '0C 1A F8' -> [0x0C, 0x1A, 0xF8] */
const hexBytes = (s) => s.trim().split(/\s+/).map((h) => parseInt(h, 16));

/** Decodes a "PID data..." line, e.g. '0C 1A F8'. */
function decodeLine(line) {
  const [pid, ...data] = hexBytes(line);
  return decodePid(pid, data);
}

function assertClose(actual, expected, eps = 1e-9, label = '') {
  assert.equal(typeof actual, 'number', `${label} esperado número, recebido ${actual}`);
  assert.ok(Math.abs(actual - expected) <= eps, `${label} ${actual} != ${expected} (±${eps})`);
}

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Deterministic PRNG (mulberry32) for the fuzz tests. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** PIDs the architecture contract (section 4.6) requires, besides the bitmaps. */
const CONTRACT_PIDS = [
  0x01, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F, 0x10, 0x11, 0x12, 0x13,
  ...range(0x14, 0x1B), 0x1C, 0x1D, 0x1E, 0x1F, 0x21, 0x22, 0x23, ...range(0x24, 0x2B), 0x2C, 0x2D, 0x2E,
  0x2F, 0x30, 0x31, 0x32, 0x33, ...range(0x34, 0x3B), ...range(0x3C, 0x3F), ...range(0x41, 0x54),
  ...range(0x55, 0x58), 0x59, 0x5A, 0x5B, 0x5C, 0x5D, 0x5E, 0x5F, 0x61, 0x62, 0x63, 0x8E, 0xA4, 0xA6,
];
const BITMAP_PIDS = [0x00, 0x20, 0x40, 0x60, 0x80, 0xA0, 0xC0];
const TYPES = new Set(['number', 'enum', 'bitfield']);
const ALL_DEFS = Object.values(PIDS);

// ---------------------------------------------------------------------------

describe('decodificação: vetores de referência', () => {
  const vectors = [
    ['0C 1A F8', 1726],
    ['05 7B', 83],
    ['0D 32', 50],
    ['10 01 F4', 5],
    ['42 37 0A', 14.09],
    ['11 FF', 100],
    ['06 80', 0],
    ['0E 80', 0],
  ];
  for (const [line, expected] of vectors) {
    test(`${line} -> ${expected}`, () => {
      assertClose(decodeLine(line), expected, 1e-9, line);
    });
  }

  test('2F 80 -> ~50,2 %', () => {
    assertClose(decodeLine('2F 80'), 50.196, 0.001);
    assert.equal(formatValue(0x2F, decodeLine('2F 80')), '50,2');
  });

  test('formatação dos vetores em pt-BR', () => {
    assert.equal(formatValue(0x0C, decodeLine('0C 1A F8')), '1.726');
    assert.equal(formatValue(0x05, decodeLine('05 7B')), '83');
    assert.equal(formatValue(0x10, decodeLine('10 01 F4')), '5,00');
    assert.equal(formatValue(0x42, decodeLine('42 37 0A')), '14,09');
    assert.equal(formatValue(0x11, decodeLine('11 FF')), '100,0');
    assert.equal(formatValue(0x06, decodeLine('06 80')), '0,0');
    assert.equal(formatValue(0x0E, decodeLine('0E 80')), '0,0');
  });
});

describe('decodificação: fórmulas SAE J1979', () => {
  const cases = [
    // [line, expected, eps]
    ['04 00', 0], ['04 FF', 100], ['04 80', 50.196, 0.001],
    ['05 00', -40], ['05 FF', 215],
    ['06 00', -100], ['06 FF', 99.21875], ['07 90', 12.5], ['08 70', -12.5], ['09 80', 0],
    ['0A FF', 765], ['0A 64', 300],
    ['0B 1E', 30],
    ['0C 00 00', 0], ['0C FF FF', 16383.75], ['0C 0B B8', 750],
    ['0D FF', 255],
    ['0E 00', -64], ['0E FF', 63.5], ['0E 99', 12.5],
    ['0F 41', 25],
    ['10 FF FF', 655.35, 1e-9],
    ['1F 01 00', 256],
    ['21 00 0A', 10],
    ['22 00 64', 7.9, 1e-9],
    ['23 01 F4', 5000],
    ['2C FF', 100], ['2D 80', 0], ['2D 00', -100], ['2E 00', 0],
    ['30 05', 5],
    ['31 04 D2', 1234],
    ['32 FF FF', -0.25], ['32 7F FF', 8191.75], ['32 80 00', -8192], ['32 00 04', 1],
    ['33 5D', 93],
    ['3C 13 88', 460, 1e-9], ['3D 00 00', -40], ['3E 01 90', 0], ['3F FF FF', 6513.5, 1e-9],
    ['42 00 00', 0], ['42 FF FF', 65.535, 1e-12],
    ['43 00 FF', 100], ['43 01 FE', 200], ['43 FF FF', 25700],
    ['44 80 00', 1], ['44 00 00', 0], ['44 FF FF', 1.999969482421875],
    ['45 FF', 100], ['46 41', 25],
    ['47 FF', 100], ['48 00', 0], ['49 FF', 100], ['4A 33', 20], ['4B 66', 40], ['4C FF', 100],
    ['4D 00 3C', 60], ['4E 01 00', 256],
    ['50 19 00 00 00', 250],
    ['52 FF', 100], ['52 00', 0],
    ['53 4F 2C', 101.34, 1e-9],
    ['54 FF 38', -200], ['54 00 C8', 200], ['54 80 00', -32768], ['54 7F FF', 32767],
    ['59 01 F4', 5000],
    ['5A FF', 100], ['5B FF', 100],
    ['5C 82', 90],
    ['5D 69 00', 0], ['5D 00 00', -210],
    ['5E 00 14', 1], ['5E 00 1E', 1.5],
    ['61 7D', 0], ['61 FF', 130], ['61 00', -125], ['62 96', 25],
    ['63 01 2C', 300],
    ['8D FF', 100], ['8E 8C', 15],
    ['A2 00 40', 2],
    ['A6 00 01 E2 40', 12345.6, 1e-9], ['A6 FF FF FF FF', 429496729.5, 1e-6],
  ];
  for (const [line, expected, eps = 1e-12] of cases) {
    test(`${line} -> ${expected}`, () => assertClose(decodeLine(line), expected, eps, line));
  }
});

describe('PIDs com vários valores (decodeExtra)', () => {
  test('sondas 0x14-0x1B: tensão primária, correção no extra, 0xFF = não usada', () => {
    for (const pid of range(0x14, 0x1B)) {
      assertClose(decodePid(pid, [0x5A, 0x80]), 0.45, 1e-12);
      assert.deepEqual(decodePidExtra(pid, [0x5A, 0x80]), { voltage: 0.45, fuelTrim: 0 });
      // Trim byte 0xFF = sensor not used for trim: the voltage is still valid.
      assertClose(decodePid(pid, [0x5A, 0xFF]), 0.45, 1e-12);
      assert.deepEqual(decodePidExtra(pid, [0x5A, 0xFF]), { voltage: 0.45, fuelTrim: null });
    }
    assertClose(decodePid(0x14, [0xFF, 0x00]), 1.275, 1e-12);
    assert.equal(decodePidExtra(0x14, [0x5A, 0x00]).fuelTrim, -100);
  });

  test('sondas 0x24-0x2B: lambda + tensão', () => {
    for (const pid of range(0x24, 0x2B)) {
      assert.equal(decodePid(pid, [0x80, 0x00, 0x80, 0x00]), 1);
      assert.deepEqual(decodePidExtra(pid, [0x80, 0x00, 0x80, 0x00]), { lambda: 1, voltage: 4 });
    }
    assert.deepEqual(decodePidExtra(0x24, [0x00, 0x00, 0xFF, 0xFF]), { lambda: 0, voltage: 7.9998779296875 });
  });

  test('sondas 0x34-0x3B: lambda + corrente', () => {
    for (const pid of range(0x34, 0x3B)) {
      assert.equal(decodePid(pid, [0x80, 0x00, 0x80, 0x00]), 1);
      assert.deepEqual(decodePidExtra(pid, [0x80, 0x00, 0x80, 0x00]), { lambda: 1, currentMa: 0 });
    }
    assert.equal(decodePidExtra(0x34, [0x7F, 0xFF, 0x7F, 0x00]).currentMa, -1);
    assert.equal(decodePidExtra(0x34, [0x7F, 0xFF, 0x00, 0x00]).currentMa, -128);
  });

  test('correções da sonda secundária 0x55-0x58', () => {
    assert.equal(decodePid(0x55, [0x80, 0x90]), 0);
    assert.deepEqual(decodePidExtra(0x55, [0x80, 0x90]), { bank1: 0, bank3: 12.5 });
    assert.deepEqual(decodePidExtra(0x56, [0x90, 0x80]), { bank1: 12.5, bank3: 0 });
    assert.deepEqual(decodePidExtra(0x57, [0x70, 0x80]), { bank2: -12.5, bank4: 0 });
    assert.deepEqual(decodePidExtra(0x58, [0x80, 0x70]), { bank2: 0, bank4: -12.5 });
  });

  test('0x64 dados de torque', () => {
    assert.equal(decodePid(0x64, [125, 135, 150, 200, 255]), 0);
    assert.deepEqual(decodePidExtra(0x64, [125, 135, 150, 200, 255]),
      { idle: 0, point1: 10, point2: 25, point3: 75, point4: 130 });
  });

  test('0x4F valores máximos e 0x50 MAF máximo', () => {
    assert.equal(decodePid(0x4F, [2, 1, 50, 25]), 2);
    assert.deepEqual(decodePidExtra(0x4F, [2, 1, 50, 25]), { lambdaMax: 2, o2VoltageMax: 1, o2CurrentMaxMa: 50, mapMaxKpa: 250 });
    assert.equal(PIDS[0x4F].chartable, false);
    assert.equal(PIDS[0x50].chartable, false);
  });

  test('0x66 MAF A/B respeita os bits de suporte', () => {
    assert.equal(decodePid(0x66, [0x01, 0x00, 0xA0, 0x00, 0x00]), 5);
    assert.deepEqual(decodePidExtra(0x66, [0x01, 0x00, 0xA0, 0x00, 0x00]), { sensorA: 5, sensorB: null });
    assert.equal(decodePid(0x66, [0x02, 0x00, 0xA0, 0x01, 0x40]), 10);
    assert.deepEqual(decodePidExtra(0x66, [0x03, 0x00, 0xA0, 0x01, 0x40]), { sensorA: 5, sensorB: 10 });
    assert.equal(decodePid(0x66, [0x00, 0x01, 0x02, 0x03, 0x04]), null);
  });

  test('0x67 temperatura do arrefecimento (sensores 1 e 2)', () => {
    assert.equal(decodePid(0x67, [0x03, 0x7B, 0x7C]), 83);
    assert.deepEqual(decodePidExtra(0x67, [0x03, 0x7B, 0x7C]), { sensor1: 83, sensor2: 84 });
    assert.equal(decodePid(0x67, [0x02, 0x7B, 0x7C]), 84);
    assert.equal(decodePid(0x67, [0x00, 0x7B, 0x7C]), null);
  });

  test('0xA4 marcha atual e relação', () => {
    assert.equal(decodePid(0xA4, [0x03, 0x30, 0x0B, 0xB8]), 3);
    assert.deepEqual(decodePidExtra(0xA4, [0x03, 0x30, 0x0B, 0xB8]), { gear: 3, ratio: 3 });
    assert.equal(decodePid(0xA4, [0x02, 0x30, 0x0B, 0xB8]), null);
    assert.deepEqual(decodePidExtra(0xA4, [0x02, 0x30, 0x0B, 0xB8]), { gear: null, ratio: 3 });
    assert.equal(decodePid(0xA4, [0x01, 0x01, 0x00, 0x00]), 0);
    assert.equal(formatValue(0xA4, 0), 'N');
    assert.equal(formatValue(0xA4, 4), '4');
  });

  test('0xA5 dosagem de ARLA 32', () => {
    assert.equal(decodePid(0xA5, [0x01, 0xC8, 0x00, 0x00]), 100);
    assert.equal(decodePid(0xA5, [0x00, 0xC8, 0x00, 0x00]), null);
  });

  test('0x03 status do sistema de combustível', () => {
    assert.equal(decodePid(0x03, [0x02, 0x00]), 2);
    assert.deepEqual(decodePidExtra(0x03, [0x02, 0x00]), {
      system1: 2, system1Label: 'Malha fechada – usando a sonda lambda', system2: null, system2Label: null,
    });
    const both = decodePidExtra(0x03, [0x01, 0x04]);
    assert.equal(both.system2, 4);
    assert.match(both.system1Label, /^Malha aberta/);
    assert.match(both.system2Label, /desacelera/);
    assert.equal(formatValue(0x03, 2), 'Malha fechada – usando a sonda lambda');
    assert.equal(formatValue(0x03, 8), 'Malha aberta – falha no sistema');
    assert.equal(formatValue(0x03, 3), 'Código 3');
  });
});

describe('PIDs de status (enum / bitfield)', () => {
  test('0x01: nº de DTCs, MIL, ignição e monitores', () => {
    assert.equal(decodePid(0x01, [0x83, 0x07, 0x65, 0x00]), 3);
    const st = decodePidExtra(0x01, [0x83, 0x07, 0x65, 0x00]);
    assert.equal(st.mil, true);
    assert.equal(st.dtcCount, 3);
    assert.equal(st.ignition, 'spark');
    assert.equal(st.monitors.length, 11);
    const byKey = Object.fromEntries(st.monitors.map((m) => [m.key, m]));
    for (const key of ['misfire', 'fuelSystem', 'components', 'catalyst', 'evapSystem', 'o2Sensor', 'o2Heater']) {
      assert.equal(byKey[key].available, true, key);
      assert.equal(byKey[key].complete, true, key);
    }
    for (const key of ['heatedCatalyst', 'secondaryAir', 'particulateFilter', 'egrVvt']) {
      assert.equal(byKey[key].available, false, key);
      assert.equal(byKey[key].complete, false, key);
    }
    for (const m of st.monitors) assert.ok(typeof m.name === 'string' && m.name.length > 0);
    assert.equal(formatValue(0x01, 3), '3');
  });

  test('0x01: monitores incompletos e MIL apagada', () => {
    const st = decodePidExtra(0x01, [0x00, 0x77, 0x65, 0x65]);
    assert.equal(st.mil, false);
    assert.equal(st.dtcCount, 0);
    const available = st.monitors.filter((m) => m.available);
    assert.equal(available.length, 7);
    assert.ok(available.every((m) => m.complete === false));
  });

  test('0x01: ignição por compressão (diesel) usa os monitores próprios', () => {
    const st = decodePidExtra(0x01, [0x00, 0x0F, 0xFF, 0x00]);
    assert.equal(st.ignition, 'compression');
    assert.deepEqual(st.monitors.map((m) => m.key), [
      'misfire', 'fuelSystem', 'components',
      'nmhcCatalyst', 'noxScr', 'boostPressure', 'exhaustGasSensor', 'particulateFilter', 'egrVvt',
    ]);
  });

  test('0x41: palavra bruta, monitores e resumo', () => {
    assert.equal(decodePid(0x41, [0x00, 0x07, 0x65, 0x21]), 0x00076521);
    const st = decodePidExtra(0x41, [0x00, 0x07, 0x65, 0x21]);
    assert.equal(st.ignition, 'spark');
    assert.equal(st.monitors.find((m) => m.key === 'catalyst').complete, false);
    assert.equal(st.monitors.find((m) => m.key === 'evapSystem').complete, true);
    assert.equal(formatValue(0x41, decodePid(0x41, [0x00, 0x07, 0x65, 0x21])), '5/7 completos');
    assert.equal(formatValue(0x41, 0), 'Nenhum monitor');
  });

  test('0x13 / 0x1D: sondas presentes', () => {
    assert.equal(decodePid(0x13, [0x03]), 3);
    assert.deepEqual(decodePidExtra(0x13, [0x03]), { count: 2, sensors: ['B1S1', 'B1S2'] });
    assert.equal(formatValue(0x13, 0x03), 'B1S1, B1S2');
    assert.equal(formatValue(0x13, 0x11), 'B1S1, B2S1');
    assert.equal(formatValue(0x13, 0), 'Nenhuma');
    assert.equal(formatValue(0x1D, 0x11), 'B1S1, B3S1');
    assert.deepEqual(decodePidExtra(0x1D, [0x81]), { count: 2, sensors: ['B1S1', 'B4S2'] });
  });

  test('0x1C: norma OBD, incluindo as brasileiras', () => {
    assert.equal(decodePid(0x1C, [0x1D]), 29);
    assert.equal(formatValue(0x1C, 29), 'OBDBr-2');
    assert.equal(formatValue(0x1C, 28), 'OBDBr-1');
    assert.equal(OBD_STANDARDS[28], 'OBDBr-1');
    assert.equal(OBD_STANDARDS[29], 'OBDBr-2');
    assert.match(OBD_STANDARDS[30], /KOBD/);
    assert.match(OBD_STANDARDS[31], /IOBD I\b/);
    assert.match(OBD_STANDARDS[32], /IOBD II/);
    assert.match(OBD_STANDARDS[33], /HD EOBD-IV/);
    assert.match(OBD_STANDARDS[6], /EOBD/);
    assert.equal(formatValue(0x1C, 200), 'Código 200');
  });

  test('0x51: tipo de combustível', () => {
    for (const code of range(0, 23)) assert.ok(typeof FUEL_TYPES[code] === 'string' && FUEL_TYPES[code].length > 0, `código ${code}`);
    assert.equal(FUEL_TYPES[1], 'Gasolina');
    assert.equal(FUEL_TYPES[3], 'Etanol');
    assert.equal(FUEL_TYPES[4], 'Diesel');
    assert.equal(FUEL_TYPES[6], 'GNV');
    assert.equal(formatValue(0x51, decodePid(0x51, [0x01])), 'Gasolina');
    assert.match(formatValue(0x51, 13), /GNV/);
  });

  test('0x12, 0x1E, 0x5F: rótulos', () => {
    assert.equal(formatValue(0x12, decodePid(0x12, [0x01])), 'Antes do catalisador');
    assert.equal(formatValue(0x12, 2), 'Depois do catalisador');
    assert.equal(decodePid(0x1E, [0x01]), 1);
    assert.equal(decodePid(0x1E, [0xFE]), 0, 'bits reservados ignorados');
    assert.equal(formatValue(0x1E, 1), 'Ativa');
    assert.equal(formatValue(0x1E, 0), 'Inativa');
    assert.match(formatValue(0x5F, 0x0E), /EURO IV/);
  });

  test('0x02: DTC do freeze frame', () => {
    assert.equal(decodePid(0x02, [0x01, 0x33]), 0x0133);
    assert.equal(formatValue(0x02, 0x0133), 'P0133');
    assert.equal(formatValue(0x02, decodePid(0x02, [0xC1, 0x23])), 'U0123');
    assert.equal(formatValue(0x02, 0), 'Nenhum');
    assert.deepEqual(decodePidExtra(0x02, [0x04, 0x20]), { code: 'P0420' });
    assert.deepEqual(decodePidExtra(0x02, [0x00, 0x00]), { code: null });
  });

  test('bitmaps 0x00/0x20/...: palavra de 32 bits sem sinal', () => {
    for (const pid of BITMAP_PIDS) {
      const def = PIDS[pid];
      assert.equal(def.type, 'bitfield');
      assert.equal(def.chartable, false);
      assert.equal(def.bytes, 4);
    }
    assert.equal(decodePid(0x00, [0xBE, 0x3F, 0xA8, 0x13]), 0xBE3FA813);
    assert.equal(decodePid(0x20, [0x80, 0x00, 0x00, 0x01]), 0x80000001);
    assert.ok(decodePid(0x40, [0xFF, 0xFF, 0xFF, 0xFF]) > 0);
    assert.equal(formatValue(0x00, 0xBE3FA813), 'BE3FA813');
    assert.equal(formatValue(0x20, 1), '00000001');
    assert.deepEqual(decodePidExtra(0x20, [0x80, 0x00, 0x00, 0x01]), { pids: [0x21, 0x40] });
  });
});

describe('bitmapToPids', () => {
  test('vetor de referência (PIDs 01-20)', () => {
    assert.deepEqual(bitmapToPids(0x00, [0xBE, 0x3F, 0xA8, 0x13]),
      [0x01, 0x03, 0x04, 0x05, 0x06, 0x07, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F, 0x10, 0x11, 0x13, 0x15, 0x1C, 0x1F, 0x20]);
  });

  test('bases superiores e extremos', () => {
    assert.deepEqual(bitmapToPids(0x20, [0x80, 0x00, 0x00, 0x01]), [0x21, 0x40]);
    assert.deepEqual(bitmapToPids(0x40, [0xFF, 0xFF, 0xFF, 0xFF]), range(0x41, 0x60));
    assert.deepEqual(bitmapToPids(0xA0, [0x00, 0x00, 0x00, 0x00]), []);
  });

  test('entrada malformada não quebra', () => {
    for (const bad of [null, undefined, 'BE3FA813', 42, {}, []]) assert.deepEqual(bitmapToPids(0x00, bad), []);
    for (const base of [-1, 1.5, '0', null, NaN]) assert.deepEqual(bitmapToPids(base, [0xFF, 0, 0, 0]), []);
    assert.deepEqual(bitmapToPids(0x00, [0x80]), [0x01], 'dados curtos: usa o que existe');
    assert.deepEqual(bitmapToPids(0x00, [256, -1, 1.5, 0x80]), [0x19], 'bytes inválidos contam como zero');
    assert.deepEqual(bitmapToPids(0x00, [0, 0, 0, 0, 0xFF]), [], 'bytes extras ignorados');
    assert.deepEqual(bitmapToPids(0x00, Uint8Array.of(0x80, 0, 0, 0x01)), [0x01, 0x20]);
  });
});

describe('robustez', () => {
  test('PIDs desconhecidos ou inválidos -> null', () => {
    for (const pid of [0x69, 0xFF, 0x9999, -1, 1.5, '0C', null, undefined, NaN]) {
      assert.equal(decodePid(pid, [0x1A, 0xF8]), null, String(pid));
      assert.equal(decodePidExtra(pid, [0x1A, 0xF8]), null, String(pid));
    }
  });

  test('dados malformados -> null, nunca exceção', () => {
    const bad = [undefined, null, 'AB', '1AF8', 42, {}, [], [0x1A], [0x1A, 256], [0x1A, -1], [0x1A, 1.5], [0x1A, NaN], ['1A', 'F8']];
    for (const data of bad) {
      assert.equal(decodePid(0x0C, data), null, JSON.stringify(data));
      assert.equal(decodePidExtra(0x14, data), null, JSON.stringify(data));
    }
  });

  test('aceita Uint8Array e ignora bytes extras (padding)', () => {
    assert.equal(decodePid(0x0C, Uint8Array.of(0x1A, 0xF8)), 1726);
    assert.equal(decodePid(0x0C, [0x1A, 0xF8, 0xAA, 0xAA, 0xAA]), 1726);
  });

  test('PIDs sem decodeExtra -> null', () => {
    assert.equal(decodePidExtra(0x0C, [0x1A, 0xF8]), null);
    assert.equal(PIDS[0x0C].decodeExtra, undefined);
  });

  test('fuzz: decode/decodeExtra/formatValue nunca lançam exceção', () => {
    const rnd = mulberry32(0xC0FFEE);
    const randomByte = () => Math.floor(rnd() * 256);
    for (const def of ALL_DEFS) {
      for (let i = 0; i < 300; i++) {
        const len = i < 250 ? def.bytes : Math.floor(rnd() * 9);
        const data = Array.from({ length: len }, randomByte);
        const v = def.decode(data);
        assert.ok(v === null || (typeof v === 'number' && Number.isFinite(v)), `${def.key} -> ${v}`);
        if (v !== null && def.type !== 'number') assert.ok(Number.isInteger(v), `${def.key}: código inteiro`);
        if (def.decodeExtra) {
          const extra = def.decodeExtra(data);
          assert.ok(extra === null || typeof extra === 'object', `${def.key} extra`);
          if (len >= def.bytes) assert.notEqual(extra, null, `${def.key}: extra com dados completos`);
        }
        const text = formatValue(def.pid, v);
        assert.ok(typeof text === 'string' && text.length > 0, `${def.key}: texto`);
        if (v === null) assert.equal(text, EM_DASH);
      }
    }
  });
});

describe('formatValue', () => {
  test('vírgula decimal e separador de milhar pt-BR', () => {
    assert.equal(formatValue(0x42, 14.09), '14,09');
    assert.equal(formatValue(0x0C, 1726), '1.726');
    assert.equal(formatValue(0x10, 5), '5,00');
    assert.equal(formatValue(0x2F, 50.196), '50,2');
    assert.equal(formatValue(0x14, 0.455), '0,455');
    assert.equal(formatValue(0xA6, 123456.7), '123.456,7');
    assert.equal(formatValue(0x06, -0.78125), '-0,8');
    assert.equal(formatValue(0x0E, 12.5), '12,5');
  });

  test('nunca mostra zero negativo', () => {
    assert.equal(formatValue(0x06, -0.04), '0,0');
    assert.equal(formatValue(0x0C, -0.3), '0');
    assert.equal(formatValue(0x05, -0), '0');
  });

  test('null, undefined e não números -> travessão', () => {
    for (const v of [null, undefined, NaN, Infinity, -Infinity, 'abc', '', {}, [], true]) {
      assert.equal(formatValue(0x0C, v), EM_DASH, String(v));
    }
    assert.equal(formatValue(0x9999, null), EM_DASH);
    assert.equal(formatValue(PSEUDO.ADAPTER_VOLTAGE, undefined), EM_DASH);
  });

  test('string numérica é aceita; PID desconhecido usa até 2 casas', () => {
    assert.equal(formatValue(0x42, '14.09'), '14,09');
    assert.equal(formatValue(0x9999, 3.14159), '3,14');
    assert.equal(formatValue(0x9999, 2), '2');
    assert.equal(formatValue(undefined, 1234.5), '1.234,5');
  });

  test('opção withUnit', () => {
    assert.equal(formatValue(0x42, 14.09, { withUnit: true }), '14,09 V');
    assert.equal(formatValue(0x05, 83, { withUnit: true }), '83 °C');
    assert.equal(formatValue(0x0E, 12.5, { withUnit: true }), '12,5°');
    assert.equal(formatValue(0x1C, 29, { withUnit: true }), 'OBDBr-2');
    assert.equal(formatValue(0x42, null, { withUnit: true }), EM_DASH);
    assert.equal(formatValue(0x42, 14.09, null), '14,09');
  });

  test('pseudo PIDs', () => {
    assert.equal(formatValue(PSEUDO.ADAPTER_VOLTAGE, 12.6), '12,6');
    assert.equal(formatValue(PSEUDO.FUEL_RATE_LH, 1.234), '1,23');
    assert.equal(formatValue(PSEUDO.ECONOMY_KML, 12.345), '12,3');
    assert.equal(formatValue(PSEUDO.TRIP_DISTANCE_KM, 0.05), '0,1');
  });
});

describe('tabela PIDS: consistência', () => {
  test('contém todos os PIDs do contrato e os bitmaps', () => {
    for (const pid of [...CONTRACT_PIDS, ...BITMAP_PIDS]) {
      assert.ok(PIDS[pid], `PID 0x${pid.toString(16).toUpperCase()} ausente`);
    }
  });

  test('cada definição tem campos consistentes', () => {
    const keys = new Set();
    for (const [id, def] of Object.entries(PIDS)) {
      const tag = `PID 0x${Number(id).toString(16).toUpperCase()} (${def.key})`;
      assert.equal(def.pid, Number(id), `${tag}: pid igual à chave`);
      assert.ok(Object.isFrozen(def), `${tag}: congelado`);

      assert.match(def.key, /^[a-z][A-Za-z0-9]*$/, `${tag}: key camelCase`);
      assert.ok(!keys.has(def.key), `${tag}: key duplicada`);
      keys.add(def.key);

      for (const field of ['name', 'short']) {
        assert.equal(typeof def[field], 'string', `${tag}: ${field}`);
        assert.ok(def[field].length > 0 && def[field] === def[field].trim(), `${tag}: ${field} vazio ou com espaços`);
        assert.ok(!/\s{2,}/.test(def[field]), `${tag}: ${field} com espaços duplos`);
      }
      assert.ok(def.short.length <= 20, `${tag}: short muito longo (${def.short})`);
      assert.ok(def.name.length <= 90, `${tag}: name muito longo`);
      assert.equal(typeof def.unit, 'string', `${tag}: unit`);

      assert.ok(Number.isInteger(def.bytes), `${tag}: bytes inteiro`);
      if (def.pid >= 0x1000) {
        assert.equal(def.bytes, 0, `${tag}: pseudo PID com bytes 0`);
        assert.equal(def.pseudo, true, `${tag}: pseudo`);
      } else {
        assert.ok(def.pid <= 0xFF, `${tag}: PID de 1 byte`);
        assert.ok(def.bytes >= 1 && def.bytes <= 7, `${tag}: bytes 1..7`);
        assert.equal(def.pseudo, undefined, `${tag}: não é pseudo`);
      }

      assert.equal(typeof def.decode, 'function', `${tag}: decode`);
      assert.ok(def.decodeExtra === undefined || typeof def.decodeExtra === 'function', `${tag}: decodeExtra`);
      assert.ok(Number.isInteger(def.decimals) && def.decimals >= 0 && def.decimals <= 4, `${tag}: decimals`);
      assert.ok(TYPES.has(def.type), `${tag}: type`);
      assert.equal(typeof def.chartable, 'boolean', `${tag}: chartable`);
      assert.ok(CATEGORIES.includes(def.category), `${tag}: categoria ${def.category}`);
      assert.ok(def.format === undefined || typeof def.format === 'function', `${tag}: format`);

      if (def.labels !== undefined) {
        assert.ok(Object.isFrozen(def.labels), `${tag}: labels congelado`);
        const entries = Object.entries(def.labels);
        assert.ok(entries.length > 0, `${tag}: labels vazio`);
        for (const [code, text] of entries) {
          assert.ok(Number.isInteger(Number(code)), `${tag}: código de rótulo inteiro`);
          assert.ok(typeof text === 'string' && text.length > 0, `${tag}: rótulo ${code}`);
        }
      }

      if (def.type === 'number') {
        assert.ok(Number.isFinite(def.min) && Number.isFinite(def.max), `${tag}: min/max numéricos`);
        assert.ok(def.min < def.max, `${tag}: min < max`);
      } else {
        assert.equal(def.chartable, false, `${tag}: enum/bitfield não é gráfico`);
        assert.equal(def.unit, '', `${tag}: enum/bitfield sem unidade`);
        assert.equal(def.decimals, 0, `${tag}: enum/bitfield sem casas decimais`);
        assert.equal(def.min, undefined, `${tag}: enum/bitfield sem min`);
        assert.equal(def.max, undefined, `${tag}: enum/bitfield sem max`);
        assert.ok(def.labels || def.format || def.decodeExtra, `${tag}: precisa de rótulos, formatador ou extra`);
      }

      // Zero bytes are a valid encoding for every PID whose value is not gated by support bits.
      if (def.bytes > 0) {
        const zero = def.decode(new Array(def.bytes).fill(0));
        const gated = [0x66, 0x67, 0xA4, 0xA5].includes(def.pid);
        if (gated) assert.equal(zero, null, `${tag}: sem bits de suporte -> null`);
        else assert.ok(typeof zero === 'number' && Number.isFinite(zero), `${tag}: decode de zeros`);
        assert.equal(def.decode(new Array(def.bytes - 1).fill(0)), null, `${tag}: dados curtos -> null`);
      } else {
        assert.equal(def.decode([1, 2, 3, 4]), null, `${tag}: pseudo decode -> null`);
      }
    }
  });

  test('tabela e entradas imutáveis', () => {
    assert.ok(Object.isFrozen(PIDS));
    assert.ok(Object.isFrozen(PSEUDO));
    assert.ok(Object.isFrozen(OBD_STANDARDS));
    assert.ok(Object.isFrozen(FUEL_TYPES));
    assert.throws(() => { PIDS[0x0C].name = 'x'; }, TypeError);
  });

  test('todas as categorias são usadas', () => {
    for (const cat of CATEGORIES) {
      assert.ok(ALL_DEFS.some((d) => d.category === cat), `categoria sem PIDs: ${cat}`);
    }
  });

  test('nomes em pt-BR com acentuação', () => {
    assert.equal(PIDS[0x05].name, 'Temperatura do líquido de arrefecimento');
    assert.equal(PIDS[0x0C].name, 'Rotação do motor');
    assert.equal(PIDS[0x0D].name, 'Velocidade do veículo');
    assert.equal(PIDS[0x0C].unit, 'rpm');
    assert.equal(PIDS[0x05].unit, '°C');
    assert.equal(PIDS[0x0D].unit, 'km/h');
    assert.equal(PIDS[0x10].unit, 'g/s');
    assert.equal(PIDS[0x42].unit, 'V');
  });
});

describe('constantes exportadas', () => {
  test('CATEGORIES na ordem de exibição', () => {
    assert.deepEqual(CATEGORIES, [
      'Motor', 'Admissão de ar', 'Combustível', 'Sondas lambda', 'Emissões', 'Elétrica',
      'Temperaturas', 'Status e diagnóstico', 'Distâncias e tempos', 'Transmissão',
    ]);
  });

  test('DEFAULT_DASHBOARD', () => {
    assert.deepEqual(DEFAULT_DASHBOARD, [0x0C, 0x0D, 0x05, 0x04, 0x11, 0x0B, 0x10, 0x0F, 0x0E, 0x06, 0x07, 0x42, 0x2F]);
    for (const pid of DEFAULT_DASHBOARD) {
      assert.equal(PIDS[pid].type, 'number');
      assert.equal(PIDS[pid].chartable, true);
    }
  });

  test('PSEUDO e suas definições', () => {
    assert.deepEqual({ ...PSEUDO }, { ADAPTER_VOLTAGE: 0x1001, FUEL_RATE_LH: 0x2001, ECONOMY_KML: 0x2002, TRIP_DISTANCE_KM: 0x2003 });
    const expected = {
      [PSEUDO.ADAPTER_VOLTAGE]: ['Tensão da bateria (adaptador)', 'V', 'Elétrica'],
      [PSEUDO.FUEL_RATE_LH]: ['Consumo instantâneo', 'L/h', 'Combustível'],
      [PSEUDO.ECONOMY_KML]: ['Economia', 'km/L', 'Combustível'],
      [PSEUDO.TRIP_DISTANCE_KM]: ['Distância da viagem', 'km', 'Distâncias e tempos'],
    };
    for (const [pid, [name, unit, category]] of Object.entries(expected)) {
      const def = PIDS[pid];
      assert.equal(def.name, name);
      assert.equal(def.unit, unit);
      assert.equal(def.category, category);
      assert.equal(def.bytes, 0);
      assert.equal(def.type, 'number');
      assert.equal(def.chartable, true);
      assert.equal(def.decode([0x01, 0x02]), null);
      assert.equal(decodePid(Number(pid), [0x01, 0x02]), null);
    }
  });
});
