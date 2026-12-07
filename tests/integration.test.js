// End-to-end: simulator transport → ELM327 driver → OBD service (+ pids/dtc/identify).
// The simulator encodes values with its own J1979 encoders; comparing them with what pids.js
// decodes cross-checks two independent implementations of the formulas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimTransport } from '../js/transport/sim.js';
import { ELM327 } from '../js/elm/elm327.js';
import { OBD, LivePoller } from '../js/obd/obd.js';
import { identifyAdapter } from '../js/elm/identify.js';
import { useVirtualClock } from './virtual-clock.js';

// The simulated adapter, the driver's timeouts and the poller's pauses all run on setTimeout: a virtual
// clock keeps "N samples in 700 ms" and "nothing read while paused" true however busy the machine is.
useVirtualClock();

const FAST = 0.05; // delayScale: 20× faster than a real Bluetooth adapter

/** Opens the full stack. `clock` freezes the simulated car so values can be compared exactly. */
async function open(simOptions = {}) {
  const transport = createSimTransport({ delayScale: FAST, ...simOptions });
  const elm = new ELM327(transport);
  await elm.open();
  const init = await elm.init({ protocol: '0' });
  return { transport, elm, init, obd: new OBD(elm) };
}

/** Moves a manual clock forward until the simulated car is driving, then leaves it frozen there. */
function advanceToDriving(sim, clock) {
  for (let i = 0; i < 400; i++) {
    clock.now += 1_000;
    const s = sim.state;
    if (s.engineRunning && s.speedKmh > 30 && s.rpm > 1200) return true;
  }
  return false;
}

test('integração: carro de referência (CAN 11 bit 500k, 7E8 + 7E9)', async () => {
  const { elm, init, obd } = await open();
  try {
    assert.equal(init.connected, true);
    assert.equal(init.protocol?.code, '6');
    assert.ok(init.ecus.includes('7E8') && init.ecus.includes('7E9'), `ecus: ${init.ecus}`);
    assert.equal(init.engineEcu, '7E8');
    assert.equal(init.optimizations.multiPid, true);
    assert.equal(init.optimizations.physical, true);
    assert.equal(init.optimizations.responseCount, true);
    assert.match(init.adapterId, /ELM327/);
    const supported = await obd.getSupportedPids(1);
    assert.ok(supported.includes(0x0C) && supported.includes(0x0D) && supported.includes(0x0B));
    assert.ok(!supported.includes(0x10), 'flex nacional sem MAF por padrão');
  } finally {
    await elm.close();
  }
});

test('integração: valores decodificados = valores verdadeiros do simulador (12 PIDs em lote)', async () => {
  const clock = { now: 1_000_000 };
  const { transport, elm, obd } = await open({ clock: () => clock.now });
  try {
    assert.ok(advanceToDriving(transport.sim, clock), 'o ciclo de condução simulado precisa ter um trecho em movimento');
    const truth = transport.sim.state; // the clock stays frozen while the PIDs are read
    // [pid, state key, tolerance = one step of the J1979 resolution]
    const checks = [
      [0x0C, 'rpm', 0.25], [0x0D, 'speedKmh', 1], [0x05, 'coolantC', 1], [0x0B, 'mapKpa', 1],
      [0x0F, 'iatC', 1], [0x11, 'throttlePct', 100 / 255], [0x04, 'loadPct', 100 / 255],
      [0x0E, 'timingAdvanceDeg', 0.5], [0x42, 'moduleV', 0.001], [0x06, 'stftPct', 100 / 128],
      [0x07, 'ltftPct', 100 / 128], [0x46, 'ambientC', 1],
    ];
    const supported = new Set(await obd.getSupportedPids(1));
    const pids = checks.map((c) => c[0]).filter((p) => supported.has(p));
    assert.ok(pids.length >= 10, `PIDs suportados insuficientes: ${pids}`);
    const values = await obd.readPids(pids);
    for (const [pid, key, tol] of checks) {
      if (!supported.has(pid)) continue;
      const got = values.get(pid)?.value;
      const want = truth[key];
      assert.equal(typeof got, 'number', `PID ${pid.toString(16)} sem valor`);
      assert.ok(Math.abs(got - want) <= tol + 1e-9,
        `PID 0x${pid.toString(16).toUpperCase()} (${key}): decodificado ${got}, verdadeiro ${want}, tolerância ${tol}`);
    }
  } finally {
    await elm.close();
  }
});

test('integração: códigos de falha, apagar, monitores, quadro congelado e VIN', async () => {
  const { elm, obd } = await open();
  try {
    const stored = await obd.readDtcs('stored');
    assert.deepEqual(stored.codes.map((c) => c.code).sort(), ['P0133', 'P0420']);
    assert.ok(stored.codes.every((c) => typeof c.description === 'string' && c.description.length > 5));
    assert.deepEqual((await obd.readDtcs('pending')).codes.map((c) => c.code), ['P0300']);
    assert.deepEqual((await obd.readDtcs('permanent')).codes.map((c) => c.code), ['P0420']);

    const before = await obd.readMonitorStatus();
    assert.equal(before.mil, true);
    assert.equal(before.dtcCount, 2);

    const ff = await obd.readFreezeFrame();
    assert.equal(ff.dtc, 'P0133');
    assert.ok(ff.values.size > 3);

    const vi = await obd.readVehicleInfo();
    assert.equal(vi.vin, '9ZZTESTE0XX000001');
    assert.equal(vi.ecuName, 'ECM-EngineControl');
    assert.ok(vi.calibrationIds.includes('SIMCAL0001'));

    const cleared = await obd.clearDtcs();
    assert.equal(cleared.ok, true);
    assert.deepEqual((await obd.readDtcs('stored')).codes, []);
    assert.deepEqual((await obd.readDtcs('pending')).codes, []);
    assert.deepEqual((await obd.readDtcs('permanent')).codes.map((c) => c.code), ['P0420'], 'permanentes não se apagam');
    assert.equal((await obd.readMonitorStatus()).mil, false);
  } finally {
    await elm.close();
  }
});

test('integração: linha K (ISO 9141-2) — leitura PID a PID, DTCs de 3 em 3 e VIN multi-mensagem', async () => {
  const { elm, init, obd } = await open({ protocol: '3' });
  try {
    assert.equal(init.connected, true);
    assert.equal(init.protocol?.code, '3');
    assert.equal(init.optimizations.multiPid, false);
    const values = await obd.readPids([0x0C, 0x05, 0x0D]);
    assert.equal(typeof values.get(0x0C)?.value, 'number');
    assert.equal(typeof values.get(0x05)?.value, 'number');
    assert.deepEqual((await obd.readDtcs('stored')).codes.map((c) => c.code).sort(), ['P0133', 'P0420']);
    assert.equal((await obd.readVehicleInfo()).vin, '9ZZTESTE0XX000001');
  } finally {
    await elm.close();
  }
});

test('integração: CAN 29 bit', async () => {
  const { elm, init, obd } = await open({ protocol: '7' });
  try {
    assert.equal(init.connected, true);
    assert.equal(init.protocol?.code, '7');
    assert.ok(init.ecus.includes('18DAF110'));
    const values = await obd.readPids([0x0C, 0x0D, 0x05]);
    assert.equal(typeof values.get(0x0C)?.value, 'number');
  } finally {
    await elm.close();
  }
});

test('integração: ignição desligada → adaptador OK, carro sem resposta', async () => {
  const { elm, init } = await open({ ignition: false });
  try {
    assert.equal(init.connected, false);
    assert.equal(init.error?.code, 'UNABLE_TO_CONNECT');
    assert.match(init.adapterId || '', /ELM327/);
    assert.equal(typeof init.voltage, 'number');
  } finally {
    await elm.close();
  }
});

test('integração: clone "v2.1" limitado funciona sem o dígito de resposta', async () => {
  const { elm, init, obd } = await open({ adapter: 'clone' });
  try {
    assert.equal(init.connected, true);
    assert.equal(init.optimizations.responseCount, false);
    const values = await obd.readPids([0x0C, 0x0D, 0x05, 0x0B]);
    assert.equal(typeof values.get(0x0C)?.value, 'number');
    const report = await identifyAdapter(elm);
    assert.equal(report.claimedVersion, '2.1');
    assert.notEqual(report.verdict, 'ok', 'um "v2.1" que recusa comandos da v1.4 é clone');
  } finally {
    await elm.close();
  }
});

test('integração: clone bom "v1.5" é reconhecido como clone utilizável', async () => {
  const { elm } = await open();
  try {
    const report = await identifyAdapter(elm);
    assert.equal(report.claimedVersion, '1.5');
    assert.equal(report.verdict, 'clone-ok');
    assert.doesNotMatch(report.summary, /Não aceitou/, 'um clone v1.5 bom aceita todos os comandos até a v1.4');
  } finally {
    await elm.close();
  }
});

test('integração: leitura contínua (LivePoller) produz amostras e para quando o link cai', async () => {
  const { transport, elm, obd } = await open();
  const samples = [];
  let lastError = null;
  const poller = new LivePoller(obd, {
    onSample: (t, values) => samples.push([t, values]),
    onError: (err) => { lastError = err; },
  });
  try {
    poller.setPids([0x0C, 0x0D, 0x05, 0x0B], [0x0F]);
    poller.start();
    await new Promise((r) => setTimeout(r, 700));
    assert.ok(samples.length >= 3, `amostras: ${samples.length}`);
    assert.equal(typeof samples.at(-1)[1].get(0x0C), 'number');
    await poller.pause();
    const paused = samples.length;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(samples.length, paused, 'nada é lido enquanto pausado');
    poller.resume();
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(samples.length > paused);
    transport.simulateLinkLoss(); // as if the Bluetooth link went away
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(lastError?.code, 'DISCONNECTED');
  } finally {
    await poller.stop();
    await elm.close();
  }
});
