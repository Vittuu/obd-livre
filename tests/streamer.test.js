// js/data/streamer.js: the live readings of a drive going to the OBD Livre API in batches, with the
// memory buffer for when the server cannot be reached. No real clock: the timers, the clock and the
// sending are injected, and time only moves when a test moves it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ReadingStreamer, readingsOf, isDefinitiveRejection, describeStreamStatus,
  BATCH_EVERY_MS, MAX_BATCH_CYCLES, BUFFER_MAX_MS,
} from '../js/data/streamer.js';
import { buildTrip } from '../server/readings.js';
import { SyncError } from '../js/data/sync.js';

const T0 = Date.UTC(2026, 11, 5, 8, 0, 0);

/** Lets the promise chains of a send settle (the fake send answers in a microtask). */
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Timers and a clock that only move with advance(): timers fire in deadline order. */
function fakeClock() {
  let now = T0;
  const queue = [];
  return {
    now: () => now,
    set: (t) => { now = t; },
    setTimeout(fn, ms) {
      const timer = { at: now + ms, fn };
      queue.push(timer);
      return timer;
    },
    clearTimeout(timer) {
      const i = queue.indexOf(timer);
      if (i >= 0) queue.splice(i, 1);
    },
    pending: () => queue.length,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        queue.sort((a, b) => a.at - b.at);
        const timer = queue[0];
        if (!timer || timer.at > end) break;
        queue.shift();
        now = timer.at;
        timer.fn();
        await settle();
      }
      now = end;
      await settle();
    },
  };
}

/**
 * A fake server: records every POST (a deep copy of the body, as it would travel) and answers what
 * `answer(call)` says: undefined = 200, an Error = that failure.
 */
function fakeServer(answer = () => undefined) {
  const calls = [];
  const send = async (tripId, body) => {
    const call = { tripId, body: JSON.parse(JSON.stringify(body)) };
    calls.push(call);
    const r = answer(call, calls.length);
    call.ok = !(r instanceof Error);
    if (r instanceof Error) throw r;
    return { ok: true, tripId, seq: body.seq, duplicate: false, stored: body.samples.length };
  };
  return { calls, send };
}

const offline = () => new SyncError('Não foi possível alcançar o servidor.', 'NETWORK');
const validation = (message = 'O campo samples[0].t deve ser um número.') =>
  new SyncError(message, 'INVALID', 400, { body: { error: { code: 'validation_error', message, field: 'samples' } } });

const CONTEXT = {
  vehicle: { label: 'Gol', vin: '9BWZZZ377VT004251' },
  config: { fuel: 'flex', ethanolShare: 0.5, displacementL: 1, ve: 0.85, correction: 1, pricePerUnit: 6.29, method: 'auto' },
  appVersion: '0.4.0',
};

function setup({ answer, configured = () => true, ...options } = {}) {
  const clock = fakeClock();
  const server = fakeServer(answer);
  const statuses = [];
  const logs = [];
  const streamer = new ReadingStreamer({
    send: server.send,
    configured,
    context: () => CONTEXT,
    onStatus: (st) => statuses.push(st),
    onLog: (dir, text) => logs.push([dir, text]),
    timers: clock,
    now: clock.now,
    ...options,
  });
  /** One reading cycle per second (by the clock), `n` times, in step with the timers. */
  const driveSeconds = async (n, speed = 60) => {
    for (let i = 0; i < n; i++) {
      await clock.advance(1000);
      streamer.push(clock.now(), new Map([[0x0D, speed], [0x0C, 2200], [0x0B, 45], [0x1001, 12.6]]));
    }
  };
  return { clock, server, streamer, statuses, logs, driveSeconds };
}

const seqs = (calls) => calls.map((c) => c.body.seq);
const allTimes = (calls) => calls.flatMap((c) => c.body.samples.map((s) => s.t));

// ------------------------------------------------------------------ what goes in a cycle

test('readingsOf: real PIDs preserve numbers and failed readings, excluding derived and invalid values', () => {
  assert.deepEqual(readingsOf(new Map([
    [0x0D, 42], [0x0C, 1800.5], [0x1001, 12.6], [0xA6, 123456.7],
    [0x2001, 3.2], [0x2002, 14.1], [0x2003, 1.5], // consumption, km/L, trip distance: the app's own
    [0x05, null], [0x03, 'malha fechada'], [0x0F, NaN], [0x11, Infinity], [0x42, undefined],
  ])), { '0D': 42, '0C': 1800.5, 1001: 12.6, A6: 123456.7, '05': null });
  assert.equal(readingsOf(new Map([[0x2001, 3]])), null, 'nada real no ciclo');
  assert.equal(readingsOf(new Map()), null);
  assert.equal(readingsOf(undefined), null);
});

// ------------------------------------------------------------------ batches

test('a batch every ~5 s with the readings of that window, numbered from 0, with vehicle, config and version', async () => {
  const { server, streamer, clock, driveSeconds } = setup();
  const startedAt = clock.now();
  streamer.startTrip('viagem-1', startedAt);
  await driveSeconds(4);
  assert.equal(server.calls.length, 0, 'nada antes de 5 s');
  await driveSeconds(1);
  assert.equal(server.calls.length, 1);
  const [first] = server.calls;
  assert.equal(first.tripId, 'viagem-1');
  assert.deepEqual(first.body, {
    seq: 0,
    startedAt: new Date(startedAt).toISOString(),
    final: false,
    ...CONTEXT,
    samples: [1, 2, 3, 4].map((s) => ({ t: startedAt + s * 1000, v: { '0D': 60, '0C': 2200, '0B': 45, 1001: 12.6 } })),
  });
  // The cycle read at the same instant as the timer goes in the next window.
  await driveSeconds(10);
  assert.deepEqual(seqs(server.calls), [0, 1, 2]);
  assert.deepEqual(server.calls.map((c) => c.body.samples.length), [4, 5, 5]);
  assert.deepEqual(allTimes(server.calls), Array.from({ length: 14 }, (_, i) => startedAt + (i + 1) * 1000), 'nada perdido nem repetido');
  assert.equal(BATCH_EVERY_MS, 5000);
});

test('at most 1000 cycles per batch: a fast window is split in order', async () => {
  const { server, streamer, clock } = setup();
  streamer.startTrip('rapida', clock.now());
  for (let i = 0; i < 2500; i++) streamer.push(clock.now() + i, new Map([[0x0C, i]]));
  await clock.advance(5000);
  assert.equal(MAX_BATCH_CYCLES, 1000);
  assert.deepEqual(seqs(server.calls), [0, 1, 2]);
  assert.deepEqual(server.calls.map((c) => c.body.samples.length), [1000, 1000, 500]);
  assert.deepEqual(server.calls.flatMap((c) => c.body.samples.map((s) => s.v['0C'])), Array.from({ length: 2500 }, (_, i) => i));
});

test('no network: the batches wait in memory and go later, oldest first, with the same seq and content', async () => {
  let online = false;
  const { server, streamer, clock, driveSeconds, logs } = setup({ answer: () => (online ? undefined : offline()) });
  streamer.startTrip('sem-rede', clock.now());
  await driveSeconds(60); // one minute on the road without signal
  const tried = server.calls.slice();
  assert.ok(tried.length >= 3, `tentou ${tried.length} vezes`);
  assert.ok(tried.every((c) => c.body.seq === 0), 'só o lote mais antigo é tentado');
  for (const c of tried) assert.deepEqual(c.body, tried[0].body, 'mesmo conteúdo a cada tentativa');
  // Backoff: the tries grow apart (5, 10, 20, 40 s… at most 60 s), never one per cycle.
  assert.ok(tried.length <= 5, `tentativas demais: ${tried.length}`);
  const st = streamer.status();
  assert.equal(st.state, 'error');
  assert.match(st.lastError, /alcançar o servidor/);
  assert.ok(st.bufferedCycles >= 59, `na memória: ${st.bufferedCycles}`);
  assert.ok(st.pendingBatches >= 11);
  assert.equal(logs.filter(([, text]) => /alcançar/.test(text)).length, 1, 'o erro vai para o log uma vez');

  online = true;
  streamer.retryNow(); // network back
  await settle();
  const after = server.calls.slice(tried.length);
  assert.deepEqual(after[0].body, tried[0].body, 'o primeiro reenvio é o mesmo lote 0');
  const sent = after.map((c) => c.body.seq);
  assert.deepEqual(sent, [...sent].sort((a, b) => a - b), 'em ordem');
  assert.deepEqual(sent, Array.from({ length: sent.length }, (_, i) => i), 'sem buraco');
  const times = allTimes(after);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  assert.equal(new Set(times).size, times.length);
  assert.equal(streamer.status().state, 'live');
  assert.equal(streamer.status().bufferedCycles, 0, 'a janela aberta também foi junto');
  assert.equal(streamer.status().lastSentAt, clock.now());
});

test('the memory keeps only the last 10 minutes: the oldest batches go first, and they are counted', async () => {
  let online = false;
  const { server, streamer, clock, driveSeconds } = setup({ answer: () => (online ? undefined : offline()) });
  streamer.startTrip('tunel', clock.now());
  const startedAt = clock.now();
  await driveSeconds(15 * 60); // 15 min without network at one cycle a second
  const st = streamer.status();
  assert.equal(BUFFER_MAX_MS, 10 * 60 * 1000);
  assert.ok(st.dropped >= 290 && st.dropped <= 310, `descartados: ${st.dropped}`);
  assert.ok(st.bufferedSeconds <= 600 + 10, `segundos na memória: ${st.bufferedSeconds}`);
  assert.equal(st.bufferedCycles + st.dropped, 15 * 60, 'cada ciclo está na memória ou foi contado');
  assert.match(describeStreamStatus(st).warning, /descartadas/);

  online = true;
  const before = server.calls.length;
  streamer.retryNow();
  await settle();
  const delivered = server.calls.slice(before).filter((c) => c.body.samples.length);
  const times = allTimes(delivered);
  // The batch already on its way when the memory filled (seq 0) is never cut; the rest is the newest.
  const rest = delivered.filter((c) => c.body.seq !== 0);
  assert.ok(rest[0].body.samples[0].t >= startedAt + 5 * 60 * 1000 - 10_000, 'os mais antigos saíram');
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  const s = rest.map((c) => c.body.seq);
  assert.deepEqual(s, [...s].sort((a, b) => a - b), 'a ordem continua');
});

test('the cycle limit holds too, whichever comes first', async () => {
  const { streamer, clock } = setup({ answer: () => offline(), maxBufferCycles: 100 });
  streamer.startTrip('limite', clock.now());
  for (let i = 0; i < 1000; i++) {
    streamer.push(clock.now() + i * 10, new Map([[0x0C, i]]));
    if (i % 50 === 49) await clock.advance(5000);
  }
  const st = streamer.status();
  assert.ok(st.bufferedCycles <= 100 + 50, `na memória: ${st.bufferedCycles}`);
  assert.equal(st.bufferedCycles + st.dropped, 1000);
});

test('end of the drive: the rest goes in a final batch, and an empty final one when nothing is left', async () => {
  const { server, streamer, clock, driveSeconds } = setup();
  streamer.startTrip('a', clock.now());
  await driveSeconds(7);
  streamer.endTrip();
  await settle();
  assert.deepEqual(server.calls.map((c) => [c.body.seq, c.body.final, c.body.samples.length]), [[0, false, 4], [1, true, 3]]);
  assert.equal(streamer.active, false);
  await clock.advance(5000);
  assert.equal(clock.pending(), 0, 'sem viagem e sem nada esperando, o timer para');

  // Everything already went at the last tick: the final batch is empty.
  streamer.startTrip('b', clock.now());
  await driveSeconds(4);
  await clock.advance(1000);
  const sentB = server.calls.filter((c) => c.tripId === 'b');
  assert.equal(sentB.length, 1);
  streamer.endTrip();
  await settle();
  const last = server.calls.at(-1);
  assert.equal(last.tripId, 'b');
  assert.deepEqual([last.body.seq, last.body.final, last.body.samples], [1, true, []]);

  // A drive with no reading at all still tells the server it is over.
  streamer.startTrip('c', clock.now());
  streamer.endTrip();
  await settle();
  assert.deepEqual(server.calls.at(-1), {
    tripId: 'c', body: { seq: 0, startedAt: new Date(clock.now()).toISOString(), final: true, ...CONTEXT, samples: [] }, ok: true,
  });
});

test('a drive that ends offline keeps its final batch, and the next drive starts at seq 0', async () => {
  let online = false;
  const { server, streamer, clock, driveSeconds } = setup({ answer: () => (online ? undefined : offline()) });
  streamer.startTrip('x', clock.now());
  await driveSeconds(12);
  streamer.endTrip();
  streamer.startTrip('y', clock.now());
  await driveSeconds(6);
  online = true;
  streamer.retryNow();
  await settle();
  const ok = server.calls.filter((c, i, all) => all.findIndex((o) => o.tripId === c.tripId && o.body.seq === c.body.seq) === i);
  assert.deepEqual(ok.map((c) => [c.tripId, c.body.seq, c.body.final]), [
    ['x', 0, false], ['x', 1, false], ['x', 2, true], ['y', 0, false], ['y', 1, false],
  ]);
});

test('401 (wrong token): nothing is thrown away, the sending waits and resumes once the token is fixed', async () => {
  let token = 'errado';
  const auth = () => new SyncError('O servidor recusou o token. Confira o token em Ajustes → Integração.', 'AUTH', 401);
  const { server, streamer, clock, driveSeconds } = setup({ answer: () => (token === 'certo' ? undefined : auth()) });
  streamer.startTrip('t', clock.now());
  await driveSeconds(120);
  const st = streamer.status();
  assert.equal(st.state, 'error');
  assert.match(st.lastError, /token/);
  assert.equal(st.rejected, 0, 'um token errado não é culpa das leituras');
  assert.ok(server.calls.every((c) => c.body.seq === 0));
  assert.ok(server.calls.length <= 6, `com espera crescente: ${server.calls.length} tentativas em 2 min`);
  token = 'certo';
  streamer.retryNow(); // the user saved the right token (App#onSyncConfigChanged)
  await settle();
  assert.equal(streamer.status().state, 'live');
  assert.equal(streamer.status().pendingBatches, 0);
  const delivered = allTimes(server.calls.filter((c) => c.ok));
  assert.equal(delivered.length, 120, 'as 2 min de leituras chegaram, uma vez cada');
  assert.equal(new Set(delivered).size, 120);
});

test('an API from before the live sending (404 not_found on the route): kept in memory, with a message that says so', async () => {
  const old = () => new SyncError('Rota não encontrada.', 'INVALID', 404, { body: { error: { code: 'not_found', message: 'Rota não encontrada.' } } });
  const { streamer, clock, driveSeconds } = setup({ answer: old });
  streamer.startTrip('antigo', clock.now());
  await driveSeconds(10);
  const st = streamer.status();
  assert.equal(st.state, 'error');
  assert.match(st.lastError, /Atualize a OBD Livre API/);
  assert.equal(st.rejected, 0);
  assert.equal(st.bufferedCycles, 10);
  // Another service at that address (a 404 page that is not the API's): the usual message.
  const other = setup({ answer: () => new SyncError('Endereço encontrado, mas não é a OBD Livre API (confira a porta e o caminho).', 'INVALID', 404, { text: 'Cannot POST' }) });
  other.streamer.startTrip('x', other.clock.now());
  await other.driveSeconds(6);
  assert.match(other.streamer.status().lastError, /não é a OBD Livre API/);
});

test('a batch the server refuses for good (400 validation_error) is dropped and counted; the next ones go on', async () => {
  const { server, streamer, clock, driveSeconds, logs } = setup({ answer: (call) => (call.body.seq === 1 ? validation() : undefined) });
  streamer.startTrip('r', clock.now());
  await driveSeconds(20);
  assert.deepEqual(server.calls.map((c) => c.body.seq), [0, 1, 2, 3], 'o lote recusado é tentado uma vez só');
  const st = streamer.status();
  assert.equal(st.rejected, 5);
  assert.equal(st.state, 'live', 'não trava o envio');
  assert.equal(st.lastError, null, 'os lotes seguintes passaram');
  assert.deepEqual(logs, [['error', 'Envio ao vivo: o servidor recusou 5 leituras: O campo samples[0].t deve ser um número.']]);
  assert.match(describeStreamStatus(st).warning, /5 leituras recusadas pelo servidor/);
});

test('a refused final batch still ends the drive (same seq, no readings); a 413 is split in two', async () => {
  const { server, streamer, clock, driveSeconds } = setup({
    answer: (call) => {
      if (call.body.final && call.body.samples.length) return validation();
      if (call.body.samples.length > 3) return new SyncError('Dados grandes demais para o servidor.', 'INVALID', 413);
      return undefined;
    },
  });
  streamer.startTrip('f', clock.now());
  await driveSeconds(6); // seq 0 with 4 cycles: too large → 2 + 2
  assert.deepEqual(server.calls.map((c) => [c.body.seq, c.body.samples.length]), [[0, 4], [0, 2], [1, 2]]);
  streamer.endTrip(); // 2 cycles left, final → refused
  await settle();
  assert.deepEqual(server.calls.slice(3).map((c) => [c.body.seq, c.body.final, c.body.samples.length]), [[2, true, 2], [2, true, 0]]);
  assert.equal(streamer.active, false);
  assert.equal(streamer.status().rejected, 2);
});

test('isDefinitiveRejection: only what can never pass by sending again', () => {
  assert.equal(isDefinitiveRejection(validation()), true);
  assert.equal(isDefinitiveRejection(new SyncError('x', 'INVALID', 413)), true);
  assert.equal(isDefinitiveRejection(new SyncError('x', 'INVALID', 422)), true);
  assert.equal(isDefinitiveRejection(new SyncError('x', 'INVALID', 400)), false, 'um 400 de proxy, sem validation_error');
  for (const status of [401, 403, 404, 408, 429, 500, 502, 503]) {
    assert.equal(isDefinitiveRejection(new SyncError('x', 'SERVER', status)), false, String(status));
  }
  assert.equal(isDefinitiveRejection(offline()), false);
  assert.equal(isDefinitiveRejection(new Error('x')), false);
});

test('without a server set up nothing is sent; set up mid-drive, what is in memory goes at once', async () => {
  let configured = false;
  const { server, streamer, clock, driveSeconds } = setup({ configured: () => configured });
  streamer.startTrip('n', clock.now());
  await driveSeconds(30);
  assert.equal(server.calls.length, 0);
  const st = streamer.status();
  assert.equal(st.state, 'not-configured');
  assert.match(describeStreamStatus(st).line, /não estão indo para lugar nenhum/);
  configured = true;
  streamer.retryNow();
  await settle();
  assert.deepEqual(seqs(server.calls), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(allTimes(server.calls).length, 30);
});

test('describeStreamStatus: what the Integração card and the top bar say', () => {
  const base = {
    state: 'live', configured: true, tripId: 'a', lastSentAt: T0, lastError: null,
    bufferedCycles: 0, bufferedSeconds: 0, pendingBatches: 0, dropped: 0, rejected: 0,
  };
  const fmt = { formatDate: () => '05/12/2026 05:00' };
  assert.deepEqual(describeStreamStatus(base, fmt), {
    line: 'Enviando as leituras ao vivo para o servidor. Último envio: 05/12/2026 05:00.', short: 'Enviando', error: false, warning: null,
  });
  const err = describeStreamStatus({ ...base, state: 'error', lastError: 'Não foi possível alcançar o servidor.', bufferedCycles: 1234, bufferedSeconds: 200 }, fmt);
  assert.equal(err.line, 'Sem conseguir enviar: Não foi possível alcançar o servidor. 1.234 leituras (3 min 20 s) esperando na memória para reenvio. Último envio: 05/12/2026 05:00.');
  assert.equal(err.short, 'Sem rede');
  assert.equal(err.error, true);
  assert.match(describeStreamStatus({ ...base, tripId: null, lastSentAt: null }).line, /^Nenhuma viagem em andamento/);
  assert.match(describeStreamStatus({ ...base, tripId: null, pendingBatches: 2 }).line, /^Terminando de enviar/);
  const lost = describeStreamStatus({ ...base, dropped: 1, rejected: 2 });
  assert.equal(lost.warning, '1 leitura descartada porque o celular ficou tempo demais sem alcançar o servidor (a memória guarda só os últimos 10 minutos). 2 leituras recusadas pelo servidor.');
});

for (const ended of [false, true]) {
  test(`413 preserves queued configuration order and sequence allocation (${ended ? 'ended' : 'active'})`, async () => {
    let online = false;
    let context = CONTEXT;
    const { server, streamer, clock, driveSeconds } = setup({
      configured: () => online,
      context: () => context,
      answer: ({ body }) => body.samples.length > 2
        ? new SyncError('Too large', 'INVALID', 413) : undefined,
    });
    try {
      streamer.startTrip('split-order', clock.now());
      await driveSeconds(5);
      context = { ...CONTEXT, config: { ...CONTEXT.config, fuel: 'gasoline', pricePerUnit: 8 } };
      await driveSeconds(5);
      if (ended) streamer.endTrip();
      online = true;
      streamer.retryNow();
      await settle();
      if (!ended) {
        await driveSeconds(5);
        streamer.endTrip();
        await settle();
      }
      const accepted = server.calls.filter((call) => call.ok);
      assert.deepEqual(seqs(accepted), accepted.map((_, i) => i), 'unique, chronological sequences, including future batches');
      const times = allTimes(accepted);
      assert.deepEqual(times, Array.from({ length: ended ? 10 : 15 }, (_, i) => T0 + (i + 1) * 1000));
      assert.equal(accepted.filter((call) => call.body.final).length, 1);
      assert.equal(accepted.at(-1).body.final, true);
      const stored = buildTrip('split-order', accepted.map((call) => call.body));
      assert.equal(stored.fuel, 'gasoline', 'older split parts cannot override the latest configuration');
      assert.equal(streamer.status().pendingBatches, 0);
    } finally {
      streamer.dispose();
    }
  });
}

test('explicit failed readings reach the server without refreshing cached speed', async () => {
  const { server, streamer, clock } = setup();
  try {
    streamer.startTrip('failed-speed', clock.now());
    streamer.push(clock.now(), new Map([[0x0D, 72]]));
    for (let i = 0; i < 19; i++) {
      await clock.advance(1000);
      streamer.push(clock.now(), new Map([[0x0D, null]]));
    }
    streamer.endTrip();
    await settle();
    const accepted = server.calls.filter((call) => call.ok);
    assert.equal(accepted.flatMap((call) => call.body.samples).filter((sample) => sample.v['0D'] === null).length, 19);
    assert.ok(Math.abs(buildTrip('failed-speed', accepted.map((call) => call.body)).distanceKm - 0.1) < 1e-9);
  } finally {
    streamer.dispose();
  }
});


test('splitting an ended trip leaves the next trip sequences intact and retries a lost answer unchanged', async () => {
  let online = false;
  let lostAnswer = false;
  const { server, streamer, clock, driveSeconds } = setup({
    configured: () => online,
    answer: ({ tripId, body }) => {
      if (body.samples.length > 2) return new SyncError('Too large', 'INVALID', 413);
      if (tripId === 'first' && body.seq === 1 && !lostAnswer) {
        lostAnswer = true;
        return offline();
      }
      return undefined;
    },
  });
  try {
    streamer.startTrip('first', clock.now());
    await driveSeconds(5);
    streamer.endTrip();
    streamer.startTrip('second', clock.now());
    await driveSeconds(2);
    online = true;
    streamer.retryNow();
    await settle();
    const failed = server.calls.at(-1);
    assert.equal(lostAnswer, true);
    streamer.retryNow();
    await settle();
    const retried = server.calls[server.calls.indexOf(failed) + 1];
    assert.deepEqual(retried.body, failed.body, 'a potentially accepted batch keeps its idempotency key and content');
    streamer.endTrip();
    await settle();
    for (const id of ['first', 'second']) {
      const accepted = server.calls.filter((call) => call.ok && call.tripId === id);
      assert.deepEqual(seqs(accepted), accepted.map((_, i) => i));
      assert.equal(accepted.at(-1).body.final, true);
    }
    assert.equal(streamer.status().pendingBatches, 0);
  } finally {
    streamer.dispose();
  }
});
