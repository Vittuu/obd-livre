// Tests for js/sim/simulator.js and js/transport/sim.js (owner C).
// Decoders here are written independently from js/obd/pids.js (SAE J1979 formulas).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { CarSimulator, SIM_VIN } from '../js/sim/simulator.js';
import { createSimTransport } from '../js/transport/sim.js';
import { useVirtualClock } from './virtual-clock.js';

// --- Helpers ------------------------------------------------------------------------------------

const T0 = 1_700_000_000_000;

function fakeClock(start = T0) {
  let now = start;
  const clock = () => now;
  clock.advance = (ms) => {
    now += ms;
  };
  return clock;
}

function makeSim(opts = {}) {
  const clock = opts.clock ?? fakeClock();
  return { sim: new CarSimulator({ ...opts, clock }), clock };
}

const out = (sim, cmd) => sim.handle(cmd).response;
const hex2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');
const hexBytes = (line) => line.trim().split(/\s+/).map((h) => parseInt(h, 16));

/** Non-empty lines of a response, prompt removed. */
function linesOf(resp) {
  assert.ok(resp.endsWith('>'), `response must end with '>': ${JSON.stringify(resp)}`);
  return resp.slice(0, -1).split(/\r\n|\r/).filter((l) => l.length > 0);
}

/** Echo off plus extra setup commands. */
function setup(sim, ...cmds) {
  for (const c of ['ATE0', ...cmds]) assert.match(out(sim, c), /OK/, c);
}

/** Lines of an OBD request, connection status lines dropped. */
function data(sim, cmd) {
  return linesOf(out(sim, cmd)).filter((l) => l !== 'SEARCHING...' && l !== 'BUS INIT: ...OK');
}

/** H1 + S1 CAN lines → Map(header → reassembled payload), via the PCI bytes. */
function reassemble(lines, headerLen = 1) {
  const acc = new Map();
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    const header = parts.slice(0, headerLen).join('');
    const bytes = parts.slice(headerLen).map((h) => parseInt(h, 16));
    const type = bytes[0] >> 4;
    if (type === 0) acc.set(header, { len: bytes[0] & 0x0f, data: bytes.slice(1) });
    else if (type === 1) acc.set(header, { len: ((bytes[0] & 0x0f) << 8) | bytes[1], data: bytes.slice(2) });
    else if (type === 2) acc.get(header).data.push(...bytes.slice(1));
  }
  return new Map([...acc].map(([h, e]) => [h, e.data.slice(0, e.len)]));
}

/** CRC-8 SAE J1850 (independent implementation for the tests). */
function crcJ1850(bytes) {
  let crc = 0xff;
  for (const b of bytes) {
    for (let bit = 7; bit >= 0; bit--) {
      const top = ((crc >> 7) ^ (b >> bit)) & 1;
      crc = ((crc << 1) & 0xff) ^ (top ? 0x1d : 0);
    }
  }
  return crc ^ 0xff;
}

const DECODE = {
  0x04: ([a]) => (a * 100) / 255,
  0x05: ([a]) => a - 40,
  0x06: ([a]) => ((a - 128) * 100) / 128,
  0x07: ([a]) => ((a - 128) * 100) / 128,
  0x0b: ([a]) => a,
  0x0c: ([a, b]) => (256 * a + b) / 4,
  0x0d: ([a]) => a,
  0x0e: ([a]) => a / 2 - 64,
  0x0f: ([a]) => a - 40,
  0x10: ([a, b]) => (256 * a + b) / 100,
  0x11: ([a]) => (a * 100) / 255,
  0x14: ([a]) => a * 0.005,
  0x15: ([a]) => a * 0.005,
  0x1f: ([a, b]) => 256 * a + b,
  0x2f: ([a]) => (a * 100) / 255,
  0x31: ([a, b]) => 256 * a + b,
  0x33: ([a]) => a,
  0x3c: ([a, b]) => (256 * a + b) / 10 - 40,
  0x42: ([a, b]) => (256 * a + b) / 1000,
  0x43: ([a, b]) => ((256 * a + b) * 100) / 255,
  0x44: ([a, b]) => ((256 * a + b) * 2) / 65536,
  0x46: ([a]) => a - 40,
  0x49: ([a]) => (a * 100) / 255,
  0x61: ([a]) => a - 125,
  0x62: ([a]) => a - 125,
  0x63: ([a, b]) => 256 * a + b,
};

/** [pid, state key, max |decoded - true|] — tolerances are the quantization steps. */
const CROSS_CHECK = [
  [0x04, 'loadPct', 0.2], [0x05, 'coolantC', 0.5], [0x06, 'stftPct', 0.4], [0x07, 'ltftPct', 0.4],
  [0x0b, 'mapKpa', 0.5], [0x0c, 'rpm', 0.125], [0x0d, 'speedKmh', 0.5], [0x0e, 'timingAdvanceDeg', 0.25],
  [0x0f, 'iatC', 0.5], [0x11, 'throttlePct', 0.2], [0x14, 'o2S1V', 0.0025], [0x15, 'o2S2V', 0.0025],
  [0x1f, 'runTimeS', 1], [0x2f, 'fuelLevelPct', 0.2], [0x31, 'distanceSinceClearKm', 1], [0x33, 'baroKpa', 0.5],
  [0x3c, 'catalystTempC', 0.05], [0x42, 'moduleV', 0.0005], [0x43, 'absLoadPct', 0.2], [0x44, 'lambda', 0.00002],
  [0x46, 'ambientC', 0.5], [0x49, 'pedalDPct', 0.2], [0x61, 'demandTorquePct', 0.5],
  [0x62, 'actualTorquePct', 0.5], [0x63, 'referenceTorqueNm', 0],
];

/** Walks the mode 01 bitmaps (H0) and returns the supported PIDs (bitmap PIDs included). */
function walkBitmaps(sim) {
  const pids = [];
  for (let base = 0; base <= 0xe0; base += 0x20) {
    const lines = data(sim, '01' + hex2(base));
    if (base > 0 && lines[0] === 'NO DATA') break;
    assert.equal(lines.length, 1, `one ECU answers 01${hex2(base)}`);
    const b = hexBytes(lines[0]);
    assert.deepEqual(b.slice(0, 2), [0x41, base]);
    assert.equal(b.length, 6);
    for (let i = 1; i <= 0x20; i++) if (b[2 + ((i - 1) >> 3)] & (0x80 >> ((i - 1) & 7))) pids.push(base + i);
    if (!pids.includes(base + 0x20)) break;
  }
  return pids;
}

// --- Reset, echo and formatting -----------------------------------------------------------------

describe('reset, echo and line formatting', () => {
  test('ATZ prints the banner after a pause and restores the defaults (echo on)', () => {
    const { sim } = makeSim();
    const r = sim.handle('ATZ');
    assert.equal(r.response, 'ATZ\r\r\rELM327 v1.5\r\r>');
    assert.ok(r.delayMs >= 500 && r.delayMs <= 1000, `ATZ delay ${r.delayMs}`);
    assert.equal(out(sim, 'ATE0'), 'ATE0\rOK\r\r>', 'the command after ATZ is echoed');
    assert.equal(out(sim, 'ATI'), 'ELM327 v1.5\r\r>');
    assert.equal(out(sim, 'AT@1'), 'OBDII to RS232 Interpreter\r\r>');
  });

  test('ATZ resets E/L/S/H/CAF/header/filter but keeps the protocol set with ATSP', () => {
    const { sim } = makeSim();
    setup(sim, 'ATL1', 'ATS0', 'ATH1', 'ATCAF0', 'ATSH7E0', 'ATCRA7E8', 'ATSP6');
    assert.equal(out(sim, 'ATZ'), '\r\rELM327 v1.5\r\r>', 'no echo (E0), banner with L0 defaults');
    const elm = sim.state.elm;
    assert.deepEqual(
      [elm.echo, elm.linefeeds, elm.spaces, elm.headers, elm.caf, elm.header, elm.receiveFilter],
      [true, false, true, false, true, null, null]);
    assert.equal(out(sim, 'ATDPN'), 'ATDPN\r6\r\r>');
    assert.equal(out(sim, 'ATWS'), 'ATWS\r\r\rELM327 v1.5\r\r>');
    assert.equal(out(sim, 'ATD'), 'ATD\rOK\r\r>');
  });

  test('ATS0 / ATS1 and ATH0 / ATH1 on CAN 11-bit (section 3.4)', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6');
    assert.match(data(sim, '010C')[0], /^41 0C [0-9A-F]{2} [0-9A-F]{2} $/);
    setup(sim, 'ATS0');
    assert.match(data(sim, '010C')[0], /^410C[0-9A-F]{4}$/);
    setup(sim, 'ATH1');
    assert.match(data(sim, '010C')[0], /^7E804410C[0-9A-F]{4}AAAAAA$/);
    setup(sim, 'ATS1');
    assert.match(data(sim, '010C')[0], /^7E8 04 41 0C [0-9A-F]{2} [0-9A-F]{2} AA AA AA $/);
    setup(sim, 'ATD1');
    assert.match(data(sim, '010C')[0], /^7E8 8 04 41 0C /, 'ATD1 shows the DLC');
  });

  test('ATL1 ends every line with \\r\\n', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6');
    assert.equal(out(sim, 'ATL1'), 'OK\r\n\r\n>');
    const r = out(sim, '0100');
    assert.match(r, /^41 00 BE 3E B8 13 \r\n41 00 80 08 00 10 \r\n\r\n>$/);
    assert.equal(out(sim, 'ATL0'), 'OK\r\r>');
  });

  test('ignores case, spaces, NUL and LF; unknown commands answer ?', () => {
    const { sim } = makeSim();
    setup(sim, 'at sp 6');
    assert.match(data(sim, '01 0c')[0], /^41 0C /);
    assert.match(data(sim, '\u0000010d\n')[0], /^41 0D /);
    assert.equal(out(sim, 'ATXYZ'), '?\r\r>');
    assert.equal(out(sim, 'HELLO'), '?\r\r>');
    assert.equal(out(sim, 'ATSP D'), '?\r\r>');
    assert.equal(out(sim, '0'), '?\r\r>', 'a lone digit is not a request');
    assert.equal(out(sim, '0102030405060708'), '?\r\r>', 'more than 7 bytes');
    assert.equal(out(sim, 'ATBRD23'), '?\r\r>', 'baud-rate changes are not emulated');
    assert.match(data(sim, '010D')[0], /^41 0D /);
    assert.match(data(sim, '')[0], /^41 0D /, 'an empty line repeats the last command');
    assert.equal(new CarSimulator().handle('').response, '\r?\r\r>', 'echoed CR, nothing to repeat');
    assert.doesNotThrow(() => sim.handle(null));
    assert.doesNotThrow(() => sim.handle(12345));
  });
});

// --- Protocol search ----------------------------------------------------------------------------

describe('protocol search and selection', () => {
  test('ATSP0: SEARCHING... only on the first request, then ATDPN = A6', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP0');
    assert.equal(out(sim, 'ATDP'), 'AUTO\r\r>');
    const first = sim.handle('0100');
    assert.equal(linesOf(first.response)[0], 'SEARCHING...');
    assert.ok(first.delayMs >= 1000, 'the search takes about 1.5 s');
    const second = sim.handle('0100');
    assert.ok(!second.response.includes('SEARCHING'));
    assert.ok(second.delayMs < 200);
    assert.equal(out(sim, 'ATDPN'), 'A6\r\r>');
    assert.equal(out(sim, 'ATDP'), 'AUTO, ISO 15765-4 (CAN 11/500)\r\r>');
  });

  test('ATSP6 (manual): no search, ATDPN = 6; ATSP A6 → A6', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6');
    assert.ok(!out(sim, '0100').includes('SEARCHING'));
    assert.equal(out(sim, 'ATDPN'), '6\r\r>');
    assert.equal(out(sim, 'ATDP'), 'ISO 15765-4 (CAN 11/500)\r\r>');
    setup(sim, 'ATSPA6');
    assert.equal(out(sim, 'ATDPN'), 'A6\r\r>');
  });

  test('ATZ remembers the found protocol but searches again; ATSP0 forgets it', () => {
    const { sim } = makeSim({ protocol: '7' });
    setup(sim);
    data(sim, '0100');
    assert.equal(out(sim, 'ATDPN'), 'A7\r\r>');
    out(sim, 'ATZ');
    setup(sim);
    assert.equal(out(sim, 'ATDPN'), 'A7\r\r>');
    const r = sim.handle('0100');
    assert.equal(linesOf(r.response)[0], 'SEARCHING...');
    assert.ok(r.delayMs < 1000, 'remembered protocol connects quickly');
    setup(sim, 'ATSP0');
    assert.equal(out(sim, 'ATDPN'), '0\r\r>');
  });

  test('a manual protocol that does not match the car fails like a real adapter', () => {
    const { sim } = makeSim({ protocol: '6' });
    setup(sim, 'ATSP8');
    assert.deepEqual(data(sim, '0100'), ['CAN ERROR'], 'wrong CAN bit rate');
    setup(sim, 'ATSP7');
    assert.deepEqual(data(sim, '0100'), ['NO DATA'], 'right bit rate, wrong id length');
    setup(sim, 'ATSP3');
    assert.deepEqual(linesOf(out(sim, '0100')), ['BUS INIT: ...ERROR']);
    setup(sim, 'ATSP2');
    assert.deepEqual(data(sim, '0100'), ['NO DATA']);
    setup(sim, 'ATTP6');
    assert.match(data(sim, '0100')[0], /^41 00 /);
  });
});

// --- Mode 01 ------------------------------------------------------------------------------------

describe('mode 01', () => {
  for (const hasMaf of [false, true]) {
    test(`bitmaps match exactly the implemented PIDs per ECU (hasMaf=${hasMaf})`, () => {
      const { sim } = makeSim({ hasMaf });
      setup(sim, 'ATSP6');
      for (const [header, ecu] of [['7E0', 'engine'], ['7E1', 'transmission']]) {
        setup(sim, `ATSH${header}`);
        const pids = walkBitmaps(sim);
        for (let pid = 0x01; pid <= 0xc0; pid++) {
          if (pid % 0x20 === 0) continue;
          const lines = data(sim, '01' + hex2(pid));
          if (pids.includes(pid)) {
            assert.equal(lines.length, 1, `${ecu} PID ${hex2(pid)}`);
            assert.deepEqual(hexBytes(lines[0]).slice(0, 2), [0x41, pid]);
          } else {
            assert.deepEqual(lines, ['NO DATA'], `${ecu} PID ${hex2(pid)} is not in the bitmap`);
          }
        }
        if (ecu === 'engine') {
          assert.equal(pids.includes(0x10), hasMaf, 'MAF only when hasMaf');
          assert.ok(!pids.includes(0x51) && !pids.includes(0x52), 'no fuel type / ethanol %');
          assert.ok(pids.includes(0x0b) && pids.includes(0x0c) && pids.includes(0x60));
          assert.deepEqual(hexBytes(data(sim, '011C')[0]), [0x41, 0x1c, 29], 'OBDBr-2');
        } else {
          assert.deepEqual(pids, [0x01, 0x0d, 0x1c]);
        }
      }
    });
  }

  test('decoded values match the true state across the driving cycle', () => {
    const clock = fakeClock();
    const { sim } = makeSim({ clock, hasMaf: true, seed: 7 });
    setup(sim, 'ATSP6', 'ATSH7E0');
    for (let step = 0; step < 40; step++) {
      clock.advance(7300);
      const state = sim.state;
      for (const [pid, key, tol] of [...CROSS_CHECK, [0x10, 'mafGs', 0.005]]) {
        const b = hexBytes(data(sim, '01' + hex2(pid))[0]);
        assert.deepEqual(b.slice(0, 2), [0x41, pid]);
        const decoded = DECODE[pid](b.slice(2));
        assert.ok(Math.abs(decoded - state[key]) <= tol + 1e-9,
          `t=${step} PID ${hex2(pid)} decoded ${decoded} vs ${key}=${state[key]}`);
      }
    }
  });

  test('driving cycle is coherent (speed, rpm, gear, MAP, warm-up)', () => {
    const clock = fakeClock();
    const { sim } = makeSim({ clock });
    const samples = [];
    for (let s = 0; s <= 400; s += 0.5) {
      samples.push(sim.state);
      clock.advance(500);
    }
    const first = samples.slice(0, 361);
    assert.equal(first[0].speedKmh, 0);
    assert.ok(Math.max(...first.map((v) => v.speedKmh)) >= 95);
    assert.ok(first.some((v, i) => i > 300 && v.speedKmh === 0), 'stops at the end of the cycle');
    for (const v of samples) {
      assert.ok(v.rpm >= 700 && v.rpm <= 6500, `rpm ${v.rpm}`);
      assert.ok(v.mapKpa >= 15 && v.mapKpa <= 93);
      assert.ok(v.o2S1V >= 0 && v.o2S1V <= 1.275);
      assert.ok(v.speedKmh < 1 ? v.gear === 0 : v.gear >= 1 && v.gear <= 5, `gear ${v.gear} at ${v.speedKmh}`);
    }
    const idle = samples.find((v, i) => i > 40 && v.speedKmh === 0 && v.coolantC > 60);
    assert.ok(idle && Math.abs(idle.mapKpa - 30) < 4, 'warm idle MAP ≈ 30 kPa');
    assert.ok(samples.at(-1).coolantC > samples[0].coolantC + 40, 'coolant warms up');
    assert.ok(samples[0].coolantC >= 29 && samples[0].coolantC <= 31);
    assert.ok(samples.at(-1).fuelLevelPct < samples[0].fuelLevelPct, 'fuel level drops');
    assert.ok(samples.some((v) => v.o2S1V < 0.2) && samples.some((v) => v.o2S1V > 0.8), 'front O2 switches');
    assert.ok(samples.slice(200).every((v) => v.fuelCut || v.o2S2V > 0.55), 'rear O2 ≈ 0.65 V');
  });

  test('engine off: RPM 0, speed 0, ≈12.2 V; running ≈14.1 V; ignition off 12.4 V', () => {
    const { sim } = makeSim({ engineRunning: false });
    setup(sim, 'ATSP6', 'ATSH7E0');
    assert.deepEqual(hexBytes(data(sim, '010C')[0]), [0x41, 0x0c, 0x00, 0x00]);
    assert.deepEqual(hexBytes(data(sim, '010D')[0]), [0x41, 0x0d, 0x00]);
    assert.equal(out(sim, 'ATRV'), '12.2V\r\r>');
    sim.setEngineRunning(true);
    assert.match(out(sim, 'ATRV'), /^14\.[0-3]V\r\r>$/);
    assert.ok(sim.state.rpm > 700);
    sim.setIgnition(false);
    assert.equal(sim.state.engineRunning, false);
    assert.equal(out(sim, 'ATRV'), '12.4V\r\r>');
  });
});

// --- Multi-PID, response count, addressing ------------------------------------------------------

describe('multi-PID, response-count digit and addressing', () => {
  test('multi-PID on CAN: concatenated payload, unsupported PIDs omitted, none → NO DATA', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6', 'ATH1');
    const state = sim.state;
    const lines = data(sim, '010C0D11');
    assert.match(lines[0], /^7E8 10 08 41 0C /, 'engine reply is 8 bytes → first frame');
    assert.match(lines[1], /^7E8 21 11 [0-9A-F]{2} AA AA AA AA AA $/);
    const msgs = reassemble(lines);
    const p = msgs.get('7E8');
    assert.equal(p.length, 8);
    assert.deepEqual([p[0], p[1], p[4], p[6]], [0x41, 0x0c, 0x0d, 0x11]);
    assert.ok(Math.abs(DECODE[0x0c](p.slice(2, 4)) - state.rpm) <= 0.125);
    assert.deepEqual(msgs.get('7E9'), [0x41, 0x0d, p[5]], 'the transmission answers only PID 0D');
    const partial = reassemble(data(sim, '010C5152'));
    assert.deepEqual(partial.get('7E8').slice(0, 2), [0x41, 0x0c]);
    assert.equal(partial.get('7E8').length, 4);
    assert.ok(!partial.has('7E9'));
    assert.deepEqual(data(sim, '015152'), ['NO DATA']);
    assert.deepEqual(data(sim, '0104050B0C0D0F11'), ['?'], '7 PIDs do not fit one request');
    setup(sim, 'ATH0', 'ATSH7E0');
    const h0 = data(sim, '010C0D11');
    assert.equal(h0[0], '008');
    assert.match(h0[1], /^0: 41 0C [0-9A-F]{2} [0-9A-F]{2} 0D [0-9A-F]{2} $/);
    assert.match(h0[2], /^1: 11 [0-9A-F]{2} $/, 'H0 lines stop at the message length');
  });

  test('multi-PID on K-line is not allowed (NO DATA)', () => {
    const { sim } = makeSim({ protocol: '3' });
    setup(sim);
    assert.deepEqual(data(sim, '010C0D'), ['NO DATA']);
    assert.match(data(sim, '010C')[0], /^41 0C /);
  });

  test('response-count digit: stripped, returns early, counts frames; clone answers ?', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6', 'ATH1');
    const normal = sim.handle('010C');
    const counted = sim.handle('010C1');
    assert.equal(linesOf(counted.response).length, 1);
    assert.match(linesOf(counted.response)[0], /^7E8 04 41 0C /);
    assert.ok(counted.delayMs <= normal.delayMs, 'the adapter returns as soon as one reply arrived');
    assert.equal(data(sim, '0100').length, 2);
    assert.equal(data(sim, '01001').length, 1, 'functional + digit 1: the second ECU is cut off');
    assert.equal(data(sim, '01002').length, 2);
    const vin = data(sim, '09021');
    assert.deepEqual(vin.length, 1, 'the digit counts frames (lines), not messages');
    assert.match(vin[0], /^7E8 10 14 49 02 01 /);
    assert.equal(data(sim, '09023').length, 3);
    const { sim: clone } = makeSim({ adapter: 'clone' });
    setup(clone, 'ATSP6');
    assert.equal(out(clone, '010C1'), '?\r\r>');
    assert.match(data(clone, '010C')[0], /^41 0C /);
  });

  test('ATSH 7E0 → only the engine answers; 7E1 → transmission; 7DF → all; ATCRA filters', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6', 'ATH1');
    const headers = (cmd) => data(sim, cmd).map((l) => l.slice(0, 3));
    assert.deepEqual(headers('0100'), ['7E8', '7E9']);
    setup(sim, 'ATSH7E0');
    assert.deepEqual(headers('0100'), ['7E8']);
    assert.deepEqual(headers('03'), ['7E8']);
    assert.deepEqual(data(sim, '0600'), ['7E8 03 7F 06 11 AA AA AA AA '], 'physical: service not supported');
    setup(sim, 'ATSH7E1');
    assert.deepEqual(headers('0100'), ['7E9']);
    assert.deepEqual(data(sim, '0902'), ['7E9 03 7F 09 11 00 00 00 00 ']);
    setup(sim, 'ATSH7E2');
    assert.deepEqual(data(sim, '0100'), ['NO DATA']);
    setup(sim, 'AT SH 7DF');
    assert.deepEqual(headers('0100'), ['7E8', '7E9']);
    assert.deepEqual(data(sim, '0600'), ['NO DATA'], 'functional: unsupported service is ignored');
    setup(sim, 'ATCRA7E9');
    assert.deepEqual(headers('0100'), ['7E9']);
    setup(sim, 'ATCRA7EX');
    assert.deepEqual(headers('0100'), ['7E8', '7E9']);
    setup(sim, 'ATCRA');
    assert.deepEqual(headers('0100'), ['7E8', '7E9']);
  });

  test('ATCAF0 shows raw frames and expects the PCI byte in the request', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6', 'ATCAF0');
    assert.match(data(sim, '02010C')[0], /^04 41 0C [0-9A-F]{2} [0-9A-F]{2} AA AA AA $/);
    assert.deepEqual(data(sim, '010C'), ['NO DATA'], 'without PCI the ECU ignores the frame');
    const vin = data(sim, '020902');
    assert.deepEqual(vin.map((l) => l.slice(0, 2)), ['10', '21', '22']);
  });
});

// --- Multi-frame and vehicle information --------------------------------------------------------

const decodeDtc = (b1, b2) => 'PCBU'[b1 >> 6] + ((b1 >> 4) & 3) + (b1 & 0x0f).toString(16).toUpperCase() + hex2(b2);

describe('multi-frame replies and mode 09', () => {
  test('VIN 0902 is byte-identical to the section 3.4 example (H1, H0 S1, H0 S0)', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6', 'ATH1');
    assert.deepEqual(data(sim, '0902'), [
      '7E8 10 14 49 02 01 39 5A 5A ', '7E8 21 54 45 53 54 45 30 58 ', '7E8 22 58 30 30 30 30 30 31 ']);
    setup(sim, 'ATH0');
    assert.deepEqual(data(sim, '0902'), [
      '014', '0: 49 02 01 39 5A 5A ', '1: 54 45 53 54 45 30 58 ', '2: 58 30 30 30 30 30 31 ']);
    setup(sim, 'ATS0');
    assert.deepEqual(data(sim, '0902'), ['014', '0:490201395A5A', '1:54455354453058', '2:58303030303031']);
    assert.equal(SIM_VIN, '9ZZTESTE0XX000001');
  });

  test('long ISO-TP reply: sequence wraps 2F → 20, H0 index wraps F → 0, last CF padded', () => {
    const stored = Array.from({ length: 60 }, (_, i) => `P0${(0x100 + i).toString(16).toUpperCase()}`);
    const { sim } = makeSim({ dtcs: { stored } });
    setup(sim, 'ATSP6', 'ATH1', 'ATSH7E0');
    const lines = data(sim, '03');
    assert.equal(lines.length, 18);
    assert.equal(lines[0], '7E8 10 7A 43 3C 01 00 01 01 ');
    const seqs = lines.slice(1).map((l) => l.split(' ')[1]);
    assert.deepEqual(seqs, [...Array.from({ length: 15 }, (_, i) => hex2(0x21 + i)), '20', '21']);
    assert.match(lines[17], / AA AA AA $/);
    const payload = reassemble(lines).get('7E8');
    assert.equal(payload.length, 122);
    const codes = [];
    for (let i = 2; i < payload.length; i += 2) codes.push(decodeDtc(payload[i], payload[i + 1]));
    assert.deepEqual(codes, stored);
    setup(sim, 'ATH0');
    const h0 = data(sim, '03');
    assert.equal(h0[0], '07A');
    assert.deepEqual(h0.slice(1).map((l) => l.split(':')[0]), [...'0123456789ABCDEF', '0', '1']);
    assert.match(h0.at(-1), /^1: ([0-9A-F]{2} ){4}$/);
  });

  test('mode 09: bitmap, CALID, CVN and ECU name (engine only)', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6', 'ATH1');
    const get = (cmd) => reassemble(data(sim, cmd));
    assert.deepEqual(get('0900').get('7E8'), [0x49, 0x00, 0x54, 0x40, 0x00, 0x00]);
    const cal = get('0904').get('7E8');
    assert.deepEqual(cal.slice(0, 3), [0x49, 0x04, 0x01]);
    assert.equal(cal.length, 19);
    assert.equal(String.fromCharCode(...cal.slice(3)).replace(/\0+$/, ''), 'SIMCAL0001');
    const cvn = get('0906').get('7E8');
    assert.equal(cvn.length, 7);
    assert.deepEqual(cvn.slice(0, 3), [0x49, 0x06, 0x01]);
    const name = get('090A').get('7E8');
    assert.deepEqual(name, [0x49, 0x0a, 0x01, ...Buffer.from('ECM'), 0, ...Buffer.from('-EngineControl'), 0, 0]);
    assert.equal(get('0902').size, 1);
    assert.deepEqual(data(sim, '0908'), ['NO DATA']);
  });

  test('CAN 29-bit: 18 DA F1 xx headers, ATSH DA10F1 physical, VIN reassembles', () => {
    const { sim } = makeSim({ protocol: '7' });
    setup(sim, 'ATH1');
    assert.deepEqual(data(sim, '0100'), [
      '18 DA F1 10 06 41 00 BE 3E B8 13 AA ', '18 DA F1 18 06 41 00 80 08 00 10 00 ']);
    setup(sim, 'ATSHDA10F1');
    assert.equal(data(sim, '0100').length, 1);
    assert.deepEqual(reassemble(data(sim, '0902'), 4).get('18DAF110'), [0x49, 0x02, 0x01, ...Buffer.from(SIM_VIN)]);
    setup(sim, 'ATS0');
    assert.match(data(sim, '010C')[0], /^18DAF11004410C[0-9A-F]{4}AAAAAA$/);
  });
});

// --- DTCs and freeze frame ----------------------------------------------------------------------

describe('DTC modes 03 / 07 / 0A / 04 and freeze frame', () => {
  test('CAN payloads; mode 04 clears stored + pending (not permanent) and turns the MIL off', () => {
    const { sim } = makeSim();
    setup(sim, 'ATSP6');
    assert.deepEqual(data(sim, '03'), ['43 02 01 33 04 20 ', '43 00 ']);
    assert.deepEqual(data(sim, '07'), ['47 01 03 00 ', '47 00 ']);
    assert.deepEqual(data(sim, '0A'), ['4A 01 04 20 ', '4A 00 ']);
    assert.equal(hexBytes(data(sim, '0101')[0])[2], 0x82, 'MIL on, 2 stored DTCs');
    assert.deepEqual(data(sim, '04'), ['44 ', '44 ']);
    assert.deepEqual(data(sim, '03'), ['43 00 ', '43 00 ']);
    assert.deepEqual(data(sim, '07'), ['47 00 ', '47 00 ']);
    assert.deepEqual(data(sim, '0A'), ['4A 01 04 20 ', '4A 00 ']);
    const status = hexBytes(data(sim, '0101')[0]);
    assert.equal(status[2], 0x00, 'MIL off, no DTC');
    assert.equal(status[5] & 0x61, 0x61, 'catalyst / O2 / heater monitors incomplete after clearing');
    const st = sim.state;
    assert.equal(st.mil, false);
    assert.deepEqual(st.dtcs, { stored: [], pending: [], permanent: ['P0420'] });
    assert.equal(st.distanceSinceClearKm, 0);
    assert.equal(st.warmUps, 0);
    assert.deepEqual(hexBytes(data(sim, '020200')[0]), [0x42, 0x02, 0x00, 0x00, 0x00], 'freeze frame erased');
    assert.deepEqual(data(sim, '020C00'), ['NO DATA']);
  });

  test('freeze frame (mode 02) is a static snapshot for the first stored DTC', () => {
    const clock = fakeClock();
    const { sim } = makeSim({ clock });
    setup(sim, 'ATSP6', 'ATSH7E0');
    assert.deepEqual(hexBytes(data(sim, '020200')[0]), [0x42, 0x02, 0x00, 0x01, 0x33]);
    const bm = hexBytes(data(sim, '020000')[0]);
    assert.deepEqual(bm.slice(0, 3), [0x42, 0x00, 0x00]);
    assert.ok(bm[3] & 0x40 && bm[4] & 0x10 && bm[4] & 0x08, 'PIDs 02, 0C and 0D in the bitmap');
    const first = data(sim, '020C00')[0];
    clock.advance(95_000);
    assert.equal(data(sim, '020C00')[0], first, 'does not change over time');
    const ff = sim.state.freezeFrame;
    assert.equal(ff.dtc, 'P0133');
    assert.ok(Math.abs(DECODE[0x0c](hexBytes(first).slice(3)) - ff.values.rpm) <= 0.125);
    assert.ok(ff.values.coolantC > 80 && ff.values.speedKmh > 50);
    assert.deepEqual(data(sim, '020C01'), ['NO DATA'], 'only frame 00 exists');
    assert.deepEqual(data(sim, '020C'), ['NO DATA'], 'the frame number is required');
    setup(sim, 'ATH1');
    const pair = reassemble(data(sim, '020C000D00')).get('7E8');
    assert.deepEqual([pair[0], pair[1], pair[2], pair[5], pair[6]], [0x42, 0x0c, 0x00, 0x0d, 0x00]);
    assert.equal(new CarSimulator({ dtcs: { stored: [] } }).state.freezeFrame, null);
  });

  test('non-CAN DTC lists: three slots per message, no count byte', () => {
    const stored = ['P0133', 'P0420', 'P0300', 'C0035', 'U0100'];
    const { sim } = makeSim({ protocol: '3', dtcs: { stored, pending: [] } });
    setup(sim, 'ATSH6810F1');
    assert.deepEqual(data(sim, '03'), ['43 01 33 04 20 03 00 ', '43 40 35 C1 00 00 00 ']);
    assert.deepEqual(data(sim, '07'), ['47 00 00 00 00 00 00 ']);
  });
});

// --- K-line and J1850 ---------------------------------------------------------------------------

describe('K-line and J1850 framing', () => {
  const sum = (bytes) => bytes.reduce((a, b) => (a + b) & 0xff, 0);
  const cases = [
    ['3', [0x48, 0x6b, 0x10], 'sum'], ['4', [0x84, 0xf1, 0x10], 'sum'], ['5', [0x84, 0xf1, 0x10], 'sum'],
    ['2', [0x48, 0x6b, 0x10], 'crc'], ['1', [0x41, 0x6b, 0x10], 'crc'],
  ];
  test('the test CRC matches the CRC-8/SAE-J1850 check value', () => {
    assert.equal(crcJ1850([...Buffer.from('123456789')]), 0x4b);
  });
  for (const [protocol, header, kind] of cases) {
    test(`protocol ${protocol}: H1 header ${header.map(hex2).join(' ')} + ${kind}`, () => {
      const { sim } = makeSim({ protocol });
      setup(sim, 'ATH1');
      const check = (bytes) => (kind === 'sum' ? sum(bytes) : crcJ1850(bytes));
      const b = hexBytes(data(sim, '010C')[0]);
      assert.equal(b.length, 8);
      assert.deepEqual(b.slice(0, 5), [...header, 0x41, 0x0c]);
      assert.equal(b[7], check(b.slice(0, 7)));
      const both = data(sim, '0100').map(hexBytes);
      assert.deepEqual(both.map((m) => m[2]), [0x10, 0x18], 'engine 0x10, transmission 0x18');
      for (const m of both) assert.equal(m.at(-1), check(m.slice(0, -1)));
      setup(sim, 'ATH0');
      assert.match(data(sim, '010C')[0], /^41 0C [0-9A-F]{2} [0-9A-F]{2} $/);
    });
  }

  test('K-line VIN, CALID and message counts (section 3.6)', () => {
    const { sim } = makeSim({ protocol: '5' });
    setup(sim);
    assert.deepEqual(data(sim, '0902'), [
      '49 02 01 00 00 00 39 ', '49 02 02 5A 5A 54 45 ', '49 02 03 53 54 45 30 ',
      '49 02 04 58 58 30 30 ', '49 02 05 30 30 30 31 ']);
    assert.deepEqual(data(sim, '0901'), ['49 01 05 ']);
    assert.deepEqual(data(sim, '0903'), ['49 03 04 ']);
    assert.deepEqual(data(sim, '0905'), ['49 05 01 ']);
    const cal = data(sim, '0904').map(hexBytes);
    assert.equal(cal.length, 4);
    assert.equal(String.fromCharCode(...cal.flatMap((m) => m.slice(3))).replace(/\0+$/, ''), 'SIMCAL0001');
    assert.deepEqual(hexBytes(data(sim, '0900')[0]), [0x49, 0x00, 0xfc, 0x00, 0x00, 0x00]);
    assert.deepEqual(data(sim, '03'), ['43 01 33 04 20 00 00 ', '43 00 00 00 00 00 00 ']);
    assert.deepEqual(data(sim, '090A'), ['NO DATA']);
  });

  test('manual K-line protocol: BUS INIT: ...OK on the first request only', () => {
    const { sim } = makeSim({ protocol: '3' });
    setup(sim, 'ATSP3');
    const first = sim.handle('010D');
    assert.equal(linesOf(first.response)[0], 'BUS INIT: ...OK');
    assert.ok(first.delayMs >= 1000);
    assert.ok(!out(sim, '010D').includes('BUS INIT'));
    assert.equal(out(sim, 'ATKW'), '1:08 2:08\r\r>');
    assert.equal(out(sim, 'ATDPN'), '3\r\r>');
  });
});

// --- Ignition and adapter profiles --------------------------------------------------------------

describe('ignition and adapter profiles', () => {
  test('ignition off: SEARCHING... UNABLE TO CONNECT; manual CAN / K-line errors; recovery', () => {
    const { sim } = makeSim({ ignition: false, engineRunning: true });
    setup(sim);
    assert.equal(sim.state.ignition, false, 'ignition off wins over engineRunning');
    assert.equal(sim.state.engineRunning, false);
    assert.deepEqual(linesOf(out(sim, '0100')), ['SEARCHING...', 'UNABLE TO CONNECT']);
    assert.deepEqual(linesOf(out(sim, '0100')), ['SEARCHING...', 'UNABLE TO CONNECT']);
    assert.equal(out(sim, 'ATIGN'), 'OFF\r\r>');
    assert.equal(out(sim, 'ATRV'), '12.4V\r\r>');
    setup(sim, 'ATSP6');
    assert.deepEqual(linesOf(out(sim, '0100')), ['CAN ERROR']);
    const { sim: kline } = makeSim({ protocol: '4', ignition: false });
    setup(kline, 'ATSP4');
    assert.deepEqual(linesOf(out(kline, '0100')), ['BUS INIT: ...ERROR']);
    setup(sim, 'ATSP0');
    sim.setIgnition(true);
    assert.equal(out(sim, 'ATIGN'), 'ON\r\r>');
    assert.deepEqual(linesOf(out(sim, '010C')), ['SEARCHING...', '41 0C 00 00 '], 'engine stays off');
    sim.setIgnition(false);
    assert.deepEqual(linesOf(out(sim, '010C')), ['SEARCHING...', 'UNABLE TO CONNECT'], 'bus dropped');
  });

  test('clone "v2.1" behaves like a limited v1.x', () => {
    const { sim } = makeSim({ adapter: 'clone' });
    setup(sim, 'ATSP6');
    assert.equal(out(sim, 'ATI'), 'ELM327 v2.1\r\r>');
    for (const cmd of ['ATIGN', 'ATRD', 'ATAMC', 'ATCSM0', 'ATTAF1', 'ATFE', 'ATSH18DB33F1', 'STI']) {
      assert.equal(out(sim, cmd), '?\r\r>', cmd);
    }
    for (const cmd of ['ATS0', 'ATAT1', 'ATCRA', 'ATH1', 'ATST32', 'ATS1']) assert.equal(out(sim, cmd), 'OK\r\r>', cmd);
    assert.equal(out(sim, '010C1'), '?\r\r>');
    assert.match(data(sim, '010C')[0], /^7E8 04 41 0C /);
  });

  test('genuine and STN profiles', () => {
    const { sim: g } = makeSim();
    setup(g);
    assert.equal(out(g, 'ATIGN'), 'ON\r\r>');
    assert.equal(out(g, 'ATAMC'), '?\r\r>', 'a good "v1.5" clone implements the v1.4b set only');
    assert.match(out(g, 'ATPPS'), /^00:[0-9A-F]{2} F/);
    assert.equal(out(g, 'AT@2'), 'OBDLIVRE-SIM\r\r>');
    assert.equal(out(g, 'ATCS'), 'T:00 R:00\r\r>');
    assert.equal(out(g, 'STI'), '?\r\r>');
    const { sim: s } = makeSim({ adapter: 'stn' });
    setup(s, 'ATSP6');
    assert.equal(out(s, 'ATI'), 'ELM327 v1.4b\r\r>');
    assert.equal(out(s, 'STI'), 'STN1110 v4.2.0\r\r>');
    assert.match(data(s, '010C1')[0], /^41 0C /);
  });

  test('invalid options fall back to safe defaults', () => {
    const sim = new CarSimulator({
      protocol: 'Z', adapter: 'nope', ecus: ['radio'], dtcs: { stored: ['X123', 'p0171', 'P0171'] },
      vin: 'abc', seed: 'x', delayScale: -3, clock: 'not a function',
    });
    const st = sim.state;
    assert.equal(st.elm.carProtocol, '6');
    assert.equal(st.elm.adapter, 'genuine');
    assert.deepEqual(st.elm.ecus, ['engine']);
    assert.deepEqual(st.dtcs, { stored: ['P0171'], pending: [], permanent: [] });
    const r = sim.handle('ATE0');
    assert.ok(r.delayMs >= 5 && r.delayMs <= 15, 'delayScale falls back to 1');
    setup(sim, 'ATH1');
    assert.deepEqual(reassemble(data(sim, '0902')).get('7E8').slice(3), [...Buffer.from('ABC00000000000000')]);
    assert.doesNotThrow(() => new CarSimulator(null).handle('ATI'));
    const throwing = new CarSimulator({ clock: () => { throw new Error('boom'); } });
    assert.doesNotThrow(() => throwing.handle('010C'));
  });
});

// --- Delays and determinism ---------------------------------------------------------------------

describe('delays and determinism', () => {
  test('delayScale multiplies every delay; ATST sets the NO DATA wait', () => {
    const k = 0.05;
    const { sim } = makeSim({ delayScale: k });
    const within = (v, lo, hi) => v >= lo * k - 1e-9 && v <= hi * k + 1e-9;
    assert.ok(within(sim.handle('ATZ').delayMs, 550, 650));
    assert.ok(within(sim.handle('ATE0').delayMs, 5, 15));
    assert.ok(within(sim.handle('0100').delayMs, 1500, 1600), 'search');
    assert.ok(within(sim.handle('010C').delayMs, 40, 80));
    assert.ok(within(sim.handle('0180').delayMs, 200, 200), 'NO DATA waits ATST (default 200 ms)');
    sim.handle('ATST10');
    assert.ok(within(sim.handle('0180').delayMs, 64, 64));
    const plain = makeSim().sim.handle('ATZ').delayMs;
    assert.ok(plain >= 550 && plain <= 650);
  });

  test('same seed and clock → identical output; another seed → different values', () => {
    const script = ['ATZ', 'ATE0', 'ATH1', '0100', '010C', '0105', '0114', '0106', '0902', '03', 'ATRV'];
    const run = (seed) => {
      const clock = fakeClock();
      const sim = new CarSimulator({ seed, clock });
      return script.map((cmd) => {
        clock.advance(3333);
        return sim.handle(cmd);
      });
    };
    assert.deepEqual(run(5), run(5));
    const delays = (seed) => run(seed).map((r) => r.delayMs);
    assert.notDeepEqual(delays(5), delays(6), 'delay jitter depends on the seed');
    const stateAt = (seed) => {
      const clock = fakeClock();
      const sim = new CarSimulator({ seed, clock });
      clock.advance(95_000);
      return sim.state;
    };
    assert.deepEqual(stateAt(5), stateAt(5));
    const [a, b] = [stateAt(5), stateAt(6)];
    assert.notEqual(a.iatC, b.iatC, 'sensor noise depends on the seed');
    assert.equal(a.gear, b.gear, 'the driving cycle itself does not');
    assert.ok(Math.abs(a.speedKmh - b.speedKmh) < 2);
  });
});

// --- Transport ----------------------------------------------------------------------------------

describe('simulator transport (js/transport/sim.js)', () => {
  // The transport delivers replies with setTimeout and these tests wait with a deadline: on a virtual
  // clock a busy machine can no longer stall the process past "3 s" while the replies are still due.
  useVirtualClock();

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function collector(transport) {
    const chunks = [];
    transport.onData((c) => chunks.push(c));
    const text = () => chunks.join('');
    const waitFor = async (prompts, ms = 3000) => {
      const start = Date.now();
      while ((text().match(/>/g) || []).length < prompts) {
        if (Date.now() - start > ms) throw new Error(`timeout: ${JSON.stringify(text())}`);
        await sleep(2);
      }
      return text();
    };
    return { chunks, text, waitFor };
  }

  test('kind, label, open/close lifecycle; onClose fires once per close', async () => {
    const t = createSimTransport({ delayScale: 0.01 });
    assert.equal(t.kind, 'sim');
    assert.equal(t.label, 'Simulador');
    assert.ok(t.sim instanceof CarSimulator);
    assert.equal(t.isOpen, false);
    await assert.rejects(t.write('ATZ\r'), /simulador/i);
    let closes = 0;
    t.onClose(() => closes++);
    await t.close();
    assert.equal(closes, 0, 'never opened: nothing to report');
    await t.open();
    assert.equal(t.isOpen, true);
    await t.close();
    await t.close();
    assert.equal(t.isOpen, false);
    assert.equal(closes, 1);
    await t.open();
    await t.close();
    assert.equal(closes, 2);
  });

  test('buffers partial writes, queues while busy, replies in 1–3 chunks each', async () => {
    const opts = { delayScale: 0.01, seed: 3, clock: () => T0 };
    const t = createSimTransport(opts);
    const ignored = [];
    t.onData((c) => ignored.push(c));
    const c = collector(t); // replaces the previous receiver
    await t.open();
    await t.write('AT');
    await t.write('Z');
    await sleep(20);
    assert.equal(c.text(), '', 'nothing happens before the \\r');
    await t.write('\r');
    await t.write('ATE0\rATI\r010');
    await t.write('C\r');
    const all = await c.waitFor(4);
    const ref = new CarSimulator(opts);
    assert.equal(all, ['ATZ', 'ATE0', 'ATI', '010C'].map((cmd) => ref.handle(cmd).response).join(''));
    const perReply = [];
    let n = 0;
    for (const chunk of c.chunks) {
      n++;
      if (chunk.endsWith('>')) {
        perReply.push(n);
        n = 0;
      }
    }
    assert.equal(perReply.length, 4);
    assert.ok(perReply.every((k) => k >= 1 && k <= 3), `chunks per reply: ${perReply}`);
    assert.deepEqual(ignored, []);
    await t.close();
  });

  test('close() clears pending timers: no data after close', async () => {
    const t = createSimTransport({ delayScale: 0.05 });
    const c = collector(t);
    await t.open();
    await t.write('ATZ\r');
    await t.close();
    await sleep(60);
    assert.equal(c.text(), '');
    await assert.rejects(t.write('ATI\r'));
  });

  test('simulateLinkLoss() fires onClose with an error, once', async () => {
    const t = createSimTransport({ delayScale: 0.01 });
    const errors = [];
    t.onClose((err) => errors.push(err));
    await t.open();
    t.simulateLinkLoss();
    await t.close();
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof Error);
    assert.equal(t.isOpen, false);
  });

  test('live controls through transport.sim (ignition off → UNABLE TO CONNECT)', async () => {
    const t = createSimTransport({ delayScale: 0.001 });
    const c = collector(t);
    await t.open();
    t.sim.setIgnition(false);
    await t.write('ATE0\r0100\r');
    const text = await c.waitFor(2);
    assert.match(text, /SEARCHING\.\.\.\rUNABLE TO CONNECT\r\r>$/);
    await t.close();
  });
});
