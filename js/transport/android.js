// Native Android transport. Inside the OBD Livre APK the Java side exposes
// window.AndroidBluetooth (Bluetooth Classic SPP) and sends events back through
// window.__obdNative(type, payload): "open" {ok, code, message, name}, "data" "<text>",
// "close" {message}, "permission" {granted}. Implements the Transport contract (ARCHITECTURE 4.1),
// so the ELM327 driver works unchanged on top of it.
import { TransportError, ERROR_CODES } from './util.js';

const LAST_DEVICE_KEY = 'obd-livre:last-device';

/** Names cheap ELM327 adapters usually advertise (used to highlight and sort the list). */
export const OBD_NAME = /OBD|ELM|V-?LINK|VGATE|ICAR|KONNWEI|VEEPEAK|CHX|ODB/i;

const MESSAGES = {
  NOT_SUPPORTED: 'Este aparelho não tem Bluetooth.',
  PERMISSION_DENIED: 'O app não tem permissão para usar o Bluetooth. Toque em Conectar de novo e permita "Dispositivos próximos" (ou libere nas configurações do app).',
  BLUETOOTH_OFF: 'O Bluetooth do celular está desligado. Ligue o Bluetooth e tente de novo.',
  NO_DEVICE: 'Adaptador não encontrado. Confira se ele está pareado nas configurações de Bluetooth.',
  CONNECT_FAILED: 'Não foi possível conectar ao adaptador. Confira se ele está na tomada OBD (luz acesa), perto do celular e se nenhum outro app (Car Scanner, Torque…) está conectado nele.',
};

function bridge() {
  return typeof window !== 'undefined' ? window.AndroidBluetooth : undefined;
}

/** True when running inside the OBD Livre Android app (native Bluetooth available). */
export function isAndroidApp() {
  const b = bridge();
  return !!(b && typeof b.connect === 'function');
}

const handlers = new Map();

function ensureHub() {
  if (typeof window === 'undefined') return;
  if (window.__obdNative && window.__obdNative.__obdHub) return;
  const hub = (type, payload) => {
    const set = handlers.get(type);
    if (!set) return;
    for (const h of [...set]) {
      try { h(payload); } catch (err) { console.error(err); }
    }
  };
  hub.__obdHub = true;
  window.__obdNative = hub;
}

function on(type, handler) {
  ensureHub();
  let set = handlers.get(type);
  if (!set) { set = new Set(); handlers.set(type, set); }
  set.add(handler);
  return () => set.delete(handler);
}

function parse(json, fallback) {
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' ? v : fallback;
  } catch {
    return fallback;
  }
}

/** { supported, enabled, permission, connected, sdk } */
export function bluetoothStatus() {
  const b = bridge();
  if (!b) return { supported: false, enabled: false, permission: false, connected: false };
  return parse(b.status(), { supported: false, enabled: false, permission: false, connected: false });
}

/** Asks for BLUETOOTH_CONNECT (Android 12+) when needed. Resolves true when granted. */
export function ensurePermission({ timeoutMs = 120000 } = {}) {
  const b = bridge();
  if (!b) return Promise.resolve(false);
  if (bluetoothStatus().permission) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer = null;
    const off = on('permission', (p) => {
      clearTimeout(timer);
      off();
      resolve(!!p?.granted);
    });
    timer = setTimeout(() => { off(); resolve(false); }, timeoutMs);
    b.requestPermission();
  });
}

/**
 * Paired (bonded) devices, likely OBD adapters first.
 * @returns {{ ok: boolean, error: string|null, message: string|null, devices: Array<{ name, address, type, likelyObd }> }}
 */
export function listPairedDevices() {
  const b = bridge();
  if (!b) return { ok: false, error: 'NOT_SUPPORTED', message: MESSAGES.NOT_SUPPORTED, devices: [] };
  const r = parse(b.pairedDevices(), { ok: false, error: 'UNKNOWN' });
  const devices = (Array.isArray(r.devices) ? r.devices : [])
    .map((d) => ({
      name: String(d?.name || ''),
      address: String(d?.address || ''),
      type: Number(d?.type) || 0,
      likelyObd: OBD_NAME.test(String(d?.name || '')),
    }))
    .filter((d) => d.address && d.type !== 2) // type 2 = BLE only: no SPP
    .sort((a, b2) => (Number(b2.likelyObd) - Number(a.likelyObd)) || a.name.localeCompare(b2.name, 'pt-BR'));
  const error = r.ok ? null : String(r.error || 'UNKNOWN');
  return { ok: !!r.ok, error, message: error ? (MESSAGES[error] || 'Não foi possível listar os dispositivos Bluetooth.') : null, devices };
}

export function openBluetoothSettings() {
  try { bridge()?.openSettings?.(); } catch { /* ignore */ }
}

export function openAppSettings() {
  try { window.AndroidApp?.openAppSettings?.(); } catch { /* ignore */ }
}

export function rememberDevice(device) {
  try { localStorage.setItem(LAST_DEVICE_KEY, JSON.stringify({ name: device.name || '', address: device.address })); } catch { /* ignore */ }
}

/** Last adapter used ({ name, address }) or null. */
export function lastDevice() {
  try {
    const d = JSON.parse(localStorage.getItem(LAST_DEVICE_KEY) || 'null');
    return d && typeof d.address === 'string' && d.address ? d : null;
  } catch {
    return null;
  }
}

/** pt-BR message for a failed "open" event. */
export function connectErrorMessage(payload) {
  const code = payload?.code || 'CONNECT_FAILED';
  return MESSAGES[code] || MESSAGES.CONNECT_FAILED;
}

/**
 * Transport over the native Bluetooth link to one paired adapter.
 * @param {{ name?: string, address: string }} device
 * @param {{ connectTimeoutMs?: number }} [options]
 */
export function createAndroidTransport(device, { connectTimeoutMs = 45000 } = {}) {
  let receiver = null;
  let closeHandler = null;
  let open = false;
  let closed = false;
  const offs = [];
  const detach = () => { for (const off of offs.splice(0)) off(); };

  function fireClose(err) {
    if (closed) return;
    closed = true;
    open = false;
    detach();
    try { closeHandler?.(err); } catch (e) { console.error(e); }
  }

  return {
    kind: 'native',
    label: device?.name ? `${device.name} (Bluetooth)` : 'Adaptador Bluetooth',
    device,
    get isOpen() { return open; },

    async open() {
      const b = bridge();
      if (!b) throw new TransportError(MESSAGES.NOT_SUPPORTED, { code: ERROR_CODES.NOT_SUPPORTED });
      if (open) return;
      if (!device?.address) throw new TransportError(MESSAGES.NO_DEVICE, { code: ERROR_CODES.NO_DEVICE });
      if (!(await ensurePermission())) {
        throw new TransportError(MESSAGES.PERMISSION_DENIED, { code: ERROR_CODES.PERMISSION_DENIED });
      }
      closed = false;
      offs.push(on('data', (chunk) => {
        if (open && typeof chunk === 'string' && chunk) receiver?.(chunk);
      }));
      offs.push(on('close', (p) => {
        if (open) fireClose(new TransportError(p?.message || 'A conexão Bluetooth com o adaptador caiu.', { code: ERROR_CODES.DISCONNECTED }));
      }));
      try {
        await new Promise((resolve, reject) => {
          let offOpen = null;
          const timer = setTimeout(() => {
            offOpen?.();
            try { b.disconnect(); } catch { /* ignore */ }
            reject(new TransportError('O adaptador não respondeu ao pedido de conexão Bluetooth. Confira se ele está na tomada OBD (luz acesa) e perto do celular.', { code: ERROR_CODES.TIMEOUT }));
          }, connectTimeoutMs);
          offOpen = on('open', (p) => {
            clearTimeout(timer);
            offOpen();
            if (p?.ok) resolve();
            else {
              const err = new TransportError(connectErrorMessage(p), { code: ERROR_CODES[p?.code] || ERROR_CODES.CONNECT_FAILED });
              err.detail = p?.message || '';
              reject(err);
            }
          });
          b.connect(String(device.address));
        });
      } catch (err) {
        detach();
        throw err;
      }
      open = true;
      rememberDevice(device);
    },

    async write(text) {
      if (!open) throw new TransportError('A conexão com o adaptador está fechada.', { code: ERROR_CODES.DISCONNECTED });
      bridge().write(String(text));
    },

    async close() {
      if (closed) return;
      if (open) {
        try { bridge()?.disconnect(); } catch { /* ignore */ }
      }
      fireClose();
    },

    onData(fn) { receiver = typeof fn === 'function' ? fn : null; },
    onClose(fn) { closeHandler = typeof fn === 'function' ? fn : null; },
  };
}
