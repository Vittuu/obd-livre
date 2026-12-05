// Ajustes → "Integração com o seu bot (API)": server address/token, automatic sending of trips,
// manual sync, trips the server refused (send again / discard), connection test and calibration
// from real fill-ups (docs/API.md).
import { el, icon, card, toast, toggle, segmented, confirmDialog, fmtDateTime } from './dom.js';
import {
  loadSyncConfig, saveSyncConfig, isConfigured, pendingTrips, rejectedTrips, retryRejected, clearRejected,
  testConnection, fetchCalibration, checkCalibration, describeSyncStatus, describeSyncResult,
} from '../data/sync.js';

const MODE_HINTS = {
  api: 'Ex.: https://servidor.sua-rede.ts.net:8642 (pelo Tailscale, de qualquer lugar) ou http://192.168.0.10:8642 (rede de casa). O servidor guarda viagens e abastecimentos e calcula o consumo real.',
  webhook: 'URL completa de um endpoint do seu bot. Cada viagem é enviada por POST como JSON { "type": "trip", "source": "obd-livre", "trip": { … } } — o formato da viagem está em docs/API.md.',
};

const API_PLACEHOLDER = 'https://servidor.sua-rede.ts.net:8642';

const notConfiguredText = (cfg) => (cfg.mode === 'webhook' ? 'Informe a URL do webhook.' : 'Informe o endereço e o token do servidor.');

export function createIntegrationCard(app) {
  const urlHint = el('span', { class: 'field-hint' });
  const tokenLabel = el('span', { class: 'field-label', text: 'Token' });
  const modeSeg = segmented([
    { id: 'api', label: 'OBD Livre API' },
    { id: 'webhook', label: 'Webhook (seu bot)' },
  ], loadSyncConfig().mode, (id) => { saveSyncConfig({ mode: id }); refresh(); }, { label: 'Destino das viagens' });
  const url = el('input', {
    class: 'input', type: 'url', inputmode: 'url', placeholder: API_PLACEHOLDER,
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  const token = el('input', {
    class: 'input mono', type: 'password', placeholder: 'token mostrado pelo servidor',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  const showBtn = el('button', { class: 'btn ghost small', type: 'button' }, 'Mostrar');
  const auto = toggle('Enviar viagens automaticamente', loadSyncConfig().auto, (v) => { saveSyncConfig({ auto: v }); refresh(); },
    'Ao desligar a ignição ou desconectar. Viagens no simulador nunca são enviadas.');
  const status = el('p', { class: 'hint', role: 'status' });
  const queueText = el('div');
  const queueBox = el('div', { class: 'notice warn', hidden: true }, icon('alert'), queueText);
  const rejectedText = el('div');
  const retryBtn = el('button', { class: 'btn small', type: 'button' }, icon('refresh'), 'Reenviar recusadas');
  const discardBtn = el('button', { class: 'btn small danger-ghost', type: 'button' }, icon('trash'), 'Descartar recusadas');
  const rejectedBox = el('div', { class: 'notice warn', hidden: true }, icon('alert'),
    el('div', {}, rejectedText, el('div', { class: 'btn-row' }, retryBtn, discardBtn)));
  const testBtn = el('button', { class: 'btn', type: 'button' }, icon('check'), 'Testar conexão');
  const sendBtn = el('button', { class: 'btn', type: 'button' }, icon('upload'), 'Enviar agora');
  const calBtn = el('button', { class: 'btn ghost', type: 'button' }, icon('fuel'), 'Aplicar calibração do servidor');

  function save() {
    const cfg = saveSyncConfig({ url: url.value, token: token.value });
    url.value = cfg.url;
    token.value = cfg.token;
    refresh();
    return cfg;
  }

  async function busy(btn, fn) {
    btn.disabled = true;
    try { return await fn(); } finally { btn.disabled = false; refresh(); }
  }

  /** Sends the queue now and tells what happened (sent, refused by the server, error). */
  async function sendAndReport() {
    const r = await app.sync();
    const { text, type } = describeSyncResult(r);
    toast(text, { type, ms: type === 'error' || type === 'warn' ? 9000 : 4000 });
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
    if (!isConfigured(cfg)) { toast(notConfiguredText(cfg), { type: 'warn' }); return; }
    try {
      const r = await testConnection(cfg);
      toast(cfg.mode === 'webhook'
        ? 'O webhook recebeu a mensagem de teste.'
        : `Conectado à OBD Livre API${r.version ? ` ${r.version}` : ''}. Token aceito.`, { type: 'ok' });
    } catch (err) {
      toast(err?.message || String(err), { type: 'error', ms: 8000 });
    }
  }));

  sendBtn.addEventListener('click', () => busy(sendBtn, async () => {
    const cfg = save();
    if (!isConfigured(cfg)) { toast(notConfiguredText(cfg), { type: 'warn' }); return; }
    await sendAndReport();
  }));

  retryBtn.addEventListener('click', () => busy(retryBtn, async () => {
    const cfg = save();
    if (!isConfigured(cfg)) { toast(notConfiguredText(cfg), { type: 'warn' }); return; }
    if (!rejectedTrips().length) return;
    if (!retryRejected()) { toast('Sem espaço no aparelho para devolver as viagens recusadas à fila.', { type: 'error', ms: 8000 }); return; }
    refresh();
    await sendAndReport();
  }));

  discardBtn.addEventListener('click', () => busy(discardBtn, async () => {
    const n = rejectedTrips().length;
    if (!n) return;
    const ok = await confirmDialog({
      title: 'Descartar viagens recusadas?',
      message: n === 1
        ? 'A viagem recusada será apagada deste aparelho e não irá para o servidor. Não dá para desfazer.'
        : `As ${n} viagens recusadas serão apagadas deste aparelho e não irão para o servidor. Não dá para desfazer.`,
      confirmText: 'Descartar',
      danger: true,
    });
    if (!ok) return;
    const removed = clearRejected();
    toast(removed === 1 ? '1 viagem recusada descartada.' : `${removed} viagens recusadas descartadas.`);
  }));

  calBtn.addEventListener('click', () => busy(calBtn, async () => {
    const cfg = save();
    if (!isConfigured(cfg)) { toast(notConfiguredText(cfg), { type: 'warn' }); return; }
    let c;
    try {
      c = await fetchCalibration(cfg);
    } catch (err) {
      toast(err?.message || String(err), { type: 'error', ms: 8000 });
      return;
    }
    // No suggestion yet, a factor for another fuel unit (L ↔ m³) or outside the accepted range: refused.
    const check = checkCalibration(c, app.settings.vehicle);
    if (!check.ok) { toast(check.message, { type: 'warn', ms: 10000 }); return; }
    const ok = await confirmDialog({
      title: 'Aplicar calibração do servidor?',
      message: el('div', {},
        el('p', { text: check.message }),
        check.warnings.length ? el('p', { text: 'Avisos do servidor:' }) : null,
        check.warnings.length ? el('ul', { class: 'checklist' }, check.warnings.map((w) => el('li', { text: w }))) : null),
      confirmText: 'Aplicar',
    });
    if (!ok) return;
    app.updateVehicle({ correction: check.correction });
    toast('Calibração aplicada: as próximas estimativas de consumo já usam o novo fator.', { type: 'ok' });
  }));

  function refresh() {
    const cfg = loadSyncConfig();
    modeSeg.set(cfg.mode);
    urlHint.textContent = MODE_HINTS[cfg.mode];
    url.placeholder = cfg.mode === 'webhook' ? 'https://meu-bot.exemplo/obd' : API_PLACEHOLDER;
    tokenLabel.textContent = cfg.mode === 'webhook' ? 'Token (opcional, enviado como Bearer)' : 'Token';
    calBtn.hidden = cfg.mode === 'webhook';
    if (document.activeElement !== url) url.value = cfg.url;
    if (document.activeElement !== token) token.value = cfg.token;
    auto.set(cfg.auto);
    const pending = pendingTrips().length;
    const s = describeSyncStatus({ pending, formatDate: fmtDateTime });
    status.textContent = s.line;
    status.classList.toggle('error-text', s.error);
    queueText.textContent = s.warning || '';
    queueBox.hidden = !s.warning;
    rejectedText.textContent = s.rejected || '';
    rejectedBox.hidden = !s.rejected;
    sendBtn.disabled = !pending;
  }

  app.on('sync', refresh);
  app.on('drive-ended', refresh);
  refresh();

  const element = card({
    title: 'Integração com o seu bot (API)',
    subtitle: 'Cada viagem vai para a OBD Livre API, que o seu bot consulta e onde ele registra os abastecimentos. O servidor calcula o consumo real e a calibração. Instalação e exemplos em docs/API.md no repositório.',
  },
  modeSeg.element,
  el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Endereço' }), url, urlHint),
  el('label', { class: 'field' }, tokenLabel, el('div', { class: 'input-row' }, token, showBtn)),
  auto.element,
  status,
  queueBox,
  rejectedBox,
  el('div', { class: 'btn-row wrap' }, testBtn, sendBtn, calBtn));

  return { element, refresh };
}
