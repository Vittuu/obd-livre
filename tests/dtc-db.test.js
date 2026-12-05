// Tests for the generic DTC dictionary (js/obd/dtc-db.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { DTC_DB, DTC_DB_VERSION } from '../js/obd/dtc-db.js';

const KEY_RE = /^[PCBU][0-3][0-9A-F]{3}$/;
const HARD_MAX_LEN = 120;   // absolute limit for UI layouts
const CONTRACT_MAX_LEN = 90; // docs/ARCHITECTURE.md §4.7

const SOURCE = readFileSync(new URL('../js/obd/dtc-db.js', import.meta.url), 'utf8');
const ENTRIES = Object.entries(DTC_DB);
const KEYS = Object.keys(DTC_DB);

/**
 * Extracts every property key written inside the `DTC_DB = Object.freeze({ ... })`
 * literal, in source order. Duplicated keys silently collapse at runtime, so the
 * source text is the only place where they can be detected.
 * @returns {string[]}
 */
function sourceKeys() {
  const start = SOURCE.indexOf('export const DTC_DB = Object.freeze({');
  assert.notEqual(start, -1, 'DTC_DB literal not found in the source');
  const end = SOURCE.indexOf('\n});', start);
  assert.notEqual(end, -1, 'end of the DTC_DB literal not found');
  const body = SOURCE.slice(start, end)
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  return [...body.matchAll(/^\s*(['"]?)([^'":\s]+)\1\s*:/gm)].map((m) => m[2]);
}

describe('DTC_DB_VERSION', () => {
  test('is the expected revision tag', () => {
    assert.equal(DTC_DB_VERSION, '2026-12');
  });
});

describe('DTC_DB structure', () => {
  test('is a frozen plain object', () => {
    assert.equal(typeof DTC_DB, 'object');
    assert.notEqual(DTC_DB, null);
    assert.equal(Object.getPrototypeOf(DTC_DB), Object.prototype);
    assert.ok(Object.isFrozen(DTC_DB));
    assert.throws(() => { DTC_DB.P0001 = 'x'; }, TypeError);
    assert.throws(() => { DTC_DB.P9999 = 'x'; }, TypeError);
    assert.equal(DTC_DB.P9999, undefined);
  });

  test('has at least 600 entries (contract target)', () => {
    assert.ok(KEYS.length >= 600, `only ${KEYS.length} entries`);
  });

  test('covers every required range', () => {
    const count = (re) => KEYS.filter((k) => re.test(k)).length;
    assert.ok(count(/^P0/) >= 600, 'P0xxx coverage');
    assert.ok(count(/^P2/) >= 100, 'P2xxx coverage');
    assert.ok(count(/^U0/) >= 100, 'U0xxx coverage');
    assert.ok(count(/^P03(0\d|1[0-2])$/) === 13, 'P0300–P0312 misfire codes');
    assert.ok(count(/^P00(1\d|2[0-5])$/) === 16, 'P0010–P0025 VVT codes');
    assert.ok(count(/^P21([0-2]\d|3[0-5])$/) === 36, 'P2100–P2135 throttle actuator codes');
    for (const k of ['P2195', 'P2196', 'P2197', 'P2198', 'P2199', 'P2270', 'P2271', 'P2272', 'P2273']) {
      assert.ok(k in DTC_DB, `${k} missing`);
    }
  });

  test('every key is a 5-character uppercase DTC', () => {
    for (const key of KEYS) {
      assert.match(key, KEY_RE, `invalid key ${JSON.stringify(key)}`);
    }
  });

  test('contains only generic (SAE-controlled) code ranges', () => {
    for (const key of KEYS) {
      const generic = /^(P0|P2|U0|B0|C0)/.test(key);
      assert.ok(generic, `${key} is not a generic SAE J2012 code`);
    }
  });

  test('keys are in strict ascending order', () => {
    for (let i = 1; i < KEYS.length; i++) {
      assert.ok(KEYS[i - 1] < KEYS[i], `${KEYS[i - 1]} must come before ${KEYS[i]}`);
    }
  });

  test('the source has no duplicated keys', () => {
    const keys = sourceKeys();
    const seen = new Set();
    const duplicates = keys.filter((k) => (seen.has(k) ? true : (seen.add(k), false)));
    assert.deepEqual(duplicates, []);
    assert.equal(keys.length, KEYS.length, 'source key count differs from runtime key count');
    assert.deepEqual(keys, KEYS, 'source order differs from runtime order');
  });

  test('no two codes share the same description', () => {
    const byText = new Map();
    for (const [code, text] of ENTRIES) {
      assert.ok(!byText.has(text), `${code} repeats the description of ${byText.get(text)}`);
      byText.set(text, code);
    }
  });
});

describe('DTC_DB descriptions', () => {
  test('are non-empty strings within the length limits', () => {
    for (const [code, text] of ENTRIES) {
      assert.equal(typeof text, 'string', `${code} value is not a string`);
      assert.ok(text.length > 0, `${code} is empty`);
      assert.ok(text.length <= HARD_MAX_LEN, `${code} exceeds ${HARD_MAX_LEN} chars`);
      assert.ok(text.length <= CONTRACT_MAX_LEN, `${code} exceeds ${CONTRACT_MAX_LEN} chars (${text.length})`);
    }
  });

  test('are clean, NFC-normalized text with an allowed character set', () => {
    const allowed = /^[\p{L}\p{N} (),/+–-]+$/u;
    for (const [code, text] of ENTRIES) {
      assert.equal(text, text.trim(), `${code} has leading/trailing whitespace`);
      assert.ok(!/\s{2}/.test(text), `${code} has repeated whitespace`);
      assert.equal(text, text.normalize('NFC'), `${code} is not NFC-normalized`);
      assert.match(text, allowed, `${code} has unexpected characters: ${text}`);
      assert.ok(!text.endsWith('.'), `${code} ends with a period`);
      assert.ok(!text.includes(' - '), `${code} uses " - " instead of the en dash " – "`);
      assert.equal(text[0], text[0].toLocaleUpperCase('pt-BR'), `${code} must start with a capital letter`);
    }
  });

  test('use accented Brazilian Portuguese (no unaccented spellings)', () => {
    const unaccented = /\b(ignicao|posicao|comunicacao|modulo|transmissao|pressao|valvula|tensao|admissao|eletrica|nivel|liquido|rotacao|correlacao|referencia|eficiencia|aquisicao|funcao|combustivel|veiculo|cambio|oleo|dinamica)\b/i;
    for (const [code, text] of ENTRIES) {
      assert.ok(!unaccented.test(text), `${code} has an unaccented word: ${text}`);
    }
  });

  // "banco" is reserved for engine banks; seats are called "assento" to avoid ambiguity.
  test('write bank numbers as "banco 1" or "banco 2"', () => {
    for (const [code, text] of ENTRIES) {
      assert.ok(!/banco(?! [12]\b)/i.test(text), `${code} has a malformed bank reference: ${text}`);
    }
  });

  test('use the consistent misfire vocabulary for P0300–P0312', () => {
    assert.match(DTC_DB.P0300, /falha de ignição/i);
    for (let n = 1; n <= 12; n++) {
      const code = `P03${String(n).padStart(2, '0')}`;
      const text = DTC_DB[code];
      assert.ok(text, `${code} missing`);
      assert.match(text, /falha de ignição/i, code);
      assert.match(text, new RegExp(`\\bcilindro ${n}$`), code);
    }
  });

  test('name each injector and ignition coil consistently', () => {
    for (let n = 1; n <= 12; n++) {
      const code = `P02${String(n).padStart(2, '0')}`;
      assert.match(DTC_DB[code], new RegExp(`^Injetor do cilindro ${n} – `), code);
    }
    const coils = 'ABCDEFGHIJKL';
    for (let i = 0; i < coils.length; i++) {
      const code = `P03${String(51 + i)}`;
      assert.match(DTC_DB[code], new RegExp(`^Bobina de ignição ${coils[i]} – `), code);
    }
  });

  test('describe oxygen sensors as "sonda lambda" with bank and sensor', () => {
    // P0130–P0167 are all O2 sensor codes except P0148/P0149 (fuel delivery/timing).
    for (let n = 130; n <= 167; n++) {
      const code = `P0${n}`;
      if (code === 'P0148' || code === 'P0149') continue;
      const text = DTC_DB[code];
      assert.equal(typeof text, 'string', `${code} missing`);
      assert.match(text, /sonda lambda \(banco [12], sensor [123]\)/i, `${code}: ${text}`);
    }
  });

  test('describe lost-communication U codes uniformly', () => {
    for (const [code, text] of ENTRIES) {
      if (/^U0[12]/.test(code)) {
        assert.ok(text.startsWith('Perda de comunicação com '), `${code}: ${text}`);
      }
    }
  });
});

describe('DTC_DB spot checks', () => {
  /** @type {Array<[string, string[]]>} code → lowercase keywords that must all appear */
  const cases = [
    ['P0300', ['falha de ignição', 'múltiplos cilindros']],
    ['P0301', ['falha de ignição', 'cilindro 1']],
    ['P0420', ['catalisador', 'banco 1', 'eficiência abaixo do limite']],
    ['P0430', ['catalisador', 'banco 2']],
    ['P0171', ['pobre', 'banco 1']],
    ['P0172', ['rica', 'banco 1']],
    ['P0133', ['sonda lambda', 'banco 1, sensor 1', 'resposta lenta']],
    ['P0101', ['fluxo de massa de ar', 'maf', 'faixa/desempenho']],
    ['P0335', ['sensor de posição do virabrequim', 'circuito']],
    ['P0340', ['sensor de posição do comando', 'circuito']],
    ['P0500', ['sensor de velocidade do veículo']],
    ['P0562', ['tensão do sistema', 'baixa']],
    ['P0700', ['transmissão']],
    ['U0100', ['perda de comunicação', 'ecm/pcm']],
    ['U0001', ['rede can', 'alta velocidade']],
    ['P0011', ['comando a', 'admissão', 'banco 1']],
    ['P0016', ['virabrequim', 'comando', 'banco 1']],
    ['P0122', ['pedal do acelerador', 'sinal baixo']],
    ['P0123', ['pedal do acelerador', 'sinal alto']],
    ['P0325', ['sensor de detonação', 'banco 1']],
    ['P0401', ['egr', 'insuficiente']],
    ['P0442', ['evap', 'canister', 'vazamento pequeno']],
    ['P0455', ['evap', 'vazamento grande']],
    ['P0507', ['marcha lenta', 'acima']],
    ['P0606', ['ecm/pcm']],
    ['P0641', ['tensão de referência', 'circuito aberto']],
    ['P2101', ['corpo de borboleta', 'faixa/desempenho']],
    ['P2135', ['correlação']],
    ['P2195', ['sonda lambda', 'banco 1, sensor 1', 'pobre']],
    ['P2270', ['sonda lambda', 'banco 1, sensor 2', 'pobre']],
    ['P2273', ['sonda lambda', 'banco 2, sensor 2', 'rica']],
    ['P0351', ['bobina de ignição a']],
    ['P0201', ['injetor', 'cilindro 1']],
    ['P0128', ['termostática']],
    ['P0087', ['combustível', 'muito baixa']],
  ];

  for (const [code, keywords] of cases) {
    test(`${code} exists and mentions ${keywords.join(', ')}`, () => {
      const text = DTC_DB[code];
      assert.equal(typeof text, 'string', `${code} missing`);
      const lower = text.toLocaleLowerCase('pt-BR');
      for (const kw of keywords) {
        assert.ok(lower.includes(kw), `${code} ("${text}") should mention "${kw}"`);
      }
    });
  }

  test('manufacturer-specific and malformed codes are absent', () => {
    for (const code of ['P1000', 'P1234', 'P3000', 'U1000', 'B1000', 'C1234', 'P0000', 'p0300', 'P030', '', 'toString']) {
      assert.equal(Object.hasOwn(DTC_DB, code), false, `${code} should not be an own key`);
    }
  });

  test('hex-digit codes are present and correctly ordered', () => {
    for (const code of ['P000A', 'P000F', 'P003A', 'P010A', 'P010F', 'P203F', 'P20EE', 'P2A00']) {
      assert.ok(Object.hasOwn(DTC_DB, code), `${code} missing`);
    }
    const idx = (k) => KEYS.indexOf(k);
    assert.ok(idx('P0109') < idx('P010A') && idx('P010F') < idx('P0110'));
    assert.ok(idx('P2099') < idx('P20EE') && idx('P20EF') < idx('P2100'));
  });
});
