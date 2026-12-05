/**
 * @file Web Bluetooth transport for BLE ELM327 adapters (browser only, but imports cleanly in
 * Node: `navigator` is only touched inside functions).
 *
 * BLE adapters expose a "UART over GATT" service: one characteristic notifies the adapter's
 * output (RX for us) and one accepts writes (TX for us). Vendors use different UUIDs, so the
 * chooser is opened with `acceptAllDevices` + every known service in `optionalServices`, and
 * after connecting the first known service with a notify/indicate characteristic and a
 * write/writeWithoutResponse characteristic is used (preferring the vendor's documented pair).
 *
 * Writes are split into <= 20-byte chunks (ATT MTU 23 minus 3; Web Bluetooth does not expose the
 * negotiated MTU) and sent strictly one after the other, preferring writeWithoutResponse.
 *
 * Every rejection is a {@link TransportError} with a pt-BR message (see util.js).
 */

import {
  ERROR_CODES,
  TransportError,
  isTransportError,
  toTransportError,
  disconnectedError,
  notConnectedError,
  abortedError,
  errorName,
  chunkBytes,
  sanitizeDeviceName,
  describeEnvironment,
  environmentInputs,
  withTimeout,
  settleWithin,
  delay,
  createReceiver,
  safeInvoke,
} from './util.js';

/** Bluetooth SIG base UUID suffix for 16/32-bit aliases. */
const BASE_UUID_SUFFIX = '-0000-1000-8000-00805f9b34fb';

/** Maximum bytes per GATT write (default ATT MTU 23 − 3 bytes of header). */
export const BLE_CHUNK_SIZE = 20;

/**
 * GATT services used by BLE OBD-II adapters (lowercase 128-bit UUIDs, as Web Bluetooth requires).
 * Order = discovery priority.
 * @type {readonly string[]}
 */
export const KNOWN_SERVICES = Object.freeze([
  '0000fff0-0000-1000-8000-00805f9b34fb', // generic clones, OBDLink CX, Veepeak: fff1 notify / fff2 write
  '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 style: ffe1 notify + write
  '000018f0-0000-1000-8000-00805f9b34fb', // Vgate iCar Pro BLE and clones: 2af0 notify / 2af1 write
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART Service: 6e400003 notify / 6e400002 write
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip Transparent UART (BM70/RN4870)
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Vgate vLinker / "IOS-Vlink"
]);

/**
 * @typedef {Object} BleProfile
 * @property {string} service  service UUID (one of {@link KNOWN_SERVICES})
 * @property {string} name     short description
 * @property {readonly string[]} rx  preferred notify/indicate characteristics (adapter → app)
 * @property {readonly string[]} tx  preferred write characteristics (app → adapter)
 */

/**
 * Documented characteristic pairs per known service. Only a preference: when a device uses a
 * different layout, characteristics are picked by their properties.
 * @type {readonly BleProfile[]}
 */
export const KNOWN_PROFILES = Object.freeze(
  [
    {
      service: KNOWN_SERVICES[0],
      name: 'FFF0',
      rx: ['0000fff1-0000-1000-8000-00805f9b34fb'],
      tx: ['0000fff2-0000-1000-8000-00805f9b34fb'],
    },
    {
      service: KNOWN_SERVICES[1],
      name: 'FFE0 (HM-10)',
      rx: ['0000ffe1-0000-1000-8000-00805f9b34fb'],
      tx: ['0000ffe1-0000-1000-8000-00805f9b34fb', '0000ffe2-0000-1000-8000-00805f9b34fb'],
    },
    {
      service: KNOWN_SERVICES[2],
      name: '18F0',
      rx: ['00002af0-0000-1000-8000-00805f9b34fb'],
      tx: ['00002af1-0000-1000-8000-00805f9b34fb'],
    },
    {
      service: KNOWN_SERVICES[3],
      name: 'Nordic UART',
      rx: ['6e400003-b5a3-f393-e0a9-e50e24dcca9e'],
      tx: ['6e400002-b5a3-f393-e0a9-e50e24dcca9e'],
    },
    {
      service: KNOWN_SERVICES[4],
      name: 'Microchip Transparent UART',
      rx: ['49535343-1e4d-4bd9-ba61-23c647249616'],
      tx: ['49535343-8841-43f4-a8d4-ecbe34729bb3'],
    },
    {
      service: KNOWN_SERVICES[5],
      name: 'Vgate vLinker',
      rx: ['bef8d6c9-9c21-4c9e-b632-bd58c1009f9f'],
      tx: ['bef8d6c9-9c21-4c9e-b632-bd58c1009f9f'],
    },
  ].map((p) => Object.freeze({ ...p, rx: Object.freeze([...p.rx]), tx: Object.freeze([...p.tx]) })),
);

/**
 * @typedef {Object} BleTimeouts
 * @property {number} connectMs  GATT connect (including one retry of a flaky NetworkError)
 * @property {number} discoverMs service/characteristic discovery
 * @property {number} notifyMs   startNotifications()
 * @property {number} writeMs    a single chunk write
 * @property {number} stopMs     stopNotifications() during close
 */

/** @type {Readonly<BleTimeouts>} */
const DEFAULT_TIMEOUTS = Object.freeze({
  connectMs: 15000,
  discoverMs: 10000,
  notifyMs: 5000,
  writeMs: 4000,
  stopMs: 1000,
});

/**
 * @typedef {Object} Transport
 * @property {'serial'|'ble'|'sim'} kind
 * @property {string} label
 * @property {() => Promise<void>} open
 * @property {(text: string) => Promise<void>} write
 * @property {() => Promise<void>} close
 * @property {(fn: (chunk: string) => void) => void} onData
 * @property {(fn: (err?: Error) => void) => void} onClose
 * @property {boolean} isOpen
 */

/**
 * @typedef {Transport & {
 *   kind: 'ble',
 *   readonly device: any,
 *   readonly link: { service: string, rx: string, tx: string, writeWithoutResponse: boolean } | null,
 * }} BleTransport
 */

/** @returns {any} `navigator.bluetooth` or null (never throws, works in Node). */
function getBluetoothApi() {
  try {
    return typeof navigator !== 'undefined' && navigator && navigator.bluetooth ? navigator.bluetooth : null;
  } catch {
    return null;
  }
}

/**
 * @param {Partial<BleTimeouts>|undefined} timeouts
 * @returns {BleTimeouts}
 */
function resolveTimeouts(timeouts) {
  /** @type {any} */
  const out = { ...DEFAULT_TIMEOUTS };
  if (timeouts && typeof timeouts === 'object') {
    for (const key of Object.keys(DEFAULT_TIMEOUTS)) {
      const v = /** @type {any} */ (timeouts)[key];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[key] = v;
    }
  }
  return out;
}

/**
 * Normalizes a Bluetooth UUID to the lowercase 128-bit form: 16/32-bit aliases (numbers, 'fff0',
 * '0xFFF0', '000018f0') are expanded with the Bluetooth base UUID. Invalid input → ''.
 * @param {unknown} uuid
 * @returns {string}
 */
export function normalizeUuid(uuid) {
  if (typeof uuid === 'number') {
    return Number.isInteger(uuid) && uuid >= 0 && uuid <= 0xffffffff
      ? `${uuid.toString(16).padStart(8, '0')}${BASE_UUID_SUFFIX}`
      : '';
  }
  if (typeof uuid !== 'string') return '';
  const s = uuid.trim().toLowerCase();
  const short = /^(?:0x)?([0-9a-f]{4}|[0-9a-f]{8})$/.exec(s);
  if (short) return `${short[1].padStart(8, '0')}${BASE_UUID_SUFFIX}`;
  return s;
}

const PROFILE_BY_SERVICE = new Map(KNOWN_PROFILES.map((p) => [p.service, p]));

/** @param {any} c */
function canNotify(c) {
  return !!(c && c.properties && (c.properties.notify || c.properties.indicate));
}

/** @param {any} c */
function canWrite(c) {
  return !!(c && c.properties && (c.properties.writeWithoutResponse || c.properties.write));
}

/**
 * Chooses the RX (notify/indicate) and TX (write) characteristics of a UART-like service.
 * Uses the vendor's documented pair when present (see {@link KNOWN_PROFILES}), otherwise the
 * first characteristic with the right properties (TX prefers a characteristic other than RX).
 * Pure function (works on plain objects with `uuid` and `properties`).
 * @template C
 * @param {unknown} serviceUuid
 * @param {readonly C[] | null | undefined} characteristics
 * @returns {{ rx: C, tx: C, writeWithoutResponse: boolean } | null}
 */
export function pickCharacteristics(serviceUuid, characteristics) {
  const list = /** @type {any[]} */ (
    Array.isArray(characteristics) ? characteristics.filter((c) => c && typeof c === 'object') : []
  );
  if (list.length === 0) return null;
  const profile = PROFILE_BY_SERVICE.get(normalizeUuid(serviceUuid));
  /**
   * @param {readonly string[] | undefined} uuids
   * @param {(c: any) => boolean} predicate
   */
  const preferred = (uuids, predicate) => {
    if (!uuids) return undefined;
    for (const uuid of uuids) {
      const found = list.find((c) => normalizeUuid(c.uuid) === uuid && predicate(c));
      if (found) return found;
    }
    return undefined;
  };
  const rx = preferred(profile?.rx, canNotify) || list.find(canNotify);
  if (!rx) return null;
  const tx =
    preferred(profile?.tx, canWrite) || list.find((c) => c !== rx && canWrite(c)) || (canWrite(rx) ? rx : undefined);
  if (!tx) return null;
  return { rx, tx, writeWithoutResponse: !!tx.properties.writeWithoutResponse };
}

/**
 * True when Web Bluetooth is available (`navigator.bluetooth.requestDevice`).
 * @returns {boolean}
 */
export function isBleSupported() {
  const bt = getBluetoothApi();
  return !!bt && typeof bt.requestDevice === 'function';
}

/**
 * Whether Web Bluetooth can be used here and, if not, why (pt-BR, actionable).
 * @returns {{ supported: boolean, reason: string }}
 */
export function describeBleSupport() {
  if (isBleSupported()) {
    return { supported: true, reason: 'Bluetooth LE disponível: use um adaptador BLE (Bluetooth Low Energy).' };
  }
  let nav;
  try {
    nav = typeof navigator !== 'undefined' ? navigator : undefined;
  } catch {
    nav = undefined;
  }
  const env = describeEnvironment(environmentInputs(nav, globalThis));
  if (env.platform === 'ios') {
    return {
      supported: false,
      reason:
        'Este navegador do iPhone/iPad não tem Web Bluetooth. Para adaptadores BLE, use um navegador com Web Bluetooth, como o Bluefy.',
    };
  }
  if (env.secureContext === false) {
    return {
      supported: false,
      reason:
        'Abra o app por um endereço HTTPS (ou por localhost no computador): o navegador só libera o Bluetooth em páginas seguras.',
    };
  }
  return {
    supported: false,
    reason: 'Este navegador não suporta Bluetooth LE (Web Bluetooth). Use o Google Chrome ou o Microsoft Edge atualizados.',
  };
}

/**
 * Whether the phone/PC has a Bluetooth adapter that is powered on, when the browser can tell
 * (`navigator.bluetooth.getAvailability()`); `null` when unknown. Never rejects.
 * @param {{ bluetooth?: any }} [options] `bluetooth`: injectable `navigator.bluetooth` (tests).
 * @returns {Promise<boolean|null>}
 */
export async function getBleAvailability(options) {
  const bluetooth = options && typeof options === 'object' ? options.bluetooth : undefined;
  const api = bluetooth === undefined ? getBluetoothApi() : bluetooth;
  if (!api || typeof api.getAvailability !== 'function') return null;
  const result = await settleWithin(() => api.getAvailability(), 2000);
  return result.status === 'fulfilled' && typeof result.value === 'boolean' ? result.value : null;
}

/**
 * Opens the browser's Bluetooth chooser (all nearby BLE devices) and wraps the chosen device in
 * a Transport (not connected yet: call `transport.open()`). Must be called from a user gesture.
 * @param {Object} [options]
 * @param {any} [options.bluetooth] `navigator.bluetooth` implementation (injectable for tests).
 * @param {Partial<BleTimeouts>} [options.timeouts] advanced/testing.
 * @returns {Promise<BleTransport>}
 * @throws {TransportError} NOT_SUPPORTED, NO_DEVICE (chooser closed), BLUETOOTH_OFF, SECURITY...
 */
export async function requestBleTransport(options) {
  const { bluetooth, timeouts } = options && typeof options === 'object' ? options : {};
  const api = bluetooth === undefined ? getBluetoothApi() : bluetooth;
  if (!api || typeof api.requestDevice !== 'function') {
    throw new TransportError(describeBleSupport().reason, { code: ERROR_CODES.NOT_SUPPORTED });
  }
  let device;
  try {
    device = await api.requestDevice({ acceptAllDevices: true, optionalServices: [...KNOWN_SERVICES] });
  } catch (err) {
    throw toTransportError(err, { transport: 'ble', phase: 'request' });
  }
  if (!device || typeof device !== 'object') {
    throw toTransportError({ name: 'NotFoundError', message: '' }, { transport: 'ble', phase: 'request' });
  }
  return createBleTransport(device, { timeouts });
}

/**
 * Wraps a `BluetoothDevice` into a Transport (section 4.1 of the architecture).
 *
 * - open(): GATT connect (15 s timeout, one retry of a flaky NetworkError), auto-discovery of
 *   the UART characteristics, startNotifications(). Idempotent while open.
 * - Notifications → onData via a streaming `TextDecoder` (multi-byte characters split across
 *   notifications are kept intact).
 * - write(text): UTF-8 bytes in <= 20-byte chunks, strictly sequential (concurrent write() calls
 *   are queued), writeWithoutResponse when the characteristic supports it.
 * - `gattserverdisconnected` → onClose(err) with a DISCONNECTED {@link TransportError}.
 * - close(): stops notifications (best effort), disconnects GATT, fires onClose() once. Never throws.
 *
 * @param {any} device A `BluetoothDevice` (from requestDevice()).
 * @param {Object} [options]
 * @param {string} [options.label] Overrides the label derived from the device name.
 * @param {Partial<BleTimeouts>} [options.timeouts] advanced/testing.
 * @returns {BleTransport}
 */
export function createBleTransport(device, options) {
  const { label, timeouts } = options && typeof options === 'object' ? options : {};
  if (!device || typeof device !== 'object') {
    throw new TypeError('createBleTransport: a BluetoothDevice is required');
  }
  const T = resolveTimeouts(timeouts);
  let deviceName = '';
  try {
    deviceName = sanitizeDeviceName(device.name);
  } catch {
    deviceName = '';
  }
  const encoder = new TextEncoder();
  const data = createReceiver();

  /** @type {'idle'|'opening'|'open'|'closing'} */
  let state = 'idle';
  let session = 0;
  /** @type {{ aborted: boolean, promise: Promise<void> } | null} */
  let attempt = null;
  /** @type {Promise<unknown>} */
  let closePromise = Promise.resolve();
  /** @type {any} */
  let rx = null;
  /** @type {any} */
  let tx = null;
  let serviceUuid = '';
  let useWithoutResponse = false;
  /** @type {TextDecoder | null} */
  let decoder = null;
  /** @type {Promise<void>} */
  let writeChain = Promise.resolve();
  /** @type {((err?: Error) => void) | null} */
  let closeHandler = null;
  let closeFired = true;
  let droppedDuringOpen = false;
  let deviceListening = false;

  const seconds = Math.max(1, Math.round(T.connectMs / 1000));
  const connectTimeoutError = () =>
    new TransportError(
      `O adaptador BLE não respondeu em ${seconds} segundos. Confira se ele está ligado na tomada OBD, perto do aparelho e se nenhum outro app está conectado nele.`,
      { code: ERROR_CODES.TIMEOUT },
    );
  const stepTimeoutError = () =>
    new TransportError(
      'O adaptador BLE conectou, mas não respondeu durante a configuração. Desligue e ligue o adaptador (tire e recoloque na tomada OBD) e tente de novo.',
      { code: ERROR_CODES.TIMEOUT },
    );
  const noServiceError = () =>
    new TransportError(
      'Este dispositivo BLE não tem um serviço de comunicação OBD conhecido. Confira se ele é mesmo um adaptador OBD-II BLE; os adaptadores Bluetooth comuns (Classic) usam a conexão serial por Bluetooth.',
      { code: ERROR_CODES.NO_SERVICE },
    );
  const droppedError = () =>
    new TransportError('A conexão Bluetooth caiu enquanto o adaptador era configurado. Tente de novo.', {
      code: ERROR_CODES.CONNECT_FAILED,
    });

  /** @param {Error|undefined} err undefined for a user close */
  function fireClose(err) {
    if (closeFired) return;
    closeFired = true;
    safeInvoke(closeHandler, err);
  }

  /** @param {any} event */
  function onNotification(event) {
    if (state !== 'open' && state !== 'opening') return;
    let value = null;
    try {
      value = event && event.target ? event.target.value : null;
    } catch {
      value = null;
    }
    if (!value || !decoder) return;
    let text = '';
    try {
      text = decoder.decode(value, { stream: true });
    } catch {
      return;
    }
    if (text) data.emit(text);
  }

  function onGattDisconnected() {
    if (state === 'opening') {
      droppedDuringOpen = true;
      return;
    }
    if (state !== 'open') return;
    void handleLinkLost(session, undefined);
  }

  function addDeviceListener() {
    if (deviceListening || typeof device.addEventListener !== 'function') return;
    try {
      device.addEventListener('gattserverdisconnected', onGattDisconnected);
      deviceListening = true;
    } catch {
      deviceListening = false;
    }
  }

  function removeDeviceListener() {
    if (!deviceListening) return;
    deviceListening = false;
    try {
      device.removeEventListener('gattserverdisconnected', onGattDisconnected);
    } catch {
      /* ignore */
    }
  }

  /** @param {any} characteristic */
  function stopListening(characteristic) {
    if (!characteristic || typeof characteristic.removeEventListener !== 'function') return;
    try {
      characteristic.removeEventListener('characteristicvaluechanged', onNotification);
    } catch {
      /* ignore */
    }
  }

  function disconnectGatt() {
    try {
      const gatt = device.gatt;
      if (gatt && typeof gatt.disconnect === 'function') gatt.disconnect();
    } catch {
      /* ignore */
    }
  }

  function flushDecoder() {
    if (!decoder) return;
    let tail = '';
    try {
      tail = decoder.decode();
    } catch {
      tail = '';
    }
    if (tail) data.emit(tail);
  }

  /**
   * GATT connect bounded by T.connectMs; one retry for the flaky "Connection failed for unknown
   * reason" NetworkError that Android sometimes returns on the first attempt.
   * @param {any} gatt
   * @param {{ aborted: boolean }} current
   */
  async function connectGatt(gatt, current) {
    const deadline = Date.now() + T.connectMs;
    /** @type {unknown} */
    let lastError = null;
    for (let tryNo = 1; tryNo <= 2; tryNo += 1) {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || current.aborted) break;
      try {
        const server = await withTimeout(() => gatt.connect(), remaining, connectTimeoutError);
        return server && typeof server.getPrimaryServices === 'function' ? server : gatt;
      } catch (err) {
        lastError = err;
        const timedOut = isTransportError(err) && /** @type {TransportError} */ (err).code === ERROR_CODES.TIMEOUT;
        if (current.aborted || timedOut || errorName(err) !== 'NetworkError') break;
        await delay(Math.min(300, Math.max(0, deadline - Date.now())));
      }
    }
    throw lastError || connectTimeoutError();
  }

  /**
   * Finds the first known service with usable RX/TX characteristics.
   * @param {any} server BluetoothRemoteGATTServer
   * @returns {Promise<{ service: string, rx: any, tx: any, writeWithoutResponse: boolean } | null>}
   */
  async function discover(server) {
    /** @type {any[]} */
    let services = [];
    let listed = false;
    if (typeof server.getPrimaryServices === 'function') {
      try {
        const all = await server.getPrimaryServices();
        services = all && typeof all[Symbol.iterator] === 'function' ? Array.from(all) : [];
        listed = true;
      } catch (err) {
        if (errorName(err) === 'NetworkError') throw err;
        // NotFoundError (none of the optional services) or an implementation without the
        // no-argument form: probe each known service below.
      }
    }
    /** @type {any[]} */
    const ordered = [];
    for (const uuid of KNOWN_SERVICES) {
      const found = services.find((s) => s && normalizeUuid(s.uuid) === uuid);
      if (found) ordered.push(found);
    }
    if (ordered.length === 0 && !listed && typeof server.getPrimaryService === 'function') {
      for (const uuid of KNOWN_SERVICES) {
        try {
          const svc = await server.getPrimaryService(uuid);
          if (svc) ordered.push(svc);
        } catch (err) {
          if (errorName(err) === 'NetworkError') throw err;
        }
      }
    }
    for (const svc of ordered) {
      let chars;
      try {
        chars = await svc.getCharacteristics();
      } catch (err) {
        if (errorName(err) === 'NetworkError') throw err;
        continue;
      }
      const list = chars && typeof chars[Symbol.iterator] === 'function' ? Array.from(chars) : [];
      const pick = pickCharacteristics(svc.uuid, list);
      if (pick) return { service: normalizeUuid(svc.uuid), ...pick };
    }
    return null;
  }

  /**
   * @param {{ aborted: boolean }} current
   * @param {any} gatt
   */
  function ensureStillWanted(current, gatt) {
    if (current.aborted) throw abortedError();
    if (droppedDuringOpen || gatt.connected === false) throw droppedError();
  }

  /** @param {{ aborted: boolean }} current */
  async function doOpen(current) {
    const gatt = device.gatt;
    if (!gatt || typeof gatt.connect !== 'function') {
      throw new TransportError('Este dispositivo não oferece conexão Bluetooth LE (GATT).', {
        code: ERROR_CODES.NOT_SUPPORTED,
      });
    }
    droppedDuringOpen = false;
    decoder = new TextDecoder();
    data.clear();
    addDeviceListener();
    /** @type {any} */
    let rxChar = null;
    try {
      const server = await connectGatt(gatt, current);
      ensureStillWanted(current, gatt);
      const link = await withTimeout(() => discover(server), T.discoverMs, stepTimeoutError);
      ensureStillWanted(current, gatt);
      if (!link) throw noServiceError();
      rxChar = link.rx;
      if (typeof rxChar.addEventListener === 'function') {
        rxChar.addEventListener('characteristicvaluechanged', onNotification);
      }
      await withTimeout(() => rxChar.startNotifications(), T.notifyMs, stepTimeoutError);
      ensureStillWanted(current, gatt);
      rx = rxChar;
      tx = link.tx;
      serviceUuid = link.service;
      useWithoutResponse = link.writeWithoutResponse;
    } catch (err) {
      stopListening(rxChar);
      removeDeviceListener();
      disconnectGatt();
      rx = null;
      tx = null;
      decoder = null;
      data.clear();
      if (current.aborted) throw abortedError();
      throw isTransportError(err) ? err : toTransportError(err, { transport: 'ble', phase: 'open' });
    }
    session += 1;
    closeFired = false;
    writeChain = Promise.resolve();
    state = 'open';
  }

  /**
   * @param {{ aborted: boolean, promise: Promise<void> }} current
   * @param {{ aborted: boolean, promise: Promise<void> } | null} previous
   */
  async function runOpen(current, previous) {
    if (previous) await settleWithin(previous.promise, T.connectMs + T.discoverMs + T.notifyMs);
    if (state === 'closing') await closePromise;
    if (current.aborted) throw abortedError();
    if (state === 'open') return;
    state = 'opening';
    try {
      await doOpen(current);
    } catch (err) {
      if (state === 'opening') state = 'idle';
      throw err;
    }
  }

  /** @returns {Promise<void>} */
  function open() {
    if (state === 'open') return Promise.resolve();
    if (attempt && !attempt.aborted) return attempt.promise;
    const previous = attempt;
    /** @type {{ aborted: boolean, promise: Promise<void> }} */
    const current = { aborted: false, promise: Promise.resolve() };
    current.promise = runOpen(current, previous);
    attempt = current;
    const clear = () => {
      if (attempt === current) attempt = null;
    };
    current.promise.then(clear, clear);
    return current.promise;
  }

  /**
   * Releases everything. Never throws; every await is bounded.
   * @param {boolean} graceful true for a user close (tries stopNotifications first)
   */
  async function teardown(graceful) {
    const char = rx;
    rx = null;
    tx = null;
    serviceUuid = '';
    stopListening(char);
    removeDeviceListener();
    let connected = false;
    try {
      connected = !!(device.gatt && device.gatt.connected);
    } catch {
      connected = false;
    }
    if (graceful && char && connected && typeof char.stopNotifications === 'function') {
      await settleWithin(() => char.stopNotifications(), T.stopMs);
    }
    disconnectGatt();
    decoder = null;
    data.clear();
  }

  /**
   * @param {Error|undefined} err undefined for a user close
   * @param {boolean} graceful
   */
  function beginTeardown(err, graceful) {
    state = 'closing';
    if (!graceful) flushDecoder();
    const p = (async () => {
      try {
        await teardown(graceful);
      } catch {
        /* teardown never throws; defensive */
      }
      state = 'idle';
      fireClose(err);
    })();
    closePromise = p;
    return p;
  }

  /**
   * @param {number} mySession
   * @param {unknown} cause
   */
  function handleLinkLost(mySession, cause) {
    if (state !== 'open' || session !== mySession) return closePromise;
    return beginTeardown(disconnectedError('ble', cause), false);
  }

  /**
   * One GATT write of <= 20 bytes using the best available method.
   * @param {any} characteristic
   * @param {Uint8Array} chunk
   */
  function writeOnce(characteristic, chunk) {
    const props = characteristic.properties || {};
    if (useWithoutResponse && typeof characteristic.writeValueWithoutResponse === 'function') {
      return characteristic.writeValueWithoutResponse(chunk);
    }
    if (props.write && typeof characteristic.writeValueWithResponse === 'function') {
      return characteristic.writeValueWithResponse(chunk);
    }
    if (typeof characteristic.writeValue === 'function') return characteristic.writeValue(chunk);
    if (typeof characteristic.writeValueWithoutResponse === 'function') {
      return characteristic.writeValueWithoutResponse(chunk);
    }
    throw new TransportError('O adaptador BLE não permite escrita.', { code: ERROR_CODES.NOT_SUPPORTED });
  }

  /**
   * Writes one chunk with a timeout; retries "GATT operation already in progress" and falls back
   * to write-with-response when write-without-response is refused.
   * @param {any} characteristic
   * @param {Uint8Array} chunk
   */
  async function writeChunk(characteristic, chunk) {
    for (let tryNo = 0; ; tryNo += 1) {
      try {
        await withTimeout(
          () => writeOnce(characteristic, chunk),
          T.writeMs,
          () =>
            new TransportError('O adaptador BLE não aceitou os dados a tempo. Desconecte e conecte de novo.', {
              code: ERROR_CODES.TIMEOUT,
            }),
        );
        return;
      } catch (err) {
        if (tryNo >= 4) throw err;
        const name = errorName(err);
        const props = characteristic.properties || {};
        if (useWithoutResponse && name === 'NotSupportedError' && props.write) {
          useWithoutResponse = false;
          continue;
        }
        const message = err && typeof (/** @type {any} */ (err).message) === 'string' ? /** @type {any} */ (err).message : '';
        if (name === 'NetworkError' && /in progress/i.test(message)) {
          await delay(15 * (tryNo + 1));
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * @param {string} text
   * @returns {Promise<void>}
   */
  async function write(text) {
    if (state !== 'open' || !tx) throw notConnectedError();
    const str = text == null ? '' : String(text);
    if (str.length === 0) return;
    const chunks = chunkBytes(encoder.encode(str), BLE_CHUNK_SIZE);
    const mySession = session;
    const job = writeChain.then(async () => {
      for (const chunk of chunks) {
        const characteristic = tx;
        if (state !== 'open' || session !== mySession || !characteristic) throw notConnectedError();
        await writeChunk(characteristic, chunk);
      }
    });
    writeChain = job.catch(() => undefined);
    try {
      await job;
    } catch (err) {
      if (state !== 'open' || session !== mySession) {
        throw isTransportError(err) && /** @type {TransportError} */ (err).code === ERROR_CODES.DISCONNECTED
          ? err
          : disconnectedError('ble', err);
      }
      let connected = true;
      try {
        connected = !(device.gatt && device.gatt.connected === false);
      } catch {
        connected = true;
      }
      if (!connected) {
        const lost = disconnectedError('ble', err);
        void handleLinkLost(mySession, lost);
        throw lost;
      }
      throw isTransportError(err) ? err : toTransportError(err, { transport: 'ble', phase: 'io' });
    }
  }

  /** @returns {Promise<void>} */
  async function close() {
    const pending = attempt;
    if (pending) {
      pending.aborted = true;
      if (state === 'opening') disconnectGatt(); // aborts a pending connect/discovery quickly
      await settleWithin(pending.promise, T.stopMs);
    }
    if (state === 'closing') {
      await closePromise;
      return;
    }
    if (state !== 'open') return;
    await beginTeardown(undefined, true);
  }

  /** @type {BleTransport} */
  const transport = {
    kind: 'ble',
    label: typeof label === 'string' && label.trim() ? label.trim() : deviceName ? `${deviceName} (BLE)` : 'Adaptador BLE',
    get isOpen() {
      return state === 'open';
    },
    open,
    write,
    close,
    onData(fn) {
      data.set(fn);
    },
    onClose(fn) {
      closeHandler = typeof fn === 'function' ? fn : null;
    },
    get device() {
      return device;
    },
    get link() {
      return rx && tx
        ? {
            service: serviceUuid,
            rx: normalizeUuid(rx.uuid),
            tx: normalizeUuid(tx.uuid),
            writeWithoutResponse: useWithoutResponse,
          }
        : null;
    },
  };
  return transport;
}
