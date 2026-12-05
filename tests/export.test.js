import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  framesToCsv, sessionToJson, parseSessionJson, csvFilename, downloadText, shareText,
  diagnosticReportText, normalizeSessionMeta, SESSION_FORMAT, SESSION_VERSION,
} from '../js/data/export.js';
import { Recorder, openStore, CHUNK_FRAMES } from '../js/data/store.js';

// Times are built from local components so the expected strings do not depend on the time zone.
const t0 = new Date(2026, 11, 4, 23, 10, 5, 0).getTime();
const BOM = String.fromCharCode(0xfeff);

const meta = {
  id: 7,
  chunkCount: 1,
  label: 'Teste',
  startedAt: t0,
  endedAt: t0 + 3000,
  frameCount: 3,
  vehicle: { label: 'Gol 1.0', vin: '9ZZTESTE0XX000001', protocol: '6' },
  columns: [
    { id: 0x0C, key: 'rpm', name: 'Rotação', unit: 'rpm', decimals: 0 },
    { id: 0x05, key: 'ect', name: 'Temperatura do motor', unit: '°C', decimals: 1 },
    { id: 0x1001, key: 'volt', name: 'Tensão; bateria', unit: 'V', decimals: 2 },
  ],
  summary: { distanceKm: 1.5 },
};

const frames = [
  [t0 + 123, 812.4, 85.25, 14.1],
  [t0 + 1123, null, -0.04, 13.987],
  [t0 + 2500, 1500.5, 90, null],
];

describe('framesToCsv', () => {
  it('br: BOM, ";" separator, decimal comma, per-column decimals, empty cells for null', () => {
    const expected = BOM +
      'data_hora;t_s;Rotação (rpm);Temperatura do motor (°C);"Tensão; bateria (V)"\r\n' +
      '04/12/2026 23:10:05;0,123;812;85,3;14,10\r\n' +
      '04/12/2026 23:10:06;1,123;;0,0;13,99\r\n' +
      '04/12/2026 23:10:07;2,500;1501;90,0;\r\n';
    const csv = framesToCsv(meta, frames, { variant: 'br' });
    assert.equal(csv.charCodeAt(0), 0xfeff, 'starts with the UTF-8 BOM');
    assert.equal(csv, expected);
    assert.equal(framesToCsv(meta, frames), expected, 'br is the default');
    assert.equal(Buffer.from(csv, 'utf8').subarray(0, 3).toString('hex'), 'efbbbf');
  });

  it('intl: no BOM, "," separator, decimal point', () => {
    const expected =
      'data_hora,t_s,Rotação (rpm),Temperatura do motor (°C),Tensão; bateria (V)\r\n' +
      '2026-12-04 23:10:05.123,0.123,812,85.3,14.10\r\n' +
      '2026-12-04 23:10:06.123,1.123,,0.0,13.99\r\n' +
      '2026-12-04 23:10:07.500,2.500,1501,90.0,\r\n';
    const csv = framesToCsv(meta, frames, { variant: 'intl' });
    assert.notEqual(csv.charCodeAt(0), 0xfeff, 'no BOM');
    assert.equal(csv, expected);
  });

  it('data_hora: DD/MM/AAAA HH:mm:ss for br (a date in Excel pt-BR), ISO order with ms for intl', () => {
    const t = new Date(2026, 0, 2, 3, 4, 5, 6).getTime(); // single digits are zero padded
    const m = { startedAt: t, columns: [{ name: 'v', unit: '' }] };
    const br = framesToCsv(m, [[t, 1], [t + 999, 2]], { variant: 'br' }).slice(1).split('\r\n');
    assert.deepEqual(br.slice(1, 3), ['02/01/2026 03:04:05;0,000;1', '02/01/2026 03:04:06;0,999;2']);
    assert.match(br[1].split(';')[0], /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/, 'no milliseconds: t_s has them');
    const intl = framesToCsv(m, [[t, 1]], { variant: 'intl' }).split('\r\n');
    assert.equal(intl[1], '2026-01-02 03:04:05.006,0.000,1');
    // A finite timestamp outside the Date range gives an empty cell, never a placeholder.
    const huge = 8.64e15 + 1;
    assert.equal(framesToCsv({ columns: [] }, [[huge]], { variant: 'br' }), `${BOM}data_hora;t_s\r\n;0,000\r\n`);
    assert.equal(framesToCsv({ columns: [] }, [[huge]], { variant: 'intl' }), 'data_hora,t_s\r\n,0.000\r\n');
  });

  it('quotes fields with separators, quotes or line breaks and neutralizes formulas', () => {
    const m = {
      startedAt: t0,
      columns: [
        { name: 'A, "B"', unit: '' },
        { name: 'linha\nquebrada', unit: 'x' },
        { name: '=HYPERLINK("http://x")', unit: '' },
      ],
    };
    const csv = framesToCsv(m, [[t0, 1, 2, 3]], { variant: 'intl' });
    const header = csv.split('\r\n')[0];
    // Control characters in names are normalized to spaces before writing.
    assert.equal(header, 'data_hora,t_s,"A, ""B""",linha quebrada (x),"\'=HYPERLINK(""http://x"")"');
  });

  it('formats values without decimals automatically and skips malformed rows', () => {
    const m = { startedAt: t0, columns: [{ name: 'v', unit: '' }] };
    const csv = framesToCsv(m, [[t0, 1.25], null, ['x', 1], [t0 + 1000, 3], [t0 + 2000, 0.1 + 0.2], [t0 + 3000, NaN]],
      { variant: 'intl' });
    assert.deepEqual(csv.split('\r\n'), [
      'data_hora,t_s,v',
      '2026-12-04 23:10:05.000,0.000,1.25',
      '2026-12-04 23:10:06.000,1.000,3',
      '2026-12-04 23:10:07.000,2.000,0.3',
      '2026-12-04 23:10:08.000,3.000,',
      '',
    ]);
  });

  it('uses the first frame as the start when startedAt is missing or inconsistent', () => {
    const m = { columns: [] };
    const csv = framesToCsv(m, [[t0 + 5000], [t0 + 6500]], { variant: 'intl' });
    assert.deepEqual(csv.split('\r\n').slice(1, 3).map((l) => l.split(',')[1]), ['0.000', '1.500']);
    const late = framesToCsv({ startedAt: t0 + 60000, columns: [] }, [[t0]], { variant: 'intl' });
    assert.equal(late.split('\r\n')[1].split(',')[1], '0.000');
  });

  it('pads short rows and tolerates garbage arguments', () => {
    const csv = framesToCsv(meta, [[t0 + 1000, 900]], { variant: 'intl' });
    assert.equal(csv.split('\r\n')[1], '2026-12-04 23:10:06.000,1.000,900,,');
    assert.equal(framesToCsv(null, null, null), `${BOM}data_hora;t_s\r\n`);
    assert.equal(framesToCsv(undefined, undefined), `${BOM}data_hora;t_s\r\n`);
  });
});

describe('sessionToJson / parseSessionJson', () => {
  it('writes { format, version, meta, frames } without store bookkeeping', () => {
    const obj = JSON.parse(sessionToJson(meta, frames));
    assert.deepEqual(Object.keys(obj), ['format', 'version', 'meta', 'frames']);
    assert.equal(obj.format, SESSION_FORMAT);
    assert.equal(obj.format, 'obd-livre-session');
    assert.equal(obj.version, SESSION_VERSION);
    assert.equal(obj.version, 1);
    assert.equal('id' in obj.meta, false);
    assert.equal('chunkCount' in obj.meta, false);
    assert.deepEqual(obj.frames, frames);
  });

  it('round-trips meta and frames', () => {
    const json = sessionToJson(meta, frames);
    const back = parseSessionJson(json);
    assert.deepEqual(back.frames, frames);
    assert.equal(back.skippedFrames, 0);
    assert.deepEqual(back.meta, {
      label: 'Teste',
      startedAt: t0,
      endedAt: t0 + 3000,
      frameCount: 3,
      vehicle: { label: 'Gol 1.0', vin: '9ZZTESTE0XX000001', protocol: '6' },
      columns: meta.columns.map((c) => ({ ...c })),
      summary: { distanceKm: 1.5 },
    });
    assert.equal(sessionToJson(back.meta, back.frames), json, 'idempotent');
  });

  it('accepts a BOM and binary input', () => {
    const json = sessionToJson(meta, frames);
    assert.deepEqual(parseSessionJson(`${BOM}${json}`).frames, frames);
    assert.deepEqual(parseSessionJson(new TextEncoder().encode(json)).frames, frames);
  });

  it('cleans values, pads rows, sorts by time and counts skipped rows', () => {
    const text = JSON.stringify({
      format: 'obd-livre-session',
      version: 1,
      meta: { columns: [{ name: 'a' }, { name: 'b' }], label: 42 },
      frames: [[3000, 1, 'x'], 'junk', [1000, 5], [null, 1, 2], [2000, 1, 2, 99]],
    });
    const r = parseSessionJson(text);
    assert.deepEqual(r.frames, [[1000, 5, null], [2000, 1, 2], [3000, 1, null]]);
    assert.equal(r.skippedFrames, 2);
    assert.equal(r.meta.label, '');
    assert.equal(r.meta.startedAt, 1000);
    assert.equal(r.meta.endedAt, 3000);
    assert.equal(r.meta.frameCount, 3);
    assert.deepEqual(r.meta.columns.map((c) => c.key), ['col1', 'col2']);
    assert.deepEqual(r.meta.vehicle, { label: '', vin: null, protocol: null });
  });

  it('throws pt-BR errors for invalid files', () => {
    const ok = JSON.parse(sessionToJson(meta, frames));
    const cases = [
      [42, /não é texto/],
      ['', /vazio/],
      ['   ', /vazio/],
      ['{"format":', /JSON válido/],
      ['[1,2]', /não é uma sessão/],
      [JSON.stringify({ ...ok, format: 'outra-coisa' }), /não é uma sessão/],
      [JSON.stringify({ ...ok, version: 0 }), /versão/],
      [JSON.stringify({ ...ok, version: '1' }), /versão/],
      [JSON.stringify({ ...ok, version: 2 }), /versão mais nova/],
      [JSON.stringify({ ...ok, meta: null }), /metadados/],
      [JSON.stringify({ ...ok, meta: { ...ok.meta, columns: 'rpm' } }), /colunas/],
      [JSON.stringify({ ...ok, frames: {} }), /registros/],
      [JSON.stringify({ ...ok, frames: [['x'], null] }), /nenhum registro/],
    ];
    for (const [input, re] of cases) {
      assert.throws(() => parseSessionJson(/** @type {any} */ (input)), (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, re, `input ${String(input).slice(0, 40)}`);
        return true;
      });
    }
  });

  it('accepts an empty session', () => {
    const r = parseSessionJson(sessionToJson({ ...meta, startedAt: t0 }, []));
    assert.deepEqual(r.frames, []);
    assert.equal(r.meta.frameCount, 0);
  });

  it('is safe against prototype pollution in imported files', () => {
    const text = '{"format":"obd-livre-session","version":1,"meta":{"columns":[],"__proto__":{"evil":1},' +
      '"summary":{"__proto__":{"evil":1},"ok":1}},"frames":[]}';
    const r = parseSessionJson(text);
    assert.equal(/** @type {any} */ ({}).evil, undefined);
    assert.equal(/** @type {any} */ (r.meta).evil, undefined);
    assert.deepEqual(r.meta.summary, { ok: 1 });
  });
});

describe('normalizeSessionMeta', () => {
  it('keeps unknown primitive fields and drops objects and store bookkeeping', () => {
    const m = normalizeSessionMeta({ ...meta, appVersion: '0.1.0', notes: { a: 1 }, imported: true }, frames);
    assert.equal(/** @type {any} */ (m).appVersion, '0.1.0');
    assert.equal('notes' in m, false);
    assert.equal('imported' in m, false);
    assert.equal('id' in m, false);
  });

  it('accepts a protocol object (name → protocol, code → protocolCode) and cleans the VIN', () => {
    const m = normalizeSessionMeta({ vehicle: { vin: ' 9zz teste0xx000001 ', protocol: { code: '6', name: 'CAN' } } }, []);
    assert.deepEqual(m.vehicle, { label: '', vin: '9ZZTESTE0XX000001', protocol: 'CAN', protocolCode: '6' });
    const codeOnly = normalizeSessionMeta({ vehicle: { protocol: { code: 'A6' } } }, []);
    assert.deepEqual(codeOnly.vehicle, { label: '', vin: null, protocol: 'A6', protocolCode: 'A6' });
  });

  it('keeps the full protocol name (up to 100 characters)', () => {
    const name = 'ISO 15765-4 CAN (11 bits, 500 kbps)';
    const m = normalizeSessionMeta({ vehicle: { protocol: name } }, []);
    assert.equal(m.vehicle.protocol, name, 'not cut at "ISO 15765-4 CAN "');
    assert.equal('protocolCode' in m.vehicle, false, 'no code key when there is no code');
    assert.equal(normalizeSessionMeta({ vehicle: { protocol: 'x'.repeat(150) } }, []).vehicle.protocol, 'x'.repeat(100));
    assert.equal(normalizeSessionMeta({ vehicle: { protocol: { code: '6', name: 'y'.repeat(150) } } }, []).vehicle.protocol,
      'y'.repeat(100));
  });

  it('keeps an optional short protocolCode', () => {
    const vehicle = (v) => normalizeSessionMeta({ vehicle: v }, []).vehicle;
    assert.deepEqual(vehicle({ label: 'Gol', protocol: 'ISO 15765-4 CAN (11 bits, 500 kbps)', protocolCode: ' 6 ' }),
      { label: 'Gol', vin: null, protocol: 'ISO 15765-4 CAN (11 bits, 500 kbps)', protocolCode: '6' });
    assert.equal(vehicle({ protocolCode: 6 }).protocolCode, '6', 'integer code becomes a string');
    assert.deepEqual(vehicle({ protocolCode: '3' }), { label: '', vin: null, protocol: null, protocolCode: '3' });
    assert.equal(vehicle({ protocol: { code: '6', name: 'CAN' }, protocolCode: '7' }).protocolCode, '7', 'explicit code wins');
    for (const bad of ['', '   ', 'ISO 15765-4 CAN', null, -1, 1.5, NaN, { code: '6' }, ['6']]) {
      assert.equal('protocolCode' in vehicle({ protocol: 'CAN', protocolCode: bad }), false, `rejects ${String(bad)}`);
    }
  });

  it('round-trips the protocol name and code through JSON', () => {
    const name = 'ISO 15765-4 CAN (11 bits, 500 kbps)';
    const withCode = { ...meta, vehicle: { label: 'Gol 1.0', vin: null, protocol: name, protocolCode: '6' } };
    const back = parseSessionJson(sessionToJson(withCode, frames));
    assert.deepEqual(back.meta.vehicle, { label: 'Gol 1.0', vin: null, protocol: name, protocolCode: '6' });
  });
});

describe('csvFilename', () => {
  const start = new Date(2026, 11, 4, 23, 10, 59).getTime();

  it('builds obd-livre_<date>_<time>_<label>.csv with safe characters', () => {
    assert.equal(csvFilename({ startedAt: start, label: 'Viagem São Paulo / Santos' }, 'br'),
      'obd-livre_2026-12-04_23-10_Viagem-Sao-Paulo-Santos.csv');
    assert.equal(csvFilename({ startedAt: start, label: 'Teste' }), 'obd-livre_2026-12-04_23-10_Teste.csv');
  });

  it('distinguishes the variants', () => {
    assert.equal(csvFilename({ startedAt: start, label: 'x' }, 'intl'), 'obd-livre_2026-12-04_23-10_x_intl.csv');
    assert.equal(csvFilename({ startedAt: start, label: 'x' }, 'json'), 'obd-livre_2026-12-04_23-10_x.json');
  });

  it('falls back to the vehicle label, omits empty labels and handles bad dates', () => {
    assert.equal(csvFilename({ startedAt: start, vehicle: { label: 'Onix' } }), 'obd-livre_2026-12-04_23-10_Onix.csv');
    assert.equal(csvFilename({ startedAt: start, label: '***' }), 'obd-livre_2026-12-04_23-10.csv');
    assert.equal(csvFilename({ startedAt: NaN, label: 'a' }), 'obd-livre_sem-data_a.csv');
    assert.equal(csvFilename(/** @type {any} */ (null)), 'obd-livre_sem-data.csv');
    const long = csvFilename({ startedAt: start, label: 'a'.repeat(100) });
    assert.equal(long, `obd-livre_2026-12-04_23-10_${'a'.repeat(40)}.csv`);
    assert.match(csvFilename({ startedAt: start, label: '../../etc/passwd' }), /^obd-livre_2026-12-04_23-10_etc-passwd\.csv$/);
  });
});

describe('diagnosticReportText', () => {
  const report = {
    when: new Date(2026, 11, 4, 23, 10, 5),
    environment: { appVersion: '0.1.0', userAgent: 'Mozilla/5.0 (Linux; Android 14)', serial: true, bluetooth: false },
    adapter: {
      idString: 'ELM327 v2.1', claimedVersion: '2.1', description: 'OBDII to RS232 Interpreter', stn: null,
      tests: [
        { cmd: 'ATDPN', introducedIn: '1.0', supported: true, response: 'A6' },
        { cmd: 'ATCRA', introducedIn: '1.3', supported: false, response: '?' },
      ],
      estimatedVersion: '1.2', verdict: 'clone-limited', summary: 'Clone v1.x que se declara v2.1.',
    },
    init: {
      adapterId: 'ELM327 v2.1', version: '2.1', voltage: 12.6, connected: true,
      protocol: { code: '6', name: 'ISO 15765-4 CAN (11 bits, 500 kbps)', auto: true },
      ecus: ['7E8', '7E9'], engineEcu: '7E8', supported01: [0x01, 0x04, 0x05, 0x0C, 0x0D, 0x20],
      error: null, optimizations: { multiPid: true, responseCount: false, physical: true },
    },
    voltage: 12.6,
    vehicle: { vin: '9ZZTESTE0XX000001', calibrationIds: ['CAL123'], cvns: [], ecuName: 'ECM-EngineControl' },
    steps: [
      { key: 'open', label: 'Abrir conexão', status: 'ok', ms: 120.4 },
      { label: 'Ler VIN', ok: false, error: { code: 'NO_DATA', message: 'Sem resposta' } },
      'Etapa em texto',
    ],
    notes: 'Motor ligado.\nTeste feito na garagem.',
  };

  it('renders every section in pt-BR', () => {
    const text = diagnosticReportText(report);
    const expectedLines = [
      'OBD Livre — Relatório de diagnóstico',
      'Data: 04/12/2026 23:10:05',
      'AMBIENTE',
      '  Versão do app: 0.1.0',
      '  Web Serial: sim',
      '  Web Bluetooth: não',
      'ADAPTADOR',
      '  Identificação (ATI): ELM327 v2.1',
      '  Chip STN/OBDLink: não',
      '  Avaliação: Clone com limitações',
      '    [OK] ATDPN (desde v1.0) → A6',
      '    [NÃO] ATCRA (desde v1.3) → ?',
      'CONEXÃO COM O VEÍCULO',
      '  Comunicação com a ECU: sim',
      '  Protocolo: ISO 15765-4 CAN (11 bits, 500 kbps) [6], detectado automaticamente',
      '  ECUs que responderam: 7E8, 7E9',
      '  PIDs suportados (modo 01): 6: 01 04 05 0C 0D 20',
      '  Otimizações: vários PIDs por pedido sim; contagem de respostas não; endereçamento físico sim',
      '  Tensão: 12,6 V',
      '  Erro: nenhum',
      'TENSÃO DA BATERIA',
      '  12,6 V',
      'VEÍCULO',
      '  VIN (chassi): 9ZZTESTE0XX******',
      '  IDs de calibração: CAL123',
      '  CVNs: —',
      '  Nome da ECU: ECM-EngineControl',
      'ETAPAS',
      '  1. [OK] Abrir conexão (120 ms)',
      '  2. [FALHA] Ler VIN — Sem resposta (NO_DATA)',
      '  3. Etapa em texto',
      'OBSERVAÇÕES',
      '  - Motor ligado.',
      '  - Teste feito na garagem.',
    ];
    const lines = text.split('\n');
    for (const line of expectedLines) assert.ok(lines.includes(line), `missing line: ${line}\n---\n${text}`);
    assert.ok(text.endsWith('\n'));
    assert.equal(text.includes('9ZZTESTE0XX000001'), false, 'VIN serial masked');
  });

  it('shows the full VIN on request', () => {
    assert.ok(diagnosticReportText({ ...report, fullVin: true }).includes('9ZZTESTE0XX000001'));
  });

  it('tolerates missing and odd fields', () => {
    for (const r of [undefined, null, 42, 'x', {}, { when: 'ontem' }, {
      environment: 'Android 14', adapter: 5, init: [], vehicle: 'abc', steps: 'nenhuma',
      notes: [null, 'a', 7], voltage: null, when: NaN,
    }]) {
      const text = diagnosticReportText(/** @type {any} */ (r));
      assert.equal(typeof text, 'string');
      assert.ok(text.startsWith('OBD Livre — Relatório de diagnóstico\n'));
      assert.ok(text.endsWith('\n'));
    }
    const odd = diagnosticReportText({ voltage: null, steps: [], when: 'ontem' });
    assert.ok(odd.includes('Data: ontem'));
    assert.ok(odd.includes('  não medida'));
  });

  it('does not throw on circular or exotic values', () => {
    const env = /** @type {any} */ ({ a: 1 });
    env.self = env;
    const text = diagnosticReportText({ environment: env, steps: [{ name: 'x', detail: env }], notes: [Symbol('s')] });
    assert.ok(text.includes('AMBIENTE'));
  });
});

describe('downloadText / shareText', () => {
  it('downloadText throws a pt-BR error outside the browser', () => {
    assert.throws(() => downloadText('a.csv', 'x'), /Não é possível salvar arquivos/);
  });

  it('downloadText clicks a temporary <a download> link', () => {
    const clicked = [];
    const body = { children: [], appendChild(el) { this.children.push(el); } };
    /** @type {any} */ (globalThis).document = {
      body,
      documentElement: body,
      createElement: () => ({
        style: {},
        click() { clicked.push({ href: this.href, download: this.download }); },
        remove() { body.children.splice(body.children.indexOf(this), 1); },
      }),
    };
    try {
      downloadText('obd/livre.csv', 'a;b', undefined);
      assert.equal(clicked.length, 1);
      assert.equal(clicked[0].download, 'obd_livre.csv');
      assert.match(clicked[0].href, /^blob:/);
      assert.equal(body.children.length, 0, 'link removed');
    } finally {
      delete /** @type {any} */ (globalThis).document;
    }
  });

  it('shareText reports whether the share sheet was used', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const setNav = (nav) => Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
    try {
      setNav(undefined);
      assert.equal(await shareText('a.csv', 'x'), false);
      let shared = null;
      setNav({ canShare: () => true, share: async (data) => { shared = data; } });
      assert.equal(await shareText('a.csv', 'x;y'), true);
      assert.equal(shared.files[0].name, 'a.csv');
      assert.equal(shared.files[0].type, 'text/csv');
      setNav({ canShare: () => false, share: async () => {} });
      assert.equal(await shareText('a.json', '{}'), false);
      setNav({ canShare: () => true, share: async () => { throw new DOMException('cancel', 'AbortError'); } });
      assert.equal(await shareText('a.csv', 'x'), true, 'user dismissed the sheet: no fallback needed');
      setNav({ canShare: () => true, share: async () => { throw new DOMException('no', 'NotAllowedError'); } });
      assert.equal(await shareText('a.csv', 'x'), false);
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else delete /** @type {any} */ (globalThis).navigator;
    }
  });
});

// -------------------------------------------------------------------------------------------
// store.js: the IndexedDB part is browser-only; the Recorder is tested against an in-memory
// store implementing the same interface, and the recorded frames go through the exporters.
// -------------------------------------------------------------------------------------------

function memoryStore({ failAppends = 0 } = {}) {
  const sessions = new Map();
  const chunks = new Map();
  let nextId = 1;
  let failures = failAppends;
  return {
    sessions,
    chunks,
    calls: [],
    async createSession(info) {
      const id = nextId++;
      sessions.set(id, { id, label: '', frameCount: 0, endedAt: null, summary: null, ...structuredClone(info) });
      return id;
    },
    async appendFrames(sessionId, seq, frames) {
      this.calls.push({ sessionId, seq, n: frames.length });
      if (failures > 0) {
        failures -= 1;
        throw new Error('falha simulada');
      }
      chunks.set(`${sessionId}:${seq}`, structuredClone(frames));
    },
    async endSession(sessionId, info) {
      Object.assign(sessions.get(sessionId), structuredClone(info));
    },
    async getSession(id) {
      return sessions.has(id) ? structuredClone(sessions.get(id)) : null;
    },
    getFrames(sessionId) {
      return [...chunks.entries()]
        .filter(([k]) => k.startsWith(`${sessionId}:`))
        .sort((a, b) => Number(a[0].split(':')[1]) - Number(b[0].split(':')[1]))
        .flatMap(([, f]) => f);
    },
  };
}

const recColumns = [
  { id: 0x0C, key: 'rpm', name: 'Rotação', unit: 'rpm', decimals: 0 },
  { id: 0x0D, key: 'speed', name: 'Velocidade', unit: 'km/h', decimals: 0 },
];

describe('store.js', () => {
  it('imports in Node and openStore() rejects with a pt-BR message without IndexedDB', async () => {
    assert.equal(CHUNK_FRAMES, 500);
    await assert.rejects(openStore(), /IndexedDB/);
  });
});

describe('Recorder (in-memory store)', () => {
  it('records, flushes in chunks of 500 and finalizes the session', async () => {
    const store = memoryStore();
    let clock = t0;
    const rec = new Recorder(store, { vehicle: { label: 'Gol' }, columns: recColumns, now: () => clock });
    assert.equal(rec.recording, false);
    const id = await rec.start();
    assert.equal(id, 1);
    assert.equal(await rec.start(), 1, 'start() while recording returns the same id');
    assert.equal(rec.recording, true);
    assert.equal(rec.startedAt, t0);
    let flushCalls = 0;
    const realFlush = rec.flush.bind(rec);
    rec.flush = () => {
      flushCalls += 1;
      return realFlush();
    };
    for (let i = 0; i < 1203; i++) rec.push(t0 + i * 100, [800 + i, i % 120]);
    assert.equal(rec.frameCount, 1203);
    assert.equal(flushCalls, 1, 'size-triggered flushes are coalesced');
    await realFlush();
    assert.deepEqual(store.calls.map((c) => [c.seq, c.n]), [[0, 500], [1, 500], [2, 203]]);
    clock = t0 + 200000;
    const summary = { distanceKm: 2.5 };
    const m = await rec.stop(summary);
    assert.equal(rec.recording, false);
    assert.equal(m.frameCount, 1203);
    assert.equal(m.endedAt, t0 + 200000);
    assert.deepEqual(m.summary, summary);
    const stored = store.getFrames(id);
    assert.equal(stored.length, 1203);
    assert.deepEqual(stored[0], [t0, 800, 0]);
    assert.deepEqual(stored[1202], [t0 + 120200, 2002, 1202 % 120]);
    assert.ok(store.calls.every((c) => c.n <= CHUNK_FRAMES));
    assert.deepEqual(await rec.stop(), m, 'stop() is idempotent');
    rec.push(t0, [1, 2]);
    assert.equal(rec.frameCount, 1203, 'push after stop is ignored');
  });

  it('accepts Map values keyed by column id and stores non-numbers as null', async () => {
    const store = memoryStore();
    const rec = new Recorder(store, { columns: recColumns });
    rec.push(t0, [1, 2]); // not recording yet: ignored
    const id = await rec.start();
    rec.push(t0, new Map([[0x0C, 950], [0x0D, 'x']]));
    rec.push(t0 + 100, [NaN, 40, 'extra']);
    rec.push(NaN, [1, 2]);
    rec.push(t0 + 200, /** @type {any} */ (null));
    await rec.stop();
    assert.deepEqual(store.getFrames(id), [[t0, 950, null], [t0 + 100, null, 40], [t0 + 200, null, null]]);
  });

  it('flushes periodically', async () => {
    const store = memoryStore();
    const rec = new Recorder(store, { columns: recColumns, flushEveryMs: 50 });
    const id = await rec.start();
    rec.push(t0, [1, 2]);
    await new Promise((r) => setTimeout(r, 160));
    assert.equal(store.getFrames(id).length, 1, 'written by the timer');
    await rec.stop();
  });

  it('keeps frames and retries when the store fails, reporting through onError', async () => {
    const store = memoryStore({ failAppends: 1 });
    const errors = [];
    const rec = new Recorder(store, { columns: recColumns, onError: (e) => errors.push(e.message) });
    const id = await rec.start();
    rec.push(t0, [1, 2]);
    rec.push(t0 + 100, [3, 4]);
    await assert.rejects(rec.flush(), /falha simulada/);
    assert.deepEqual(errors, ['falha simulada']);
    assert.equal(rec.lastError?.message, 'falha simulada');
    rec.push(t0 + 200, [5, 6]);
    const m = await rec.stop();
    assert.equal(m.frameCount, 3);
    assert.deepEqual(store.getFrames(id).map((f) => f[0]), [t0, t0 + 100, t0 + 200]);
    assert.deepEqual(store.calls.map((c) => c.seq), [0, 0], 'the failed chunk is retried with the same seq');
  });

  it('does not hammer a failing store: size flushes wait for the periodic retry', async () => {
    const store = memoryStore({ failAppends: 1 });
    const rec = new Recorder(store, { columns: recColumns, flushEveryMs: 60000 });
    const id = await rec.start();
    for (let i = 0; i < 500; i++) rec.push(t0 + i, [i, 0]);
    await new Promise((r) => setTimeout(r, 10)); // let the size flush fail
    assert.equal(store.calls.length, 1);
    for (let i = 500; i < 1200; i++) rec.push(t0 + i, [i, 0]);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(store.calls.length, 1, 'no new attempt before the retry time');
    const m = await rec.stop();
    assert.equal(m.frameCount, 1200);
    assert.equal(store.getFrames(id).length, 1200);
  });

  it('can record a new session after stop() and rejects an invalid store', async () => {
    const store = memoryStore();
    const rec = new Recorder(store, { columns: recColumns });
    assert.equal(await rec.stop(), null, 'stop before start');
    await rec.start();
    await rec.stop();
    assert.equal(await rec.start(), 2);
    await rec.stop();
    assert.throws(() => new Recorder(/** @type {any} */ ({}), { columns: [] }), TypeError);
  });

  it('recorded frames export to CSV and JSON', async () => {
    const store = memoryStore();
    const rec = new Recorder(store, { vehicle: { label: 'Uno' }, columns: recColumns, now: () => t0 });
    const id = await rec.start();
    rec.push(t0 + 500, [812, 0]);
    rec.push(t0 + 1500, [1500, 12]);
    const m = await rec.stop();
    const stored = store.getFrames(id);
    assert.equal(framesToCsv(m, stored, { variant: 'intl' }),
      'data_hora,t_s,Rotação (rpm),Velocidade (km/h)\r\n' +
      '2026-12-04 23:10:05.500,0.500,812,0\r\n' +
      '2026-12-04 23:10:06.500,1.500,1500,12\r\n');
    const back = parseSessionJson(sessionToJson(m, stored));
    assert.deepEqual(back.frames, stored);
    assert.equal(back.meta.vehicle.label, 'Uno');
  });
});
