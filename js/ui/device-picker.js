// Android app: choose one of the paired Bluetooth devices (the ELM327 adapter).
import { el, icon, openModal, confirmDialog, replaceChildren } from './dom.js';
import { listPairedDevices, openBluetoothSettings, openAppSettings, lastDevice, ensurePermission, bluetoothStatus } from '../transport/android.js';

/** Resolves with { name, address } or null when cancelled. Must be called from a tap. */
export async function pickPairedDevice() {
  const granted = await ensurePermission();
  if (!granted) {
    const open = await confirmDialog({
      title: 'Permissão de Bluetooth',
      message: 'Para achar e conectar no adaptador, o app precisa da permissão "Dispositivos próximos". Se o Android não perguntou de novo, libere nas configurações do app (Permissões → Dispositivos próximos).',
      confirmText: 'Abrir configurações',
      cancelText: 'Agora não',
    });
    if (open) openAppSettings();
    return null;
  }
  return new Promise((resolve) => {
    let chosen = null;
    let modal = null;
    const body = el('div', { class: 'device-picker' });

    function render() {
      const r = listPairedDevices();
      const status = bluetoothStatus();
      if (!r.ok) {
        replaceChildren(body,
          el('p', { text: r.message || 'Não foi possível listar os dispositivos Bluetooth.' }),
          !status.enabled ? el('p', { class: 'hint', text: 'Ligue o Bluetooth e toque em "Atualizar lista".' }) : null);
        return;
      }
      if (!r.devices.length) {
        replaceChildren(body,
          el('p', { text: 'Nenhum adaptador pareado.' }),
          el('ol', { class: 'howto' },
            el('li', { text: 'Plugue o adaptador na tomada OBD (embaixo do painel) e ligue a ignição.' }),
            el('li', { text: 'Toque em "Configurações de Bluetooth", procure "OBDII" (ou parecido) e pareie. A senha costuma ser 1234 ou 0000.' }),
            el('li', { text: 'Volte aqui: a lista atualiza sozinha.' })));
        return;
      }
      const last = lastDevice();
      replaceChildren(body,
        el('ul', { class: 'device-list' }, r.devices.map((d) => el('li', {},
          el('button', {
            class: 'device' + (d.likelyObd ? ' obd' : ''), type: 'button',
            on: { click: () => { chosen = d; modal?.close('ok'); } },
          },
          icon('bluetooth'),
          el('span', { class: 'device-text' },
            el('span', { class: 'device-name', text: d.name || 'Sem nome' }),
            el('span', { class: 'device-addr', text: d.address })),
          last?.address === d.address ? el('span', { class: 'badge badge-info', text: 'último' })
            : d.likelyObd ? el('span', { class: 'badge badge-ok', text: 'OBD' }) : null)))),
        el('p', { class: 'hint', text: 'O adaptador ELM327 costuma aparecer como "OBDII", "OBD2", "V-LINK" ou "CHX". Feche outros apps de OBD antes de conectar.' }));
    }

    const refresh = () => { if (document.visibilityState === 'visible') render(); };
    document.addEventListener('visibilitychange', refresh);
    render();
    modal = openModal({
      title: 'Escolha o adaptador',
      body,
      actions: [
        { text: 'Configurações de Bluetooth', kind: 'ghost', onClick: () => { openBluetoothSettings(); return false; } },
        { text: 'Atualizar lista', kind: 'ghost', onClick: () => { render(); return false; } },
        { text: 'Cancelar', kind: 'ghost' },
      ],
      onClose: () => {
        document.removeEventListener('visibilitychange', refresh);
        resolve(chosen);
      },
    });
  });
}
