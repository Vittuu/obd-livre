// Virtual clock for tests whose meaning depends on the ORDER of timers (a reply that arrives after a
// timeout, a late '>' that lands after a resync window, N requests before a backoff…). On the real
// clock that order only holds while the machine is idle: a busy CI runner can stall the event loop for
// longer than the gaps the test is built on, then several expired timers fire back to back and the
// scenario under test never happens (or a different one does).
//
// useVirtualClock() replaces setTimeout/clearTimeout and Date.now/new Date() for every test of the
// calling file and drives time by itself, with the same rules as Node's own timers on an idle machine:
//  - timers fire in deadline order (ties: creation order), a delay below 1 ms counts as 1 ms;
//  - ONE timer callback per turn of the real event loop, so every promise chain it started (awaits,
//    then) settles before the next timer fires — exactly like Node, which drains microtasks between
//    timer callbacks;
//  - when nothing is due, time jumps straight to the next deadline: a 25 s timeout costs one turn.
// Code under test keeps calling plain setTimeout and tests keep using `await`; nothing is injected.
//
// Not for tests that do real I/O (sockets, child processes, fs): those events come from the real world
// and are not ordered by virtual time.
import { mock, beforeEach, afterEach } from 'node:test';

// Captured at load time, before any test swaps them: the driver itself runs on the real event loop.
const real = { setTimeout, clearTimeout, setImmediate };

const MAX_DELAY = 2 ** 31 - 1; // Node: larger delays (and NaN, negatives) become 1 ms

class VirtualTimeout {
  constructor(clock, fn, ms, args) {
    this._clock = clock;
    this._fn = fn;
    this._args = args;
    this._delay = ms;
    this.at = clock.now + ms;
    this.seq = clock.seq++;
  }

  ref() { return this; }

  unref() { return this; }

  hasRef() { return true; }

  refresh() {
    this._clock.remove(this);
    this.at = this._clock.now + this._delay;
    this.seq = this._clock.seq++;
    this._clock.add(this);
    return this;
  }

  [Symbol.toPrimitive]() { return this.seq; }
}

class VirtualClock {
  constructor(start) {
    this.now = start;
    this.seq = 0;
    /** @type {VirtualTimeout[]} sorted by (at, seq) */
    this.queue = [];
    this.running = false;
  }

  add(timer) {
    let i = this.queue.length;
    while (i > 0 && (this.queue[i - 1].at > timer.at
      || (this.queue[i - 1].at === timer.at && this.queue[i - 1].seq > timer.seq))) i--;
    this.queue.splice(i, 0, timer);
  }

  remove(timer) {
    const i = this.queue.indexOf(timer);
    if (i >= 0) this.queue.splice(i, 1);
    return i >= 0;
  }

  setTimeout(fn, ms, ...args) {
    if (typeof fn !== 'function') throw new TypeError('setTimeout: callback must be a function');
    let delay = Number(ms);
    if (!(delay >= 1 && delay <= MAX_DELAY)) delay = 1;
    const timer = new VirtualTimeout(this, fn, Math.trunc(delay), args);
    this.add(timer);
    return timer;
  }

  clearTimeout(timer) {
    if (timer instanceof VirtualTimeout) this.remove(timer);
    else if (timer != null) real.clearTimeout(timer); // created before the clock was installed
  }

  /** Fires the next timer (moving time to its deadline). One per real turn; see the header. */
  step() {
    if (!this.running) return;
    // Scheduled first: an exception in the callback propagates like in Node (uncaught → the test
    // fails) and the clock keeps running either way.
    real.setImmediate(() => this.step());
    const timer = this.queue.shift();
    if (!timer) return;
    if (timer.at > this.now) {
      this.now = timer.at;
      mock.timers.setTime(this.now);
    }
    timer._fn(...timer._args);
  }
}

export function useVirtualClock() {
  /** @type {VirtualClock|null} */
  let clock = null;
  let saved = null;
  beforeEach(() => {
    // Starts at the real current time: code that formats or compares dates still sees a plausible "now".
    clock = new VirtualClock(Date.now());
    mock.timers.enable({ apis: ['Date'], now: clock.now });
    saved = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
    globalThis.setTimeout = clock.setTimeout.bind(clock);
    globalThis.clearTimeout = clock.clearTimeout.bind(clock);
    clock.running = true;
    real.setImmediate(() => clock.step());
  });
  afterEach(() => {
    clock.running = false;
    clock.queue.length = 0;
    globalThis.setTimeout = saved.setTimeout;
    globalThis.clearTimeout = saved.clearTimeout;
    mock.timers.reset();
  });
}
