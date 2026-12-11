// js/data/report.js: the plain-text report of the diagnostic wizard.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { diagnosticReportText } from '../js/data/report.js';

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
