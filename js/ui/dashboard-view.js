// "Painel": live gauges and value tiles (configurable), and a clear notice when the readings of the
// drive are going nowhere (no server set up).
import { el, icon, clear, fmtNum, openModal, rafThrottle, colorFor } from './dom.js';
import { createGauge, createTile } from './gauges.js';
import { PIDS, PSEUDO, CATEGORIES, formatValue, DEFAULT_DASHBOARD } from '../obd/pids.js';

/** Points of a time-sorted [t, v] array newer than cutoff (binary search). */
export function tailSince(arr, cutoff) {
  if (!arr?.length) return [];
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid][0] < cutoff) lo = mid + 1; else hi = mid;
  }
  return arr.slice(lo);
}

/** PIDs offered in pickers: numeric, chartable, and (when known) supported by the car. */
export function pickablePids(app, { includeGaugePids = false } = {}) {
  const known = app.supported.size > 1;
  return Object.values(PIDS).filter((d) => {
    if (!d || d.type !== 'number' && d.type != null) return false;
    if (d.chartable === false) return false;
    if (d.pid >= 0x2000) return false;
    if (!includeGaugePids && (d.pid === 0x0C || d.pid === 0x0D)) return false;
    if (d.pid === PSEUDO.ADAPTER_VOLTAGE) return true;
    return !known || app.supported.has(d.pid);
  });
}

/** Grouped checkbox list. Returns { element, getSelected() } preserving the order of `selected`. */
export function pidPicker(defs, selected) {
  const chosen = new Set(selected);
  const order = [...selected];
  const groups = new Map();
  for (const d of defs) {
    const cat = d.category || 'Outros';
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(d);
  }
  const cats = [...groups.keys()].sort((a, b) => {
    const ia = CATEGORIES?.indexOf(a) ?? -1;
    const ib = CATEGORIES?.indexOf(b) ?? -1;
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const element = el('div', { class: 'pid-picker' });
  for (const cat of cats) {
    const items = groups.get(cat).sort((a, b) => a.pid - b.pid);
    element.append(el('fieldset', { class: 'pid-group' },
      el('legend', { text: cat }),
      items.map((d) => {
        const cb = el('input', { type: 'checkbox', checked: chosen.has(d.pid) });
        cb.addEventListener('change', () => {
          if (cb.checked) { chosen.add(d.pid); if (!order.includes(d.pid)) order.push(d.pid); } else { chosen.delete(d.pid); }
        });
        return el('label', { class: 'pid-option' }, cb,
          el('span', { class: 'pid-name', text: d.name }),
          el('span', { class: 'pid-unit', text: d.unit || '' }));
      })));
  }
  return { element, getSelected: () => order.filter((p) => chosen.has(p)) };
}

export function createDashboardView(app) {
  const element = el('section', { class: 'view view-dashboard', hidden: true });
  const editBtn = el('button', { class: 'btn ghost', type: 'button' }, icon('edit'), 'Editar painel');
  const rate = el('span', { class: 'muted small' });
  const offlineTitle = el('strong');
  const offlineText = el('span');
  const offline = el('div', { class: 'notice info' }, icon('plug'),
    el('div', {}, offlineTitle, offlineText,
      el('div', { class: 'btn-row' }, el('a', { class: 'btn', href: '#inicio' }, 'Ir para Início'))));
  function renderOffline() {
    offline.hidden = app.status === 'connected';
    if (app.ecuLost) {
      offlineTitle.textContent = 'O carro parou de responder. ';
      offlineText.textContent = 'Se a ignição foi desligada, é normal: os valores voltam sozinhos quando ela for ligada.';
    } else {
      offlineTitle.textContent = 'Sem conexão com o carro. ';
      offlineText.textContent = 'Conecte na aba Início (ou use o simulador) para ver os dados ao vivo.';
    }
  }
  // The app keeps nothing on the phone: without a server the drive is lost, and the user must know.
  const noServer = el('div', { class: 'notice warn', hidden: true }, icon('alert'),
    el('div', {}, el('strong', { text: 'As leituras não estão indo para lugar nenhum. ' }),
      el('span', { text: 'O app não guarda nada no celular: informe o endereço e o token do servidor para que a viagem seja registrada.' }),
      el('div', { class: 'btn-row' }, el('a', { class: 'btn', href: '#ajustes' }, 'Configurar o servidor'))));
  function renderServer() {
    noServer.hidden = !(app.drive && !app.streamer.status().configured);
  }
  const gaugesEl = el('div', { class: 'gauges' });
  const tilesEl = el('div', { class: 'tiles' });
  element.append(el('div', { class: 'toolbar' }, rate, el('div', { class: 'spacer' }), editBtn), noServer, offline, gaugesEl, tilesEl);

  let gauges = {};
  const tiles = new Map();
  let visible = false;
  let lastSpark = 0;

  function build() {
    clear(gaugesEl);
    clear(tilesEl);
    tiles.clear();
    gauges = {};
    const known = app.supported.size > 1;
    if (!known || app.supported.has(0x0C)) {
      gauges.rpm = createGauge({ label: 'Rotação', unit: 'rpm', caption: 'rpm', min: 0, max: 7000, redFrom: 6000, ticks: 7, tickFormat: (v) => String(Math.round(v / 1000)) });
      gaugesEl.append(gauges.rpm.element);
    }
    if (!known || app.supported.has(0x0D)) {
      gauges.speed = createGauge({ label: 'Velocidade', unit: 'km/h', min: 0, max: 200, ticks: 8 });
      gaugesEl.append(gauges.speed.element);
    }
    const eco = createTile({ label: 'Consumo', title: 'Consumo instantâneo estimado (veja a aba Consumo)', unit: app.unitFor(PSEUDO.ECONOMY_KML), decimals: 1, color: colorFor(PSEUDO.ECONOMY_KML) });
    tiles.set('eco', eco);
    tilesEl.append(eco.element);
    app.dashboardPids().filter((p) => p !== 0x0C && p !== 0x0D).forEach((pid, i) => {
      const def = PIDS[pid];
      const t = createTile({ label: def.short || def.name, title: def.name, unit: app.unitFor(pid), decimals: def.decimals ?? 1, color: colorFor(pid, i) });
      tiles.set(pid, t);
      tilesEl.append(t.element);
    });
    renderServer();
    render();
  }

  const render = rafThrottle(() => {
    if (!visible) return;
    renderOffline();
    gauges.rpm?.set(app.value(0x0C));
    gauges.speed?.set(app.value(0x0D));
    const st = app.trip.state || {};
    for (const [pid, tile] of tiles) {
      if (pid === 'eco') {
        if (st.instKmPerUnit != null && Number.isFinite(st.instKmPerUnit)) {
          tile.setLabel('Consumo');
          tile.setUnit(app.unitFor(PSEUDO.ECONOMY_KML));
          tile.set(st.instKmPerUnit, fmtNum(st.instKmPerUnit, 1));
        } else if (st.instRatePerHour != null && Number.isFinite(st.instRatePerHour) && app.status === 'connected') {
          tile.setLabel('Consumo parado');
          tile.setUnit(app.unitFor(PSEUDO.FUEL_RATE_LH));
          tile.set(st.instRatePerHour, fmtNum(st.instRatePerHour, 2), { track: false });
        } else {
          tile.set(null, '—');
        }
        continue;
      }
      const v = app.value(pid);
      tile.set(v, formatValue(pid, v));
    }
    const now = performance.now();
    if (now - lastSpark > 500) {
      lastSpark = now;
      const cutoff = Date.now() - 60000;
      for (const [pid, tile] of tiles) {
        const key = pid === 'eco' ? PSEUDO.ECONOMY_KML : pid;
        tile.spark(tailSince(app.history.get(key), cutoff));
      }
    }
  });

  function renderRate() {
    const s = app.stats;
    rate.textContent = app.status === 'connected' && s ? `${fmtNum(s.cyclesPerSec, 1)} atualizações/s` : '';
  }

  function openEditor() {
    const picker = pidPicker(pickablePids(app), (app.settings.dashboard?.pids || []).map(Number));
    openModal({
      title: 'Escolher sensores do painel',
      wide: true,
      body: el('div', {},
        el('p', { class: 'hint', text: app.supported.size > 1
          ? 'Mostrando só o que o seu carro informa. Rotação e velocidade ficam sempre nos mostradores.'
          : 'Conecte ao carro para ver só os sensores que ele informa.' }),
        picker.element),
      actions: [
        { text: 'Restaurar padrão', kind: 'ghost', onClick: () => { save([...DEFAULT_DASHBOARD]); } },
        { text: 'Salvar', kind: 'primary', onClick: () => { save(picker.getSelected()); } },
      ],
    });
  }

  function save(pids) {
    app.saveSettings({ dashboard: { pids } });
    app.updatePollSet();
    build();
  }

  editBtn.addEventListener('click', openEditor);
  app.on('sample', render);
  app.on('status', () => {
    // Losing/regaining the ECU does not change the layout: just refresh the notice and values.
    if (visible) { if (app.ecuLost || app.status === 'connected' && tiles.size) { renderOffline(); render(); } else build(); }
    renderRate();
    renderServer();
  });
  app.on('supported', () => { if (visible) build(); });
  app.on('stream', renderServer);
  app.on('drive-ended', renderServer);
  app.on('stats', renderRate);

  return {
    element,
    onShow() { visible = true; build(); renderRate(); },
    onHide() { visible = false; },
  };
}
