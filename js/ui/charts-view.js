// "Gráficos": live multi-lane chart of the last minutes (the history the app keeps in memory).
// Nothing is recorded on the phone: the readings go live to the OBD Livre API.
import { el, icon, card, clear, openModal, colorFor, readLocal, writeLocal, segmented } from './dom.js';
import { TimeChart } from './chart.js';
import { PIDS, PSEUDO } from '../obd/pids.js';
import { tailSince, pickablePids, pidPicker } from './dashboard-view.js';

const SERIES_KEY = 'obd-livre:chart-series';
const WINDOW_KEY = 'obd-livre:chart-window';
const DEFAULT_SERIES = [0x0C, 0x0D, 0x05, 0x0B];
const WINDOWS = [
  { id: '30000', label: '30 s' },
  { id: '60000', label: '1 min' },
  { id: '300000', label: '5 min' },
];

export function createChartsView(app) {
  const element = el('section', { class: 'view view-charts', hidden: true });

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
  const liveNotice = el('div', { class: 'notice info' }, icon('plug'), el('div', { text: 'Conecte ao carro (ou ao simulador) para ver os gráficos ao vivo. O app mostra os últimos 10 minutos; o histórico completo fica no servidor.' }));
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

  element.append(liveCard);

  return {
    element,
    onShow() {
      visible = true;
      buildLive();
    },
    onHide() {
      visible = false;
      app.clearNeeds('charts');
    },
  };
}
