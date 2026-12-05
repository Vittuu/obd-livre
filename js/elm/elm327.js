// OBD Livre — ELM327 driver.
//
// Works with any Transport (docs/ARCHITECTURE.md 4.1): Web Serial, Web Bluetooth or the simulator.
// No DOM, no navigator: runs in Node and in the browser. Only setTimeout/clearTimeout are used.
//
// Design notes
//  - Every adapter exchange goes through one promise queue. A queued operation may run several
//    commands (e.g. "ATSH7DF" + "0100" for request(scope 'all')) without other callers interleaving.
//  - A command is written as text + '\r' (never a bare '\r', which repeats the last command on a real
//    ELM327) and its reply is collected until the '>' prompt.
//  - After a timeout the next command first waits a little for the late '>' and discards it; an empty
//    late prompt that still shows up during the next command is skipped as well.
//  - "SEARCHING..." / "BUS INIT" in a partial reply extends the timeout to the search timeout, so an
//    automatic protocol search (up to ~20 s) is never cut short.
//  - The adapter state (echo, headers, current ATSH) is tracked from the commands that succeeded, so
//    redundant ATSH are not sent and replies are parsed with the right format.
//  - Self-healing: an LV RESET, ERR94, a stray "ELM327" banner, an echo that comes back or a reply
//    that only parses with headers off mean the adapter lost its settings (cheap clones brown out
//    while cranking): the configuration is re-applied and the request retried once.
//  - Optimizations (CAN 11-bit, reference car): physical addressing (ATSH 7E0) plus the
//    response-count digit, and multi-PID requests. init() verifies each one and keeps only what works.
//    What is used = what the user requested (setOptimizations(), kept across init()) AND what the
//    last init() verified; capabilities are always tested, whatever was requested.
//    The datasheet defines the count digit as the number of lines to wait for; whether a multi-frame
//    ISO-TP reply counts as one is verified at init with a multi-frame multi-PID request. When it is
//    not, the digit is only used for replies that fit in one CAN frame.

import {
  PROTOCOL_NAMES,
  ERROR_MESSAGES,
  makeError,
  negativeResponseError,
  normalizeProtocolCode,
  isCanProtocol,
  is29BitCanProtocol,
  splitLines,
  detectError,
  parseResponse,
  parseVersion,
  parseVoltage,
  parseProtocolNumber,
  protocolFromDescription,
  decodeSupportedBitmap,
} from './parse.js';

/**
 * Default timeouts in milliseconds (all overridable through the constructor's `timeouts` option).
 * - command: default for send() and AT commands
 * - request: OBD requests once the protocol is known
 * - search:  OBD requests that may trigger an automatic protocol search
 * - reset:   ATZ / ATWS
 * - resync:  how long the next command waits for a late '>' after a timeout
 * - settle:  pause before retrying ATZ, so stray output can arrive and be discarded
 * @type {Readonly<{command:number, request:number, search:number, reset:number, resync:number, settle:number}>}
 */
export const DEFAULT_TIMEOUTS = Object.freeze({
  command: 2500,
  request: 5000,
  search: 25000,
  reset: 5000,
  resync: 1000,
  settle: 300,
});

const PROMPT = '>';
const MAX_BUFFER_CHARS = 64 * 1024;
const SEARCH_MARKER_RE = /SEARCHING|BUS\s*INIT/i;
const ID_LINE_RE = /ELM327|STN|OBD/i;
const FUNCTIONAL_11 = '7DF';

// Data lengths of the PIDs used by the multi-PID self test (js/elm must not import js/obd).
const TEST_PID_LENGTHS = Object.freeze({
  0x04: 1, 0x05: 1, 0x06: 1, 0x07: 1, 0x0b: 1, 0x0c: 2, 0x0d: 1, 0x0e: 1, 0x0f: 1, 0x10: 2, 0x11: 1,
});
const TEST_PID_ORDER = [0x0c, 0x0d, 0x05, 0x11, 0x0b, 0x0f, 0x04, 0x0e, 0x06, 0x07, 0x10];

/**
 * Error thrown by the driver when the link is gone. `code` is 'DISCONNECTED'; `message` is pt-BR.
 */
export class ElmError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'ElmError';
    this.code = code;
  }
}

function disconnectedError() {
  return new ElmError('DISCONNECTED', ERROR_MESSAGES.DISCONNECTED);
}

/**
 * @typedef {import('./parse.js').Message} Message
 * @typedef {import('./parse.js').ElmErrorInfo} ElmErrorInfo
 */

/**
 * @typedef {Object} SendResult
 * @property {boolean} ok              true when the adapter answered without an error line
 * @property {string[]} lines          reply lines without the echo
 * @property {string} raw              everything received for this command (echo, CRs, '>')
 * @property {null|ElmErrorInfo} error
 * @property {number} ms               round-trip time
 */

/**
 * A final refusal `7F <mode> <nrc>` of one ECU.
 * @typedef {Object} NegativeReply
 * @property {string|null} ecu  responder ('7E9'…); null with headers off
 * @property {number} nrc       negative response code (0x22 = conditions not correct…)
 */

/**
 * @typedef {Object} RequestResult
 * @property {Message[]} messages      positive replies only (first byte = expected mode)
 * @property {null|ElmErrorInfo} error null when at least one positive reply arrived
 * @property {NegativeReply[]} negatives  final refusals of ECUs that did not answer positively, also
 *   when other ECUs did (e.g. one ECU refuses mode 04 while another clears). NRC 0x78 ("response
 *   pending") is not final and never listed. One entry per ECU; always an array.
 * @property {number} ms
 */

/**
 * @typedef {Object} Optimizations
 * @property {boolean} multiPid       up to 6 PIDs per mode 01 request (CAN only)
 * @property {boolean} responseCount  response-count digit (needs physical addressing)
 * @property {boolean} physical       engine requests sent to 7E0 instead of the 7DF broadcast
 */

/**
 * @typedef {Object} InitResult
 * @property {string|null} adapterId          e.g. 'ELM327 v1.5'
 * @property {string|null} version            e.g. '1.5'
 * @property {number|null} voltage            ATRV reading
 * @property {{ code: string, name: string, auto: boolean, description: string|null }|null} protocol
 * @property {string[]} ecus                  responders to 0100 (empty with headers off)
 * @property {string|null} engineEcu
 * @property {number[]} supported01           from the 0100 bitmap of all ECUs (may include 0x20)
 * @property {boolean} connected              true when the car answered 0100
 * @property {null|ElmErrorInfo} error
 * @property {Optimizations} optimizations    what will be used: requested through setOptimizations()
 *   (kept across init(), so call it before init() with the user's settings) AND verified by this init()
 * @property {Optimizations} capabilities     what this init() verified, regardless of setOptimizations()
 *   (all false when the car did not answer, on non-CAN protocols or with `optimize: false`)
 * @property {boolean} headers                header mode actually in use
 * @property {string[]} notes                 pt-BR remarks (clone limitations, fallbacks…)
 */

/**
 * ELM327 driver: command queue, response collection and parsing, initialization and addressing.
 */
export class ELM327 {
  /**
   * @param {Object} transport  Transport per docs/ARCHITECTURE.md 4.1.
   * @param {Object} [options]
   * @param {(dir: 'tx'|'rx'|'info'|'error', text: string) => void} [options.onLog]
   * @param {() => number} [options.now]  clock used for `ms` measurements
   * @param {Partial<typeof DEFAULT_TIMEOUTS>} [options.timeouts]  overrides (mainly for tests)
   */
  constructor(transport, options = {}) {
    if (!transport || typeof transport.write !== 'function' || typeof transport.onData !== 'function'
      || typeof transport.onClose !== 'function') {
      throw new TypeError('ELM327: transporte inválido (precisa de write, onData e onClose).');
    }
    const { onLog, now, timeouts } = options && typeof options === 'object' ? options : {};
    this._transport = transport;
    this._onLog = typeof onLog === 'function' ? onLog : null;
    this._now = typeof now === 'function' ? now : () => Date.now();
    /** @type {{command:number, request:number, search:number, reset:number, resync:number, settle:number}} */
    this._timeouts = { ...DEFAULT_TIMEOUTS };
    if (timeouts && typeof timeouts === 'object') {
      for (const [k, v] of Object.entries(timeouts)) {
        if (Object.prototype.hasOwnProperty.call(DEFAULT_TIMEOUTS, k) && Number.isFinite(v) && v >= 0) this._timeouts[k] = v;
      }
    }

    this._buffer = '';
    /** @type {null|{ check: () => void, fail: (err: Error) => void }} */
    this._waiter = null;
    this._tail = Promise.resolve();
    this._closed = true;
    this._needsResync = false;
    this._strayPrompts = 0;
    this._needsReconfigure = false;
    this._initialized = false;

    // Adapter settings as last confirmed by the adapter.
    this._echo = true;
    this._headers = false;
    /** @type {string|null} null = power-on default (functional 7DF on 11-bit CAN) */
    this._txHeader = null;
    this._wantHeaders = true;

    // What we know about the car and the adapter.
    /** @type {string|null} */
    this._protocol = null;
    this._protocolAuto = false;
    /** @type {string|null} */
    this._protocolDescription = null;
    /** @type {string[]} */
    this._ecus = [];
    /** @type {string|null} */
    this._engineEcu = null;
    /** @type {string|null} */
    this._adapterId = null;

    this._optRequested = { multiPid: true, responseCount: true, physical: true };
    this._caps = { multiPid: false, responseCount: false, physical: false, countMultiFrame: false };
    /** @type {Record<string, boolean>} adapter answers observed during init (ATH1, ATAT1, ATS0, countDigit) */
    this._initChecks = {};
  }

  // --- Link ----------------------------------------------------------------------------------

  /**
   * Wires the transport callbacks and opens it (if not open yet). Rejects with the transport's
   * pt-BR error when the port cannot be opened.
   * @returns {Promise<void>}
   */
  async open() {
    this._transport.onData((chunk) => this._handleData(chunk));
    this._transport.onClose((err) => this._handleClose(err));
    if (!this._transport.isOpen) await this._transport.open();
    this._closed = false;
    this._buffer = '';
    this._needsResync = false;
    this._strayPrompts = 0;
  }

  /**
   * Closes the transport. Pending and queued commands fail with DISCONNECTED. Never throws.
   * @returns {Promise<void>}
   */
  async close() {
    const wasOpen = !this._closed;
    this._closed = true;
    this._failWaiter();
    try {
      await this._transport.close();
    } catch {
      // close() must never throw
    }
    if (wasOpen) this._log('info', 'Conexão com o adaptador encerrada.');
  }

  /** @returns {boolean} true while the link is usable. */
  get isOpen() {
    return !this._closed && this._transport.isOpen !== false;
  }

  // --- Public state --------------------------------------------------------------------------

  /** @returns {string|null} current protocol number ('6'), null when unknown. */
  get protocol() {
    return this._protocol;
  }

  /** @returns {{ code: string, name: string, auto: boolean, description: string|null }|null} */
  get protocolInfo() {
    if (!this._protocol) return null;
    return {
      code: this._protocol,
      name: PROTOCOL_NAMES[this._protocol] || this._protocolDescription || this._protocol,
      auto: this._protocolAuto,
      description: this._protocolDescription,
    };
  }

  /** @returns {boolean} true on CAN protocols ('6'..'C'). */
  get isCan() {
    return isCanProtocol(this._protocol);
  }

  /** @returns {boolean} true when the adapter prints headers (AT H1). */
  get headers() {
    return this._headers;
  }

  /** @returns {string|null} responder chosen as the engine ECU ('7E8', '18DAF110', '10'…). */
  get engineEcu() {
    return this._engineEcu;
  }

  /** @returns {string[]} ECUs that answered 0100 during init. */
  get ecus() {
    return [...this._ecus];
  }

  /** @returns {string|null} adapter id string ('ELM327 v1.5'). */
  get adapterId() {
    return this._adapterId;
  }

  /**
   * What the last init() proved to work, regardless of setOptimizations(). Lowered at run time when
   * an optimization stops working (ATSH refused, count digit answered '?'); the next init() tests
   * everything again.
   * @returns {Optimizations & { countMultiFrame: boolean }}
   */
  get capabilities() {
    return { ...this._caps };
  }

  /**
   * Whether the adapter accepted some configuration commands during the last init(): keys 'ATH1',
   * 'ATAT1', 'ATS0' and 'countDigit' (response-count digit), present only when actually tried.
   * Used by identify.js as extra evidence without resending anything.
   * @returns {Record<string, boolean>}
   */
  get initChecks() {
    return { ...this._initChecks };
  }

  /**
   * Optimizations in effect: requested through setOptimizations() AND verified by the last init()
   * (see `capabilities`). All false before init().
   * @returns {Optimizations}
   */
  get optimizations() {
    const physical = !!(this._optRequested.physical && this._caps.physical && this._physicalRequestId() !== null);
    return {
      multiPid: !!(this._optRequested.multiPid && this._caps.multiPid && this.isCan),
      responseCount: !!(physical && this._optRequested.responseCount && this._caps.responseCount),
      physical,
    };
  }

  /**
   * Enables or disables optimizations (the user's choice; all requested by default). Flags left
   * undefined keep their value. The choice is kept across init(): call this before init() with the
   * user's settings, and init() reports `optimizations` (requested AND verified) and `capabilities`
   * (verified, whatever was requested); never AND the result back into this method, or a flag that
   * failed once would stay off. An optimization is only used if init() also verified it, so passing
   * true never forces something the adapter failed. Can also be called after init(): header changes
   * are applied lazily by the next request().
   * @param {Partial<Optimizations>} [opts]
   */
  setOptimizations(opts = {}) {
    if (!opts || typeof opts !== 'object') return;
    for (const key of ['multiPid', 'responseCount', 'physical']) {
      if (opts[key] !== undefined) this._optRequested[key] = !!opts[key];
    }
  }

  // --- Commands ------------------------------------------------------------------------------

  /**
   * Sends one command (AT or OBD) and collects the reply until '>'.
   * Resolves with `{ ok:false, error:{code:'TIMEOUT'} }` on timeout; rejects only when the transport is
   * closed (ElmError with code 'DISCONNECTED').
   * @param {string} cmd
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<SendResult>}
   */
  send(cmd, options = {}) {
    const timeoutMs = options && Number.isFinite(options.timeoutMs) ? options.timeoutMs : this._timeouts.command;
    return this._enqueue(() => this._transact(cmd, { timeoutMs }));
  }

  /**
   * Reads the adapter supply voltage (ATRV).
   * @returns {Promise<number|null>}
   */
  readVoltage() {
    return this._enqueue(() => this._readVoltageInner());
  }

  /**
   * Sends an OBD request and returns the positive replies.
   * scope 'all' uses functional addressing (ATSH 7DF on 11-bit CAN when physical addressing is on) and
   * no response-count digit; scope 'engine' uses physical addressing / the count digit when enabled.
   * Replies whose first byte differs from `expectMode` (default: request mode + 0x40) are dropped;
   * a `7F <mode> <nrc>` reply alone becomes a NEGATIVE_RESPONSE error. Final refusals are always
   * listed in `negatives`, also next to positive replies of other ECUs.
   * @param {string} hex  e.g. '010C', '010C0D11', '03'
   * @param {Object} [options]
   * @param {'engine'|'all'} [options.scope='engine']
   * @param {number} [options.timeoutMs]
   * @param {number} [options.expectMode]
   * @param {number} [options.maxPayloadBytes]  largest possible reply payload (from the mode byte);
   *   lets the count digit be used when the reply is known to fit in one CAN frame (≤ 7 bytes).
   * @returns {Promise<RequestResult>}
   */
  request(hex, options = {}) {
    const o = options && typeof options === 'object' ? options : {};
    const opts = {
      scope: o.scope === 'all' ? 'all' : 'engine',
      timeoutMs: o.timeoutMs,
      expectMode: o.expectMode,
      maxPayloadBytes: o.maxPayloadBytes,
    };
    return this._enqueue(() => this._requestInner(hex, opts));
  }

  /**
   * Resets and configures the adapter, finds the protocol and the ECUs and tests the optimizations.
   * Sequence: ATZ (retried, then ATWS), ATE0, ATL0, ATS0, ATH1 (H0 fallback), ATAT1, ATSP{protocol},
   * 0100 (search), ATDPN, ATDP, optimization tests (CAN), ATRV.
   * onStep(stepKey, info) keys: reset, configure, search, protocol, ecus, optimize, voltage, done;
   * info always has `status` ('running'|'ok'|'warn'|'error') and usually a pt-BR `message`. The
   * 'optimize' info also has `optimizations`, `capabilities` and `requested`, and its message says
   * which optimizations are active, which the user turned off and whether the rest failed.
   * The optimizations are always tested; what is used also depends on setOptimizations(), which keeps
   * its value across init() (call it before init()). Everything learned before is forgotten here,
   * including optimizations lowered at run time.
   * Rejects only when the link drops (DISCONNECTED).
   * @param {Object} [options]
   * @param {string} [options.protocol='0']  '0' (auto) or '1'..'C'
   * @param {boolean} [options.headers=true]
   * @param {(stepKey: string, info: Object) => void} [options.onStep]
   * @param {boolean} [options.optimize=true]  run the optimization tests
   * @returns {Promise<InitResult>}
   */
  init(options = {}) {
    const o = options && typeof options === 'object' ? options : {};
    return this._enqueue(() => this._initImpl(o));
  }

  // --- Queue and low-level I/O ---------------------------------------------------------------

  _enqueue(fn) {
    const run = () => fn();
    const p = this._tail.then(run, run);
    this._tail = p.then(noop, noop);
    return p;
  }

  _log(dir, text) {
    if (!this._onLog) return;
    try {
      this._onLog(dir, text);
    } catch {
      // a faulty logger must not break the driver
    }
  }

  _handleData(chunk) {
    const text = chunkToText(chunk);
    if (!text) return;
    this._buffer += text;
    if (this._buffer.length > MAX_BUFFER_CHARS) this._buffer = this._buffer.slice(-MAX_BUFFER_CHARS);
    if (this._waiter) this._waiter.check();
  }

  _handleClose(err) {
    if (this._closed) return;
    this._closed = true;
    this._log('error', 'A conexão com o adaptador caiu' + (err && err.message ? `: ${err.message}` : '.'));
    this._failWaiter();
  }

  _failWaiter() {
    const w = this._waiter;
    this._waiter = null;
    if (w) w.fail(disconnectedError());
  }

  /**
   * Writes one command and waits for the prompt. Not queued: callers hold the queue.
   * @returns {Promise<SendResult>}
   */
  async _transact(cmd, { timeoutMs, extendOnSearch = true } = {}) {
    if (!this.isOpen) throw disconnectedError();
    const clean = sanitizeCommand(cmd);
    if (clean.error) return { ok: false, lines: [], raw: '', error: clean.error, ms: 0 };
    const command = clean.command;
    if (this._needsResync) await this._resync();
    if (!this.isOpen) throw disconnectedError();

    this._buffer = '';
    const started = this._now();
    this._log('tx', command);
    try {
      await this._transport.write(command + '\r');
    } catch {
      if (!this.isOpen) throw disconnectedError();
      const error = makeError('WRITE_FAILED');
      this._log('error', `${command}: ${error.message}`);
      return { ok: false, lines: [], raw: '', error, ms: Math.max(0, this._now() - started) };
    }

    const tmo = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : this._timeouts.command;
    const { raw, timedOut } = await this._waitForPrompt(tmo, extendOnSearch);
    const ms = Math.max(0, this._now() - started);
    const norm = compactCommand(command);
    let lines = splitLines(raw);
    let echoed = false;
    if (lines.length && compactCommand(lines[0]) === norm) {
      lines = lines.slice(1);
      echoed = true;
    }

    if (timedOut) {
      this._needsResync = true;
      this._strayPrompts = 1;
      const error = makeError('TIMEOUT');
      this._log('error', `${command}: ${error.message}`);
      return { ok: false, lines, raw, error, ms };
    }
    this._strayPrompts = 0;
    const error = detectError(lines);
    this._log('rx', lines.length ? lines.join('\n') : '(resposta vazia)');
    this._track(norm, lines, error, echoed);
    return { ok: error === null, lines, raw, error, ms };
  }

  _waitForPrompt(timeoutMs, extendOnSearch) {
    return new Promise((resolve, reject) => {
      let extended = false;
      let timer = null;
      let settled = false;
      const finish = (timedOut) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this._waiter === waiter) this._waiter = null;
        const idx = this._buffer.indexOf(PROMPT);
        let raw;
        if (!timedOut && idx >= 0) {
          raw = this._buffer.slice(0, idx + 1);
          this._buffer = this._buffer.slice(idx + 1);
        } else {
          raw = this._buffer;
          this._buffer = '';
        }
        resolve({ raw, timedOut });
      };
      const waiter = {
        check: () => {
          if (settled) return;
          // A late, empty prompt from a command that timed out is not this command's reply.
          while (this._strayPrompts > 0) {
            const i = this._buffer.indexOf(PROMPT);
            if (i < 0 || this._buffer.slice(0, i).replace(/[\s\x00]/g, '') !== '') break;
            this._buffer = this._buffer.slice(i + 1);
            this._strayPrompts--;
            this._log('info', 'Descartado um ">" atrasado de um comando anterior.');
          }
          if (this._buffer.includes(PROMPT)) {
            finish(false);
            return;
          }
          if (extendOnSearch && !extended && SEARCH_MARKER_RE.test(this._buffer)) {
            extended = true;
            clearTimeout(timer);
            timer = setTimeout(() => finish(true), Math.max(timeoutMs, this._timeouts.search));
          }
        },
        fail: (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this._waiter === waiter) this._waiter = null;
          reject(err);
        },
      };
      timer = setTimeout(() => finish(true), timeoutMs);
      this._waiter = waiter;
      waiter.check();
    });
  }

  /** After a timeout: wait up to `resync` ms for the late '>' and drop whatever arrived. */
  async _resync() {
    this._needsResync = false;
    if (this._buffer.includes(PROMPT)) {
      this._buffer = '';
      this._strayPrompts = 0;
      this._log('info', 'Descartada a resposta atrasada do comando anterior.');
      return;
    }
    if (this._timeouts.resync > 0) {
      await new Promise((resolve, reject) => {
        let timer = null;
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this._waiter === waiter) this._waiter = null;
          resolve();
        };
        const waiter = {
          check: () => {
            if (this._buffer.includes(PROMPT)) {
              this._strayPrompts = 0;
              this._log('info', 'Descartada a resposta atrasada do comando anterior.');
              done();
            }
          },
          fail: (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (this._waiter === waiter) this._waiter = null;
            reject(err);
          },
        };
        timer = setTimeout(done, this._timeouts.resync);
        this._waiter = waiter;
      });
    }
    this._buffer = '';
  }

  /** Short pause, then drop any stray output (used between reset attempts). */
  async _settle() {
    if (this._timeouts.settle > 0) await delay(this._timeouts.settle);
    if (!this.isOpen) throw disconnectedError();
    this._buffer = '';
  }

  /** Updates the tracked adapter state after a command. */
  _track(norm, lines, error, echoed) {
    const isAt = norm.startsWith('AT');
    if (!error && /^AT(Z|WS|D)$/.test(norm)) {
      this._resetAdapterState();
      if (this._initialized) this._needsReconfigure = true;
      return;
    }
    const isObd = /^[0-9A-F]+$/.test(norm);
    const spontaneousReset = lines.some((l) => /^LV\s*RESET/i.test(l) || /^ERR\s*94/i.test(l))
      || (isObd && lines.some((l) => /^ELM327/i.test(l)))
      || (echoed && this._echo === false && norm !== 'ATE1');
    if (spontaneousReset) {
      this._resetAdapterState();
      if (this._initialized) {
        this._needsReconfigure = true;
        this._log('info', 'O adaptador reiniciou sozinho (queda de tensão ou erro interno); a configuração será refeita.');
      }
      return;
    }
    if (error || !isAt) return;
    let m;
    if ((m = /^ATE([01])$/.exec(norm))) this._echo = m[1] === '1';
    else if ((m = /^ATH([01])$/.exec(norm))) this._headers = m[1] === '1';
    else if ((m = /^ATSH([0-9A-F]{3}|[0-9A-F]{6}|[0-9A-F]{8})$/.exec(norm))) this._txHeader = m[1];
    else if (/^AT(SP|TP)/.test(norm)) {
      this._protocol = null;
      this._protocolAuto = false;
    }
  }

  _resetAdapterState() {
    this._echo = true;
    this._headers = false;
    this._txHeader = null;
  }

  /** Re-applies the init() settings after the adapter lost them. */
  async _reconfigure() {
    this._needsReconfigure = false;
    this._log('info', 'Reaplicando a configuração do adaptador…');
    const opts = { timeoutMs: this._timeouts.command, extendOnSearch: false };
    for (const cmd of ['ATE0', 'ATL0', 'ATS0', this._wantHeaders ? 'ATH1' : 'ATH0', 'ATAT1']) {
      await this._transact(cmd, opts);
    }
  }

  async _readVoltageInner() {
    const r = await this._transact('ATRV', { timeoutMs: this._timeouts.command, extendOnSearch: false });
    return r.ok ? parseVoltage(r.lines) : null;
  }

  // --- Addressing ----------------------------------------------------------------------------

  _isCan11() {
    return this._protocol === '6' || this._protocol === '8';
  }

  /** Physical request id for the engine ECU on 11-bit CAN (response id − 8), else null. */
  _physicalRequestId() {
    if (!this._isCan11()) return null;
    const e = this._engineEcu;
    if (typeof e !== 'string' || !/^7E[89A-F]$/.test(e)) return null;
    return (parseInt(e, 16) - 8).toString(16).toUpperCase();
  }

  _headerIs(target) {
    let cur = this._txHeader;
    if (cur === null) return target === FUNCTIONAL_11;
    if (cur.length === 6 && cur.startsWith('000')) cur = cur.slice(3);
    return cur === target;
  }

  // --- OBD requests --------------------------------------------------------------------------

  async _requestInner(hex, opts) {
    const started = this._now();
    const { scope, timeoutMs, expectMode, maxPayloadBytes } = opts;
    const retried = opts._retried === true;
    const norm = typeof hex === 'string' ? hex.replace(/\s+/g, '').toUpperCase() : '';
    if (!/^(?:[0-9A-F]{2})+$/.test(norm)) return { messages: [], error: makeError('INVALID_REQUEST'), ms: 0, negatives: [] };
    if (!this.isOpen) throw disconnectedError();
    if (this._needsReconfigure) await this._reconfigure();

    const mode = parseInt(norm.slice(0, 2), 16);
    const expect = Number.isInteger(expectMode) ? expectMode & 0xff : (mode + 0x40) & 0xff;
    const cmdOpts = { timeoutMs: this._timeouts.command, extendOnSearch: false };

    // 1. Addressing on 11-bit CAN: physical (engine only) or functional (everyone).
    let physicalActive = false;
    if (this._isCan11()) {
      const physId = this._physicalRequestId();
      const wantPhysical = scope !== 'all' && physId !== null && this.optimizations.physical;
      const target = wantPhysical ? physId : FUNCTIONAL_11;
      if (!this._headerIs(target)) {
        const r = await this._transact('ATSH' + target, cmdOpts);
        if (!r.ok && wantPhysical) {
          this._caps.physical = false;
          this._caps.responseCount = false;
          this._log('info', 'O adaptador recusou o endereçamento direto (ATSH); voltando ao modo normal.');
          if (!this._headerIs(FUNCTIONAL_11)) await this._transact('ATSH' + FUNCTIONAL_11, cmdOpts);
        }
      }
      physicalActive = wantPhysical && this._headerIs(physId);
    }

    // 2. Response-count digit: one ECU addressed, simple modes only (01, 02).
    let digit = '';
    if (physicalActive && this.optimizations.responseCount && (mode === 0x01 || mode === 0x02) && norm.length > 2) {
      const fitsOneFrame = Number.isFinite(maxPayloadBytes) && maxPayloadBytes > 0 && maxPayloadBytes <= 7;
      if (this._caps.countMultiFrame || fitsOneFrame) digit = '1';
    }

    // 3. Send.
    const tmo = Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : (this._protocol ? this._timeouts.request : this._timeouts.search);
    const res = await this._transact(norm + digit, { timeoutMs: tmo });

    // 4. Self-healing, at most once per request.
    if (!retried) {
      if (digit && res.error && res.error.code === 'UNKNOWN_COMMAND') {
        this._caps.responseCount = false;
        this._log('info', 'O adaptador não aceita o dígito de quantidade de respostas; otimização desativada.');
        return this._retryRequest(hex, opts, started);
      }
      if (this._needsReconfigure) {
        await this._reconfigure();
        return this._retryRequest(hex, opts, started);
      }
    }
    if (res.error) return { messages: [], error: res.error, ms: Math.max(0, this._now() - started), negatives: [] };

    // 5. A search happened (or the protocol is unknown): learn the protocol before parsing.
    if (this._protocol === null || res.lines.some((l) => /SEARCHING/i.test(l))) await this._refreshProtocol();

    const messages = parseResponse(res.lines, { protocol: this._protocol, headers: this._headers });
    const positives = messages.filter((m) => m.bytes.length > 0 && m.bytes[0] === expect);
    if (!positives.length && this._headers && !retried) {
      const alt = parseResponse(res.lines, { protocol: this._protocol, headers: false });
      if (alt.some((m) => m.bytes[0] === expect)) {
        // Data without headers although H1 was set: the adapter silently went back to defaults.
        this._log('info', 'O adaptador perdeu a configuração (cabeçalhos desligados); refazendo.');
        this._resetAdapterState();
        await this._reconfigure();
        return this._retryRequest(hex, opts, started);
      }
    }
    const ms = Math.max(0, this._now() - started);
    // Refusals of other ECUs must not vanish behind a positive reply (one ECU may refuse mode 04
    // while another clears).
    const negatives = finalNegatives(messages, mode, positives);
    if (positives.length) return { messages: positives, error: null, ms, negatives };
    const refusals = messages.filter((m) => m.bytes.length >= 3 && m.bytes[0] === 0x7f && m.bytes[1] === mode);
    if (refusals.length) {
      const final = refusals.filter((m) => m.bytes[2] !== 0x78);
      const pick = (final.length ? final : refusals)[(final.length ? final : refusals).length - 1];
      return { messages: [], error: negativeResponseError(pick.bytes[2], mode), ms, negatives };
    }
    return { messages: [], error: makeError('INVALID_RESPONSE'), ms, negatives };
  }

  async _retryRequest(hex, opts, started) {
    const r = await this._requestInner(hex, { ...opts, _retried: true });
    return { ...r, ms: Math.max(0, this._now() - started) };
  }

  /** ATDPN (ATDP as fallback) after a search. */
  async _refreshProtocol() {
    const cmdOpts = { timeoutMs: this._timeouts.command, extendOnSearch: false };
    const dpn = await this._transact('ATDPN', cmdOpts);
    let parsed = dpn.ok ? parseProtocolNumber(dpn.lines) : null;
    if (!parsed || parsed.code === '0') {
      const dp = await this._transact('ATDP', cmdOpts);
      const text = dp.ok ? dp.lines.join(' ').trim() : '';
      const code = protocolFromDescription(text);
      if (code) parsed = { code, auto: /AUTO/i.test(text) };
      if (text) this._protocolDescription = text;
    }
    if (parsed && parsed.code !== '0') {
      this._protocol = parsed.code;
      this._protocolAuto = parsed.auto;
    }
  }

  // --- Initialization ------------------------------------------------------------------------

  async _initImpl({ protocol = '0', headers = true, onStep, optimize = true }) {
    const step = (key, info) => {
      if (typeof onStep !== 'function') return;
      try {
        onStep(key, info);
      } catch (err) {
        this._log('error', `onStep(${key}): ${err && err.message ? err.message : err}`);
      }
    };
    if (!this.isOpen) throw disconnectedError();
    const cmdOpts = { timeoutMs: this._timeouts.command, extendOnSearch: false };

    // Forget what was learned on a previous connection.
    this._initialized = false;
    this._needsReconfigure = false;
    this._protocol = null;
    this._protocolAuto = false;
    this._protocolDescription = null;
    this._ecus = [];
    this._engineEcu = null;
    this._adapterId = null;
    this._caps = { multiPid: false, responseCount: false, physical: false, countMultiFrame: false };
    this._initChecks = {};

    /** @type {InitResult} */
    const result = {
      adapterId: null,
      version: null,
      voltage: null,
      protocol: null,
      ecus: [],
      engineEcu: null,
      supported01: [],
      connected: false,
      error: null,
      optimizations: { multiPid: false, responseCount: false, physical: false },
      capabilities: { multiPid: false, responseCount: false, physical: false },
      headers: false,
      notes: [],
    };
    const finish = () => {
      this._initialized = true;
      result.optimizations = this.optimizations;
      result.capabilities = { multiPid: this._caps.multiPid, responseCount: this._caps.responseCount, physical: this._caps.physical };
      result.headers = this._headers;
      return result;
    };

    // 1. Reset.
    step('reset', { status: 'running', message: 'Enviando ATZ e aguardando o adaptador…' });
    const reset = await this._resetAdapter(step);
    if (!reset.alive) {
      result.error = makeError('ADAPTER_NOT_RESPONDING');
      finish();
      step('done', { status: 'error', connected: false, message: result.error.message, error: result.error, result });
      return result;
    }
    let adapterId = reset.id;

    // 2. Configure (clones may answer '?' to some of these: keep going).
    step('configure', {
      status: 'running',
      id: adapterId || undefined,
      message: `${adapterId ? `${adapterId}: ` : ''}ajustando eco, espaços, cabeçalhos e tempo de resposta…`,
    });
    await this._transact('ATE0', cmdOpts);
    await this._transact('ATL0', cmdOpts);
    const s0 = await this._transact('ATS0', cmdOpts);
    if (s0.error && s0.error.code !== 'TIMEOUT') this._initChecks.ATS0 = false;
    else if (s0.ok) this._initChecks.ATS0 = true;
    if (!s0.ok) result.notes.push('O adaptador não aceita ATS0 (respostas sem espaços); funciona, só um pouco mais lento.');
    let useHeaders = headers !== false;
    if (useHeaders) {
      const h1 = await this._transact('ATH1', cmdOpts);
      if (h1.ok || (h1.error && h1.error.code !== 'TIMEOUT')) this._initChecks.ATH1 = h1.ok;
      if (!h1.ok) {
        useHeaders = false;
        result.notes.push('O adaptador não aceita ATH1 (cabeçalhos): não será possível saber qual central respondeu nem usar o endereçamento direto.');
        await this._transact('ATH0', cmdOpts);
      }
    } else {
      await this._transact('ATH0', cmdOpts);
    }
    const at1 = await this._transact('ATAT1', cmdOpts);
    if (at1.ok || (at1.error && at1.error.code !== 'TIMEOUT')) this._initChecks.ATAT1 = at1.ok;
    if (!at1.ok) {
      result.notes.push('O adaptador não aceita ATAT1 (tempo de resposta adaptativo); as leituras podem ficar mais lentas.');
    }
    this._wantHeaders = useHeaders;
    if (!adapterId) {
      const ri = await this._transact('ATI', cmdOpts);
      adapterId = findAdapterId(ri.lines) || (ri.ok && ri.lines.length ? ri.lines[0] : null);
    }
    this._adapterId = adapterId;
    result.adapterId = adapterId;
    result.version = adapterId ? parseVersion(adapterId) : null;

    // 3. Protocol search (fixed protocol first if requested, then automatic).
    let p = normalizeProtocolCode(protocol);
    if (p === null) p = '0';
    step('search', {
      status: 'running',
      protocol: p,
      message: p === '0'
        ? 'Busca automática: pode levar até 20 s. Mantenha a ignição ligada.'
        : `Tentando ${PROTOCOL_NAMES[p]}…`,
    });
    let probe = await this._probeProtocol(p);
    if (!probe.ok && p !== '0') {
      result.notes.push(`O protocolo escolhido (${PROTOCOL_NAMES[p]}) não respondeu; foi usada a busca automática.`);
      step('search', { status: 'running', protocol: '0', message: 'O protocolo escolhido não respondeu; tentando a busca automática…' });
      p = '0';
      probe = await this._probeProtocol('0');
    }
    if (!probe.ok) {
      result.error = probe.error;
      step('search', { status: 'error', error: probe.error, message: probe.error.message });
      result.voltage = await this._readVoltageInner();
      step('voltage', voltageStep(result.voltage));
      finish();
      step('done', { status: 'error', connected: false, message: probe.error.message, error: probe.error, result });
      return result;
    }

    // 4. Protocol and ECUs.
    result.connected = true;
    result.protocol = this.protocolInfo;
    if (result.protocol) {
      step('protocol', {
        status: 'ok',
        ...result.protocol,
        message: `${result.protocol.name}${result.protocol.auto ? ' (detectado automaticamente)' : ''}`,
      });
    } else {
      step('protocol', { status: 'warn', message: 'O carro respondeu, mas o adaptador não informou o protocolo.' });
    }
    const ecus = [];
    const supported = new Set();
    for (const m of probe.messages) {
      if (m.ecu && !ecus.includes(m.ecu)) ecus.push(m.ecu);
      for (const pid of decodeSupportedBitmap(0x00, m.bytes.slice(2, 6))) supported.add(pid);
    }
    const preferred = preferredEngineEcu(this._protocol);
    this._ecus = ecus;
    this._engineEcu = preferred && ecus.includes(preferred) ? preferred : (ecus[0] || null);
    result.ecus = [...ecus];
    result.engineEcu = this._engineEcu;
    result.supported01 = [...supported].sort((a, b) => a - b);
    step('ecus', ecus.length
      ? { status: 'ok', ecus: [...ecus], engineEcu: this._engineEcu, supported01: result.supported01 }
      : {
        status: 'ok',
        ecus: [],
        engineEcu: null,
        supported01: result.supported01,
        message: 'O carro respondeu (cabeçalhos desligados: não dá para saber qual central).',
      });

    // 5. Optimizations (CAN only). Always tested, whatever the user turned off: capabilities are
    //    reported as verified, and setOptimizations() only decides what is used.
    const tested = optimize !== false && this.isCan;
    if (tested) {
      await this._testOptimizations(result.supported01, result.notes);
    }
    const eff = this.optimizations;
    const caps = { multiPid: this._caps.multiPid, responseCount: this._caps.responseCount, physical: this._caps.physical };
    const requested = { ...this._optRequested };
    step('optimize', {
      status: 'ok',
      optimizations: eff,
      capabilities: caps,
      requested,
      message: optimizationSummary({ effective: eff, capabilities: caps, requested, isCan: this.isCan, tested }),
    });

    // 6. Voltage.
    result.voltage = await this._readVoltageInner();
    step('voltage', voltageStep(result.voltage));

    finish();
    step('done', { status: 'ok', connected: true, message: 'Pronto: conectado ao carro.', result });
    return result;
  }

  /** ATZ, ATZ again, then ATWS. alive = the adapter answered something with a prompt. */
  async _resetAdapter(step) {
    const attempts = ['ATZ', 'ATZ', 'ATWS'];
    let alive = false;
    for (let i = 0; i < attempts.length; i++) {
      const cmd = attempts[i];
      if (i > 0) {
        step('reset', {
          status: 'running',
          attempt: i + 1,
          message: cmd === 'ATWS'
            ? 'Ainda sem resposta; tentando o reinício rápido (ATWS)…'
            : 'O adaptador não se identificou; tentando de novo (ATZ)…',
        });
        await this._settle();
      }
      const r = await this._transact(cmd, { timeoutMs: this._timeouts.reset, extendOnSearch: false });
      if (!r.error || r.error.code !== 'TIMEOUT') alive = true;
      const id = findAdapterId(r.lines);
      if (id) return { alive: true, id };
    }
    return { alive, id: null };
  }

  /** ATSP{p} + 0100 (+ ATDPN/ATDP). ok when a 41 00 bitmap reply arrived. */
  async _probeProtocol(p) {
    const cmdOpts = { timeoutMs: this._timeouts.command, extendOnSearch: false };
    const sp = await this._transact('ATSP' + p, cmdOpts);
    if (!sp.ok && p !== '0') return { ok: false, error: sp.error || makeError('UNKNOWN_COMMAND'), messages: [] };
    const r = await this._transact('0100', { timeoutMs: this._timeouts.search });
    if (r.error) return { ok: false, error: r.error, messages: [] };

    const dpn = await this._transact('ATDPN', cmdOpts);
    let parsed = dpn.ok ? parseProtocolNumber(dpn.lines) : null;
    const dp = await this._transact('ATDP', cmdOpts);
    const desc = dp.ok ? dp.lines.join(' ').trim() : '';
    if ((!parsed || parsed.code === '0') && desc) {
      const code = protocolFromDescription(desc);
      if (code) parsed = { code, auto: /AUTO/i.test(desc) };
    }
    if (!parsed && p !== '0') parsed = { code: p, auto: false };
    if (parsed && parsed.code !== '0') {
      this._protocol = parsed.code;
      this._protocolAuto = parsed.auto;
    }
    this._protocolDescription = desc || null;

    const messages = this._bitmapReplies(r.lines);
    if (!messages.length) return { ok: false, error: makeError('INVALID_RESPONSE'), messages: [] };
    return { ok: true, error: null, messages };
  }

  _bitmapReplies(lines) {
    return parseResponse(lines, { protocol: this._protocol, headers: this._headers })
      .filter((m) => m.bytes.length >= 6 && m.bytes[0] === 0x41 && m.bytes[1] === 0x00);
  }

  /** Verifies physical addressing + count digit (11-bit CAN) and multi-PID requests (CAN). */
  async _testOptimizations(supported01, notes) {
    const caps = this._caps;
    const cmdOpts = { timeoutMs: this._timeouts.command, extendOnSearch: false };
    const reqOpts = { timeoutMs: this._timeouts.request };
    const engine = this._engineEcu;

    // A. Physical addressing + response-count digit (needs headers to see who answers).
    const physId = this._physicalRequestId();
    if (physId && this._headers) {
      let ok = (await this._transact('ATSH' + physId, cmdOpts)).ok;
      if (ok) {
        const r = await this._transact('0100', reqOpts);
        const msgs = r.error ? [] : this._bitmapReplies(r.lines);
        ok = msgs.length > 0 && msgs.every((m) => m.ecu === engine);
      }
      if (ok) {
        const r = await this._transact('01001', reqOpts);
        const msgs = r.error ? [] : this._bitmapReplies(r.lines);
        ok = msgs.some((m) => m.ecu === engine);
        if (ok) this._initChecks.countDigit = true;
        else if (r.error && r.error.code === 'UNKNOWN_COMMAND') this._initChecks.countDigit = false;
        if (!ok) notes.push('O adaptador não aceita o dígito de quantidade de respostas (comum em clones); endereçamento direto desativado.');
      } else {
        notes.push('O endereçamento direto da central do motor (ATSH) não funcionou; usando o modo normal.');
      }
      if (ok) {
        caps.physical = true;
        caps.responseCount = true;
      } else if (!this._headerIs(FUNCTIONAL_11)) {
        await this._transact('ATSH' + FUNCTIONAL_11, cmdOpts);
      }
    }

    // B. Multi-PID: ask for 2–3 supported PIDs at once (≥ 8 bytes, so the reply is multi-frame).
    const pids = pickMultiPidTestPids(supported01);
    if (pids.length < 2) {
      caps.multiPid = true; // too few PIDs to test; walking the reply is safe anyway
      return;
    }
    const hex = '01' + pids.map(hex2).join('');
    const payload = 1 + pids.reduce((sum, pid) => sum + 1 + TEST_PID_LENGTHS[pid], 0);
    const attempt = async (withDigit) => {
      const r = await this._transact(hex + (withDigit ? '1' : ''), reqOpts);
      if (r.error) return 0;
      const msgs = parseResponse(r.lines, { protocol: this._protocol, headers: this._headers })
        .filter((m) => m.bytes[0] === 0x41);
      const own = engine ? msgs.filter((m) => m.ecu === engine) : [];
      const pool = own.length ? own : msgs;
      return pool.reduce((best, m) => Math.max(best, countTestPids(m.bytes, pids)), 0);
    };
    const withDigit = caps.responseCount;
    if ((await attempt(withDigit)) >= 2) {
      caps.multiPid = true;
      caps.countMultiFrame = withDigit && payload > 7;
      return;
    }
    if (withDigit && (await attempt(false)) >= 2) {
      caps.multiPid = true;
      caps.countMultiFrame = false;
      notes.push('Com respostas longas o adaptador não respeita o dígito de quantidade; ele será usado só em respostas curtas.');
      return;
    }
    caps.multiPid = false;
    notes.push('A central não respondeu a pedidos de vários sensores de uma vez; a leitura será feita um sensor por vez.');
  }
}

// --- Helpers ---------------------------------------------------------------------------------

function noop() {}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hex2(b) {
  return (b & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function compactCommand(text) {
  return String(text).toUpperCase().replace(/\s+/g, '');
}

/** Validates a command: one line of printable ASCII, not empty (a bare '\r' repeats the last command). */
function sanitizeCommand(cmd) {
  const text = typeof cmd === 'string' ? cmd : (cmd === null || cmd === undefined ? '' : String(cmd));
  const trimmed = text.trim();
  if (!trimmed) return { error: makeError('EMPTY_COMMAND') };
  if (trimmed.length > 128 || /[^\x20-\x7E]/.test(trimmed)) return { error: makeError('INVALID_COMMAND') };
  return { command: trimmed };
}

function chunkToText(chunk) {
  if (typeof chunk === 'string') return chunk;
  if (chunk === null || chunk === undefined) return '';
  let bytes = null;
  if (chunk instanceof ArrayBuffer) bytes = new Uint8Array(chunk);
  else if (ArrayBuffer.isView(chunk)) bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  else if (Array.isArray(chunk)) bytes = chunk;
  if (bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(Number(bytes[i]) & 0xff);
    return s;
  }
  return String(chunk);
}

function findAdapterId(lines) {
  if (!Array.isArray(lines)) return null;
  const line = lines.find((l) => typeof l === 'string' && ID_LINE_RE.test(l));
  return line ? line.trim() : null;
}

function preferredEngineEcu(protocol) {
  if (!protocol) return null;
  if (isCanProtocol(protocol)) return is29BitCanProtocol(protocol) ? '18DAF110' : '7E8';
  return '10';
}

function pickMultiPidTestPids(supported) {
  const set = new Set(Array.isArray(supported) ? supported : []);
  const out = [];
  let payload = 1;
  for (const pid of TEST_PID_ORDER) {
    if (!set.has(pid)) continue;
    out.push(pid);
    payload += 1 + TEST_PID_LENGTHS[pid];
    if (payload >= 8 || out.length >= 6) break;
  }
  return out;
}

function countTestPids(bytes, wanted) {
  let i = 1;
  let found = 0;
  while (i < bytes.length) {
    const pid = bytes[i];
    const len = TEST_PID_LENGTHS[pid];
    if (!len || i + 1 + len > bytes.length) break;
    if (wanted.includes(pid)) found++;
    i += 1 + len;
  }
  return found;
}

function voltageStep(voltage) {
  return voltage === null
    ? { status: 'warn', voltage: null, message: 'O adaptador não informou a tensão.' }
    : { status: 'ok', voltage };
}

/**
 * Final refusals (`7F <mode> <nrc>`) in a reply. NRC 0x78 ("response pending": the real answer
 * follows) is not final. An ECU that also answered positively did not refuse. One entry per ECU (the
 * last refusal wins); replies without a header (ecu null) cannot be told apart and are all kept.
 * @param {Message[]} messages  every parsed message of the reply
 * @param {number} mode         request mode
 * @param {Message[]} positives the positive replies among them
 * @returns {NegativeReply[]}
 */
function finalNegatives(messages, mode, positives) {
  const answered = new Set(positives.map((m) => m.ecu).filter((e) => typeof e === 'string' && e));
  const out = [];
  for (const m of messages) {
    const b = m.bytes;
    if (b.length < 3 || b[0] !== 0x7f || b[1] !== mode || b[2] === 0x78) continue;
    const ecu = typeof m.ecu === 'string' && m.ecu ? m.ecu : null;
    if (ecu !== null && answered.has(ecu)) continue;
    const entry = { ecu, nrc: b[2] };
    const i = ecu === null ? -1 : out.findIndex((x) => x.ecu === ecu);
    if (i >= 0) out[i] = entry;
    else out.push(entry);
  }
  return out;
}

const OPTIMIZATION_KEYS = Object.freeze(['multiPid', 'physical', 'responseCount']);
const OPTIMIZATION_LABELS = Object.freeze({
  multiPid: 'vários sensores por pedido',
  physical: 'endereço direto da central do motor',
  responseCount: 'resposta imediata',
});

/** 'a' · 'a e b' · 'a, b e c' */
function joinPt(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}

/**
 * pt-BR message of the 'optimize' init step: what is active, what the user turned off
 * (setOptimizations) and whether the rest failed with this adapter/car.
 * @param {{ effective: Optimizations, capabilities: Optimizations, requested: Optimizations,
 *   isCan: boolean, tested: boolean }} info
 * @returns {string}
 */
function optimizationSummary({ effective, capabilities, requested, isCan, tested }) {
  if (!isCan) return 'Otimizações só existem em carros CAN; a leitura segue no modo normal.';
  if (!tested) return 'As otimizações não foram testadas nesta conexão; a leitura segue no modo normal.';
  const labels = (keys) => joinPt(keys.map((k) => OPTIMIZATION_LABELS[k]));
  const active = OPTIMIZATION_KEYS.filter((k) => effective[k]);
  const off = OPTIMIZATION_KEYS.filter((k) => requested[k] === false);
  const failed = OPTIMIZATION_KEYS.filter((k) => requested[k] !== false && !capabilities[k]);
  const parts = [];
  if (active.length) parts.push(`Ativas: ${labels(active)}.`);
  if (off.length) {
    // The response-count digit needs physical addressing: say why it is off too.
    const dependent = off.includes('physical') && !off.includes('responseCount') && capabilities.responseCount
      ? ' (a resposta imediata depende do endereço direto)'
      : '';
    parts.push(`${off.length === 1 ? 'Desativada' : 'Desativadas'} nas configurações: ${labels(off)}${dependent}.`);
  }
  if (!active.length) {
    if (!off.length) parts.push('Nenhuma otimização funcionou com este adaptador; a leitura segue no modo normal.');
    else if (failed.length) parts.push('As demais não funcionaram com este adaptador; a leitura segue no modo normal.');
    else parts.push('A leitura segue no modo normal.');
  }
  return parts.join(' ');
}
