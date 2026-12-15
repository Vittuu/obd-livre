// Native Android transport. Inside the OBD Livre APK the Java side exposes
// window.AndroidBluetooth (Bluetooth Classic SPP) and sends events back through
// window.__obdNative(type, payload): "open" {session, ok, code, message, name},
// "data" {s: session, d: "<text>"}, "close" {session, message}, "permission" {granted},
// "notifications" {granted}, "app-state" {visible}, "background-state" {running}.
// AndroidBluetooth.connect(address) returns the session number of the new link; events of other
// sessions (a connection given up or replaced) are ignored. Payloads without a session (a bare
// string for "data") are still accepted. Implements the Transport contract (ARCHITECTURE 4.1),
// so the ELM327 driver works unchanged on top of it.
import { TransportError, ERROR_CODES } from './util.js';

const LAST_DEVICE_KEY = 'obd-livre:last-device';

/** Names cheap ELM327 adapters usually advertise (used to highlight and sort the list). */
export const OBD_NAME = /OBD|ELM|V-?LINK|VGATE|ICAR|KONNWEI|VEEPEAK|CHX|ODB/i;

/** pt-BR messages for the error codes of the Java bridge. */
const MESSAGES = {
  NOT_SUPPORTED: 'Este aparelho não tem Bluetooth.',
  PERMISSION_DENIED: 'O app não tem permissão para usar o Bluetooth. Toque em Conectar de novo e permita "Dispositivos próximos" (ou libere nas configurações do app).',
  BLUETOOTH_OFF: 'O Bluetooth do celular está desligado. Ligue o Bluetooth e tente de novo.',
  NO_DEVICE: 'Adaptador não encontrado. Confira se ele está pareado nas configurações de Bluetooth.',
  CONNECT_FAILED: 'Não foi possível conectar ao adaptador. Confira se ele está na tomada OBD (luz acesa), perto do celular e se nenhum outro app (Car Scanner, Torque…) está conectado nele.',
};

const CONNECT_TIMEOUT_MESSAGE = 'O adaptador não respondeu ao pedido de conexão Bluetooth. Confira se ele está na tomada OBD (luz acesa) e perto do celular.';
const LINK_LOST_MESSAGE = 'A conexão Bluetooth com o adaptador caiu.';
const CLOSED_MESSAGE = 'A conexão com o adaptador está fechada.';

/** open() cancelled by close() (same code and text as the other transports). */
function abortedError() {
  return new TransportError('A conexão foi cancelada.', { code: ERROR_CODES.ABORTED });
}

/** Own (not inherited) key of a plain lookup table: codes come from outside. */
function hasKey(table, key) {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);
}

/**
 * Native session number carried by an event payload, or null (legacy payloads have none).
 * @param {unknown} payload
 * @param {'session'|'s'} [key] 's' for "data" events
 * @returns {number|null}
 */
function sessionOf(payload, key = 'session') {
  const s = payload && typeof payload === 'object' ? /** @type {any} */ (payload)[key] : undefined;
  return Number.isInteger(s) ? s : null;
}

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

/** Current BLUETOOTH_CONNECT state; false when the bridge cannot tell. */
function hasPermissionNow() {
  try {
    return !!bluetoothStatus().permission;
  } catch {
    return false;
  }
}

/** @type {Map<string, Promise<boolean>>} the system request in flight, per permission */
const permissionRequests = new Map();

/**
 * Runs one system permission request at a time per permission, shared by concurrent callers
 * (Android answers an overlapping request at once with an empty result). Resolves with the state
 * after the answer and never rejects; `timeoutMs` of the call that started it applies.
 * @param {string} key
 * @param {{ event: string, isGranted: () => boolean, ask: () => void, timeoutMs: number }} options
 *   `event`: the native event carrying {granted}
 * @returns {Promise<boolean>}
 */
function requestPermissionOnce(key, { event, isGranted, ask, timeoutMs }) {
  if (isGranted()) return Promise.resolve(true);
  const inFlight = permissionRequests.get(key);
  if (inFlight) return inFlight;
  /** @type {(granted: boolean) => void} */
  let settle = () => {};
  const request = new Promise((resolve) => { settle = resolve; });
  permissionRequests.set(key, request);
  let timer = null;
  let off = null;
  const finish = (granted) => {
    clearTimeout(timer);
    off?.();
    if (permissionRequests.get(key) === request) permissionRequests.delete(key);
    // An interrupted request may be reported as "not granted": the current state decides too.
    settle(granted || isGranted());
  };
  off = on(event, (p) => finish(!!p?.granted));
  timer = setTimeout(() => finish(false), timeoutMs);
  try {
    ask();
  } catch {
    finish(false);
  }
  return request;
}

/**
 * Asks for BLUETOOTH_CONNECT (Android 12+) when needed. Resolves true when granted, never rejects.
 * Concurrent calls share one system request (Android answers an overlapping request at once with
 * an empty result); `timeoutMs` of the call that started it applies.
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<boolean>}
 */
export function ensurePermission({ timeoutMs = 120000 } = {}) {
  const b = bridge();
  if (!b) return Promise.resolve(false);
  return requestPermissionOnce('bluetooth', {
    event: 'permission', isGranted: hasPermissionNow, ask: () => b.requestPermission(), timeoutMs,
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

/** pt-BR messages for the background recording bridge (window.AndroidBackground). */
const BACKGROUND_MESSAGES = {
  UNSUPPORTED: 'Esta versão do app não continua lendo o carro com a tela apagada.',
  SERVICE_DENIED: 'O Android não deixou o app seguir lendo o carro e enviando para o servidor com a tela apagada.',
};

function backgroundBridge() {
  const b = typeof window !== 'undefined' ? window.AndroidBackground : undefined;
  return b && typeof b.start === 'function' ? b : undefined;
}

/**
 * State of the native background recording.
 * `notifications`: the "Enviando para o servidor" notification can be shown (Android 13+: the permission).
 * @returns {{ supported: boolean, running: boolean, notifications: boolean, sdk?: number }}
 */
export function backgroundStatus() {
  const b = backgroundBridge();
  if (!b) return { supported: false, running: false, notifications: false };
  const s = parse(b.status(), { supported: false, running: false, notifications: false });
  return {
    supported: !!s.supported,
    running: !!s.running,
    notifications: !!s.notifications,
    sdk: Number(s.sdk) || undefined,
  };
}

/**
 * Keeps reading with the screen off: a foreground service with a partial wake lock, and a page
 * that goes on counting as visible to the WebView engine (which would otherwise throttle the
 * reading loop to one cycle a minute). Never throws.
 *
 * `ok` means Android accepted the start, not that the service is up: the promotion to the
 * foreground happens later and can still fail. Wait for confirmBackgroundRecording() before
 * telling the user the phone can be put away.
 * @returns {{ ok: boolean, code: string|null, message: string|null }}
 */
export function startBackgroundRecording() {
  const b = backgroundBridge();
  if (!b) return { ok: false, code: 'UNSUPPORTED', message: BACKGROUND_MESSAGES.UNSUPPORTED };
  let r;
  try {
    r = parse(b.start(), { ok: false, code: 'SERVICE_DENIED' });
  } catch (err) {
    return { ok: false, code: 'SERVICE_DENIED', message: String(err?.message || err) };
  }
  if (r.ok) return { ok: true, code: null, message: null };
  const code = hasKey(BACKGROUND_MESSAGES, r.code) ? r.code : 'SERVICE_DENIED';
  return { ok: false, code, message: BACKGROUND_MESSAGES[code] };
}

/** Gives up the background recording (no-op when it was never started). */
export function stopBackgroundRecording() {
  try { backgroundBridge()?.stop(); } catch { /* ignore */ }
}

/**
 * Asks for POST_NOTIFICATIONS (Android 13+) when needed, so the drive being recorded can say so
 * in the notification shade. Resolves true when allowed, never rejects; concurrent calls share one
 * system request. Denied, the recording still works: only the notification is left out.
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<boolean>}
 */
export function ensureNotificationPermission({ timeoutMs = 120000 } = {}) {
  const b = backgroundBridge();
  if (!b) return Promise.resolve(false);
  return requestPermissionOnce('notifications', {
    event: 'notifications',
    isGranted: () => backgroundStatus().notifications,
    ask: () => b.requestNotifications(),
    timeoutMs,
  });
}

/**
 * The real state of the native background recording, as the Java side reports it
 * ("background-state"): the service went up (or came down) for real. Android accepts the start
 * before startForeground() runs, and that can still fail — and the system can stop the service
 * later in the drive —, so what start() answered is a request, and this is the state.
 * @param {(running: boolean) => void} handler
 * @returns {() => void} unsubscribe
 */
export function onBackgroundState(handler) {
  return on('background-state', (p) => handler(p?.running === true));
}

/**
 * Waits for the service asked for by startBackgroundRecording() to really reach the foreground.
 * Resolves true as soon as it does, false when it has not by `timeoutMs` (the state is asked for
 * one last time then, so an app whose Java side never reports it still answers). Never rejects.
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<boolean>}
 */
export function confirmBackgroundRecording({ timeoutMs = 4000 } = {}) {
  if (!backgroundBridge()) return Promise.resolve(false);
  if (backgroundStatus().running) return Promise.resolve(true);
  return new Promise((resolve) => {
    let off = null;
    let timer = null;
    let done = false;
    const finish = (running) => {
      if (done) return;
      done = true;
      if (timer != null) clearTimeout(timer);
      off?.();
      resolve(running);
    };
    off = onBackgroundState((running) => { if (running) finish(true); });
    timer = setTimeout(() => finish(backgroundStatus().running), timeoutMs);
  });
}

/**
 * The app going to the background and coming back, as the Java side reports it ("app-state").
 * While a drive is recorded with the screen off the page keeps counting as visible, so its own
 * visibilitychange never fires and this is the only cue left.
 * @param {(visible: boolean) => void} handler
 * @returns {() => void} unsubscribe
 */
export function onAppVisibility(handler) {
  return on('app-state', (p) => handler(p?.visible !== false));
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

let httpSeq = 0;

/**
 * HTTP through the Android app (window.AndroidNet): reaches http:// servers on the local network,
 * which the WebView would block as mixed content. Never rejects.
 * @returns {Promise<{ status: number, body: string, error: string|null }>}
 */
export function nativeHttp(method, url, headers = {}, body, timeoutMs = 15000) {
  const net = typeof window !== 'undefined' ? window.AndroidNet : undefined;
  if (!net || typeof net.request !== 'function') return Promise.resolve({ status: 0, body: '', error: 'unsupported' });
  return new Promise((resolve) => {
    const id = `h${++httpSeq}_${Date.now()}`;
    let timer = null;
    const off = on('http', (p) => {
      if (p?.id !== id) return;
      clearTimeout(timer);
      off();
      resolve({ status: Number(p.status) || 0, body: typeof p.body === 'string' ? p.body : '', error: p.error || null });
    });
    timer = setTimeout(() => { off(); resolve({ status: 0, body: '', error: 'timeout' }); }, timeoutMs + 3000);
    try {
      net.request(id, String(method), String(url), JSON.stringify(headers || {}), body == null ? '' : String(body), Math.round(timeoutMs));
    } catch (err) {
      clearTimeout(timer);
      off();
      resolve({ status: 0, body: '', error: String(err?.message || err) });
    }
  });
}

/** pt-BR message for a failed "open" event. */
export function connectErrorMessage(payload) {
  const code = payload?.code || 'CONNECT_FAILED';
  return hasKey(MESSAGES, code) ? MESSAGES[code] : MESSAGES.CONNECT_FAILED;
}

/**
 * Transport over the native Bluetooth link to one paired adapter.
 *
 * Each open() starts a native session (the number returned by AndroidBluetooth.connect) and only
 * events of that session are accepted. close() while open() is still pending cancels it: open()
 * rejects at once with a TransportError of code ABORTED, and the native connection attempt is
 * aborted too (close() always calls AndroidBluetooth.disconnect() unless already closed).
 * @param {{ name?: string, address: string }} device
 * @param {{ connectTimeoutMs?: number }} [options]
 */
export function createAndroidTransport(device, { connectTimeoutMs = 45000 } = {}) {
  let receiver = null;
  let closeHandler = null;
  let open = false;
  let closed = false;
  /**
   * The link being opened or open: its native session, its event listeners and, while open() is
   * pending, how to cancel it. null when there is none.
   * @type {null | { session: number|null, aborted: boolean, offs: Array<() => void>,
   *   cancel: (() => void)|null, abort: (() => void)|null, promise: Promise<void>|null }}
   */
  let link = null;

  /** True for events of the link's native session (legacy payloads without one are accepted). */
  const isOwn = (l, session) => session === null || l.session === null || session === l.session;
  const release = (l) => { for (const off of l.offs.splice(0)) off(); };

  function fireClose(err) {
    if (closed) return;
    closed = true;
    open = false;
    const l = link;
    link = null;
    if (l) release(l);
    try { closeHandler?.(err); } catch (e) { console.error(e); }
  }

  /** Starts the native connection and waits for the "open" event of its session. */
  function connectNative(b, l) {
    return new Promise((resolve, reject) => {
      let timer = null;
      let offOpen = null;
      const stop = () => {
        clearTimeout(timer);
        offOpen?.();
        l.cancel = null;
      };
      l.cancel = () => {
        stop();
        reject(abortedError());
      };
      offOpen = on('open', (p) => {
        if (!isOwn(l, sessionOf(p))) return; // late answer of a connection given up before
        stop();
        if (p?.ok) {
          resolve();
          return;
        }
        const code = hasKey(ERROR_CODES, p?.code) ? ERROR_CODES[p.code] : ERROR_CODES.CONNECT_FAILED;
        const err = new TransportError(connectErrorMessage(p), { code });
        err.detail = p?.message || '';
        reject(err);
      });
      timer = setTimeout(() => {
        stop();
        try { bridge()?.disconnect(); } catch { /* ignore */ }
        reject(new TransportError(CONNECT_TIMEOUT_MESSAGE, { code: ERROR_CODES.TIMEOUT }));
      }, connectTimeoutMs);
      try {
        const session = b.connect(String(device.address));
        l.session = Number.isInteger(session) ? session : null;
      } catch (err) {
        stop();
        reject(new TransportError(MESSAGES.CONNECT_FAILED, { code: ERROR_CODES.CONNECT_FAILED, cause: err }));
      }
    });
  }

  async function runOpen(b, l) {
    const granted = await ensurePermission();
    if (l.aborted) throw abortedError();
    if (!granted) throw new TransportError(MESSAGES.PERMISSION_DENIED, { code: ERROR_CODES.PERMISSION_DENIED });
    l.offs.push(on('data', (p) => {
      if (!open || link !== l) return;
      // {s, d}; a bare string is the legacy payload (no session).
      const chunk = typeof p === 'string' ? p : (isOwn(l, sessionOf(p, 's')) ? p?.d : null);
      if (typeof chunk === 'string' && chunk) receiver?.(chunk);
    }));
    l.offs.push(on('close', (p) => {
      if (!open || link !== l || !isOwn(l, sessionOf(p))) return;
      const message = typeof p?.message === 'string' && p.message ? p.message : LINK_LOST_MESSAGE;
      fireClose(new TransportError(message, { code: ERROR_CODES.DISCONNECTED }));
    }));
    try {
      await connectNative(b, l);
    } catch (err) {
      release(l);
      throw err;
    }
    if (l.aborted) throw abortedError(); // close() ran while the "open" event was handled
    open = true;
    rememberDevice(device);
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
      if (link) return link.promise; // already opening: same outcome
      if (!device?.address) throw new TransportError(MESSAGES.NO_DEVICE, { code: ERROR_CODES.NO_DEVICE });
      closed = false;
      const l = { session: null, aborted: false, offs: [], cancel: null, abort: null, promise: null };
      link = l;
      l.promise = new Promise((resolve, reject) => {
        l.abort = () => reject(abortedError());
        runOpen(b, l).then(resolve, (err) => {
          if (link === l) link = null; // failed: the next open() starts over
          reject(err);
        });
      });
      return l.promise;
    },

    async write(text) {
      const b = bridge();
      if (!open || !b) throw new TransportError(CLOSED_MESSAGE, { code: ERROR_CODES.DISCONNECTED });
      b.write(String(text));
    },

    async close() {
      if (closed) return;
      const l = link;
      if (l && !open) {
        // close() during open(): give up at once. No timer or "open" listener is left behind,
        // a late answer of this session is ignored and open() rejects with ABORTED.
        l.aborted = true;
        l.cancel?.();
        l.abort?.();
      }
      // Always: this also aborts a native connection attempt still in progress.
      try { bridge()?.disconnect(); } catch { /* ignore */ }
      fireClose();
    },

    onData(fn) { receiver = typeof fn === 'function' ? fn : null; },
    onClose(fn) { closeHandler = typeof fn === 'function' ? fn : null; },
  };
}
