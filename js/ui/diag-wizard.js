// Step-by-step adapter + car diagnostic. Explains in plain Portuguese where a problem is:
// browser, Bluetooth link, adapter (and clone quality), battery voltage, car ECU, sensor reads, speed.
import { el, icon, toast, copyText, fmtNum, replaceChildren } from './dom.js';
import { identifyAdapter } from '../elm/identify.js';
import { PROTOCOL_NAMES } from '../elm/parse.js';
import { diagnosticReportText } from '../data/report.js';
import { describeEnvironment, environmentInputs } from '../transport/util.js';
import { isAndroidApp, bluetoothStatus } from '../transport/android.js';

const PLATFORM_NAMES = { android: 'Android', ios: 'iPhone/iPad', windows: 'Windows', mac: 'macOS', macos: 'macOS', linux: 'Linux', chromeos: 'ChromeOS' };
import { PIDS, formatValue } from '../obd/pids.js';

const STEPS = [
  { key: 'env', title: 'Navegador e aparelho' },
  { key: 'link', title: 'Conexão com o adaptador' },
  { key: 'adapter', title: 'Identificação do adaptador' },
  { key: 'voltage', title: 'Tensão da bateria' },
  { key: 'car', title: 'Comunicação com a central do carro' },
  { key: 'data', title: 'Leitura de sensores' },
  { key: 'speed', title: 'Velocidade de leitura' },
];

const STOP = Symbol('stop');

export const ECU_NAMES = {
  '7E8': 'motor', '7E9': 'transmissão', '7EA': 'central 3', '7EB': 'central 4',
  '18DAF110': 'motor', '18DAF118': 'transmissão', '10': 'motor', '18': 'transmissão',
};

export function ecuLabel(id) {
  if (!id) return '—';
  const name = ECU_NAMES[String(id).toUpperCase()];
  return name ? `${id} (${name})` : String(id);
}

export function interpretVoltage(v) {
  if (v == null || !Number.isFinite(v)) return { state: 'warn', text: 'O adaptador não informou a tensão (alguns clones não medem).' };
  if (v < 6) return { state: 'warn', text: 'Leitura muito baixa: o adaptador provavelmente não mede a tensão corretamente.' };
  if (v < 11.8) return { state: 'warn', text: 'Bateria baixa. Com o motor desligado o normal é entre 12,2 e 12,8 V.' };
  if (v < 13.0) return { state: 'ok', text: 'Normal para motor desligado (ou em marcha lenta com muita carga elétrica).' };
  if (v <= 15.0) return { state: 'ok', text: 'Motor ligado: o alternador está carregando a bateria normalmente.' };
  return { state: 'warn', text: 'Tensão alta: vale verificar o regulador do alternador.' };
}

export function carChecklist() {
  return el('ul', { class: 'checklist' },
    el('li', { text: 'Ligue a ignição (chave na posição de ligado) ou dê a partida no motor.' }),
    el('li', { text: 'Confira se o adaptador está bem encaixado na tomada OBD (a luz vermelha acesa indica energia).' }),
    el('li', { text: 'Feche outros apps de OBD (Car Scanner, Torque…): só um app por vez consegue usar o adaptador.' }),
    el('li', { text: 'Carros anteriores a 2010–2011 podem não seguir o padrão OBD-BR2/OBD-II e usar protocolo próprio da montadora.' }));
}

/**
 * @param {import('../main.js').App} app
 * @param {{ getMethod: () => string }} opts
 */
export function createDiagWizard(app, { getMethod }) {
  const list = el('ol', { class: 'diag-steps' });
  const items = new Map();
  for (const s of STEPS) {
    const detail = el('div', { class: 'diag-detail' });
    const li = el('li', { class: 'diag-step pending' },
      el('span', { class: 'diag-icon', 'aria-hidden': 'true' }),
      el('div', { class: 'diag-body' }, el('div', { class: 'diag-title', text: s.title }), detail));
    items.set(s.key, { li, detail, title: s.title });
    list.append(li);
  }
  const verdict = el('div', { class: 'diag-verdict', hidden: true, role: 'status' });
  const startBtn = el('button', { class: 'btn primary', type: 'button' }, icon('search'), 'Iniciar diagnóstico');
  const scanBtn = el('button', { class: 'btn', type: 'button', hidden: true }, icon('refresh'), 'Testar todos os protocolos');
  const copyBtn = el('button', { class: 'btn ghost', type: 'button', hidden: true }, icon('copy'), 'Copiar relatório');
  const element = el('div', { class: 'diag' }, el('div', { class: 'btn-row' }, startBtn, scanBtn, copyBtn), list, verdict);

  let running = false;
  let report = null;
  let current = null;

  function mark(key, state, ...detail) {
    const it = items.get(key);
    it.li.className = `diag-step ${state}`;
    replaceChildren(it.detail, ...detail);
    if (state === 'run') current = key;
    if (report && state !== 'run' && state !== 'pending') {
      report.steps = report.steps.filter((s) => s.key !== key);
      // diagnosticReportText() reads `status` (ok | warn | fail | skip).
      report.steps.push({ key, title: it.title, status: state, state, detail: it.detail.textContent });
    }
  }

  function renderVerdict(problems) {
    let kind = 'ok';
    let text = 'Tudo certo: o adaptador e o carro estão conversando normalmente.';
    if (problems.includes('navegador')) {
      kind = 'bad';
      text = 'Este navegador não consegue acessar o adaptador. Veja a orientação no primeiro passo.';
    } else if (problems.includes('adaptador')) {
      kind = 'bad';
      text = 'O dispositivo escolhido não respondeu como um adaptador OBD (ELM327). Confira se escolheu o adaptador certo na lista (ex.: "OBDII") e se ele está bem encaixado na tomada; se continuar, tire e coloque o adaptador de novo.';
    } else if (problems.includes('link')) {
      kind = 'bad';
      text = 'Não foi possível abrir a conexão com o adaptador. Confira o pareamento Bluetooth e se outro app não está usando o adaptador.';
    } else if (problems.includes('carro')) {
      kind = 'warn';
      text = 'O adaptador funciona, mas a central do carro não respondeu. Veja a lista de verificação acima ou toque em "Testar todos os protocolos".';
    } else if (problems.includes('clone')) {
      kind = 'warn';
      text = 'Funciona com o seu carro, mas o adaptador é um clone com firmware limitado: leituras básicas, códigos de falha e o envio ao servidor funcionam; alguns comandos avançados podem falhar.';
    } else if (problems.includes('tensao')) {
      kind = 'warn';
      text = 'A comunicação está boa, mas fique de olho na tensão da bateria/alternador.';
    }
    verdict.className = `diag-verdict ${kind}`;
    verdict.hidden = false;
    replaceChildren(verdict, el('strong', { text: kind === 'ok' ? 'Resultado: ' : 'Atenção: ' }), text);
    if (report) report.notes = [text];
  }

  async function run() {
    if (running) return;
    running = true;
    startBtn.disabled = true;
    copyBtn.hidden = true;
    scanBtn.hidden = true;
    verdict.hidden = true;
    report = { when: new Date().toLocaleString('pt-BR'), environment: null, adapter: null, init: null, voltage: null, vehicle: null, steps: [], notes: [] };
    for (const key of items.keys()) mark(key, 'pending');
    const problems = [];
    const method = getMethod();
    try {
      // 1. Browser / device
      mark('env', 'run');
      if (isAndroidApp()) {
        const bt = bluetoothStatus();
        report.environment = { platform: 'android', browserName: 'App Android OBD Livre', version: window.AndroidApp?.version?.() || '', canSerial: true, bluetooth: bt };
        if (method !== 'sim' && bt.supported && !bt.enabled) {
          mark('env', 'fail', 'O Bluetooth do celular está desligado. Ligue o Bluetooth e rode o diagnóstico de novo.');
          problems.push('navegador');
          throw STOP;
        }
        mark('env', 'ok', `App Android ${report.environment.version} · Bluetooth nativo${method === 'sim' ? ' · usando o simulador' : ''}`.replace('  ', ' '));
      } else {
      const env = describeEnvironment(environmentInputs(navigator, window));
      report.environment = env;
      const needSerial = method === 'serial-bt' || method === 'serial-any';
      if ((needSerial && !env.canSerial) || (method === 'ble' && !env.canBle)) {
        mark('env', 'fail', env.advice || 'Este navegador não consegue acessar adaptadores OBD.');
        problems.push('navegador');
        throw STOP;
      }
      const browser = [env.browserName || env.browser || 'Navegador', env.version].filter(Boolean).join(' ');
      const platform = PLATFORM_NAMES[env.platform] || env.platform || 'aparelho';
      mark('env', 'ok', `${browser} · ${platform}${method === 'sim' ? ' · usando o simulador' : ''}`);
      }

      // 2. Link (the connect call must stay inside this click's user activation)
      if (app.status === 'connecting') {
        // A connection started from the Início card is still opening: wait for its outcome.
        mark('link', 'run', 'Aguardando a conexão em andamento…');
        await new Promise((resolve) => {
          const off = app.on('status', ({ status }) => { if (status !== 'connecting') { off(); resolve(); } });
        });
      } else if (!app.linkOpen) {
        mark('link', 'run', method === 'sim' ? 'Ligando o simulador…' : 'Escolha o adaptador na janela que o navegador abriu…');
        await app.connect(method);
      } else {
        mark('link', 'run', 'Já conectado.');
      }
      if (!app.linkOpen && app.initResult?.error?.code === 'ADAPTER_NOT_RESPONDING') {
        mark('link', 'ok', 'A conexão Bluetooth abriu.');
        mark('adapter', 'fail', 'O dispositivo não respondeu aos comandos do ELM327 (ATZ/ATI). Ou não é o adaptador OBD, ou o adaptador travou: tire da tomada e coloque de novo.');
        problems.push('adaptador');
        throw STOP;
      }
      if (!app.linkOpen) {
        mark('link', 'fail', 'Não foi possível abrir a conexão. No Android, pareie o adaptador nas configurações de Bluetooth (PIN 1234 ou 0000) e feche outros apps de OBD.');
        problems.push('link');
        throw STOP;
      }
      mark('link', 'ok', `Conectado: ${app.transport?.label || method}.`);

      // 3. Adapter identity / clone quality
      mark('adapter', 'run', 'Perguntando ao adaptador quem ele é…');
      const rep = await app.withPollerPaused(() => identifyAdapter(app.elm));
      report.adapter = rep;
      const state = rep?.verdict === 'ok' || rep?.verdict === 'clone-ok' ? 'ok' : 'warn';
      mark('adapter', state,
        el('strong', { text: rep?.idString || 'Sem identificação' }),
        rep?.description ? ` · ${rep.description}` : '',
        rep?.summary ? el('p', { text: rep.summary }) : null);
      if (rep?.verdict === 'clone-limited') problems.push('clone');

      // 4. Battery voltage
      mark('voltage', 'run', 'Lendo…');
      const v = await app.withPollerPaused(() => app.elm.readVoltage());
      report.voltage = v;
      const vi = interpretVoltage(v);
      mark('voltage', vi.state, `${v != null ? fmtNum(v, 1) + ' V — ' : ''}${vi.text}`);
      if (vi.state !== 'ok') problems.push('tensao');

      // 5. Car ECU
      const init = app.initResult;
      report.init = init;
      if (!init?.connected) {
        mark('car', 'fail', init?.error?.message || 'A central do carro não respondeu.', carChecklist());
        scanBtn.hidden = !app.linkOpen;
        problems.push('carro');
        throw STOP;
      }
      const ecus = (init.ecus || []).map(ecuLabel).join(', ') || '—';
      mark('car', 'ok', `${init.protocol?.name || 'Protocolo desconhecido'}${init.protocol?.auto ? ' (detectado automaticamente)' : ''}. Centrais: ${ecus}.`);

      // 6. Sensor reads
      mark('data', 'run', 'Lendo sensores básicos…');
      const want = [0x0C, 0x0D, 0x05, 0x0B, 0x10, 0x42].filter((p) => app.supported.has(p));
      const vals = await app.obd.readPids(want);
      let got = 0;
      const parts = want.map((p) => {
        const r = vals.get(p);
        if (r?.value != null) got++;
        return `${PIDS[p].short || PIDS[p].name}: ${formatValue(p, r?.value ?? null)} ${PIDS[p].unit || ''}`.trim();
      });
      mark('data', got ? 'ok' : 'warn', parts.join(' · ') || 'O carro não informa os sensores básicos.');
      report.vehicle = {
        vin: app.vehicleInfo?.vin || null,
        ecuName: app.vehicleInfo?.ecuName || null,
        supportedCount: [...app.supported].filter((p) => p < 0x1000).length,
      };

      // 7. Read speed
      if (want.length) {
        mark('speed', 'run', 'Medindo…');
        const batch = want.slice(0, 6);
        let n = 0;
        const t0 = performance.now();
        await app.withPollerPaused(async () => {
          for (let i = 0; i < 8; i++) { await app.obd.readPids(batch); n++; }
        });
        const ms = (performance.now() - t0) / Math.max(1, n);
        const o = app.elm?.optimizations || {};
        const opts = [o.multiPid && 'vários sensores por pedido', o.physical && 'endereço direto da central', o.responseCount && 'resposta imediata'].filter(Boolean);
        mark('speed', ms < 400 ? 'ok' : 'warn',
          `${fmtNum(ms, 0)} ms para ler ${batch.length} sensores (≈ ${fmtNum(1000 / ms, 1)} leituras completas por segundo).`,
          opts.length ? el('p', { text: `Otimizações ativas: ${opts.join(', ')}.` }) : el('p', { text: 'Sem otimizações de velocidade (o adaptador ou o protocolo não suportam).' }));
      } else {
        mark('speed', 'skip', 'Sem sensores para medir.');
      }
    } catch (err) {
      if (err !== STOP) {
        console.error(err);
        if (current) mark(current, 'fail', `Erro inesperado: ${err?.message || err}`);
        report.notes.push(String(err?.message || err));
      }
    } finally {
      for (const [key, it] of items) {
        if (it.li.classList.contains('run')) mark(key, 'fail', it.detail.textContent || 'Interrompido.');
      }
      running = false;
      startBtn.disabled = false;
      copyBtn.hidden = false;
      renderVerdict(problems);
    }
  }

  async function scanProtocols() {
    if (!app.linkOpen || running) return;
    running = true;
    scanBtn.disabled = true;
    startBtn.disabled = true;
    let found = null;
    try {
      await app.stopPolling();
      for (const p of ['6', '8', '7', '9', '5', '4', '3', '2', '1']) {
        mark('car', 'run', `Testando ${PROTOCOL_NAMES?.[p] || 'protocolo ' + p}…`);
        await app.elm.send('ATSP' + p, { timeoutMs: 3000 });
        const r = await app.elm.send('0100', { timeoutMs: 15000 });
        const flat = (r.lines || []).join('').replace(/\s+/g, '').toUpperCase();
        if (r.ok && flat.includes('4100')) { found = p; break; }
      }
      if (found) {
        mark('car', 'ok', `O carro respondeu em ${PROTOCOL_NAMES?.[found] || 'protocolo ' + found}. Reconectando…`);
        toast('Protocolo encontrado! Reconfigurando a conexão.', { type: 'ok' });
        await app.runInit({ protocol: found });
      } else {
        await app.elm?.send('ATSP0', { timeoutMs: 3000 });
        mark('car', 'fail', 'Nenhum protocolo OBD respondeu. Com a ignição ligada, isso indica um carro sem OBD-II/OBD-BR2 padrão ou um problema na tomada/adaptador.', carChecklist());
      }
    } catch (err) {
      mark('car', 'fail', `Erro durante o teste: ${err?.message || err}`);
    } finally {
      running = false;
      scanBtn.disabled = false;
      startBtn.disabled = false;
    }
  }

  startBtn.addEventListener('click', () => { run(); });
  scanBtn.addEventListener('click', () => { scanProtocols(); });
  copyBtn.addEventListener('click', async () => {
    if (!report) return;
    let text;
    try { text = diagnosticReportText(report); } catch { text = JSON.stringify(report, null, 2); }
    const ok = await copyText(text);
    toast(ok ? 'Relatório copiado.' : 'Não foi possível copiar.', { type: ok ? 'ok' : 'warn' });
  });

  return { element, run };
}
