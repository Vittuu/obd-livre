// "Consumo": trip computer of the current connection (instant/average economy, distance, fuel,
// cost), in memory only, and the fuel configuration for Brazilian fuels. The trips and the
// calibration by fill-ups live on the server, which sends the calibration factor back.
import { el, icon, card, kvRow, toast, fmtNum, fmtMoney, fmtClock, fmtDateTime, select, field, parseNum, confirmDialog, replaceChildren, rafThrottle } from './dom.js';
import { FUELS, CORRECTION_MIN, CORRECTION_MAX } from '../obd/fuel.js';

const RANGE_TEXT = `${fmtNum(CORRECTION_MIN, 1)} e ${fmtNum(CORRECTION_MAX, 0)}`;

const METHOD_TEXT = {
  pid5e: 'Taxa de combustível informada pela própria central (PID 5E) — o método mais preciso.',
  maf: 'Fluxo de ar medido pelo sensor MAF dividido pela relação ar/combustível do combustível escolhido.',
  map: 'Estimado pela pressão do coletor (MAP), rotação e temperatura do ar, como fazem os apps pagos. Informe a cilindrada e calibre com um abastecimento para ficar preciso.',
};

export function createTripView(app) {
  const element = el('section', { class: 'view view-trip', hidden: true });

  // --- Hero numbers
  const instLabel = el('div', { class: 'hero-label', text: 'Agora' });
  const instVal = el('span', { class: 'hero-value', text: '—' });
  const instUnit = el('span', { class: 'hero-unit', text: 'km/L' });
  const avgVal = el('span', { class: 'hero-value', text: '—' });
  const avgUnit = el('span', { class: 'hero-unit', text: 'km/L' });
  const hero = el('div', { class: 'hero' },
    el('div', { class: 'hero-item' }, instLabel, el('div', { class: 'hero-num' }, instVal, instUnit)),
    el('div', { class: 'hero-item' }, el('div', { class: 'hero-label', text: 'Média da viagem' }), el('div', { class: 'hero-num' }, avgVal, avgUnit)));
  const rows = {
    since: kvRow('Contando desde'),
    distance: kvRow('Distância'),
    fuel: kvRow('Combustível usado'),
    cost: kvRow('Custo'),
    costKm: kvRow('Custo por km'),
    time: kvRow('Tempo'),
    idle: kvRow('Gasto parado (marcha lenta)'),
  };
  const methodEl = el('p', { class: 'hint' });
  const resetBtn = el('button', { class: 'btn ghost', type: 'button' }, icon('refresh'), 'Zerar viagem');
  resetBtn.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Zerar a viagem?', message: 'Distância, combustível e custo voltam para zero aqui na tela. O servidor continua com todas as leituras da viagem.', confirmText: 'Zerar' });
    if (ok) { app.resetTrip(); render(); toast('Viagem zerada.'); }
  });
  const tripCard = card({ title: 'Viagem atual', subtitle: 'Desde que o app conectou ao carro. As viagens completas ficam no servidor.', actions: resetBtn }, hero, el('div', { class: 'kv-list' }, Object.values(rows).map((r) => r.element)), methodEl);

  // --- Configuration
  const cfgBody = el('div', { class: 'grid-2' });
  const cfgCard = card({ title: 'Seu carro e combustível', subtitle: 'Usado para estimar o consumo na tela e enviado ao servidor junto com as leituras.' }, cfgBody);

  element.append(tripCard, cfgCard);

  function numberInput(value, decimals, onCommit, attrs = {}) {
    const input = el('input', { class: 'input', inputmode: 'decimal', value: value == null ? '' : fmtNum(value, decimals).replace(/\./g, ''), ...attrs });
    input.addEventListener('change', () => {
      const n = parseNum(input.value);
      if (!Number.isFinite(n)) { toast('Número inválido.', { type: 'warn' }); return; }
      onCommit(n, input);
    });
    return input;
  }

  function buildConfig() {
    const v = app.settings.vehicle || {};
    const fuelKeys = Object.keys(FUELS || {});
    const fuelSel = select(fuelKeys.map((k) => ({ value: k, label: FUELS[k].label })), v.fuel, (val) => { app.updateVehicle({ fuel: val }); buildConfig(); render(); });
    const unitLabel = FUELS?.[v.fuel]?.unit === 'm³' ? 'm³' : 'litro';

    const shareOut = el('output', { class: 'range-out' }, `${Math.round((v.ethanolShare ?? 0) * 100)}% etanol`);
    const share = el('input', { type: 'range', min: 0, max: 100, step: 5, value: Math.round((v.ethanolShare ?? 0) * 100), class: 'range' });
    share.addEventListener('input', () => { shareOut.textContent = `${share.value}% etanol`; });
    share.addEventListener('change', () => app.updateVehicle({ ethanolShare: Number(share.value) / 100 }));

    const label = el('input', { class: 'input', value: v.label || '', placeholder: 'ex.: Meu carro', maxlength: 40 });
    label.addEventListener('change', () => app.updateVehicle({ label: label.value.trim() }));

    replaceChildren(cfgBody,
      field('Combustível', fuelSel, FUELS?.[v.fuel]?.note),
      v.fuel === 'flex' ? field('Mistura no tanque', el('div', { class: 'range-row' }, share, shareOut), 'Proporção de etanol no tanque (o resto é gasolina comum E30).') : null,
      field('Cilindrada (litros)', numberInput(v.displacementL, 1, (n, inp) => {
        if (n < 0.6 || n > 8) { toast('Cilindrada fora do normal (0,6 a 8,0 L).', { type: 'warn' }); inp.value = fmtNum(app.settings.vehicle.displacementL, 1); return; }
        app.updateVehicle({ displacementL: n });
      }), 'Necessária no método MAP (ex.: 1,0 · 1,6 · 2,0).'),
      field('Eficiência volumétrica (%)', numberInput((v.ve ?? 0.85) * 100, 0, (n, inp) => {
        if (n < 40 || n > 120) { toast('Use um valor entre 40 e 120%.', { type: 'warn' }); inp.value = fmtNum((app.settings.vehicle.ve ?? 0.85) * 100, 0); return; }
        app.updateVehicle({ ve: n / 100 });
      }), 'Padrão 85%. A calibração por abastecimento já compensa este valor.'),
      field('Fator de correção', numberInput(v.correction ?? 1, 3, (n, inp) => {
        if (n < CORRECTION_MIN || n > CORRECTION_MAX) { toast(`Use um fator entre ${RANGE_TEXT}.`, { type: 'warn' }); inp.value = fmtNum(app.settings.vehicle.correction ?? 1, 3); return; }
        app.updateVehicle({ correction: n });
      }), 'O servidor ajusta sozinho a partir dos abastecimentos registrados.'),
      field(`Preço por ${unitLabel} (R$)`, numberInput(v.pricePerUnit, 2, (n) => app.updateVehicle({ pricePerUnit: n }))),
      field('Apelido do carro', label, 'Vai junto com as leituras para o servidor.'));
  }

  const render = rafThrottle(() => {
    const st = app.trip.state || {};
    const unit = st.unit === 'm³' ? 'm³' : 'L';
    const ecoUnit = unit === 'm³' ? 'km/m³' : 'km/L';
    if (st.instKmPerUnit != null && Number.isFinite(st.instKmPerUnit)) {
      instLabel.textContent = 'Agora';
      instVal.textContent = fmtNum(st.instKmPerUnit, 1);
      instUnit.textContent = ecoUnit;
    } else if (st.instRatePerHour != null && Number.isFinite(st.instRatePerHour) && app.status === 'connected') {
      instLabel.textContent = 'Agora (parado)';
      instVal.textContent = fmtNum(st.instRatePerHour, 2);
      instUnit.textContent = `${unit}/h`;
    } else {
      instLabel.textContent = 'Agora';
      instVal.textContent = '—';
      instUnit.textContent = ecoUnit;
    }
    avgVal.textContent = fmtNum(st.avgKmPerUnit, 1);
    avgUnit.textContent = ecoUnit;
    rows.since.set(st.startedAt ? fmtDateTime(st.startedAt) : '—');
    rows.distance.set(st.distanceKm != null ? `${fmtNum(st.distanceKm, 2)} km` : '—');
    rows.fuel.set(st.fuelUsed != null ? `${fmtNum(st.fuelUsed, 2)} ${unit}` : '—');
    rows.cost.set(fmtMoney(st.cost));
    rows.costKm.set(st.distanceKm > 0.05 && st.cost != null ? fmtMoney(st.cost / st.distanceKm) : '—');
    rows.time.set(st.durationS != null ? fmtClock(st.durationS * 1000) : '—');
    rows.idle.set(st.idleFuelUsed != null ? `${fmtNum(st.idleFuelUsed, 2)} ${unit}` : '—');
    if (st.method && METHOD_TEXT[st.method]) methodEl.textContent = `Método: ${METHOD_TEXT[st.method]}`;
    else if (app.status === 'connected') methodEl.textContent = 'O carro não informa MAP nem MAF (nem a taxa de combustível): não dá para estimar o consumo.';
    else methodEl.textContent = 'Conecte ao carro para calcular. O cálculo roda sempre que o app está conectado, mesmo em outras abas.';
  });

  let visible = false;
  let timer = null;
  app.on('sample', () => { if (visible) render(); });
  app.on('vehicle-settings', () => { if (visible) render(); });

  buildConfig();
  return {
    element,
    onShow() { visible = true; buildConfig(); render(); timer = setInterval(render, 1000); },
    onHide() { visible = false; clearInterval(timer); },
  };
}
