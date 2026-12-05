// Tests for js/elm/parse.js — every wire format of docs/ARCHITECTURE.md 3.4/3.6 plus the
// variations cheap adapters produce (spaces or not, \r\n, NUL bytes, lowercase, padding, garbage).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROTOCOL_NAMES,
  ERROR_MESSAGES,
  makeError,
  negativeResponseError,
  normalizeProtocolCode,
  isCanProtocol,
  is29BitCanProtocol,
  splitLines,
  detectError,
  parseResponse,
  parseDtcPayload,
  decodeDtc,
  parseVersion,
  parseVoltage,
  parseProtocolNumber,
  protocolFromDescription,
  decodeSupportedBitmap,
  hexToBytes,
  bytesToHex,
} from '../js/elm/parse.js';

const CAN = { protocol: '6', headers: true };
const CAN_H0 = { protocol: '6', headers: false };
const CAN29 = { protocol: '7', headers: true };
const KLINE = { protocol: '3', headers: true };
const KLINE_H0 = { protocol: '3', headers: false };

const RPM = [0x41, 0x0c, 0x1a, 0xf8];

/** "7E8" + bytes, spaced (S1) or compact (S0). */
function frame(header, bytes, spaces = true) {
  const hex = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0'));
  return spaces ? `${header} ${hex.join(' ')} ` : header + hex.join('');
}

/** ISO-TP frames (H1) for a payload, padded to 8 data bytes. */
function isoTpFrames(header, payload, pad = 0xaa, startSeq = 1) {
  if (payload.length <= 7) {
    const f = [payload.length, ...payload];
    while (f.length < 8) f.push(pad);
    return [frame(header, f)];
  }
  const frames = [frame(header, [0x10 | (payload.length >> 8), payload.length & 0xff, ...payload.slice(0, 6)])];
  let seq = startSeq;
  for (let i = 6; i < payload.length; i += 7) {
    const f = [0x20 | (seq & 0x0f), ...payload.slice(i, i + 7)];
    while (f.length < 8) f.push(pad);
    frames.push(frame(header, f));
    seq = (seq + 1) & 0x0f;
  }
  return frames;
}

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const VIN = '9ZZTESTE0XX000001';
const VIN_PAYLOAD = [0x49, 0x02, 0x01, ...ascii(VIN)];

// --- Protocols ---------------------------------------------------------------------------------

test('PROTOCOL_NAMES covers 0..C in pt-BR', () => {
  for (const c of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'A', 'B', 'C']) {
    assert.equal(typeof PROTOCOL_NAMES[c], 'string', c);
    assert.ok(PROTOCOL_NAMES[c].length > 3, c);
  }
  assert.equal(PROTOCOL_NAMES['0'], 'Automático');
  assert.match(PROTOCOL_NAMES['6'], /15765-4 CAN \(11 bits, 500 kbaud\)/);
  assert.ok(Object.isFrozen(PROTOCOL_NAMES));
});

test('normalizeProtocolCode / isCanProtocol / is29BitCanProtocol', () => {
  const table = [
    ['6', '6'], ['a6', '6'], ['A6', '6'], [' 6 ', '6'], [6, '6'], [10, 'A'], ['A', 'A'], ['AA', 'A'],
    ['c', 'C'], ['0', '0'], ['D', null], ['66', null], ['', null], [null, null], [undefined, null], [13, null], [-1, null],
  ];
  for (const [input, want] of table) assert.equal(normalizeProtocolCode(input), want, String(input));
  for (const p of ['6', '7', '8', '9', 'A', 'B', 'C', 'A6']) assert.equal(isCanProtocol(p), true, p);
  for (const p of ['0', '1', '2', '3', '4', '5', null, 'X', 'A3']) assert.equal(isCanProtocol(p), false, String(p));
  for (const p of ['7', '9', 'A']) assert.equal(is29BitCanProtocol(p), true, p);
  for (const p of ['6', '8', 'B', 'C', '3']) assert.equal(is29BitCanProtocol(p), false, p);
});

// --- splitLines --------------------------------------------------------------------------------

test('splitLines: \\r, \\r\\n, NUL, prompt, trailing spaces, empty input', () => {
  const table = [
    ['SEARCHING...\r7E8 06 41 00 BE 3F A8 13 AA \r\r>', ['SEARCHING...', '7E8 06 41 00 BE 3F A8 13 AA']],
    ['41 0C 1A F8 \r\n\r\n>', ['41 0C 1A F8']],
    ['\x0041 0C\x00 1A F8\r>', ['41 0C 1A F8']],
    ['ATZ\r\r\rELM327 v1.5\r\r>', ['ATZ', 'ELM327 v1.5']],
    ['\n\nOK\n>', ['OK']],
    ['>', []],
    ['', []],
    ['  \r \r\n  ', []],
    ['41 0D 32\x07\x1B\r>', ['41 0D 32']],
  ];
  for (const [raw, want] of table) assert.deepEqual(splitLines(raw), want, JSON.stringify(raw));
  assert.deepEqual(splitLines(null), []);
  assert.deepEqual(splitLines(undefined), []);
});

// --- detectError -------------------------------------------------------------------------------

test('detectError: every adapter error string', () => {
  const table = [
    [['NO DATA'], 'NO_DATA'],
    [['NODATA'], 'NO_DATA'],
    [['SEARCHING...', 'UNABLE TO CONNECT'], 'UNABLE_TO_CONNECT'],
    [['BUS INIT: ...ERROR'], 'BUS_INIT_ERROR'],
    [['BUS INIT: ...OK', 'NO DATA'], 'NO_DATA'],
    [['BUS ERROR'], 'BUS_ERROR'],
    [['BUS BUSY'], 'BUS_BUSY'],
    [['CAN ERROR'], 'CAN_ERROR'],
    [['DATA ERROR'], 'DATA_ERROR'],
    [['41 0C 1A F8 <DATA ERROR'], 'DATA_ERROR'],
    [['7E8 03 41 0D 00 <RX ERROR'], 'RX_ERROR'],
    [['BUFFER FULL'], 'BUFFER_FULL'],
    [['STOPPED'], 'STOPPED'],
    [['FB ERROR'], 'FB_ERROR'],
    [['LV RESET'], 'LV_RESET'],
    [['ACT ALERT'], 'ACT_ALERT'],
    [['!ACT ALERT'], 'ACT_ALERT'],
    [['LP ALERT'], 'LP_ALERT'],
    [['ERR94'], 'ELM_ERROR'],
    [['?'], 'UNKNOWN_COMMAND'],
    [['no data'], 'NO_DATA'],
  ];
  for (const [lines, code] of table) {
    const err = detectError(lines);
    assert.ok(err, JSON.stringify(lines));
    assert.equal(err.code, code, JSON.stringify(lines));
    assert.equal(typeof err.message, 'string');
    assert.ok(err.message.length > 10);
  }
});

test('detectError: ERRxx keeps the code, ERR94 has a specific message', () => {
  const e94 = detectError(['ERR94']);
  assert.equal(e94.detail, 'ERR94');
  assert.match(e94.message, /ERR94/);
  assert.match(e94.message, /CAN/);
  const e13 = detectError(['ERR13']);
  assert.equal(e13.code, 'ELM_ERROR');
  assert.equal(e13.detail, 'ERR13');
  assert.match(e13.message, /ERR13/);
});

test('detectError: no error when a usable data line exists, or for plain answers', () => {
  const table = [
    ['OK'],
    ['41 0C 1A F8'],
    ['ELM327 v1.5'],
    ['12.6V'],
    ['7E8 03 41 0D 00 <RX ERROR', '7E9 03 41 0D 00'],
    ['NO DATA', '41 0D 00'],
    ['SEARCHING...', '7E8064100BE3FA813AA'],
    ['014', '0: 49 02 01 39 5A 5A'],
    [],
  ];
  for (const lines of table) assert.equal(detectError(lines), null, JSON.stringify(lines));
  assert.equal(detectError('NO DATA\r\r>').code, 'NO_DATA');
});

test('error messages are pt-BR, friendly and actionable', () => {
  assert.match(ERROR_MESSAGES.NO_DATA, /ignição/);
  assert.match(ERROR_MESSAGES.UNABLE_TO_CONNECT, /ignição/);
  assert.match(ERROR_MESSAGES.UNABLE_TO_CONNECT, /OBD-II\/OBD-BR2/);
  assert.match(ERROR_MESSAGES.UNABLE_TO_CONNECT, /protocolo/);
  assert.match(ERROR_MESSAGES.TIMEOUT, /feche qualquer outro app/);
  assert.match(ERROR_MESSAGES.DISCONNECTED, /adaptador/);
  for (const [code, msg] of Object.entries(ERROR_MESSAGES)) {
    assert.equal(typeof msg, 'string', code);
    assert.ok(msg.endsWith('.') || msg.endsWith(')'), code);
  }
  const e = makeError('TIMEOUT');
  assert.deepEqual(Object.keys(e).sort(), ['code', 'message']);
  assert.equal(makeError('WHATEVER').code, 'WHATEVER');
  assert.match(makeError('WHATEVER').message, /adaptador/);
});

test('negativeResponseError maps NRCs to pt-BR', () => {
  const e = negativeResponseError(0x22, 0x04);
  assert.equal(e.code, 'NEGATIVE_RESPONSE');
  assert.equal(e.nrc, 0x22);
  assert.equal(e.mode, 0x04);
  assert.match(e.message, /ignição ligada e o motor desligado/);
  assert.match(negativeResponseError(0x11).message, /não suporta/);
  assert.match(negativeResponseError(0x99).message, /0x99/);
});

// --- parseResponse: CAN with headers -----------------------------------------------------------

test('CAN 11-bit H1: S1/S0, padding 00/55/AA/CC, lowercase, no padding', () => {
  const want = [{ ecu: '7E8', bytes: RPM }];
  for (const pad of [0x00, 0x55, 0xaa, 0xcc]) {
    const f = [0x04, ...RPM, pad, pad, pad];
    assert.deepEqual(parseResponse([frame('7E8', f)], CAN), want, `S1 pad ${pad}`);
    assert.deepEqual(parseResponse([frame('7E8', f, false)], CAN), want, `S0 pad ${pad}`);
  }
  assert.deepEqual(parseResponse(['7e8 04 41 0c 1a f8 aa aa aa '], CAN), want);
  assert.deepEqual(parseResponse(['7E8 04 41 0C 1A F8'], CAN), want);
  assert.deepEqual(parseResponse(['7E804410C1AF8AAAAAA'], CAN), want);
});

test('CAN 11-bit H1: invalid or truncated single frames are dropped', () => {
  assert.deepEqual(parseResponse(['7E8 06 41 00 BE'], CAN), []); // PCI says 6, only 3
  assert.deepEqual(parseResponse(['7E8 00 41 00 BE 3F A8 13 AA'], CAN), []); // length 0
  assert.deepEqual(parseResponse(['7E8 08 41 00 BE 3F A8 13 AA 00'], CAN), []); // > 7 on classic CAN
  assert.deepEqual(parseResponse(['7E8'], CAN), []);
  assert.deepEqual(parseResponse(['7E8 30 00 00 00 00 00 00 00'], CAN), []); // flow control
  assert.deepEqual(parseResponse(['7E8 F4 41 0C 1A F8 AA AA AA'], CAN), []); // invalid PCI type
});

test('CAN 29-bit H1: 4-byte header, S1 and S0', () => {
  const want = [{ ecu: '18DAF110', bytes: RPM }];
  assert.deepEqual(parseResponse(['18 DA F1 10 04 41 0C 1A F8 00 00 00 '], CAN29), want);
  assert.deepEqual(parseResponse(['18DAF11004410C1AF8000000'], CAN29), want);
  // Header length comes from the line, so a 29-bit reply is understood whatever the CAN code.
  assert.deepEqual(parseResponse(['18DAF11004410C1AF8000000'], CAN), want);
});

test('CAN H1 multi-ECU reply to 0100 (7E8 engine, 7E9 transmission)', () => {
  const lines = splitLines('SEARCHING...\r7E8064100BE3FA813AA\r7E906410098000001AA\r\r>');
  assert.deepEqual(parseResponse(lines, CAN), [
    { ecu: '7E8', bytes: [0x41, 0x00, 0xbe, 0x3f, 0xa8, 0x13] },
    { ecu: '7E9', bytes: [0x41, 0x00, 0x98, 0x00, 0x00, 0x01] },
  ]);
});

test('CAN H1 multi-frame (ISO-TP): VIN from the architecture example', () => {
  const lines = ['7E8 10 14 49 02 01 39 5A 5A', '7E8 21 54 45 53 54 45 30 58', '7E8 22 58 30 30 30 30 30 31'];
  assert.deepEqual(parseResponse(lines, CAN), [{ ecu: '7E8', bytes: VIN_PAYLOAD }]);
  assert.deepEqual(parseResponse(lines.map((l) => l.replace(/ /g, '')), CAN), [{ ecu: '7E8', bytes: VIN_PAYLOAD }]);
  assert.deepEqual(parseResponse(isoTpFrames('7E8', VIN_PAYLOAD, 0x55), CAN), [{ ecu: '7E8', bytes: VIN_PAYLOAD }]);
});

test('CAN H1 multi-frame: two ECUs interleaved are grouped by header', () => {
  const cal1 = [0x49, 0x04, 0x01, ...ascii('5602894AC'), 0, 0, 0, 0, 0, 0, 0];
  const cal2 = [0x49, 0x04, 0x01, ...ascii('5602895AC'), 0, 0, 0, 0, 0, 0, 0];
  const a = isoTpFrames('7E8', cal1);
  const b = isoTpFrames('7E9', cal2, 0x00);
  const lines = [a[0], a[1], b[0], a[2], b[1], b[2]];
  assert.deepEqual(parseResponse(lines, CAN), [{ ecu: '7E8', bytes: cal1 }, { ecu: '7E9', bytes: cal2 }]);
});

test('CAN H1 multi-frame: sequence wraps 2F → 20 → 21', () => {
  const payload = Array.from({ length: 130 }, (_, i) => (i * 7 + 3) & 0xff);
  payload[0] = 0x49;
  const frames = isoTpFrames('7E8', payload);
  assert.ok(frames.length > 17);
  assert.match(frames[15], /^7E8 2F /);
  assert.match(frames[16], /^7E8 20 /);
  assert.match(frames[17], /^7E8 21 /);
  assert.deepEqual(parseResponse(frames, CAN), [{ ecu: '7E8', bytes: payload }]);
});

test('CAN H1 multi-frame: lost/out-of-order consecutive frame drops the message', () => {
  const f = isoTpFrames('7E8', VIN_PAYLOAD);
  assert.deepEqual(parseResponse([f[0], f[2]], CAN), []);
  assert.deepEqual(parseResponse([f[0], f[2], f[1]], CAN), []);
  assert.deepEqual(parseResponse([f[1], f[2]], CAN), []); // CF without FF
  assert.deepEqual(parseResponse([f[0], f[1]], CAN), []); // incomplete
  // A new first frame restarts the message.
  assert.deepEqual(parseResponse([f[0], f[0], f[1], f[2]], CAN), [{ ecu: '7E8', bytes: VIN_PAYLOAD }]);
  // A corrupted line in the middle invalidates the message, another ECU still parses.
  const other = isoTpFrames('7E9', [0x41, 0x0d, 0x32]);
  assert.deepEqual(parseResponse([f[0], `${f[1]}<DATA ERROR`, f[2], other[0]], CAN), [{ ecu: '7E9', bytes: [0x41, 0x0d, 0x32] }]);
});

test('CAN H1 multi-frame: last frame padding beyond the length is ignored', () => {
  const payload = [0x41, 0x0c, 0x1a, 0xf8, 0x0d, 0x32, 0x11, 0x40]; // 010C0D11 from the architecture
  for (const pad of [0x00, 0x55, 0xaa, 0xcc]) {
    assert.deepEqual(parseResponse(isoTpFrames('7E8', payload, pad), CAN), [{ ecu: '7E8', bytes: payload }], `pad ${pad}`);
  }
});

// --- parseResponse: CAN without headers --------------------------------------------------------

test('CAN H0: single frames (ecu null), several ECUs', () => {
  assert.deepEqual(parseResponse(['41 0C 1A F8 '], CAN_H0), [{ ecu: null, bytes: RPM }]);
  assert.deepEqual(parseResponse(['410C1AF8'], CAN_H0), [{ ecu: null, bytes: RPM }]);
  assert.deepEqual(parseResponse(['41 00 BE 3E B8 11', '41 00 80 10 80 00'], CAN_H0), [
    { ecu: null, bytes: [0x41, 0x00, 0xbe, 0x3e, 0xb8, 0x11] },
    { ecu: null, bytes: [0x41, 0x00, 0x80, 0x10, 0x80, 0x00] },
  ]);
});

test('CAN H0: "014 / 0: / 1: / 2:" formatting, S1 and S0', () => {
  const s1 = ['014', '0: 49 02 01 39 5A 5A', '1: 54 45 53 54 45 30 58', '2: 58 30 30 30 30 30 31'];
  const s0 = ['014', '0:490201395A5A', '1:54455354453058', '2:58303030303031'];
  assert.deepEqual(parseResponse(s1, CAN_H0), [{ ecu: null, bytes: VIN_PAYLOAD }]);
  assert.deepEqual(parseResponse(s0, CAN_H0), [{ ecu: null, bytes: VIN_PAYLOAD }]);
});

test('CAN H0: multi-PID reply, filler bytes after the length ignored', () => {
  const lines = ['00A', '0: 41 04 3F 05 44 0B', '1: 21 0C 17 B8 00 00 00'];
  assert.deepEqual(parseResponse(lines, CAN_H0), [{ ecu: null, bytes: [0x41, 0x04, 0x3f, 0x05, 0x44, 0x0b, 0x21, 0x0c, 0x17, 0xb8] }]);
});

test('CAN H0: two ECUs interleaved are matched by segment number', () => {
  const lines = [
    '013', '0: 49 04 01 35 36 30', '1: 32 38 39 34 39 41 43',
    '013', '0: 49 04 01 35 36 30', '2: 00 00 00 00 00 00 31', '1: 32 38 39 35 34 41 43', '2: 00 00 00 00 00 00 00',
  ];
  const head = [0x49, 0x04, 0x01, 0x35, 0x36, 0x30];
  assert.deepEqual(parseResponse(lines, CAN_H0), [
    { ecu: null, bytes: [...head, 0x32, 0x38, 0x39, 0x34, 0x39, 0x41, 0x43, 0, 0, 0, 0, 0, 0] },
    { ecu: null, bytes: [...head, 0x32, 0x38, 0x39, 0x35, 0x34, 0x41, 0x43, 0, 0, 0, 0, 0, 0] },
  ]);
});

test('CAN H0: segment numbers wrap F → 0 on long replies; missing segments drop the reply', () => {
  const payload = Array.from({ length: 125 }, (_, i) => (i * 13) & 0xff);
  const lines = [payload.length.toString(16).toUpperCase().padStart(3, '0')];
  lines.push('0: ' + bytesToHex(payload.slice(0, 6), ' '));
  let idx = 1;
  for (let i = 6; i < payload.length; i += 7) {
    lines.push(`${(idx & 0xf).toString(16).toUpperCase()}: ${bytesToHex(payload.slice(i, i + 7), ' ')}`);
    idx++;
  }
  assert.deepEqual(parseResponse(lines, CAN_H0), [{ ecu: null, bytes: payload }]);
  assert.deepEqual(parseResponse(lines.filter((_, i) => i !== 3), CAN_H0), []);
});

// --- parseResponse: non-CAN --------------------------------------------------------------------

test('non-CAN H1: 3 header bytes, ecu = 3rd byte, check byte stripped (not recomputed)', () => {
  // The architecture example: D3 is not a valid sum; adapters flag bad checksums themselves.
  assert.deepEqual(parseResponse(['48 6B 10 41 0C 1A F8 D3 '], KLINE), [{ ecu: '10', bytes: RPM }]);
  assert.deepEqual(parseResponse(['486B10410C1AF822'], KLINE), [{ ecu: '10', bytes: RPM }]);
  assert.deepEqual(parseResponse(['48 6B 10 41 00 BE 3E B8 11 FA', '48 6B 18 41 00 80 10 80 00 C0'], { protocol: '2', headers: true }), [
    { ecu: '10', bytes: [0x41, 0x00, 0xbe, 0x3e, 0xb8, 0x11] },
    { ecu: '18', bytes: [0x41, 0x00, 0x80, 0x10, 0x80, 0x00] },
  ]);
  assert.deepEqual(parseResponse(['48 6B 10 41'], KLINE), []); // too short
  assert.deepEqual(parseResponse(['48 6B 10 41 0C 1A F'], KLINE), []); // odd digits
});

test('non-CAN H1 KWP: data length from the format byte', () => {
  const kwp = { protocol: '5', headers: true };
  assert.deepEqual(parseResponse(['84 F1 11 41 0C 1A F8 B4'], kwp), [{ ecu: '11', bytes: RPM }]);
  assert.deepEqual(parseResponse(['83 F1 10 41 0D 32 F6'], kwp), [{ ecu: '10', bytes: [0x41, 0x0d, 0x32] }]);
  // Inconsistent format byte: fall back to "strip the check byte".
  assert.deepEqual(parseResponse(['C2 33 F1 41 0D 32 00'], kwp), [{ ecu: 'F1', bytes: [0x41, 0x0d, 0x32] }]);
});

test('non-CAN H0: whole line is the message', () => {
  assert.deepEqual(parseResponse(['41 0C 1A F8 '], KLINE_H0), [{ ecu: null, bytes: RPM }]);
  assert.deepEqual(parseResponse(['43 01 33 04 20 00 00', '43 03 00 00 00 00 00'], KLINE_H0), [
    { ecu: null, bytes: [0x43, 0x01, 0x33, 0x04, 0x20, 0x00, 0x00] },
    { ecu: null, bytes: [0x43, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00] },
  ]);
});

test('ignores SEARCHING, BUS INIT, OK, errors, corrupted lines and garbage', () => {
  const lines = ['SEARCHING...', 'BUS INIT: ...OK', 'OK', 'NO DATA', 'ELM327 v1.5', 'xyz', '41 0C 1A F', '7E8 04 41 0D 00 00 <DATA ERROR', 'FC: 30 00 00', '7E8 04 41 0C 1A F8 AA AA AA'];
  assert.deepEqual(parseResponse(lines, CAN), [{ ecu: '7E8', bytes: RPM }]);
  assert.deepEqual(parseResponse(['BUS INIT: ...OK', '48 6B 10 41 0C 1A F8 D3'], KLINE), [{ ecu: '10', bytes: RPM }]);
  assert.deepEqual(parseResponse(['SEARCHING...7E804410C1AF8AAAAAA'], CAN), [{ ecu: '7E8', bytes: RPM }]);
  assert.deepEqual(parseResponse([], CAN), []);
  assert.deepEqual(parseResponse(null, CAN), []);
  assert.deepEqual(parseResponse('7E804410C1AF8AAAAAA\r\r>', CAN), [{ ecu: '7E8', bytes: RPM }]);
  assert.deepEqual(parseResponse(['41 0C 1A F8'], undefined), [{ ecu: null, bytes: RPM }]);
});

test('unknown protocol: CAN first, then non-CAN', () => {
  assert.deepEqual(parseResponse(['7E804410C1AF8AAAAAA'], { protocol: null, headers: true }), [{ ecu: '7E8', bytes: RPM }]);
  assert.deepEqual(parseResponse(['48 6B 10 41 0C 1A F8 D3'], { protocol: '0', headers: true }), [{ ecu: '10', bytes: RPM }]);
  assert.deepEqual(parseResponse(['014', '0: 49 02 01 39 5A 5A', '1: 54 45 53 54 45 30 58', '2: 58 30 30 30 30 30 31'], { protocol: null, headers: false }), [{ ecu: null, bytes: VIN_PAYLOAD }]);
});

test('garbage never throws (deterministic fuzz)', () => {
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const alphabet = '0123456789ABCDEFabcdef :<>\r\n\x00.?NOPQRSTXYZ';
  for (let i = 0; i < 500; i++) {
    let s = '';
    const n = Math.floor(rnd() * 60);
    for (let j = 0; j < n; j++) s += alphabet[Math.floor(rnd() * alphabet.length)];
    const lines = splitLines(s);
    for (const opts of [CAN, CAN_H0, CAN29, KLINE, KLINE_H0, { protocol: null, headers: true }]) {
      const out = parseResponse(lines, opts);
      assert.ok(Array.isArray(out));
      for (const m of out) assert.ok(m.bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255));
    }
    detectError(lines);
  }
});

// --- DTCs --------------------------------------------------------------------------------------

test('decodeDtc table', () => {
  const table = [
    [0x01, 0x33, 'P0133'], [0x04, 0x20, 'P0420'], [0x03, 0x00, 'P0300'], [0xc1, 0x23, 'U0123'],
    [0x41, 0x23, 'C0123'], [0x81, 0x23, 'B0123'], [0x11, 0x00, 'P1100'], [0x2a, 0xbc, 'P2ABC'],
    [0x3f, 0xff, 'P3FFF'], [0xff, 0xff, 'U3FFF'], [0x00, 0x00, 'P0000'], [0x90, 0x01, 'B1001'],
  ];
  for (const [b1, b2, want] of table) assert.equal(decodeDtc(b1, b2), want);
});

test('parseDtcPayload: CAN with count byte', () => {
  assert.deepEqual(parseDtcPayload([0x43, 0x02, 0x01, 0x33, 0x04, 0x20], { can: true }), ['P0133', 'P0420']);
  assert.deepEqual(parseDtcPayload([0x43, 0x00], { can: true }), []);
  assert.deepEqual(parseDtcPayload([0x47, 0x01, 0x03, 0x00], { can: true }), ['P0300']);
  assert.deepEqual(parseDtcPayload([0x4a, 0x01, 0x04, 0x20], { can: true }), ['P0420']);
  // count larger than the data: parse what is there; smaller: never read past the count.
  assert.deepEqual(parseDtcPayload([0x43, 0x05, 0x01, 0x33], { can: true }), ['P0133']);
  assert.deepEqual(parseDtcPayload([0x43, 0x01, 0x01, 0x33, 0xaa, 0xaa], { can: true }), ['P0133']);
  assert.deepEqual(parseDtcPayload([0x43, 0x02, 0x00, 0x00, 0xc1, 0x23], { can: true }), ['U0123']);
  assert.deepEqual(parseDtcPayload([0x43, 0x02, 0x01, 0x33, 0x04, 0x20]), ['P0133', 'P0420']); // default can
});

test('parseDtcPayload: non-CAN, 3 slots per message, 0000 skipped', () => {
  assert.deepEqual(parseDtcPayload([0x43, 0x01, 0x33, 0x04, 0x20, 0x00, 0x00], { can: false }), ['P0133', 'P0420']);
  assert.deepEqual(parseDtcPayload([0x43, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], { can: false }), []);
  assert.deepEqual(parseDtcPayload([0x47, 0x03, 0x00, 0x00, 0x00, 0xc1, 0x23], { can: false }), ['P0300', 'U0123']);
  assert.deepEqual(parseDtcPayload([0x43, 0x01, 0x33, 0x04], { can: false }), ['P0133']); // odd tail ignored
});

test('parseDtcPayload: invalid input', () => {
  assert.deepEqual(parseDtcPayload(null, { can: true }), []);
  assert.deepEqual(parseDtcPayload([], { can: true }), []);
  assert.deepEqual(parseDtcPayload([0x43], { can: false }), []);
  assert.deepEqual(parseDtcPayload([0x43, 0x01, 300, 0x33], { can: true }), []);
});

// --- Misc helpers ------------------------------------------------------------------------------

test('parseVersion table', () => {
  const table = [
    ['ELM327 v1.5', '1.5'], ['ELM327 v2.1', '2.1'], ['ELM327 v1.4b', '1.4b'], ['ELM327 V1.3a', '1.3a'],
    ['STN1110 v4.2.0', '4.2.0'], ['OBDII v1.5', '1.5'], ['ELM327 1.5', '1.5'], ['Vgate iCar ELM327 v2.1', '2.1'],
    ['ELM327', null], ['', null], [null, null], [42, null],
  ];
  for (const [input, want] of table) assert.equal(parseVersion(input), want, String(input));
});

test('parseVoltage table', () => {
  const table = [
    [['12.6V'], 12.6], [['12,6V'], 12.6], [['14.2 V'], 14.2], [['0.0V'], 0], ['12.4V\r\r>', 12.4], [['12V'], 12],
    [['ELM327 v1.5'], null], [['?'], null], [['99V'], null], [[], null], [['13.8'], 13.8],
  ];
  for (const [input, want] of table) assert.equal(parseVoltage(input), want, JSON.stringify(input));
});

test('parseProtocolNumber and protocolFromDescription', () => {
  assert.deepEqual(parseProtocolNumber(['A6']), { code: '6', auto: true });
  assert.deepEqual(parseProtocolNumber(['6']), { code: '6', auto: false });
  assert.deepEqual(parseProtocolNumber(['A']), { code: 'A', auto: false });
  assert.deepEqual(parseProtocolNumber(['AA']), { code: 'A', auto: true });
  assert.deepEqual(parseProtocolNumber([' a 7 ']), { code: '7', auto: true });
  assert.deepEqual(parseProtocolNumber('A3\r\r>'), { code: '3', auto: true });
  assert.equal(parseProtocolNumber(['?']), null);
  assert.equal(parseProtocolNumber([]), null);
  const table = [
    ['AUTO, ISO 15765-4 (CAN 11/500)', '6'], ['ISO 15765-4 (CAN 29/500)', '7'], ['ISO 15765-4 (CAN 11/250)', '8'],
    ['ISO 15765-4 (CAN 29/250)', '9'], ['SAE J1939 (CAN 29/250)', 'A'], ['USER1 (CAN 11/125)', 'B'], ['USER2 (CAN 11/50)', 'C'],
    ['ISO 14230-4 (KWP FAST)', '5'], ['AUTO, ISO 14230-4 (KWP 5BAUD)', '4'], ['ISO 9141-2', '3'], ['SAE J1850 VPW', '2'],
    ['SAE J1850 PWM', '1'], ['AUTO', null], ['', null], [null, null],
  ];
  for (const [text, want] of table) assert.equal(protocolFromDescription(text), want, String(text));
});

test('decodeSupportedBitmap: bit 7 of A = base+1, bit 0 of D = base+0x20', () => {
  assert.deepEqual(decodeSupportedBitmap(0x00, [0xbe, 0x3f, 0xa8, 0x13]),
    [0x01, 0x03, 0x04, 0x05, 0x06, 0x07, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x13, 0x15, 0x1c, 0x1f, 0x20]);
  assert.deepEqual(decodeSupportedBitmap(0x20, [0x80, 0x00, 0x00, 0x01]), [0x21, 0x40]);
  assert.deepEqual(decodeSupportedBitmap(0x00, [0, 0, 0, 0]), []);
  assert.deepEqual(decodeSupportedBitmap(0x00, [0xff]), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(decodeSupportedBitmap(0x00, null), []);
});

test('hexToBytes / bytesToHex', () => {
  assert.deepEqual(hexToBytes('410C1AF8'), RPM);
  assert.deepEqual(hexToBytes('41 0c 1a f8'), RPM);
  assert.deepEqual(hexToBytes(''), []);
  assert.equal(hexToBytes('410'), null);
  assert.equal(hexToBytes('41XY'), null);
  assert.equal(hexToBytes(null), null);
  assert.equal(bytesToHex(RPM), '410C1AF8');
  assert.equal(bytesToHex(RPM, ' '), '41 0C 1A F8');
  assert.equal(bytesToHex(null), '');
});
