/**
 * @file OBD Livre — Transport backed by the built-in simulator (no hardware needed).
 *
 * Implements the Transport contract (docs/ARCHITECTURE.md 4.1) on top of CarSimulator:
 *  - write() buffers text until '\r' (commands may arrive in pieces); only complete commands are run;
 *  - commands are processed one at a time, a write while busy is queued;
 *  - each response is delivered with setTimeout after the simulated delay (× delayScale), split
 *    into 1–3 chunks like a Bluetooth link does;
 *  - close() is idempotent, clears pending timers, sets isOpen false and fires onClose once.
 * Pure JS (timers only): runs in Node and in the browser.
 */
import { CarSimulator } from '../sim/simulator.js';

/** Unterminated text kept at most (a real ELM327 has a small input buffer). */
const MAX_PENDING_TEXT = 512;

/**
 * @typedef {Object} SimTransport
 * @property {'sim'} kind
 * @property {string} label                              'Simulador'
 * @property {CarSimulator} sim                          the simulated adapter + car (live controls)
 * @property {boolean} isOpen
 * @property {() => Promise<void>} open
 * @property {(text: string) => Promise<void>} write     rejects (pt-BR message) when not open
 * @property {() => Promise<void>} close                 idempotent; onClose fires once
 * @property {(fn: (chunk: string) => void) => void} onData   single receiver; replaces previous
 * @property {(fn: (err?: Error) => void) => void} onClose    fires once when closed or link lost
 * @property {(err?: Error) => void} simulateLinkLoss    drops the link as if Bluetooth went away
 */

/**
 * Creates a Transport whose far end is a CarSimulator.
 * @param {object} [simOptions] CarSimulator options (protocol, adapter, ignition, engineRunning,
 *   ecus, hasMaf, vin, dtcs, clock, seed) plus `delayScale` (default 1, multiplies every delay).
 * @returns {SimTransport}
 */
export function createSimTransport(simOptions = {}) {
  const options = simOptions && typeof simOptions === 'object' ? simOptions : {};
  const sim = new CarSimulator(options);

  let dataHandler = null;
  let closeHandler = null;
  let open = false;
  let closeNotified = true; // nothing to notify before the first open()
  let inbox = '';
  let busy = false;
  const queue = [];
  const timers = new Set();

  // Deterministic chunking (mulberry32 seeded from the simulator seed).
  const seed = Number(options.seed ?? 1);
  let rngState = ((Number.isFinite(seed) ? Math.trunc(seed) : 1) ^ 0x2545f491) | 0;
  const random = () => {
    rngState = (rngState + 0x6d2b79f5) | 0;
    let t = rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const schedule = (fn, ms) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, Math.max(0, Number.isFinite(ms) ? ms : 0));
    timers.add(id);
  };

  const deliver = (text) => {
    if (!open || typeof dataHandler !== 'function') return;
    try {
      dataHandler(text);
    } catch {
      // A failing receiver must not stall the simulated adapter.
    }
  };

  const notifyClose = (err) => {
    if (closeNotified) return;
    closeNotified = true;
    if (typeof closeHandler !== 'function') return;
    try {
      if (err) closeHandler(err);
      else closeHandler();
    } catch {
      // ignore receiver errors
    }
  };

  const shutdown = () => {
    open = false;
    for (const id of timers) clearTimeout(id);
    timers.clear();
    queue.length = 0;
    inbox = '';
    busy = false;
  };

  /** Splits a response into 1–3 non-empty chunks. */
  const splitChunks = (text) => {
    const count = Math.min(text.length, 1 + Math.floor(random() * 3));
    if (count <= 1) return [text];
    const cuts = new Set();
    while (cuts.size < count - 1) cuts.add(1 + Math.floor(random() * (text.length - 1)));
    const chunks = [];
    let prev = 0;
    for (const cut of [...cuts].sort((a, b) => a - b)) {
      chunks.push(text.slice(prev, cut));
      prev = cut;
    }
    chunks.push(text.slice(prev));
    return chunks;
  };

  const pump = () => {
    if (busy || !open || queue.length === 0) return;
    busy = true;
    const cmd = queue.shift();
    let result;
    try {
      result = sim.handle(cmd);
    } catch {
      result = { response: '?\r\r>', delayMs: 0 };
    }
    const chunks = splitChunks(result.response);
    const send = (i) => {
      if (!open) return;
      deliver(chunks[i]);
      if (!open) return; // the receiver may have closed the link
      if (i + 1 < chunks.length) {
        schedule(() => send(i + 1), 0);
      } else {
        busy = false;
        pump();
      }
    };
    schedule(() => send(0), result.delayMs);
  };

  return {
    kind: 'sim',
    label: 'Simulador',
    sim,
    get isOpen() {
      return open;
    },
    async open() {
      if (open) return;
      open = true;
      closeNotified = false;
      inbox = '';
      queue.length = 0;
      busy = false;
    },
    async write(text) {
      if (!open) throw new Error('O simulador não está conectado. Conecte novamente.');
      inbox += String(text ?? '');
      let idx;
      while ((idx = inbox.indexOf('\r')) !== -1) {
        queue.push(inbox.slice(0, idx));
        inbox = inbox.slice(idx + 1);
      }
      if (inbox.length > MAX_PENDING_TEXT) inbox = inbox.slice(-MAX_PENDING_TEXT);
      pump();
    },
    async close() {
      if (!open && closeNotified) return;
      shutdown();
      notifyClose();
    },
    onData(fn) {
      dataHandler = typeof fn === 'function' ? fn : null;
    },
    onClose(fn) {
      closeHandler = typeof fn === 'function' ? fn : null;
    },
    simulateLinkLoss(err) {
      if (!open) return;
      shutdown();
      notifyClose(err instanceof Error ? err : new Error('A conexão com o simulador foi perdida.'));
    },
  };
}
