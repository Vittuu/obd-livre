// Tests for js/obd/dtc.js (owner A1). Run: node --test tests/dtc.test.js
//
// dtc.js imports the dictionary js/obd/dtc-db.js (owner A2) statically, so it can only be loaded
// once that file exists. When it is missing, every test here is reported as skipped with the reason.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DB_PATH = fileURLToPath(new URL('../js/obd/dtc-db.js', import.meta.url));
const HAS_DB = existsSync(DB_PATH);

let dtc = null;
let DTC_DB = null;
let loadError = null;
if (HAS_DB) {
  try {
    dtc = await import('../js/obd/dtc.js');
    ({ DTC_DB } = await import('../js/obd/dtc-db.js'));
  } catch (err) {
    loadError = err;
  }
}

const MISSING_DB_REASON =
  'js/obd/dtc-db.js (dono: A2) ainda não existe; js/obd/dtc.js o importa estaticamente, então os testes de dtc.js foram pulados';
const SKIP = !HAS_DB ? MISSING_DB_REASON : loadError ? 'falha ao importar dtc.js/dtc-db.js (veja o teste de importação)' : false;

const MANUFACTURER_TEXT = 'Código específico do fabricante – consulte a montadora';
const GENERIC_TEXT = 'Código genérico sem descrição no dicionário';
const INVALID_TEXT = 'Código de falha inválido';
const DTC_RE = /^[PCBU][0-3][0-9A-F]{3}$/;

/** Dictionary lookup that works for a plain object or a Map. */
function dbGet(code) {
  if (!DTC_DB) return undefined;
  if (DTC_DB instanceof Map) return DTC_DB.get(code);
  return Object.prototype.hasOwnProperty.call(DTC_DB, code) ? DTC_DB[code] : undefined;
}
const inDb = (code) => typeof dbGet(code) === 'string' && dbGet(code).trim() !== '';
const dbKeys = () => (DTC_DB instanceof Map ? [...DTC_DB.keys()] : Object.keys(DTC_DB ?? {}));

// ---------------------------------------------------------------------------

test('importação de dtc.js e dtc-db.js', { skip: HAS_DB ? false : MISSING_DB_REASON }, () => {
  if (loadError) throw loadError;
  for (const fn of ['decodeDtcBytes', 'describeDtc', 'dtcFamily', 'normalizeDtc']) {
    assert.equal(typeof dtc[fn], 'function', fn);
  }
  assert.ok(DTC_DB !== null && typeof DTC_DB === 'object', 'DTC_DB exportado');
});

describe('decodeDtcBytes', { skip: SKIP }, () => {
  const vectors = [
    [0x01, 0x33, 'P0133'],
    [0x04, 0x20, 'P0420'],
    [0xC1, 0x23, 'U0123'],
    [0x41, 0x23, 'C0123'],
    [0x81, 0x23, 'B0123'],
    [0x00, 0x00, 'P0000'],
    [0x03, 0x00, 'P0300'],
    [0x1F, 0xFF, 'P1FFF'],
    [0x2A, 0x00, 'P2A00'],
    [0x34, 0x01, 'P3401'],
    [0x0A, 0x0F, 'P0A0F'],
    [0x91, 0x00, 'B1100'],
    [0x5D, 0xE0, 'C1DE0'],
    [0xFF, 0xFF, 'U3FFF'],
  ];
  for (const [b1, b2, code] of vectors) {
    const hex = `${b1.toString(16).padStart(2, '0')} ${b2.toString(16).padStart(2, '0')}`.toUpperCase();
    test(`${hex} -> ${code}`, () => assert.equal(dtc.decodeDtcBytes(b1, b2), code));
  }

  test('entrada inválida não lança exceção', () => {
    assert.equal(dtc.decodeDtcBytes(undefined, null), 'P0000');
    assert.equal(dtc.decodeDtcBytes(NaN, Infinity), 'P0000');
    assert.equal(dtc.decodeDtcBytes('01', '33'), 'P0000', 'strings não são bytes');
    assert.equal(dtc.decodeDtcBytes(0x101, 0x133), 'P0133', 'mascarado para 1 byte');
    assert.equal(dtc.decodeDtcBytes(1.9, 0x33), 'P0133', 'truncado');
  });

  test('os 65 536 pares geram códigos válidos e distintos', () => {
    const seen = new Set();
    let invalid = 0;
    for (let b1 = 0; b1 < 256; b1++) {
      for (let b2 = 0; b2 < 256; b2++) {
        const code = dtc.decodeDtcBytes(b1, b2);
        if (!DTC_RE.test(code)) invalid++;
        seen.add(code);
      }
    }
    assert.equal(invalid, 0);
    assert.equal(seen.size, 65536);
  });
});

describe('normalizeDtc e dtcFamily', { skip: SKIP }, () => {
  test('normaliza caixa, espaços e NUL', () => {
    assert.equal(dtc.normalizeDtc(' p0133 '), 'P0133');
    assert.equal(dtc.normalizeDtc('P0133\u0000'), 'P0133');
    assert.equal(dtc.normalizeDtc('p 04 20'), 'P0420');
    assert.equal(dtc.normalizeDtc('u0a1f'), 'U0A1F');
  });

  test('rejeita formatos inválidos', () => {
    for (const bad of ['P4133', 'X0133', 'P013', 'P01333', 'P01G3', '', '   ', null, undefined, 0x0133, {}, []]) {
      assert.equal(dtc.normalizeDtc(bad), null, String(bad));
    }
  });

  test('famílias', () => {
    assert.equal(dtc.dtcFamily('P0133'), 'Motor e transmissão');
    assert.equal(dtc.dtcFamily('C0035'), 'Chassi');
    assert.equal(dtc.dtcFamily('B0001'), 'Carroceria');
    assert.equal(dtc.dtcFamily('U0100'), 'Rede de comunicação');
    assert.equal(dtc.dtcFamily(' u0100 '), 'Rede de comunicação');
    assert.equal(dtc.dtcFamily('P1234'), 'Motor e transmissão');
    for (const bad of ['', 'Z0000', 'P', null, undefined, 42]) assert.equal(dtc.dtcFamily(bad), 'Desconhecido');
  });
});

describe('describeDtc', { skip: SKIP }, () => {
  test('formato do resultado', () => {
    const d = dtc.describeDtc('P0133');
    assert.deepEqual(Object.keys(d).sort(), ['code', 'description', 'family', 'generic', 'severityHint', 'system']);
    assert.equal(d.code, 'P0133');
    assert.equal(typeof d.description, 'string');
    assert.ok(d.description.length > 0);
    assert.equal(d.family, 'Motor e transmissão');
    assert.equal(d.generic, true);
    if (inDb('P0133')) assert.equal(d.description, dbGet('P0133').trim());
  });

  test('normaliza o código de entrada', () => {
    const d = dtc.describeDtc('  p0420 ');
    assert.equal(d.code, 'P0420');
    assert.deepEqual(d, dtc.describeDtc('P0420'));
  });

  test('descrições vêm do dicionário para todas as entradas', () => {
    let checked = 0;
    for (const key of dbKeys()) {
      if (!DTC_RE.test(key) || !inDb(key)) continue;
      const d = dtc.describeDtc(key);
      assert.equal(d.code, key);
      assert.equal(d.description, dbGet(key).trim(), key);
      assert.ok(d.system.length > 0, `${key}: system`);
      assert.ok(['alta', 'media', 'baixa', null].includes(d.severityHint), `${key}: severityHint`);
      checked++;
    }
    assert.ok(checked > 0, 'o dicionário deveria ter ao menos uma entrada válida');
  });

  test('código genérico desconhecido', () => {
    const candidates = ['P0FFF', 'P2FFF', 'P3FFF', 'U3FFF', 'B3FFF', 'C3FFF', 'U0FFF', 'B0FFF', 'C0FFF'];
    const unknown = candidates.filter((c) => !inDb(c));
    assert.ok(unknown.length > 0);
    for (const code of unknown) {
      const d = dtc.describeDtc(code);
      assert.equal(d.description, GENERIC_TEXT, code);
      assert.equal(d.generic, true, code);
    }
  });

  test('faixas específicas do fabricante', () => {
    const manufacturer = ['P1FFF', 'P1234', 'P3000', 'P30FF', 'P33FF', 'U1FFF', 'U2FFF', 'B1FFF', 'B2FFF', 'C1FFF', 'C2FFF'];
    for (const code of manufacturer) {
      const d = dtc.describeDtc(code);
      assert.equal(d.generic, false, code);
      if (!inDb(code)) assert.equal(d.description, MANUFACTURER_TEXT, code);
      assert.equal(d.severityHint, null, `${code}: sem severidade para código de fabricante`);
    }
    for (const code of ['P3400', 'P34FF', 'P3500', 'P2000', 'P0000', 'U0000', 'U3000', 'B0000', 'B3000', 'C0000', 'C3000']) {
      assert.equal(dtc.describeDtc(code).generic, true, code);
    }
  });

  test('entrada inválida não lança exceção', () => {
    for (const bad of ['', 'P4133', 'XYZ', 'P01', null, undefined, 123, {}, [], { toString() { throw new Error('x'); } }]) {
      const d = dtc.describeDtc(bad);
      assert.equal(d.description, INVALID_TEXT);
      assert.equal(d.generic, false);
      assert.equal(d.severityHint, null);
      assert.equal(d.system, 'Desconhecido');
      assert.equal(typeof d.code, 'string');
    }
    assert.equal(dtc.describeDtc(' p4133 ').code, 'P4133');
  });

  test('subsistemas (SAE J2012)', () => {
    const expected = {
      P0001: 'Medição de ar e combustível e controle auxiliar de emissões',
      P0101: 'Medição de ar e combustível',
      P0201: 'Medição de ar e combustível (circuito dos injetores)',
      P0301: 'Sistema de ignição e falhas de combustão',
      P0420: 'Controles auxiliares de emissões',
      P0500: 'Controle de velocidade, marcha lenta e entradas auxiliares',
      P0606: 'Módulo de controle e circuitos de saída',
      P0700: 'Transmissão',
      P0A80: 'Propulsão híbrida/elétrica',
      P2135: 'Medição de ar e combustível e controle auxiliar de emissões',
      P2300: 'Sistema de ignição',
      P2A00: 'Medição de ar e combustível e controle auxiliar de emissões',
      P3400: 'Desativação de cilindros',
      P1234: 'Motor e transmissão',
      U0001: 'Barramento de comunicação (camada elétrica)',
      U0100: 'Perda de comunicação com módulo',
      U0300: 'Incompatibilidade de software entre módulos',
      U0401: 'Dados inválidos recebidos de módulo',
      U1000: 'Rede de comunicação',
      C0035: 'Chassi',
      B0001: 'Carroceria',
    };
    for (const [code, system] of Object.entries(expected)) assert.equal(dtc.describeDtc(code).system, system, code);
  });
});

describe('describeDtc: severidade (heurística)', { skip: SKIP }, () => {
  const sev = (code) => dtc.describeDtc(code).severityHint;

  test('alta: falhas de combustão, catalisador, óleo, superaquecimento, módulo interno', () => {
    const alta = [
      'P0300', 'P0301', 'P0304', 'P0312', 'P0316',
      'P0420', 'P0430', 'P0421',
      'P0520', 'P0524',
      'P0217', 'P0218', 'P0298', 'P0234',
      'P0601', 'P0603', 'P0606', 'P060B', 'P061C', 'P062F',
      'P2101', 'P2106', 'P2112', 'P2560', 'P0093',
      'B0001', 'B0010', 'B0020', // airbag / restraint system
    ];
    for (const code of alta) assert.equal(sev(code), 'alta', code);
  });

  test('media: circuitos de sensores e atuadores, rede', () => {
    const media = [
      'P0100', 'P0101', 'P0113', 'P0117', 'P0122', 'P0130', 'P0133', 'P0136', 'P0171', 'P0201',
      'P0315', 'P0325', 'P0335', 'P0340', 'P0351', 'P0401', 'P0411', 'P0480', 'P0500', 'P0505',
      'P0562', 'P0600', 'P0700', 'P0741', 'P2135', 'P2195', 'P2300', 'P3400', 'U0001', 'U0100', 'U0401',
    ];
    for (const code of media) assert.equal(sev(code), 'media', code);
  });

  test('baixa: EVAP, nível de combustível, termostato, A/C, piloto automático', () => {
    const baixa = ['P0442', 'P0455', 'P0456', 'P0457', 'P0440', 'P0461', 'P0128', 'P0532', 'P0571', 'P0645', 'P0650', 'P2401', 'P2422'];
    for (const code of baixa) assert.equal(sev(code), 'baixa', code);
  });

  test('null: fabricante, P0000 e faixas sem regra', () => {
    for (const code of ['P1234', 'P1000', 'P3000', 'U1000', 'U2100', 'B1000', 'B2000', 'C1234', 'C2000', 'P0000', 'U0000']) {
      assert.equal(sev(code), null, code);
    }
  });

  test('sensor/circuito fora das faixas explícitas vira media (pelo texto do dicionário)', () => {
    // C0 codes and B codes above the restraint range (B01xx-B03xx) have no explicit rule.
    for (const key of dbKeys()) {
      if (!/^(C0|B0[1-3])/.test(key) || !inDb(key)) continue;
      if (/\b(circuito|sensor|sonda)\b/i.test(dbGet(key))) assert.equal(sev(key), 'media', key);
    }
  });
});
