/**
 * @file Pure math, layout and formatting helpers for the time-series chart.
 *
 * DOM-free: runs in Node 24 and in the browser. Used by `js/ui/chart.js` and
 * unit-tested by `tests/chart-math.test.js`.
 *
 * Conventions
 * - Times are epoch milliseconds (any millisecond clock works for 'elapsed').
 * - Values are numbers; inside numeric buffers `NaN` marks a gap (null sample).
 * - Functions meant for render loops accept optional `out` objects/arrays so
 *   callers can avoid per-frame allocations; none allocate per data point.
 * - User-facing strings are Brazilian Portuguese: decimal comma, '.' grouping.
 *
 * @module chart-math
 */

/** Placeholder for a missing / invalid value. */
export const DASH = '—';

const DAY_MS = 86400000;

/** Mantissas used for "nice" linear steps (1, 2, 2.5, 5 × 10^n). */
const NICE_MANTISSAS = Object.freeze([1, 2, 2.5, 5, 10]);
/** Mantissas used for whole-day time steps (no 2.5 days). */
const INT_MANTISSAS = Object.freeze([1, 2, 5, 10]);

/**
 * Candidate time-axis steps in milliseconds, smallest first (100 ms … 1 day).
 * Longer spans use whole days (1, 2, 5, 10, 20, 50 … days).
 * @type {readonly number[]}
 */
export const TIME_STEPS = Object.freeze([
  100, 200, 500,
  1000, 2000, 5000, 10000, 15000, 30000,
  60000, 120000, 300000, 600000, 900000, 1800000,
  3600000, 7200000, 10800000, 21600000, 43200000, DAY_MS,
]);

const fin = Number.isFinite;

/**
 * Clamps `x` into `[lo, hi]`. NaN stays NaN.
 * @param {number} x
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
export function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Rounds `x` to `d` decimals through decimal text, which removes binary noise
 * such as 0.30000000000000004. Values beyond 1e21 are returned unchanged.
 * @param {number} x
 * @param {number} d decimals (0..20)
 * @returns {number}
 */
export function roundTo(x, d) {
  if (!fin(x) || Math.abs(x) >= 1e21) return x;
  const r = +x.toFixed(clamp(Math.round(d) || 0, 0, 20));
  return r === 0 ? 0 : r; // normalise -0
}

// ---------------------------------------------------------------- linear scales

/**
 * @typedef {Object} LinearScale
 * @property {number} d0 domain start
 * @property {number} d1 domain end
 * @property {number} r0 range start
 * @property {number} r1 range end
 * @property {number} k  slope (range units per domain unit); 0 when degenerate
 * @property {(v: number) => number} map    domain → range
 * @property {(r: number) => number} invert range → domain
 */

/**
 * Linear mapping from `[d0, d1]` onto `[r0, r1]` (either may be reversed,
 * e.g. a y axis that grows upwards). A degenerate domain maps everything to
 * the middle of the range; a degenerate range inverts to `d0`.
 * Hot loops should use `k` directly: `r = r0 + (v - d0) * k`.
 * @param {number} d0
 * @param {number} d1
 * @param {number} r0
 * @param {number} r1
 * @returns {LinearScale}
 */
export function linearScale(d0, d1, r0, r1) {
  const dd = d1 - d0;
  const ok = fin(dd) && dd !== 0 && fin(r0) && fin(r1);
  const k = ok ? (r1 - r0) / dd : 0;
  const mid = (r0 + r1) / 2;
  return {
    d0, d1, r0, r1, k,
    map: ok ? (v) => r0 + (v - d0) * k : () => mid,
    invert: ok && k !== 0 ? (r) => d0 + (r - r0) / k : () => d0,
  };
}

/**
 * Time at a horizontal position of the plot.
 * @param {number} x      position (CSS px, same frame as `plotX`)
 * @param {number} plotX  left edge of the plot
 * @param {number} plotW  plot width
 * @param {number} t0     time at the left edge
 * @param {number} t1     time at the right edge
 * @returns {number}
 */
export function timeAtX(x, plotX, plotW, t0, t1) {
  return plotW > 0 ? t0 + ((x - plotX) / plotW) * (t1 - t0) : t0;
}

/**
 * Horizontal position of a time (inverse of {@link timeAtX}).
 * @param {number} t
 * @param {number} plotX
 * @param {number} plotW
 * @param {number} t0
 * @param {number} t1
 * @returns {number}
 */
export function xAtTime(t, plotX, plotW, t0, t1) {
  const span = t1 - t0;
  return span > 0 ? plotX + ((t - t0) / span) * plotW : plotX;
}

/**
 * Snaps a CSS-pixel coordinate so a line `lineWidthPx` device pixels wide is
 * drawn crisp (odd widths centre on a device pixel, even widths on a boundary).
 * @param {number} x    coordinate in CSS px
 * @param {number} dpr  device pixels per CSS px
 * @param {number} [lineWidthPx=1] line width in device pixels
 * @returns {number} snapped coordinate in CSS px
 */
export function crisp(x, dpr, lineWidthPx = 1) {
  const r = fin(dpr) && dpr > 0 ? dpr : 1;
  const w = Math.max(1, Math.round(lineWidthPx) || 1);
  const dev = x * r;
  const snapped = w % 2 === 1 ? Math.floor(dev) + 0.5 : Math.round(dev);
  return snapped / r;
}

// ---------------------------------------------------------------- nice ticks

/**
 * Smallest "nice" number (mantissa × 10^n) that is ≥ `x`.
 * @param {number} x positive number
 * @param {readonly number[]} [mantissas] ascending, last one must be 10
 * @returns {number} nice step (1 for invalid input)
 */
export function niceStep(x, mantissas = NICE_MANTISSAS) {
  if (!fin(x) || x <= 0) return 1;
  const base = Math.pow(10, Math.floor(Math.log10(x)));
  for (let i = 0; i < mantissas.length; i++) {
    const s = mantissas[i] * base;
    if (s >= x * (1 - 1e-12)) return +s.toPrecision(12);
  }
  return +(10 * base).toPrecision(12);
}

/**
 * Number of decimals needed to print every multiple of `step` exactly
 * (1 → 0, 0.5 → 1, 0.25 → 2, 2.5 → 1, 0.001 → 3).
 * @param {number} step
 * @returns {number} 0..10
 */
export function decimalsForStep(step) {
  if (!fin(step) || step <= 0) return 0;
  for (let d = 0; d <= 10; d++) {
    const scaled = step * Math.pow(10, d);
    const whole = Math.round(scaled);
    if (whole >= 1 && Math.abs(scaled - whole) <= scaled * 1e-7) return d;
  }
  return 10;
}

/**
 * @typedef {Object} NiceScale
 * @property {number} min      axis minimum
 * @property {number} max      axis maximum
 * @property {number} step     tick step
 * @property {number} count    ticks from `min` to `max` when both are multiples of `step`
 * @property {number} decimals decimals needed to print the ticks
 */

/**
 * Outward-rounded "nice" axis covering `[min, max]` with at most
 * `maxIntervals` intervals, picking the smallest step that fits (so the data
 * fills as much of the axis as possible). Degenerate/invalid input is widened.
 * @param {number} min
 * @param {number} max
 * @param {number} [maxIntervals=4] 2..50 (values below 2 count as 2)
 * @param {Partial<NiceScale>} [out] object reused for the result
 * @returns {NiceScale}
 */
export function niceScale(min, max, maxIntervals = 4, out = {}) {
  let lo = min;
  let hi = max;
  if (!fin(lo) || !fin(hi)) { lo = 0; hi = 1; }
  if (lo > hi) { const t = lo; lo = hi; hi = t; }
  if (hi - lo <= 0) {
    const pad = lo !== 0 ? Math.abs(lo) * 0.1 : 1;
    lo -= pad;
    hi += pad;
  }
  // At least 2 intervals: a range that contains a step multiple (e.g. one that
  // straddles 0) can never fit in a single interval, and forcing it would blow
  // the step up until the data fills only a sliver of the axis.
  let n = Math.floor(maxIntervals);
  if (!(n >= 2)) n = 2;
  if (n > 50) n = 50;
  let step = niceStep((hi - lo) / n);
  let a = 0;
  let b = 1;
  for (let guard = 0; guard < 16; guard++) {
    a = Math.floor(lo / step + 1e-9);
    b = Math.ceil(hi / step - 1e-9);
    if (b - a <= n) break;
    step = niceStep(step * (1 + 1e-9));
  }
  if (b <= a) b = a + 1;
  const d = decimalsForStep(step);
  out.min = roundTo(a * step, d);
  out.max = roundTo(b * step, d);
  out.step = step;
  out.count = b - a + 1;
  out.decimals = d;
  return /** @type {NiceScale} */ (out);
}

/**
 * @typedef {Object} ValueAxisOptions
 * @property {number} [min]   lower limit: auto-scaling never goes below it
 *                            (unless data does)
 * @property {number} [max]   upper limit, same rule
 * @property {boolean} [fixed] with both `min` and `max`: the axis is exactly
 *                            `[min, max]` (grown only to include outlying data)
 * @property {number} [decimals=1] series decimals; sets the minimum visible span
 * @property {number} [maxIntervals=3] grid intervals that fit the lane height
 */

/**
 * Y-axis for one lane from the finite min/max of the visible data.
 * Auto-scales to a nice outward-rounded range, keeps a minimum span so flat
 * signals do not exaggerate noise, honours optional limits and never cuts data.
 * @param {number} dataMin smallest visible value (`Infinity` when there is none)
 * @param {number} dataMax largest visible value (`-Infinity` when there is none)
 * @param {ValueAxisOptions} [opts]
 * @param {Partial<NiceScale>} [out]
 * @returns {NiceScale} `min`/`max` are the axis bounds, `step` the grid step
 */
export function valueAxis(dataMin, dataMax, opts = {}, out = {}) {
  const o = opts || {};
  const hasData = fin(dataMin) && fin(dataMax) && dataMin <= dataMax;
  let lim0 = fin(o.min) ? o.min : -Infinity;
  let lim1 = fin(o.max) ? o.max : Infinity;
  if (lim0 >= lim1) { lim0 = -Infinity; lim1 = Infinity; } // invalid limits are ignored
  const intervals = fin(o.maxIntervals) ? o.maxIntervals : 3;
  const decimals = fin(o.decimals) ? clamp(Math.round(o.decimals), 0, 10) : 1;

  if (o.fixed && fin(lim0) && fin(lim1)) {
    const lo = hasData ? Math.min(lim0, dataMin) : lim0;
    const hi = hasData ? Math.max(lim1, dataMax) : lim1;
    niceScale(lo, hi, intervals, out);
    out.min = lo;
    out.max = hi;
    return /** @type {NiceScale} */ (out);
  }

  let lo;
  let hi;
  if (hasData) {
    lo = dataMin;
    hi = dataMax;
    // Flat signals: at least 4 units of the last shown decimal or 2 % of the
    // magnitude, so sensor noise is not blown up to the full lane height.
    const minSpan = Math.max(4 * Math.pow(10, -decimals), Math.abs((lo + hi) / 2) * 0.02);
    if (hi - lo < minSpan) {
      const c = (lo + hi) / 2;
      lo = c - minSpan / 2;
      hi = c + minSpan / 2;
    }
  } else if (fin(lim0) && fin(lim1)) { lo = lim0; hi = lim1; }
  else if (fin(lim0)) { lo = lim0; hi = lim0 + 1; }
  else if (fin(lim1)) { lo = lim1 - 1; hi = lim1; }
  else { lo = 0; hi = 1; }

  niceScale(lo, hi, intervals, out);
  const floor = hasData ? Math.min(lim0, dataMin) : lim0;
  const ceil = hasData ? Math.max(lim1, dataMax) : lim1;
  if (out.min < floor) out.min = floor;
  if (out.max > ceil) out.max = ceil;
  if (!(out.max > out.min)) out.max = out.min + (out.step > 0 ? out.step : 1);
  return /** @type {NiceScale} */ (out);
}

/**
 * Hysteresis for live auto-scaling: keep the previous axis while the data still
 * fits inside it and fills at least `minFill` of it, so the axis does not jump
 * on every sample.
 * @param {number} prevMin
 * @param {number} prevMax
 * @param {number} dataMin
 * @param {number} dataMax
 * @param {number} [minFill=0.35]
 * @returns {boolean}
 */
export function keepAxis(prevMin, prevMax, dataMin, dataMax, minFill = 0.35) {
  if (!fin(prevMin) || !fin(prevMax) || !(prevMax > prevMin)) return false;
  if (!fin(dataMin) || !fin(dataMax) || dataMin > dataMax) return false;
  if (dataMin < prevMin || dataMax > prevMax) return false;
  return dataMax - dataMin >= minFill * (prevMax - prevMin);
}

/**
 * Decimals for an axis edge label: tick precision when `v` is a multiple of
 * `step`, otherwise the series precision (edges clamped to limits or data).
 * @param {number} v
 * @param {number} step
 * @param {number} [seriesDecimals=1]
 * @returns {number}
 */
export function axisLabelDecimals(v, step, seriesDecimals = 1) {
  const sd = fin(seriesDecimals) ? clamp(Math.round(seriesDecimals), 0, 10) : 1;
  if (!fin(v) || !fin(step) || step <= 0) return sd;
  const q = v / step;
  return Math.abs(q - Math.round(q)) < 1e-6 ? decimalsForStep(step) : sd;
}

// ---------------------------------------------------------------- number formatting

function groupThousands(intStr) {
  if (intStr.length <= 3) return intStr;
  let i = intStr.length % 3 || 3;
  let out = intStr.slice(0, i);
  for (; i < intStr.length; i += 3) out += '.' + intStr.slice(i, i + 3);
  return out;
}

/**
 * Formats a number the Brazilian way: decimal comma and '.' thousands
 * grouping (`12345.6` → `'12.345,6'`). Never prints `-0`.
 * @param {number|null|undefined} value
 * @param {number} [decimals=1] 0..10
 * @param {{ grouping?: boolean }} [opts] `grouping: false` drops the '.' separators
 * @returns {string} `'—'` for null, undefined, NaN or ±Infinity
 */
export function formatNumber(value, decimals = 1, opts) {
  if (typeof value !== 'number' || !fin(value)) return DASH;
  const d = fin(decimals) ? clamp(Math.round(decimals), 0, 10) : 1;
  const grouping = !(opts && opts.grouping === false);
  const abs = Math.abs(value);
  if (abs >= 1e21) return (value < 0 ? '-' : '') + String(abs).replace('.', ',');
  const fixed = abs.toFixed(d);
  const dot = fixed.indexOf('.');
  const intPart = dot < 0 ? fixed : fixed.slice(0, dot);
  const fracPart = dot < 0 ? '' : fixed.slice(dot + 1);
  const negative = value < 0 && /[1-9]/.test(fixed);
  return (negative ? '-' : '') + (grouping ? groupThousands(intPart) : intPart) + (fracPart ? ',' + fracPart : '');
}

/** Units written without a space before them. */
const TIGHT_UNITS = new Set(['%', '°']);

/**
 * Value plus unit (`'2.350 rpm'`, `'45%'`, `'13,8 V'`); `'—'` when missing.
 * @param {number|null|undefined} value
 * @param {number} [decimals=1]
 * @param {string} [unit]
 * @returns {string}
 */
export function formatValueUnit(value, decimals = 1, unit = '') {
  const s = formatNumber(value, decimals);
  if (s === DASH || !unit) return s;
  return TIGHT_UNITS.has(unit) ? s + unit : s + ' ' + unit;
}

// ---------------------------------------------------------------- time axis

/**
 * Local UTC offset in ms at time `t` (Brasília: -3 h → -10800000).
 * @param {number} [t=Date.now()]
 * @returns {number}
 */
export function localTzOffsetMs(t = Date.now()) {
  const d = new Date(fin(t) ? t : Date.now());
  const off = -d.getTimezoneOffset() * 60000;
  return fin(off) ? off || 0 : 0;
}

/**
 * Smallest step of {@link TIME_STEPS} (or whole days) that is ≥ `minStep`.
 * @param {number} minStep ms
 * @returns {number} step in ms
 */
export function pickTimeStep(minStep) {
  if (!fin(minStep) || minStep <= TIME_STEPS[0]) return TIME_STEPS[0];
  for (let i = 0; i < TIME_STEPS.length; i++) if (TIME_STEPS[i] >= minStep) return TIME_STEPS[i];
  return DAY_MS * niceStep(minStep / DAY_MS, INT_MANTISSAS);
}

/**
 * @typedef {Object} TimeAxisOptions
 * @property {'clock'|'elapsed'} [mode='clock'] wall-clock time or time since `origin`
 * @property {number} [origin] zero of the elapsed mode (defaults to `t0`)
 * @property {number} [tzOffsetMs=0] local UTC offset that aligns clock ticks
 */

/**
 * Picks a step so at most `maxTicks` intervals fit in `[t0, t1]` and writes
 * the tick times into `out` (cleared first). Clock ticks fall on local-time
 * multiples of the step (…:00, …:10, …); elapsed ticks on multiples from `origin`.
 * @param {number} t0
 * @param {number} t1
 * @param {number} maxTicks ≥ 1 (e.g. plot width / label spacing)
 * @param {TimeAxisOptions} [opts]
 * @param {number[]} [out]
 * @returns {number} step in ms; 0 (and `out` empty) for an invalid range
 */
export function timeTicks(t0, t1, maxTicks, opts = {}, out = []) {
  out.length = 0;
  if (!fin(t0) || !fin(t1) || !(t1 > t0)) return 0;
  const o = opts || {};
  const n = Math.max(1, Math.floor(maxTicks) || 1);
  const step = pickTimeStep((t1 - t0) / n);
  const shift = o.mode === 'elapsed'
    ? -(fin(o.origin) ? o.origin : t0)
    : (fin(o.tzOffsetMs) ? o.tzOffsetMs : 0);
  let k = Math.ceil((t0 + shift) / step - 1e-9);
  for (let guard = 0; guard <= n + 2; guard++) {
    const t = k * step - shift;
    if (t > t1 + 1e-6) break;
    out.push(t);
    k++;
  }
  return step;
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

/**
 * Wall-clock time of day: `'HH:mm:ss'`, `'HH:mm'` (`seconds: false`) or
 * `'HH:mm:ss,d'` (`tenths: true`). Truncates like a clock does.
 * @param {number} t epoch ms
 * @param {number} [tzOffsetMs=0] local UTC offset (see {@link localTzOffsetMs})
 * @param {{ seconds?: boolean, tenths?: boolean }} [opts]
 * @returns {string} `'—'` for invalid input
 */
export function formatClock(t, tzOffsetMs = 0, opts = {}) {
  if (!fin(t)) return DASH;
  const local = t + (fin(tzOffsetMs) ? tzOffsetMs : 0);
  const dayMs = ((local % DAY_MS) + DAY_MS) % DAY_MS;
  const tenthsTotal = Math.floor(dayMs / 100 + 1e-6) % 864000;
  const secTotal = Math.floor(tenthsTotal / 10);
  let s = pad2(Math.floor(secTotal / 3600)) + ':' + pad2(Math.floor(secTotal / 60) % 60);
  if (!opts || opts.seconds !== false) {
    s += ':' + pad2(secTotal % 60);
    if (opts && opts.tenths) s += ',' + (tenthsTotal % 10);
  }
  return s;
}

/**
 * Elapsed time: `'mm:ss'` below one hour, `'h:mm:ss'` from one hour on, with
 * optional tenths (`'01:05,3'`). Negative values get a leading '-'.
 * @param {number} ms
 * @param {{ tenths?: boolean }} [opts]
 * @returns {string} `'—'` for invalid input
 */
export function formatElapsed(ms, opts = {}) {
  if (!fin(ms)) return DASH;
  const tenths = !!(opts && opts.tenths);
  const tenthsTotal = Math.floor(Math.abs(ms) / 100 + 1e-6);
  const secTotal = Math.floor(tenthsTotal / 10);
  const h = Math.floor(secTotal / 3600);
  const mm = pad2(Math.floor(secTotal / 60) % 60);
  const ss = pad2(secTotal % 60);
  let s = h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  if (tenths) s += ',' + (tenthsTotal % 10);
  const shown = tenths ? tenthsTotal : secTotal;
  return ms < 0 && shown > 0 ? '-' + s : s;
}

/**
 * Axis label for a tick. Clock: `'HH:mm:ss,d'` (step < 1 s), `'HH:mm:ss'`
 * (step < 1 min) or `'HH:mm'`. Elapsed: `'mm:ss'` / `'h:mm:ss'`, plus tenths
 * when the step is below 1 s.
 * @param {number} t    tick time
 * @param {number} step tick step in ms (from {@link timeTicks})
 * @param {TimeAxisOptions} [opts]
 * @returns {string}
 */
export function formatTimeTick(t, step, opts = {}) {
  const o = opts || {};
  const tenths = fin(step) && step > 0 && step < 1000;
  if (o.mode === 'elapsed') return formatElapsed(t - (fin(o.origin) ? o.origin : 0), { tenths });
  return formatClock(t, o.tzOffsetMs, { seconds: !(step >= 60000), tenths });
}

/**
 * Crosshair time label: whole seconds (`'HH:mm:ss'`, `'mm:ss'`, `'h:mm:ss'`),
 * plus tenths when zoomed in below 50 ms per pixel.
 * @param {number} t
 * @param {TimeAxisOptions & { msPerPx?: number }} [opts]
 * @returns {string}
 */
export function formatCursorTime(t, opts = {}) {
  const o = opts || {};
  const tenths = fin(o.msPerPx) && o.msPerPx < 50;
  if (o.mode === 'elapsed') return formatElapsed(t - (fin(o.origin) ? o.origin : 0), { tenths });
  return formatClock(t, o.tzOffsetMs, { tenths });
}

// ---------------------------------------------------------------- zoom and pan

/**
 * @typedef {Object} ViewLimits
 * @property {number} [minSpan=1] smallest visible span in ms
 * @property {number} [maxSpan=Infinity] largest visible span in ms
 * @property {number} [b0] earliest time the view may show (data start)
 * @property {number} [b1] latest time the view may show (data end)
 */

/**
 * Clamps a span to the limits. The extent `b1 − b0` caps the maximum and
 * `minSpan` wins over everything; invalid spans become `minSpan`.
 * @param {number} span
 * @param {ViewLimits} [limits]
 * @returns {number}
 */
export function clampSpan(span, limits = {}) {
  const l = limits || {};
  const minSpan = fin(l.minSpan) && l.minSpan > 0 ? l.minSpan : 1;
  let maxSpan = fin(l.maxSpan) && l.maxSpan > 0 ? l.maxSpan : Infinity;
  const extent = fin(l.b0) && fin(l.b1) && l.b1 > l.b0 ? l.b1 - l.b0 : Infinity;
  if (extent < maxSpan) maxSpan = extent;
  if (maxSpan < minSpan) maxSpan = minSpan;
  if (!fin(span) || span <= 0) return minSpan;
  return clamp(span, minSpan, maxSpan);
}

/**
 * Turns `[t0, t1]` into a valid view: the span is clamped (around its centre),
 * then the view is shifted inside `[b0, b1]`; a view at least as wide as the
 * extent is centred on it.
 * @param {number} t0
 * @param {number} t1
 * @param {ViewLimits} [limits]
 * @param {number[]} [out] receives `[start, end]`
 * @returns {number[]} `out`
 */
export function clampView(t0, t1, limits = {}, out = [0, 0]) {
  const l = limits || {};
  const span = t1 - t0;
  const s = clampSpan(span, l);
  let a;
  let b;
  if (s === span) {
    a = t0;
    b = t1;
  } else {
    let c = (t0 + t1) / 2;
    if (!fin(c)) {
      if (fin(t0)) c = t0;
      else if (fin(t1)) c = t1;
      else if (fin(l.b0) && fin(l.b1)) c = (l.b0 + l.b1) / 2;
      else c = fin(l.b1) ? l.b1 : fin(l.b0) ? l.b0 : 0;
    }
    a = c - s / 2;
    b = a + s;
  }
  const hasB0 = fin(l.b0);
  const hasB1 = fin(l.b1);
  if (hasB0 && hasB1 && l.b1 >= l.b0 && s >= l.b1 - l.b0) {
    if (s === l.b1 - l.b0) { a = l.b0; b = l.b1; }
    else { a = (l.b0 + l.b1) / 2 - s / 2; b = a + s; }
  } else {
    if (hasB0 && a < l.b0) { a = l.b0; b = a + s; }
    if (hasB1 && b > l.b1) { b = l.b1; a = b - s; }
  }
  out[0] = a;
  out[1] = b;
  return out;
}

/**
 * Zooms by `factor` (< 1 zooms in, > 1 zooms out) keeping `anchor` at the same
 * screen position, then applies the limits.
 * @param {number} t0
 * @param {number} t1
 * @param {number} anchor time under the pointer (clamped into the view; NaN → centre)
 * @param {number} factor span multiplier
 * @param {ViewLimits} [limits]
 * @param {number[]} [out]
 * @returns {number[]} `out` = `[start, end]`
 */
export function zoomView(t0, t1, anchor, factor, limits = {}, out = [0, 0]) {
  const span = t1 - t0;
  if (!fin(span) || span <= 0) return clampView(t0, t1, limits, out);
  const f = fin(factor) && factor > 0 ? factor : 1;
  const ns = clampSpan(span * f, limits);
  const a = fin(anchor) ? clamp(anchor, t0, t1) : (t0 + t1) / 2;
  const start = a - ((a - t0) / span) * ns;
  return clampView(start, start + ns, limits, out);
}

/**
 * Shifts the view by `dt` ms (positive = later), clamped to the limits.
 * @param {number} t0
 * @param {number} t1
 * @param {number} dt
 * @param {ViewLimits} [limits]
 * @param {number[]} [out]
 * @returns {number[]} `out` = `[start, end]`
 */
export function panView(t0, t1, dt, limits = {}, out = [0, 0]) {
  const d = fin(dt) ? dt : 0;
  return clampView(t0 + d, t1 + d, limits, out);
}

/**
 * Two-finger gesture: the span scales with the finger distance and the time
 * under the fingers' midpoint at the start stays under their current midpoint
 * (zoom and pan in one). Fingers closer than 1 px only pan.
 * @param {number} v0  view start when the gesture began
 * @param {number} v1  view end when the gesture began
 * @param {number} xa0 finger A x at the start (CSS px, same frame as `plotX`)
 * @param {number} xb0 finger B x at the start
 * @param {number} xa1 finger A x now
 * @param {number} xb1 finger B x now
 * @param {number} plotX plot left edge
 * @param {number} plotW plot width
 * @param {ViewLimits} [limits]
 * @param {number[]} [out]
 * @returns {number[]} `out` = `[start, end]`
 */
export function pinchView(v0, v1, xa0, xb0, xa1, xb1, plotX, plotW, limits = {}, out = [0, 0]) {
  const span = v1 - v0;
  if (!(plotW > 0) || !fin(span) || span <= 0 || !fin(plotX)
      || !fin(xa0) || !fin(xb0) || !fin(xa1) || !fin(xb1)) {
    return clampView(v0, v1, limits, out);
  }
  const d0 = Math.abs(xb0 - xa0);
  const d1 = Math.abs(xb1 - xa1);
  const ns = clampSpan(d0 >= 1 && d1 >= 1 ? span * (d0 / d1) : span, limits);
  const tm = v0 + (((xa0 + xb0) / 2 - plotX) / plotW) * span;
  const start = tm - (((xa1 + xb1) / 2 - plotX) / plotW) * ns;
  return clampView(start, start + ns, limits, out);
}

/**
 * Span multiplier for a wheel event: wheel down / positive delta zooms out.
 * Handles pixel, line and page delta modes; capped per event.
 * @param {number} deltaY  WheelEvent.deltaY
 * @param {number} [deltaMode=0] WheelEvent.deltaMode (0 px, 1 lines, 2 pages)
 * @param {number} [pageSize=600] px per page for deltaMode 2
 * @returns {number} factor in [0.55, 1.83]; 1 for no/invalid delta
 */
export function wheelZoomFactor(deltaY, deltaMode = 0, pageSize = 600) {
  if (!fin(deltaY) || deltaY === 0) return 1;
  let px = deltaY;
  if (deltaMode === 1) px *= 16;
  else if (deltaMode === 2) px *= fin(pageSize) && pageSize > 0 ? pageSize : 600;
  return Math.exp(clamp(px, -400, 400) * 0.0015);
}

/**
 * @typedef {Object} ViewState
 * @property {boolean} live
 * @property {number} windowMs live window length in ms
 * @property {number} lastT newest data time (non-finite when there is none)
 * @property {null|number[]} zoom user view `[t0, t1]` (used when not live)
 * @property {null|number[]} extent data extent `[first, last]`
 * @property {number} [minSpan=1000] smallest span shown for a tiny extent
 * @property {number} now fallback "now" when there is no data
 */

/**
 * Time range to draw. Live: the last `windowMs` up to the newest sample (or
 * `now`). Otherwise: the user zoom, else the whole extent (widened to
 * `minSpan` around its centre), else the window ending at `now`.
 * @param {ViewState} s
 * @param {number[]} [out]
 * @returns {number[]} `out` = `[start, end]`
 */
export function resolveView(s, out = [0, 0]) {
  const w = fin(s.windowMs) && s.windowMs > 0 ? s.windowMs : 60000;
  const now = fin(s.now) ? s.now : 0;
  if (s.live) {
    const end = fin(s.lastT) ? s.lastT : now;
    out[0] = end - w;
    out[1] = end;
    return out;
  }
  const z = s.zoom;
  if (z && fin(z[0]) && fin(z[1]) && z[1] > z[0]) {
    out[0] = z[0];
    out[1] = z[1];
    return out;
  }
  const e = s.extent;
  if (e && fin(e[0]) && fin(e[1]) && e[1] >= e[0]) {
    const minSpan = fin(s.minSpan) && s.minSpan > 0 ? s.minSpan : 1000;
    if (e[1] - e[0] >= minSpan) {
      out[0] = e[0];
      out[1] = e[1];
    } else {
      const c = (e[0] + e[1]) / 2;
      out[0] = c - minSpan / 2;
      out[1] = c + minSpan / 2;
    }
    return out;
  }
  out[0] = now - w;
  out[1] = now;
  return out;
}

// ---------------------------------------------------------------- searching and scanning

/**
 * First index in `[lo, hi)` whose value is ≥ `x` (`hi` when none).
 * `arr` must be sorted ascending.
 * @param {ArrayLike<number>} arr
 * @param {number} x
 * @param {number} [lo=0]
 * @param {number} [hi=arr.length]
 * @returns {number}
 */
export function lowerBound(arr, x, lo = 0, hi = arr.length) {
  let a = lo;
  let b = hi;
  while (a < b) {
    const m = (a + b) >>> 1;
    if (arr[m] < x) a = m + 1;
    else b = m;
  }
  return a;
}

/**
 * First index in `[lo, hi)` whose value is > `x` (`hi` when none).
 * `arr` must be sorted ascending.
 * @param {ArrayLike<number>} arr
 * @param {number} x
 * @param {number} [lo=0]
 * @param {number} [hi=arr.length]
 * @returns {number}
 */
export function upperBound(arr, x, lo = 0, hi = arr.length) {
  let a = lo;
  let b = hi;
  while (a < b) {
    const m = (a + b) >>> 1;
    if (arr[m] <= x) a = m + 1;
    else b = m;
  }
  return a;
}

/**
 * Index in `[lo, hi)` of the element closest to `x` (ties → the earlier one).
 * `arr` must be sorted ascending.
 * @param {ArrayLike<number>} arr
 * @param {number} x
 * @param {number} [lo=0]
 * @param {number} [hi=arr.length]
 * @returns {number} -1 for an empty range or a non-finite `x`
 */
export function nearestIndex(arr, x, lo = 0, hi = arr.length) {
  if (!(hi > lo) || !fin(x)) return -1;
  const i = lowerBound(arr, x, lo, hi);
  if (i <= lo) return lo;
  if (i >= hi) return hi - 1;
  return x - arr[i - 1] <= arr[i] - x ? i - 1 : i;
}

/**
 * Min and max of the finite values in `vs[from..to)`, written to `out[0]` and
 * `out[1]` (`Infinity` / `-Infinity` when there are none). Allocation-free.
 * @param {ArrayLike<number>} vs
 * @param {number} from
 * @param {number} to
 * @param {Float64Array|number[]} out
 * @returns {number} how many finite values were found
 */
export function finiteMinMax(vs, from, to, out) {
  let mn = Infinity;
  let mx = -Infinity;
  let n = 0;
  for (let i = from; i < to; i++) {
    const v = vs[i];
    if (v !== v || v === Infinity || v === -Infinity) continue;
    if (v < mn) mn = v;
    if (v > mx) mx = v;
    n++;
  }
  out[0] = mn;
  out[1] = mx;
  return n;
}

/**
 * Index of the last finite value in `vs[from..to)`.
 * @param {ArrayLike<number>} vs
 * @param {number} from
 * @param {number} to
 * @returns {number} -1 when there is none
 */
export function lastFiniteIndex(vs, from, to) {
  for (let i = to - 1; i >= from; i--) if (fin(vs[i])) return i;
  return -1;
}

// ---------------------------------------------------------------- decimation

function emitM4(ts, vs, outT, outV, n, fI, minI, maxI, lI) {
  outT[n] = ts[fI];
  outV[n] = vs[fI];
  n++;
  const a = minI < maxI ? minI : maxI;
  const b = minI < maxI ? maxI : minI;
  if (a !== fI && a !== lI) { outT[n] = ts[a]; outV[n] = vs[a]; n++; }
  if (b !== fI && b !== lI && b !== a) { outT[n] = ts[b]; outV[n] = vs[b]; n++; }
  if (lI !== fI) { outT[n] = ts[lI]; outV[n] = vs[lI]; n++; }
  return n;
}

/**
 * Min/max decimation (M4: first, min, max and last point of every pixel
 * column) of a time-sorted series. Drawn as a polyline, the output looks the
 * same as the full data at that horizontal resolution, spikes included.
 *
 * Points are bucketed over `[tA, tB]` into `buckets` columns; points outside
 * that range (the one-point margins kept for line continuity) pass through.
 * A NaN value closes the current column and is emitted as one NaN marker
 * (consecutive NaNs collapse), so gaps survive decimation.
 * The output never has more points than the input: output arrays with room
 * for `to - from` points are always enough. Allocation-free.
 *
 * @param {ArrayLike<number>} ts times, ascending
 * @param {ArrayLike<number>} vs values (NaN = gap)
 * @param {number} from first index (inclusive)
 * @param {number} to   last index (exclusive)
 * @param {number} tA   time at the left edge of the first column
 * @param {number} tB   time at the right edge of the last column
 * @param {number} buckets number of columns (usually the plot width in px)
 * @param {Float64Array|number[]} outT receives times
 * @param {Float64Array|number[]} outV receives values
 * @returns {number} number of points written
 */
export function decimateMinMax(ts, vs, from, to, tA, tB, buckets, outT, outV) {
  let n = 0;
  if (!(to > from)) return 0;
  const cols = Math.floor(buckets);
  if (!fin(tA) || !fin(tB) || !(tB > tA) || !(cols >= 1)) {
    for (let i = from; i < to; i++) { outT[n] = ts[i]; outV[n] = vs[i]; n++; }
    return n;
  }
  const k = cols / (tB - tA);
  let cur = -1;
  let fI = -1;
  let minI = -1;
  let maxI = -1;
  let lI = -1;
  let gap = false;
  for (let i = from; i < to; i++) {
    const v = vs[i];
    if (v !== v) {
      if (fI >= 0) { n = emitM4(ts, vs, outT, outV, n, fI, minI, maxI, lI); fI = -1; cur = -1; }
      if (!gap) { outT[n] = ts[i]; outV[n] = NaN; n++; gap = true; }
      continue;
    }
    gap = false;
    const t = ts[i];
    if (t < tA || t > tB) {
      if (fI >= 0) { n = emitM4(ts, vs, outT, outV, n, fI, minI, maxI, lI); fI = -1; cur = -1; }
      outT[n] = t;
      outV[n] = v;
      n++;
      continue;
    }
    let c = Math.floor((t - tA) * k);
    if (c >= cols) c = cols - 1;
    if (c !== cur) {
      if (fI >= 0) n = emitM4(ts, vs, outT, outV, n, fI, minI, maxI, lI);
      cur = c;
      fI = i; minI = i; maxI = i; lI = i;
    } else {
      if (v < vs[minI]) minI = i;
      if (v > vs[maxI]) maxI = i;
      lI = i;
    }
  }
  if (fI >= 0) n = emitM4(ts, vs, outT, outV, n, fI, minI, maxI, lI);
  return n;
}

// ---------------------------------------------------------------- storage

/**
 * Growable, time-sorted, columnar storage for one series. The points are
 * `ts[start..end)` / `vs[start..end)` (Float64Arrays) so render loops can read
 * them without copies. Values that are not finite numbers (null, undefined,
 * NaN, ±Infinity) are stored as NaN = gap. Appending in time order is O(1)
 * amortised, trimming the head O(log n); a late sample is inserted in order.
 */
export class SeriesBuffer {
  /** @param {number} [capacity=64] initial capacity (points) */
  constructor(capacity = 64) {
    const c = Math.max(4, Math.floor(capacity) || 64);
    /** Times (valid in `[start, end)`). @type {Float64Array} */
    this.ts = new Float64Array(c);
    /** Values, NaN = gap (valid in `[start, end)`). @type {Float64Array} */
    this.vs = new Float64Array(c);
    /** Index of the first point. @type {number} */
    this.start = 0;
    /** Index after the last point. @type {number} */
    this.end = 0;
  }

  /** Number of stored points. @type {number} */
  get length() { return this.end - this.start; }

  /** Time of the first point (NaN when empty). @type {number} */
  get firstT() { return this.end > this.start ? this.ts[this.start] : NaN; }

  /** Time of the last point (NaN when empty). @type {number} */
  get lastT() { return this.end > this.start ? this.ts[this.end - 1] : NaN; }

  /** Removes every point (keeps the allocated capacity). */
  clear() {
    this.start = 0;
    this.end = 0;
  }

  /**
   * Adds one sample, keeping time order.
   * @param {number} t time (the sample is ignored unless `t` is finite)
   * @param {number|null|undefined} v value (non-finite → gap)
   * @returns {boolean} whether the sample was stored
   */
  push(t, v) {
    if (typeof t !== 'number' || !fin(t)) return false;
    const val = typeof v === 'number' && fin(v) ? v : NaN;
    if (this.end === this.ts.length) this._makeRoom(1);
    const end = this.end;
    if (end === this.start || t >= this.ts[end - 1]) {
      this.ts[end] = t;
      this.vs[end] = val;
      this.end = end + 1;
      return true;
    }
    const pos = upperBound(this.ts, t, this.start, end);
    this.ts.copyWithin(pos + 1, pos, end);
    this.vs.copyWithin(pos + 1, pos, end);
    this.ts[pos] = t;
    this.vs[pos] = val;
    this.end = end + 1;
    return true;
  }

  /**
   * Replaces the content with `points`: `[t, v]` arrays (or frames such as
   * `[t, v0, v1, …]` with `valueIndex`) or `{ t, v }` objects. Entries without
   * a finite time are dropped; unsorted input is sorted (stable).
   * @param {Iterable<any>|ArrayLike<any>|null|undefined} points
   * @param {number} [valueIndex=1] index of the value inside array points
   * @returns {number} number of points stored
   */
  setPoints(points, valueIndex = 1) {
    this.clear();
    let list = [];
    if (Array.isArray(points)) list = points;
    else if (points && typeof points[Symbol.iterator] === 'function') list = Array.from(points);
    const vi = Number.isInteger(valueIndex) && valueIndex >= 0 ? valueIndex : 1;
    const n = list.length;
    if (this.ts.length < n) {
      this.ts = new Float64Array(n);
      this.vs = new Float64Array(n);
    }
    let m = 0;
    let sorted = true;
    let prev = -Infinity;
    for (let i = 0; i < n; i++) {
      const p = list[i];
      let t;
      let v;
      if (Array.isArray(p) || ArrayBuffer.isView(p)) { t = p[0]; v = p[vi]; }
      else if (p && typeof p === 'object') { t = p.t; v = p.v; }
      else continue;
      if (typeof t !== 'number' || !fin(t)) continue;
      this.ts[m] = t;
      this.vs[m] = typeof v === 'number' && fin(v) ? v : NaN;
      if (t < prev) sorted = false;
      prev = t;
      m++;
    }
    this.end = m;
    if (!sorted) this._sort();
    return m;
  }

  /**
   * Drops points older than `t`, keeping the last `keep` of them so the line
   * can still enter the plot from the left edge.
   * @param {number} t
   * @param {number} [keep=1]
   * @returns {number} number of points dropped
   */
  trimBefore(t, keep = 1) {
    if (!fin(t)) return 0;
    const k = Math.max(0, Math.floor(keep) || 0);
    const i = lowerBound(this.ts, t, this.start, this.end) - k;
    if (i <= this.start) return 0;
    const dropped = i - this.start;
    this.start = i;
    if (this.start >= this.end) this.clear();
    return dropped;
  }

  /**
   * Copy of the points as `[t, v]` pairs (gaps as `null`); for tests/debugging.
   * @returns {Array<[number, number|null]>}
   */
  toArray() {
    const out = [];
    for (let i = this.start; i < this.end; i++) {
      const v = this.vs[i];
      out.push([this.ts[i], v === v ? v : null]);
    }
    return out;
  }

  /** @private Compacts to the front, or grows (×2) when nearly full. */
  _makeRoom(extra) {
    const len = this.end - this.start;
    const cap = this.ts.length;
    if (this.start > 0 && len + extra <= cap * 0.75) {
      this.ts.copyWithin(0, this.start, this.end);
      this.vs.copyWithin(0, this.start, this.end);
    } else {
      const nc = Math.max(cap * 2, len + extra, 16);
      const nt = new Float64Array(nc);
      const nv = new Float64Array(nc);
      nt.set(this.ts.subarray(this.start, this.end));
      nv.set(this.vs.subarray(this.start, this.end));
      this.ts = nt;
      this.vs = nv;
    }
    this.start = 0;
    this.end = len;
  }

  /** @private Stable sort of the stored points by time. */
  _sort() {
    const n = this.end - this.start;
    const order = new Array(n);
    for (let i = 0; i < n; i++) order[i] = this.start + i;
    const ts = this.ts;
    order.sort((a, b) => ts[a] - ts[b] || a - b);
    const nt = new Float64Array(this.ts.length);
    const nv = new Float64Array(this.vs.length);
    for (let i = 0; i < n; i++) {
      nt[i] = ts[order[i]];
      nv[i] = this.vs[order[i]];
    }
    this.ts = nt;
    this.vs = nv;
    this.start = 0;
    this.end = n;
  }
}

// ---------------------------------------------------------------- accessibility

/**
 * @typedef {Object} SeriesSummary
 * @property {string} label
 * @property {string} [unit]
 * @property {number} [decimals=1]
 * @property {number|null} [value] current (last visible) value
 * @property {number|null} [min]   smallest visible value
 * @property {number|null} [max]   largest visible value
 */

/**
 * pt-BR summary for the canvas `aria-label`, e.g.
 * `'Gráfico ao vivo com 2 séries. Rotação: 2.350 rpm (mínimo 800, máximo 3.900); Velocidade: sem dados.'`
 * @param {{ live?: boolean, series?: SeriesSummary[] }} info
 * @returns {string}
 */
export function describeChart(info) {
  const list = info && Array.isArray(info.series) ? info.series : [];
  const kind = info && info.live ? 'Gráfico ao vivo' : 'Gráfico';
  const parts = [];
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    const name = s.label ? String(s.label) : 'Série';
    const d = fin(s.decimals) ? s.decimals : 1;
    const hasRange = fin(s.min) && fin(s.max);
    if (!fin(s.value) && !hasRange) {
      parts.push(name + ': sem dados');
      continue;
    }
    let txt = name + ': ' + (fin(s.value) ? formatValueUnit(s.value, d, s.unit) : 'sem valor atual');
    if (hasRange) txt += ' (mínimo ' + formatNumber(s.min, d) + ', máximo ' + formatNumber(s.max, d) + ')';
    parts.push(txt);
  }
  if (!parts.length) return kind + ' sem séries.';
  return kind + ' com ' + parts.length + (parts.length === 1 ? ' série. ' : ' séries. ') + parts.join('; ') + '.';
}
