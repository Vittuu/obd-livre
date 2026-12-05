/**
 * @file Pure helpers shared by the device transports (Web Serial and Web Bluetooth).
 *
 * Everything in this module runs in Node 24 and in the browser: there is no DOM,
 * `navigator` or `window` access here — browser objects are always passed in as
 * arguments. User-facing strings are Brazilian Portuguese; identifiers and comments
 * are English.
 *
 * Contents:
 * - {@link TransportError} and {@link ERROR_CODES}: the error type every transport rejects with.
 * - {@link friendlyError} / {@link toTransportError}: DOMException → actionable pt-BR message.
 * - {@link chunkString} / {@link chunkBytes}: write chunking (BLE needs <= 20-byte writes).
 * - {@link describeEnvironment} and UA helpers: can this browser/OS reach an ELM327 at all?
 * - Small async utilities ({@link withTimeout}, {@link settleWithin}, {@link delay}) and the
 *   single-receiver data channel used by the transports ({@link createReceiver}).
 */

/** Minimum Chrome major version with Web Serial over Bluetooth RFCOMM on Android. */
export const MIN_CHROME_ANDROID_SERIAL = 138;

/** Minimum Chromium major version with Web Serial on desktop (COM / USB ports). */
export const MIN_CHROME_DESKTOP_SERIAL = 89;

/**
 * Minimum Chromium major version that lists paired Bluetooth Classic SPP devices
 * directly on desktop (RFCOMM, without an OS-mapped COM port).
 */
export const MIN_CHROME_DESKTOP_SERIAL_BLUETOOTH = 117;

/**
 * Stable machine-readable codes carried by {@link TransportError#code}.
 * @type {Readonly<Record<string, string>>}
 */
export const ERROR_CODES = Object.freeze({
  /** The browser/OS cannot do this at all (no Web Serial / Web Bluetooth, unsupported operation). */
  NOT_SUPPORTED: 'NOT_SUPPORTED',
  /** The user closed the chooser without picking a device. */
  NO_DEVICE: 'NO_DEVICE',
  /** Blocked by the browser (insecure context, permissions policy, missing user gesture). */
  SECURITY: 'SECURITY',
  /** Bluetooth / device permission denied by the user or the OS. */
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  /** Bluetooth adapter of the phone/PC is off or missing. */
  BLUETOOTH_OFF: 'BLUETOOTH_OFF',
  /** The port is already open (in this page, another tab or another app). */
  IN_USE: 'IN_USE',
  /** Opening the link failed (adapter off, out of range, busy with another app...). */
  CONNECT_FAILED: 'CONNECT_FAILED',
  /** The link is not open, dropped, or was closed. */
  DISCONNECTED: 'DISCONNECTED',
  /** The adapter did not answer in time. */
  TIMEOUT: 'TIMEOUT',
  /** BLE device without a known UART-like service/characteristics. */
  NO_SERVICE: 'NO_SERVICE',
  /** The operation was cancelled (e.g. close() during open()). */
  ABORTED: 'ABORTED',
  /** Serial line error (break, framing, parity, overrun) or payload too large. */
  IO_ERROR: 'IO_ERROR',
  /** Invalid connection parameters (TypeError from the browser API). */
  INVALID_CONFIG: 'INVALID_CONFIG',
  /** Anything else. */
  UNKNOWN: 'UNKNOWN',
});

/**
 * Error thrown/rejected by every transport. `message` is pt-BR and safe to show to the user,
 * `code` is one of {@link ERROR_CODES}, `cause` keeps the original browser error (if any).
 */
export class TransportError extends Error {
  /**
   * @param {string} message pt-BR message, ready for the UI.
   * @param {{ code?: string, cause?: unknown }} [options]
   */
  constructor(message, { code = ERROR_CODES.UNKNOWN, cause } = {}) {
    super(String(message), cause === undefined ? undefined : { cause });
    this.name = 'TransportError';
    /** @type {string} */
    this.code = code;
  }
}

/**
 * True for {@link TransportError} instances (also across module copies, by duck typing).
 * @param {unknown} err
 * @returns {boolean}
 */
export function isTransportError(err) {
  try {
    if (err instanceof TransportError) return true;
    return (
      !!err &&
      typeof err === 'object' &&
      /** @type {any} */ (err).name === 'TransportError' &&
      typeof (/** @type {any} */ (err).message) === 'string' &&
      typeof (/** @type {any} */ (err).code) === 'string'
    );
  } catch {
    return false; // exotic objects (throwing getters, revoked proxies)
  }
}

// ---------------------------------------------------------------------------------------------
// Friendly error messages
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {'serial'|'serial-bt'|'serial-usb'|'ble'} TransportContext
 *   'serial-bt' = Web Serial over Bluetooth Classic (SPP/RFCOMM), 'serial-usb' = USB/COM port,
 *   'serial' = Web Serial port of unknown type, 'ble' = Web Bluetooth (BLE adapters).
 * @typedef {'request'|'open'|'io'} ErrorPhase
 *   'request' = device chooser, 'open' = opening/connecting, 'io' = reading/writing an open link.
 * @typedef {TransportContext | ErrorPhase | { transport?: string, phase?: string }} ErrorContext
 *   A transport name, a bare phase name (transport then defaults to 'serial'), or both.
 */

const SIM_HINT = ' Enquanto isso, você pode conhecer o app no modo Simulador.';

const MSG = Object.freeze({
  noDevice: 'Nenhum dispositivo foi escolhido.',
  noDeviceHint: {
    'serial-bt':
      ' Se o adaptador não apareceu na lista, pareie-o antes nas configurações de Bluetooth do aparelho (a senha costuma ser 1234 ou 0000) e tente de novo.',
    'serial-usb': ' Se o adaptador não apareceu na lista, confira o cabo USB e o driver da porta serial.',
    serial:
      ' Se o adaptador não apareceu na lista, confira o cabo USB ou o pareamento Bluetooth no sistema e tente de novo.',
    ble:
      ' Se o adaptador não apareceu na lista, talvez ele não seja BLE: os adaptadores Bluetooth comuns (Classic) usam a conexão serial por Bluetooth.',
  },
  bluetoothOff: 'O Bluetooth do aparelho está desligado ou indisponível. Ligue o Bluetooth e tente de novo.',
  permission:
    'O acesso ao Bluetooth ou ao dispositivo foi negado. Libere a permissão do navegador (no Android: "Dispositivos por perto" para o Chrome) e tente de novo.',
  apiDisabled:
    'O acesso a dispositivos Bluetooth está desativado neste navegador (configuração ou política da empresa).',
  noService: 'O adaptador não oferece o serviço de comunicação esperado.',
  userGesture:
    'O navegador só mostra a lista de dispositivos depois de um toque. Toque no botão de conectar e tente de novo.',
  security:
    'O acesso ao dispositivo foi bloqueado pelo navegador. Abra o app por um endereço HTTPS (ou por localhost no computador) e tente de novo.',
  inUse: 'A porta já está aberta em outro app ou aba. Feche a outra conexão e tente de novo.',
  bleBusy:
    'O adaptador Bluetooth está ocupado ou em um estado inválido. Feche outras abas ou apps conectados a ele e tente de novo.',
  connectFailed: {
    'serial-bt':
      'Não foi possível abrir a conexão Bluetooth. Confira se o adaptador está ligado na tomada OBD (luz vermelha acesa), pareado no celular e se nenhum outro app (Car Scanner, Torque) está conectado nele.',
    'serial-usb':
      'Não foi possível abrir a porta serial. Confira se o cabo está conectado e se nenhum outro programa está usando a porta.',
    serial:
      'Não foi possível abrir a conexão com o adaptador. Confira se ele está ligado na tomada OBD, conectado (cabo ou Bluetooth pareado) e se nenhum outro programa ou app está usando ele.',
    ble:
      'Não foi possível conectar ao adaptador BLE. Confira se ele está ligado na tomada OBD (luz acesa), perto do aparelho e se nenhum outro app (Car Scanner, Torque) está conectado nele.',
  },
  linkLost: {
    'serial-bt':
      'A conexão Bluetooth com o adaptador caiu. Confira se ele continua ligado na tomada OBD e perto do aparelho e conecte de novo.',
    'serial-usb': 'A porta serial foi desconectada. Confira o cabo USB e conecte de novo.',
    serial: 'A conexão com o adaptador caiu. Confira se ele continua ligado e conectado e conecte de novo.',
    ble:
      'A conexão Bluetooth com o adaptador caiu. Confira se ele continua ligado na tomada OBD e perto do aparelho e conecte de novo.',
  },
  notSupported: 'Este navegador ou aparelho não suporta esta operação. Use o Google Chrome atualizado.',
  bleNotSupported: 'O adaptador BLE não suporta a operação necessária (notificação ou escrita).',
  aborted: 'A conexão foi cancelada.',
  timeout: 'O adaptador não respondeu a tempo. Confira se ele está ligado e conectado e tente de novo.',
  lineError:
    'Erro de comunicação na porta serial (ruído na linha ou velocidade incorreta). Confira a velocidade (baud rate) configurada e tente de novo.',
  tooManyLineErrors:
    'A conexão foi encerrada depois de vários erros de comunicação (ruído na linha ou velocidade incorreta). Confira a velocidade (baud rate) e conecte de novo.',
  unknownSystem:
    'O sistema relatou um erro desconhecido ao acessar o adaptador. Desconecte, conecte de novo e tente outra vez.',
  invalidConfig: 'Configuração de conexão inválida ou não suportada por este navegador.',
  tooLong: 'Dados grandes demais para enviar ao adaptador de uma vez.',
  notConnected: 'O adaptador não está conectado.',
  unexpected: 'Erro inesperado na conexão com o adaptador.',
});

const TRANSPORT_ALIASES = Object.freeze({
  serial: 'serial',
  'serial-any': 'serial',
  any: 'serial',
  'serial-bt': 'serial-bt',
  bt: 'serial-bt',
  bluetooth: 'serial-bt',
  'serial-usb': 'serial-usb',
  usb: 'serial-usb',
  ble: 'ble',
});

const PHASE_ALIASES = Object.freeze({
  request: 'request',
  choose: 'request',
  open: 'open',
  connect: 'open',
  io: 'io',
  read: 'io',
  write: 'io',
});

/** Serial line errors after which Chrome re-creates `port.readable` (non-fatal per spec). */
const SERIAL_LINE_ERRORS = new Set(['BreakError', 'FramingError', 'ParityError', 'BufferOverrunError']);

/** Message heuristics for errors that arrive without a meaningful `name` (polyfills, old browsers). */
const MESSAGE_NAME_HINTS = [
  [/no port selected|user cancell?ed|chooser (?:was )?cancell?ed|no device selected/i, 'NotFoundError'],
  [/failed to open serial port|connection failed|no longer in range|device (?:has been )?lost|gatt server is disconnected/i, 'NetworkError'],
  [/(?:port|device) is already open|already in progress/i, 'InvalidStateError'],
  [/user gesture|user activation|secure context|permissions? policy/i, 'SecurityError'],
  [/timed? ?out/i, 'TimeoutError'],
];

/**
 * Normalizes a transport identifier used as error context: 'serial-bt', 'serial-usb', 'ble' or
 * 'serial' (also accepts the settings names 'serial-any'/'serial-bt' and 'bt'/'usb'/'bluetooth').
 * Unknown values → 'serial'.
 * @param {unknown} value
 * @returns {TransportContext}
 */
export function normalizeTransportContext(value) {
  if (typeof value !== 'string') return 'serial';
  return /** @type {TransportContext} */ (TRANSPORT_ALIASES[value.trim().toLowerCase()] || 'serial');
}

const normalizeTransport = normalizeTransportContext;

/**
 * @param {unknown} context
 * @returns {{ transport: TransportContext, phase: ErrorPhase | null }}
 */
function normalizeContext(context) {
  if (typeof context === 'string') {
    const key = context.trim().toLowerCase();
    // A bare phase ('request', 'open', 'io'...) is accepted too: friendlyError(err, 'open').
    if (!(key in TRANSPORT_ALIASES) && key in PHASE_ALIASES) {
      return { transport: 'serial', phase: /** @type {ErrorPhase} */ (PHASE_ALIASES[key]) };
    }
    return { transport: normalizeTransport(context), phase: null };
  }
  if (context && typeof context === 'object') {
    const c = /** @type {any} */ (context);
    const phase = typeof c.phase === 'string' ? PHASE_ALIASES[c.phase.trim().toLowerCase()] || null : null;
    return { transport: normalizeTransport(c.transport), phase: /** @type {ErrorPhase|null} */ (phase) };
  }
  return { transport: 'serial', phase: null };
}

/**
 * Extracts `{ name, message }` from anything that may have been thrown.
 * @param {unknown} err
 */
function errorParts(err) {
  let name = '';
  let message = '';
  let code = '';
  if (err == null) return { name, message, code, rawName: name };
  if (typeof err === 'string') {
    message = err;
  } else if (typeof err === 'object' || typeof err === 'function') {
    const e = /** @type {any} */ (err);
    try {
      name = typeof e.name === 'string' ? e.name : '';
    } catch {
      name = ''; // throwing getter
    }
    try {
      message = typeof e.message === 'string' ? e.message : '';
    } catch {
      message = '';
    }
    try {
      code = typeof e.code === 'string' ? e.code : ''; // DOMException codes are numbers
    } catch {
      code = '';
    }
  } else {
    try {
      message = String(err);
    } catch {
      message = '';
    }
  }
  const rawName = name;
  if ((name === '' || name === 'Error') && message) {
    for (const [re, inferred] of MESSAGE_NAME_HINTS) {
      if (re.test(message)) {
        name = inferred;
        break;
      }
    }
  }
  return { name, message, code, rawName };
}

/** Project error codes ('NO_DATA', 'DISCONNECTED', 'UNABLE_TO_CONNECT'...). */
const PROJECT_CODE_RE = /^[A-Z][A-Z0-9_]*$/;

/**
 * Shortens a technical message for display.
 * @param {string} message
 */
function technicalDetail(message) {
  const clean = String(message).replace(/\s+/g, ' ').trim();
  return clean.length > 160 ? `${clean.slice(0, 157)}...` : clean;
}

/**
 * Classifies an error into a stable code and an actionable pt-BR message.
 * @param {unknown} err
 * @param {ErrorContext} [context]
 * @returns {{ code: string, message: string }}
 */
function classifyError(err, context) {
  if (isTransportError(err)) {
    const te = /** @type {TransportError} */ (err);
    return { code: te.code, message: te.message };
  }
  const { transport, phase } = normalizeContext(context);
  const { name, message, code, rawName } = errorParts(err);

  // Errors of this project's other layers ({ code: 'NO_DATA', message } from the ELM parser,
  // Errors with code 'DISCONNECTED'...) already carry a pt-BR message: pass them through.
  if ((rawName === '' || rawName === 'Error') && PROJECT_CODE_RE.test(code) && message.trim() !== '') {
    return { code, message };
  }

  switch (name) {
    case 'NotFoundError': {
      if (/adapter not available|low energy not available|bluetooth (?:is )?(?:turned )?off|radio is off/i.test(message)) {
        return { code: ERROR_CODES.BLUETOOTH_OFF, message: MSG.bluetoothOff };
      }
      if (/denied|permission (?:has been )?blocked|not allowed to scan/i.test(message)) {
        return { code: ERROR_CODES.PERMISSION_DENIED, message: MSG.permission };
      }
      if (/globally disabled|disabled web bluetooth|enterprise policy|policy has disabled/i.test(message)) {
        return { code: ERROR_CODES.NOT_SUPPORTED, message: MSG.apiDisabled };
      }
      if (/no (?:services?|characteristics?|descriptors?)\b|matching uuid/i.test(message) || phase === 'open' || phase === 'io') {
        return { code: ERROR_CODES.NO_SERVICE, message: MSG.noService };
      }
      return { code: ERROR_CODES.NO_DEVICE, message: MSG.noDevice + MSG.noDeviceHint[transport] };
    }
    case 'SecurityError':
      if (/user gesture|user activation|transient activation/i.test(message)) {
        return { code: ERROR_CODES.SECURITY, message: MSG.userGesture };
      }
      return { code: ERROR_CODES.SECURITY, message: MSG.security };
    case 'NotAllowedError':
      return { code: ERROR_CODES.PERMISSION_DENIED, message: MSG.permission };
    case 'InvalidStateError':
      return { code: ERROR_CODES.IN_USE, message: transport === 'ble' ? MSG.bleBusy : MSG.inUse };
    case 'NetworkError':
      if (phase === 'io') return { code: ERROR_CODES.DISCONNECTED, message: MSG.linkLost[transport] };
      return { code: ERROR_CODES.CONNECT_FAILED, message: MSG.connectFailed[transport] };
    case 'NotSupportedError':
      return { code: ERROR_CODES.NOT_SUPPORTED, message: transport === 'ble' ? MSG.bleNotSupported : MSG.notSupported };
    case 'AbortError':
      return { code: ERROR_CODES.ABORTED, message: MSG.aborted };
    case 'TimeoutError':
      return { code: ERROR_CODES.TIMEOUT, message: MSG.timeout };
    case 'BreakError':
    case 'FramingError':
    case 'ParityError':
    case 'BufferOverrunError':
      return { code: ERROR_CODES.IO_ERROR, message: MSG.lineError };
    case 'InvalidModificationError':
      return { code: ERROR_CODES.IO_ERROR, message: MSG.tooLong };
    case 'UnknownError':
      return { code: ERROR_CODES.UNKNOWN, message: MSG.unknownSystem };
    case 'TypeError':
    case 'RangeError':
      return { code: ERROR_CODES.INVALID_CONFIG, message: MSG.invalidConfig };
    default:
      return {
        code: ERROR_CODES.UNKNOWN,
        message: message ? `${MSG.unexpected} Detalhe técnico: ${technicalDetail(message)}` : MSG.unexpected,
      };
  }
}

/**
 * Maps any error thrown by Web Serial / Web Bluetooth (DOMException names such as NotFoundError,
 * NetworkError, SecurityError, InvalidStateError, BreakError…) to an actionable pt-BR message.
 * Messages that are already user-facing pass through unchanged: a {@link TransportError}, and
 * errors of the other layers that carry an upper-case string `code` (e.g. `{ code: 'NO_DATA',
 * message: 'pt-BR…' }` from the ELM parser, or an Error with `code: 'DISCONNECTED'`).
 *
 * @param {unknown} err Anything that was thrown (DOMException, Error, string, null...).
 * @param {ErrorContext} [context] Which transport and phase produced it; changes the advice
 *   (e.g. NetworkError on 'serial-bt' talks about pairing and the OBD socket LED).
 * @returns {string} pt-BR message for the user.
 */
export function friendlyError(err, context) {
  return classifyError(err, context).message;
}

/**
 * Contract alias: {@link friendlyError} for a Web Serial port of unknown type.
 * @param {unknown} err
 * @returns {string}
 */
export function friendlySerialError(err) {
  return friendlyError(err, 'serial');
}

/**
 * Wraps any error into a {@link TransportError} (pt-BR message, stable code, original in `cause`).
 * A TransportError passes through unchanged.
 * @param {unknown} err
 * @param {ErrorContext} [context]
 * @returns {TransportError}
 */
export function toTransportError(err, context) {
  if (isTransportError(err)) return /** @type {TransportError} */ (err);
  const { code, message } = classifyError(err, context);
  return new TransportError(message, { code, cause: err });
}

/**
 * Error for "the link dropped" (read loop died, Bluetooth disconnected, device unplugged).
 * @param {ErrorContext} [context]
 * @param {unknown} [cause] Original error, if any. Repeated serial line errors get a specific message.
 * @returns {TransportError}
 */
export function disconnectedError(context, cause) {
  const { transport } = normalizeContext(context);
  const { name } = errorParts(cause);
  const message = SERIAL_LINE_ERRORS.has(name) ? MSG.tooManyLineErrors : MSG.linkLost[transport];
  return new TransportError(message, { code: ERROR_CODES.DISCONNECTED, cause });
}

/**
 * Error for operations attempted while the transport is not open.
 * @returns {TransportError}
 */
export function notConnectedError() {
  return new TransportError(MSG.notConnected, { code: ERROR_CODES.DISCONNECTED });
}

/**
 * Error for an open() cancelled by close().
 * @returns {TransportError}
 */
export function abortedError() {
  return new TransportError(MSG.aborted, { code: ERROR_CODES.ABORTED });
}

/**
 * Error for "the link could not be opened" with the transport-specific advice.
 * @param {ErrorContext} [context]
 * @param {unknown} [cause]
 * @returns {TransportError}
 */
export function connectFailedError(context, cause) {
  const { transport } = normalizeContext(context);
  return new TransportError(MSG.connectFailed[transport], { code: ERROR_CODES.CONNECT_FAILED, cause });
}

/**
 * Name of a thrown value ('NetworkError', 'NotFoundError'...). Errors without a meaningful name
 * get one inferred from well-known browser messages (e.g. "No port selected by the user." →
 * 'NotFoundError'). Returns '' when unknown.
 * @param {unknown} err
 * @returns {string}
 */
export function errorName(err) {
  return errorParts(err).name;
}

/**
 * True for Web Serial read errors after which the port re-creates its readable stream
 * (BreakError, FramingError, ParityError, BufferOverrunError; UnknownError is also non-fatal
 * per the spec). NetworkError (device lost) is fatal.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isRecoverableReadError(err) {
  const { name } = errorParts(err);
  return SERIAL_LINE_ERRORS.has(name) || name === 'UnknownError';
}

// ---------------------------------------------------------------------------------------------
// Chunking
// ---------------------------------------------------------------------------------------------

/**
 * @param {unknown} size
 * @param {string} fn
 */
function assertChunkSize(size, fn) {
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) {
    throw new RangeError(`${fn}: size must be a positive integer, got ${String(size)}`);
  }
}

/**
 * Splits a string into pieces of at most `size` characters (Unicode code points: surrogate
 * pairs are never split). `null`/`undefined`/'' → `[]`; other values are converted with String().
 * @param {unknown} str
 * @param {number} size Positive integer.
 * @returns {string[]}
 * @throws {RangeError} when `size` is not a positive integer.
 */
export function chunkString(str, size) {
  assertChunkSize(size, 'chunkString');
  if (str == null) return [];
  const s = typeof str === 'string' ? str : String(str);
  if (s.length === 0) return [];
  if (s.length <= size) return [s];
  const out = [];
  let current = '';
  let count = 0;
  for (const ch of s) {
    current += ch;
    count += 1;
    if (count === size) {
      out.push(current);
      current = '';
      count = 0;
    }
  }
  if (current) out.push(current);
  return out;
}

/**
 * Splits bytes into independent `Uint8Array` copies of at most `size` bytes.
 * Accepts a Uint8Array/ArrayBufferView/ArrayBuffer, an array of numbers (masked to 0..255)
 * or a string (UTF-8 encoded). `null`/`undefined`/empty → `[]`.
 * @param {Uint8Array | ArrayBufferView | ArrayBuffer | ArrayLike<number> | string | null | undefined} bytes
 * @param {number} size Positive integer (20 for BLE without a negotiated MTU).
 * @returns {Uint8Array[]}
 * @throws {RangeError} when `size` is not a positive integer.
 */
export function chunkBytes(bytes, size) {
  assertChunkSize(size, 'chunkBytes');
  if (bytes == null) return [];
  /** @type {Uint8Array} */
  let view;
  if (typeof bytes === 'string') view = new TextEncoder().encode(bytes);
  else if (bytes instanceof Uint8Array) view = bytes;
  else if (ArrayBuffer.isView(bytes)) view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  else if (bytes instanceof ArrayBuffer) view = new Uint8Array(bytes);
  else if (typeof bytes === 'object' && typeof (/** @type {any} */ (bytes).length) === 'number') {
    view = Uint8Array.from(/** @type {ArrayLike<number>} */ (bytes), (b) => Number(b) & 0xff);
  } else return [];
  const out = [];
  for (let i = 0; i < view.length; i += size) out.push(view.slice(i, i + size));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Device labels
// ---------------------------------------------------------------------------------------------

/** @param {unknown} n */
function isUint16(n) {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffff;
}

/** @param {number} n */
function hex4(n) {
  return n.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Describes a Web Serial port from `port.getInfo()`.
 * - Bluetooth (any `bluetoothServiceClassId`) → `{ label: 'Adaptador Bluetooth', transport: 'serial-bt' }`
 * - USB → `{ label: 'USB 0403:6001', transport: 'serial-usb' }` (uppercase hex vendor:product)
 * - anything else (native COM port, OS-mapped Bluetooth port on old Chrome) → `{ label: 'Porta serial', transport: 'serial' }`
 * @param {unknown} info Result of `SerialPort.getInfo()` (may be null/garbage).
 * @returns {{ label: string, transport: TransportContext }}
 */
export function describeSerialPort(info) {
  const i = info && typeof info === 'object' ? /** @type {any} */ (info) : {};
  const bt = i.bluetoothServiceClassId;
  if ((typeof bt === 'string' && bt.trim() !== '') || (typeof bt === 'number' && Number.isFinite(bt))) {
    return { label: 'Adaptador Bluetooth', transport: 'serial-bt' };
  }
  if (isUint16(i.usbVendorId)) {
    const vendor = hex4(i.usbVendorId);
    const label = isUint16(i.usbProductId) ? `USB ${vendor}:${hex4(i.usbProductId)}` : `USB ${vendor}`;
    return { label, transport: 'serial-usb' };
  }
  return { label: 'Porta serial', transport: 'serial' };
}

/**
 * Cleans a Bluetooth device name for display: removes control characters, collapses
 * whitespace and limits the length (in code points). Non-strings → ''.
 * @param {unknown} name
 * @param {number} [maxLength=40]
 * @returns {string}
 */
export function sanitizeDeviceName(name, maxLength = 40) {
  if (typeof name !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f�]/g, '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  const max = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 40;
  return chars.length > max ? chars.slice(0, max).join('').trimEnd() : clean;
}

// ---------------------------------------------------------------------------------------------
// Environment detection (pure: the caller passes the user agent and feature flags)
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {Object} UADataLike  Subset of `navigator.userAgentData` (User-Agent Client Hints).
 * @property {string} [platform]  e.g. 'Android', 'Windows', 'macOS', 'Linux', 'Chrome OS'
 * @property {boolean} [mobile]
 * @property {Array<{ brand: string, version: string }>} [brands]
 */

/** @param {unknown} ua */
function uaString(ua) {
  return typeof ua === 'string' ? ua : '';
}

/** @param {unknown} uaData @returns {UADataLike} */
function uaDataObject(uaData) {
  return uaData && typeof uaData === 'object' ? /** @type {UADataLike} */ (uaData) : {};
}

/**
 * True when the user agent is Android (also in Chrome's "desktop site" mode when
 * `uaData.platform` is 'Android').
 * @param {unknown} ua `navigator.userAgent`
 * @param {UADataLike} [uaData] optional `navigator.userAgentData`
 * @returns {boolean}
 */
export function isAndroid(ua, uaData) {
  const d = uaDataObject(uaData);
  if (typeof d.platform === 'string' && /^android$/i.test(d.platform.trim())) return true;
  const s = uaString(ua);
  return /Android/i.test(s) && !/Windows Phone/i.test(s);
}

/**
 * True for iPhone / iPad / iPod. iPadOS 13+ reports a Mac user agent: pass
 * `navigator.maxTouchPoints` to tell an iPad (touch points > 1) from a Mac.
 * @param {unknown} ua `navigator.userAgent`
 * @param {number} [maxTouchPoints] `navigator.maxTouchPoints`
 * @returns {boolean}
 */
export function isIOS(ua, maxTouchPoints) {
  const s = uaString(ua);
  if (/Windows Phone|Android/i.test(s)) return false;
  if (/iPhone|iPad|iPod/i.test(s)) return true;
  return /Macintosh/i.test(s) && typeof maxTouchPoints === 'number' && maxTouchPoints > 1;
}

/**
 * Major version of the Chromium engine from the `Chrome/<n>` (or `Chromium/<n>`) token,
 * e.g. 142. `null` when absent — Firefox, Safari and Chrome on iOS (`CriOS`, a WebKit browser).
 * @param {unknown} ua `navigator.userAgent`
 * @returns {number|null}
 */
export function chromeMajor(ua) {
  const m = /Chrom(?:e|ium)\/(\d{1,4})(?:[.\s;)]|$)/.exec(uaString(ua));
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** In-app browsers (WebViews of social/messaging apps). */
const IN_APP_RE = /FBAN|FBAV|FB_IAB|Instagram|\bLine\/|MicroMessenger|\bGSA\/|musical_ly|TikTok|Snapchat|Twitter for/i;

/** Other Chromium-based browsers that identify themselves in the UA string. */
const OTHER_CHROMIUM = [
  [/YaBrowser\/(\d+)/, 'Yandex Browser'],
  [/MiuiBrowser\/(\d+)/, 'Mi Browser'],
  [/HuaweiBrowser\/(\d+)/, 'Huawei Browser'],
  [/UCBrowser\/(\d+)/, 'UC Browser'],
  [/Vivaldi\/(\d+)/, 'Vivaldi'],
  [/DuckDuckGo\/(\d+)/, 'DuckDuckGo'],
  [/Brave(?:\/| Chrome\/)(\d+)/, 'Brave'],
];

const BROWSER_NAMES = Object.freeze({
  chrome: 'Google Chrome',
  edge: 'Microsoft Edge',
  opera: 'Opera',
  samsung: 'Samsung Internet',
  firefox: 'Firefox',
  safari: 'Safari',
  webview: 'navegador interno de outro app',
  chromium: 'Chromium',
  unknown: 'navegador desconhecido',
});

const BLINK_BROWSERS = new Set(['chrome', 'edge', 'opera', 'chromium']);
const DESKTOP_PLATFORMS = new Set(['windows', 'macos', 'linux', 'chromeos']);

/**
 * @param {string} browser
 * @param {RegExpExecArray|null} match
 * @param {string} engine
 * @param {string} [name]
 */
function browserResult(browser, match, engine, name) {
  let version = null;
  if (match) {
    const raw = match.slice(1).find((g) => typeof g === 'string');
    const n = raw === undefined ? NaN : Number.parseInt(raw, 10);
    version = Number.isFinite(n) && n > 0 ? n : null;
  }
  return { browser, browserName: name || BROWSER_NAMES[browser] || BROWSER_NAMES.unknown, version, engine };
}

/**
 * @param {string} s user agent
 * @param {string} platform
 * @param {UADataLike} uaData
 */
function detectBrowser(s, platform, uaData) {
  let m;
  if (platform === 'ios') {
    // On iOS every browser is WebKit; report the brand anyway.
    if ((m = /CriOS\/(\d+)/.exec(s))) return browserResult('chrome', m, 'webkit');
    if ((m = /FxiOS\/(\d+)/.exec(s))) return browserResult('firefox', m, 'webkit');
    if ((m = /EdgiOS\/(\d+)/.exec(s))) return browserResult('edge', m, 'webkit');
    if ((m = /OPiOS\/(\d+)|OPT\/(\d+)/.exec(s))) return browserResult('opera', m, 'webkit');
    if (IN_APP_RE.test(s)) return browserResult('webview', null, 'webkit');
    if ((m = /Version\/(\d+)[\d.]*.*Safari\//.exec(s))) return browserResult('safari', m, 'webkit');
    return browserResult('webview', null, 'webkit');
  }
  if ((m = /(?:Firefox|FxiOS)\/(\d+)/.exec(s))) return browserResult('firefox', m, 'gecko');
  if ((m = /SamsungBrowser\/(\d+)/.exec(s))) return browserResult('samsung', m, 'blink');
  if ((m = /\bEdge\/(\d+)/.exec(s))) return browserResult('edge', m, 'edgehtml'); // legacy EdgeHTML
  if ((m = /\bEdg(?:A|iOS)?\/(\d+)/.exec(s))) return browserResult('edge', m, 'blink');
  if ((m = /\bOPR\/(\d+)|\bOpera[/ ](\d+)/.exec(s))) return browserResult('opera', m, 'blink');
  if (IN_APP_RE.test(s)) return browserResult('webview', /Chrome\/(\d+)/.exec(s), 'blink');
  for (const [re, name] of OTHER_CHROMIUM) {
    if ((m = /** @type {RegExp} */ (re).exec(s))) return browserResult('chromium', m, 'blink', /** @type {string} */ (name));
  }
  // Android System WebView: "; wv)" marker, or the legacy "Version/4.0 ... Chrome/" layout.
  if (platform === 'android' && (/;\s*wv\)/.test(s) || /Version\/\d+\.\d+.*Chrome\//.test(s))) {
    return browserResult('webview', /Chrome\/(\d+)/.exec(s), 'blink');
  }
  if ((m = /(?:Headless)?Chrome\/(\d+)/.exec(s))) {
    const result = browserResult('chrome', m, 'blink');
    const brands = Array.isArray(uaData.brands)
      ? uaData.brands.map((b) => (b && typeof b.brand === 'string' ? b.brand : ''))
      : [];
    if (brands.includes('Microsoft Edge')) return { ...result, browser: 'edge', browserName: BROWSER_NAMES.edge };
    if (brands.includes('Opera')) return { ...result, browser: 'opera', browserName: BROWSER_NAMES.opera };
    if (brands.includes('Brave')) return { ...result, browser: 'chromium', browserName: 'Brave' };
    return result;
  }
  if ((m = /Chromium\/(\d+)/.exec(s))) return browserResult('chromium', m, 'blink');
  if ((m = /Version\/(\d+)[\d.]*.*Safari\//.exec(s))) return browserResult('safari', m, 'webkit');
  return browserResult('unknown', null, 'unknown');
}

/**
 * @param {string} s
 * @param {UADataLike} uaData
 * @param {number|undefined} maxTouchPoints
 */
function detectPlatform(s, uaData, maxTouchPoints) {
  if (/Windows Phone/i.test(s)) return 'unknown';
  if (isAndroid(s, uaData)) return 'android';
  if (isIOS(s, maxTouchPoints)) return 'ios';
  if (/\bCrOS\b/.test(s)) return 'chromeos';
  if (/Windows NT|Win64|Win32|WOW64/i.test(s)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(s)) return 'macos';
  if (/Linux|X11|FreeBSD|OpenBSD/i.test(s)) return 'linux';
  const p = typeof uaData.platform === 'string' ? uaData.platform.trim().toLowerCase() : '';
  if (p === 'windows') return 'windows';
  if (p === 'macos') return 'macos';
  if (p === 'linux') return 'linux';
  if (p === 'chrome os' || p === 'chromeos') return 'chromeos';
  return 'unknown';
}

/**
 * Feature inference used only when the caller does not pass `hasSerial`.
 * @param {string} platform @param {string} browser @param {number|null} chromeVersion
 */
function inferSerial(platform, browser, chromeVersion) {
  if (chromeVersion == null) return false;
  if (platform === 'android') return browser === 'chrome' && chromeVersion >= MIN_CHROME_ANDROID_SERIAL;
  if (DESKTOP_PLATFORMS.has(platform)) {
    return (browser === 'chrome' || browser === 'edge' || browser === 'opera') && chromeVersion >= MIN_CHROME_DESKTOP_SERIAL;
  }
  return false;
}

/**
 * Feature inference used only when the caller does not pass `hasBluetooth`.
 * Linux needs a flag for Web Bluetooth, so it is not inferred there.
 * @param {string} platform @param {string} browser @param {number|null} chromeVersion
 */
function inferBle(platform, browser, chromeVersion) {
  if (chromeVersion == null) return false;
  const blink = browser === 'chrome' || browser === 'edge' || browser === 'opera';
  if (platform === 'android') return browser === 'chrome' && chromeVersion >= 56;
  if (platform === 'windows') return blink && chromeVersion >= 70;
  if (platform === 'macos' || platform === 'chromeos') return blink && chromeVersion >= 56;
  return false;
}

/**
 * @typedef {Object} EnvironmentInfo
 * @property {'android'|'ios'|'windows'|'macos'|'linux'|'chromeos'|'unknown'} platform
 * @property {'chrome'|'edge'|'opera'|'samsung'|'firefox'|'safari'|'webview'|'chromium'|'unknown'} browser
 *   Brand (on iOS 'chrome' means Chrome for iOS, which is WebKit — see `engine`).
 * @property {string} browserName       Display name, e.g. 'Google Chrome', 'Samsung Internet'.
 * @property {number|null} version      Major version of the browser brand (from its own UA token).
 * @property {number|null} chromeVersion Major version of the Chromium engine (`Chrome/` token), or null.
 * @property {'blink'|'webkit'|'gecko'|'edgehtml'|'unknown'} engine
 * @property {boolean} mobile
 * @property {boolean|null} secureContext `isSecureContext` as given (null = unknown).
 * @property {boolean} canSerial  Web Serial usable: Bluetooth Classic SPP adapters (Android 138+/desktop) and USB/COM.
 * @property {boolean} canBle     Web Bluetooth usable: BLE adapters.
 * @property {'ok'|'warning'|'error'} level  ok = serial works; warning = only BLE; error = nothing (simulator only).
 * @property {'serial-bt'|'serial-any'|'ble'|'sim'} suggestedMethod  Connection method to preselect.
 * @property {string} advice      pt-BR, actionable.
 */

/**
 * Describes what this browser/OS can do with an ELM327 adapter and what the user should do.
 *
 * Pure: pass the user agent and the feature flags measured in the browser
 * (see {@link environmentInputs}). When `hasSerial` / `hasBluetooth` are omitted they are
 * inferred from the user agent (Android Chrome >= 138, desktop Chrome/Edge/Opera >= 89...).
 *
 * @param {Object} [input]
 * @param {string} [input.ua]             `navigator.userAgent`
 * @param {boolean} [input.hasSerial]     `!!navigator.serial`
 * @param {boolean} [input.hasBluetooth]  `!!navigator.bluetooth`
 * @param {boolean} [input.secureContext] `window.isSecureContext`
 * @param {number} [input.maxTouchPoints] `navigator.maxTouchPoints` (iPad detection)
 * @param {UADataLike} [input.uaData]     `navigator.userAgentData`
 * @returns {EnvironmentInfo}
 */
export function describeEnvironment(input) {
  const { ua, hasSerial, hasBluetooth, secureContext, maxTouchPoints, uaData } =
    input && typeof input === 'object' ? input : /** @type {any} */ ({});
  const s = uaString(ua);
  const d = uaDataObject(uaData);
  const touch = typeof maxTouchPoints === 'number' ? maxTouchPoints : undefined;
  const platform = /** @type {EnvironmentInfo['platform']} */ (detectPlatform(s, d, touch));
  const { browser, browserName, version, engine } = detectBrowser(s, platform, d);
  const chromeVersion = platform === 'ios' ? null : chromeMajor(s);
  const secure = typeof secureContext === 'boolean' ? secureContext : null;
  const insecure = secure === false;

  const canSerial = !insecure && (typeof hasSerial === 'boolean' ? hasSerial : inferSerial(platform, browser, chromeVersion));
  const canBle = !insecure && (typeof hasBluetooth === 'boolean' ? hasBluetooth : inferBle(platform, browser, chromeVersion));
  const level = canSerial ? 'ok' : canBle ? 'warning' : 'error';
  const mobile = platform === 'android' || platform === 'ios' || d.mobile === true || /Mobi/.test(s);

  /** @type {EnvironmentInfo['suggestedMethod']} */
  let suggestedMethod = 'sim';
  if (canSerial) suggestedMethod = platform === 'android' ? 'serial-bt' : 'serial-any';
  else if (canBle) suggestedMethod = 'ble';

  const info = {
    platform,
    browser: /** @type {EnvironmentInfo['browser']} */ (browser),
    browserName,
    version,
    chromeVersion,
    engine: /** @type {EnvironmentInfo['engine']} */ (engine),
    mobile,
    secureContext: secure,
    canSerial,
    canBle,
    level: /** @type {EnvironmentInfo['level']} */ (level),
    suggestedMethod,
    advice: '',
  };
  info.advice = buildAdvice(info) + (level === 'error' ? SIM_HINT : '');
  return info;
}

/**
 * pt-BR advice for {@link describeEnvironment} (without the simulator hint).
 * @param {Omit<EnvironmentInfo, 'advice'>} env
 * @returns {string}
 */
function buildAdvice(env) {
  const { platform, browser, browserName, chromeVersion, canSerial, canBle, secureContext } = env;
  const bleNote = canBle ? ' Adaptadores BLE (Bluetooth Low Energy) podem ser usados neste navegador.' : '';
  const useChrome =
    platform === 'android' || platform === 'unknown'
      ? 'Abra este endereço no Google Chrome.'
      : 'No computador, use o Google Chrome ou o Microsoft Edge.';

  if (platform === 'ios') {
    const base =
      'No iPhone e no iPad não é possível usar adaptadores Bluetooth Classic (como o ELM327 azul comum): o iOS não permite esse tipo de conexão em nenhum navegador. Use um celular Android com o Google Chrome ou um computador com Chrome ou Edge.';
    return canBle ? base + bleNote : `${base} Adaptadores BLE só funcionam em navegadores com Web Bluetooth, como o Bluefy.`;
  }

  if (canSerial) {
    if (platform === 'android') {
      return 'Tudo pronto: pareie o adaptador nas configurações de Bluetooth do Android (a senha costuma ser 1234 ou 0000) e depois conecte por aqui.';
    }
    if (DESKTOP_PLATFORMS.has(platform)) {
      return 'Tudo pronto: conecte o adaptador USB ou pareie o adaptador Bluetooth nas configurações do sistema e depois conecte por aqui.';
    }
    return 'Tudo pronto: este navegador permite a conexão serial com o adaptador.';
  }

  if (browser === 'firefox') {
    return `O Firefox não suporta a conexão com o adaptador (nem por Bluetooth nem pela porta serial). ${useChrome}`;
  }
  if (browser === 'samsung') {
    return `O Samsung Internet não suporta a conexão com adaptadores Bluetooth Classic, como o ELM327 azul comum. Abra este endereço no Google Chrome.${bleNote}`;
  }
  if (browser === 'safari') {
    return `O Safari não suporta a conexão com o adaptador. ${useChrome}${bleNote}`;
  }
  if (browser === 'webview') {
    return 'Este é o navegador interno de outro app e ele não acessa o Bluetooth nem a porta serial. Abra este endereço no Google Chrome (no menu do app, escolha "Abrir no navegador" ou "Abrir no Chrome").';
  }

  const https =
    'Abra o app por um endereço HTTPS (ou por localhost no computador): o navegador só libera Bluetooth e porta serial em páginas seguras.';

  if (platform === 'android') {
    if (browser === 'chrome') {
      if (chromeVersion == null || chromeVersion < MIN_CHROME_ANDROID_SERIAL) {
        const yours = chromeVersion != null ? `, e o seu é o ${chromeVersion}` : '';
        return (
          `Atualize o Google Chrome pela Play Store: a conexão com adaptadores Bluetooth Classic (como o ELM327 azul comum) precisa do Chrome ${MIN_CHROME_ANDROID_SERIAL} ou mais novo${yours}.` +
          (secureContext === false ? ` Depois, ${https.charAt(0).toLowerCase()}${https.slice(1)}` : bleNote)
        );
      }
      if (secureContext === false) return https;
      return `O Chrome não liberou a conexão serial nesta página. Atualize o Chrome e confira se o endereço começa com https://.${bleNote}`;
    }
    if (secureContext === false && BLINK_BROWSERS.has(browser)) return https;
    return `Este navegador (${browserName}) não suporta a conexão com adaptadores Bluetooth Classic, como o ELM327 azul comum. Abra este endereço no Google Chrome (versão ${MIN_CHROME_ANDROID_SERIAL} ou mais nova).${bleNote}`;
  }

  if (secureContext === false && BLINK_BROWSERS.has(browser)) return https;

  if (DESKTOP_PLATFORMS.has(platform)) {
    if (BLINK_BROWSERS.has(browser) && chromeVersion != null && chromeVersion < MIN_CHROME_DESKTOP_SERIAL) {
      return `Atualize o navegador: a conexão serial precisa do Chrome ou do Edge na versão ${MIN_CHROME_DESKTOP_SERIAL} ou mais nova.${bleNote}`;
    }
    if (BLINK_BROWSERS.has(browser)) {
      return `Este navegador (${browserName}) não liberou a conexão serial. No computador, use o Google Chrome ou o Microsoft Edge atualizados.${bleNote}`;
    }
    return `Este navegador não suporta a conexão com o adaptador. No computador, use o Google Chrome ou o Microsoft Edge.${bleNote}`;
  }

  return `Não foi possível confirmar se este navegador consegue conectar ao adaptador. Use o Google Chrome no Android (versão ${MIN_CHROME_ANDROID_SERIAL} ou mais nova) ou o Chrome/Edge no computador.${bleNote}`;
}

/**
 * Collects the inputs of {@link describeEnvironment} from browser objects passed in by the
 * caller (pure: it only reads properties of its arguments). Usage in the browser:
 * `describeEnvironment(environmentInputs(navigator, window))`.
 * @param {any} nav    `navigator` (or a look-alike); null/undefined allowed.
 * @param {any} [scope] global scope providing `isSecureContext` (e.g. `window`).
 * @returns {{ ua: string, uaData: UADataLike|undefined, maxTouchPoints: number|undefined,
 *   hasSerial: boolean, hasBluetooth: boolean, secureContext: boolean|undefined }}
 */
export function environmentInputs(nav, scope) {
  const n = nav && typeof nav === 'object' ? nav : {};
  const g = scope && typeof scope === 'object' ? scope : {};
  /** @type {UADataLike|undefined} */
  let uaData;
  try {
    const d = n.userAgentData;
    if (d && typeof d === 'object') {
      uaData = {
        platform: typeof d.platform === 'string' ? d.platform : undefined,
        mobile: typeof d.mobile === 'boolean' ? d.mobile : undefined,
        brands: Array.isArray(d.brands) ? d.brands.map((b) => ({ brand: String(b?.brand ?? ''), version: String(b?.version ?? '') })) : [],
      };
    }
  } catch {
    uaData = undefined;
  }
  let hasSerial = false;
  let hasBluetooth = false;
  try {
    hasSerial = !!(n.serial && typeof n.serial.requestPort === 'function');
    hasBluetooth = !!(n.bluetooth && typeof n.bluetooth.requestDevice === 'function');
  } catch {
    /* ignore exotic navigator objects */
  }
  return {
    ua: typeof n.userAgent === 'string' ? n.userAgent : '',
    uaData,
    maxTouchPoints: typeof n.maxTouchPoints === 'number' ? n.maxTouchPoints : undefined,
    hasSerial,
    hasBluetooth,
    secureContext: typeof g.isSecureContext === 'boolean' ? g.isSecureContext : undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// Async helpers
// ---------------------------------------------------------------------------------------------

/**
 * Resolves after `ms` milliseconds (non-finite or negative → next macrotask).
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function delay(ms) {
  const t = Number.isFinite(ms) && ms > 0 ? ms : 0;
  return new Promise((resolve) => setTimeout(resolve, t));
}

/**
 * Runs `task` (a promise or a function returning a value/promise; synchronous throws become
 * rejections) and rejects if it does not settle within `ms`. The underlying operation is not
 * cancelled. `ms` = Infinity (or non-finite) disables the timeout.
 * @template T
 * @param {Promise<T> | (() => T | Promise<T>)} task
 * @param {number} ms
 * @param {(() => unknown) | Error} [onTimeout] Error (or factory) used on timeout; defaults to a
 *   TIMEOUT {@link TransportError}.
 * @returns {Promise<T>}
 */
export function withTimeout(task, ms, onTimeout) {
  return new Promise((resolve, reject) => {
    let done = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    const finish = (/** @type {Function} */ fn, /** @type {unknown} */ value) => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      fn(value);
    };
    /** @type {Promise<T>} */
    let p;
    try {
      p = Promise.resolve(typeof task === 'function' ? /** @type {Function} */ (task)() : task);
    } catch (err) {
      finish(reject, err);
      return;
    }
    if (Number.isFinite(ms)) {
      timer = setTimeout(() => {
        let err;
        try {
          err = typeof onTimeout === 'function' ? onTimeout() : onTimeout;
        } catch (e) {
          err = e;
        }
        if (!(err instanceof Error)) err = new TransportError(MSG.timeout, { code: ERROR_CODES.TIMEOUT });
        finish(reject, err);
      }, Math.max(0, ms));
    }
    p.then(
      (v) => finish(resolve, v),
      (e) => finish(reject, e),
    );
  });
}

/**
 * Waits for `task` to settle, but at most `ms` milliseconds. Never rejects, never hangs.
 * @param {Promise<unknown> | (() => unknown) | null | undefined} task
 * @param {number} ms
 * @returns {Promise<{ status: 'fulfilled', value: unknown } | { status: 'rejected', reason: unknown } | { status: 'timeout' }>}
 */
export function settleWithin(task, ms) {
  const sentinel = new TransportError(MSG.timeout, { code: ERROR_CODES.TIMEOUT });
  return withTimeout(task, ms, () => sentinel).then(
    (value) => ({ status: /** @type {'fulfilled'} */ ('fulfilled'), value }),
    (reason) =>
      reason === sentinel
        ? { status: /** @type {'timeout'} */ ('timeout') }
        : { status: /** @type {'rejected'} */ ('rejected'), reason },
  );
}

/**
 * Calls a user callback, isolating its exceptions (reported to `console.error`) so that a bug in
 * a consumer never breaks a transport's read loop.
 * @param {Function|null|undefined} fn
 * @param {...unknown} args
 * @returns {void}
 */
export function safeInvoke(fn, ...args) {
  if (typeof fn !== 'function') return;
  try {
    fn(...args);
  } catch (err) {
    try {
      globalThis.console?.error?.('[transporte] erro no callback:', err);
    } catch {
      /* ignore */
    }
  }
}

/**
 * @typedef {Object} Receiver
 * @property {(fn: ((chunk: string) => void) | null | undefined) => void} set
 *   Replaces the single receiver; flushes the backlog to it synchronously. Non-functions detach.
 * @property {(chunk: string) => void} emit  Delivers to the receiver, or buffers when there is none.
 * @property {() => void} clear              Drops the backlog.
 * @property {number} buffered               Characters waiting in the backlog.
 */

/**
 * Single-receiver text channel with a bounded backlog: data that arrives while no receiver is
 * registered is kept (newest `maxBuffered` characters) and delivered when one is set.
 * Receiver exceptions are isolated with {@link safeInvoke}.
 * @param {{ maxBuffered?: number }} [options]
 * @returns {Receiver}
 */
export function createReceiver(options) {
  const maxBuffered = options && typeof options === 'object' ? options.maxBuffered : undefined;
  const max = typeof maxBuffered === 'number' && Number.isInteger(maxBuffered) && maxBuffered > 0 ? maxBuffered : 65536;
  /** @type {((chunk: string) => void) | null} */
  let handler = null;
  let backlog = '';
  return {
    set(fn) {
      handler = typeof fn === 'function' ? fn : null;
      if (handler && backlog) {
        const pending = backlog;
        backlog = '';
        safeInvoke(handler, pending);
      }
    },
    emit(chunk) {
      if (typeof chunk !== 'string' || chunk.length === 0) return;
      if (handler) {
        safeInvoke(handler, chunk);
        return;
      }
      backlog += chunk;
      if (backlog.length > max) backlog = backlog.slice(backlog.length - max);
    },
    clear() {
      backlog = '';
    },
    get buffered() {
      return backlog.length;
    },
  };
}
