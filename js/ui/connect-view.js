// "Início": connection, status, simulator controls, vehicle identity, diagnostic and link log.
import { el, icon, card, kvRow, segmented, select, toggle, toast, clear, fmtNum, badge, replaceChildren, rafThrottle } from './dom.js';
import { describeEnvironment, environmentInputs } from '../transport/util.js';
import { isAndroidApp, lastDevice } from '../transport/android.js';
import { PIDS, PSEUDO, OBD_STANDARDS, FUEL_TYPES } from '../obd/pids.js';
import { createDiagWizard, ecuLabel, carChecklist } from './diag-wizard.js';

const METHODS = [
  { id: 'serial-bt', label: 'Bluetooth', needs: 'serial', hint: 'Adaptador Bluetooth comum (ELM327 azul). Pareie antes nas configurações de Bluetooth do aparelho (senha 1234 ou 0000) e feche outros apps de OBD.' },
  { id: 'serial-any', label: 'Serial/USB', needs: 'serial', hint: 'No computador: escolha a porta COM do adaptador (USB, ou Bluetooth pareado no Windows — cada pareamento cria duas portas; se uma não responder, tente a outra).' },
  { id: 'ble', label: 'Bluetooth LE', needs: 'ble', hint: 'Para adaptadores Bluetooth 4.0/LE (alguns Vgate, "IOS-Vlink"). O adaptador azul comum é Bluetooth clássico: use a opção Bluetooth.' },
  { id: 'sim', label: 'Simulador', needs: null, hint: 'Carro e adaptador simulados, para conhecer o app sem estar no carro. Nada é enviado a lugar nenhum.' },
];

const STEP_LABELS = {
  reset: 'Reiniciando o adaptador',
  configure: 'Configurando o adaptador',
  search: 'Procurando o protocolo do carro',
  protocol: 'Protocolo identificado',
  ecus: 'Centrais encontradas',
  optimize: 'Testando otimizações de velocidade',
  voltage: 'Lendo a tensão da bateria',
  done: 'Pronto',
};

function stepText(key, info) {
  if (info == null) return '';
  if (typeof info === 'string') return info;
  if (typeof info === 'number') return String(info);
  if (info.message) return info.message;
  if (info.text) return info.text;
  if (info.id) return info.id;
  if (info.name) return info.name;
  if (info.protocol?.name) return info.protocol.name;
  if (Array.isArray(info.ecus)) return info.ecus.map(ecuLabel).join(', ');
  if (typeof info.voltage === 'number') return `${fmtNum(info.voltage, 1)} V`;
  return '';
}

export function createConnectView(app) {
  // Inside the Android app: native Bluetooth + simulator only (no Web Serial / Web Bluetooth there).
  const native = isAndroidApp();
  let env = null;
  if (!native) {
    try { env = describeEnvironment(environmentInputs(navigator, window)); } catch { env = null; }
  }
  const isAndroid = native || (env ? env.platform === 'android' : /android/i.test(navigator.userAgent));
  const hasSerial = native || (env ? env.canSerial : 'serial' in navigator);
  const hasBle = !native && (env ? env.canBle : 'bluetooth' in navigator);

  const methods = (native
    ? METHODS.filter((m) => m.id === 'serial-bt' || m.id === 'sim').map((m) => (m.id === 'serial-bt'
      ? { ...m, hint: 'Escolha o adaptador pareado. Se ele não aparecer na lista, pareie nas configurações de Bluetooth do Android (procure "OBDII"; senha 1234 ou 0000). Feche outros apps de OBD antes.' }
      : m))
    : METHODS.filter((m) => !(m.id === 'serial-any' && isAndroid)))
    .map((m) => ({ ...m, disabled: (m.needs === 'serial' && !hasSerial) || (m.needs === 'ble' && !hasBle) }));
  const usable = (id) => methods.some((m) => m.id === id && !m.disabled);
  let method = app.settings.connection.method;
  if (!usable(method)) method = usable(env?.suggestedMethod) ? env.suggestedMethod : (methods.find((m) => !m.disabled)?.id || 'sim');

  const element = el('section', { class: 'view view-connect', hidden: true });

  // --- Environment warning (only when this browser cannot use a classic Bluetooth/USB adapter)
  const envCard = env && env.level !== 'ok' && env.advice
    ? el('div', { class: `notice ${env.level === 'error' ? 'bad' : 'warn'}` }, icon('info'), el('div', {}, el('strong', { text: 'Sobre este navegador: ' }), env.advice))
    : null;

  // --- Connection card
  const hint = el('p', { class: 'hint' });
  const seg = segmented(methods.map((m) => ({ id: m.id, label: m.label, disabled: m.disabled, title: m.disabled ? 'Indisponível neste navegador' : m.hint })), method, (id) => {
    method = id;
    renderHint();
    renderSim();
  }, { label: 'Forma de conexão' });

  const connectBtn = el('button', { class: 'btn primary big', type: 'button' }, icon('plug'), 'Conectar');
  const disconnectBtn = el('button', { class: 'btn danger-ghost', type: 'button', hidden: true }, icon('x'), 'Desconectar');
  const retryBtn = el('button', { class: 'btn', type: 'button', hidden: true }, icon('refresh'), 'Tentar de novo');
  const reconnectBtn = el('button', { class: 'btn ghost', type: 'button', hidden: true }, icon('bluetooth'), 'Reconectar ao último');

  connectBtn.addEventListener('click', () => { app.connect(method); });
  disconnectBtn.addEventListener('click', () => { app.disconnect(); });
  retryBtn.addEventListener('click', () => { app.runInit(); });
  reconnectBtn.addEventListener('click', () => { app.reconnectGranted(); });

  const rows = {
    situation: kvRow('Situação'),
    adapter: kvRow('Adaptador'),
    protocol: kvRow('Protocolo'),
    ecus: kvRow('Centrais'),
    voltage: kvRow('Bateria'),
    rate: kvRow('Leitura'),
  };
  const stepsList = el('ol', { class: 'steps', hidden: true });
  const noEcuBox = el('div', { class: 'notice warn', hidden: true });

  const connCard = card({ title: 'Conexão', subtitle: 'Escolha como o adaptador está ligado ao aparelho.' },
    seg.element, hint,
    el('div', { class: 'btn-row' }, connectBtn, disconnectBtn, retryBtn, reconnectBtn),
    stepsList, noEcuBox,
    el('div', { class: 'kv-list' }, Object.values(rows).map((r) => r.element)));

  // --- Simulator card
  const simBody = el('div', { class: 'sim-controls' });
  const simCard = card({ title: 'Simulador', subtitle: 'Mude o cenário para ver como o app se comporta.' }, simBody);

  function renderSim() {
    simCard.hidden = method !== 'sim';
    if (simCard.hidden) return;
    const s = app.settings.sim || {};
    const save = (patch, live) => {
      app.saveSettings({ sim: patch });
      // Decide at click time: the link may have been opened after this card was rendered.
      const linkIsSim = app.transport?.kind === 'sim' && app.linkOpen;
      if (live && linkIsSim && app.transport?.sim) live(app.transport.sim);
      else if (linkIsSim) toast('Reconecte o simulador para aplicar.', { ms: 2500 });
    };
    replaceChildren(simBody,
      el('div', { class: 'grid-2' },
        el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Adaptador simulado' }),
          select([
            { value: 'genuine', label: 'ELM327 v1.5 (bom)' },
            { value: 'clone', label: 'Clone "v2.1" limitado' },
            { value: 'stn', label: 'OBDLink (chip STN)' },
          ], s.adapter || 'genuine', (v) => save({ adapter: v }))),
        el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Protocolo do carro' }),
          select([
            { value: '6', label: 'CAN 11 bit 500k (o mais comum)' },
            { value: '7', label: 'CAN 29 bit 500k' },
            { value: '8', label: 'CAN 11 bit 250k' },
            { value: '3', label: 'ISO 9141-2 (linha K)' },
            { value: '5', label: 'KWP2000 rápido (linha K)' },
          ], s.protocol || '6', (v) => save({ protocol: v })))),
      toggle('Ignição ligada', s.ignition !== false, (v) => save({ ignition: v }, (sim) => sim.setIgnition(v)), 'Desligue para ver o erro "carro sem resposta".').element,
      toggle('Motor funcionando', s.engineRunning !== false, (v) => save({ engineRunning: v }, (sim) => sim.setEngineRunning(v))).element,
      toggle('Carro com sensor MAF', !!s.hasMaf, (v) => save({ hasMaf: v }), 'A maioria dos flex nacionais usa só o sensor MAP.').element);
  }

  // --- Vehicle card
  const vrows = {
    vin: kvRow('Chassi (VIN)'),
    ecu: kvRow('Central'),
    cal: kvRow('Calibração'),
    std: kvRow('Norma OBD'),
    fuel: kvRow('Combustível'),
    count: kvRow('Sensores disponíveis'),
  };
  const vehicleCard = card({ title: 'Veículo', subtitle: 'Lido da central do motor.' }, el('div', { class: 'kv-list' }, Object.values(vrows).map((r) => r.element)));
  vehicleCard.hidden = true;

  // --- Diagnostic card
  const wizard = createDiagWizard(app, { getMethod: () => method });
  const diagCard = card({ title: 'Diagnóstico do adaptador', subtitle: 'Testa o Bluetooth, o adaptador (inclusive se é um clone limitado), a bateria e a comunicação com o carro.' }, wizard.element);

  // --- Log card
  const logPre = el('pre', { class: 'log' });
  const logDetails = el('details', { class: 'log-details' }, el('summary', { text: 'Registro da comunicação' }), logPre);
  const logCard = card({}, logDetails);

  element.append(...[envCard, connCard, simCard, vehicleCard, diagCard, logCard].filter(Boolean));

  // ---------------------------------------------------------------------------
  function renderHint() {
    const m = methods.find((x) => x.id === method);
    hint.textContent = m?.hint || '';
    reconnectBtn.hidden = true;
    if (native) {
      const last = lastDevice();
      if (method === 'serial-bt' && last && app.status === 'disconnected') {
        replaceChildren(reconnectBtn, icon('bluetooth'), `Reconectar a ${last.name || last.address}`);
        reconnectBtn.hidden = false;
      }
      return;
    }
    if ((method === 'serial-bt' || method === 'serial-any') && navigator.serial?.getPorts && app.status === 'disconnected') {
      navigator.serial.getPorts().then((ports) => { reconnectBtn.hidden = !ports?.length || app.status !== 'disconnected'; }).catch(() => {});
    }
  }

  function renderStatus() {
    const s = app.status;
    const busy = s === 'connecting';
    const open = app.linkOpen;
    connectBtn.hidden = open || busy;
    connectBtn.disabled = busy;
    disconnectBtn.hidden = !open && !busy;
    retryBtn.hidden = s !== 'no-ecu';
    if (s !== 'disconnected') reconnectBtn.hidden = true;
    seg.element.classList.toggle('disabled', open || busy);
    for (const b of seg.element.querySelectorAll('button')) b.disabled = open || busy || !!methods.find((m) => m.id === b.dataset.id)?.disabled;

    const situation = {
      disconnected: badge('Desconectado', 'off'),
      connecting: badge(app.statusDetail || 'Conectando…', 'info'),
      connected: badge('Conectado ao carro', 'ok'),
      'no-ecu': badge('Adaptador OK · carro sem resposta', 'warn'),
    }[s];
    rows.situation.set(situation);

    const r = app.initResult;
    rows.adapter.set(r?.adapterId ? `${r.adapterId}${app.transport?.label ? ' · ' + app.transport.label : ''}` : (app.transport?.label || '—'));
    rows.protocol.set(r?.protocol?.name ? `${r.protocol.name}${r.protocol.auto ? ' (automático)' : ''}` : '—');
    rows.ecus.set(r?.ecus?.length ? r.ecus.map(ecuLabel).join(', ') : '—');
    renderVoltage();
    renderRate();

    stepsList.hidden = !(busy || (s === 'no-ecu' && app.connectSteps.length));
    if (s === 'no-ecu') {
      noEcuBox.hidden = false;
      replaceChildren(noEcuBox, icon('alert'), el('div', {},
        el('strong', { text: 'O adaptador respondeu, mas a central do carro não. ' }),
        app.statusDetail || '',
        carChecklist(),
        el('p', { class: 'small', text: 'Dica: o Diagnóstico abaixo pode testar todos os protocolos, um por um.' })));
    } else {
      noEcuBox.hidden = true;
    }
    if (s === 'disconnected') renderHint();
  }

  function renderSteps() {
    clear(stepsList);
    // Collapse consecutive updates of the same step (e.g. "search" running → retry → result).
    const steps = [];
    for (const st of app.connectSteps || []) {
      if (steps.length && steps[steps.length - 1].key === st.key) steps[steps.length - 1] = st;
      else steps.push(st);
    }
    steps.forEach((st, i) => {
      const status = st.info?.status;
      const last = i === steps.length - 1;
      let cls = 'ok';
      if (status === 'error') cls = 'fail';
      else if (status === 'warn') cls = 'warn';
      else if (last && app.status === 'connecting') cls = 'run';
      // The final error is already explained in the notice below the steps.
      const info = st.key === 'done' && status === 'error' ? '' : stepText(st.key, st.info);
      const label = st.key === 'done' && status === 'error' ? 'Concluído sem resposta do carro' : (STEP_LABELS[st.key] || st.key);
      stepsList.append(el('li', { class: cls },
        el('span', { class: 'step-label', text: label }),
        el('span', { class: 'step-info', text: info })));
    });
  }

  function renderVoltage() {
    const v = app.value(PSEUDO.ADAPTER_VOLTAGE) ?? app.value(0x42) ?? app.initResult?.voltage ?? null;
    rows.voltage.set(v != null ? `${fmtNum(v, 1)} V` : '—');
  }

  function renderRate() {
    const st = app.stats;
    if (!st || app.status !== 'connected') { rows.rate.set('—'); return; }
    const o = app.elm?.optimizations || {};
    const tags = [o.multiPid && 'multi-PID', o.physical && 'endereço direto', o.responseCount && 'resposta rápida'].filter(Boolean);
    rows.rate.set(el('span', {},
      `${fmtNum(st.cyclesPerSec, 1)} ciclos/s · ${fmtNum(st.requestsPerSec, 1)} pedidos/s`,
      tags.length ? el('span', { class: 'muted' }, ` · ${tags.join(', ')}`) : null));
  }

  async function renderVehicle() {
    const show = app.status === 'connected';
    vehicleCard.hidden = !show;
    if (!show) return;
    const vi = app.vehicleInfo || {};
    vrows.vin.set(vi.vin || 'não informado');
    vrows.ecu.set(vi.ecuName || '—');
    vrows.cal.set(vi.calibrationIds?.length ? vi.calibrationIds.join(', ') : '—');
    vrows.count.set(String([...app.supported].filter((p) => p < 0x1000).length));
    vrows.std.set('—');
    vrows.fuel.set('—');
    const extra = [0x1C, 0x51].filter((p) => app.supported.has(p));
    if (extra.length && app.obd) {
      try {
        const vals = await app.obd.readPids(extra);
        const std = vals.get(0x1C)?.value;
        const fuel = vals.get(0x51)?.value;
        if (std != null) vrows.std.set(OBD_STANDARDS[std] || `código ${std}`);
        if (fuel != null) vrows.fuel.set(FUEL_TYPES[fuel] || `código ${fuel}`);
      } catch { /* optional info */ }
    }
  }

  const renderLog = rafThrottle(() => {
    if (!logDetails.open) return;
    const lines = app.logLines.slice(-120).map((l) => {
      const time = new Date(l.t).toLocaleTimeString('pt-BR', { hour12: false });
      const arrow = l.dir === 'tx' ? '→' : l.dir === 'rx' ? '←' : l.dir === 'error' ? '✖' : '·';
      return `${time} ${arrow} ${l.text.replace(/\r/g, '⏎')}`;
    });
    logPre.textContent = lines.join('\n') || '(vazio)';
    logPre.scrollTop = logPre.scrollHeight;
  });
  logDetails.addEventListener('toggle', renderLog);

  const throttledVoltage = rafThrottle(renderVoltage);
  app.on('status', () => { renderStatus(); renderSteps(); if (app.status === 'connected') renderVehicle(); else vehicleCard.hidden = true; });
  app.on('connect-step', () => renderSteps());
  app.on('connect-steps-reset', () => renderSteps());
  app.on('init', () => renderStatus());
  app.on('stats', () => renderRate());
  app.on('sample', () => throttledVoltage());
  app.on('log', () => renderLog());

  renderHint();
  renderSim();
  renderStatus();

  return {
    element,
    onShow() { renderStatus(); renderSteps(); renderVehicle(); renderLog(); },
  };
}
