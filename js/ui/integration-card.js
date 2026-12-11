// Ajustes → "Integração com o servidor (OBD Livre API)": address and token, the state of the live sending of the
// readings (js/data/streamer.js), the connection test and the vehicle settings the server derives
// from the registered fill-ups and the app applies on its own (docs/API.md, GET /vehicle-settings).
import { el, icon, card, toast, fmtDateTime, replaceChildren } from './dom.js';
import {
  loadSyncConfig, saveSyncConfig, isConfigured, testConnection, pullServerSettings, describeServerSettings,
} from '../data/sync.js';
import { describeStreamStatus } from '../data/streamer.js';

const URL_HINT = 'Ex.: https://servidor.sua-rede.ts.net:8642 (pelo Tailscale, de qualquer lugar) ou http://192.168.0.10:8642 (rede de casa). O servidor guarda as leituras, monta as viagens e calcula o consumo real.';
const API_PLACEHOLDER = 'https://servidor.sua-rede.ts.net:8642';
const NOT_CONFIGURED = 'Informe o endereço e o token do servidor.';

export function createIntegrationCard(app) {
  const url = el('input', {
    class: 'input', type: 'url', inputmode: 'url', placeholder: API_PLACEHOLDER,
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  const token = el('input', {
    class: 'input mono', type: 'password', placeholder: 'token mostrado pelo servidor',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  const showBtn = el('button', { class: 'btn ghost small', type: 'button' }, 'Mostrar');
  const status = el('p', { class: 'hint', role: 'status' });
  const lossText = el('div');
  const lossBox = el('div', { class: 'notice warn', hidden: true }, icon('alert'), lossText);
  const testBtn = el('button', { class: 'btn', type: 'button' }, icon('check'), 'Testar conexão');
  const serverBtn = el('button', { class: 'btn ghost', type: 'button' }, icon('fuel'), 'Buscar ajustes do servidor');
  // Settings the server decides from the fill-ups: shown so a number that changed by itself is never
  // a surprise, and so the user knows the server overwrites a local edit on the next change there.
  const serverText = el('p', { class: 'hint' });
  const serverList = el('ul', { class: 'checklist' });
  const serverWarnings = el('ul', { class: 'checklist' });
  const serverBox = el('div', {}, serverText, serverList, serverWarnings);

  function save() {
    const before = loadSyncConfig();
    const cfg = saveSyncConfig({ url: url.value, token: token.value });
    url.value = cfg.url;
    token.value = cfg.token;
    // A new address or token: the readings waiting in memory are tried at once, and the service of
    // the screen off follows (it is only up while the readings have somewhere to go).
    if (cfg.url !== before.url || cfg.token !== before.token) app.onSyncConfigChanged?.();
    refresh();
    return cfg;
  }

  async function busy(btn, fn) {
    btn.disabled = true;
    try { return await fn(); } finally { btn.disabled = false; refresh(); }
  }

  url.addEventListener('change', save);
  token.addEventListener('change', save);
  showBtn.addEventListener('click', () => {
    const hidden = token.type === 'password';
    token.type = hidden ? 'text' : 'password';
    showBtn.textContent = hidden ? 'Ocultar' : 'Mostrar';
  });

  testBtn.addEventListener('click', () => busy(testBtn, async () => {
    const cfg = save();
    if (!isConfigured(cfg)) { toast(NOT_CONFIGURED, { type: 'warn' }); return; }
    try {
      const r = await testConnection(cfg);
      toast(`Conectado à OBD Livre API${r.version ? ` ${r.version}` : ''}. Token aceito.`, { type: 'ok' });
      app.streamer?.retryNow();
    } catch (err) {
      toast(err?.message || String(err), { type: 'error', ms: 8000 });
    }
  }));

  // The app applies these settings on its own (end of each drive, background check); this button
  // only asks right now.
  serverBtn.addEventListener('click', () => busy(serverBtn, async () => {
    const cfg = save();
    if (!isConfigured(cfg)) { toast(NOT_CONFIGURED, { type: 'warn' }); return; }
    let r;
    try {
      r = await pullServerSettings(cfg);
    } catch (err) {
      toast(err?.message || String(err), { type: 'error', ms: 8000 });
      return;
    }
    // Applying writes to the settings; app.settings also has to see it, with the trip computer.
    if (r.applied && Object.keys(r.patch).length) app.updateVehicle(r.patch);
    toast(
      r.applied && r.changes.length
        ? `Ajustes do servidor aplicados — ${r.changes.join('; ')}.`
        : r.applied
          ? 'Nada a mudar: os abastecimentos registrados não definem nenhum ajuste por enquanto.'
          : 'Os ajustes do app já estão como o servidor calculou (nada mudou desde o último abastecimento).',
      { type: r.applied && r.changes.length ? 'ok' : 'info', ms: 9000 },
    );
  }));

  function renderStream() {
    const st = app.streamer?.status();
    if (!st) return;
    const s = describeStreamStatus(st, { formatDate: fmtDateTime });
    status.textContent = s.line;
    status.classList.toggle('error-text', s.error);
    lossText.textContent = s.warning || '';
    lossBox.hidden = !s.warning;
  }

  function refresh() {
    const cfg = loadSyncConfig();
    if (document.activeElement !== url) url.value = cfg.url;
    if (document.activeElement !== token) token.value = cfg.token;
    renderStream();
    const server = describeServerSettings({ vehicle: app.settings.vehicle, formatDate: fmtDateTime });
    serverText.textContent = server.line;
    replaceChildren(serverList, ...server.items.map((item) => el('li', {},
      el('strong', { text: `${item.label}: ${item.value}` }),
      item.reason ? el('span', { class: 'field-hint', text: ` ${item.reason}` }) : null)));
    replaceChildren(serverWarnings, ...server.warnings.map((w) => el('li', { class: 'field-hint', text: w })));
  }

  // Applying the settings that came from the server is App#sync's job, so it happens whatever screen
  // is open; here the card only redraws (App#updateVehicle also emits 'vehicle-settings').
  app.on('sync', refresh);
  app.on('stream', renderStream);
  app.on('drive-ended', refresh);
  app.on('vehicle-settings', refresh);
  refresh();

  const element = card({
    title: 'Integração com o servidor (OBD Livre API)',
    subtitle: 'O app não guarda nada no celular: enquanto o carro responde, as leituras vão ao vivo para o seu servidor, que guarda tudo, monta as viagens, calcula o consumo real e manda de volta os ajustes do veículo (combustível, etanol no tanque, preço e fator de correção). Sem rede, as leituras esperam até 10 minutos na memória e são reenviadas quando a conexão volta. Viagens no simulador nunca são enviadas. Instalação e exemplos em docs/API.md no repositório.',
  },
  el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Endereço' }), url, el('span', { class: 'field-hint', text: URL_HINT })),
  el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Token' }), el('div', { class: 'input-row' }, token, showBtn)),
  el('h3', { class: 'field-label', text: 'Envio ao vivo' }),
  status,
  lossBox,
  el('div', { class: 'btn-row wrap' }, testBtn, serverBtn),
  el('h3', { class: 'field-label', text: 'Ajustes que vêm do servidor' }),
  serverBox);

  return { element, refresh };
}
