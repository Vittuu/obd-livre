// "Gráficos": live multi-lane chart, saved recordings (list, viewer, stats) and export/import.
import { el, icon, card, toast, clear, fmtNum, fmtDateTime, confirmDialog, promptDialog, openModal, colorFor, readLocal, writeLocal, replaceChildren, segmented } from './dom.js';
import { TimeChart } from './chart.js';
import { PIDS, PSEUDO } from '../obd/pids.js';
import { framesToCsv, sessionToJson, parseSessionJson, csvFilename, downloadText, shareText } from '../data/export.js';
import { columnStats, formatDuration } from '../data/stats.js';
import { tailSince, pickablePids, pidPicker } from './dashboard-view.js';
import { isAndroidApp } from '../transport/android.js';

const SERIES_KEY = 'obd-livre:chart-series';
const WINDOW_KEY = 'obd-livre:chart-window';
const DEFAULT_SERIES = [0x0C, 0x0D, 0x05, 0x0B];
const WINDOWS = [
  { id: '30000', label: '30 s' },
  { id: '60000', label: '1 min' },
  { id: '300000', label: '5 min' },
];

function sessionTitle(s) {
  return s?.label || s?.vehicle?.label || 'Gravação';
}

export function createChartsView(app) {
  const element = el('section', { class: 'view view-charts', hidden: true });
  const mainPage = el('div', { class: 'page' });
  const sessionPage = el('div', { class: 'page', hidden: true });
  element.append(mainPage, sessionPage);

  // ---------------------------------------------------------------- live chart
  let selected = readLocal(SERIES_KEY, DEFAULT_SERIES).map(Number).filter((p) => PIDS[p]);
  if (!selected.length) selected = [...DEFAULT_SERIES];
  let windowMs = Number(readLocal(WINDOW_KEY, 60000)) || 60000;
  let liveChart = null;
  let visible = false;

  const chipsEl = el('div', { class: 'chips' });
  const pickBtn = el('button', { class: 'btn ghost small', type: 'button' }, icon('plus'), 'Sensores');
  const windowSeg = segmented(WINDOWS, String(windowMs), (id) => {
    windowMs = Number(id);
    writeLocal(WINDOW_KEY, windowMs);
    buildLive();
  }, { label: 'Janela de tempo' });
  const liveHost = el('div', { class: 'chart-host' });
  const liveNotice = el('div', { class: 'notice info' }, icon('plug'), el('div', { text: 'Conecte ao carro (ou ao simulador) para ver os gráficos ao vivo. As gravações salvas aparecem abaixo.' }));
  const liveCard = card({ title: 'Ao vivo', actions: windowSeg.element }, el('div', { class: 'chips-row' }, chipsEl, pickBtn), liveNotice, liveHost);

  function effectiveSelection() {
    if (app.supported.size <= 1) return selected;
    return selected.filter((p) => p >= 0x2000 || app.isAvailable(p));
  }

  function seriesFor(pids) {
    return pids.map((p, i) => ({
      key: 'p' + p,
      label: PIDS[p]?.name || `PID ${p.toString(16).toUpperCase()}`,
      unit: app.unitFor(p),
      color: colorFor(p, i),
      decimals: PIDS[p]?.decimals ?? 1,
    }));
  }

  function renderChips() {
    clear(chipsEl);
    const sel = effectiveSelection();
    sel.forEach((p, i) => {
      chipsEl.append(el('span', { class: 'chip', style: { '--chip-color': colorFor(p, i) } },
        el('span', { class: 'chip-dot' }), PIDS[p]?.short || PIDS[p]?.name || p,
        el('button', {
          class: 'chip-x', type: 'button', 'aria-label': `Remover ${PIDS[p]?.name || p}`,
          on: { click: () => { selected = selected.filter((x) => x !== p); writeLocal(SERIES_KEY, selected); buildLive(); } },
        }, icon('x', { size: 14 }))));
    });
    if (!sel.length) chipsEl.append(el('span', { class: 'muted small', text: 'Nenhum sensor escolhido.' }));
  }

  function buildLive() {
    renderChips();
    const sel = effectiveSelection();
    liveNotice.hidden = app.status === 'connected';
    if (!visible) return;
    const series = seriesFor(sel);
    if (!liveChart) {
      liveChart = new TimeChart(liveHost, { series, live: true, windowMs, laneHeight: 84, timeMode: 'clock' });
    } else {
      liveChart.setSeries(series);
      liveChart.setWindow(windowMs);
      liveChart.setLive(true);
    }
    const cutoff = Date.now() - windowMs - 5000;
    for (const p of sel) liveChart.setData('p' + p, tailSince(app.history.get(p), cutoff));
    app.setNeeds('charts', sel.filter((p) => p < 0x2000));
  }

  pickBtn.addEventListener('click', () => {
    const defs = [...pickablePids(app, { includeGaugePids: true }), PIDS[PSEUDO.ECONOMY_KML], PIDS[PSEUDO.FUEL_RATE_LH]].filter(Boolean);
    const picker = pidPicker(defs, selected);
    openModal({
      title: 'Sensores no gráfico',
      wide: true,
      body: el('div', {}, el('p', { class: 'hint', text: 'Cada sensor ganha sua própria faixa, com escala própria. Mais sensores deixam cada um um pouco mais lento.' }), picker.element),
      actions: [{ text: 'Aplicar', kind: 'primary', onClick: () => { selected = picker.getSelected(); writeLocal(SERIES_KEY, selected); buildLive(); } }],
    });
  });

  app.on('sample', ({ t, values, derived }) => {
    if (!visible || !liveChart) return;
    for (const p of effectiveSelection()) {
      const v = values?.has(p) ? values.get(p) : derived?.get(p);
      if (v !== undefined) liveChart.push('p' + p, t, v);
    }
  });
  app.on('status', () => { if (visible) buildLive(); else liveNotice.hidden = app.status === 'connected'; });
  app.on('supported', () => { if (visible) buildLive(); });

  // ---------------------------------------------------------------- recordings
  const listEl = el('ul', { class: 'sessions' });
  const usageEl = el('p', { class: 'hint' });
  const fileInput = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
  const importBtn = el('button', { class: 'btn ghost small', type: 'button' }, icon('upload'), 'Importar');
  const recBtn = el('button', { class: 'btn small rec-btn', type: 'button' });
  const recCard = card({ title: 'Gravações', subtitle: 'Ficam salvas só neste aparelho. Exporte em CSV para abrir no Excel/Planilhas.', actions: [recBtn, importBtn] }, listEl, usageEl, fileInput);
  mainPage.append(liveCard, recCard);

  function renderRecBtn() {
    const on = app.recording;
    replaceChildren(recBtn, icon(on ? 'stop' : 'rec'), on ? 'Parar' : 'Gravar');
    recBtn.classList.toggle('recording', on);
    recBtn.disabled = !on && app.status !== 'connected';
  }
  recBtn.addEventListener('click', () => { if (app.recording) app.stopRecording(); else app.startRecording(); });
  importBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    try {
      const text = await f.text();
      const { meta, frames } = parseSessionJson(text);
      const store = await app.ensureStore();
      await store.importSession(meta, frames);
      toast('Gravação importada.', { type: 'ok' });
      loadSessions();
    } catch (err) {
      toast(err?.message || 'Arquivo inválido.', { type: 'error', ms: 6000 });
    } finally {
      fileInput.value = '';
    }
  });

  async function loadSessions() {
    let store;
    try {
      store = await app.ensureStore();
    } catch (err) {
      replaceChildren(listEl, el('li', { class: 'empty', text: 'O navegador não liberou o armazenamento local: ' + (err?.message || err) }));
      return;
    }
    let sessions = [];
    try { sessions = await store.listSessions(); } catch (err) { sessions = []; }
    // Recordings cut short by the system killing the app never got an end: close them at their last
    // sample (only when clearly abandoned, so a recording in progress is never touched).
    let finalized = false;
    for (const s of sessions) {
      const mine = app.recorder?.recording && app.recorder.sessionId === s.id;
      const last = s.lastT ?? s.startedAt;
      if (!s.endedAt && !mine && Date.now() - last > 60000) {
        try {
          await store.endSession(s.id, { endedAt: last, frameCount: s.frameCount || 0 });
          finalized = true;
        } catch { /* leave it as is */ }
      }
    }
    if (finalized) {
      try { sessions = await store.listSessions(); } catch { /* keep the old list */ }
    }
    clear(listEl);
    if (!sessions.length) {
      listEl.append(el('li', { class: 'empty', text: 'Nenhuma gravação ainda. Conecte ao carro e toque em Gravar.' }));
    }
    for (const s of sessions) {
      const live = !s.endedAt && app.recorder?.recording && app.recorder.sessionId === s.id;
      const end = s.endedAt ?? s.lastT ?? (live ? Date.now() : s.startedAt);
      const dur = (live ? Date.now() : end) - s.startedAt;
      listEl.append(el('li', { class: 'session' },
        el('button', { class: 'session-main', type: 'button', on: { click: () => openSession(s.id) } },
          el('span', { class: 'session-title' }, sessionTitle(s), live ? el('span', { class: 'badge badge-bad' }, 'gravando') : null),
          el('span', { class: 'session-meta', text: `${fmtDateTime(s.startedAt)} · ${formatDuration(dur)} · ${fmtNum(s.frameCount || 0, 0)} amostras · ${s.columns?.length || 0} canais` })),
        el('div', { class: 'session-actions' },
          el('button', { class: 'icon-btn', type: 'button', title: 'Baixar CSV (Excel)', 'aria-label': 'Baixar CSV', on: { click: () => quickCsv(s.id) } }, icon('download')),
          // The session being recorded cannot be deleted (every following write would fail).
          live ? null : el('button', { class: 'icon-btn', type: 'button', title: 'Excluir', 'aria-label': 'Excluir gravação', on: { click: () => removeSession(s) } }, icon('trash')))));
    }
    try {
      const est = await store.estimate();
      if (est?.usage != null) {
        usageEl.textContent = `Espaço usado pelo app: ${fmtNum(est.usage / (1024 * 1024), 1)} MB${est.quota ? ` de ${fmtNum(est.quota / (1024 * 1024 * 1024), 1)} GB disponíveis` : ''}.`;
      }
    } catch { /* optional */ }
  }

  async function quickCsv(id) {
    try {
      const store = await app.ensureStore();
      const meta = await store.getSession(id);
      const frames = await store.getFrames(id);
      exportCsv(meta, frames, 'br');
    } catch (err) {
      toast('Erro ao exportar: ' + (err?.message || err), { type: 'error' });
    }
  }

  async function removeSession(s) {
    if (app.recorder?.recording && app.recorder.sessionId === s.id) {
      toast('Pare a gravação antes de excluí-la.', { type: 'warn' });
      return;
    }
    const ok = await confirmDialog({ title: 'Excluir gravação?', message: `"${sessionTitle(s)}" de ${fmtDateTime(s.startedAt)} será apagada deste aparelho.`, confirmText: 'Excluir', danger: true });
    if (!ok) return;
    try {
      const store = await app.ensureStore();
      await store.deleteSession(s.id);
      toast('Gravação excluída.');
      loadSessions();
    } catch (err) {
      toast('Erro ao excluir: ' + (err?.message || err), { type: 'error' });
    }
  }

  /**
   * Saves a file; in the Android app it lands in Downloads/OBD Livre and we say where.
   * @returns {boolean} true when saved
   */
  function save(filename, text, mime) {
    try {
      const path = downloadText(filename, text, mime);
      if (typeof path === 'string') toast(`Arquivo salvo em ${path}`, { type: 'ok', ms: 6000 });
      return true;
    } catch (err) {
      toast(err?.message || 'Não foi possível salvar o arquivo.', { type: 'error' });
      return false;
    }
  }

  function exportCsv(meta, frames, variant) {
    save(csvFilename(meta, variant), framesToCsv(meta, frames, { variant }), 'text/csv;charset=utf-8');
  }

  function exportJson(meta, frames) {
    save(csvFilename(meta, 'intl').replace(/\.csv$/i, '') + '.json', sessionToJson(meta, frames), 'application/json');
  }

  async function shareCsv(meta, frames) {
    const csv = framesToCsv(meta, frames, { variant: 'br' });
    let ok = false;
    try { ok = await shareText(csvFilename(meta, 'br'), csv, 'text/csv'); } catch { ok = false; }
    if (ok) return;
    if (isAndroidApp()) {
      // In the app, sharing failing means writing to Downloads failed too: no point retrying.
      toast('Não foi possível preparar o arquivo para compartilhar (confira o espaço livre no aparelho).', { type: 'error', ms: 7000 });
      return;
    }
    if (save(csvFilename(meta, 'br'), csv, 'text/csv;charset=utf-8')) {
      toast('Compartilhamento indisponível neste navegador; o arquivo foi baixado.');
    }
  }

  // ---------------------------------------------------------------- session viewer
  let sessionChart = null;

  async function openSession(id) {
    let meta;
    let frames;
    try {
      const store = await app.ensureStore();
      meta = await store.getSession(id);
      frames = await store.getFrames(id);
    } catch (err) {
      toast('Não foi possível abrir: ' + (err?.message || err), { type: 'error' });
      return;
    }
    if (!meta) { toast('Gravação não encontrada.', { type: 'warn' }); return; }
    mainPage.hidden = true;
    sessionPage.hidden = false;
    window.scrollTo(0, 0);
    renderSession(meta, frames || []);
  }

  function closeSession() {
    sessionChart?.destroy();
    sessionChart = null;
    clear(sessionPage);
    sessionPage.hidden = true;
    mainPage.hidden = false;
    loadSessions();
    buildLive();
  }

  function renderSession(meta, frames) {
    clear(sessionPage);
    const columns = meta.columns || [];
    const chartable = columns.map((c, i) => ({ ...c, index: i })).filter((c) => PIDS[c.id]?.chartable !== false);
    let chosen = chartable.slice(0, 4).map((c) => c.index);
    const dur = (meta.endedAt || frames.at(-1)?.[0] || meta.startedAt) - meta.startedAt;

    const titleEl = el('h2', { class: 'card-title', text: sessionTitle(meta) });
    const backBtn = el('button', { class: 'btn ghost', type: 'button', on: { click: closeSession } }, icon('back'), 'Voltar');
    const renameBtn = el('button', { class: 'btn ghost small', type: 'button' }, icon('edit'), 'Renomear');
    renameBtn.addEventListener('click', async () => {
      const name = await promptDialog({ title: 'Nome da gravação', label: 'Nome', value: sessionTitle(meta) });
      if (name == null) return;
      try {
        const store = await app.ensureStore();
        await store.renameSession(meta.id, name.trim());
        meta.label = name.trim();
        titleEl.textContent = sessionTitle(meta);
      } catch (err) { toast('Erro ao renomear: ' + (err?.message || err), { type: 'error' }); }
    });

    const head = card({},
      el('div', { class: 'toolbar' }, backBtn, el('div', { class: 'spacer' }), renameBtn),
      titleEl,
      el('p', { class: 'card-sub', text: `${fmtDateTime(meta.startedAt)} · ${formatDuration(dur)} · ${fmtNum(frames.length, 0)} amostras${meta.vehicle?.protocol ? ' · ' + meta.vehicle.protocol : ''}` }),
      el('div', { class: 'btn-row wrap' },
        el('button', { class: 'btn primary', type: 'button', on: { click: () => exportCsv(meta, frames, 'br') } }, icon('download'), 'CSV para Excel'),
        el('button', { class: 'btn', type: 'button', on: { click: () => exportCsv(meta, frames, 'intl') } }, icon('download'), 'CSV padrão'),
        el('button', { class: 'btn', type: 'button', on: { click: () => exportJson(meta, frames) } }, icon('download'), 'JSON'),
        el('button', { class: 'btn', type: 'button', on: { click: () => shareCsv(meta, frames) } }, icon('share'), 'Compartilhar'),
        el('button', { class: 'btn danger-ghost', type: 'button', on: { click: async () => { await removeSession(meta); closeSession(); } } }, icon('trash'), 'Excluir')));

    const chips = el('div', { class: 'chips' });
    const chartHost = el('div', { class: 'chart-host' });
    const chartCard = card({ title: 'Gráfico', subtitle: 'Arraste para os lados para navegar, use a roda do mouse ou o gesto de pinça para dar zoom; toque duas vezes para voltar.' }, chips, chartHost);

    function renderChart() {
      clear(chips);
      chartable.forEach((c) => {
        const on = chosen.includes(c.index);
        chips.append(el('button', {
          class: 'chip toggle' + (on ? ' on' : ''), type: 'button', 'aria-pressed': on ? 'true' : 'false',
          style: { '--chip-color': colorFor(c.id, c.index) },
          on: {
            click: () => {
              chosen = on ? chosen.filter((x) => x !== c.index) : [...chosen, c.index];
              renderChart();
            },
          },
        }, el('span', { class: 'chip-dot' }), PIDS[c.id]?.short || c.name));
      });
      const series = chosen.map((idx) => {
        const c = columns[idx];
        return { key: 'c' + idx, label: c.name, unit: c.unit, color: colorFor(c.id, idx), decimals: c.decimals ?? 1 };
      });
      if (!sessionChart) sessionChart = new TimeChart(chartHost, { series, live: false, laneHeight: 90, timeMode: 'elapsed' });
      else sessionChart.setSeries(series);
      // Frames are [t, v0, v1, …]: the chart reads column idx straight from them (no copies).
      for (const idx of chosen) sessionChart.setData('c' + idx, frames, idx + 1);
      sessionChart.resetZoom();
    }

    const tbody = el('tbody');
    columns.forEach((c, i) => {
      let s = null;
      try { s = columnStats(frames, i); } catch { s = null; }
      tbody.append(el('tr', {},
        el('td', {}, c.name, c.unit ? el('span', { class: 'muted' }, ` (${c.unit})`) : null),
        el('td', { class: 'num', text: fmtNum(s?.min, c.decimals ?? 1) }),
        el('td', { class: 'num', text: fmtNum(s?.avg, c.decimals ?? 1) }),
        el('td', { class: 'num', text: fmtNum(s?.max, c.decimals ?? 1) })));
    });
    const statsCard = card({ title: 'Resumo' },
      el('div', { class: 'table-wrap' }, el('table', { class: 'stats' },
        el('thead', {}, el('tr', {}, el('th', { text: 'Canal' }), el('th', { text: 'Mín' }), el('th', { text: 'Média' }), el('th', { text: 'Máx' }))),
        tbody)));

    sessionPage.append(head, chartCard, statsCard);
    renderChart();
  }

  app.on('recording', () => { renderRecBtn(); if (visible) loadSessions(); });
  app.on('sessions-changed', () => { if (visible) loadSessions(); });
  app.on('status', renderRecBtn);

  return {
    element,
    onShow() {
      visible = true;
      renderRecBtn();
      if (sessionPage.hidden) { buildLive(); loadSessions(); }
    },
    onHide() {
      visible = false;
      app.clearNeeds('charts');
    },
  };
}
