// OBD Livre — ELM327 response parsing.
//
// Pure module: no I/O, no DOM, no timers. Runs unchanged in Node and in the browser.
// Wire formats: docs/ARCHITECTURE.md section 3, checked against the ELM327 datasheets
// (ELM327DSH for v1.4b and ELM327DSJ for v2.x):
//  - With headers on (AT H1) the adapter prints CAN frames "as received": header, PCI byte, data and
//    padding. ISO-TP reassembly (single, first and consecutive frames) is therefore done here.
//  - With headers off (AT H0) and CAN auto formatting (CAF1) a multi-frame reply is printed as a
//    3-digit length line ("014") followed by "N:" segment lines. The last segment can carry filler
//    bytes beyond that length, and replies of two ECUs may interleave ("013, 0:, 1:, 013, 0:, 2:…").
//  - "<DATA ERROR" / "<RX ERROR" flag a line whose checksum/CRC or format was bad. The datasheet
//    advises resending, so such lines are discarded instead of being decoded.
//  - Non-CAN replies with headers carry 3 header bytes and a trailing check byte (a sum for ISO 9141/
//    KWP, a CRC for J1850). The adapter already flags bad ones, so the check byte is stripped, never
//    recomputed (the datasheet's own J1850 examples would fail a sum check).
// This module must not import anything from js/obd/ (see the ground rules).

/**
 * A decoded OBD message.
 * @typedef {Object} Message
 * @property {string|null} ecu  Responder: CAN header ('7E8', '18DAF110') or the 3rd header byte on
 *   non-CAN protocols ('10'); null when headers are off.
 * @property {number[]} bytes   Payload starting at the response mode byte (0x41…).
 */

/**
 * Error object used across the driver. `message` is user-facing (pt-BR).
 * @typedef {Object} ElmErrorInfo
 * @property {string} code
 * @property {string} message
 * @property {string} [detail]  e.g. 'ERR94' for ELM_ERROR
 * @property {number} [nrc]     negative response code for NEGATIVE_RESPONSE
 * @property {number} [mode]    request mode for NEGATIVE_RESPONSE
 */

/**
 * Protocol names (pt-BR) indexed by the ELM327 protocol number '0'..'C'.
 * @type {Readonly<Record<string, string>>}
 */
export const PROTOCOL_NAMES = Object.freeze({
  '0': 'Automático',
  '1': 'SAE J1850 PWM (41,6 kbaud)',
  '2': 'SAE J1850 VPW (10,4 kbaud)',
  '3': 'ISO 9141-2 (inicialização 5 baud, 10,4 kbaud)',
  '4': 'ISO 14230-4 KWP (inicialização 5 baud, 10,4 kbaud)',
  '5': 'ISO 14230-4 KWP (inicialização rápida, 10,4 kbaud)',
  '6': 'ISO 15765-4 CAN (11 bits, 500 kbaud)',
  '7': 'ISO 15765-4 CAN (29 bits, 500 kbaud)',
  '8': 'ISO 15765-4 CAN (11 bits, 250 kbaud)',
  '9': 'ISO 15765-4 CAN (29 bits, 250 kbaud)',
  'A': 'SAE J1939 CAN (29 bits, 250 kbaud)',
  'B': 'USER1 CAN (11 bits, 125 kbaud, configurável)',
  'C': 'USER2 CAN (11 bits, 50 kbaud, configurável)',
});

const CAN_CODES = new Set(['6', '7', '8', '9', 'A', 'B', 'C']);
const CAN29_CODES = new Set(['7', '9', 'A']);
const KWP_CODES = new Set(['4', '5']);

/**
 * User-facing (pt-BR) messages for every error code produced by the ELM327 layer.
 * Codes from the adapter (section 3.3 of the architecture) plus driver-level ones.
 * @type {Readonly<Record<string, string>>}
 */
export const ERROR_MESSAGES = Object.freeze({
  NO_DATA: 'O carro não respondeu a este pedido (NO DATA). O dado pode não ser suportado por este carro; se nada responder, confira se a ignição está ligada.',
  UNABLE_TO_CONNECT: 'O adaptador não conseguiu conversar com o carro (UNABLE TO CONNECT). Ligue a ignição, confira se o adaptador está bem encaixado na tomada OBD e se o carro é compatível com OBD-II/OBD-BR2. Se escolheu um protocolo fixo, tente o automático.',
  BUS_INIT_ERROR: 'Falha ao iniciar a comunicação com o carro (BUS INIT ERROR). Ligue a ignição, confira o encaixe do adaptador e tente outro protocolo ou o automático.',
  BUS_ERROR: 'Erro elétrico na linha de diagnóstico (BUS ERROR). Confira o encaixe do adaptador na tomada OBD e tente de novo.',
  BUS_BUSY: 'A linha de diagnóstico está ocupada demais (BUS BUSY). Confira o encaixe do adaptador e se o protocolo escolhido é o correto.',
  CAN_ERROR: 'Erro na rede CAN (CAN ERROR). Confira se o protocolo está certo (tente o automático), se a ignição está ligada e se o adaptador está bem encaixado.',
  DATA_ERROR: 'O carro respondeu, mas os dados chegaram corrompidos (DATA ERROR). Tente de novo.',
  RX_ERROR: 'Erro ao receber dados da rede CAN (RX ERROR). Geralmente é protocolo ou velocidade errada: tente o protocolo automático.',
  BUFFER_FULL: 'A memória do adaptador encheu (BUFFER FULL): a conexão está lenta. Tente de novo ou acompanhe menos sensores ao mesmo tempo.',
  STOPPED: 'O adaptador interrompeu a operação (STOPPED), geralmente porque recebeu outro comando no meio. Tente de novo.',
  FB_ERROR: 'Erro de retorno na linha de diagnóstico (FB ERROR). Confira o encaixe do adaptador e a fiação da tomada OBD.',
  LV_RESET: 'O adaptador reiniciou por tensão baixa (LV RESET). Confira a bateria do carro e o encaixe do adaptador; a configuração será refeita.',
  ACT_ALERT: 'O adaptador ficou sem atividade e vai entrar em economia de energia (ACT ALERT). Reconecte se a leitura parar.',
  LP_ALERT: 'O adaptador vai entrar em economia de energia (LP ALERT). Reconecte para continuar.',
  ELM_ERROR: 'Erro interno do adaptador. Desconecte o adaptador da tomada, conecte de novo e tente outra vez; se continuar, o adaptador pode estar com defeito.',
  UNKNOWN_COMMAND: 'O adaptador não reconheceu o comando (?). Adaptadores clones nem sempre aceitam todos os comandos.',
  TIMEOUT: 'O adaptador não respondeu a tempo. Confira se ele está na tomada OBD e com o Bluetooth conectado, e feche qualquer outro app que esteja conectado ao adaptador.',
  DISCONNECTED: 'A conexão com o adaptador caiu. Confira se ele continua na tomada OBD e com o Bluetooth ligado, feche outros apps conectados ao adaptador e conecte de novo.',
  ADAPTER_NOT_RESPONDING: 'O adaptador não respondeu ao comando de reinício (ATZ). Confira se ele está encaixado na tomada OBD (o LED deve acender), se o pareamento Bluetooth está certo e feche qualquer outro app conectado ao adaptador.',
  NEGATIVE_RESPONSE: 'A central do carro recusou o pedido.',
  INVALID_RESPONSE: 'Resposta inesperada ou incompleta do carro ou do adaptador. Tente de novo; se continuar, reconecte o adaptador.',
  INVALID_REQUEST: 'Pedido OBD inválido: use apenas pares de dígitos hexadecimais (por exemplo 010C).',
  EMPTY_COMMAND: 'Comando vazio não enviado: um Enter sozinho faria o adaptador repetir o último comando.',
  INVALID_COMMAND: 'Comando inválido: use só letras, números e espaços, em uma única linha.',
  WRITE_FAILED: 'Não foi possível enviar o comando ao adaptador. Confira a conexão Bluetooth/USB e conecte de novo.',
});

const ELM_ERROR_DETAILS = Object.freeze({
  ERR94: 'Erro grave na rede CAN (ERR94): o adaptador precisou se reiniciar. Confira o encaixe do adaptador e se o protocolo está certo; a configuração será refeita.',
});

const NRC_MESSAGES = Object.freeze({
  0x10: 'A central do carro recusou o pedido (rejeição geral). Tente de novo.',
  0x11: 'A central do carro não suporta este tipo de pedido.',
  0x12: 'A central do carro não suporta este pedido.',
  0x13: 'A central do carro recusou o pedido por formato inválido.',
  0x21: 'A central do carro está ocupada. Tente de novo em instantes.',
  0x22: 'A central do carro recusou o pedido porque as condições não permitem agora (algumas centrais só apagam códigos com a ignição ligada e o motor desligado).',
  0x31: 'A central do carro não suporta este dado.',
  0x33: 'A central do carro exige acesso de segurança para este pedido.',
  0x78: 'A central do carro pediu mais tempo e não terminou de responder. Tente de novo.',
});

/**
 * Builds an error object `{ code, message }` with the pt-BR message for `code`.
 * @param {string} code    One of the keys of {@link ERROR_MESSAGES} (unknown codes get a generic text).
 * @param {string} [detail] Extra detail, e.g. 'ERR94' for ELM_ERROR.
 * @returns {ElmErrorInfo}
 */
export function makeError(code, detail) {
  const key = typeof code === 'string' && code ? code : 'INVALID_RESPONSE';
  let message = ERROR_MESSAGES[key] || 'Erro na comunicação com o adaptador. Tente de novo.';
  if (key === 'ELM_ERROR' && detail) {
    message = ELM_ERROR_DETAILS[detail] || `Erro interno do adaptador (${detail}). Desconecte o adaptador da tomada, conecte de novo e tente outra vez; se continuar, o adaptador pode estar com defeito.`;
  }
  const err = { code: key, message };
  if (detail) err.detail = String(detail);
  return err;
}

/**
 * Builds the NEGATIVE_RESPONSE error for a `7F <mode> <nrc>` reply.
 * @param {number} nrc   Negative response code (third byte).
 * @param {number} [mode] Request mode (second byte).
 * @returns {ElmErrorInfo}
 */
export function negativeResponseError(nrc, mode) {
  const n = Number.isInteger(nrc) ? nrc & 0xff : 0;
  const message = NRC_MESSAGES[n] || `A central do carro recusou o pedido (código 0x${byteHex(n)}).`;
  const err = { code: 'NEGATIVE_RESPONSE', message, nrc: n };
  if (Number.isInteger(mode)) err.mode = mode & 0xff;
  return err;
}

/**
 * Normalizes an ELM327 protocol designator: '6', 'a6' (auto + 6), 6 → '6'. 'A' alone is SAE J1939.
 * @param {string|number|null|undefined} p
 * @returns {string|null} single uppercase char '0'..'C', or null when not a valid protocol.
 */
export function normalizeProtocolCode(p) {
  if (typeof p === 'number') return Number.isInteger(p) && p >= 0 && p <= 12 ? p.toString(16).toUpperCase() : null;
  if (typeof p !== 'string') return null;
  const s = p.replace(/\s+/g, '').toUpperCase();
  if (/^[0-9A-C]$/.test(s)) return s;
  const m = /^A([0-9A-C])$/.exec(s);
  return m ? m[1] : null;
}

/**
 * True for the CAN protocols '6'..'C' (also accepts the auto form 'A6').
 * @param {string|number|null|undefined} p
 * @returns {boolean}
 */
export function isCanProtocol(p) {
  const c = normalizeProtocolCode(p);
  return c !== null && CAN_CODES.has(c);
}

/**
 * True for the 29-bit CAN protocols '7', '9' and 'A' (J1939).
 * @param {string|number|null|undefined} p
 * @returns {boolean}
 */
export function is29BitCanProtocol(p) {
  const c = normalizeProtocolCode(p);
  return c !== null && CAN29_CODES.has(c);
}

/**
 * Splits raw adapter output into trimmed, non-empty lines. Strips NUL and other control characters
 * and the '>' prompt; accepts '\r', '\n' and '\r\n' line ends.
 * @param {string} raw
 * @returns {string[]}
 */
export function splitLines(raw) {
  if (raw === null || raw === undefined) return [];
  const text = typeof raw === 'string' ? raw : String(raw);
  return text
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F>]/g, '')
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Converts a hex string (spaces allowed) to bytes.
 * @param {string} hex
 * @returns {number[]|null} null when the string is not an even number of hex digits.
 */
export function hexToBytes(hex) {
  if (typeof hex !== 'string') return null;
  const s = hex.replace(/\s+/g, '');
  if (s.length % 2 !== 0 || !/^[0-9A-Fa-f]*$/.test(s)) return null;
  const out = new Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Converts bytes to an uppercase hex string.
 * @param {ArrayLike<number>} bytes
 * @param {string} [separator='']
 * @returns {string}
 */
export function bytesToHex(bytes, separator = '') {
  if (!bytes || typeof bytes.length !== 'number') return '';
  return Array.from(bytes, (b) => byteHex(b)).join(separator);
}

function byteHex(b) {
  return (Number(b) & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

// --- Error detection -------------------------------------------------------------------------

const CORRUPT_LINE_RE = /<(DATA|RX)ERROR/;

function compact(line) {
  return String(line).toUpperCase().replace(/\s+/g, '');
}

/** Strips status prefixes some adapters glue to the next text ("SEARCHING...", "BUS INIT: ...OK"). */
function stripStatusPrefix(c) {
  return c.replace(/^SEARCHING\.*/, '').replace(/^BUSINIT:?\.*OK/, '');
}

/** @returns {[string, string?]|null} [code, detail] for a compacted line, or null. */
function matchErrorLine(c) {
  const s = stripStatusPrefix(c);
  if (!s) return null;
  if (s.startsWith('NODATA')) return ['NO_DATA'];
  if (s.startsWith('UNABLETOCONNECT')) return ['UNABLE_TO_CONNECT'];
  if (s.startsWith('BUSINIT') && s.includes('ERR')) return ['BUS_INIT_ERROR'];
  if (s.startsWith('BUSERROR')) return ['BUS_ERROR'];
  if (s.startsWith('BUSBUSY')) return ['BUS_BUSY'];
  if (s.startsWith('CANERROR')) return ['CAN_ERROR'];
  if (s.includes('RXERROR')) return ['RX_ERROR'];
  if (s.includes('DATAERROR')) return ['DATA_ERROR'];
  if (s.startsWith('BUFFERFULL')) return ['BUFFER_FULL'];
  if (s.startsWith('STOPPED')) return ['STOPPED'];
  if (s.startsWith('FBERROR')) return ['FB_ERROR'];
  if (s.startsWith('LVRESET')) return ['LV_RESET'];
  if (/^!?ACTALERT/.test(s)) return ['ACT_ALERT'];
  if (/^!?LPALERT/.test(s)) return ['LP_ALERT'];
  const m = /^ERR([0-9A-F]{2})(?![0-9A-F])/.exec(s);
  if (m) return ['ELM_ERROR', `ERR${m[1]}`];
  if (/^\?+$/.test(s)) return ['UNKNOWN_COMMAND'];
  return null;
}

/**
 * Finds the adapter error in a response. Returns an error only when there is no usable hex data
 * line (another ECU may have answered fine while one line is corrupted).
 * Codes: NO_DATA, UNABLE_TO_CONNECT, BUS_INIT_ERROR, BUS_ERROR, BUS_BUSY, CAN_ERROR, DATA_ERROR,
 * RX_ERROR, BUFFER_FULL, STOPPED, FB_ERROR, LV_RESET, ACT_ALERT, LP_ALERT, ELM_ERROR (ERRxx, see
 * `detail`), UNKNOWN_COMMAND ('?').
 * @param {string[]|string} lines Lines from {@link splitLines} (a raw string is split first).
 * @returns {null|ElmErrorInfo}
 */
export function detectError(lines) {
  const list = Array.isArray(lines) ? lines : splitLines(lines);
  if (tokenize(list).length > 0) return null;
  for (const line of list) {
    if (typeof line !== 'string') continue;
    const hit = matchErrorLine(compact(line));
    if (hit) return makeError(hit[0], hit[1]);
  }
  return null;
}

// --- Response parsing ------------------------------------------------------------------------

/**
 * @typedef {{ kind: 'hex', hex: string } | { kind: 'frame', idx: number, hex: string }} Token
 */

/** Keeps usable data lines: plain hex lines and H0 multi-frame segment lines ("0:4902…"). */
function tokenize(lines) {
  /** @type {Token[]} */
  const out = [];
  for (const raw of lines) {
    if (typeof raw !== 'string') continue;
    let c = compact(raw);
    if (!c || CORRUPT_LINE_RE.test(c)) continue;
    c = stripStatusPrefix(c);
    if (!c) continue;
    const seg = /^([0-9A-F]):([0-9A-F]*)$/.exec(c);
    if (seg) {
      out.push({ kind: 'frame', idx: parseInt(seg[1], 16), hex: seg[2] });
      continue;
    }
    if (c.length >= 2 && /^[0-9A-F]+$/.test(c)) out.push({ kind: 'hex', hex: c });
  }
  return out;
}

/**
 * Parses data lines into OBD messages.
 * - CAN + headers: groups frames by header (11-bit '7E8' or 29-bit '18DAF110', told apart by the line
 *   length parity), ISO-TP reassembly via the PCI byte (SF/FF/CF, sequence wraps F→0), padding removed.
 *   Incomplete or out-of-sequence multi-frame messages are dropped.
 * - CAN without headers: "014 / 0: / 1:" formatting (interleaved replies are matched by segment
 *   number) and plain single-frame lines; ecu null.
 * - Non-CAN + headers: 3 header bytes (ecu = 3rd byte) and the trailing check byte stripped (KWP
 *   length from the format byte when consistent). Non-CAN without headers: whole line.
 * - Unknown protocol (null or '0'): tries CAN first, then non-CAN.
 * Non-hex lines (SEARCHING..., BUS INIT: ...OK, OK, errors) and corrupted lines ('<DATA ERROR',
 * '<RX ERROR') are ignored.
 * @param {string[]|string} lines
 * @param {{ protocol?: string|null, headers?: boolean }} [options]
 * @returns {Message[]}
 */
export function parseResponse(lines, options = {}) {
  const list = Array.isArray(lines) ? lines : splitLines(lines);
  const opts = options && typeof options === 'object' ? options : {};
  const headers = opts.headers === true;
  const code = normalizeProtocolCode(opts.protocol);
  const tokens = tokenize(list);
  if (!tokens.length) return [];
  if (code === null || code === '0') {
    const can = parseCan(tokens, headers);
    return can.length ? can : parseNonCan(tokens, headers, null);
  }
  return CAN_CODES.has(code) ? parseCan(tokens, headers) : parseNonCan(tokens, headers, code);
}

function parseCan(tokens, headers) {
  return headers ? parseCanWithHeaders(tokens) : parseCanWithoutHeaders(tokens);
}

function parseCanWithHeaders(tokens) {
  /** @type {Message[]} */
  const out = [];
  /** @type {Map<string, { expected: number, data: number[], nextSeq: number }|null>} */
  const pending = new Map();
  for (const t of tokens) {
    if (t.kind !== 'hex') continue;
    // 11-bit header = 3 hex digits + whole bytes → odd length; 29-bit = 8 digits → even length.
    const headerLen = t.hex.length % 2 === 1 ? 3 : 8;
    if (t.hex.length < headerLen + 2) continue;
    const ecu = t.hex.slice(0, headerLen);
    const bytes = hexToBytes(t.hex.slice(headerLen));
    if (!bytes || !bytes.length) continue;
    const pci = bytes[0];
    const type = pci >> 4;
    if (type === 0) {
      // Single frame: low nibble = payload length (1..7 on classic CAN).
      const len = pci & 0x0f;
      if (len === 0 || len > 7 || len > bytes.length - 1) continue;
      pending.delete(ecu);
      out.push({ ecu, bytes: bytes.slice(1, 1 + len) });
    } else if (type === 1) {
      // First frame: 12-bit total length, then up to 6 data bytes.
      if (bytes.length < 2) continue;
      const expected = ((pci & 0x0f) << 8) | bytes[1];
      if (expected === 0) continue;
      const data = bytes.slice(2);
      if (data.length >= expected) {
        pending.delete(ecu);
        out.push({ ecu, bytes: data.slice(0, expected) });
      } else {
        pending.set(ecu, { expected, data, nextSeq: 1 });
      }
    } else if (type === 2) {
      // Consecutive frame: sequence number in the low nibble (…, F, 0, 1, …).
      const p = pending.get(ecu);
      if (!p) continue;
      if ((pci & 0x0f) !== p.nextSeq) {
        pending.delete(ecu); // lost or out-of-order frame: the message cannot be trusted
        continue;
      }
      p.data.push(...bytes.slice(1));
      p.nextSeq = (p.nextSeq + 1) & 0x0f;
      if (p.data.length >= p.expected) {
        pending.delete(ecu);
        out.push({ ecu, bytes: p.data.slice(0, p.expected) });
      }
    }
    // type 3 (flow control) and invalid PCI values are ignored.
  }
  return out;
}

function parseCanWithoutHeaders(tokens) {
  /** @type {Message[]} */
  const out = [];
  /** @type {{ expected: number, data: number[], nextIdx: number }[]} */
  const pending = [];
  for (const t of tokens) {
    if (t.kind === 'hex') {
      if (t.hex.length === 3) {
        // Length line of a multi-frame reply ("014" = 20 bytes follow in "N:" lines).
        const expected = parseInt(t.hex, 16);
        if (expected > 0) pending.push({ expected, data: [], nextIdx: 0 });
        continue;
      }
      const bytes = hexToBytes(t.hex);
      if (bytes && bytes.length) out.push({ ecu: null, bytes });
      continue;
    }
    // Segment line: give it to the oldest pending reply that expects this segment number.
    const bytes = hexToBytes(t.hex);
    if (!bytes) continue;
    const target = pending.find((p) => p.nextIdx === t.idx);
    if (!target) continue;
    target.data.push(...bytes);
    target.nextIdx = (target.nextIdx + 1) & 0x0f;
    if (target.data.length >= target.expected) {
      pending.splice(pending.indexOf(target), 1);
      out.push({ ecu: null, bytes: target.data.slice(0, target.expected) });
    }
  }
  return out;
}

function parseNonCan(tokens, headers, code) {
  /** @type {Message[]} */
  const out = [];
  for (const t of tokens) {
    if (t.kind !== 'hex') continue;
    const bytes = hexToBytes(t.hex);
    if (!bytes || !bytes.length) continue;
    if (!headers) {
      out.push({ ecu: null, bytes });
      continue;
    }
    // 3 header bytes + at least one data byte + check byte.
    if (bytes.length < 5) continue;
    let data = bytes.slice(3, -1);
    if (code !== null && KWP_CODES.has(code)) {
      // ISO 14230: the low 6 bits of the format byte give the data length when non-zero.
      const len = bytes[0] & 0x3f;
      if (len > 0 && len === bytes.length - 4) data = bytes.slice(3, 3 + len);
    }
    out.push({ ecu: byteHex(bytes[2]), bytes: data });
  }
  return out;
}

// --- Payload helpers -------------------------------------------------------------------------

/**
 * Decodes the two DTC bytes into text ('P0133'). Bits 7-6 of b1: P/C/B/U; bits 5-4: first digit;
 * bits 3-0: second digit (hex); b2: last two hex digits.
 * @param {number} b1
 * @param {number} b2
 * @returns {string}
 */
export function decodeDtc(b1, b2) {
  const a = Number(b1) & 0xff;
  const b = Number(b2) & 0xff;
  return 'PCBU'[a >> 6] + ((a >> 4) & 0x03) + (a & 0x0f).toString(16).toUpperCase() + byteHex(b);
}

/**
 * Lists the DTCs of one mode 03/07/0A reply (bytes start at the response mode byte 0x43/0x47/0x4A).
 * CAN: `43 NN b1 b2 …` (NN = count, never reads past it). Non-CAN: no count, 3 slots per message.
 * Empty slots (0000) are skipped.
 * @param {number[]} bytes
 * @param {{ can?: boolean }} [options]  can defaults to true.
 * @returns {string[]}
 */
export function parseDtcPayload(bytes, { can = true } = {}) {
  if (!Array.isArray(bytes) || bytes.length < 2) return [];
  let start;
  let count;
  if (can) {
    start = 2;
    count = Math.min(Number(bytes[1]) || 0, Math.floor((bytes.length - 2) / 2));
  } else {
    start = 1;
    count = Math.floor((bytes.length - 1) / 2);
  }
  const out = [];
  for (let i = 0; i < count; i++) {
    const b1 = bytes[start + i * 2];
    const b2 = bytes[start + i * 2 + 1];
    if (!isByte(b1) || !isByte(b2)) continue;
    if (b1 === 0 && b2 === 0) continue;
    out.push(decodeDtc(b1, b2));
  }
  return out;
}

function isByte(v) {
  return Number.isInteger(v) && v >= 0 && v <= 0xff;
}

/**
 * Decodes a 4-byte "supported PIDs" bitmap: bit 7 of byte A = base+1 … bit 0 of byte D = base+0x20.
 * @param {number} base  0x00, 0x20, 0x40…
 * @param {ArrayLike<number>} data  The 4 bitmap bytes (extra bytes ignored).
 * @returns {number[]} ascending PIDs.
 */
export function decodeSupportedBitmap(base, data) {
  const out = [];
  if (!Number.isInteger(base) || base < 0 || !data || typeof data.length !== 'number') return out;
  const n = Math.min(4, data.length);
  for (let i = 0; i < n; i++) {
    const byte = data[i];
    if (!isByte(byte)) continue;
    for (let bit = 0; bit < 8; bit++) {
      if (byte & (0x80 >> bit)) out.push(base + i * 8 + bit + 1);
    }
  }
  return out;
}

/**
 * Extracts the firmware version from an id string: 'ELM327 v2.1' → '2.1', 'ELM327 v1.4b' → '1.4b',
 * 'STN1110 v4.2.0' → '4.2.0'.
 * @param {string} idString
 * @returns {string|null}
 */
export function parseVersion(idString) {
  if (typeof idString !== 'string') return null;
  const m = /v\s*(\d+(?:\.\d+)+)([a-z])?/i.exec(idString) || /(?:^|\s)(\d+(?:\.\d+)+)([a-z])?(?=\s|$)/i.exec(idString);
  if (!m) return null;
  return m[1] + (m[2] ? m[2].toLowerCase() : '');
}

/**
 * Parses an ATRV answer ('12.6V', '12,6V', '14.2 V').
 * @param {string[]|string} input lines or raw text
 * @returns {number|null} volts (0..40) or null.
 */
export function parseVoltage(input) {
  const lines = Array.isArray(input) ? input : splitLines(input);
  for (const line of lines) {
    if (typeof line !== 'string') continue;
    // The number must stand alone ("ELM327 v1.5" must not read as 27 V).
    const m = /(?<![\w.,])(\d{1,2}(?:[.,]\d{1,3})?)\s*V(?![A-Z0-9])/i.exec(line) || /^(\d{1,2}(?:[.,]\d{1,3})?)$/.exec(line.trim());
    if (!m) continue;
    const v = parseFloat(m[1].replace(',', '.'));
    if (Number.isFinite(v) && v >= 0 && v <= 40) return v;
  }
  return null;
}

/**
 * Parses an ATDPN answer: 'A6' → { code: '6', auto: true }, '6' → { code: '6', auto: false },
 * 'A' → J1939 ({ code: 'A', auto: false }), 'AA' → { code: 'A', auto: true }.
 * @param {string[]|string} input
 * @returns {{ code: string, auto: boolean }|null}
 */
export function parseProtocolNumber(input) {
  const lines = Array.isArray(input) ? input : splitLines(input);
  for (const line of lines) {
    if (typeof line !== 'string') continue;
    const m = /^(A?)([0-9A-C])$/.exec(compact(line));
    if (m) return { code: m[2], auto: m[1] === 'A' };
  }
  return null;
}

/**
 * Maps an ATDP description ('AUTO, ISO 15765-4 (CAN 11/500)') to the protocol number.
 * @param {string} text
 * @returns {string|null}
 */
export function protocolFromDescription(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const s = text.toUpperCase().replace(/\s+/g, ' ');
  if (s.includes('J1939')) return 'A';
  if (s.includes('USER1')) return 'B';
  if (s.includes('USER2')) return 'C';
  if (s.includes('15765') || s.includes('CAN')) {
    const m = /(11|29)\s*\/\s*(500|250)/.exec(s);
    if (!m) return null;
    if (m[1] === '11') return m[2] === '500' ? '6' : '8';
    return m[2] === '500' ? '7' : '9';
  }
  if (s.includes('14230')) return /5\s*BAUD|SLOW/.test(s) ? '4' : '5';
  if (s.includes('9141')) return '3';
  if (s.includes('VPW')) return '2';
  if (s.includes('PWM')) return '1';
  return null;
}
