// Tests for js/obd/obd.js: OBD service (multi-PID, DTCs, monitors, freeze frame, vehicle info) and
// LivePoller. Uses a fake ELM whose canned raw replies go through the real js/elm/parse.js, plus one
// end-to-end test through the real ELM327 driver with a scripted transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OBD, LivePoller, decodeMonitorStatus, splitPidPayload } from '../js/obd/obd.js';
import { decodePid, PSEUDO } from '../js/obd/pids.js';
import { describeDtc } from '../js/obd/dtc.js';
import { ELM327, ElmError } from '../js/elm/elm327.js';
import {
  splitLines, detectError, parseResponse, makeError, negativeResponseError, isCanProtocol, bytesToHex,
} from '../js/elm/parse.js';
import { useVirtualClock } from './virtual-clock.js';

// The LivePoller tests count requests around backoff pauses (250 ms, 500 ms) and poll with waitFor: a
// virtual clock makes "exactly 5 calls before the backoff" independent of how busy the machine is.
useVirtualClock();

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const VIN = '9ZZTESTE0XX000001';

/** ISO-TP frames (headers on, S1) for a payload, padded to 8 bytes. */
function isoTp(header, payload, pad = 0xaa) {
  const line = (bytes) => `${header} ${bytesToHex(bytes, ' ')}`;
  if (payload.length <= 7) {
    const f = [payload.length, ...payload];
    while (f.length < 8) f.push(pad);
    return [line(f)];
  }
  const out = [line([0x10 | (payload.length >> 8), payload.length & 0xff, ...payload.slice(0, 6)])];
  let seq = 1;
  for (let i = 6; i < payload.length; i += 7) {
    const f = [0x20 | seq, ...payload.slice(i, i + 7)];
    while (f.length < 8) f.push(pad);
    out.push(line(f));
    seq = (seq + 1) & 0x0f;
  }
  return out;
}

/** Non-CAN line with headers 48 6B <ecu> and a sum check byte. */
function kline(ecu, payload) {
  const bytes = [0x48, 0x6b, ecu, ...payload];
  bytes.push(bytes.reduce((s, b) => s + b, 0) & 0xff);
  return bytesToHex(bytes, ' ');
}

const reply = (lines) => `${lines.join('\r')}\r\r>`;

/**
 * Fake ELM327: responses[hex] or responses[`${hex}|${scope}`] is a raw reply string, an array
 * (consumed in order), a function (hex, opts, elm) or an Error to throw.
 */
class FakeElm {
  constructor({ protocol = '6', headers = true, engineEcu = '7E8', multiPid = true, physical = false, responses = {}, voltage = 12.6 } = {}) {
    this.protocol = protocol;
    this.headers = headers;
    this.engineEcu = engineEcu;
    this.voltage = voltage;
    this.responses = responses;
    this.opt = { multiPid, responseCount: physical, physical };
    this.calls = [];
    this.isOpen = true;
  }

  get isCan() { return isCanProtocol(this.protocol); }

  get optimizations() { return { ...this.opt }; }

  async request(hex, opts = {}) {
    const scope = opts.scope === 'all' ? 'all' : 'engine';
    this.calls.push({ hex, scope, maxPayloadBytes: opts.maxPayloadBytes, timeoutMs: opts.timeoutMs });
    let r = this.responses[`${hex}|${scope}`];
    if (r === undefined) r = this.responses[hex];
    if (Array.isArray(r)) r = r.length > 1 ? r.shift() : r[0];
    if (typeof r === 'function') r = await r(hex, opts, this);
    if (r instanceof Error) throw r;
    if (r === undefined) r = 'NO DATA\r\r>';
    const lines = splitLines(r);
    const error = detectError(lines);
    if (error) return { messages: [], error, ms: 5, negatives: [] };
    const mode = parseInt(hex.slice(0, 2), 16);
    const expect = Number.isInteger(opts.expectMode) ? opts.expectMode : mode + 0x40;
    const msgs = parseResponse(lines, { protocol: this.protocol, headers: this.headers });
    const pos = msgs.filter((m) => m.bytes[0] === expect);
    // Final refusals (not 0x78 "response pending") of ECUs without a positive reply, like the driver.
    const answered = new Set(pos.map((m) => m.ecu).filter(Boolean));
    const negatives = msgs
      .filter((m) => m.bytes[0] === 0x7f && m.bytes[1] === mode && m.bytes.length >= 3 && m.bytes[2] !== 0x78 && !(m.ecu && answered.has(m.ecu)))
      .map((m) => ({ ecu: m.ecu, nrc: m.bytes[2] }));
    if (pos.length) return { messages: pos, error: null, ms: 5, negatives };
    const neg = msgs.find((m) => m.bytes[0] === 0x7f && m.bytes[1] === mode);
    if (neg) return { messages: [], error: negativeResponseError(neg.bytes[2], mode), ms: 5, negatives };
    return { messages: [], error: makeError('INVALID_RESPONSE'), ms: 5, negatives };
  }

  async readVoltage() {
    this.calls.push({ hex: 'ATRV' });
    if (this.voltage instanceof Error) throw this.voltage;
    return this.voltage;
  }

  hexCalls() { return this.calls.map((c) => c.hex); }
}

const disconnected = () => new ElmError('DISCONNECTED', 'A conexão com o adaptador caiu.');

// --- readPids ----------------------------------------------------------------------------------

test('readPids: CAN multi-PID in groups of 6, multi-frame reply, engine ECU wins', async () => {
  const g1 = [0x41, 0x0c, 0x1a, 0xf8, 0x0d, 0x32, 0x05, 0x7b, 0x04, 0x3f, 0x11, 0x26, 0x0b, 0x21];
  const f1 = isoTp('7E8', g1);
  const elm = new FakeElm({
    responses: {
      '010C0D0504110B': reply([f1[0], '7E9 03 41 0D 33 AA AA AA AA', f1[1], f1[2]]),
      '010F0E': reply(isoTp('7E8', [0x41, 0x0f, 0x44, 0x0e, 0x90])),
    },
  });
  const obd = new OBD(elm);
  const v = await obd.readPids([0x0c, 0x0d, 0x05, 0x04, 0x11, 0x0b, 0x0f, 0x0e]);
  assert.deepEqual(elm.hexCalls(), ['010C0D0504110B', '010F0E']);
  assert.deepEqual(elm.calls.map((c) => c.scope), ['engine', 'engine']);
  assert.deepEqual(elm.calls.map((c) => c.maxPayloadBytes), [14, 5]);
  assert.equal(v.get(0x0c).value, 1726);
  assert.deepEqual(v.get(0x0c).raw, [0x1a, 0xf8]);
  assert.equal(v.get(0x0c).ecu, '7E8');
  assert.equal(v.get(0x0d).value, 50); // 7E8 (0x32), not 7E9 (0x33)
  assert.equal(v.get(0x05).value, 83);
  assert.equal(v.get(0x04).value, decodePid(0x04, [0x3f]));
  assert.equal(v.get(0x11).value, decodePid(0x11, [0x26]));
  assert.equal(v.get(0x0b).value, 33);
  assert.equal(v.get(0x0f).value, 28);
  assert.equal(v.get(0x0e).value, 8);
  assert.equal(v.size, 8);
});

test('readPids: reply order may differ from the request; absent PIDs are null', async () => {
  const elm = new FakeElm({
    responses: {
      '0104050B0C10': reply(isoTp('7E8', [0x41, 0x0c, 0x17, 0xb8, 0x0b, 0x21, 0x05, 0x44, 0x04, 0x3f])),
    },
  });
  const v = await new OBD(elm).readPids([0x04, 0x05, 0x0b, 0x0c, 0x10]);
  assert.equal(v.get(0x0c).value, decodePid(0x0c, [0x17, 0xb8]));
  assert.equal(v.get(0x0b).value, 33);
  assert.equal(v.get(0x05).value, 28);
  assert.equal(v.get(0x04).value, decodePid(0x04, [0x3f]));
  assert.deepEqual(v.get(0x10), { value: null, raw: [], ecu: null }); // unsupported → omitted by the ECU
});

test('readPids: truncated data and NO DATA give null values, never throw', async () => {
  const elm = new FakeElm({ responses: { '010C0D': '7E804410C1AF80DAAAA\r\r>', '0105': 'NO DATA\r\r>' }, multiPid: true });
  const obd = new OBD(elm);
  const v = await obd.readPids([0x0c, 0x0d]);
  assert.equal(v.get(0x0c).value, 1726);
  assert.equal(v.get(0x0d).value, null);
  const n = await obd.readPids([0x05]);
  assert.deepEqual(n.get(0x05), { value: null, raw: [], ecu: null });
});

test('splitPidPayload: stops at unknown PIDs and truncated data', () => {
  assert.deepEqual([...splitPidPayload([0x41, 0x0c, 0x1a, 0xf8, 0x0d, 0x32])], [[0x0c, [0x1a, 0xf8]], [0x0d, [0x32]]]);
  assert.deepEqual([...splitPidPayload([0x41, 0x0c, 0x1a, 0xf8, 0xfe, 0x01, 0x0d, 0x32])], [[0x0c, [0x1a, 0xf8]]]);
  assert.deepEqual([...splitPidPayload([0x41, 0x0c, 0x1a])], []);
  assert.deepEqual([...splitPidPayload([0x41, 0x0d, 0x32, 0x0d, 0x33])], [[0x0d, [0x32]]]);
  assert.deepEqual([...splitPidPayload(null)], []);
});

test('readPids: non-CAN → one request per PID (K-line headers + checksum)', async () => {
  const elm = new FakeElm({
    protocol: '3',
    engineEcu: '10',
    responses: {
      '010C': reply([kline(0x10, [0x41, 0x0c, 0x1a, 0xf8])]),
      '010D': reply([kline(0x10, [0x41, 0x0d, 0x32]), kline(0x18, [0x41, 0x0d, 0x33])]),
    },
  });
  const v = await new OBD(elm).readPids([0x0c, 0x0d]);
  assert.deepEqual(elm.hexCalls(), ['010C', '010D']);
  assert.equal(v.get(0x0c).value, 1726);
  assert.equal(v.get(0x0d).value, 50);
  assert.equal(v.get(0x0d).ecu, '10');
});

test('readPids: CAN without multiPid → one request per PID; bitmap PIDs never grouped', async () => {
  const single = new FakeElm({ multiPid: false, responses: { '010C': '7E804410C1AF8AAAAAA\r\r>', '010D': '7E803410D32AAAAAAAA\r\r>' } });
  await new OBD(single).readPids([0x0c, 0x0d]);
  assert.deepEqual(single.hexCalls(), ['010C', '010D']);
  const multi = new FakeElm({ responses: {} });
  await new OBD(multi).readPids([0x0c, 0x20, 0x0d]);
  assert.deepEqual(multi.hexCalls(), ['010C0D', '0120']);
});

test('readPids: unknown-size PID asked alone; pseudo PIDs; voltage via ATRV; duplicates/invalid ignored', async () => {
  const elm = new FakeElm({ responses: { '010C': '7E804410C1AF8AAAAAA\r\r>', '01FE': '7E80441FE0102AAAAAA\r\r>' } });
  const v = await new OBD(elm).readPids([0x0c, 0xfe, PSEUDO.ADAPTER_VOLTAGE, PSEUDO.FUEL_RATE_LH, 0x0c, -1, 1.5, 'x']);
  assert.deepEqual(elm.hexCalls(), ['010C', '01FE', 'ATRV']);
  assert.deepEqual(v.get(0xfe).raw, [0x01, 0x02]);
  assert.equal(v.get(PSEUDO.ADAPTER_VOLTAGE).value, 12.6);
  assert.deepEqual(v.get(PSEUDO.FUEL_RATE_LH), { value: null, raw: [], ecu: null });
  assert.equal(v.size, 4);
});

test('readPids: DISCONNECTED propagates', async () => {
  const elm = new FakeElm({ responses: { '010C': disconnected() } });
  await assert.rejects(new OBD(elm).readPids([0x0c]), { code: 'DISCONNECTED' });
});

test('OBD constructor validates the driver', () => {
  assert.throws(() => new OBD(null), TypeError);
  assert.throws(() => new OBD({}), TypeError);
});

// --- getSupportedPids --------------------------------------------------------------------------

test('getSupportedPids: walks 00, 20, 40 bitmaps over all ECUs (union)', async () => {
  const elm = new FakeElm({
    responses: {
      '0100': reply(['7E8 06 41 00 BE 3F A8 13 AA', '7E9 06 41 00 98 00 00 01 AA']),
      '0120': reply(['7E8 06 41 20 80 01 80 01 AA', '7E9 06 41 20 00 00 00 00 AA']),
      '0140': reply(['7E8 06 41 40 40 00 00 00 AA']),
    },
  });
  const obd = new OBD(elm);
  assert.deepEqual(obd.supportedByEcu, new Map());
  const pids = await obd.getSupportedPids(1);
  assert.deepEqual(elm.hexCalls(), ['0100', '0120', '0140']);
  assert.ok(elm.calls.every((c) => c.scope === 'all'));
  assert.deepEqual(pids, [0x01, 0x03, 0x04, 0x05, 0x06, 0x07, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x13, 0x15, 0x1c, 0x1f, 0x20,
    0x21, 0x30, 0x31, 0x40, 0x42]);
  // Each ECU's own list is kept too.
  assert.equal(obd.engineEcu, '7E8');
  assert.deepEqual([...obd.supportedByEcu.keys()], ['7E8', '7E9']);
  assert.deepEqual(obd.supportedByEcu.get('7E8'), pids);
  assert.deepEqual(obd.supportedByEcu.get('7E9'), [0x01, 0x04, 0x05, 0x20]);
});

test('getSupportedPids: mode 9 and mode 2 bitmaps; unsupported modes; no reply', async () => {
  const elm = new FakeElm({
    responses: {
      '0900': reply(['7E8 06 49 00 54 40 00 00 AA']),
      '020000': reply(['7E8 07 42 00 00 58 18 00 00']),
    },
  });
  const obd = new OBD(elm);
  assert.deepEqual(await obd.getSupportedPids(9), [0x02, 0x04, 0x06, 0x0a]);
  assert.deepEqual(await obd.getSupportedPids(2), [0x02, 0x04, 0x05, 0x0c, 0x0d]);
  assert.deepEqual(await obd.getSupportedPids(3), []);
  assert.deepEqual(obd.supportedByEcu, new Map(), 'only mode 01 fills supportedByEcu');
  assert.deepEqual(await new OBD(new FakeElm()).getSupportedPids(), []);
});

/** Engine 7E8 supports 05 0C 0D; 7E9 supports 0D and 1C (which the engine does not). */
const SPLIT_SUPPORT = reply(['7E8 06 41 00 08 18 00 00 AA', '7E9 06 41 00 00 08 00 10 AA']);

test('readPids: with physical addressing, PIDs only another ECU supports go to all ECUs in separate requests', async () => {
  const elm = new FakeElm({
    physical: true,
    responses: {
      '0100|all': SPLIT_SUPPORT,
      '010C050D|engine': reply(isoTp('7E8', [0x41, 0x0c, 0x1a, 0xf8, 0x05, 0x7b, 0x0d, 0x32])),
      '011C|all': reply(['7E9 03 41 1C 1D AA AA AA AA']),
    },
  });
  const obd = new OBD(elm);
  // Support unknown yet: unchanged, everything to the engine ECU.
  await obd.readPids([0x0c, 0x1c]);
  assert.deepEqual(elm.calls.map((c) => `${c.hex}|${c.scope}`), ['010C1C|engine']);

  assert.deepEqual(await obd.getSupportedPids(1), [0x05, 0x0c, 0x0d, 0x1c]);
  assert.deepEqual(obd.supportedByEcu.get('7E8'), [0x05, 0x0c, 0x0d]);
  assert.deepEqual(obd.supportedByEcu.get('7E9'), [0x0d, 0x1c]);
  elm.calls.length = 0;
  const v = await obd.readPids([0x0c, 0x1c, 0x05, 0x0d, PSEUDO.ADAPTER_VOLTAGE]);
  assert.deepEqual(elm.calls.map((c) => `${c.hex}|${c.scope ?? ''}`), ['010C050D|engine', '011C|all', 'ATRV|']);
  assert.equal(elm.calls[0].maxPayloadBytes, 8);
  // Same return shape as always.
  assert.equal(v.size, 5);
  assert.deepEqual(v.get(0x1c), { value: 29, raw: [0x1d], ecu: '7E9' });
  assert.deepEqual(v.get(0x0d), { value: 50, raw: [0x32], ecu: '7E8' });
  assert.equal(v.get(0x0c).value, 1726);
  assert.equal(v.get(0x05).value, 83);

  // Without physical addressing every ECU hears the engine requests: unchanged.
  elm.opt = { multiPid: true, responseCount: false, physical: false };
  elm.calls.length = 0;
  await obd.readPids([0x0c, 0x1c]);
  assert.deepEqual(elm.calls.map((c) => `${c.hex}|${c.scope}`), ['010C1C|engine']);
  // One PID per request (no multi-PID): still split by scope.
  elm.opt = { multiPid: false, responseCount: true, physical: true };
  elm.calls.length = 0;
  await obd.readPids([0x1c, 0x0c]);
  assert.deepEqual(elm.calls.map((c) => `${c.hex}|${c.scope}`), ['010C|engine', '011C|all']);
});

test('readPids: per-ECU routing needs the engine ECU in the support list', async () => {
  const elm = new FakeElm({
    physical: true,
    responses: { '0100|all': reply(['7E9 06 41 00 00 08 00 10 AA']) },
  });
  const obd = new OBD(elm);
  await obd.getSupportedPids(1);
  elm.calls.length = 0;
  await obd.readPids([0x0c, 0x1c]);
  assert.deepEqual(elm.calls.map((c) => `${c.hex}|${c.scope}`), ['010C1C|engine']);
  // A failed walk keeps the last known lists.
  elm.responses['0100|all'] = 'NO DATA\r\r>';
  await obd.getSupportedPids(1);
  assert.deepEqual([...obd.supportedByEcu.keys()], ['7E9']);
});

// --- DTCs --------------------------------------------------------------------------------------

test('readDtcs: CAN (count byte), engine + transmission, descriptions from dtc.js', async () => {
  const elm = new FakeElm({ responses: { '03': reply(['7E8 06 43 02 01 33 04 20 AA', '7E9 02 43 00 AA AA AA AA AA']) } });
  const res = await new OBD(elm).readDtcs('stored');
  assert.equal(res.error, null);
  assert.deepEqual(elm.calls[0], { hex: '03', scope: 'all', maxPayloadBytes: undefined, timeoutMs: undefined });
  assert.deepEqual(res.codes.map((c) => [c.code, c.ecu]), [['P0133', '7E8'], ['P0420', '7E8']]);
  assert.equal(res.codes[0].description, describeDtc('P0133').description);
  assert.ok(res.codes[0].description.length > 5);
});

test('readDtcs: CAN multi-frame list, dedupe per ECU + code, pending/permanent modes', async () => {
  const payload = [0x47, 0x05, 0x01, 0x33, 0x04, 0x20, 0x03, 0x00, 0xc1, 0x23, 0x01, 0x33];
  const elm = new FakeElm({
    responses: {
      '07': reply([...isoTp('7E8', payload), '7E9 04 47 01 01 33 AA AA AA']),
      '0A': reply(['7E8 04 4A 01 04 20 AA AA AA']),
    },
  });
  const obd = new OBD(elm);
  const pending = await obd.readDtcs('pending');
  assert.deepEqual(pending.codes.map((c) => `${c.ecu}:${c.code}`), ['7E8:P0133', '7E8:P0420', '7E8:P0300', '7E8:U0123', '7E9:P0133']);
  const permanent = await obd.readDtcs('permanent');
  assert.deepEqual(permanent.codes.map((c) => c.code), ['P0420']);
  assert.deepEqual(elm.hexCalls(), ['07', '0A']);
});

test('readDtcs: K-line (no count byte, 3 slots per message, several messages)', async () => {
  const elm = new FakeElm({
    protocol: '3',
    engineEcu: '10',
    responses: { '03': reply([kline(0x10, [0x43, 0x01, 0x33, 0x04, 0x20, 0x00, 0x00]), kline(0x10, [0x43, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00])]) },
  });
  const res = await new OBD(elm).readDtcs();
  assert.deepEqual(res.codes.map((c) => [c.code, c.ecu]), [['P0133', '10'], ['P0420', '10'], ['P0300', '10']]);
});

test('readDtcs: NO DATA, other errors and invalid kind', async () => {
  const elm = new FakeElm({ responses: { '03': 'NO DATA\r\r>', '0A': 'NO DATA\r\r>', '07': 'CAN ERROR\r\r>' } });
  const obd = new OBD(elm);
  const stored = await obd.readDtcs('stored');
  assert.deepEqual(stored.codes, []);
  assert.equal(stored.error.code, 'NO_DATA');
  assert.match(stored.error.message, /ignição/);
  const perm = await obd.readDtcs('permanent');
  assert.match(perm.error.message, /permanentes/);
  assert.equal((await obd.readDtcs('pending')).error.code, 'CAN_ERROR');
  const bad = await obd.readDtcs('whatever');
  assert.equal(bad.error.code, 'INVALID_REQUEST');
  assert.deepEqual(elm.hexCalls(), ['03', '0A', '07']);
});

test('clearDtcs: ok, NO DATA, negative response 7F 04 22, timeout', async () => {
  const ok = new FakeElm({ responses: { '04': reply(['7E8 01 44 AA AA AA AA AA AA']) } });
  assert.deepEqual(await new OBD(ok).clearDtcs(), { ok: true, error: null });
  assert.equal(ok.calls[0].scope, 'all');
  assert.ok(ok.calls[0].timeoutMs >= 5000);

  const none = await new OBD(new FakeElm({ responses: { '04': 'NO DATA\r\r>' } })).clearDtcs();
  assert.equal(none.ok, false);
  assert.equal(none.error.code, 'NO_DATA');
  assert.match(none.error.message, /ignição ligada e o motor desligado/);

  const neg = await new OBD(new FakeElm({ responses: { '04': reply(['7E8 03 7F 04 22 AA AA AA AA']) } })).clearDtcs();
  assert.equal(neg.ok, false);
  assert.equal(neg.error.code, 'NEGATIVE_RESPONSE');
  assert.equal(neg.error.nrc, 0x22);
  assert.match(neg.error.message, /motor desligado/);

  const slow = new FakeElm();
  slow.request = async () => ({ messages: [], error: makeError('TIMEOUT'), ms: 10000 });
  const t = await new OBD(slow).clearDtcs();
  assert.equal(t.error.code, 'TIMEOUT');
});

test('clearDtcs: one ECU clears and another refuses → partial, never ok', async () => {
  const elm = new FakeElm({ responses: { '04': reply(['7E8 01 44 AA AA AA AA AA AA', '7E9 03 7F 04 22 AA AA AA AA']) } });
  const res = await new OBD(elm).clearDtcs();
  assert.equal(res.ok, false);
  assert.equal(res.partial, true);
  assert.equal(res.error.code, 'PARTIAL');
  assert.equal(res.error.message,
    'A central 7E9 recusou apagar os códigos (condições não atendidas: desligue o motor e mantenha a ignição ligada). As outras centrais confirmaram o apagamento.');
  assert.equal(res.error.nrc, 0x22);
  assert.deepEqual(res.cleared, ['7E8']);
  assert.deepEqual(res.refused, [{ ecu: '7E9', nrc: 0x22 }]);

  // 7F 04 78 ("response pending") followed by the real answer is not a refusal.
  const pending = new FakeElm({
    responses: { '04': reply(['7E9 03 7F 04 78 AA AA AA AA', '7E8 01 44 AA AA AA AA AA AA', '7E9 01 44 AA AA AA AA AA AA']) },
  });
  assert.deepEqual(await new OBD(pending).clearDtcs(), { ok: true, error: null });

  // Several refusing ECUs, different reasons.
  const two = new FakeElm({
    responses: { '04': reply(['7E8 01 44 AA AA AA AA AA AA', '7E9 03 7F 04 22 AA AA AA AA', '7EA 03 7F 04 21 AA AA AA AA']) },
  });
  const r2 = await new OBD(two).clearDtcs();
  assert.equal(r2.error.code, 'PARTIAL');
  assert.match(r2.error.message, /^As centrais 7E9 e 7EA recusaram apagar os códigos \(condições não atendidas: .+; central ocupada; tente de novo em instantes\)\./);

  // Headers off: the refusing ECU cannot be named.
  const anon = new FakeElm({ headers: false, engineEcu: null, responses: { '04': reply(['44', '7F 04 22']) } });
  const r3 = await new OBD(anon).clearDtcs();
  assert.equal(r3.partial, true);
  assert.match(r3.error.message, /^Uma das centrais recusou apagar os códigos \(condições não atendidas/);
  assert.deepEqual(r3.cleared, []);
  assert.deepEqual(r3.refused, [{ ecu: null, nrc: 0x22 }]);

  // K-line: ECU = 3rd header byte.
  const kl = new FakeElm({ protocol: '3', engineEcu: '10', responses: { '04': reply([kline(0x10, [0x44]), kline(0x18, [0x7f, 0x04, 0x22])]) } });
  const r4 = await new OBD(kl).clearDtcs();
  assert.equal(r4.partial, true);
  assert.match(r4.error.message, /^A central 18 recusou/);

  // Everybody refused: as before (NEGATIVE_RESPONSE), with the refusals listed.
  const all = await new OBD(new FakeElm({ responses: { '04': reply(['7E8 03 7F 04 22 AA AA AA AA']) } })).clearDtcs();
  assert.equal(all.ok, false);
  assert.equal(all.partial, undefined);
  assert.equal(all.error.code, 'NEGATIVE_RESPONSE');
  assert.deepEqual(all.refused, [{ ecu: '7E8', nrc: 0x22 }]);
});

// --- Monitors ----------------------------------------------------------------------------------

test('decodeMonitorStatus: spark ignition, MIL, DTC count, pt-BR names', () => {
  const s = decodeMonitorStatus([0x81, 0x07, 0x65, 0x04]);
  assert.equal(s.mil, true);
  assert.equal(s.dtcCount, 1);
  assert.equal(s.ignition, 'spark');
  const byKey = Object.fromEntries(s.monitors.map((m) => [m.key, m]));
  assert.deepEqual(s.monitors.map((m) => m.key), ['misfire', 'fuelSystem', 'components', 'catalyst', 'heatedCatalyst', 'evap',
    'secondaryAir', 'acRefrigerant', 'oxygenSensor', 'oxygenSensorHeater', 'egrVvt']);
  assert.deepEqual([byKey.misfire.available, byKey.misfire.complete], [true, true]);
  assert.deepEqual([byKey.catalyst.available, byKey.catalyst.complete], [true, true]);
  assert.deepEqual([byKey.heatedCatalyst.available, byKey.heatedCatalyst.complete], [false, false]);
  assert.deepEqual([byKey.evap.available, byKey.evap.complete], [true, false]);
  assert.deepEqual([byKey.oxygenSensor.available, byKey.oxygenSensorHeater.available, byKey.egrVvt.available], [true, true, false]);
  assert.equal(byKey.misfire.name, 'Falha de ignição');
  assert.equal(byKey.fuelSystem.name, 'Sistema de combustível');
  assert.equal(byKey.components.name, 'Componentes');
  assert.equal(byKey.catalyst.name, 'Catalisador');
  assert.equal(byKey.heatedCatalyst.name, 'Catalisador aquecido');
  assert.equal(byKey.evap.name, 'Sistema EVAP');
  assert.equal(byKey.secondaryAir.name, 'Ar secundário');
  assert.equal(byKey.acRefrigerant.name, 'Gás do ar-condicionado');
  assert.equal(byKey.oxygenSensor.name, 'Sonda lambda');
  assert.equal(byKey.oxygenSensorHeater.name, 'Aquecedor da sonda');
  assert.equal(byKey.egrVvt.name, 'EGR/VVT');
  assert.equal(byKey.misfire.continuous, true);
  assert.equal(byKey.catalyst.continuous, false);
});

test('decodeMonitorStatus: compression ignition monitors', () => {
  const s = decodeMonitorStatus([0x00, 0x0f, 0xeb, 0x40]);
  assert.equal(s.ignition, 'compression');
  assert.equal(s.mil, false);
  assert.equal(s.dtcCount, 0);
  assert.deepEqual(s.monitors.map((m) => m.name), ['Falha de ignição', 'Sistema de combustível', 'Componentes', 'Catalisador NMHC', 'NOx/SCR',
    'Pressão do turbo', 'Sensor de gases de escape', 'Filtro de partículas', 'EGR/VVT']);
  const pm = s.monitors.find((m) => m.key === 'pmFilter');
  assert.deepEqual([pm.available, pm.complete], [true, false]);
  assert.ok(s.monitors.filter((m) => m.key !== 'pmFilter').every((m) => m.available && m.complete));
});

test('decodeMonitorStatus: several ECUs merged; invalid input → null', () => {
  const s = decodeMonitorStatus([[0x00, 0x07, 0x65, 0x00], [0x81, 0x01, 0x01, 0x01]]);
  assert.equal(s.mil, true);
  assert.equal(s.dtcCount, 1);
  const cat = s.monitors.find((m) => m.key === 'catalyst');
  assert.deepEqual([cat.available, cat.complete], [true, false]);
  assert.equal(decodeMonitorStatus([1, 2]), null);
  assert.equal(decodeMonitorStatus(null), null);
  assert.equal(decodeMonitorStatus([[300, 0, 0, 0]]), null);
});

test('readMonitorStatus: PID 0101 from all ECUs; null when nobody answers', async () => {
  const elm = new FakeElm({ responses: { '0101': reply(['7E8 06 41 01 81 07 65 04 AA', '7E9 06 41 01 00 01 00 00 AA']) } });
  const s = await new OBD(elm).readMonitorStatus();
  assert.equal(elm.calls[0].scope, 'all');
  assert.equal(s.mil, true);
  assert.equal(s.dtcCount, 1);
  assert.equal(s.ignition, 'spark');
  assert.equal(await new OBD(new FakeElm()).readMonitorStatus(), null);
});

// --- Freeze frame ------------------------------------------------------------------------------

test('readFreezeFrame: DTC from 020200, bitmap 020000, then each PID', async () => {
  const elm = new FakeElm({
    responses: {
      '020200': reply(['7E8 05 42 02 00 01 33 AA AA']),
      '020000': reply(['7E8 07 42 00 00 58 18 00 00']),
      '020400': reply(['7E8 04 42 04 00 3F AA AA AA']),
      '020500': reply(['7E8 04 42 05 00 7B AA AA AA']),
      '020C00': reply(['7E8 05 42 0C 00 1A F8 AA AA']),
    },
  });
  const ff = await new OBD(elm).readFreezeFrame();
  assert.equal(ff.dtc, 'P0133');
  assert.deepEqual(elm.hexCalls(), ['020200', '020000', '020400', '020500', '020C00', '020D00']);
  assert.ok(elm.calls.every((c) => c.scope === 'engine'));
  assert.deepEqual(elm.calls.map((c) => c.maxPayloadBytes), [5, 7, 4, 4, 5, 4]);
  assert.deepEqual([...ff.values.keys()], [0x04, 0x05, 0x0c, 0x0d]);
  assert.equal(ff.values.get(0x05).value, 83);
  assert.equal(ff.values.get(0x0c).value, 1726);
  assert.deepEqual(ff.values.get(0x0c).raw, [0x1a, 0xf8]);
  assert.deepEqual(ff.values.get(0x0d), { value: null, raw: [] });
});

test('readFreezeFrame: no frame (DTC 0000 or NO DATA) → null', async () => {
  assert.equal(await new OBD(new FakeElm({ responses: { '020200': reply(['7E8 05 42 02 00 00 00 AA AA']) } })).readFreezeFrame(), null);
  assert.equal(await new OBD(new FakeElm()).readFreezeFrame(), null);
});

// --- Vehicle information -----------------------------------------------------------------------

test('readVehicleInfo: CAN — VIN, calibration ID, CVN and ECU name', async () => {
  const cal = [0x49, 0x04, 0x01, ...ascii('5602894AC'), 0, 0, 0, 0, 0, 0, 0];
  const name = [0x49, 0x0a, 0x01, ...ascii('ECM'), 0x00, ...ascii('-EngineControl'), 0x00, 0x00];
  const elm = new FakeElm({
    responses: {
      '0902': reply(isoTp('7E8', [0x49, 0x02, 0x01, ...ascii(VIN)])),
      '0904': reply(isoTp('7E8', cal, 0x31)),
      '0906': reply(isoTp('7E8', [0x49, 0x06, 0x01, 0xa1, 0xb2, 0xc3, 0xd4])),
      '090A': reply(isoTp('7E8', name)),
    },
  });
  const info = await new OBD(elm).readVehicleInfo();
  assert.deepEqual(info, { vin: VIN, calibrationIds: ['5602894AC'], cvns: ['A1B2C3D4'], ecuName: 'ECM-EngineControl' });
  assert.deepEqual(elm.hexCalls(), ['0902', '0904', '0906', '090A']);
});

test('readVehicleInfo: VIN with headers off ("014 / 0: / 1: / 2:")', async () => {
  const elm = new FakeElm({
    headers: false,
    engineEcu: null,
    responses: { '0902': reply(['014', '0: 49 02 01 39 5A 5A', '1: 54 45 53 54 45 30 58', '2: 58 30 30 30 30 30 31']) },
  });
  const info = await new OBD(elm).readVehicleInfo();
  assert.equal(info.vin, VIN);
  assert.deepEqual(info.calibrationIds, []);
  assert.deepEqual(info.cvns, []);
  assert.equal(info.ecuName, null);
});

test('readVehicleInfo: non-CAN — 5 VIN messages with counters (any order), CALID in 4 messages', async () => {
  const vinBytes = [0, 0, 0, ...ascii(VIN)];
  const msgs = [];
  for (let i = 0; i < 5; i++) msgs.push(kline(0x10, [0x49, 0x02, i + 1, ...vinBytes.slice(i * 4, i * 4 + 4)]));
  const calBytes = [...ascii('5602894AC'), 0, 0, 0, 0, 0, 0, 0];
  const cals = [];
  for (let i = 0; i < 4; i++) cals.push(kline(0x10, [0x49, 0x04, i + 1, ...calBytes.slice(i * 4, i * 4 + 4)]));
  const elm = new FakeElm({
    protocol: '3',
    engineEcu: '10',
    responses: {
      '0902': reply([msgs[2], msgs[0], msgs[4], msgs[1], msgs[3], msgs[0]]),
      '0904': reply(cals),
      '0906': reply([kline(0x10, [0x49, 0x06, 0x01, 0x12, 0x34, 0x56, 0x78])]),
    },
  });
  const info = await new OBD(elm).readVehicleInfo();
  assert.equal(info.vin, VIN);
  assert.deepEqual(info.calibrationIds, ['5602894AC']);
  assert.deepEqual(info.cvns, ['12345678']);
  assert.equal(info.ecuName, null);
});

test('readVehicleInfo: engine first, falls back to all ECUs only with physical addressing', async () => {
  const vinFrames = reply(isoTp('7E8', [0x49, 0x02, 0x01, ...ascii(VIN)]));
  const phys = new FakeElm({ physical: true, responses: { '0902|engine': 'NO DATA\r\r>', '0902|all': vinFrames } });
  const info = await new OBD(phys).readVehicleInfo();
  assert.equal(info.vin, VIN);
  assert.deepEqual(phys.calls.slice(0, 2).map((c) => `${c.hex}|${c.scope}`), ['0902|engine', '0902|all']);
  const func = new FakeElm({ physical: false, responses: {} });
  await new OBD(func).readVehicleInfo();
  assert.deepEqual(func.calls.map((c) => c.scope), ['engine', 'engine', 'engine', 'engine']);
});

// --- LivePoller --------------------------------------------------------------------------------

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

const waitFor = async (cond, ms = 2000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 2));
  }
};

/** Fake ELM for the poller: advances a fake clock 300 ms per request. */
function pollerElm(overrides = {}) {
  const clock = { t: 0 };
  const elm = new FakeElm({
    responses: {
      '010C0D05': () => { clock.t += 300; return reply(isoTp('7E8', [0x41, 0x0c, 0x1a, 0xf8, 0x0d, 0x32, 0x05, 0x7b])); },
      '010C0D': () => { clock.t += 300; return reply(isoTp('7E8', [0x41, 0x0c, 0x1a, 0xf8, 0x0d, 0x32])); },
      ...overrides,
    },
  });
  const readVoltage = elm.readVoltage.bind(elm);
  elm.readVoltage = async () => { clock.t += 300; return readVoltage(); };
  return { elm, clock };
}

test('LivePoller: fast every cycle, slow every 10th, ATRV at most every 5 s (injected clock)', async () => {
  const { elm, clock } = pollerElm();
  const obd = new OBD(elm);
  const samples = [];
  const done = deferred();
  const poller = new LivePoller(obd, {
    now: () => clock.t,
    onSample: (t, values) => {
      samples.push({ t, values: new Map(values) });
      if (samples.length === 21) poller.stop().then(done.resolve);
    },
  });
  poller.setPids([0x0c, 0x0d], [0x05, PSEUDO.ADAPTER_VOLTAGE]);
  poller.start();
  await done.promise;
  assert.equal(poller.running, false);
  const calls = elm.hexCalls();
  assert.deepEqual(calls.slice(0, 4), ['010C0D05', 'ATRV', '010C0D', '010C0D']);
  assert.equal(calls.filter((c) => c === '010C0D05').length, 3); // cycles 0, 10, 20
  assert.equal(calls.filter((c) => c === 'ATRV').length, 2); // cycle 0 and cycle 20 (≥ 5 s later)
  assert.deepEqual([...samples[0].values.keys()].sort((a, b) => a - b), [0x05, 0x0c, 0x0d, PSEUDO.ADAPTER_VOLTAGE]);
  assert.equal(samples[0].values.get(0x0c), 1726);
  assert.equal(samples[0].values.get(PSEUDO.ADAPTER_VOLTAGE), 12.6);
  assert.deepEqual([...samples[1].values.keys()].sort((a, b) => a - b), [0x0c, 0x0d]);
  // Sample time = injected clock at the end of the cycle (300 ms per request).
  assert.equal(samples[0].t, 600);
  assert.equal(samples[1].t, 900);
});

test('LivePoller: stats (cycles/s, requests/s, last cycle, errors)', async () => {
  const { elm, clock } = pollerElm();
  const stats = [];
  const done = deferred();
  const poller = new LivePoller(new OBD(elm), {
    now: () => clock.t,
    onStats: (s) => {
      stats.push(s);
      if (stats.length === 5) poller.stop().then(done.resolve);
    },
  });
  poller.setPids([0x0c, 0x0d]);
  poller.start();
  await done.promise;
  const last = stats.at(-1);
  assert.equal(last.errors, 0);
  assert.equal(last.lastCycleMs, 300);
  assert.ok(Math.abs(last.cyclesPerSec - 1000 / 300) < 0.01, String(last.cyclesPerSec));
  assert.ok(Math.abs(last.requestsPerSec - 1000 / 300) < 0.01);
  assert.ok(stats[0].cyclesPerSec > 0);
});

test('LivePoller: pause() resolves after the in-flight request, nothing is sent while paused, resume() continues', async () => {
  const gate = { current: deferred() };
  const elm = new FakeElm({ responses: { '010C': () => gate.current.promise.then(() => '7E804410C1AF8AAAAAA\r\r>') } });
  const poller = new LivePoller(new OBD(elm));
  poller.setPids([0x0c]);
  poller.start();
  await waitFor(() => elm.calls.length === 1);
  let paused = false;
  const p = poller.pause().then(() => { paused = true; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(paused, false); // request still in flight
  gate.current.resolve();
  await p;
  assert.equal(paused, true);
  assert.equal(poller.paused, true);
  assert.equal(poller.running, true);
  const n = elm.calls.length;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(elm.calls.length, n);
  gate.current = { promise: Promise.resolve() };
  poller.resume();
  await waitFor(() => elm.calls.length > n + 2);
  await poller.stop();
  assert.equal(poller.running, false);
});

test('LivePoller: stop() resolves after the in-flight request; start() is a no-op while running', async () => {
  const gate = deferred();
  const elm = new FakeElm({ responses: { '010C': () => gate.promise.then(() => '7E804410C1AF8AAAAAA\r\r>') } });
  const poller = new LivePoller(new OBD(elm));
  poller.setPids([0x0c]);
  poller.start();
  poller.start();
  await waitFor(() => elm.calls.length === 1);
  let stopped = false;
  const s = poller.stop().then(() => { stopped = true; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(stopped, false);
  gate.resolve();
  await s;
  assert.equal(poller.running, false);
  assert.equal(elm.calls.length, 1);
  await poller.stop(); // idempotent
});

test('LivePoller: 5 consecutive failures → onError once (last error), keeps trying with backoff', async () => {
  const elm = new FakeElm({ responses: { '010C': 'NO DATA\r\r>' } });
  const errors = [];
  const stats = [];
  const poller = new LivePoller(new OBD(elm), { onError: (e) => errors.push(e), onStats: (s) => stats.push(s) });
  poller.setPids([0x0c]);
  poller.start();
  await waitFor(() => errors.length === 1);
  assert.equal(elm.calls.length, 5);
  assert.equal(errors[0].code, 'NO_DATA');
  const t0 = Date.now();
  await waitFor(() => elm.calls.length >= 6);
  assert.ok(Date.now() - t0 >= 150, 'backoff before the 6th request');
  assert.equal(errors.length, 1);
  assert.ok(stats.at(-1).errors >= 6);
  // Recovery resets the streak.
  elm.responses['010C'] = '7E804410C1AF8AAAAAA\r\r>';
  await waitFor(() => stats.at(-1).errors === stats.at(-2)?.errors, 3000);
  await poller.stop();
  assert.equal(poller.running, false);
});

test('LivePoller: ignition off — ATRV still answers but does not reset the streak (onError once, backoff grows, voltage delivered)', async () => {
  // Every OBD request fails while the adapter keeps answering ATRV (pin 16). The fake clock jumps
  // 6 s between cycles, so every cycle also reads the voltage.
  const clock = { t: 0 };
  const elm = new FakeElm({ voltage: 12.4, responses: { '010C': 'SEARCHING...\rUNABLE TO CONNECT\r\r>' } });
  const errors = [];
  const samples = [];
  const stats = [];
  const poller = new LivePoller(new OBD(elm), {
    now: () => clock.t,
    onError: (e) => errors.push(e),
    onSample: (t, v) => { samples.push(new Map(v)); clock.t += 6000; },
    onStats: (s) => stats.push(s),
  });
  poller.setPids([0x0c, PSEUDO.ADAPTER_VOLTAGE]);
  const count = (hex) => elm.hexCalls().filter((c) => c === hex).length;
  try {
    poller.start();
    await waitFor(() => errors.length === 1);
    assert.equal(count('010C'), 5, 'onError after 5 failed OBD requests in a row, despite the ATRV answers');
    assert.ok(count('ATRV') >= 4);
    assert.equal(errors[0].code, 'UNABLE_TO_CONNECT');
    const t0 = Date.now();
    await waitFor(() => count('010C') >= 7, 4000);
    assert.ok(Date.now() - t0 >= 600, 'backoff keeps growing (250 ms, then 500 ms)');
    assert.equal(errors.length, 1, 'onError is not repeated while the car stays silent');
  } finally {
    await poller.stop();
  }
  // The voltage is still delivered on every cycle; only the OBD failures count as errors.
  assert.equal(count('ATRV'), count('010C'));
  assert.equal(samples.length, count('010C'));
  assert.ok(samples.every((s) => s.get(PSEUDO.ADAPTER_VOLTAGE) === 12.4 && s.get(0x0c) === null));
  assert.equal(stats.at(-1).errors, count('010C'));
});

test('LivePoller: ATRV alone (no OBD PIDs polled) still counts as an answer', async () => {
  const clock = { t: 0 };
  const elm = new FakeElm({ voltage: null });
  const errors = [];
  const poller = new LivePoller(new OBD(elm), {
    now: () => clock.t,
    onError: (e) => errors.push(e),
    onSample: () => { clock.t += 6000; },
  });
  poller.setPids([PSEUDO.ADAPTER_VOLTAGE]);
  try {
    poller.start();
    await waitFor(() => errors.length === 1, 4000);
    assert.equal(errors[0].code, 'NO_VOLTAGE');
    assert.equal(elm.calls.length, 5);
    elm.voltage = 12.6; // the adapter answers again: the streak is reset, no backoff, no new error
    await waitFor(() => elm.calls.length >= 10, 4000);
  } finally {
    await poller.stop();
  }
  assert.equal(errors.length, 1);
});

test('LivePoller: with physical addressing, PIDs only another ECU supports are polled with scope "all"', async () => {
  const elm = new FakeElm({
    physical: true,
    responses: {
      '0100|all': SPLIT_SUPPORT,
      '010C|engine': '7E804410C1AF8AAAAAA\r\r>',
      '011C|all': reply(['7E9 03 41 1C 1D AA AA AA AA']),
    },
  });
  const obd = new OBD(elm);
  await obd.getSupportedPids(1);
  elm.calls.length = 0;
  const samples = [];
  const poller = new LivePoller(obd, { onSample: (t, v) => samples.push(new Map(v)) });
  poller.setPids([0x1c, 0x0c]);
  try {
    poller.start();
    await waitFor(() => samples.length >= 2);
  } finally {
    await poller.stop();
  }
  assert.deepEqual(elm.calls.slice(0, 4).map((c) => `${c.hex}|${c.scope}`), ['010C|engine', '011C|all', '010C|engine', '011C|all']);
  assert.equal(samples[0].get(0x0c), 1726);
  assert.equal(samples[0].get(0x1c), 29);
});

test('LivePoller: link drop → onError DISCONNECTED and the loop stops', async () => {
  const elm = new FakeElm({ responses: { '010C': ['7E804410C1AF8AAAAAA\r\r>', disconnected()] } });
  const errors = [];
  const samples = [];
  const poller = new LivePoller(new OBD(elm), { onError: (e) => errors.push(e), onSample: (t, v) => samples.push(v) });
  poller.setPids([0x0c]);
  poller.start();
  await waitFor(() => !poller.running);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'DISCONNECTED');
  assert.match(errors[0].message, /adaptador/);
  assert.equal(samples.length, 1);
});

test('LivePoller: setPids sanitizes (pseudo PIDs, duplicates, fast wins); idles without PIDs', async () => {
  const { elm, clock } = pollerElm({ '010C': () => { clock.t += 300; return '7E804410C1AF8AAAAAA\r\r>'; } });
  const samples = [];
  const poller = new LivePoller(new OBD(elm), { now: () => clock.t, onSample: (t, v) => samples.push(new Map(v)) });
  poller.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(elm.calls.length, 0);
  poller.setPids([0x0c, 0x0c, PSEUDO.FUEL_RATE_LH, 0x2002], [0x0c, 'x']);
  await waitFor(() => samples.length >= 2);
  await poller.stop();
  assert.ok(elm.hexCalls().every((c) => c === '010C'));
  assert.deepEqual([...samples[0].keys()], [0x0c]);
});

test('LivePoller: listener exceptions do not stop the loop; constructor validates', async () => {
  const { elm, clock } = pollerElm();
  let n = 0;
  const poller = new LivePoller(new OBD(elm), {
    now: () => clock.t,
    onSample: () => { n++; throw new Error('ui bug'); },
    onStats: () => { throw new Error('ui bug'); },
  });
  poller.setPids([0x0c, 0x0d]);
  poller.start();
  await waitFor(() => n >= 3);
  await poller.stop();
  assert.throws(() => new LivePoller(null), TypeError);
  assert.throws(() => new LivePoller({}), TypeError);
});

// --- End to end through the real driver --------------------------------------------------------

class MiniTransport {
  constructor(script) {
    this.kind = 'sim';
    this.label = 'Teste';
    this.isOpen = false;
    this.script = script;
    this.writes = [];
  }

  async open() { this.isOpen = true; }

  async close() { this.isOpen = false; if (this._close) this._close(); }

  onData(fn) { this._data = fn; }

  onClose(fn) { this._close = fn; }

  async write(text) {
    this.writes.push(text);
    const cmd = text.slice(0, -1);
    const r = Object.prototype.hasOwnProperty.call(this.script, cmd) ? this.script[cmd] : '?\r\r>';
    const out = typeof r === 'function' ? r(this) : r;
    // Deliver in two chunks, like Bluetooth often does.
    const mid = Math.floor(out.length / 2);
    setTimeout(() => this._data(out.slice(0, mid)), 1);
    setTimeout(() => this._data(out.slice(mid)), 2);
  }
}

test('end to end (reference car, CAN 11-bit 500k): init then readPids uses 7E0 + count digit + multi-PID', async () => {
  const E8 = '7E8064100BE3FA813AA\r';
  const script = {
    ATZ: 'ATZ\r\r\rELM327 v1.5\r\r>',
    ATE0: 'ATE0\rOK\r\r>', ATL0: 'OK\r\r>', ATS0: 'OK\r\r>', ATH1: 'OK\r\r>', ATAT1: 'OK\r\r>', ATSP0: 'OK\r\r>',
    ATDPN: 'A6\r\r>', ATDP: 'AUTO, ISO 15765-4 (CAN 11/500)\r\r>', ATRV: '14.1V\r\r>',
    ATSH7E0: (t) => { t.header = '7E0'; return 'OK\r\r>'; },
    '0100': (t) => (t.header === '7E0' ? `${E8}\r>` : `SEARCHING...\r${E8}7E906410098000001AA\r\r>`),
    '01001': `${E8}\r>`,
    '010C0D051': '7E81008410C1AF80D32\r7E821057BAAAAAAAAAA\r\r>',
    '010C0D0504110B1': `${isoTp('7E8', [0x41, 0x0c, 0x1a, 0xf8, 0x0d, 0x32, 0x05, 0x7b, 0x04, 0x3f, 0x11, 0x26, 0x0b, 0x21]).map((l) => l.replace(/ /g, '')).join('\r')}\r\r>`,
  };
  const t = new MiniTransport(script);
  const elm = new ELM327(t, { timeouts: { command: 300, request: 300, search: 800, reset: 300, resync: 20, settle: 0 } });
  await elm.open();
  const res = await elm.init();
  assert.equal(res.connected, true);
  assert.deepEqual(res.optimizations, { multiPid: true, responseCount: true, physical: true });
  t.writes.length = 0;
  const v = await new OBD(elm).readPids([0x0c, 0x0d, 0x05, 0x04, 0x11, 0x0b, PSEUDO.ADAPTER_VOLTAGE]);
  assert.deepEqual(t.writes, ['010C0D0504110B1\r', 'ATRV\r']);
  assert.equal(v.get(0x0c).value, 1726);
  assert.equal(v.get(0x0d).value, 50);
  assert.equal(v.get(0x0b).value, 33);
  assert.equal(v.get(PSEUDO.ADAPTER_VOLTAGE).value, 14.1);
  await elm.close();
});

test('end to end: with 7E0 addressing, a PID only 7E9 supports is asked through 7DF without the count digit', async () => {
  const E8 = '7E8064100BE3FA813AA\r'; // engine: no PID 0A
  const E9 = '7E906410098400001AA\r'; // 7E9: 01 04 05 0A 20
  const script = {
    ATZ: 'ATZ\r\r\rELM327 v1.5\r\r>',
    ATE0: 'ATE0\rOK\r\r>', ATL0: 'OK\r\r>', ATS0: 'OK\r\r>', ATH1: 'OK\r\r>', ATAT1: 'OK\r\r>', ATSP0: 'OK\r\r>',
    ATDPN: 'A6\r\r>', ATDP: 'AUTO, ISO 15765-4 (CAN 11/500)\r\r>', ATRV: '12.6V\r\r>',
    ATSH7E0: (t) => { t.header = '7E0'; return 'OK\r\r>'; },
    ATSH7DF: (t) => { t.header = '7DF'; return 'OK\r\r>'; },
    '0100': (t) => (t.header === '7E0' ? `${E8}\r>` : `${E8}${E9}\r>`),
    '01001': `${E8}\r>`,
    '010C0D051': '7E81008410C1AF80D32\r7E821057BAAAAAAAAAA\r\r>',
    '0120': 'NO DATA\r\r>',
    '010C1': (t) => (t.header === '7E0' ? '7E804410C1AF8AAAAAA\r\r>' : '?\r\r>'),
    '010A': (t) => (t.header === '7DF' ? '7E903410A64AAAAAAAA\r\r>' : 'NO DATA\r\r>'),
  };
  const t = new MiniTransport(script);
  const elm = new ELM327(t, { timeouts: { command: 300, request: 300, search: 800, reset: 300, resync: 20, settle: 0 } });
  await elm.open();
  const res = await elm.init();
  assert.deepEqual(res.optimizations, { multiPid: true, responseCount: true, physical: true });
  const obd = new OBD(elm);
  assert.ok((await obd.getSupportedPids(1)).includes(0x0a));
  assert.ok(!obd.supportedByEcu.get('7E8').includes(0x0a));
  t.writes.length = 0;
  const v = await obd.readPids([0x0c, 0x0a]);
  assert.deepEqual(t.writes, ['ATSH7E0\r', '010C1\r', 'ATSH7DF\r', '010A\r']);
  assert.deepEqual(v.get(0x0c), { value: 1726, raw: [0x1a, 0xf8], ecu: '7E8' });
  assert.deepEqual(v.get(0x0a), { value: 300, raw: [0x64], ecu: '7E9' });
  await elm.close();
});
