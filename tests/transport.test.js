// Tests for the device transports (owner D): js/transport/util.js (pure helpers) plus
// behavioural tests of js/transport/serial.js and js/transport/ble.js against in-memory fakes
// of SerialPort / BluetoothDevice (Node 24 provides ReadableStream, WritableStream, EventTarget,
// TextEncoder/TextDecoder and DOMException). No browser, no network.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ERROR_CODES,
  MIN_CHROME_ANDROID_SERIAL,
  TransportError,
  isTransportError,
  friendlyError,
  friendlySerialError,
  toTransportError,
  disconnectedError,
  notConnectedError,
  abortedError,
  connectFailedError,
  errorName,
  isRecoverableReadError,
  normalizeTransportContext,
  chunkString,
  chunkBytes,
  describeSerialPort,
  sanitizeDeviceName,
  isAndroid,
  isIOS,
  chromeMajor,
  describeEnvironment,
  environmentInputs,
  delay,
  withTimeout,
  settleWithin,
  safeInvoke,
  createReceiver,
} from '../js/transport/util.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `predicate` until it is truthy (or fails the test after `timeout` ms). */
async function waitFor(predicate, { timeout = 2000, interval = 2, message = 'condition' } = {}) {
  const start = Date.now();
  for (;;) {
    if (predicate()) return;
    if (Date.now() - start > timeout) assert.fail(`timed out waiting for ${message}`);
    await sleep(interval);
  }
}

/** Runs `fn` with console.error silenced (transports report callback exceptions there). */
async function withSilentConsole(fn) {
  const original = console.error;
  const calls = [];
  console.error = (...args) => calls.push(args);
  try {
    await fn(calls);
  } finally {
    console.error = original;
  }
}

const ACCENTED = /[áàâãéêíóôõúç]/i;
/** Unaccented spellings that would betray an ASCII-only pt-BR message. */
const ASCII_FALLBACK = /\b(nao|conexao|possivel|voce|configuracoes|configuracao|permissao|servico|codigo|ja|atraves|invalida|ate|tambem)\b/i;

// =============================================================================================
// util.js — chunking
// =============================================================================================

describe('chunkString', () => {
  test('returns a single chunk when the text fits', () => {
    assert.deepEqual(chunkString('ATZ\r', 20), ['ATZ\r']);
    assert.deepEqual(chunkString('x'.repeat(20), 20), ['x'.repeat(20)]);
  });

  test('splits into pieces of at most `size` and preserves the content', () => {
    const text = '0123456789'.repeat(4) + 'ABCDE'; // 45 chars
    const chunks = chunkString(text, 20);
    assert.deepEqual(
      chunks.map((c) => c.length),
      [20, 20, 5],
    );
    assert.equal(chunks.join(''), text);
    assert.deepEqual(chunkString('abcdef', 2), ['ab', 'cd', 'ef']);
    assert.deepEqual(chunkString('abc', 1), ['a', 'b', 'c']);
  });

  test('never splits surrogate pairs', () => {
    assert.deepEqual(chunkString('😀😀😀', 2), ['😀😀', '😀']);
    assert.deepEqual(chunkString('a😀b', 1), ['a', '😀', 'b']);
  });

  test('empty, null and non-string input', () => {
    assert.deepEqual(chunkString('', 20), []);
    assert.deepEqual(chunkString(null, 20), []);
    assert.deepEqual(chunkString(undefined, 20), []);
    assert.deepEqual(chunkString(12345, 2), ['12', '34', '5']);
  });

  test('rejects invalid sizes with RangeError', () => {
    for (const size of [0, -1, 1.5, Number.NaN, Infinity, '20', null, undefined]) {
      assert.throws(() => chunkString('abc', /** @type {any} */ (size)), RangeError, `size ${String(size)}`);
    }
  });
});

describe('chunkBytes', () => {
  test('splits a Uint8Array into independent copies', () => {
    const bytes = Uint8Array.from({ length: 45 }, (_, i) => i);
    const chunks = chunkBytes(bytes, 20);
    assert.deepEqual(
      chunks.map((c) => c.length),
      [20, 20, 5],
    );
    assert.ok(chunks.every((c) => c instanceof Uint8Array));
    assert.deepEqual(Array.from(chunks[2]), [40, 41, 42, 43, 44]);
    chunks[0][0] = 99;
    assert.equal(bytes[0], 0, 'chunks must not alias the source buffer');
  });

  test('accepts arrays (masked to bytes), strings, ArrayBuffer and views', () => {
    assert.deepEqual(
      chunkBytes([0x41, 0x142, -1], 2).map((c) => Array.from(c)),
      [[0x41, 0x42], [0xff]],
    );
    assert.deepEqual(
      chunkBytes('ATZ\r', 20).map((c) => dec.decode(c)),
      ['ATZ\r'],
    );
    assert.deepEqual(
      chunkBytes(enc.encode('abcd').buffer, 3).map((c) => dec.decode(c)),
      ['abc', 'd'],
    );
    const view = new DataView(enc.encode('xxHELLOxx').buffer, 2, 5);
    assert.deepEqual(
      chunkBytes(view, 20).map((c) => dec.decode(c)),
      ['HELLO'],
    );
  });

  test('empty input and invalid sizes', () => {
    assert.deepEqual(chunkBytes(new Uint8Array(0), 20), []);
    assert.deepEqual(chunkBytes(null, 20), []);
    assert.deepEqual(chunkBytes(undefined, 20), []);
    assert.throws(() => chunkBytes(new Uint8Array(3), 0), RangeError);
  });
});

// =============================================================================================
// util.js — friendly errors
// =============================================================================================

/** Builds an error like the browser would throw it. */
function domError(name, message = '') {
  if (name === 'TypeError') return new TypeError(message);
  return new DOMException(message, name);
}

const ERROR_TABLE = [
  // [name, message, context, expected code, regexes the pt-BR message must match]
  ['NotFoundError', 'No port selected by the user.', 'serial-bt', 'NO_DEVICE', [/^Nenhum dispositivo foi escolhido\./, /pareie/, /1234 ou 0000/]],
  ['NotFoundError', 'No port selected by the user.', 'serial', 'NO_DEVICE', [/^Nenhum dispositivo foi escolhido\./, /cabo USB/]],
  ['NotFoundError', 'User cancelled the requestDevice() chooser.', 'ble', 'NO_DEVICE', [/^Nenhum dispositivo foi escolhido\./, /BLE/, /Classic/]],
  ['NotFoundError', 'Bluetooth adapter not available.', 'ble', 'BLUETOOTH_OFF', [/Bluetooth do aparelho está desligado/]],
  ['NotFoundError', 'User denied the browser permission to scan for Bluetooth devices.', 'ble', 'PERMISSION_DENIED', [/Dispositivos por perto/]],
  ['NotFoundError', 'Web Bluetooth API globally disabled.', 'ble', 'NOT_SUPPORTED', [/desativado/]],
  ['NotFoundError', 'No Services matching UUID 0000fff0-0000-1000-8000-00805f9b34fb found in Device.', { transport: 'ble', phase: 'open' }, 'NO_SERVICE', [/serviço de comunicação/]],
  [
    'NetworkError',
    'Failed to open serial port.',
    'serial-bt',
    'CONNECT_FAILED',
    [/^Não foi possível abrir a conexão Bluetooth\./, /ligado na tomada OBD/, /luz vermelha/, /pareado no celular/, /nenhum outro app \(Car Scanner, Torque\) está conectado nele/],
  ],
  ['NetworkError', 'Failed to open serial port.', 'serial-usb', 'CONNECT_FAILED', [/porta serial/, /cabo/, /outro programa/]],
  ['NetworkError', 'Failed to open serial port.', 'serial', 'CONNECT_FAILED', [/Não foi possível abrir a conexão com o adaptador/]],
  ['NetworkError', 'Bluetooth Device is no longer in range.', 'ble', 'CONNECT_FAILED', [/adaptador BLE/, /Car Scanner, Torque/]],
  ['NetworkError', 'The device has been lost.', { transport: 'serial-bt', phase: 'io' }, 'DISCONNECTED', [/caiu/]],
  ['NetworkError', 'The device has been lost.', { transport: 'serial-usb', phase: 'read' }, 'DISCONNECTED', [/desconectada/]],
  ['SecurityError', 'Access to the feature "serial" is disallowed by permissions policy.', 'serial', 'SECURITY', [/bloqueado pelo navegador/, /HTTPS/, /localhost/]],
  ['SecurityError', 'Must be handling a user gesture to show a permission request.', 'serial-bt', 'SECURITY', [/toque/]],
  ['InvalidStateError', 'The port is already open.', 'serial', 'IN_USE', [/A porta já está aberta em outro app ou aba/]],
  ['InvalidStateError', 'The port is already open.', 'serial-bt', 'IN_USE', [/já está aberta em outro app ou aba/]],
  ['InvalidStateError', 'GATT operation failed.', 'ble', 'IN_USE', [/ocupado/]],
  ['NotAllowedError', 'Permission denied.', 'ble', 'PERMISSION_DENIED', [/negado/]],
  ['NotSupportedError', 'GATT operation not permitted.', 'ble', 'NOT_SUPPORTED', [/adaptador BLE não suporta/]],
  ['NotSupportedError', '', 'serial', 'NOT_SUPPORTED', [/Google Chrome/]],
  ['AbortError', 'Connection attempt was aborted.', 'ble', 'ABORTED', [/cancelada/]],
  ['TimeoutError', '', 'serial', 'TIMEOUT', [/a tempo/]],
  ['BreakError', 'Break received', 'serial', 'IO_ERROR', [/baud rate/]],
  ['FramingError', 'Framing error', 'serial-usb', 'IO_ERROR', [/baud rate/]],
  ['ParityError', 'Parity error', 'serial', 'IO_ERROR', [/baud rate/]],
  ['BufferOverrunError', 'Buffer overrun', 'serial', 'IO_ERROR', [/baud rate/]],
  ['InvalidModificationError', 'Value too long', 'ble', 'IO_ERROR', [/grandes demais/]],
  ['UnknownError', 'An unknown system error has occurred.', 'serial', 'UNKNOWN', [/erro desconhecido/]],
  ['TypeError', "Failed to execute 'open' on 'SerialPort': Requested buffer size is too large.", 'serial', 'INVALID_CONFIG', [/inválida/]],
];

describe('friendlyError / toTransportError', () => {
  for (const [name, message, context, code, patterns] of ERROR_TABLE) {
    const label = `${name} (${typeof context === 'string' ? context : JSON.stringify(context)}) → ${code}`;
    test(label, () => {
      const err = domError(name, message);
      const text = friendlyError(err, context);
      assert.equal(typeof text, 'string');
      for (const re of patterns) assert.match(text, re);
      assert.doesNotMatch(text, ASCII_FALLBACK, 'pt-BR messages carry proper accents');
      const te = toTransportError(err, context);
      assert.ok(te instanceof TransportError);
      assert.ok(te instanceof Error);
      assert.equal(te.name, 'TransportError');
      assert.equal(te.code, code);
      assert.equal(te.code, ERROR_CODES[code]);
      assert.equal(te.message, text);
      assert.equal(te.cause, err);
    });
  }

  test('a TransportError passes through unchanged', () => {
    const original = new TransportError('Mensagem já em português.', { code: ERROR_CODES.TIMEOUT });
    assert.equal(friendlyError(original, 'ble'), 'Mensagem já em português.');
    assert.equal(toTransportError(original, 'serial'), original);
    assert.ok(isTransportError(original));
    // duck typing (e.g. a second copy of the module)
    assert.ok(isTransportError({ name: 'TransportError', message: 'x', code: 'TIMEOUT' }));
    assert.equal(isTransportError(new Error('x')), false);
    assert.equal(isTransportError(null), false);
  });

  test('infers the name from well-known messages when it is missing', () => {
    assert.match(friendlyError(new Error('No port selected by the user.'), 'serial-bt'), /^Nenhum dispositivo/);
    assert.match(friendlyError({ message: 'Failed to open serial port.' }, 'serial-bt'), /luz vermelha/);
    assert.match(friendlyError('The port is already open.'), /já está aberta/);
    assert.equal(errorName(new Error('Must be handling a user gesture to show a permission request.')), 'SecurityError');
    assert.equal(errorName(new DOMException('x', 'NetworkError')), 'NetworkError');
    assert.equal(errorName(null), '');
  });

  test('unknown errors keep a short technical detail', () => {
    const text = friendlyError(new Error('Something odd: 0xDEAD'), 'serial');
    assert.match(text, /^Erro inesperado na conexão com o adaptador\./);
    assert.match(text, /0xDEAD/);
    const long = friendlyError(new Error('y'.repeat(500)));
    assert.ok(long.length < 260, 'technical detail is truncated');
  });

  test('never throws on garbage input', () => {
    const throwingName = {
      get name() {
        throw new Error('boom');
      },
    };
    for (const value of [null, undefined, '', 0, 42, true, Symbol('s'), {}, [], throwingName, () => 1]) {
      const text = friendlyError(value, /** @type {any} */ ('???'));
      assert.equal(typeof text, 'string');
      assert.ok(text.length > 0);
      assert.ok(toTransportError(value) instanceof TransportError);
    }
    assert.equal(friendlyError(null), 'Erro inesperado na conexão com o adaptador.');
  });

  test('friendlySerialError is friendlyError with the generic serial context', () => {
    for (const name of ['NotFoundError', 'NetworkError', 'SecurityError', 'InvalidStateError', 'FramingError']) {
      const err = domError(name, 'x');
      assert.equal(friendlySerialError(err), friendlyError(err, 'serial'));
    }
  });

  test('a bare phase is accepted as context (friendlyError(err, "open"))', () => {
    const network = domError('NetworkError', 'Failed to open serial port.');
    assert.equal(toTransportError(network, 'open').code, 'CONNECT_FAILED');
    assert.equal(toTransportError(network, 'io').code, 'DISCONNECTED');
    assert.equal(toTransportError(network, 'write').code, 'DISCONNECTED');
    const chooser = domError('NotFoundError', 'No port selected by the user.');
    assert.equal(toTransportError(chooser, 'request').code, 'NO_DEVICE');
    assert.match(friendlyError(chooser, 'request'), /^Nenhum dispositivo foi escolhido\./);
    assert.equal(toTransportError(network, 'init').code, 'CONNECT_FAILED', 'unknown strings fall back to the defaults');
  });

  test('errors of the other layers that already carry a pt-BR message pass through', () => {
    const elm = { code: 'NO_DATA', message: 'A ECU não respondeu a este pedido (NO DATA).' };
    assert.equal(friendlyError(elm, 'init'), elm.message);
    const te = toTransportError(elm, 'open');
    assert.ok(te instanceof TransportError);
    assert.equal(te.code, 'NO_DATA');
    assert.equal(te.message, elm.message);
    assert.equal(te.cause, elm);
    const closed = Object.assign(new Error('O adaptador foi desconectado.'), { code: 'DISCONNECTED' });
    assert.equal(friendlyError(closed), 'O adaptador foi desconectado.');
    assert.equal(toTransportError(closed).code, 'DISCONNECTED');
    // Not project codes: lowercase/empty codes and DOMExceptions (numeric legacy codes) are mapped.
    assert.match(friendlyError({ code: 'enoent', message: 'x' }), /^Erro inesperado/);
    assert.match(friendlyError({ code: 'NO_DATA', message: '   ' }), /^Erro inesperado/);
    assert.equal(typeof domError('NetworkError').code, 'number');
    assert.match(friendlyError(domError('NetworkError', 'x'), 'serial-bt'), /luz vermelha/);
  });

  test('context aliases and defaults', () => {
    assert.equal(normalizeTransportContext('serial-any'), 'serial');
    assert.equal(normalizeTransportContext('SERIAL-BT'), 'serial-bt');
    assert.equal(normalizeTransportContext('usb'), 'serial-usb');
    assert.equal(normalizeTransportContext('ble'), 'ble');
    assert.equal(normalizeTransportContext(undefined), 'serial');
    assert.equal(normalizeTransportContext('sim'), 'serial');
    const err = domError('NetworkError', 'Failed to open serial port.');
    assert.equal(friendlyError(err), friendlyError(err, 'serial'));
    assert.equal(friendlyError(err, { transport: 'bt' }), friendlyError(err, 'serial-bt'));
  });

  test('error factories', () => {
    const lost = disconnectedError('serial-bt', domError('NetworkError', 'lost'));
    assert.equal(lost.code, 'DISCONNECTED');
    assert.match(lost.message, /caiu/);
    const noisy = disconnectedError('serial-usb', domError('FramingError'));
    assert.equal(noisy.code, 'DISCONNECTED');
    assert.match(noisy.message, /baud rate/);
    assert.equal(notConnectedError().code, 'DISCONNECTED');
    assert.match(notConnectedError().message, /não está conectado/);
    assert.equal(abortedError().code, 'ABORTED');
    const failed = connectFailedError('serial-bt', new Error('x'));
    assert.equal(failed.code, 'CONNECT_FAILED');
    assert.match(failed.message, /luz vermelha/);
  });

  test('recoverable read errors', () => {
    for (const name of ['BreakError', 'FramingError', 'ParityError', 'BufferOverrunError', 'UnknownError']) {
      assert.equal(isRecoverableReadError(domError(name)), true, name);
    }
    for (const name of ['NetworkError', 'InvalidStateError', 'TypeError']) {
      assert.equal(isRecoverableReadError(domError(name)), false, name);
    }
    assert.equal(isRecoverableReadError(undefined), false);
  });
});

// =============================================================================================
// util.js — labels
// =============================================================================================

describe('describeSerialPort / sanitizeDeviceName', () => {
  test('Bluetooth ports', () => {
    assert.deepEqual(describeSerialPort({ bluetoothServiceClassId: '00001101-0000-1000-8000-00805f9b34fb' }), {
      label: 'Adaptador Bluetooth',
      transport: 'serial-bt',
    });
    assert.equal(describeSerialPort({ bluetoothServiceClassId: 0x1101 }).label, 'Adaptador Bluetooth');
  });

  test('USB ports use uppercase vendor:product hex', () => {
    assert.deepEqual(describeSerialPort({ usbVendorId: 0x0403, usbProductId: 0x6001 }), {
      label: 'USB 0403:6001',
      transport: 'serial-usb',
    });
    assert.equal(describeSerialPort({ usbVendorId: 0x1a86, usbProductId: 0x7523 }).label, 'USB 1A86:7523');
    assert.equal(describeSerialPort({ usbVendorId: 0x10c4 }).label, 'USB 10C4');
  });

  test('unknown or garbage info', () => {
    for (const info of [{}, null, undefined, 'x', { usbVendorId: -1 }, { usbVendorId: 70000 }, { bluetoothServiceClassId: '' }]) {
      assert.deepEqual(describeSerialPort(info), { label: 'Porta serial', transport: 'serial' });
    }
  });

  test('device names are cleaned for display', () => {
    assert.equal(sanitizeDeviceName('  OBDII  '), 'OBDII');
    assert.equal(sanitizeDeviceName('V-LINK\u0000\u0007'), 'V-LINK');
    assert.equal(sanitizeDeviceName('IOS  \n Vlink'), 'IOS Vlink');
    assert.equal(sanitizeDeviceName('x'.repeat(100)).length, 40);
    assert.equal(sanitizeDeviceName('😀'.repeat(50), 3), '😀😀😀');
    assert.equal(sanitizeDeviceName(undefined), '');
    assert.equal(sanitizeDeviceName(42), '');
  });
});

// =============================================================================================
// util.js — environment detection (UA table)
// =============================================================================================

const UA = {
  androidChrome142:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
  androidChrome138:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
  androidChrome137:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36',
  androidChrome120:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36',
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0.7444.46 Mobile/15E148 Safari/604.1',
  ipadDesktopMode:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  windowsChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  windowsEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
  windowsFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
  windowsOpera:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 OPR/125.0.0.0',
  samsungInternet:
    'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  firefoxAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0',
  edgeAndroid:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36 EdgA/142.0.0.0',
  instagramAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.7390.122 Mobile Safari/537.36 Instagram 400.0.0.0.0 Android',
  miBrowser:
    'Mozilla/5.0 (Linux; U; Android 13; pt-br; 2201117TG Build/TKQ1.221114.001) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/112.0.5615.136 Mobile Safari/537.36 XiaoMi/MiuiBrowser/14.4.0-g',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  linuxChrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  chromeOS:
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  windowsChrome80:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/80.0.3987.163 Safari/537.36',
};

/**
 * Real-browser rows: flags as `navigator.serial` / `navigator.bluetooth` would report them.
 * expected: [platform, browser, chromeMajor, android, ios, canSerial, canBle, level, method, advice patterns]
 */
const ENV_TABLE = [
  ['Android Chrome 142', { ua: UA.androidChrome142, hasSerial: true, hasBluetooth: true, secureContext: true },
    ['android', 'chrome', 142, true, false, true, true, 'ok', 'serial-bt', [/^Tudo pronto/, /pareie/, /1234 ou 0000/]]],
  ['Android Chrome 120 (needs update)', { ua: UA.androidChrome120, hasSerial: false, hasBluetooth: true, secureContext: true },
    ['android', 'chrome', 120, true, false, false, true, 'warning', 'ble', [/Atualize o Google Chrome/, /138 ou mais novo/, /o seu é o 120/, /BLE/]]],
  ['iPhone Safari', { ua: UA.iphoneSafari, hasSerial: false, hasBluetooth: false, secureContext: true },
    ['ios', 'safari', null, false, true, false, false, 'error', 'sim', [/iPhone e no iPad/, /Bluetooth Classic/, /Android com o Google Chrome/, /Simulador/]]],
  ['iPhone Chrome (CriOS)', { ua: UA.iphoneChrome, hasSerial: false, hasBluetooth: false, secureContext: true },
    ['ios', 'chrome', null, false, true, false, false, 'error', 'sim', [/iPhone e no iPad/, /Bluetooth Classic/]]],
  ['Windows Chrome', { ua: UA.windowsChrome, hasSerial: true, hasBluetooth: true, secureContext: true },
    ['windows', 'chrome', 142, false, false, true, true, 'ok', 'serial-any', [/^Tudo pronto/, /USB/]]],
  ['Windows Edge', { ua: UA.windowsEdge, hasSerial: true, hasBluetooth: true, secureContext: true },
    ['windows', 'edge', 142, false, false, true, true, 'ok', 'serial-any', [/^Tudo pronto/]]],
  ['Samsung Internet', { ua: UA.samsungInternet, hasSerial: false, hasBluetooth: false, secureContext: true },
    ['android', 'samsung', 130, true, false, false, false, 'error', 'sim', [/Samsung Internet não suporta/, /Google Chrome/, /Simulador/]]],
  ['Firefox Android', { ua: UA.firefoxAndroid, hasSerial: false, hasBluetooth: false, secureContext: true },
    ['android', 'firefox', null, true, false, false, false, 'error', 'sim', [/Firefox não suporta/, /Google Chrome/]]],
  ['Edge Android', { ua: UA.edgeAndroid, hasSerial: false, hasBluetooth: true, secureContext: true },
    ['android', 'edge', 142, true, false, false, true, 'warning', 'ble', [/Microsoft Edge/, /Google Chrome \(versão 138/]]],
  ['Instagram in-app browser', { ua: UA.instagramAndroid, hasSerial: false, hasBluetooth: false, secureContext: true },
    ['android', 'webview', 141, true, false, false, false, 'error', 'sim', [/navegador interno/, /Abrir no Chrome/]]],
  ['Windows Firefox', { ua: UA.windowsFirefox, hasSerial: false, hasBluetooth: false, secureContext: true },
    ['windows', 'firefox', null, false, false, false, false, 'error', 'sim', [/Firefox não suporta/, /Google Chrome ou o Microsoft Edge/]]],
  ['macOS Safari', { ua: UA.macSafari, hasSerial: false, hasBluetooth: false, secureContext: true, maxTouchPoints: 0 },
    ['macos', 'safari', null, false, false, false, false, 'error', 'sim', [/Safari não suporta/, /Microsoft Edge/]]],
  ['iPad (desktop-mode UA, touch)', { ua: UA.ipadDesktopMode, hasSerial: false, hasBluetooth: false, secureContext: true, maxTouchPoints: 5 },
    ['ios', 'safari', null, false, true, false, false, 'error', 'sim', [/iPhone e no iPad/]]],
  ['ChromeOS Chrome', { ua: UA.chromeOS, hasSerial: true, hasBluetooth: true, secureContext: true },
    ['chromeos', 'chrome', 142, false, false, true, true, 'ok', 'serial-any', [/^Tudo pronto/]]],
];

describe('describeEnvironment (UA table)', () => {
  for (const [name, input, expected] of ENV_TABLE) {
    const [platform, browser, major, android, ios, canSerial, canBle, level, method, patterns] = expected;
    test(name, () => {
      const env = describeEnvironment(input);
      assert.equal(env.platform, platform, 'platform');
      assert.equal(env.browser, browser, 'browser');
      assert.equal(chromeMajor(input.ua), major, 'chromeMajor');
      assert.equal(isAndroid(input.ua), android, 'isAndroid');
      assert.equal(isIOS(input.ua, input.maxTouchPoints), ios, 'isIOS');
      assert.equal(env.canSerial, canSerial, 'canSerial');
      assert.equal(env.canBle, canBle, 'canBle');
      assert.equal(env.level, level, 'level');
      assert.equal(env.suggestedMethod, method, 'suggestedMethod');
      assert.equal(typeof env.browserName, 'string');
      assert.ok(env.browserName.length > 0);
      assert.equal(typeof env.advice, 'string');
      assert.match(env.advice, ACCENTED);
      assert.doesNotMatch(env.advice, ASCII_FALLBACK);
      for (const re of patterns) assert.match(env.advice, re);
      if (level === 'error') assert.match(env.advice, /Simulador/);
      else assert.doesNotMatch(env.advice, /Simulador/);
    });
  }

  test('iOS browsers are WebKit and never get serial, whatever the brand', () => {
    for (const ua of [UA.iphoneSafari, UA.iphoneChrome]) {
      const env = describeEnvironment({ ua });
      assert.equal(env.engine, 'webkit');
      assert.equal(env.chromeVersion, null);
      assert.equal(env.canSerial, false);
      assert.equal(env.mobile, true);
    }
  });

  test('iOS with a Web Bluetooth browser (e.g. Bluefy) is a warning, not an error', () => {
    const env = describeEnvironment({ ua: UA.iphoneSafari, hasSerial: false, hasBluetooth: true });
    assert.equal(env.level, 'warning');
    assert.equal(env.suggestedMethod, 'ble');
    assert.match(env.advice, /Bluetooth Classic/);
    assert.match(env.advice, /BLE/);
  });

  test('feature support is inferred from the UA when the flags are omitted', () => {
    const cases = [
      [UA.androidChrome142, true, true],
      [UA.androidChrome138, true, true],
      [UA.androidChrome137, false, true],
      [UA.androidChrome120, false, true],
      [UA.windowsChrome, true, true],
      [UA.windowsEdge, true, true],
      [UA.windowsOpera, true, true],
      [UA.macChrome, true, true],
      [UA.linuxChrome, true, false],
      [UA.chromeOS, true, true],
      [UA.windowsChrome80, false, true],
      [UA.samsungInternet, false, false],
      [UA.firefoxAndroid, false, false],
      [UA.windowsFirefox, false, false],
      [UA.iphoneSafari, false, false],
      [UA.iphoneChrome, false, false],
      [UA.edgeAndroid, false, false],
      [UA.instagramAndroid, false, false],
    ];
    for (const [ua, serial, ble] of cases) {
      const env = describeEnvironment({ ua });
      assert.equal(env.canSerial, serial, `canSerial for ${ua}`);
      assert.equal(env.canBle, ble, `canBle for ${ua}`);
    }
  });

  test('Android Chrome version boundary is 138', () => {
    assert.equal(MIN_CHROME_ANDROID_SERIAL, 138);
    assert.equal(describeEnvironment({ ua: UA.androidChrome137 }).level, 'warning');
    assert.match(describeEnvironment({ ua: UA.androidChrome137 }).advice, /o seu é o 137/);
    assert.equal(describeEnvironment({ ua: UA.androidChrome138 }).level, 'ok');
  });

  test('explicit feature flags win over the inference', () => {
    const env = describeEnvironment({ ua: UA.samsungInternet, hasSerial: true, hasBluetooth: true });
    assert.equal(env.canSerial, true);
    assert.equal(env.level, 'ok');
    assert.equal(describeEnvironment({ ua: UA.androidChrome142, hasSerial: false, hasBluetooth: false }).level, 'error');
  });

  test('insecure contexts (http:// on a LAN address) ask for HTTPS', () => {
    const env = describeEnvironment({ ua: UA.androidChrome142, hasSerial: false, hasBluetooth: false, secureContext: false });
    assert.equal(env.canSerial, false);
    assert.equal(env.canBle, false);
    assert.equal(env.secureContext, false);
    assert.match(env.advice, /HTTPS/);
    assert.match(env.advice, /localhost/);
    const desktop = describeEnvironment({ ua: UA.windowsChrome, secureContext: false });
    assert.match(desktop.advice, /HTTPS/);
    const old = describeEnvironment({ ua: UA.androidChrome120, secureContext: false });
    assert.match(old.advice, /Atualize/);
    assert.match(old.advice, /HTTPS/);
  });

  test('Android Chrome in "desktop site" mode is still Android (Client Hints)', () => {
    const env = describeEnvironment({
      ua: UA.linuxChrome,
      uaData: { platform: 'Android', mobile: false, brands: [{ brand: 'Google Chrome', version: '142' }] },
      hasSerial: true,
      hasBluetooth: true,
    });
    assert.equal(env.platform, 'android');
    assert.equal(env.suggestedMethod, 'serial-bt');
    assert.equal(isAndroid(UA.linuxChrome, { platform: 'Android' }), true);
  });

  test('Client Hints brands refine Chromium-based browsers', () => {
    const brave = describeEnvironment({ ua: UA.windowsChrome, uaData: { platform: 'Windows', brands: [{ brand: 'Brave', version: '142' }] } });
    assert.equal(brave.browser, 'chromium');
    assert.equal(brave.browserName, 'Brave');
    const edge = describeEnvironment({ ua: UA.windowsChrome, uaData: { brands: [{ brand: 'Microsoft Edge', version: '142' }] } });
    assert.equal(edge.browser, 'edge');
  });

  test('other Chromium browsers on Android are told to use Chrome', () => {
    const env = describeEnvironment({ ua: UA.miBrowser, hasSerial: false, hasBluetooth: false });
    assert.equal(env.platform, 'android');
    assert.equal(env.browser, 'chromium');
    assert.equal(env.browserName, 'Mi Browser');
    assert.match(env.advice, /Mi Browser/);
    assert.match(env.advice, /Google Chrome/);
  });

  test('old desktop Chromium is told to update', () => {
    const env = describeEnvironment({ ua: UA.windowsChrome80, hasSerial: false });
    assert.match(env.advice, /Atualize o navegador/);
    assert.match(env.advice, /89/);
  });

  test('missing or garbage input does not throw', () => {
    for (const input of [undefined, {}, { ua: '' }, { ua: 42 }, { ua: null, uaData: 'x', maxTouchPoints: 'y' }]) {
      const env = describeEnvironment(/** @type {any} */ (input));
      assert.equal(env.platform, 'unknown');
      assert.equal(env.level, 'error');
      assert.match(env.advice, /Google Chrome/);
    }
  });
});

describe('UA helpers', () => {
  test('chromeMajor', () => {
    assert.equal(chromeMajor(UA.androidChrome142), 142);
    assert.equal(chromeMajor(UA.windowsEdge), 142);
    assert.equal(chromeMajor(UA.samsungInternet), 130);
    assert.equal(chromeMajor(UA.instagramAndroid), 141);
    assert.equal(chromeMajor('Mozilla/5.0 HeadlessChrome/120.0.0.0 Safari/537.36'), 120);
    assert.equal(chromeMajor('Mozilla/5.0 Chromium/99.0 Safari/537.36'), 99);
    assert.equal(chromeMajor(UA.iphoneChrome), null, 'CriOS is WebKit');
    assert.equal(chromeMajor(UA.firefoxAndroid), null);
    assert.equal(chromeMajor(UA.iphoneSafari), null);
    assert.equal(chromeMajor('Chrome/abc'), null);
    assert.equal(chromeMajor(''), null);
    assert.equal(chromeMajor(undefined), null);
    assert.equal(chromeMajor(12345), null);
  });

  test('isAndroid / isIOS', () => {
    assert.equal(isAndroid(UA.androidChrome142), true);
    assert.equal(isAndroid(UA.firefoxAndroid), true);
    assert.equal(isAndroid(UA.samsungInternet), true);
    assert.equal(isAndroid(UA.windowsChrome), false);
    assert.equal(isAndroid(UA.iphoneSafari), false);
    assert.equal(isAndroid(undefined), false);
    assert.equal(isIOS(UA.iphoneSafari), true);
    assert.equal(isIOS(UA.iphoneChrome), true);
    assert.equal(isIOS('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'), true);
    assert.equal(isIOS(UA.ipadDesktopMode, 5), true, 'iPadOS desktop UA with touch');
    assert.equal(isIOS(UA.macSafari, 0), false, 'real Mac');
    assert.equal(isIOS(UA.macSafari), false);
    assert.equal(isIOS(UA.androidChrome142), false);
    assert.equal(isIOS(null), false);
  });

  test('environmentInputs reads a navigator look-alike', () => {
    const nav = {
      userAgent: UA.androidChrome142,
      maxTouchPoints: 5,
      serial: { requestPort() {} },
      bluetooth: { requestDevice() {} },
      userAgentData: { platform: 'Android', mobile: true, brands: [{ brand: 'Google Chrome', version: '142' }] },
    };
    const input = environmentInputs(nav, { isSecureContext: true });
    assert.equal(input.ua, UA.androidChrome142);
    assert.equal(input.hasSerial, true);
    assert.equal(input.hasBluetooth, true);
    assert.equal(input.maxTouchPoints, 5);
    assert.equal(input.secureContext, true);
    assert.equal(input.uaData?.platform, 'Android');
    assert.equal(describeEnvironment(input).level, 'ok');

    const empty = environmentInputs(undefined, undefined);
    assert.deepEqual(empty, {
      ua: '',
      uaData: undefined,
      maxTouchPoints: undefined,
      hasSerial: false,
      hasBluetooth: false,
      secureContext: undefined,
    });
    assert.equal(environmentInputs({ serial: {}, bluetooth: 1 }).hasSerial, false);
  });
});

// =============================================================================================
// util.js — async helpers and receiver
// =============================================================================================

describe('async helpers', () => {
  test('withTimeout resolves, rejects and times out', async () => {
    assert.equal(await withTimeout(Promise.resolve(7), 100), 7);
    assert.equal(await withTimeout(() => 8, 100), 8);
    await assert.rejects(withTimeout(Promise.reject(new Error('x')), 100), /x/);
    await assert.rejects(
      withTimeout(() => {
        throw new Error('sync');
      }, 100),
      /sync/,
    );
    await assert.rejects(withTimeout(new Promise(() => {}), 10), (err) => {
      assert.ok(err instanceof TransportError);
      assert.equal(err.code, 'TIMEOUT');
      return true;
    });
    await assert.rejects(
      withTimeout(new Promise(() => {}), 10, () => new RangeError('custom')),
      RangeError,
    );
    assert.equal(await withTimeout(sleep(20).then(() => 'late'), Infinity), 'late');
  });

  test('settleWithin never rejects', async () => {
    assert.deepEqual(await settleWithin(Promise.resolve(1), 50), { status: 'fulfilled', value: 1 });
    const boom = new Error('boom');
    assert.deepEqual(await settleWithin(Promise.reject(boom), 50), { status: 'rejected', reason: boom });
    assert.deepEqual(await settleWithin(new Promise(() => {}), 10), { status: 'timeout' });
    assert.deepEqual(
      await settleWithin(() => {
        throw boom;
      }, 10),
      { status: 'rejected', reason: boom },
    );
    const sameMessage = new TransportError('O adaptador não respondeu a tempo. Confira se ele está ligado e conectado e tente de novo.', {
      code: 'TIMEOUT',
    });
    assert.equal((await settleWithin(Promise.reject(sameMessage), 50)).status, 'rejected');
    assert.equal((await settleWithin(null, 10)).status, 'fulfilled');
  });

  test('delay', async () => {
    const start = Date.now();
    await delay(15);
    assert.ok(Date.now() - start >= 10);
    await delay(-5);
    await delay(Number.NaN);
  });

  test('safeInvoke isolates callback exceptions', async () => {
    await withSilentConsole(async (calls) => {
      safeInvoke(() => {
        throw new Error('consumer bug');
      });
      safeInvoke(null);
      safeInvoke(undefined, 1, 2);
      assert.equal(calls.length, 1);
    });
    let got = null;
    safeInvoke((a, b) => (got = [a, b]), 1, 2);
    assert.deepEqual(got, [1, 2]);
  });
});

describe('createReceiver', () => {
  test('buffers until a receiver is set, then delivers in order', () => {
    const r = createReceiver();
    r.emit('ELM');
    r.emit('327');
    assert.equal(r.buffered, 6);
    const got = [];
    r.set((c) => got.push(c));
    assert.deepEqual(got, ['ELM327']);
    r.emit(' v1.5');
    assert.deepEqual(got, ['ELM327', ' v1.5']);
    assert.equal(r.buffered, 0);
  });

  test('single receiver: setting a new one replaces the previous', () => {
    const r = createReceiver();
    const a = [];
    const b = [];
    r.set((c) => a.push(c));
    r.emit('1');
    r.set((c) => b.push(c));
    r.emit('2');
    assert.deepEqual(a, ['1']);
    assert.deepEqual(b, ['2']);
    r.set(null);
    r.emit('3');
    assert.equal(r.buffered, 1);
    r.clear();
    assert.equal(r.buffered, 0);
  });

  test('ignores empty/non-string chunks and bounds the backlog', () => {
    const r = createReceiver({ maxBuffered: 5 });
    r.emit('');
    r.emit(/** @type {any} */ (null));
    r.emit(/** @type {any} */ (42));
    assert.equal(r.buffered, 0);
    r.emit('abcdefgh');
    const got = [];
    r.set((c) => got.push(c));
    assert.deepEqual(got, ['defgh'], 'keeps the newest characters');
  });

  test('a throwing receiver does not break delivery', async () => {
    await withSilentConsole(async () => {
      const r = createReceiver();
      let n = 0;
      r.set(() => {
        n += 1;
        throw new Error('consumer bug');
      });
      r.emit('a');
      r.emit('b');
      assert.equal(n, 2);
    });
  });
});

// =============================================================================================
// Smoke test: browser-only modules import in Node
// =============================================================================================

describe('browser transports import cleanly in Node', () => {
  test('serial.js', async () => {
    const serial = await import('../js/transport/serial.js');
    assert.equal(serial.SPP_UUID, '00001101-0000-1000-8000-00805f9b34fb');
    assert.equal(serial.DEFAULT_BAUD_RATE, 38400);
    for (const fn of ['isSerialSupported', 'requestSerialTransport', 'getGrantedSerialTransports', 'describeSerialSupport', 'createSerialTransport', 'detectEnvironment']) {
      assert.equal(typeof serial[fn], 'function', fn);
    }
    assert.equal(serial.isSerialSupported(), false);
    const support = serial.describeSerialSupport();
    assert.equal(support.supported, false);
    assert.equal(typeof support.reason, 'string');
    assert.ok(support.reason.length > 10);
    assert.deepEqual(await serial.getGrantedSerialTransports(), []);
    await assert.rejects(serial.requestSerialTransport(), (err) => {
      assert.ok(err instanceof TransportError);
      assert.equal(err.code, 'NOT_SUPPORTED');
      return true;
    });
    assert.equal(typeof serial.detectEnvironment().platform, 'string');
  });

  test('null option objects are treated as "no options"', async () => {
    const serial = await import('../js/transport/serial.js');
    const ble = await import('../js/transport/ble.js');
    assert.equal(describeEnvironment(/** @type {any} */ (null)).platform, 'unknown');
    assert.equal(createReceiver(/** @type {any} */ (null)).buffered, 0);
    await assert.rejects(serial.requestSerialTransport(/** @type {any} */ (null)), { code: 'NOT_SUPPORTED' });
    assert.deepEqual(await serial.getGrantedSerialTransports(/** @type {any} */ (null)), []);
    await assert.rejects(ble.requestBleTransport(/** @type {any} */ (null)), { code: 'NOT_SUPPORTED' });
    assert.equal(await ble.getBleAvailability(/** @type {any} */ (null)), null);
    const port = { open: async () => {}, close: async () => {}, getInfo: () => ({}) };
    assert.equal(serial.createSerialTransport(port, /** @type {any} */ (null)).label, 'Porta serial');
    assert.equal(ble.createBleTransport({ name: 'OBD' }, /** @type {any} */ (null)).label, 'OBD (BLE)');
  });

  test('ble.js', async () => {
    const ble = await import('../js/transport/ble.js');
    for (const fn of ['isBleSupported', 'requestBleTransport', 'createBleTransport', 'describeBleSupport', 'pickCharacteristics', 'normalizeUuid', 'getBleAvailability']) {
      assert.equal(typeof ble[fn], 'function', fn);
    }
    assert.equal(ble.isBleSupported(), false);
    assert.equal(ble.describeBleSupport().supported, false);
    assert.equal(await ble.getBleAvailability(), null);
    assert.ok(Array.isArray(ble.KNOWN_SERVICES));
    assert.equal(ble.BLE_CHUNK_SIZE, 20);
    await assert.rejects(ble.requestBleTransport(), (err) => {
      assert.ok(err instanceof TransportError);
      assert.equal(err.code, 'NOT_SUPPORTED');
      return true;
    });
  });
});

// =============================================================================================
// serial.js against a fake SerialPort
// =============================================================================================

const { SPP_UUID, createSerialTransport, requestSerialTransport, getGrantedSerialTransports } = await import(
  '../js/transport/serial.js'
);

/**
 * Minimal SerialPort that follows the Web Serial spec where it matters: lazily created readable
 * stream, re-created after non-fatal errors, null after fatal ones; close() refuses locked streams.
 */
class FakeSerialPort extends EventTarget {
  constructor({ info = {}, openError = null, openHangs = false, cancelHangs = false, closeHangs = false } = {}) {
    super();
    this.info = info;
    this.openError = openError;
    this.openHangs = openHangs;
    this.cancelHangs = cancelHangs;
    this.closeHangs = closeHangs;
    this.writeHangs = false;
    this.writeError = null;
    this.state = 'closed';
    this.readFatal = false;
    this.openCalls = [];
    this.closeCalls = 0;
    this.cancelCalls = 0;
    this.readablesCreated = 0;
    this.written = [];
    this._readable = null;
    this._controller = null;
    this._writable = null;
    this._finishOpen = null;
  }

  getInfo() {
    return { ...this.info };
  }

  open(options) {
    this.openCalls.push(options);
    if (this.state !== 'closed') return Promise.reject(new DOMException('The port is already open.', 'InvalidStateError'));
    if (this.openError) return Promise.reject(this.openError);
    if (this.openHangs) {
      return new Promise((resolve) => {
        this._finishOpen = () => {
          this.state = 'opened';
          resolve();
        };
      });
    }
    this.state = 'opened';
    this.readFatal = false;
    return Promise.resolve();
  }

  get readable() {
    if (this._readable) return this._readable;
    if (this.state !== 'opened' || this.readFatal) return null;
    const port = this;
    this.readablesCreated += 1;
    const stream = new ReadableStream({
      start(controller) {
        port._controller = controller;
      },
      cancel() {
        port.cancelCalls += 1;
        if (port.cancelHangs) return new Promise(() => {});
        if (port._readable === stream) {
          port._readable = null;
          port._controller = null;
        }
        return undefined;
      },
    });
    this._readable = stream;
    return stream;
  }

  get writable() {
    if (this._writable) return this._writable;
    if (this.state !== 'opened') return null;
    const port = this;
    const stream = new WritableStream({
      write(chunk) {
        if (port.writeError) throw port.writeError;
        port.written.push(dec.decode(chunk));
        if (port.writeHangs) return new Promise(() => {});
        return undefined;
      },
      abort() {
        if (port._writable === stream) port._writable = null;
      },
      close() {
        if (port._writable === stream) port._writable = null;
      },
    });
    this._writable = stream;
    return stream;
  }

  async close() {
    this.closeCalls += 1;
    if (this.state !== 'opened') throw new DOMException('The port is already closed.', 'InvalidStateError');
    if (this._readable && this._readable.locked) throw new TypeError('Cannot cancel a locked stream');
    if (this._writable && this._writable.locked) throw new TypeError('Cannot abort a locked stream');
    if (this.closeHangs) return new Promise(() => {});
    this._readable = null;
    this._controller = null;
    this._writable = null;
    this.state = 'closed';
    this.readFatal = false;
    return undefined;
  }

  // --- test helpers -------------------------------------------------------------------------
  get reading() {
    return !!(this._readable && this._readable.locked);
  }

  push(data) {
    const bytes = typeof data === 'string' ? enc.encode(data) : Uint8Array.from(data);
    this._controller.enqueue(bytes);
  }

  failRead(name, { fatal = false } = {}) {
    const controller = this._controller;
    this._readable = null;
    this._controller = null;
    if (fatal) this.readFatal = true;
    controller.error(new DOMException(`${name} (teste)`, name));
  }

  endRead() {
    const controller = this._controller;
    this._readable = null;
    this._controller = null;
    controller.close();
  }
}

/** Minimal `navigator.serial`. */
class FakeSerial extends EventTarget {
  constructor({ port = null, ports = [], legacy = false, error = null } = {}) {
    super();
    this.port = port;
    this.ports = ports;
    this.legacy = legacy;
    this.error = error;
    this.getPortsError = null;
    this.requestCalls = [];
  }

  async requestPort(options) {
    this.requestCalls.push(options);
    if (this.error) throw this.error;
    if (this.legacy && options && Array.isArray(options.filters) && options.filters.some((f) => f && 'bluetoothServiceClassId' in f)) {
      // Chrome < 117 drops the unknown member: the filter is empty.
      throw new TypeError("Failed to execute 'requestPort' on 'Serial': A filter must provide a property to filter by.");
    }
    return this.port;
  }

  async getPorts() {
    if (this.getPortsError) throw this.getPortsError;
    return this.ports;
  }

  fireDisconnect(port) {
    const event = new Event('disconnect');
    Object.defineProperty(event, 'port', { value: port });
    this.dispatchEvent(event);
  }
}

const FAST_SERIAL = { openMs: 150, cancelMs: 40, loopMs: 40, closeMs: 40, writeMs: 80 };
const BT_INFO = { bluetoothServiceClassId: SPP_UUID };

function serialFixture({ port: portOptions = {}, transport: transportOptions = {} } = {}) {
  const port = new FakeSerialPort({ info: BT_INFO, ...portOptions });
  const serial = new FakeSerial({ port });
  const t = createSerialTransport(port, { serial, timeouts: FAST_SERIAL, ...transportOptions });
  const received = [];
  const closes = [];
  t.onData((chunk) => received.push(chunk));
  t.onClose((err) => closes.push(err));
  return { port, serial, t, received, closes, text: () => received.join('') };
}

describe('serial transport', () => {
  test('open() uses 8N1, no flow control and the configured baud rate', async () => {
    const { port, t } = serialFixture();
    assert.equal(t.kind, 'serial');
    assert.equal(t.isOpen, false);
    await t.open();
    assert.equal(t.isOpen, true);
    const options = port.openCalls[0];
    assert.equal(options.baudRate, 38400);
    assert.equal(options.dataBits, 8);
    assert.equal(options.stopBits, 1);
    assert.equal(options.parity, 'none');
    assert.equal(options.flowControl, 'none');
    await t.open(); // idempotent while open
    assert.equal(port.openCalls.length, 1);
    await t.close();

    const custom = serialFixture({ transport: { baudRate: 115200 } });
    await custom.t.open();
    assert.equal(custom.port.openCalls[0].baudRate, 115200);
    await custom.t.close();

    for (const bad of [0, -9600, 1.5, 'fast', null]) {
      const f = serialFixture({ transport: { baudRate: /** @type {any} */ (bad) } });
      await f.t.open();
      assert.equal(f.port.openCalls[0].baudRate, 38400, `invalid baud ${String(bad)}`);
      await f.t.close();
    }
  });

  test('labels and error context come from getInfo()', () => {
    const port = (info) => new FakeSerialPort({ info });
    assert.equal(createSerialTransport(port(BT_INFO)).label, 'Adaptador Bluetooth');
    assert.equal(createSerialTransport(port(BT_INFO)).context, 'serial-bt');
    const usb = createSerialTransport(port({ usbVendorId: 0x0403, usbProductId: 0x6001 }));
    assert.equal(usb.label, 'USB 0403:6001');
    assert.equal(usb.context, 'serial-usb');
    assert.deepEqual(usb.info, { usbVendorId: 0x0403, usbProductId: 0x6001 });
    const plain = createSerialTransport(port({}));
    assert.equal(plain.label, 'Porta serial');
    assert.equal(plain.context, 'serial');
    assert.equal(createSerialTransport(port({}), { context: 'serial-bt' }).context, 'serial-bt');
    assert.equal(createSerialTransport(port({}), { label: '  COM5  ' }).label, 'COM5');
    const broken = new FakeSerialPort();
    broken.getInfo = () => {
      throw new Error('nope');
    };
    assert.equal(createSerialTransport(broken).label, 'Porta serial');
    assert.throws(() => createSerialTransport(null), TypeError);
    assert.throws(() => createSerialTransport({}), TypeError);
  });

  test('delivers text, buffers until onData is set and keeps split UTF-8 intact', async () => {
    const port = new FakeSerialPort({ info: BT_INFO });
    const t = createSerialTransport(port, { serial: new FakeSerial({ port }), timeouts: FAST_SERIAL });
    await t.open();
    await waitFor(() => port.reading, { message: 'reader' });
    port.push('ELM');
    await sleep(10);
    const got = [];
    t.onData((c) => got.push(c));
    assert.deepEqual(got, ['ELM'], 'backlog flushed on registration');
    port.push('327 v1.5\r\r>');
    port.push([0xc3]);
    port.push([0xa9]);
    port.push([0x00, 0x3e]);
    await waitFor(() => got.join('').endsWith('\u0000>'), { message: 'data' });
    assert.equal(got.join(''), 'ELM327 v1.5\r\r>é\u0000>');
    assert.ok(!got.join('').includes('�'));
    await t.close();
  });

  test('write() sends the text as-is', async () => {
    const { port, t } = serialFixture();
    await t.open();
    await t.write('ATZ\r');
    await t.write('010C1\r');
    await t.write('');
    await t.write(/** @type {any} */ (null));
    assert.deepEqual(port.written, ['ATZ\r', '010C1\r']);
    await t.close();
    await assert.rejects(t.write('ATI\r'), (err) => {
      assert.ok(err instanceof TransportError);
      assert.equal(err.code, 'DISCONNECTED');
      return true;
    });
  });

  test('recoverable read errors re-acquire the reader and keep the link', async () => {
    const { port, t, closes, text } = serialFixture();
    await t.open();
    for (const name of ['BreakError', 'FramingError', 'ParityError', 'BufferOverrunError']) {
      await waitFor(() => port.reading, { message: `reader before ${name}` });
      port.failRead(name);
    }
    await waitFor(() => port.reading, { message: 'reader after errors' });
    port.push('OK\r\r>');
    await waitFor(() => text().includes('OK'), { message: 'data after errors' });
    assert.equal(t.isOpen, true);
    assert.equal(closes.length, 0);
    assert.equal(port.readablesCreated, 5);
    await t.close();
    assert.equal(closes.length, 1);
  });

  test('a fatal read error closes the link and fires onClose once with a pt-BR error', async () => {
    const { port, t, closes } = serialFixture();
    await t.open();
    await waitFor(() => port.reading);
    port.failRead('NetworkError', { fatal: true });
    await waitFor(() => closes.length === 1, { message: 'onClose' });
    const err = closes[0];
    assert.ok(err instanceof TransportError);
    assert.equal(err.code, 'DISCONNECTED');
    assert.match(err.message, /conexão Bluetooth com o adaptador caiu/);
    assert.equal(err.cause?.name, 'NetworkError');
    assert.equal(t.isOpen, false);
    assert.equal(port.state, 'closed', 'the port is closed so it can be reopened');
    await t.close();
    await sleep(20);
    assert.equal(closes.length, 1);
    await assert.rejects(t.write('ATZ\r'), { code: 'DISCONNECTED' });
  });

  test('the end of the read stream is a dropped link', async () => {
    const { port, t, closes } = serialFixture({ port: { info: { usbVendorId: 0x0403, usbProductId: 0x6001 } } });
    await t.open();
    await waitFor(() => port.reading);
    port.endRead();
    await waitFor(() => closes.length === 1);
    assert.equal(closes[0].code, 'DISCONNECTED');
    assert.match(closes[0].message, /porta serial foi desconectada/);
    assert.equal(t.isOpen, false);
  });

  test('gives up after too many consecutive line errors, with a baud-rate hint', async () => {
    const { port, t, closes } = serialFixture();
    await t.open();
    for (let i = 0; i < 40 && closes.length === 0; i += 1) {
      await waitFor(() => closes.length > 0 || port.reading, { message: `reader #${i}` });
      if (closes.length > 0) break;
      port.failRead('FramingError');
    }
    await waitFor(() => closes.length === 1, { message: 'onClose' });
    assert.equal(closes[0].code, 'DISCONNECTED');
    assert.match(closes[0].message, /baud rate/);
    assert.equal(port.readablesCreated, 21);
  });

  test('a navigator.serial "disconnect" event for this port closes the link', async () => {
    const { port, serial, t, closes } = serialFixture();
    await t.open();
    serial.fireDisconnect(new FakeSerialPort());
    await sleep(20);
    assert.equal(closes.length, 0, 'other ports are ignored');
    serial.fireDisconnect(port);
    await waitFor(() => closes.length === 1);
    assert.equal(closes[0].code, 'DISCONNECTED');
    assert.equal(t.isOpen, false);
    assert.equal(port.state, 'closed');
    serial.fireDisconnect(port);
    await sleep(20);
    assert.equal(closes.length, 1);
  });

  test('close() is idempotent, fires onClose once without an error and releases the port', async () => {
    const { port, t, closes } = serialFixture();
    await t.close(); // never opened: no-op, no event
    assert.equal(closes.length, 0);
    await t.open();
    await waitFor(() => port.reading);
    await Promise.all([t.close(), t.close()]);
    await t.close();
    assert.equal(closes.length, 1);
    assert.equal(closes[0], undefined);
    assert.equal(t.isOpen, false);
    assert.equal(port.state, 'closed');
    assert.equal(port.cancelCalls, 1);
  });

  test('close() never hangs, even if reader.cancel() and port.close() hang', async () => {
    const { port, t, closes } = serialFixture({ port: { cancelHangs: true, closeHangs: true } });
    await t.open();
    await waitFor(() => port.reading);
    const start = Date.now();
    await t.close();
    assert.ok(Date.now() - start < 1000, 'bounded by the timeouts');
    assert.equal(closes.length, 1);
    assert.equal(t.isOpen, false);
  });

  test('open() failures reject with a pt-BR TransportError and can be retried', async () => {
    const { port, t, closes } = serialFixture({ port: { openError: new DOMException('Failed to open serial port.', 'NetworkError') } });
    await assert.rejects(t.open(), (err) => {
      assert.ok(err instanceof TransportError);
      assert.equal(err.code, 'CONNECT_FAILED');
      assert.match(err.message, /luz vermelha/);
      assert.match(err.message, /Car Scanner, Torque/);
      return true;
    });
    assert.equal(t.isOpen, false);
    port.openError = null;
    await t.open();
    assert.equal(t.isOpen, true);
    await t.close();
    assert.equal(closes.length, 1);

    const usb = serialFixture({ port: { info: { usbVendorId: 1 }, openError: new DOMException('x', 'SecurityError') } });
    await assert.rejects(usb.t.open(), { code: 'SECURITY' });
  });

  test('open() times out when port.open() hangs; a late success is closed again', async () => {
    const { port, t } = serialFixture({ port: { openHangs: true } });
    await assert.rejects(t.open(), (err) => {
      assert.equal(err.code, 'TIMEOUT');
      assert.match(err.message, /não respondeu/);
      return true;
    });
    assert.equal(t.isOpen, false);
    port._finishOpen();
    await waitFor(() => port.state === 'closed' && port.closeCalls === 1, { message: 'stale port closed' });
    port.openHangs = false;
    await t.open();
    assert.equal(t.isOpen, true);
    await t.close();
  });

  test('a port left open by an unfinished close is closed and reopened', async () => {
    const { port, t } = serialFixture();
    port.state = 'opened'; // left open in this page, no live transport owns it
    await t.open();
    assert.equal(t.isOpen, true);
    assert.equal(port.openCalls.length, 2);
    assert.equal(port.closeCalls, 1);
    await t.close();
  });

  test('a port held by another live transport is reported as in use', async () => {
    const port = new FakeSerialPort({ info: BT_INFO });
    const serial = new FakeSerial({ port });
    const first = createSerialTransport(port, { serial, timeouts: FAST_SERIAL });
    const second = createSerialTransport(port, { serial, timeouts: FAST_SERIAL });
    await first.open();
    await assert.rejects(second.open(), (err) => {
      assert.equal(err.code, 'IN_USE');
      assert.match(err.message, /já está aberta em outro app ou aba/);
      return true;
    });
    assert.equal(first.isOpen, true);
    await first.close();
    await second.open();
    assert.equal(second.isOpen, true);
    await second.close();
  });

  test('close() during open() aborts it without firing onClose', async () => {
    const { port, t, closes } = serialFixture({ port: { openHangs: true }, transport: { timeouts: { ...FAST_SERIAL, openMs: 5000 } } });
    const pending = t.open();
    const outcome = pending.then(
      () => 'resolved',
      (err) => err,
    );
    await sleep(5);
    await t.close();
    assert.equal(t.isOpen, false);
    port._finishOpen();
    const err = await outcome;
    assert.ok(err instanceof TransportError);
    assert.equal(err.code, 'ABORTED');
    await waitFor(() => port.state === 'closed', { message: 'port closed after abort' });
    assert.equal(closes.length, 0);
    port.openHangs = false;
    await t.open();
    assert.equal(t.isOpen, true);
    await t.close();
    assert.equal(closes.length, 1);
  });

  test('can be reopened; onClose fires once per session', async () => {
    const { port, t, closes, text } = serialFixture();
    for (let i = 0; i < 3; i += 1) {
      await t.open();
      await waitFor(() => port.reading);
      port.push(`#${i}`);
      await waitFor(() => text().includes(`#${i}`));
      await t.close();
    }
    assert.equal(closes.length, 3);
    assert.equal(port.openCalls.length, 3);
  });

  test('write errors: NetworkError drops the link, a stuck write times out', async () => {
    const lost = serialFixture();
    await lost.t.open();
    lost.port.writeError = new DOMException('The device has been lost.', 'NetworkError');
    await assert.rejects(lost.t.write('ATZ\r'), { code: 'DISCONNECTED' });
    await waitFor(() => lost.closes.length === 1);
    assert.equal(lost.closes[0].code, 'DISCONNECTED');
    assert.equal(lost.t.isOpen, false);

    const stuck = serialFixture();
    await stuck.t.open();
    stuck.port.writeHangs = true;
    await assert.rejects(stuck.t.write('ATZ\r'), { code: 'TIMEOUT' });
    assert.equal(stuck.t.isOpen, true);
    await stuck.t.close();
    assert.equal(stuck.closes.length, 1);
  });

  test('exceptions thrown by onData/onClose handlers do not break the transport', async () => {
    await withSilentConsole(async (calls) => {
      const port = new FakeSerialPort({ info: BT_INFO });
      const t = createSerialTransport(port, { serial: new FakeSerial({ port }), timeouts: FAST_SERIAL });
      let chunks = 0;
      t.onData(() => {
        chunks += 1;
        throw new Error('consumer bug');
      });
      t.onClose(() => {
        throw new Error('consumer bug on close');
      });
      await t.open();
      await waitFor(() => port.reading);
      port.push('A');
      await waitFor(() => chunks === 1);
      port.push('B');
      await waitFor(() => chunks === 2);
      assert.equal(t.isOpen, true);
      await t.close();
      assert.ok(calls.length >= 3);
    });
  });
});

describe('requestSerialTransport / getGrantedSerialTransports', () => {
  test("'bluetooth' mode filters on SPP and allows the SPP service class", async () => {
    const port = new FakeSerialPort({ info: BT_INFO });
    const serial = new FakeSerial({ port });
    const t = await requestSerialTransport({ serial, timeouts: FAST_SERIAL });
    assert.deepEqual(serial.requestCalls, [
      {
        filters: [{ bluetoothServiceClassId: '00001101-0000-1000-8000-00805f9b34fb' }],
        allowedBluetoothServiceClassIds: ['00001101-0000-1000-8000-00805f9b34fb'],
      },
    ]);
    assert.equal(t.kind, 'serial');
    assert.equal(t.label, 'Adaptador Bluetooth');
    assert.equal(t.isOpen, false);
    assert.equal(t.port, port);
    await t.open();
    assert.equal(port.openCalls[0].baudRate, 38400);
    await t.close();
  });

  test('older Chrome without the Bluetooth options: retries without options', async () => {
    const port = new FakeSerialPort({ info: {} });
    const serial = new FakeSerial({ port, legacy: true });
    const t = await requestSerialTransport({ mode: 'bluetooth', baudRate: 9600, serial, timeouts: FAST_SERIAL });
    assert.equal(serial.requestCalls.length, 2);
    assert.equal(serial.requestCalls[1], undefined);
    assert.equal(t.label, 'Porta serial');
    assert.equal(t.context, 'serial-bt', 'advice still talks about Bluetooth');
    await t.open();
    assert.equal(port.openCalls[0].baudRate, 9600);
    await t.close();
  });

  test("'any' mode opens the unfiltered chooser; settings aliases are accepted", async () => {
    const port = new FakeSerialPort({ info: { usbVendorId: 0x1a86, usbProductId: 0x7523 } });
    const serial = new FakeSerial({ port });
    const t = await requestSerialTransport({ mode: 'any', serial });
    assert.deepEqual(serial.requestCalls, [undefined]);
    assert.equal(t.label, 'USB 1A86:7523');
    await requestSerialTransport({ mode: 'serial-any', serial });
    assert.equal(serial.requestCalls[1], undefined);
    await requestSerialTransport({ mode: 'serial-bt', serial });
    assert.ok(serial.requestCalls[2] && Array.isArray(serial.requestCalls[2].filters));
  });

  test('chooser errors become pt-BR TransportErrors', async () => {
    const cancel = new FakeSerial({ error: new DOMException('No port selected by the user.', 'NotFoundError') });
    await assert.rejects(requestSerialTransport({ serial: cancel }), (err) => {
      assert.ok(err instanceof TransportError);
      assert.equal(err.code, 'NO_DEVICE');
      assert.match(err.message, /^Nenhum dispositivo foi escolhido\./);
      assert.match(err.message, /pareie/);
      return true;
    });
    const gesture = new FakeSerial({ error: new DOMException('Must be handling a user gesture to show a permission request.', 'SecurityError') });
    await assert.rejects(requestSerialTransport({ serial: gesture }), { code: 'SECURITY' });
    const nothing = new FakeSerial({ port: null });
    await assert.rejects(requestSerialTransport({ serial: nothing }), { code: 'NO_DEVICE' });
    await assert.rejects(requestSerialTransport({ serial: null }), { code: 'NOT_SUPPORTED' });
  });

  test('getGrantedSerialTransports wraps getPorts() and never rejects', async () => {
    const a = new FakeSerialPort({ info: BT_INFO });
    const b = new FakeSerialPort({ info: { usbVendorId: 0x0403, usbProductId: 0x6001 } });
    const serial = new FakeSerial({ ports: [a, null, {}, b] });
    const list = await getGrantedSerialTransports({ serial, baudRate: 115200 });
    assert.deepEqual(
      list.map((t) => t.label),
      ['Adaptador Bluetooth', 'USB 0403:6001'],
    );
    await list[1].open();
    assert.equal(b.openCalls[0].baudRate, 115200);
    await list[1].close();
    serial.getPortsError = new Error('boom');
    assert.deepEqual(await getGrantedSerialTransports({ serial }), []);
    assert.deepEqual(await getGrantedSerialTransports({ serial: null }), []);
    assert.deepEqual(await getGrantedSerialTransports({ serial: { getPorts: async () => 'nope' } }), []);
  });
});

// =============================================================================================
// ble.js against a fake BluetoothDevice
// =============================================================================================

const { KNOWN_SERVICES, KNOWN_PROFILES, BLE_CHUNK_SIZE, pickCharacteristics, normalizeUuid, createBleTransport, requestBleTransport, getBleAvailability } =
  await import('../js/transport/ble.js');

const U16 = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;

class FakeCharacteristic extends EventTarget {
  constructor(uuid, properties = {}) {
    super();
    this.uuid = uuid;
    this.properties = {
      broadcast: false,
      read: false,
      writeWithoutResponse: false,
      write: false,
      notify: false,
      indicate: false,
      ...properties,
    };
    this.value = null;
    this.notifying = false;
    this.notifyError = null;
    this.failNext = [];
    this.writes = [];
    this.inFlight = 0;
    this.maxInFlight = 0;
    this.stopCalls = 0;
  }

  async startNotifications() {
    if (this.notifyError) throw this.notifyError;
    if (!this.properties.notify && !this.properties.indicate) throw new DOMException('GATT operation not permitted.', 'NotSupportedError');
    this.notifying = true;
    return this;
  }

  async stopNotifications() {
    this.stopCalls += 1;
    this.notifying = false;
    return this;
  }

  writeValueWithoutResponse(value) {
    return this._write(value, 'without');
  }

  writeValueWithResponse(value) {
    return this._write(value, 'with');
  }

  async _write(value, mode) {
    const next = this.failNext[0];
    if (next && (!next.mode || next.mode === mode)) {
      this.failNext.shift();
      throw next.error;
    }
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    await sleep(1);
    this.inFlight -= 1;
    const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
    this.writes.push({ mode, text: dec.decode(bytes), length: bytes.byteLength });
  }

  /** The adapter sends a notification. */
  notify(data) {
    const bytes = typeof data === 'string' ? enc.encode(data) : Uint8Array.from(data);
    this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}

class FakeService {
  constructor(uuid, characteristics, { onGetCharacteristics } = {}) {
    this.uuid = uuid;
    this.characteristics = characteristics;
    this.onGetCharacteristics = onGetCharacteristics;
  }

  async getCharacteristics() {
    if (this.onGetCharacteristics) this.onGetCharacteristics();
    return this.characteristics;
  }
}

class FakeGatt {
  constructor(device, services, { connectHangs = false, connectErrors = [] } = {}) {
    this.device = device;
    this.services = services;
    this.connected = false;
    this.connectHangs = connectHangs;
    this.connectErrors = [...connectErrors];
    this.connectCalls = 0;
    this.disconnectCalls = 0;
    this._pending = null;
  }

  connect() {
    this.connectCalls += 1;
    if (this.connectErrors.length) return Promise.reject(this.connectErrors.shift());
    if (this.connectHangs) {
      return new Promise((resolve, reject) => {
        this._pending = { resolve, reject };
      });
    }
    this.connected = true;
    return Promise.resolve(this);
  }

  disconnect() {
    this.disconnectCalls += 1;
    if (this._pending) {
      const pending = this._pending;
      this._pending = null;
      pending.reject(new DOMException('Connection attempt was aborted.', 'AbortError'));
    }
    const was = this.connected;
    this.connected = false;
    if (was) this.device.dispatchEvent(new Event('gattserverdisconnected'));
  }

  async getPrimaryServices() {
    if (!this.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError');
    if (this.services.length === 0) throw new DOMException('No Services found in device.', 'NotFoundError');
    return this.services;
  }

  async getPrimaryService(uuid) {
    if (!this.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError');
    const found = this.services.find((s) => s.uuid === uuid);
    if (!found) throw new DOMException(`No Services matching UUID ${uuid} found in Device.`, 'NotFoundError');
    return found;
  }
}

class FakeBleDevice extends EventTarget {
  constructor({ name = 'OBDII', services = [], gatt = {} } = {}) {
    super();
    this.id = 'fake-device';
    this.name = name;
    this.gatt = new FakeGatt(this, services, gatt);
  }

  /** The link drops (adapter unplugged / out of range). */
  dropLink() {
    this.gatt.connected = false;
    this.dispatchEvent(new Event('gattserverdisconnected'));
  }
}

class FakeBluetooth {
  constructor({ device = null, error = null, availability } = {}) {
    this.device = device;
    this.error = error;
    this.calls = [];
    if (availability !== undefined) {
      this.getAvailability = async () => {
        if (availability instanceof Error) throw availability;
        return availability;
      };
    }
  }

  async requestDevice(options) {
    this.calls.push(options);
    if (this.error) throw this.error;
    return this.device;
  }
}

const FAST_BLE = { connectMs: 1000, discoverMs: 300, notifyMs: 300, writeMs: 200, stopMs: 40 };

function fff0Fixture({ deviceOptions = {}, transportOptions = {} } = {}) {
  const rx = new FakeCharacteristic(U16('fff1'), { notify: true });
  const tx = new FakeCharacteristic(U16('fff2'), { write: true, writeWithoutResponse: true });
  const device = new FakeBleDevice({ services: [new FakeService(U16('fff0'), [rx, tx])], ...deviceOptions });
  const t = createBleTransport(device, { timeouts: FAST_BLE, ...transportOptions });
  const received = [];
  const closes = [];
  t.onData((chunk) => received.push(chunk));
  t.onClose((err) => closes.push(err));
  return { device, rx, tx, t, received, closes, text: () => received.join('') };
}

describe('BLE helpers', () => {
  test('KNOWN_SERVICES lists the contract services as lowercase 128-bit UUIDs', () => {
    assert.deepEqual([...KNOWN_SERVICES], [
      '0000fff0-0000-1000-8000-00805f9b34fb',
      '0000ffe0-0000-1000-8000-00805f9b34fb',
      '000018f0-0000-1000-8000-00805f9b34fb',
      '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
      '49535343-fe7d-4ae5-8fa9-9fafd205e455',
      'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
    ]);
    for (const uuid of KNOWN_SERVICES) assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.ok(Object.isFrozen(KNOWN_SERVICES));
    assert.equal(KNOWN_PROFILES.length, KNOWN_SERVICES.length);
    assert.equal(BLE_CHUNK_SIZE, 20);
  });

  test('normalizeUuid', () => {
    assert.equal(normalizeUuid('FFF0'), U16('fff0'));
    assert.equal(normalizeUuid('0x2AF0'), U16('2af0'));
    assert.equal(normalizeUuid(0xfff1), U16('fff1'));
    assert.equal(normalizeUuid('000018F0'), U16('18f0'));
    assert.equal(normalizeUuid('6E400001-B5A3-F393-E0A9-E50E24DCCA9E'), '6e400001-b5a3-f393-e0a9-e50e24dcca9e');
    assert.equal(normalizeUuid(null), '');
    assert.equal(normalizeUuid(-1), '');
    assert.equal(normalizeUuid(1.5), '');
  });

  test('pickCharacteristics: documented pairs', () => {
    const fff1 = new FakeCharacteristic(U16('fff1'), { notify: true });
    const fff2 = new FakeCharacteristic(U16('fff2'), { writeWithoutResponse: true, write: true });
    assert.deepEqual(pickCharacteristics(U16('fff0'), [fff2, fff1]), { rx: fff1, tx: fff2, writeWithoutResponse: true });

    const ffe1 = new FakeCharacteristic(U16('ffe1'), { notify: true, write: true, writeWithoutResponse: true });
    const single = pickCharacteristics('FFE0', [ffe1]);
    assert.equal(single.rx, ffe1);
    assert.equal(single.tx, ffe1);

    const nusTx = new FakeCharacteristic('6e400002-b5a3-f393-e0a9-e50e24dcca9e', { write: true, writeWithoutResponse: true });
    const nusRx = new FakeCharacteristic('6e400003-b5a3-f393-e0a9-e50e24dcca9e', { notify: true });
    const nus = pickCharacteristics('6e400001-b5a3-f393-e0a9-e50e24dcca9e', [nusTx, nusRx]);
    assert.equal(nus.rx, nusRx);
    assert.equal(nus.tx, nusTx);

    // Microchip: the control point (write + notify) comes first and must not be picked.
    const control = new FakeCharacteristic('49535343-4c8a-39b3-2f49-511cff073b7e', { notify: true, write: true });
    const mcTx = new FakeCharacteristic('49535343-1e4d-4bd9-ba61-23c647249616', { notify: true, write: true });
    const mcRx = new FakeCharacteristic('49535343-8841-43f4-a8d4-ecbe34729bb3', { write: true, writeWithoutResponse: true });
    const mc = pickCharacteristics('49535343-fe7d-4ae5-8fa9-9fafd205e455', [control, mcTx, mcRx]);
    assert.equal(mc.rx, mcTx);
    assert.equal(mc.tx, mcRx);
  });

  test('pickCharacteristics: falls back to properties for unknown layouts', () => {
    const notifyOnly = new FakeCharacteristic('aaaaaaaa-0000-1000-8000-00805f9b34fb', { indicate: true });
    const writeOnly = new FakeCharacteristic('bbbbbbbb-0000-1000-8000-00805f9b34fb', { write: true });
    const pick = pickCharacteristics(U16('18f0'), [writeOnly, notifyOnly]);
    assert.equal(pick.rx, notifyOnly);
    assert.equal(pick.tx, writeOnly);
    assert.equal(pick.writeWithoutResponse, false);
    assert.equal(pickCharacteristics(U16('18f0'), [writeOnly]), null, 'no notify');
    assert.equal(pickCharacteristics(U16('18f0'), [notifyOnly]), null, 'no write');
    assert.equal(pickCharacteristics(U16('18f0'), []), null);
    assert.equal(pickCharacteristics(U16('18f0'), /** @type {any} */ ('garbage')), null);
    assert.equal(pickCharacteristics(U16('18f0'), /** @type {any} */ ([null, 1, { uuid: 'x' }])), null);
  });

  test('getBleAvailability', async () => {
    assert.equal(await getBleAvailability({ bluetooth: new FakeBluetooth({ availability: true }) }), true);
    assert.equal(await getBleAvailability({ bluetooth: new FakeBluetooth({ availability: false }) }), false);
    assert.equal(await getBleAvailability({ bluetooth: new FakeBluetooth({ availability: new Error('x') }) }), null);
    assert.equal(await getBleAvailability({ bluetooth: new FakeBluetooth() }), null);
    assert.equal(await getBleAvailability({ bluetooth: null }), null);
  });
});

describe('requestBleTransport', () => {
  test('opens the chooser for all devices with every known service as optional', async () => {
    const device = new FakeBleDevice({ name: 'OBDII' });
    const bluetooth = new FakeBluetooth({ device });
    const t = await requestBleTransport({ bluetooth });
    assert.deepEqual(bluetooth.calls, [{ acceptAllDevices: true, optionalServices: [...KNOWN_SERVICES] }]);
    assert.equal(t.kind, 'ble');
    assert.equal(t.label, 'OBDII (BLE)');
    assert.equal(t.isOpen, false);
    assert.equal(t.device, device);
  });

  test('labels', async () => {
    const unnamed = await requestBleTransport({ bluetooth: new FakeBluetooth({ device: new FakeBleDevice({ name: null }) }) });
    assert.equal(unnamed.label, 'Adaptador BLE');
    const weird = await requestBleTransport({ bluetooth: new FakeBluetooth({ device: new FakeBleDevice({ name: ' IOS-Vlink\u0000 ' }) }) });
    assert.equal(weird.label, 'IOS-Vlink (BLE)');
    assert.equal(createBleTransport(new FakeBleDevice(), { label: 'Meu adaptador' }).label, 'Meu adaptador');
    assert.throws(() => createBleTransport(null), TypeError);
  });

  test('chooser errors become pt-BR TransportErrors', async () => {
    const cancel = new FakeBluetooth({ error: new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError') });
    await assert.rejects(requestBleTransport({ bluetooth: cancel }), (err) => {
      assert.ok(err instanceof TransportError);
      assert.equal(err.code, 'NO_DEVICE');
      assert.match(err.message, /^Nenhum dispositivo foi escolhido\./);
      return true;
    });
    const off = new FakeBluetooth({ error: new DOMException('Bluetooth adapter not available.', 'NotFoundError') });
    await assert.rejects(requestBleTransport({ bluetooth: off }), { code: 'BLUETOOTH_OFF' });
    await assert.rejects(requestBleTransport({ bluetooth: new FakeBluetooth({ device: null }) }), { code: 'NO_DEVICE' });
    await assert.rejects(requestBleTransport({ bluetooth: null }), { code: 'NOT_SUPPORTED' });
  });
});

describe('BLE transport', () => {
  test('open() connects, discovers the UART pair and subscribes to notifications', async () => {
    const { device, rx, t } = fff0Fixture();
    await t.open();
    assert.equal(t.isOpen, true);
    assert.equal(rx.notifying, true);
    assert.equal(device.gatt.connectCalls, 1);
    assert.deepEqual(t.link, { service: U16('fff0'), rx: U16('fff1'), tx: U16('fff2'), writeWithoutResponse: true });
    await t.open(); // idempotent
    assert.equal(device.gatt.connectCalls, 1);
    await t.close();
    assert.equal(t.link, null);
  });

  test('prefers the first known service in priority order', async () => {
    const nusRx = new FakeCharacteristic('6e400003-b5a3-f393-e0a9-e50e24dcca9e', { notify: true });
    const nusTx = new FakeCharacteristic('6e400002-b5a3-f393-e0a9-e50e24dcca9e', { write: true });
    const ffe1 = new FakeCharacteristic(U16('ffe1'), { notify: true, write: true, writeWithoutResponse: true });
    const device = new FakeBleDevice({
      services: [
        new FakeService('6e400001-b5a3-f393-e0a9-e50e24dcca9e', [nusTx, nusRx]),
        new FakeService(U16('ffe0'), [ffe1]),
      ],
    });
    const t = createBleTransport(device, { timeouts: FAST_BLE });
    await t.open();
    assert.equal(t.link.service, U16('ffe0'));
    assert.equal(t.link.rx, U16('ffe1'));
    assert.equal(t.link.tx, U16('ffe1'));
    await t.close();
  });

  test('notifications reach onData with streaming UTF-8 decoding', async () => {
    const { rx, t, text } = fff0Fixture();
    await t.open();
    rx.notify('ELM327 v1.5\r\r>');
    rx.notify([0xc3]);
    rx.notify([0xa9, 0x3e]);
    assert.equal(text(), 'ELM327 v1.5\r\r>é>');
    await t.close();
    rx.notify('late');
    assert.ok(!text().includes('late'), 'no data after close');
  });

  test('write() uses writeWithoutResponse and chunks to 20 bytes, sequentially', async () => {
    const { tx, t } = fff0Fixture();
    await t.open();
    await t.write('ATZ\r');
    assert.deepEqual(tx.writes, [{ mode: 'without', text: 'ATZ\r', length: 4 }]);
    const long = '0123456789'.repeat(4) + 'ABCD\r'; // 45 bytes
    await t.write(long);
    assert.deepEqual(
      tx.writes.slice(1).map((w) => w.length),
      [20, 20, 5],
    );
    assert.equal(
      tx.writes
        .slice(1)
        .map((w) => w.text)
        .join(''),
      long,
    );
    assert.equal(tx.maxInFlight, 1);
    await t.write('');
    assert.equal(tx.writes.length, 4);
    await t.close();
  });

  test('concurrent write() calls are queued, never interleaved', async () => {
    const { tx, t } = fff0Fixture();
    await t.open();
    const a = 'A'.repeat(30);
    const b = 'B'.repeat(30);
    const c = 'C'.repeat(5);
    await Promise.all([t.write(a), t.write(b), t.write(c)]);
    assert.equal(tx.writes.map((w) => w.text).join(''), a + b + c);
    assert.equal(tx.maxInFlight, 1);
    await t.close();
  });

  test('falls back to write-with-response and retries a busy GATT', async () => {
    const { tx, t } = fff0Fixture();
    await t.open();
    tx.failNext.push({ mode: 'without', error: new DOMException('GATT operation not permitted.', 'NotSupportedError') });
    await t.write('ATI\r');
    assert.deepEqual(tx.writes.at(-1), { mode: 'with', text: 'ATI\r', length: 4 });
    tx.failNext.push({ error: new DOMException('GATT operation already in progress.', 'NetworkError') });
    await t.write('ATRV\r');
    assert.equal(tx.writes.at(-1).text, 'ATRV\r');
    assert.equal(t.isOpen, true);
    await t.close();
  });

  test('a write failing on a dead link closes the transport', async () => {
    const { device, tx, t, closes } = fff0Fixture();
    await t.open();
    device.gatt.connected = false; // dropped without an event yet
    tx.failNext.push({ error: new DOMException('GATT Server is disconnected.', 'NetworkError') });
    await assert.rejects(t.write('0100\r'), { code: 'DISCONNECTED' });
    await waitFor(() => closes.length === 1);
    assert.equal(closes[0].code, 'DISCONNECTED');
    assert.equal(t.isOpen, false);
  });

  test('write() before open() is rejected', async () => {
    const { t } = fff0Fixture();
    await assert.rejects(t.write('ATZ\r'), { code: 'DISCONNECTED' });
  });

  test('gattserverdisconnected fires onClose once with a pt-BR DISCONNECTED error', async () => {
    const { device, t, closes } = fff0Fixture();
    await t.open();
    device.dropLink();
    await waitFor(() => closes.length === 1);
    const err = closes[0];
    assert.ok(err instanceof TransportError);
    assert.equal(err.code, 'DISCONNECTED');
    assert.match(err.message, /conexão Bluetooth com o adaptador caiu/);
    assert.equal(t.isOpen, false);
    device.dropLink();
    await t.close();
    await sleep(10);
    assert.equal(closes.length, 1);
    await assert.rejects(t.write('ATZ\r'), { code: 'DISCONNECTED' });
  });

  test('close() stops notifications, disconnects and fires onClose once without error', async () => {
    const { device, rx, t, closes } = fff0Fixture();
    await t.close(); // never opened: no-op
    assert.equal(closes.length, 0);
    await t.open();
    await Promise.all([t.close(), t.close()]);
    await t.close();
    assert.equal(rx.stopCalls, 1);
    assert.equal(device.gatt.disconnectCalls, 1);
    assert.equal(device.gatt.connected, false);
    assert.equal(closes.length, 1);
    assert.equal(closes[0], undefined);
    assert.equal(t.isOpen, false);
  });

  test('can be reopened after close', async () => {
    const { device, rx, t, closes, text } = fff0Fixture();
    await t.open();
    await t.close();
    await t.open();
    assert.equal(device.gatt.connectCalls, 2);
    rx.notify('OK');
    assert.equal(text(), 'OK');
    await t.close();
    assert.equal(closes.length, 2);
  });

  test('a device without a known service is rejected and disconnected', async () => {
    const device = new FakeBleDevice({ services: [] });
    const t = createBleTransport(device, { timeouts: FAST_BLE });
    await assert.rejects(t.open(), (err) => {
      assert.ok(err instanceof TransportError);
      assert.equal(err.code, 'NO_SERVICE');
      assert.match(err.message, /serviço de comunicação OBD/);
      return true;
    });
    assert.equal(t.isOpen, false);
    assert.equal(device.gatt.connected, false);
    assert.ok(device.gatt.disconnectCalls >= 1);

    const unusable = new FakeBleDevice({ services: [new FakeService(U16('fff0'), [new FakeCharacteristic(U16('fff9'), { read: true })])] });
    await assert.rejects(createBleTransport(unusable, { timeouts: FAST_BLE }).open(), { code: 'NO_SERVICE' });
  });

  test('connect timeout (15 s by default) rejects with TIMEOUT and aborts the attempt', async () => {
    const { device, t, closes } = fff0Fixture({ deviceOptions: { gatt: { connectHangs: true } }, transportOptions: { timeouts: { ...FAST_BLE, connectMs: 60 } } });
    await assert.rejects(t.open(), (err) => {
      assert.equal(err.code, 'TIMEOUT');
      assert.match(err.message, /não respondeu/);
      return true;
    });
    assert.ok(device.gatt.disconnectCalls >= 1);
    assert.equal(t.isOpen, false);
    assert.equal(closes.length, 0);
    const defaults = createBleTransport(new FakeBleDevice({ gatt: { connectHangs: true } }), { timeouts: { connectMs: 15000 } });
    assert.equal(defaults.isOpen, false);
  });

  test('retries one flaky NetworkError on connect', async () => {
    const { device, t } = fff0Fixture({ deviceOptions: { gatt: { connectErrors: [new DOMException('Connection failed for unknown reason.', 'NetworkError')] } } });
    await t.open();
    assert.equal(device.gatt.connectCalls, 2);
    assert.equal(t.isOpen, true);
    await t.close();

    const twice = fff0Fixture({
      deviceOptions: {
        gatt: {
          connectErrors: [
            new DOMException('Connection failed for unknown reason.', 'NetworkError'),
            new DOMException('Connection failed for unknown reason.', 'NetworkError'),
          ],
        },
      },
    });
    await assert.rejects(twice.t.open(), (err) => {
      assert.equal(err.code, 'CONNECT_FAILED');
      assert.match(err.message, /adaptador BLE/);
      return true;
    });
  });

  test('close() during connect aborts open() without firing onClose', async () => {
    const { device, t, closes } = fff0Fixture({ deviceOptions: { gatt: { connectHangs: true } }, transportOptions: { timeouts: { ...FAST_BLE, connectMs: 5000 } } });
    const outcome = t.open().then(
      () => 'resolved',
      (err) => err,
    );
    await sleep(5);
    await t.close();
    const err = await outcome;
    assert.ok(err instanceof TransportError);
    assert.equal(err.code, 'ABORTED');
    assert.equal(t.isOpen, false);
    assert.equal(closes.length, 0);
    device.gatt.connectHangs = false;
    await t.open();
    assert.equal(t.isOpen, true);
    await t.close();
  });

  test('a link drop during discovery fails open()', async () => {
    const rx = new FakeCharacteristic(U16('fff1'), { notify: true });
    const tx = new FakeCharacteristic(U16('fff2'), { write: true });
    /** @type {FakeBleDevice} */
    let device;
    const service = new FakeService(U16('fff0'), [rx, tx], { onGetCharacteristics: () => device.dropLink() });
    device = new FakeBleDevice({ services: [service] });
    const t = createBleTransport(device, { timeouts: FAST_BLE });
    await assert.rejects(t.open(), { code: 'CONNECT_FAILED' });
    assert.equal(t.isOpen, false);
  });

  test('startNotifications() failures are reported in pt-BR', async () => {
    const { device, rx, t } = fff0Fixture();
    rx.notifyError = new DOMException('GATT operation not permitted.', 'NotSupportedError');
    await assert.rejects(t.open(), (err) => {
      assert.equal(err.code, 'NOT_SUPPORTED');
      assert.match(err.message, /adaptador BLE não suporta/);
      return true;
    });
    assert.equal(device.gatt.connected, false);
    assert.equal(t.isOpen, false);
  });

  test('exceptions thrown by handlers do not break notifications', async () => {
    await withSilentConsole(async () => {
      const { rx, t } = fff0Fixture();
      let count = 0;
      t.onData(() => {
        count += 1;
        throw new Error('consumer bug');
      });
      await t.open();
      rx.notify('A');
      rx.notify('B');
      assert.equal(count, 2);
      assert.equal(t.isOpen, true);
      await t.close();
    });
  });
});
