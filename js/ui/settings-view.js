// "Ajustes": connection tuning, the server (OBD Livre API), display, install/update, about.
import { el, icon, card, toast, select, toggle, field, fmtNum, replaceChildren } from './dom.js';
import { PROTOCOL_NAMES } from '../elm/parse.js';
import { DEFAULT_DASHBOARD } from '../obd/pids.js';
import { createIntegrationCard } from './integration-card.js';

const BAUDS = [9600, 38400, 57600, 115200, 230400, 500000];

export function createSettingsView(app) {
  const element = el('section', { class: 'view view-settings', hidden: true });
  const integration = createIntegrationCard(app);
  const connBody = el('div');
  const appBody = el('div');

  function build() {
    const c = app.settings.connection;
    const protoOptions = [{ value: '0', label: 'Automático (recomendado)' }]
      .concat(['6', '7', '8', '9', '1', '2', '3', '4', '5'].map((p) => ({ value: p, label: PROTOCOL_NAMES?.[p] || `Protocolo ${p}` })));
    const reapply = el('button', {
      class: 'btn', type: 'button', hidden: !app.linkOpen, disabled: app.status === 'connecting',
      on: { click: () => { if (app.status === 'connecting') return; app.runInit(); toast('Reconfigurando o adaptador…'); } },
    }, icon('refresh'), 'Aplicar agora');
    const forget = el('button', {
      class: 'btn ghost', type: 'button', hidden: !c.lastProtocol,
      on: { click: () => { app.saveSettings({ connection: { lastProtocol: null } }); toast('Protocolo salvo esquecido.'); build(); } },
    }, 'Esquecer protocolo salvo');

    replaceChildren(connBody,
      el('div', { class: 'grid-2' },
        field('Protocolo', select(protoOptions, c.protocol || '0', (v) => app.saveSettings({ connection: { protocol: v } })),
          c.lastProtocol ? `Último protocolo encontrado: ${PROTOCOL_NAMES?.[c.lastProtocol] || c.lastProtocol} (usado para conectar mais rápido).` : 'O app procura sozinho na primeira conexão.'),
        field('Velocidade da porta (baud)', select(BAUDS.map((b) => ({ value: String(b), label: fmtNum(b, 0) })), String(c.baudRate || 38400),
          (v) => app.saveSettings({ connection: { baudRate: Number(v) } })),
        'Só importa para adaptadores USB. No Bluetooth qualquer valor funciona.')),
      toggle('Vários sensores por pedido', c.multiPid !== false, (v) => app.saveSettings({ connection: { multiPid: v } }),
        'Em carros CAN, pede até 6 sensores numa só mensagem (é a "otimização" que outros apps cobram).').element,
      toggle('Falar direto com a central do motor', c.physical !== false, (v) => app.saveSettings({ connection: { physical: v } }),
        'Em CAN 11 bit, envia os pedidos só para a central do motor em vez de para todas.').element,
      toggle('Resposta imediata', c.responseCount !== false, (v) => app.saveSettings({ connection: { responseCount: v } }),
        'Avisa ao adaptador quantas respostas esperar, para não aguardar outras centrais.').element,
      toggle('Cabeçalhos CAN', c.headers !== false, (v) => app.saveSettings({ connection: { headers: v } }),
        'Identifica qual central respondeu. Desligue só se o adaptador se comportar mal.').element,
      el('div', { class: 'btn-row wrap' }, reapply, forget));

    const ui = app.settings.ui || {};
    const installBtn = el('button', {
      class: 'btn primary', type: 'button', hidden: !app.installPrompt,
      on: {
        click: async () => {
          try { await app.installPrompt?.(); } catch { /* user dismissed */ }
        },
      },
    }, icon('install'), 'Instalar o app');
    const updateBtn = el('button', { class: 'btn', type: 'button', hidden: !app.updateReady, on: { click: () => app.applyUpdate() } }, icon('refresh'), 'Atualizar para a nova versão');
    replaceChildren(appBody,
      toggle('Manter a tela ligada', ui.keepScreenOn !== false, (v) => { app.saveSettings({ ui: { keepScreenOn: v } }); app.updateWakeLock(); },
        'Enquanto conectado ao carro. Com a tela apagada o Android pode pausar a leitura.').element,
      el('div', { class: 'btn-row wrap' },
        el('button', {
          class: 'btn ghost', type: 'button',
          on: { click: () => { app.saveSettings({ dashboard: { pids: [...DEFAULT_DASHBOARD] } }); app.updatePollSet(); toast('Painel restaurado.'); } },
        }, 'Restaurar painel padrão'),
        installBtn, updateBtn),
      el('p', { class: 'hint', text: window.AndroidApp?.version
        ? `App Android ${window.AndroidApp.version()} · telas ${app.version}.`
        : `Versão ${app.version}.` }));
  }

  element.append(
    card({ title: 'Conexão', subtitle: 'Padrões que funcionam na maioria dos carros. Mudanças valem na próxima conexão (ou toque em "Aplicar agora").' }, connBody),
    integration.element,
    card({ title: 'App' }, appBody),
    card({ title: 'Sobre o OBD Livre' },
      el('ul', { class: 'checklist' },
        el('li', { text: 'Sem anúncios, sem cadastro e sem rastreamento.' }),
        el('li', { text: 'O celular não guarda as leituras: elas vão ao vivo só para o seu próprio servidor (OBD Livre API), configurado acima.' }),
        el('li', { text: 'Funciona com adaptadores ELM327 (inclusive clones baratos) por Bluetooth, Bluetooth LE ou USB.' }),
        el('li', { text: 'Use com segurança: não mexa no celular dirigindo; deixe-o num suporte ou peça para alguém acompanhar.' })),
      el('p', { class: 'hint', text: 'As descrições de códigos de falha são as genéricas do padrão SAE/ISO. Códigos específicos de montadora (P1xxx etc.) podem ter outro significado no seu carro.' })),
  );

  app.on('install-available', () => { if (!element.hidden) build(); });
  app.on('update-ready', () => { if (!element.hidden) build(); });
  app.on('status', () => { if (!element.hidden) build(); });

  return { element, onShow() { build(); integration.refresh(); } };
}
