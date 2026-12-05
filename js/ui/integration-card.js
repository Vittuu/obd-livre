// Ajustes → "Integração com o seu bot (API)": server address/token, automatic sending of trips,
// manual sync, connection test and calibration from real fill-ups (docs/API.md).
import { el, icon, card, toast, toggle, field, segmented, confirmDialog, fmtNum, fmtDateTime } from './dom.js';
import { loadSyncConfig, saveSyncConfig, isConfigured, pendingTrips, syncState, testConnection, fetchCalibration } from '../data/sync.js';
import { CORRECTION_MIN, CORRECTION_MAX } from '../obd/fuel.js';

const MODE_HINTS = {
  api: 'Ex.: http://192.168.0.10:8787 (rede de casa) ou https://… (servidor na internet). O servidor guarda viagens e abastecimentos e calcula o consumo real.',
  webhook: 'URL completa de um endpoint do seu bot. Cada viagem é enviada por POST como JSON { "type": "trip", "source": "obd-livre", "trip": { … } } — o formato da viagem está em docs/API.md.',
};

export function createIntegrationCard(app) {
  const urlHint = el('span', { class: 'field-hint' });
  const tokenLabel = el('span', { class: 'field-label', text: 'Token' });
  const modeSeg = segmented([
    { id: 'api', label: 'OBD Livre API' },
    { id: 'webhook', label: 'Webhook (seu bot)' },
  ], loadSyncConfig().mode, (id) => { saveSyncConfig({ mode: id }); refresh(); }, { label: 'Destino das viagens' });
  const url = el('input', {
    class: 'input', type: 'url', inputmode: 'url', placeholder: 'http://192.168.0.10:8787',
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
  const testBtn = el('button', { class: 'btn', type: 'button' }, icon('check'), 'Testar conexão');
  const sendBtn = el('button', { class: 'btn', type: 'button' }, icon('upload'), 'Enviar agora');
  const calBtn = el('button', { class: 'btn ghost', type: 'button' }, icon('fuel'), 'Aplicar calibração do servidor');

  function save() {
    const cfg = saveSyncConfig({ url: url.value, token: token.value });
    url.value = cfg.url;
    refresh();
    return cfg;
  }

  async function busy(btn, fn) {
    btn.disabled = true;
    try { return await fn(); } finally { btn.disabled = false; }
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
    if (!isConfigured(cfg)) { toast(cfg.mode === 'webhook' ? 'Informe a URL do webhook.' : 'Informe o endereço e o token do servidor.', { type: 'warn' }); return; }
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
    if (!isConfigured(cfg)) { toast('Informe o endereço e o token do servidor.', { type: 'warn' }); return; }
    const r = await app.sync();
    if (r.error) toast(r.error, { type: 'error', ms: 8000 });
    else if (r.sent || r.dropped) toast(`${r.sent} viagem(ns) enviada(s)${r.dropped ? `, ${r.dropped} recusada(s) pelo servidor` : ''}.`, { type: 'ok' });
    else toast('Nada para enviar: todas as viagens já estão no servidor.');
    refresh();
  }));

  calBtn.addEventListener('click', () => busy(calBtn, async () => {
    if (!isConfigured(save())) { toast('Informe o endereço e o token do servidor.', { type: 'warn' }); return; }
    let c;
    try {
      c = await fetchCalibration();
    } catch (err) {
      toast(err?.message || String(err), { type: 'error', ms: 8000 });
      return;
    }
    const suggested = Number(c?.suggestedCorrection);
    if (!Number.isFinite(suggested) || suggested <= 0) {
      toast(c?.reason || 'O servidor ainda não tem dados para calibrar: são precisos dois tanques cheios com viagens registradas entre eles.', { type: 'warn', ms: 9000 });
      return;
    }
    if (suggested < CORRECTION_MIN || suggested > CORRECTION_MAX) {
      toast(`O servidor sugere ${fmtNum(suggested, 2)}, fora da faixa de ${fmtNum(CORRECTION_MIN, 1)} a ${fmtNum(CORRECTION_MAX, 0)}. Confira a cilindrada e o combustível em Consumo antes de calibrar.`, { type: 'warn', ms: 10000 });
      return;
    }
    const next = Math.round(suggested * 1000) / 1000;
    const current = Number(app.settings.vehicle?.correction) || 1;
    const coverage = Number.isFinite(c.coverage) ? ` Cobertura dos trajetos: ${fmtNum(c.coverage * 100, 0)}%.` : '';
    const ok = await confirmDialog({
      title: 'Aplicar calibração do servidor?',
      message: `Com base em ${c.basedOnIntervals || 1} intervalo(s) entre tanques cheios, o fator de correção vai de ${fmtNum(current, 3)} para ${fmtNum(next, 3)}.${coverage}`,
      confirmText: 'Aplicar',
    });
    if (!ok) return;
    app.updateVehicle({ correction: next });
    toast('Calibração aplicada: as próximas estimativas de consumo já usam o novo fator.', { type: 'ok' });
  }));

  function refresh() {
    const cfg = loadSyncConfig();
    modeSeg.set(cfg.mode);
    urlHint.textContent = MODE_HINTS[cfg.mode];
    url.placeholder = cfg.mode === 'webhook' ? 'https://meu-bot.exemplo/obd' : 'http://192.168.0.10:8787';
    tokenLabel.textContent = cfg.mode === 'webhook' ? 'Token (opcional, enviado como Bearer)' : 'Token';
    calBtn.hidden = cfg.mode === 'webhook';
    if (document.activeElement !== url) url.value = cfg.url;
    if (document.activeElement !== token) token.value = cfg.token;
    auto.set(cfg.auto);
    const pending = pendingTrips().length;
    const st = syncState();
    const parts = [];
    parts.push(pending ? `${pending} viagem(ns) aguardando envio` : 'Nenhuma viagem aguardando envio');
    if (st.lastSyncAt) parts.push(`último envio ${fmtDateTime(st.lastSyncAt)}`);
    status.textContent = parts.join(' · ') + (st.lastError ? `. Último erro: ${st.lastError}` : '.');
    status.classList.toggle('error-text', !!st.lastError);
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
  el('div', { class: 'btn-row wrap' }, testBtn, sendBtn, calBtn));

  return { element, refresh };
}
