// "Terminal": raw AT/OBD commands for advanced users. Live polling is paused while it is open.
import { el, icon, card, toast, copyText, confirmDialog } from './dom.js';

const QUICK = ['ATI', 'AT@1', 'ATRV', 'ATDP', 'ATDPN', '0100', '010C', '010D', '0105', '03', '07', '0902', 'ATZ'];
// Commands that change adapter state the driver relies on → re-initialise when leaving.
const STATEFUL = /^AT\s*(Z|WS|D(?!P)|E[01]|L[01]|S[01]|H[01]|SP|TP|SH|CAF|CRA|AT|ST|CEA|FC|PB)/i;
// Commands that can make the adapter unreachable or rewrite its memory.
const DANGEROUS = /^(AT\s*(LP|BRD|BRT|PP|SD|@3|CV|MA|MR|MT|IFR|SS)|ST\s*(SBR|BR|SAPR))/i;

export function createTerminalView(app) {
  const element = el('section', { class: 'view view-terminal', hidden: true });
  const out = el('pre', { class: 'term-out', 'aria-live': 'polite', tabindex: '0' });
  const input = el('input', {
    class: 'input mono', placeholder: 'Comando (ex.: ATI, 010C, 03)', autocapitalize: 'characters',
    autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'send', 'aria-label': 'Comando',
  });
  const sendBtn = el('button', { class: 'btn primary', type: 'button' }, 'Enviar');
  const clearBtn = el('button', { class: 'btn ghost small', type: 'button' }, icon('trash'), 'Limpar');
  const copyBtn = el('button', { class: 'btn ghost small', type: 'button' }, icon('copy'), 'Copiar');
  const quick = el('div', { class: 'chips' }, QUICK.map((cmd) => el('button', { class: 'chip toggle mono', type: 'button', on: { click: () => send(cmd) } }, cmd)));
  const offline = el('div', { class: 'notice info' }, icon('plug'), el('div', { text: 'Conecte o adaptador na aba Início para usar o terminal.' }));

  element.append(card({
    title: 'Terminal',
    subtitle: 'Envia comandos direto ao adaptador. A leitura ao vivo fica pausada enquanto esta tela está aberta.',
    actions: [copyBtn, clearBtn],
  }, offline, out, el('form', { class: 'term-form', on: { submit: (e) => { e.preventDefault(); send(input.value); } } }, input, sendBtn), quick,
  el('p', { class: 'hint', text: 'Comandos que mudam a configuração (ATZ, ATH, ATS, ATE, ATSP, ATSH…) fazem o app reconfigurar o adaptador quando você sair desta tela.' })));

  const history = [];
  let histPos = -1;
  let dirty = false;
  let busy = false;

  function append(text, cls = '') {
    const line = el('span', { class: `term-line ${cls}`.trim() }, text + '\n');
    out.append(line);
    while (out.childNodes.length > 600) out.firstChild.remove();
    out.scrollTop = out.scrollHeight;
  }

  async function send(raw) {
    const cmd = String(raw || '').trim().toUpperCase();
    if (!cmd || busy) return;
    if (!app.linkOpen) { toast('Conecte o adaptador primeiro.'); return; }
    if (DANGEROUS.test(cmd.replace(/\s+/g, ''))) {
      const ok = await confirmDialog({
        title: 'Comando arriscado',
        message: `"${cmd}" pode mudar a configuração permanente do adaptador ou deixá-lo inacessível até ser desligado da tomada. Enviar mesmo assim?`,
        confirmText: 'Enviar', danger: true,
      });
      if (!ok) return;
    }
    if (STATEFUL.test(cmd.replace(/\s+/g, ''))) dirty = true;
    history.unshift(cmd);
    if (history.length > 50) history.pop();
    histPos = -1;
    input.value = '';
    busy = true;
    sendBtn.disabled = true;
    append(`> ${cmd}`, 'tx');
    try {
      const r = await app.elm.send(cmd, { timeoutMs: 15000 });
      const lines = r.lines?.length ? r.lines : [];
      for (const l of lines) append(l, 'rx');
      if (r.error && !lines.length) append(`(${r.error.code}) ${r.error.message}`, 'err');
      else if (r.error) append(`(${r.error.code}) ${r.error.message}`, 'err');
      append(`  ${r.ms ?? '?'} ms`, 'meta');
    } catch (err) {
      append(`Erro: ${err?.message || err}`, 'err');
    } finally {
      busy = false;
      sendBtn.disabled = false;
      input.focus();
    }
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && history.length) {
      histPos = Math.min(history.length - 1, histPos + 1);
      input.value = history[histPos];
      e.preventDefault();
    } else if (e.key === 'ArrowDown') {
      histPos = Math.max(-1, histPos - 1);
      input.value = histPos >= 0 ? history[histPos] : '';
      e.preventDefault();
    }
  });
  sendBtn.addEventListener('click', () => send(input.value));
  clearBtn.addEventListener('click', () => { out.textContent = ''; });
  copyBtn.addEventListener('click', async () => {
    const ok = await copyText(out.textContent);
    toast(ok ? 'Copiado.' : 'Não foi possível copiar.', { type: ok ? 'ok' : 'warn' });
  });

  function renderState() {
    offline.hidden = app.linkOpen;
    input.disabled = !app.linkOpen;
    sendBtn.disabled = !app.linkOpen || busy;
  }
  app.on('status', renderState);

  return {
    element,
    onShow() {
      renderState();
      app.pausePolling('terminal');
      if (!out.textContent) append('Pronto. Digite um comando ou toque em um dos atalhos.', 'meta');
    },
    onHide() {
      app.resumePolling('terminal');
      if (dirty && app.linkOpen) {
        dirty = false;
        toast('Reconfigurando o adaptador…');
        app.runInit();
      }
    },
  };
}
