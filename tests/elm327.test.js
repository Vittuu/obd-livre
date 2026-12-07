// Tests for js/elm/elm327.js and js/elm/identify.js with a scripted fake Transport: command →
// canned reply with exact ELM327 framing, chunked delivery, echo, \r\n, NUL bytes, timeouts and late
// prompts. No simulator, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ELM327, ElmError, DEFAULT_TIMEOUTS } from '../js/elm/elm327.js';
import { identifyAdapter, compareVersions, OFFICIAL_VERSIONS, ADAPTER_TESTS } from '../js/elm/identify.js';
import { PROTOCOL_NAMES } from '../js/elm/parse.js';
import { useVirtualClock } from './virtual-clock.js';

// Every test here is about timing (replies vs. timeouts, late prompts vs. the resync window): run them
// on a virtual clock so the order of events never depends on how busy the machine is.
useVirtualClock();

const FAST = { command: 150, request: 200, search: 600, reset: 120, resync: 40, settle: 0 };

/**
 * Scripted transport. script[cmd] (cmd = text written without the trailing \r) is:
 *  - a string: the full raw reply (echo, CRs and '>' included);
 *  - null: no reply at all;
 *  - { text, delay, chunkSize, chunkDelay, late, lateDelay }: reply options ('late' is sent later);
 *  - a function (cmd, transport) returning one of the above;
 *  - an array: consumed in order, the last entry repeats.
 * Unknown commands answer '?\r\r>'.
 */
class ScriptTransport {
  constructor(script = {}, { delay = 1, chunkSize = 0, chunkDelay = 0 } = {}) {
    this.kind = 'sim';
    this.label = 'Teste';
    this.isOpen = false;
    this.writes = [];
    this.state = {};
    this.script = { ...script };
    this.delay = delay;
    this.chunkSize = chunkSize;
    this.chunkDelay = chunkDelay;
    this._data = null;
    this._close = null;
    this._timers = new Set();
  }

  async open() { this.isOpen = true; }

  async close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
    if (this._close) this._close();
  }

  onData(fn) { this._data = fn; }

  onClose(fn) { this._close = fn; }

  /** Simulates the link dropping (onClose fires). */
  drop() { return this.close(); }

  async write(text) {
    if (!this.isOpen) throw new Error('porta fechada');
    this.writes.push(text);
    const cmd = text.endsWith('\r') ? text.slice(0, -1) : text;
    let entry = Object.prototype.hasOwnProperty.call(this.script, cmd) ? this.script[cmd] : '?\r\r>';
    if (Array.isArray(entry)) entry = entry.length > 1 ? entry.shift() : entry[0];
    if (typeof entry === 'function') entry = entry(cmd, this);
    if (entry === null || entry === undefined) return;
    const spec = typeof entry === 'string' ? { text: entry } : entry;
    this.emit(spec.text || '', spec.delay ?? this.delay, spec.chunkSize ?? this.chunkSize, spec.chunkDelay ?? this.chunkDelay);
    if (spec.late) this.emit(spec.late, spec.lateDelay ?? 50, 0, 0);
  }

  emit(text, delay, chunkSize = 0, chunkDelay = 0) {
    if (!text) return;
    const parts = [];
    if (chunkSize > 0) for (let i = 0; i < text.length; i += chunkSize) parts.push(text.slice(i, i + chunkSize));
    else parts.push(text);
    let t = delay;
    for (const p of parts) {
      const id = setTimeout(() => {
        this._timers.delete(id);
        if (this.isOpen && this._data) this._data(p);
      }, t);
      this._timers.add(id);
      t += chunkDelay;
    }
  }

  cmds() { return this.writes.map((w) => w.replace(/\r$/, '')); }
}

async function makeElm(script, { transport = {}, timeouts = FAST, onLog } = {}) {
  const t = new ScriptTransport(script, transport);
  const log = [];
  const elm = new ELM327(t, { timeouts, onLog: onLog || ((dir, text) => log.push([dir, text])) });
  await elm.open();
  return { t, elm, log };
}

// Canonical CAN 11-bit replies (H1, S0): engine 7E8, transmission 7E9.
const E8_0100 = '7E8064100BE3FA813AA\r';
const E9_0100 = '7E906410098000001AA\r';
const E8_MULTI = '7E81008410C1AF80D32\r7E821057BAAAAAAAAAA\r'; // 41 0C 1A F8 0D 32 05 7B (multi-frame)
const SUPPORTED_E8 = [0x01, 0x03, 0x04, 0x05, 0x06, 0x07, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x13, 0x15, 0x1c, 0x1f, 0x20];

/** Script for the reference car: CAN 11-bit 500k (protocol 6), genuine-like adapter, 7E8 + 7E9. */
function car6(overrides = {}) {
  return {
    ATZ: 'ATZ\r\r\rELM327 v1.5\r\r>',
    ATE0: 'ATE0\rOK\r\r>',
    ATL0: 'OK\r\r>',
    ATS0: 'OK\r\r>',
    ATH1: 'OK\r\r>',
    ATH0: 'OK\r\r>',
    ATAT1: 'OK\r\r>',
    ATSP0: 'OK\r\r>',
    ATSP6: 'OK\r\r>',
    ATDPN: 'A6\r\r>',
    ATDP: 'AUTO, ISO 15765-4 (CAN 11/500)\r\r>',
    ATRV: '12.6V\r\r>',
    ATI: 'ELM327 v1.5\r\r>',
    ATSH7E0: (cmd, t) => { t.state.header = '7E0'; return 'OK\r\r>'; },
    ATSH7DF: (cmd, t) => { t.state.header = '7DF'; return 'OK\r\r>'; },
    '0100': (cmd, t) => {
      const search = t.state.searched ? '' : 'SEARCHING...\r';
      t.state.searched = true;
      return search + (t.state.header === '7E0' ? E8_0100 : E8_0100 + E9_0100) + '\r>';
    },
    '01001': (cmd, t) => (t.state.header === '7E0' ? `${E8_0100}\r>` : '?\r\r>'),
    '010C0D051': (cmd, t) => (t.state.header === '7E0' ? `${E8_MULTI}\r>` : '?\r\r>'),
    '010C0D05': `${E8_MULTI}\r>`,
    '010C1': '7E804410C1AF8AAAAAA\r\r>',
    '010C': '7E804410C1AF8AAAAAA\r\r>',
    '010D1': '7E803410D32AAAAAAAA\r\r>',
    '010D': '7E803410D32AAAAAAAA\r\r>',
    ...overrides,
  };
}

const INIT_WRITES_CAR6 = ['ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATAT1', 'ATSP0', '0100', 'ATDPN', 'ATDP',
  'ATSH7E0', '0100', '01001', '010C0D051', 'ATRV'];

function assertNoBareCr(writes) {
  for (const w of writes) assert.match(w, /^[\x20-\x7E]+\r$/, JSON.stringify(w));
}

// --- Basics ------------------------------------------------------------------------------------

test('constructor validates the transport; DEFAULT_TIMEOUTS documented', () => {
  assert.throws(() => new ELM327(null), TypeError);
  assert.throws(() => new ELM327({ write() {} }), TypeError);
  assert.equal(DEFAULT_TIMEOUTS.reset, 5000);
  assert.equal(DEFAULT_TIMEOUTS.search, 25000);
  assert.equal(DEFAULT_TIMEOUTS.command, 2500);
});

test('send: queue keeps order even when earlier replies are slower', async () => {
  const { t, elm } = await makeElm({
    AT1: { text: 'ONE\r\r>', delay: 40 },
    AT2: { text: 'TWO\r\r>', delay: 5 },
    AT3: { text: 'THREE\r\r>', delay: 1 },
  });
  const [a, b, c] = await Promise.all([elm.send('AT1'), elm.send('AT2'), elm.send('AT3')]);
  assert.deepEqual(t.cmds(), ['AT1', 'AT2', 'AT3']);
  assert.deepEqual([a.lines, b.lines, c.lines], [['ONE'], ['TWO'], ['THREE']]);
  assert.ok(a.ok && b.ok && c.ok);
  assert.equal(typeof a.ms, 'number');
  assert.match(a.raw, /ONE\r\r>$/);
});

test('send: echo removed (normalized compare), \\r\\n line ends and NUL bytes', async () => {
  const { elm } = await makeElm({
    'at i': 'at i\r\nELM327 v1.5\r\n\r\n>',
    '01 0C': '01 0C\r\x0041 0C 1A F8 \x00\r\r>',
    ATE0: 'ATE0\rOK\r\r>',
  });
  assert.deepEqual((await elm.send('at i')).lines, ['ELM327 v1.5']);
  assert.deepEqual((await elm.send('01 0C')).lines, ['41 0C 1A F8']);
  const r = await elm.send('ATE0');
  assert.deepEqual(r.lines, ['OK']);
  assert.equal(r.ok, true);
});

test('send: chunked delivery (1 to 3 characters per chunk)', async () => {
  const reply = 'SEARCHING...\r7E8064100BE3FA813AA\r7E906410098000001AA\r\r>';
  const { elm } = await makeElm({ '0100': { text: reply, chunkSize: 2, chunkDelay: 1 }, ATDPN: 'A6\r\r>' }, { timeouts: { ...FAST, command: 1000 } });
  const r = await elm.send('0100');
  assert.deepEqual(r.lines, ['SEARCHING...', '7E8064100BE3FA813AA', '7E906410098000001AA']);
  const one = await makeElm({ ATI: { text: 'ELM327 v1.5\r\r>', chunkSize: 1, chunkDelay: 1 } });
  assert.deepEqual((await one.elm.send('ATI')).lines, ['ELM327 v1.5']);
});

test('send: never writes a bare \\r or multi-line commands', async () => {
  const { t, elm } = await makeElm({});
  for (const bad of ['', '   ', '\r', '\r\n']) {
    const r = await elm.send(bad);
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'EMPTY_COMMAND');
  }
  for (const bad of ['ATZ\rATE0', 'ATZ\nATE0', 'AT\x00Z', 'ATÇ']) {
    const r = await elm.send(bad);
    assert.equal(r.error.code, 'INVALID_COMMAND', JSON.stringify(bad));
  }
  assert.deepEqual(t.writes, []);
  await elm.send('  ati  ');
  assert.deepEqual(t.writes, ['ati\r']);
});

test('send: error replies → ok false with pt-BR error', async () => {
  const { elm } = await makeElm({ ATXX: '?\r\r>', '0105': 'NO DATA\r\r>', '0100': 'SEARCHING...\rUNABLE TO CONNECT\r\r>' });
  assert.equal((await elm.send('ATXX')).error.code, 'UNKNOWN_COMMAND');
  assert.equal((await elm.send('0105')).error.code, 'NO_DATA');
  const r = await elm.send('0100');
  assert.equal(r.error.code, 'UNABLE_TO_CONNECT');
  assert.match(r.error.message, /ignição/);
});

test('timeout → TIMEOUT; the late reply is discarded before the next command', async () => {
  const { t, elm } = await makeElm({
    '0105': { text: 'NO DA', late: 'TA\r\r>', lateDelay: 70 },
    ATRV: '12.6V\r\r>',
  }, { timeouts: { ...FAST, command: 40, resync: 300 } });
  const a = await elm.send('0105');
  assert.equal(a.ok, false);
  assert.equal(a.error.code, 'TIMEOUT');
  assert.match(a.error.message, /outro app/);
  const b = await elm.send('ATRV');
  assert.deepEqual(b.lines, ['12.6V']);
  assert.equal(b.ok, true);
  assert.deepEqual(t.cmds(), ['0105', 'ATRV']);
});

// Timeline (virtual ms after writing 0105): 40 timeout → resync waits 10 ms → 50 ATRV written →
// 90 the late, empty '>' lands while ATRV waits (must be skipped, not taken as ATRV's reply) → 250 the
// real ATRV reply. On the real clock a stall of ~50 ms collapsed 40/50/90 and the '>' landed during
// the resync instead, so the path under test never ran.
test('timeout: an empty late ">" arriving during the next command is skipped', async () => {
  const { elm, log } = await makeElm({
    '0105': { text: '', late: '>', lateDelay: 90 },
    ATRV: { text: '12.6V\r\r>', delay: 200 },
  }, { timeouts: { ...FAST, command: 40, resync: 10 } });
  assert.equal((await elm.send('0105')).error.code, 'TIMEOUT');
  const b = await elm.send('ATRV', { timeoutMs: 600 });
  assert.equal(b.ok, true);
  assert.deepEqual(b.lines, ['12.6V']);
  assert.ok(log.some(([dir, text]) => dir === 'info' && /atrasado/.test(text)));
});

test('"SEARCHING..." extends the timeout up to the search timeout', async () => {
  const { elm } = await makeElm({
    '0100': [{ text: 'SEARCHING...\r', delay: 1, late: '7E8064100BE3FA813AA\r\r>', lateDelay: 150 }],
  }, { timeouts: { ...FAST, search: 1000 } });
  const r = await elm.send('0100', { timeoutMs: 50 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.lines, ['SEARCHING...', '7E8064100BE3FA813AA']);
});

test('link drop: pending and later commands reject with DISCONNECTED', async () => {
  const { t, elm } = await makeElm({ '0100': null });
  const pending = elm.send('0100', { timeoutMs: 5000 });
  setTimeout(() => t.drop(), 10);
  await assert.rejects(pending, (err) => err instanceof ElmError && err.code === 'DISCONNECTED' && /conexão/.test(err.message));
  assert.equal(elm.isOpen, false);
  await assert.rejects(elm.send('ATI'), { code: 'DISCONNECTED' });
  await assert.rejects(elm.request('010C'), { code: 'DISCONNECTED' });
  await assert.rejects(elm.init(), { code: 'DISCONNECTED' });
});

test('close(): idempotent, never throws, rejects queued commands', async () => {
  const { elm } = await makeElm({ ATI: { text: 'ELM327 v1.5\r\r>', delay: 50 } });
  const p = elm.send('ATI');
  await elm.close();
  await elm.close();
  await assert.rejects(p, { code: 'DISCONNECTED' });
  assert.equal(elm.isOpen, false);
});

test('readVoltage parses ATRV; null on errors', async () => {
  const { elm } = await makeElm({ ATRV: ['12.6V\r\r>', '?\r\r>'] });
  assert.equal(await elm.readVoltage(), 12.6);
  assert.equal(await elm.readVoltage(), null);
});

test('onLog receives tx and rx', async () => {
  const { elm, log } = await makeElm({ ATI: 'ELM327 v1.5\r\r>' });
  await elm.send('ATI');
  assert.deepEqual(log.slice(0, 2), [['tx', 'ATI'], ['rx', 'ELM327 v1.5']]);
});

// --- init --------------------------------------------------------------------------------------

test('init: reference car (protocol 6, 7E8 + 7E9) — physical, count digit and multi-PID verified', async () => {
  const { t, elm } = await makeElm(car6());
  const steps = [];
  const res = await elm.init({ onStep: (key, info) => steps.push([key, info]) });

  assert.deepEqual(t.cmds(), INIT_WRITES_CAR6);
  assertNoBareCr(t.writes);
  assert.equal(res.adapterId, 'ELM327 v1.5');
  assert.equal(res.version, '1.5');
  assert.equal(res.connected, true);
  assert.equal(res.error, null);
  assert.deepEqual(res.protocol, { code: '6', name: PROTOCOL_NAMES['6'], auto: true, description: 'AUTO, ISO 15765-4 (CAN 11/500)' });
  assert.deepEqual(res.ecus, ['7E8', '7E9']);
  assert.equal(res.engineEcu, '7E8');
  assert.deepEqual(res.supported01, SUPPORTED_E8);
  assert.deepEqual(res.optimizations, { multiPid: true, responseCount: true, physical: true });
  assert.deepEqual(res.capabilities, { multiPid: true, responseCount: true, physical: true });
  assert.equal(res.voltage, 12.6);
  assert.equal(res.headers, true);
  assert.deepEqual(res.notes, []);

  assert.deepEqual(steps.map(([k]) => k), ['reset', 'configure', 'search', 'protocol', 'ecus', 'optimize', 'voltage', 'done']);
  for (const [, info] of steps) assert.ok(['running', 'ok', 'warn', 'error'].includes(info.status));
  assert.match(steps[2][1].message, /20 s/);
  assert.deepEqual(steps[4][1].ecus, ['7E8', '7E9']);
  assert.equal(steps[6][1].voltage, 12.6);
  assert.equal(steps[7][1].result, res);

  assert.equal(elm.protocol, '6');
  assert.equal(elm.isCan, true);
  assert.equal(elm.headers, true);
  assert.equal(elm.engineEcu, '7E8');
  assert.equal(elm.capabilities.countMultiFrame, true);
  assert.deepEqual(elm.initChecks, { ATS0: true, ATH1: true, ATAT1: true, countDigit: true });
});

test('request after init: physical + count digit, 7DF for scope "all", lazy switch back, no redundant ATSH', async () => {
  const { t, elm } = await makeElm(car6());
  await elm.init();
  t.writes.length = 0;

  const rpm = await elm.request('010C');
  assert.deepEqual(rpm.messages, [{ ecu: '7E8', bytes: [0x41, 0x0c, 0x1a, 0xf8] }]);
  assert.equal(rpm.error, null);
  const all = await elm.request('0100', { scope: 'all' });
  assert.deepEqual(all.messages.map((m) => m.ecu), ['7E8', '7E9']);
  const spd = await elm.request('010D');
  assert.deepEqual(spd.messages, [{ ecu: '7E8', bytes: [0x41, 0x0d, 0x32] }]);
  await elm.request('010D');
  assert.deepEqual(t.cmds(), ['010C1', 'ATSH7DF', '0100', 'ATSH7E0', '010D1', '010D1']);
  assertNoBareCr(t.writes);
});

test('request: multi-PID with the count digit still uses 1 (multi-frame reply)', async () => {
  const { t, elm } = await makeElm(car6());
  await elm.init();
  t.writes.length = 0;
  const r = await elm.request('010C0D05', { maxPayloadBytes: 8 });
  assert.deepEqual(t.cmds(), ['010C0D051']);
  assert.deepEqual(r.messages[0].bytes, [0x41, 0x0c, 0x1a, 0xf8, 0x0d, 0x32, 0x05, 0x7b]);
});

test('request: count digit only for modes 01/02 (not 09, not 03)', async () => {
  const { t, elm } = await makeElm(car6({
    '0902': '7E81014490201395A5A\r7E82154455354453058\r7E82258303030303031\r\r>',
  }));
  await elm.init();
  t.writes.length = 0;
  const r = await elm.request('0902');
  assert.deepEqual(t.cmds(), ['0902']);
  assert.equal(r.messages[0].bytes.length, 20);
});

test('setOptimizations: disabling physical reverts to 7DF lazily; cannot force what init did not verify', async () => {
  const { t, elm } = await makeElm(car6());
  await elm.init();
  t.writes.length = 0;
  elm.setOptimizations({ physical: false });
  assert.deepEqual(elm.optimizations, { multiPid: true, responseCount: false, physical: false });
  await elm.request('010C');
  assert.deepEqual(t.cmds(), ['ATSH7DF', '010C']);
  elm.setOptimizations({ physical: true });
  t.writes.length = 0;
  await elm.request('010C');
  assert.deepEqual(t.cmds(), ['ATSH7E0', '010C1']);

  const other = await makeElm(car6({ '01001': '?\r\r>' }));
  await other.elm.init();
  other.elm.setOptimizations({ physical: true, responseCount: true, multiPid: true });
  assert.deepEqual(other.elm.optimizations, { multiPid: true, responseCount: false, physical: false });
});

test('setOptimizations before init: kept across init(); capabilities verified anyway; the step says what the user turned off', async () => {
  const { t, elm } = await makeElm(car6());
  elm.setOptimizations({ physical: false });
  assert.deepEqual(elm.optimizations, { multiPid: false, responseCount: false, physical: false }); // nothing verified yet
  const steps = [];
  const res = await elm.init({ onStep: (k, info) => steps.push([k, info]) });
  assert.deepEqual(t.cmds(), INIT_WRITES_CAR6, 'everything is still tested');
  assert.deepEqual(res.capabilities, { multiPid: true, responseCount: true, physical: true });
  assert.deepEqual(res.optimizations, { multiPid: true, responseCount: false, physical: false });
  assert.deepEqual(elm.optimizations, res.optimizations);
  const opt = steps.find(([k]) => k === 'optimize')[1];
  assert.equal(opt.message, 'Ativas: vários sensores por pedido. Desativada nas configurações: endereço direto da central do motor (a resposta imediata depende do endereço direto).');
  assert.deepEqual(opt.requested, { multiPid: true, responseCount: true, physical: false });
  assert.deepEqual(opt.capabilities, res.capabilities);
  assert.deepEqual(opt.optimizations, res.optimizations);
  t.writes.length = 0;
  await elm.request('010C');
  assert.deepEqual(t.cmds(), ['ATSH7DF', '010C']);

  // Turned back on before the next init on the same link: it comes back.
  elm.setOptimizations({ physical: true });
  const again = await elm.init();
  assert.deepEqual(again.optimizations, { multiPid: true, responseCount: true, physical: true });
  t.writes.length = 0;
  await elm.request('010C');
  assert.deepEqual(t.cmds(), ['010C1']);
});

test('init: everything turned off by the user → the step says so instead of "nothing worked"', async () => {
  const { elm } = await makeElm(car6());
  elm.setOptimizations({ multiPid: false, responseCount: false, physical: false });
  const steps = [];
  const res = await elm.init({ onStep: (k, info) => steps.push([k, info]) });
  assert.deepEqual(res.optimizations, { multiPid: false, responseCount: false, physical: false });
  assert.deepEqual(res.capabilities, { multiPid: true, responseCount: true, physical: true });
  const { message } = steps.find(([k]) => k === 'optimize')[1];
  assert.equal(message, 'Desativadas nas configurações: vários sensores por pedido, endereço direto da central do motor e resposta imediata. A leitura segue no modo normal.');

  // Turned off by the user + the rest failed with this adapter.
  const clone = await makeElm(car6({ '01001': '?\r\r>' }));
  clone.elm.setOptimizations({ multiPid: false });
  const cloneSteps = [];
  const r2 = await clone.elm.init({ onStep: (k, info) => cloneSteps.push([k, info]) });
  assert.deepEqual(r2.optimizations, { multiPid: false, responseCount: false, physical: false });
  assert.deepEqual(r2.capabilities, { multiPid: true, responseCount: false, physical: false });
  assert.equal(cloneSteps.find(([k]) => k === 'optimize')[1].message,
    'Desativada nas configurações: vários sensores por pedido. As demais não funcionaram com este adaptador; a leitura segue no modo normal.');

  // Nothing turned off and nothing worked: the old message.
  const bad = await makeElm(car6({ '01001': '?\r\r>', '010C0D05': '7E804410C1AF8AAAAAA\r\r>' }));
  const badSteps = [];
  await bad.elm.init({ onStep: (k, info) => badSteps.push([k, info]) });
  assert.match(badSteps.find(([k]) => k === 'optimize')[1].message, /^Nenhuma otimização funcionou/);
});

test('init again on the same link re-tests what was lowered at run time', async () => {
  const { t, elm } = await makeElm(car6());
  await elm.init();
  t.script['010C1'] = ['?\r\r>', '7E804410C1AF8AAAAAA\r\r>'];
  await elm.request('010C');
  assert.equal(elm.optimizations.responseCount, false);
  assert.equal(elm.capabilities.responseCount, false);
  const res = await elm.init();
  assert.deepEqual(res.capabilities, { multiPid: true, responseCount: true, physical: true });
  assert.deepEqual(res.optimizations, { multiPid: true, responseCount: true, physical: true });
  t.writes.length = 0;
  await elm.request('010C');
  assert.deepEqual(t.cmds(), ['010C1']);
});

test('init: count digit rejected ("?") → physical and count disabled, back to 7DF, multi-PID tested without digit', async () => {
  const { t, elm } = await makeElm(car6({ '01001': '?\r\r>' }));
  const res = await elm.init();
  assert.deepEqual(t.cmds(), ['ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATAT1', 'ATSP0', '0100', 'ATDPN', 'ATDP',
    'ATSH7E0', '0100', '01001', 'ATSH7DF', '010C0D05', 'ATRV']);
  assert.deepEqual(res.optimizations, { multiPid: true, responseCount: false, physical: false });
  assert.equal(res.connected, true);
  assert.ok(res.notes.some((n) => /dígito de quantidade/.test(n)));
  assert.equal(elm.initChecks.countDigit, false);
  t.writes.length = 0;
  await elm.request('010C');
  assert.deepEqual(t.cmds(), ['010C']);
});

test('init: physical addressing ignored by the adapter (both ECUs still answer) → disabled', async () => {
  const { elm } = await makeElm(car6({
    '0100': (cmd, t) => {
      const search = t.state.searched ? '' : 'SEARCHING...\r';
      t.state.searched = true;
      return `${search}${E8_0100}${E9_0100}\r>`;
    },
  }));
  const res = await elm.init();
  assert.equal(res.optimizations.physical, false);
  assert.equal(res.optimizations.responseCount, false);
  assert.ok(res.notes.some((n) => /endereçamento direto/.test(n)));
});

test('init: count digit not honoured for multi-frame replies → digit only for single-frame requests', async () => {
  const { t, elm } = await makeElm(car6({
    '010C0D051': '7E81008410C1AF80D32\r\r>', // only the first frame: the adapter stopped after "1 line"
  }));
  const res = await elm.init();
  assert.deepEqual(res.optimizations, { multiPid: true, responseCount: true, physical: true });
  assert.equal(elm.capabilities.countMultiFrame, false);
  assert.ok(t.cmds().includes('010C0D05'));
  t.writes.length = 0;
  await elm.request('010C0D05', { maxPayloadBytes: 8 });
  await elm.request('010C', { maxPayloadBytes: 4 });
  await elm.request('010D');
  assert.deepEqual(t.cmds(), ['010C0D05', '010C1', '010D']);
});

test('init: multi-PID not supported by the ECU → multiPid false', async () => {
  const { elm } = await makeElm(car6({
    '010C0D051': '7E804410C1AF8AAAAAA\r\r>',
    '010C0D05': '7E804410C1AF8AAAAAA\r\r>',
  }));
  const res = await elm.init();
  assert.equal(res.optimizations.multiPid, false);
  assert.ok(res.notes.some((n) => /um sensor por vez/.test(n)));
});

test('init: UNABLE TO CONNECT → connected false, adapter id and voltage still returned', async () => {
  const { t, elm } = await makeElm(car6({ '0100': 'SEARCHING...\rUNABLE TO CONNECT\r\r>', ATRV: '12.4V\r\r>' }));
  const steps = [];
  const res = await elm.init({ onStep: (k, info) => steps.push([k, info]) });
  assert.equal(res.connected, false);
  assert.equal(res.error.code, 'UNABLE_TO_CONNECT');
  assert.match(res.error.message, /ignição/);
  assert.equal(res.adapterId, 'ELM327 v1.5');
  assert.equal(res.voltage, 12.4);
  assert.equal(res.protocol, null);
  assert.deepEqual(res.ecus, []);
  assert.deepEqual(t.cmds(), ['ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATAT1', 'ATSP0', '0100', 'ATRV']);
  const search = steps.filter(([k]) => k === 'search');
  assert.equal(search.at(-1)[1].status, 'error');
  assert.equal(steps.at(-1)[0], 'done');
  assert.equal(steps.at(-1)[1].status, 'error');
});

test('init: each car-side failure is reported (BUS INIT, NO DATA, CAN ERROR, TIMEOUT)', async () => {
  const table = [
    ['BUS INIT: ...ERROR\r\r>', 'BUS_INIT_ERROR'],
    ['NO DATA\r\r>', 'NO_DATA'],
    ['CAN ERROR\r\r>', 'CAN_ERROR'],
    [null, 'TIMEOUT'],
  ];
  for (const [reply, code] of table) {
    const { elm } = await makeElm(car6({ '0100': reply }));
    const res = await elm.init();
    assert.equal(res.connected, false, code);
    assert.equal(res.error.code, code);
    assert.equal(res.adapterId, 'ELM327 v1.5');
  }
});

test('init: fixed protocol that fails is retried once with ATSP0', async () => {
  const { t, elm } = await makeElm(car6({
    ATSP8: 'OK\r\r>',
    '0100': ['NO DATA\r\r>', `SEARCHING...\r${E8_0100}\r>`, `${E8_0100}\r>`],
  }));
  const steps = [];
  const res = await elm.init({ protocol: '8', optimize: false, onStep: (k, info) => steps.push([k, info]) });
  assert.deepEqual(t.cmds().slice(6, 11), ['ATSP8', '0100', 'ATSP0', '0100', 'ATDPN']);
  assert.equal(res.connected, true);
  assert.equal(res.protocol.code, '6');
  assert.ok(res.notes.some((n) => /busca automática/.test(n)));
  assert.equal(steps.filter(([k]) => k === 'search').length, 2);
});

test('init: fixed protocol rejected by the adapter ("?") → automatic search', async () => {
  const { t, elm } = await makeElm(car6({ ATSPC: '?\r\r>' }));
  const res = await elm.init({ protocol: 'C', optimize: false });
  assert.deepEqual(t.cmds().slice(6, 9), ['ATSPC', 'ATSP0', '0100']);
  assert.equal(res.connected, true);
});

test('init: invalid protocol argument falls back to automatic', async () => {
  const { t, elm } = await makeElm(car6());
  const res = await elm.init({ protocol: 'Z9', optimize: false });
  assert.equal(t.cmds()[6], 'ATSP0');
  assert.equal(res.connected, true);
});

test('init: fixed protocol that works is kept (auto false)', async () => {
  const { elm } = await makeElm(car6({ ATDPN: '6\r\r>', ATDP: 'ISO 15765-4 (CAN 11/500)\r\r>' }));
  const res = await elm.init({ protocol: '6' });
  assert.equal(res.protocol.code, '6');
  assert.equal(res.protocol.auto, false);
});

test('init: clone path — ATZ retried, "?" to ATS0/ATH1/ATAT1, H0 fallback, no physical test', async () => {
  const { t, elm } = await makeElm({
    ATZ: [null, 'ATZ\r\r\rELM327 v2.1\r\r>'],
    ATE0: 'ATE0\rOK\r\r>',
    ATL0: 'OK\r\r>',
    ATS0: '?\r\r>',
    ATH1: '?\r\r>',
    ATH0: 'OK\r\r>',
    ATAT1: '?\r\r>',
    ATSP0: 'OK\r\r>',
    '0100': 'SEARCHING...\r41 00 BE 3F A8 13 \r41 00 98 00 00 01 \r\r>',
    ATDPN: 'A6\r\r>',
    ATDP: 'AUTO, ISO 15765-4 (CAN 11/500)\r\r>',
    '010C0D05': '008\r0: 41 0C 1A F8 0D 32 \r1: 05 7B 00 00 00 00 00 \r\r>',
    ATRV: '12.3V\r\r>',
  });
  const steps = [];
  const res = await elm.init({ onStep: (k, info) => steps.push([k, info]) });
  assert.deepEqual(t.cmds(), ['ATZ', 'ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATH0', 'ATAT1', 'ATSP0', '0100', 'ATDPN', 'ATDP', '010C0D05', 'ATRV']);
  assert.equal(res.connected, true);
  assert.equal(res.adapterId, 'ELM327 v2.1');
  assert.equal(res.headers, false);
  assert.deepEqual(res.ecus, []);
  assert.equal(res.engineEcu, null);
  assert.deepEqual(res.supported01, SUPPORTED_E8);
  assert.deepEqual(res.optimizations, { multiPid: true, responseCount: false, physical: false });
  assert.equal(res.notes.length, 3);
  assert.deepEqual(elm.initChecks, { ATS0: false, ATH1: false, ATAT1: false });
  assert.equal(steps.filter(([k]) => k === 'reset').length, 2);
  // Data without headers parses fine afterwards.
  t.script['010C'] = '41 0C 1A F8 \r\r>';
  const r = await elm.request('010C');
  assert.deepEqual(r.messages, [{ ecu: null, bytes: [0x41, 0x0c, 0x1a, 0xf8] }]);
});

test('init: no identification after two ATZ → ATWS; then ATI for the id', async () => {
  const { t, elm } = await makeElm(car6({ ATZ: 'OK\r\r>', ATWS: 'OK\r\r>', ATI: 'OBDII v1.5\r\r>' }));
  const res = await elm.init({ optimize: false });
  assert.deepEqual(t.cmds().slice(0, 3), ['ATZ', 'ATZ', 'ATWS']);
  assert.ok(t.cmds().includes('ATI'));
  assert.equal(res.adapterId, 'OBDII v1.5');
  assert.equal(res.version, '1.5');
  assert.equal(res.connected, true);
});

test('init: adapter silent to ATZ, ATZ and ATWS → ADAPTER_NOT_RESPONDING', async () => {
  const { t, elm } = await makeElm({ ATZ: null, ATWS: null });
  const res = await elm.init();
  assert.deepEqual(t.cmds(), ['ATZ', 'ATZ', 'ATWS']);
  assert.equal(res.connected, false);
  assert.equal(res.error.code, 'ADAPTER_NOT_RESPONDING');
  assert.match(res.error.message, /outro app/);
  assert.equal(res.adapterId, null);
});

test('init: K-line (ISO 9141-2) — engine ECU 10, no optimizations', async () => {
  const { t, elm } = await makeElm(car6({
    '0100': 'SEARCHING...\rBUS INIT: ...OK\r486B104100BE3EB811FA\r486B18410080108000C0\r\r>',
    ATDPN: 'A3\r\r>',
    ATDP: 'AUTO, ISO 9141-2\r\r>',
  }));
  const res = await elm.init();
  assert.equal(res.protocol.code, '3');
  assert.deepEqual(res.ecus, ['10', '18']);
  assert.equal(res.engineEcu, '10');
  assert.deepEqual(res.optimizations, { multiPid: false, responseCount: false, physical: false });
  assert.ok(!t.cmds().some((c) => c.startsWith('ATSH')));
  assert.equal(t.cmds().at(-1), 'ATRV');
  assert.equal(elm.isCan, false);
});

test('init: CAN 29-bit — engine 18DAF110, multi-PID tested, no physical addressing', async () => {
  const { t, elm } = await makeElm(car6({
    '0100': 'SEARCHING...\r18DAF110064100BE3FA813AA\r18DAF11806410098000001AA\r\r>',
    ATDPN: 'A7\r\r>',
    ATDP: 'AUTO, ISO 15765-4 (CAN 29/500)\r\r>',
    '010C0D05': '18DAF1101008410C1AF80D32\r18DAF11021057BAAAAAAAAAA\r\r>',
  }));
  const res = await elm.init();
  assert.equal(res.protocol.code, '7');
  assert.deepEqual(res.ecus, ['18DAF110', '18DAF118']);
  assert.equal(res.engineEcu, '18DAF110');
  assert.deepEqual(res.optimizations, { multiPid: true, responseCount: false, physical: false });
  assert.ok(!t.cmds().some((c) => c.startsWith('ATSH')));
});

test('init: headers:false → ATH0, no physical test', async () => {
  const { t, elm } = await makeElm(car6({ '0100': `SEARCHING...\r41 00 BE 3F A8 13 \r\r>`, '010C0D05': '008\r0: 41 0C 1A F8 0D 32 \r1: 05 7B 00 00 00 00 00 \r\r>' }));
  const res = await elm.init({ headers: false });
  assert.ok(t.cmds().includes('ATH0'));
  assert.ok(!t.cmds().includes('ATH1'));
  assert.equal(res.headers, false);
  assert.equal(res.optimizations.physical, false);
});

test('init: onStep exceptions do not break init', async () => {
  const { elm } = await makeElm(car6());
  const res = await elm.init({ onStep: () => { throw new Error('ui bug'); } });
  assert.equal(res.connected, true);
});

// --- requests: errors and self-healing ---------------------------------------------------------

test('request: negative response 7F → NEGATIVE_RESPONSE with nrc', async () => {
  const { elm } = await makeElm(car6({ '04': '7E8037F0422AAAAAAAA\r\r>' }));
  await elm.init();
  const r = await elm.request('04', { scope: 'all' });
  assert.deepEqual(r.messages, []);
  assert.equal(r.error.code, 'NEGATIVE_RESPONSE');
  assert.equal(r.error.nrc, 0x22);
  assert.deepEqual(r.negatives, [{ ecu: '7E8', nrc: 0x22 }]);
});

test('request: refusals of other ECUs are returned next to the positive replies (0x78 is not final)', async () => {
  const { t, elm } = await makeElm(car6({ '04': '7E80144AAAAAAAAAAAA\r7E9037F0422AAAAAAAA\r\r>' }));
  await elm.init();
  const r = await elm.request('04', { scope: 'all' });
  assert.equal(r.error, null);
  assert.deepEqual(r.messages, [{ ecu: '7E8', bytes: [0x44] }]);
  assert.deepEqual(r.negatives, [{ ecu: '7E9', nrc: 0x22 }]);

  // "Response pending" then the real answer: no refusal.
  t.script['04'] = '7E9037F0478AAAAAAAA\r7E80144AAAAAAAAAAAA\r7E90144AAAAAAAAAAAA\r\r>';
  const p = await elm.request('04', { scope: 'all' });
  assert.equal(p.messages.length, 2);
  assert.deepEqual(p.negatives, []);

  // Pending then a final refusal: only the final one, once per ECU.
  t.script['04'] = '7E9037F0478AAAAAAAA\r7E80144AAAAAAAAAAAA\r7E9037F0422AAAAAAAA\r\r>';
  assert.deepEqual((await elm.request('04', { scope: 'all' })).negatives, [{ ecu: '7E9', nrc: 0x22 }]);

  // Only "response pending" and nothing else: still the NEGATIVE_RESPONSE error, nothing final listed.
  t.script['04'] = '7E9037F0478AAAAAAAA\r\r>';
  const w = await elm.request('04', { scope: 'all' });
  assert.equal(w.error.code, 'NEGATIVE_RESPONSE');
  assert.equal(w.error.nrc, 0x78);
  assert.deepEqual(w.negatives, []);

  // Always an array, also on errors and plain successes.
  assert.deepEqual((await elm.request('010C')).negatives, []);
  assert.deepEqual((await elm.request('0105')).negatives, []);
  assert.deepEqual((await elm.request('zz')).negatives, []);
});

test('request: replies of another mode are filtered (expectMode)', async () => {
  const { elm } = await makeElm(car6({
    '0902': '7E804410C1AF8AAAAAA\r\r>',
    '0105': '7E804410C1AF8AAAAAA\r7E803410578AAAAAAAA\r\r>',
  }));
  await elm.init({ optimize: false });
  const r = await elm.request('0902');
  assert.deepEqual(r.messages, []);
  assert.equal(r.error.code, 'INVALID_RESPONSE');
  // Filtering is by mode byte; PID checks happen in obd.js.
  const both = await elm.request('0105');
  assert.equal(both.messages.length, 2);
  const custom = await elm.request('0105', { expectMode: 0x42 });
  assert.equal(custom.error.code, 'INVALID_RESPONSE');
});

test('request: invalid hex → INVALID_REQUEST without writing', async () => {
  const { t, elm } = await makeElm({});
  for (const bad of ['', '1', '01G0', 'ATZ', null, 12]) {
    const r = await elm.request(bad);
    assert.equal(r.error.code, 'INVALID_REQUEST', String(bad));
  }
  assert.deepEqual(t.writes, []);
});

test('request: NO DATA error passes through', async () => {
  const { elm } = await makeElm(car6({ '01A61': 'NO DATA\r\r>' }));
  await elm.init();
  const r = await elm.request('01A6', { maxPayloadBytes: 6 });
  assert.equal(r.error.code, 'NO_DATA');
  assert.deepEqual(r.messages, []);
});

test('runtime: count digit answered with "?" → disabled and the request retried without it', async () => {
  const { t, elm } = await makeElm(car6());
  await elm.init();
  t.script['010C1'] = '?\r\r>';
  t.writes.length = 0;
  const r = await elm.request('010C');
  assert.deepEqual(t.cmds(), ['010C1', '010C']);
  assert.equal(r.messages.length, 1);
  assert.equal(elm.optimizations.responseCount, false);
});

test('self-healing: LV RESET → configuration re-applied and request retried', async () => {
  const { t, elm, log } = await makeElm(car6());
  await elm.init();
  t.script['010D1'] = ['\r\rLV RESET\r\r>', '7E803410D32AAAAAAAA\r\r>'];
  t.writes.length = 0;
  const r = await elm.request('010D');
  assert.deepEqual(t.cmds(), ['010D1', 'ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATAT1', 'ATSH7E0', '010D1']);
  assert.deepEqual(r.messages, [{ ecu: '7E8', bytes: [0x41, 0x0d, 0x32] }]);
  assert.ok(log.some(([dir, text]) => dir === 'info' && /reiniciou/.test(text)));
});

test('self-healing: echo coming back (silent reset) is detected', async () => {
  const { t, elm } = await makeElm(car6());
  await elm.init();
  t.script['010D1'] = ['010D1\r41 0D 32 \r\r>', '7E803410D32AAAAAAAA\r\r>'];
  t.writes.length = 0;
  const r = await elm.request('010D');
  assert.deepEqual(t.cmds(), ['010D1', 'ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATAT1', 'ATSH7E0', '010D1']);
  assert.deepEqual(r.messages, [{ ecu: '7E8', bytes: [0x41, 0x0d, 0x32] }]);
});

test('self-healing: data without headers while H1 is expected → reconfigure once', async () => {
  const { t, elm } = await makeElm(car6());
  await elm.init();
  t.script['010D1'] = ['41 0D 32 \r\r>', '7E803410D32AAAAAAAA\r\r>'];
  t.writes.length = 0;
  const r = await elm.request('010D');
  assert.deepEqual(t.cmds(), ['010D1', 'ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATAT1', 'ATSH7E0', '010D1']);
  assert.equal(r.messages.length, 1);
  // A persistent problem is not retried forever.
  t.script['010D1'] = '41 0D 32 \r\r>';
  t.writes.length = 0;
  const again = await elm.request('010D');
  assert.equal(again.error.code, 'INVALID_RESPONSE');
  assert.equal(t.cmds().filter((c) => c === '010D1').length, 2);
});

test('terminal ATZ after init → next request reconfigures', async () => {
  const { t, elm } = await makeElm(car6());
  await elm.init();
  await elm.send('ATZ');
  assert.equal(elm.headers, false);
  t.writes.length = 0;
  await elm.request('010D');
  assert.deepEqual(t.cmds(), ['ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATAT1', 'ATSH7E0', '010D1']);
  assert.equal(elm.headers, true);
});

test('protocol refresh: a later automatic search re-reads ATDPN before parsing', async () => {
  const { t, elm } = await makeElm({
    ATH1: 'OK\r\r>',
    '0100': 'SEARCHING...\r7E8064100BE3FA813AA\r\r>',
    ATDPN: 'A6\r\r>',
  });
  await elm.send('ATH1');
  assert.equal(elm.protocol, null);
  const r = await elm.request('0100');
  assert.deepEqual(t.cmds(), ['ATH1', '0100', 'ATDPN']);
  assert.equal(elm.protocol, '6');
  assert.deepEqual(r.messages, [{ ecu: '7E8', bytes: [0x41, 0x00, 0xbe, 0x3f, 0xa8, 0x13] }]);
});

test('state tracking: ATSP from the terminal forgets the protocol; ATH0 switches parsing', async () => {
  const { elm } = await makeElm(car6({ ATSP3: 'OK\r\r>' }));
  await elm.init();
  await elm.send('ATH0');
  assert.equal(elm.headers, false);
  await elm.send('ATSP3');
  assert.equal(elm.protocol, null);
});

// --- identify.js -------------------------------------------------------------------------------

function adapterScript(answers) {
  return {
    ATI: 'ELM327 v2.1\r\r>',
    'AT@1': 'OBDII to RS232 Interpreter\r\r>',
    ATCS: 'T:00 R:00 \r\r>',
    ATPPS: '00:FF F  01:FF F  02:FF F  03:32 F\r\r>',
    'AT@2': '?\r\r>',
    ATIGN: 'ON\r\r>',
    ATRD: 'FF\r\r>',
    ATAMC: '00\r\r>',
    STI: '?\r\r>',
    ...answers,
  };
}

const FORBIDDEN = /^AT\s*(BRD|BRT|LP|PP\s*[0-9A-F]{2}|SD|@3|CV|MA|MR|MT|Z|WS|D$|SP|SH|E|L|H|S[01])/i;

test('identify: genuine-looking v2.1 → ok, estimated v2.0 or newer, @2 "?" inconclusive', async () => {
  const { t, elm } = await makeElm(adapterScript());
  const steps = [];
  const rep = await identifyAdapter(elm, { onStep: (k, info) => steps.push([k, info]) });
  assert.equal(rep.idString, 'ELM327 v2.1');
  assert.equal(rep.claimedVersion, '2.1');
  assert.equal(rep.description, 'OBDII to RS232 Interpreter');
  assert.equal(rep.stn, null);
  assert.equal(rep.verdict, 'ok');
  assert.equal(rep.estimatedVersion, '2.0');
  const at2 = rep.tests.find((x) => x.cmd === 'AT@2');
  assert.equal(at2.supported, null);
  assert.equal(at2.introducedIn, '1.3');
  assert.deepEqual(rep.tests.map((x) => x.cmd), ['AT@1', 'ATCS', 'ATPPS', 'AT@2', 'ATIGN', 'ATRD', 'ATAMC']);
  assert.match(rep.summary, /indicativo/);
  assert.match(rep.summary, /genuíno/);
  for (const c of t.cmds()) assert.doesNotMatch(c, FORBIDDEN, c);
  assert.equal(steps.at(-1)[0], 'done');
});

test('identify: typical clone claiming v2.1 → clone-ok, mentions failed commands', async () => {
  const { elm } = await makeElm(adapterScript({ ATPPS: '?\r\r>', ATIGN: '?\r\r>', ATRD: '?\r\r>', ATAMC: '?\r\r>' }));
  const rep = await identifyAdapter(elm);
  assert.equal(rep.verdict, 'clone-ok');
  assert.equal(rep.estimatedVersion, '1.0');
  assert.match(rep.summary, /ATIGN \(v1\.4\)/);
  assert.match(rep.summary, /ATAMC \(v2\.0\)/);
  assert.match(rep.summary, /clone/);
});

test('identify: init evidence (ATAT1, ATS0, count digit) raises the estimate without resending', async () => {
  const { t, elm } = await makeElm(car6({
    ...adapterScript({ ATI: 'ELM327 v1.5\r\r>', ATPPS: '?\r\r>', ATIGN: '?\r\r>', ATRD: '?\r\r>', ATAMC: '?\r\r>' }),
  }));
  await elm.init();
  t.writes.length = 0;
  const rep = await identifyAdapter(elm);
  assert.equal(rep.claimedVersion, '1.5');
  assert.equal(rep.verdict, 'clone-ok');
  assert.equal(rep.estimatedVersion, '1.3');
  assert.match(rep.summary, /nunca lançou a versão 1\.5/);
  assert.ok(rep.tests.some((x) => x.cmd === 'ATS0' && x.supported === true && /não reenviado/.test(x.note)));
  assert.ok(!t.cmds().includes('ATS0'));
});

test('identify: STN chip → ok with stn', async () => {
  const { elm } = await makeElm(adapterScript({ ATI: 'ELM327 v1.4b\r\r>', ATAMC: '?\r\r>', STI: 'STN1110 v4.2.0\r\r>' }));
  const rep = await identifyAdapter(elm);
  assert.equal(rep.stn, 'STN1110 v4.2.0');
  assert.equal(rep.verdict, 'ok');
  assert.match(rep.summary, /STN/);
});

test('identify: genuine v1.4b without AMC (a v2.0 command) is still ok', async () => {
  const { elm } = await makeElm(adapterScript({ ATI: 'ELM327 v1.4b\r\r>', ATAMC: '?\r\r>' }));
  const rep = await identifyAdapter(elm);
  assert.equal(rep.verdict, 'ok');
  assert.equal(rep.estimatedVersion, '1.4');
});

test('identify: failing v1.0 commands or a yes-man clone → clone-limited', async () => {
  const bad = await makeElm(adapterScript({ 'AT@1': '?\r\r>', ATIGN: '?\r\r>', ATRD: '?\r\r>', ATAMC: '?\r\r>' }));
  const rep = await identifyAdapter(bad.elm);
  assert.equal(rep.verdict, 'clone-limited');
  assert.equal(rep.estimatedVersion, null);
  const yes = await makeElm(adapterScript({
    ATI: 'ELM327 v2.1\r\r>', 'AT@1': 'OK\r\r>', ATCS: 'OK\r\r>', ATPPS: 'OK\r\r>', 'AT@2': 'OK\r\r>', ATIGN: 'OK\r\r>', ATRD: 'OK\r\r>', ATAMC: 'OK\r\r>',
  }));
  const rep2 = await identifyAdapter(yes.elm);
  assert.equal(rep2.verdict, 'clone-limited');
  assert.ok(rep2.tests.every((x) => x.supported !== true));
});

test('identify: no answers at all → unknown; DISCONNECTED propagates', async () => {
  const { elm } = await makeElm({ ATI: null, 'AT@1': null, ATCS: null, ATPPS: null, 'AT@2': null, ATIGN: null, ATRD: null, ATAMC: null, STI: null },
    { timeouts: { ...FAST, resync: 5 } });
  const rep = await identifyAdapter(elm, { timeoutMs: 30 });
  assert.equal(rep.verdict, 'unknown');
  assert.equal(rep.idString, null);
  assert.ok(rep.tests.every((x) => x.supported === false && x.note === 'sem resposta'));
  assert.match(rep.summary, /Não foi possível identificar/);
  const empty = await identifyAdapter(null);
  assert.equal(empty.verdict, 'unknown');
  const gone = await makeElm({ ATI: null });
  setTimeout(() => gone.t.drop(), 10);
  await assert.rejects(identifyAdapter(gone.elm), { code: 'DISCONNECTED' });
});

test('identify: KW only on K-line protocols, CS only on CAN', async () => {
  const { elm } = await makeElm(car6({
    '0100': 'SEARCHING...\rBUS INIT: ...OK\r486B104100BE3EB811FA\r\r>',
    ATDPN: 'A3\r\r>',
    ATDP: 'AUTO, ISO 9141-2\r\r>',
    ATKW: '1:08 2:08\r\r>',
    ...adapterScript({ ATI: 'ELM327 v1.5\r\r>' }),
  }));
  await elm.init();
  const rep = await identifyAdapter(elm);
  assert.ok(rep.tests.some((x) => x.cmd === 'ATKW' && x.supported === true));
  assert.ok(!rep.tests.some((x) => x.cmd === 'ATCS'));
});

test('identify: version table and helpers', () => {
  assert.deepEqual(ADAPTER_TESTS.map((x) => [x.cmd, x.introducedIn]), [
    ['AT@1', '1.0'], ['ATCS', '1.0'], ['ATPPS', '1.1'], ['AT@2', '1.3'], ['ATKW', '1.3'], ['ATIGN', '1.4'], ['ATRD', '1.4'], ['ATAMC', '2.0'],
  ]);
  assert.ok(OFFICIAL_VERSIONS.includes('1.4b'));
  assert.ok(!OFFICIAL_VERSIONS.includes('1.5'));
  assert.ok(!OFFICIAL_VERSIONS.includes('1.4a'));
  const table = [['1.4b', '1.4', 1], ['1.4', '1.4b', -1], ['2.0', '1.4b', 1], ['1.3a', '1.3a', 0], ['1.0', '1.0a', -1], ['x', '1.0', NaN]];
  for (const [a, b, want] of table) assert.ok(Object.is(compareVersions(a, b), want), `${a} vs ${b}`);
});
