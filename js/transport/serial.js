/**
 * @file Web Serial transport (browser only, but imports cleanly in Node: `navigator` is only
 * touched inside functions).
 *
 * Covers:
 * - Android Chrome 138+: paired Bluetooth Classic adapters (SPP over RFCOMM). Android does not
 *   fire serial `connect`/`disconnect` events nor support `SerialPort.connected` for Bluetooth,
 *   so a dropped link is detected through read errors / the end of the read stream.
 * - Desktop Chrome/Edge 117+: paired Bluetooth Classic SPP devices directly (RFCOMM), plus
 *   OS-mapped COM ports and USB adapters (Chrome 89+). `navigator.serial` "disconnect" events are
 *   handled as an additional link-drop signal (desktop only in practice).
 *
 * `requestPort()` options used in 'bluetooth' mode (Chrome 117+ desktop / 138+ Android):
 *   `{ filters: [{ bluetoothServiceClassId: SPP_UUID }], allowedBluetoothServiceClassIds: [SPP_UUID] }`
 * Older Chrome does not know these members: the filter becomes empty and requestPort() rejects
 * with a TypeError, in which case the chooser is opened again without options.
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
  connectFailedError,
  errorName,
  isRecoverableReadError,
  describeSerialPort,
  normalizeTransportContext,
  describeEnvironment,
  environmentInputs,
  withTimeout,
  settleWithin,
  delay,
  createReceiver,
  safeInvoke,
} from './util.js';

/** Serial Port Profile service class UUID (Bluetooth Classic SPP over RFCOMM). */
export const SPP_UUID = '00001101-0000-1000-8000-00805f9b34fb';

/** Default ELM327 baud rate (Bluetooth SPP links ignore it; USB adapters need the right one). */
export const DEFAULT_BAUD_RATE = 38400;

/** Read/write buffer requested from the port (the spec default of 255 bytes is small for bursts). */
const BUFFER_SIZE = 4096;

/** Consecutive recoverable read errors (no data in between) tolerated before giving up. */
const MAX_CONSECUTIVE_READ_ERRORS = 20;

/** Pause before re-acquiring the reader after a recoverable read error. */
const READ_RECOVERY_DELAY_MS = 10;

/**
 * @typedef {Object} SerialTimeouts
 * @property {number} openMs   port.open() (Bluetooth connects can be slow; Chrome usually fails sooner)
 * @property {number} cancelMs reader.cancel() during close
 * @property {number} loopMs   waiting for the read loop to finish during close
 * @property {number} closeMs  port.close()
 * @property {number} writeMs  a single write
 */

/** @type {Readonly<SerialTimeouts>} */
const DEFAULT_TIMEOUTS = Object.freeze({
  openMs: 20000,
  cancelMs: 1000,
  loopMs: 1000,
  closeMs: 2000,
  writeMs: 4000,
});

/**
 * Ports currently held open by a live transport of this page. Lets open() tell "the port is in
 * use by another transport" (InvalidStateError → in use) from "an earlier close did not finish"
 * (InvalidStateError → close it and retry once).
 * @type {WeakMap<object, object>}
 */
const liveOwners = new WeakMap();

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
 *   kind: 'serial',
 *   readonly port: any,
 *   readonly info: { usbVendorId?: number, usbProductId?: number, bluetoothServiceClassId?: string|number },
 *   readonly context: 'serial'|'serial-bt'|'serial-usb',
 * }} SerialTransport
 */

/** @returns {any} `navigator.serial` or null (never throws, works in Node). */
function getSerialApi() {
  try {
    return typeof navigator !== 'undefined' && navigator && navigator.serial ? navigator.serial : null;
  } catch {
    return null;
  }
}

/**
 * @param {Partial<SerialTimeouts>|undefined} timeouts
 * @returns {SerialTimeouts}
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

/** @param {unknown} mode */
function normalizeMode(mode) {
  const m = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  return m === 'bluetooth' || m === 'bt' || m === 'serial-bt' ? 'bluetooth' : 'any';
}

/** @param {any} port */
function safeGetInfo(port) {
  try {
    const info = typeof port.getInfo === 'function' ? port.getInfo() : null;
    return info && typeof info === 'object' ? { ...info } : {};
  } catch {
    return {};
  }
}

/**
 * True when Web Serial is available (`navigator.serial.requestPort`).
 * @returns {boolean}
 */
export function isSerialSupported() {
  const serial = getSerialApi();
  return !!serial && typeof serial.requestPort === 'function';
}

/**
 * Describes the current browser/OS (see util.js {@link describeEnvironment}) using the real
 * `navigator` and `isSecureContext`. Safe to call in Node (reports an unknown platform).
 * @returns {import('./util.js').EnvironmentInfo}
 */
export function detectEnvironment() {
  let nav;
  try {
    nav = typeof navigator !== 'undefined' ? navigator : undefined;
  } catch {
    nav = undefined;
  }
  return describeEnvironment(environmentInputs(nav, globalThis));
}

/**
 * Whether Web Serial can be used here and, if not, why (pt-BR, actionable).
 * @returns {{ supported: boolean, reason: string }}
 */
export function describeSerialSupport() {
  const env = detectEnvironment();
  if (isSerialSupported()) {
    return {
      supported: true,
      reason:
        env.platform === 'android'
          ? 'Conexão serial disponível: use um adaptador Bluetooth Classic pareado nas configurações do Android.'
          : 'Conexão serial disponível: use um adaptador USB ou um adaptador Bluetooth pareado no sistema.',
    };
  }
  return { supported: false, reason: env.advice };
}

/**
 * Opens the browser's port chooser and wraps the chosen port in a Transport (not opened yet:
 * call `transport.open()`). Must be called from a user gesture (click/tap).
 *
 * @param {Object} [options]
 * @param {'bluetooth'|'any'} [options.mode='bluetooth'] 'bluetooth' lists only Bluetooth Classic
 *   SPP devices (paired ones; Android Chrome 138+, desktop Chrome 117+; older Chrome falls back
 *   to the unfiltered chooser). 'any' lists every port (USB/COM and Bluetooth). The settings
 *   names 'serial-bt' / 'serial-any' are accepted too.
 * @param {number} [options.baudRate=38400]
 * @param {any} [options.serial] `navigator.serial` implementation (injectable for tests).
 * @param {Partial<SerialTimeouts>} [options.timeouts] advanced/testing.
 * @returns {Promise<SerialTransport>}
 * @throws {TransportError} NOT_SUPPORTED, NO_DEVICE (chooser closed), SECURITY...
 */
export async function requestSerialTransport(options) {
  const { mode = 'bluetooth', baudRate = DEFAULT_BAUD_RATE, serial, timeouts } = options && typeof options === 'object' ? options : {};
  const api = serial === undefined ? getSerialApi() : serial;
  if (!api || typeof api.requestPort !== 'function') {
    throw new TransportError(describeSerialSupport().reason, { code: ERROR_CODES.NOT_SUPPORTED });
  }
  const bluetooth = normalizeMode(mode) === 'bluetooth';
  const context = bluetooth ? 'serial-bt' : 'serial';
  let port;
  try {
    port = bluetooth ? await requestBluetoothPort(api) : await api.requestPort();
  } catch (err) {
    throw toTransportError(err, { transport: context, phase: 'request' });
  }
  if (!port || typeof port.open !== 'function') {
    throw toTransportError({ name: 'NotFoundError', message: '' }, { transport: context, phase: 'request' });
  }
  return createSerialTransport(port, { baudRate, context, serial: api, timeouts });
}

/**
 * requestPort() restricted to Bluetooth SPP ports, with a fallback for Chrome versions that do
 * not know the Bluetooth members (empty filter → TypeError). requestPort() does not consume the
 * user activation, so the immediate retry still runs inside the same gesture.
 * @param {any} api navigator.serial
 */
async function requestBluetoothPort(api) {
  try {
    return await api.requestPort({
      filters: [{ bluetoothServiceClassId: SPP_UUID }],
      allowedBluetoothServiceClassIds: [SPP_UUID],
    });
  } catch (err) {
    if (err instanceof TypeError || errorName(err) === 'TypeError') return api.requestPort();
    throw err;
  }
}

/**
 * Transports for the ports this site was already granted (`navigator.serial.getPorts()`),
 * e.g. to reconnect without showing the chooser. Never rejects: returns [] when unsupported.
 * @param {Object} [options]
 * @param {number} [options.baudRate=38400]
 * @param {any} [options.serial] `navigator.serial` implementation (injectable for tests).
 * @param {Partial<SerialTimeouts>} [options.timeouts]
 * @returns {Promise<SerialTransport[]>}
 */
export async function getGrantedSerialTransports(options) {
  const { baudRate = DEFAULT_BAUD_RATE, serial, timeouts } = options && typeof options === 'object' ? options : {};
  const api = serial === undefined ? getSerialApi() : serial;
  if (!api || typeof api.getPorts !== 'function') return [];
  let ports;
  try {
    ports = await api.getPorts();
  } catch {
    return [];
  }
  if (!ports || typeof ports[Symbol.iterator] !== 'function') return [];
  const out = [];
  for (const port of ports) {
    if (port && typeof port.open === 'function' && typeof port.close === 'function') {
      out.push(createSerialTransport(port, { baudRate, serial: api, timeouts }));
    }
  }
  return out;
}

/**
 * Wraps a `SerialPort` into a Transport (section 4.1 of the architecture).
 *
 * - open(): 8N1, no flow control, `baudRate`; starts the read loop. Idempotent while open.
 * - Read loop: `port.readable.getReader()` + streaming `TextDecoder`; recoverable errors
 *   (BreakError, FramingError, ParityError, BufferOverrunError, UnknownError) re-acquire the
 *   reader; fatal errors (NetworkError, `port.readable === null`) or the end of the stream close
 *   the transport and fire onClose(err) with a DISCONNECTED {@link TransportError}.
 * - write(text): UTF-8 bytes as-is through a writer held for the session.
 * - close(): never hangs and never throws: reader.cancel() with a timeout, releaseLock(),
 *   port.close() in try/catch with a timeout; fires onClose() once (no error).
 * - onData(fn): single receiver; data that arrives while none is set is buffered (bounded).
 *
 * @param {any} port A `SerialPort` (from requestPort()/getPorts()).
 * @param {Object} [options]
 * @param {number} [options.baudRate=38400]
 * @param {string} [options.context] 'serial-bt' | 'serial-usb' | 'serial'; used for error advice
 *   when `getInfo()` does not tell (it wins when it does).
 * @param {string} [options.label] Overrides the label derived from `getInfo()`.
 * @param {any} [options.serial] `navigator.serial` for "disconnect" events (injectable for tests).
 * @param {Partial<SerialTimeouts>} [options.timeouts] advanced/testing.
 * @returns {SerialTransport}
 */
export function createSerialTransport(port, options) {
  const { baudRate = DEFAULT_BAUD_RATE, context, label, serial, timeouts } = options && typeof options === 'object' ? options : {};
  if (!port || typeof port.open !== 'function' || typeof port.close !== 'function') {
    throw new TypeError('createSerialTransport: a SerialPort is required');
  }
  const T = resolveTimeouts(timeouts);
  const rate = typeof baudRate === 'number' && Number.isInteger(baudRate) && baudRate > 0 ? baudRate : DEFAULT_BAUD_RATE;
  const info = safeGetInfo(port);
  const described = describeSerialPort(info);
  /** @type {'serial'|'serial-bt'|'serial-usb'} */
  const ctx = /** @type {any} */ (
    described.transport !== 'serial'
      ? described.transport
      : (() => {
          const c = normalizeTransportContext(context);
          return c === 'ble' ? 'serial' : c;
        })()
  );
  const api = serial === undefined ? getSerialApi() : serial;
  const encoder = new TextEncoder();
  const data = createReceiver();
  const owner = {};

  /** @type {'idle'|'opening'|'open'|'closing'} */
  let state = 'idle';
  let session = 0;
  /** @type {{ aborted: boolean, promise: Promise<void> } | null} */
  let attempt = null;
  /** @type {Promise<unknown>} */
  let closePromise = Promise.resolve();
  /** @type {Promise<unknown> | null} a timed-out port.open() that may still complete */
  let staleOpen = null;
  /** @type {any} */
  let reader = null;
  /** @type {any} */
  let writer = null;
  /** @type {TextDecoder | null} */
  let decoder = null;
  /** @type {Promise<{ unexpected: boolean, error: unknown }> | null} */
  let loopDone = null;
  /** @type {((err?: Error) => void) | null} */
  let closeHandler = null;
  let closeFired = true;
  /** @type {any} */
  let disconnectTarget = null;

  const openTimeoutMessage =
    ctx === 'serial-bt'
      ? 'O adaptador não respondeu ao abrir a conexão Bluetooth. Confira se ele está ligado na tomada OBD, pareado e perto do aparelho, e tente de novo.'
      : 'A porta serial não abriu a tempo. Desconecte e conecte o adaptador e tente de novo.';

  function portLooksOpen() {
    try {
      return !!(port.readable || port.writable);
    } catch {
      return false;
    }
  }

  /** @param {Error|undefined} err undefined for a user close */
  function fireClose(err) {
    if (closeFired) return;
    closeFired = true;
    safeInvoke(closeHandler, err);
  }

  /** @param {Uint8Array} value */
  function emitBytes(value) {
    if (!decoder) return;
    let text = '';
    try {
      text = decoder.decode(value, { stream: true });
    } catch {
      return;
    }
    if (text) data.emit(text);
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

  /** @param {any} event */
  function onDisconnectEvent(event) {
    let target = null;
    try {
      target = event ? event.port || event.target : null;
    } catch {
      target = null;
    }
    if (target !== port || state !== 'open') return;
    void handleLinkLost(session, undefined);
  }

  function attachDisconnectListener() {
    const target =
      api && typeof api.addEventListener === 'function'
        ? api
        : typeof port.addEventListener === 'function'
          ? port
          : null;
    if (!target) return;
    try {
      target.addEventListener('disconnect', onDisconnectEvent);
      disconnectTarget = target;
    } catch {
      disconnectTarget = null;
    }
  }

  function detachDisconnectListener() {
    const target = disconnectTarget;
    disconnectTarget = null;
    if (!target) return;
    try {
      target.removeEventListener('disconnect', onDisconnectEvent);
    } catch {
      /* ignore */
    }
  }

  /**
   * port.open() with a timeout. If it times out, the still-pending open is remembered and the
   * port is closed as soon as it completes, so a later attempt does not find it open.
   * @param {object} options
   */
  async function openPortOnce(options) {
    const op = Promise.resolve().then(() => port.open(options));
    try {
      await withTimeout(op, T.openMs, () => new TransportError(openTimeoutMessage, { code: ERROR_CODES.TIMEOUT }));
    } catch (err) {
      if (isTransportError(err) && /** @type {TransportError} */ (err).code === ERROR_CODES.TIMEOUT) {
        const stale = op.then(
          () => settleWithin(() => port.close(), T.closeMs),
          () => undefined,
        );
        staleOpen = stale;
        stale.then(() => {
          if (staleOpen === stale) staleOpen = null;
        });
      }
      throw err;
    }
  }

  /** @param {unknown} err */
  function toOpenError(err) {
    return isTransportError(err) ? /** @type {TransportError} */ (err) : toTransportError(err, { transport: ctx, phase: 'open' });
  }

  /** @param {{ aborted: boolean }} current */
  async function doOpen(current) {
    const options = {
      baudRate: rate,
      dataBits: 8,
      stopBits: 1,
      parity: 'none',
      flowControl: 'none',
      bufferSize: BUFFER_SIZE,
    };
    try {
      await openPortOnce(options);
    } catch (err) {
      const staleInThisPage = errorName(err) === 'InvalidStateError' && !liveOwners.has(port) && portLooksOpen();
      if (!staleInThisPage || current.aborted) throw current.aborted ? abortedError() : toOpenError(err);
      // The port is still open in this page but no live transport owns it (an earlier close did
      // not complete). Close it and retry once.
      await settleWithin(() => port.close(), T.closeMs);
      if (current.aborted) throw abortedError();
      try {
        await openPortOnce(options);
      } catch (err2) {
        throw toOpenError(err2);
      }
    }
    if (current.aborted) {
      await settleWithin(() => port.close(), T.closeMs);
      throw abortedError();
    }
    let w;
    try {
      const writable = port.writable;
      if (!writable || typeof writable.getWriter !== 'function') throw new Error('port.writable is not available');
      w = writable.getWriter();
    } catch (err) {
      await settleWithin(() => port.close(), T.closeMs);
      throw connectFailedError(ctx, err);
    }
    writer = w;
    decoder = new TextDecoder();
    data.clear();
    session += 1;
    closeFired = false;
    state = 'open';
    liveOwners.set(port, owner);
    attachDisconnectListener();
    const mySession = session;
    const loop = readLoop(mySession);
    loopDone = loop;
    loop.then((outcome) => {
      if (outcome.unexpected) void handleLinkLost(mySession, outcome.error);
    });
  }

  /**
   * Reads until the session ends. Never rejects.
   * @param {number} mySession
   * @returns {Promise<{ unexpected: boolean, error: unknown }>}
   */
  async function readLoop(mySession) {
    const active = () => state === 'open' && session === mySession;
    /** @type {unknown} */
    let lastError = undefined;
    let consecutiveErrors = 0;
    try {
      while (active()) {
        let readable = null;
        try {
          readable = port.readable;
        } catch (err) {
          lastError = err;
          break;
        }
        if (!readable || typeof readable.getReader !== 'function') break; // fatal: readable is null
        let r;
        try {
          r = readable.getReader();
        } catch (err) {
          lastError = err;
          break;
        }
        reader = r;
        let ended = false;
        /** @type {unknown} */
        let failure = undefined;
        try {
          for (;;) {
            const result = await r.read();
            if (!result || result.done) {
              ended = true;
              break;
            }
            const value = result.value;
            if (value && value.byteLength > 0 && active()) {
              consecutiveErrors = 0;
              emitBytes(value);
            }
          }
        } catch (err) {
          failure = err;
        } finally {
          if (reader === r) reader = null;
          try {
            r.releaseLock();
          } catch {
            /* already released */
          }
        }
        if (!active()) break; // closing: whatever happened is expected
        if (ended) {
          lastError = undefined; // the port ended the stream without an error
          break;
        }
        lastError = failure;
        if (!isRecoverableReadError(failure)) break;
        consecutiveErrors += 1;
        if (consecutiveErrors > MAX_CONSECUTIVE_READ_ERRORS) break;
        await delay(READ_RECOVERY_DELAY_MS);
      }
    } catch (err) {
      lastError = lastError === undefined ? err : lastError;
    }
    const unexpected = active();
    if (unexpected) flushDecoder();
    return { unexpected, error: lastError };
  }

  /**
   * Releases everything. Never throws; every step is bounded by a timeout.
   */
  async function teardown() {
    detachDisconnectListener();
    const r = reader;
    if (r) await settleWithin(() => r.cancel(), T.cancelMs);
    if (loopDone) await settleWithin(loopDone, T.loopMs);
    const stuck = reader;
    reader = null;
    if (stuck) {
      try {
        stuck.releaseLock();
      } catch {
        /* ignore */
      }
    }
    const w = writer;
    writer = null;
    if (w) {
      try {
        w.releaseLock();
      } catch {
        /* ignore */
      }
    }
    await settleWithin(() => port.close(), T.closeMs);
    if (liveOwners.get(port) === owner) liveOwners.delete(port);
    loopDone = null;
    decoder = null;
    data.clear();
  }

  /**
   * @param {Error|undefined} err undefined for a user close
   * @returns {Promise<unknown>}
   */
  function beginTeardown(err) {
    state = 'closing';
    const p = (async () => {
      try {
        await teardown();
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
    const err =
      isTransportError(cause) && /** @type {TransportError} */ (cause).code === ERROR_CODES.DISCONNECTED
        ? /** @type {TransportError} */ (cause)
        : disconnectedError(ctx, cause);
    return beginTeardown(err);
  }

  /**
   * @param {{ aborted: boolean, promise: Promise<void> }} current
   * @param {{ aborted: boolean, promise: Promise<void> } | null} previous
   */
  async function runOpen(current, previous) {
    if (previous) await settleWithin(previous.promise, T.openMs + 2 * T.closeMs);
    if (state === 'closing') await closePromise;
    if (staleOpen) await settleWithin(staleOpen, T.openMs + T.closeMs);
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
   * @param {string} text
   * @returns {Promise<void>}
   */
  async function write(text) {
    if (state !== 'open' || !writer) throw notConnectedError();
    const str = text == null ? '' : String(text);
    if (str.length === 0) return;
    const bytes = encoder.encode(str);
    const w = writer;
    const mySession = session;
    try {
      await withTimeout(
        () => w.write(bytes),
        T.writeMs,
        () => new TransportError('O adaptador não aceitou os dados a tempo. Desconecte e conecte de novo.', { code: ERROR_CODES.TIMEOUT }),
      );
    } catch (err) {
      if (state !== 'open' || session !== mySession) throw disconnectedError(ctx, err);
      const te = toTransportError(err, { transport: ctx, phase: 'io' });
      if (te.code === ERROR_CODES.DISCONNECTED) void handleLinkLost(mySession, te);
      throw te;
    }
  }

  /** @returns {Promise<void>} */
  async function close() {
    const pending = attempt;
    if (pending) {
      pending.aborted = true;
      // Short grace period: an aborted attempt cleans up after itself when port.open() returns.
      await settleWithin(pending.promise, T.cancelMs);
    }
    if (state === 'closing') {
      await closePromise;
      return;
    }
    if (state !== 'open') return;
    await beginTeardown(undefined);
  }

  /** @type {SerialTransport} */
  const transport = {
    kind: 'serial',
    label: typeof label === 'string' && label.trim() ? label.trim() : described.label,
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
    get port() {
      return port;
    },
    get info() {
      return { ...info };
    },
    get context() {
      return ctx;
    },
  };
  return transport;
}
