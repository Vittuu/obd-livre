// "Consumo": trip computer (instant/average economy, distance, fuel, cost) and fuel configuration
// for Brazilian fuels, with fill-up calibration.
import { el, icon, card, kvRow, toast, fmtNum, fmtMoney, fmtClock, fmtDateTime, select, field, parseNum, confirmDialog, replaceChildren, rafThrottle } from './dom.js';
import { FUELS, CORRECTION_MIN, CORRECTION_MAX, suggestCorrection } from '../obd/fuel.js';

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
    const ok = await confirmDialog({ title: 'Zerar a viagem?', message: 'Distância, combustível e custo voltam para zero.', confirmText: 'Zerar' });
    if (ok) { app.resetTrip(); render(); toast('Viagem zerada.'); }
  });
  const tripCard = card({ title: 'Viagem atual', actions: resetBtn }, hero, el('div', { class: 'kv-list' }, Object.values(rows).map((r) => r.element)), methodEl);

  // --- Configuration
  const cfgBody = el('div', { class: 'grid-2' });
  const cfgCard = card({ title: 'Seu carro e combustível', subtitle: 'Usado para estimar o consumo. Fica salvo só neste aparelho.' }, cfgBody);

  // --- Calibration
  const litersInput = el('input', { class: 'input', inputmode: 'decimal', placeholder: 'ex.: 38,5' });
  const calBtn = el('button', { class: 'btn', type: 'button' }, icon('check'), 'Calcular e aplicar');
  const calInfo = el('p', { class: 'hint' });
  const calCard = card({ title: 'Calibrar com um abastecimento', subtitle: 'Deixa a estimativa tão precisa quanto a bomba do posto.' },
    el('ol', { class: 'howto' },
      el('li', { text: 'Encha o tanque até o desarme da bomba e toque em "Zerar viagem".' }),
      el('li', { text: 'Use o carro normalmente com o app conectado (quanto mais quilômetros, melhor).' }),
      el('li', { text: 'No próximo abastecimento, encha até o desarme de novo e informe abaixo quantos litros entraram.' })),
    field('Litros (ou m³) que entraram no tanque', litersInput), calInfo, el('div', { class: 'btn-row' }, calBtn));

  calBtn.addEventListener('click', async () => {
    const actual = parseNum(litersInput.value);
    const st = app.trip.state || {};
    const estimated = st.fuelUsed;
    if (!(actual > 0)) { toast('Informe quantos litros entraram no tanque.', { type: 'warn' }); return; }
    if (!(estimated > 0.5)) { toast('A viagem ainda tem pouco consumo registrado. Rode mais com o app conectado.', { type: 'warn' }); return; }
    const current = Number(app.settings.vehicle?.correction) || 1;
    const s = suggestCorrection({ estimated, actual, current });
    if (s.raw == null) { toast('Não foi possível calcular: confira os números.', { type: 'warn' }); return; }
    if (!s.inRange) {
      // Far off: the configuration is wrong (displacement, VE, fuel), not something to paper over.
      toast(`O ajuste necessário (${fmtNum(s.raw, 2)}) ficou fora da faixa de ${RANGE_TEXT}. Confira a cilindrada, a eficiência volumétrica e o combustível escolhido: com eles errados a estimativa fica muito longe do real.`, { type: 'warn', ms: 12000 });
      return;
    }
    const next = Math.round(s.value * 1000) / 1000;
    const ok = await confirmDialog({
      title: 'Aplicar calibração?',
      message: `O app estimou ${fmtNum(estimated, 2)} e a bomba marcou ${fmtNum(actual, 2)}. O fator de correção vai de ${fmtNum(current, 3)} para ${fmtNum(next, 3)}.`,
      confirmText: 'Aplicar',
    });
    if (!ok) return;
    app.updateVehicle({ correction: next });
    litersInput.value = '';
    buildConfig();
    toast('Calibração aplicada.', { type: 'ok' });
  });

  element.append(tripCard, cfgCard, calCard);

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
      }), 'Ajustado automaticamente pela calibração abaixo.'),
      field(`Preço por ${unitLabel} (R$)`, numberInput(v.pricePerUnit, 2, (n) => app.updateVehicle({ pricePerUnit: n }))),
      field('Apelido do carro', label, 'Aparece nas gravações exportadas.'));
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
    const st2 = app.trip.state || {};
    calInfo.textContent = st2.fuelUsed > 0 ? `Consumo estimado desde que a viagem foi zerada: ${fmtNum(st2.fuelUsed, 2)} ${unit}.` : '';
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
