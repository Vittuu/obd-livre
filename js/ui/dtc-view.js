// "Falhas": check-engine light, stored/pending/permanent DTCs with pt-BR descriptions,
// freeze frame, readiness monitors, clear codes, text report.
import { el, icon, card, toast, clear, badge, confirmDialog, copyText, replaceChildren, fmtDateTime } from './dom.js';
import { PIDS, formatValue } from '../obd/pids.js';
import { describeDtc } from '../obd/dtc.js';
import { ecuLabel } from './diag-wizard.js';

const KINDS = [
  { key: 'stored', title: 'Confirmados', sub: 'Defeitos confirmados pela central. São eles que acendem a luz de injeção.' },
  { key: 'pending', title: 'Pendentes', sub: 'Detectados uma vez; viram confirmados se o defeito se repetir.' },
  { key: 'permanent', title: 'Permanentes', sub: 'Não dá para apagar: somem sozinhos quando a central confirma que o defeito foi corrigido.' },
];

const SEVERITY = { alta: ['Atenção', 'bad'], media: ['Moderado', 'warn'], baixa: ['Leve', 'info'] };

async function safe(fn) {
  try { return await fn(); } catch (err) { return { error: { code: err?.code || 'ERROR', message: err?.message || String(err) } }; }
}

export function createDtcView(app) {
  const element = el('section', { class: 'view view-dtc', hidden: true });
  const readBtn = el('button', { class: 'btn primary', type: 'button' }, icon('search'), 'Ler códigos');
  const clearBtn = el('button', { class: 'btn danger-ghost', type: 'button' }, icon('trash'), 'Apagar códigos');
  const copyBtn = el('button', { class: 'btn ghost', type: 'button', disabled: true }, icon('copy'), 'Copiar relatório');
  const statusEl = el('div', { class: 'mil-box' });
  const offline = el('div', { class: 'notice info' }, icon('plug'), el('div', { text: 'Conecte ao carro (ou ao simulador) na aba Início para ler os códigos de falha.' }));
  const topCard = card({ title: 'Códigos de falha (DTC)', subtitle: 'Luz de injeção, códigos com descrição em português, quadro congelado e monitores de prontidão.' },
    el('div', { class: 'btn-row wrap' }, readBtn, clearBtn, copyBtn), statusEl);
  const listsEl = el('div', { class: 'dtc-lists' });
  const ffBody = el('div');
  const ffCard = card({ title: 'Quadro congelado', subtitle: 'Valores dos sensores no instante em que o defeito foi registrado.' }, ffBody);
  const monBody = el('div');
  const monCard = card({ title: 'Monitores de prontidão', subtitle: '"Incompleto" é normal logo depois de apagar os códigos ou desligar a bateria: os autotestes rodam durante o uso.' }, monBody);
  ffCard.hidden = true;
  monCard.hidden = true;
  element.append(offline, topCard, listsEl, ffCard, monCard);

  let data = null;
  let busy = false;

  function setBusy(on) {
    busy = on;
    readBtn.disabled = on || !app.connected;
    clearBtn.disabled = on || !app.connected;
    replaceChildren(readBtn, icon(on ? 'refresh' : 'search', { cls: on ? 'spin' : '' }), on ? 'Lendo…' : 'Ler códigos');
  }

  async function read() {
    if (busy) return;
    if (!app.connected) { toast('Conecte ao carro primeiro.'); return; }
    setBusy(true);
    try {
      data = await app.withPollerPaused(async () => {
        const status = await safe(() => app.obd.readMonitorStatus());
        const out = { status, when: Date.now() };
        for (const k of KINDS) out[k.key] = await safe(() => app.obd.readDtcs(k.key));
        out.freeze = await safe(() => app.obd.readFreezeFrame());
        return out;
      });
      render();
    } catch (err) {
      toast('Erro ao ler os códigos: ' + (err?.message || err), { type: 'error' });
    } finally {
      setBusy(false);
    }
  }

  function renderCode(c) {
    let d = {};
    try { d = describeDtc(c.code) || {}; } catch { d = {}; }
    const desc = (typeof c.description === 'string' && c.description) || d.description || 'Sem descrição.';
    const sev = SEVERITY[d.severityHint];
    return el('li', { class: 'dtc' },
      el('div', { class: `dtc-code ${sev ? sev[1] : ''}`, text: c.code }),
      el('div', { class: 'dtc-body' },
        el('div', { class: 'dtc-desc', text: desc }),
        el('div', { class: 'dtc-meta' },
          [d.system, c.ecu ? `central ${ecuLabel(c.ecu)}` : null, d.generic === false ? 'específico da montadora' : null].filter(Boolean).join(' · '),
          sev ? badge(sev[0], sev[1]) : null,
          el('a', { class: 'dtc-link', href: `https://www.google.com/search?q=${encodeURIComponent(c.code + ' código de falha')}`, target: '_blank', rel: 'noopener noreferrer' }, 'pesquisar'))));
  }

  function render() {
    offline.hidden = app.connected || !!data;
    if (!data) return;
    const st = data.status && !data.status.error ? data.status : null;
    replaceChildren(statusEl, st
      ? el('div', { class: 'mil ' + (st.mil ? 'on' : 'off') },
        el('span', { class: 'mil-icon' }, icon(st.mil ? 'alert' : 'check', { size: 26 })),
        el('div', {},
          el('strong', { text: st.mil ? 'Luz de injeção ACESA' : 'Luz de injeção apagada' }),
          el('div', { class: 'muted small', text: `${st.dtcCount ?? 0} código(s) confirmado(s) segundo a central · lido em ${fmtDateTime(data.when)}` })))
      : el('p', { class: 'muted', text: 'A central não informou o estado da luz de injeção.' }));

    clear(listsEl);
    for (const k of KINDS) {
      const r = data[k.key];
      const codes = r?.codes || [];
      const err = r?.error;
      const body = codes.length
        ? el('ul', { class: 'dtc-list' }, codes.map(renderCode))
        : el('p', { class: 'muted', text: err && err.code !== 'NO_DATA' ? (err.message || 'Não foi possível ler.') : (k.key === 'permanent' && err ? 'Nenhum (ou a central não suporta este tipo).' : 'Nenhum código.') });
      listsEl.append(card({ title: `${k.title} (${codes.length})`, subtitle: k.sub }, body));
    }

    const ff = data.freeze && !data.freeze.error ? data.freeze : null;
    const ffValues = ff?.values instanceof Map ? [...ff.values.entries()] : [];
    ffCard.hidden = !(ff && (ff.dtc || ffValues.length));
    if (!ffCard.hidden) {
      replaceChildren(ffBody,
        ff.dtc ? el('p', {}, 'Registrado pelo código ', el('strong', { text: ff.dtc }), '.') : null,
        el('div', { class: 'table-wrap' }, el('table', { class: 'stats' },
          el('tbody', {}, ffValues.filter(([pid]) => PIDS[pid] && pid !== 0x02).map(([pid, r]) => el('tr', {},
            el('td', { text: PIDS[pid].name }),
            el('td', { class: 'num', text: `${formatValue(pid, r?.value ?? null)} ${PIDS[pid].unit || ''}`.trim() })))))));
    }

    const mons = st?.monitors || [];
    const available = mons.filter((m) => m.available);
    monCard.hidden = !available.length;
    if (available.length) {
      const done = available.filter((m) => m.complete).length;
      replaceChildren(monBody,
        el('p', { class: 'small', text: `${done} de ${available.length} prontos${st.ignition === 'compression' ? ' (motor diesel)' : ''}.` }),
        el('ul', { class: 'monitors' }, available.map((m) => el('li', {},
          el('span', { text: m.name }),
          m.complete ? badge('Pronto', 'ok') : badge('Incompleto', 'warn')))));
    }
    copyBtn.disabled = false;
  }

  function reportText() {
    if (!data) return '';
    const lines = ['OBD Livre — relatório de falhas', `Data: ${fmtDateTime(data.when)}`];
    const vi = app.vehicleInfo || {};
    if (vi.vin) lines.push(`Chassi (VIN): ${vi.vin}`);
    if (vi.ecuName) lines.push(`Central: ${vi.ecuName}`);
    if (app.initResult?.protocol?.name) lines.push(`Protocolo: ${app.initResult.protocol.name}`);
    const st = data.status && !data.status.error ? data.status : null;
    if (st) lines.push(`Luz de injeção: ${st.mil ? 'ACESA' : 'apagada'} (${st.dtcCount ?? 0} confirmados)`);
    for (const k of KINDS) {
      const codes = data[k.key]?.codes || [];
      lines.push('', `${k.title}: ${codes.length ? '' : 'nenhum'}`);
      for (const c of codes) {
        let d = {};
        try { d = describeDtc(c.code) || {}; } catch { d = {}; }
        lines.push(`  ${c.code} — ${(typeof c.description === 'string' && c.description) || d.description || ''}${c.ecu ? ` (central ${ecuLabel(c.ecu)})` : ''}`);
      }
    }
    const ff = data.freeze && !data.freeze.error ? data.freeze : null;
    if (ff?.values instanceof Map && ff.values.size) {
      lines.push('', `Quadro congelado${ff.dtc ? ` (${ff.dtc})` : ''}:`);
      for (const [pid, r] of ff.values) {
        if (!PIDS[pid] || pid === 0x02) continue;
        lines.push(`  ${PIDS[pid].name}: ${formatValue(pid, r?.value ?? null)} ${PIDS[pid].unit || ''}`.trimEnd());
      }
    }
    const mons = (st?.monitors || []).filter((m) => m.available);
    if (mons.length) {
      lines.push('', 'Monitores de prontidão:');
      for (const m of mons) lines.push(`  ${m.name}: ${m.complete ? 'pronto' : 'incompleto'}`);
    }
    return lines.join('\n');
  }

  async function clearCodes() {
    if (!app.connected) { toast('Conecte ao carro primeiro.'); return; }
    const ok = await confirmDialog({
      title: 'Apagar os códigos de falha?',
      message: el('div', {},
        el('p', { text: 'Isso apaga os códigos confirmados e pendentes e o quadro congelado, e zera os monitores de prontidão.' }),
        el('ul', { class: 'checklist' },
          el('li', { text: 'A luz de injeção apaga, mas volta se o defeito continuar.' }),
          el('li', { text: 'O contador de km do carro desde a última limpeza volta a zero: se você está medindo o consumo deste tanque, o km/L dele pode ser perdido.' }),
          el('li', { text: 'Os monitores levam alguns dias de uso para ficarem prontos de novo: não apague antes de uma inspeção veicular.' }),
          el('li', { text: 'Anote ou copie o relatório antes: o quadro congelado será perdido.' }),
          el('li', { text: 'Faça com a ignição ligada e o motor desligado (algumas centrais recusam com o motor funcionando).' }))),
      confirmText: 'Apagar códigos',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    let res;
    try {
      res = await app.withPollerPaused(() => app.obd.clearDtcs());
    } catch (err) {
      res = { ok: false, error: { message: err?.message || String(err) } };
    } finally {
      setBusy(false);
    }
    if (res?.ok) {
      toast('Códigos apagados.', { type: 'ok' });
      read();
    } else if (res?.partial) {
      // Some modules cleared and others refused: show which, and re-read what is left.
      toast(res.error?.message || 'Só parte das centrais apagou os códigos.', { type: 'warn', ms: 10000 });
      read();
    } else {
      toast(res?.error?.message || 'A central não aceitou o pedido.', { type: 'error', ms: 8000 });
    }
  }

  readBtn.addEventListener('click', read);
  clearBtn.addEventListener('click', clearCodes);
  copyBtn.addEventListener('click', async () => {
    const ok = await copyText(reportText());
    toast(ok ? 'Relatório copiado.' : 'Não foi possível copiar.', { type: ok ? 'ok' : 'warn' });
  });
  app.on('status', () => { setBusy(busy); render(); offline.hidden = app.connected || !!data; });

  setBusy(false);
  return {
    element,
    onShow() {
      offline.hidden = app.connected || !!data;
      setBusy(busy);
      if (app.connected && !data) read();
    },
  };
}
