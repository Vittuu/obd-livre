/**
 * @file Statistics and formatting helpers for recorded sessions. Pure module (Node and browser).
 *
 * Frames are `[t, ...values]` arrays (t in ms, values aligned with the session columns,
 * `null` = no data). Formatting follows pt-BR conventions ('.' thousands, ',' decimals).
 */

/**
 * @param {unknown} v
 * @returns {v is number}
 */
function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Summary of one column of a session.
 * @param {Array<Array<number|null>>} frames `[t, ...values]` rows
 * @param {number} colIndex 0-based index into the session columns (the value is `frame[colIndex + 1]`)
 * @returns {{ min: number|null, max: number|null, avg: number|null, last: number|null, count: number }}
 *   statistics over the finite values (nulls, NaN and malformed rows are skipped); all null with
 *   `count: 0` when there is no value
 */
export function columnStats(frames, colIndex) {
  const empty = { min: null, max: null, avg: null, last: null, count: 0 };
  if (!Array.isArray(frames) || !Number.isInteger(colIndex) || colIndex < 0) return empty;
  const idx = colIndex + 1;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let comp = 0; // Kahan compensation, keeps long sessions accurate
  let count = 0;
  let last = null;
  for (const frame of frames) {
    if (!Array.isArray(frame)) continue;
    const v = frame[idx];
    if (!isNum(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    const y = v - comp;
    const s = sum + y;
    comp = (s - sum) - y;
    sum = s;
    count += 1;
    last = v;
  }
  if (count === 0) return empty;
  return { min, max, avg: sum / count, last, count };
}

/**
 * Min/max decimation for plotting: splits the time range into `buckets` equal intervals and keeps,
 * in time order, the minimum and the maximum point of each one (so peaks survive), plus the very
 * first and last points. Points with a null/non-finite value are gaps: one gap marker per bucket
 * is kept (as `[t, null]`) so lines stay broken where data is missing.
 * @param {Array<[number, number|null]>} points `[t, v]` pairs, normally sorted by t
 * @param {number} buckets number of intervals (e.g. the chart width in pixels)
 * @returns {Array<[number, number|null]>} new array (input is not modified); returned unchanged
 *   (copied, malformed points removed) when it already has ≤ 2 × buckets points
 */
export function downsampleMinMax(points, buckets) {
  if (!Array.isArray(points)) return [];
  /** @type {Array<[number, number|null]>} */
  const pts = [];
  for (const p of points) {
    if (Array.isArray(p) && isNum(p[0])) pts.push([p[0], isNum(p[1]) ? p[1] : null]);
  }
  const n = Math.floor(Number(buckets));
  if (!(n >= 1) || pts.length <= 2 * n) return pts;

  let t0 = Infinity;
  let t1 = -Infinity;
  for (const [t] of pts) {
    if (t < t0) t0 = t;
    if (t > t1) t1 = t;
  }
  const span = t1 - t0;
  const bucketOf = span > 0
    ? (/** @type {number} */ t, /** @type {number} */ i) => Math.min(n - 1, Math.floor(((t - t0) / span) * n))
    : (/** @type {number} */ _t, /** @type {number} */ i) => Math.min(n - 1, Math.floor((i / pts.length) * n));

  /** @type {Array<{ min: number, max: number, gap: number }>} indices into pts (-1 = none) */
  const acc = Array.from({ length: n }, () => ({ min: -1, max: -1, gap: -1 }));
  for (let i = 0; i < pts.length; i++) {
    const b = acc[bucketOf(pts[i][0], i)];
    const v = pts[i][1];
    if (v === null) {
      if (b.gap < 0) b.gap = i;
      continue;
    }
    if (b.min < 0 || v < /** @type {number} */ (pts[b.min][1])) b.min = i;
    if (b.max < 0 || v > /** @type {number} */ (pts[b.max][1])) b.max = i;
  }

  /** @type {Set<number>} */
  const keep = new Set([0, pts.length - 1]);
  for (const b of acc) {
    if (b.min >= 0) keep.add(b.min);
    if (b.max >= 0) keep.add(b.max);
    if (b.gap >= 0) keep.add(b.gap);
  }
  const order = [...keep].sort((a, b) => (pts[a][0] - pts[b][0]) || (a - b));
  return order.map((i) => /** @type {[number, number|null]} */ ([pts[i][0], pts[i][1]]));
}

/**
 * Human-readable duration in pt-BR style: `'12 s'`, `'3 min 05 s'`, `'1 h 02 min'`.
 * Seconds are truncated (59.9 s → '59 s'); hours drop the seconds.
 * @param {number} ms duration in milliseconds
 * @returns {string} '—' for negative or non-numeric input
 */
export function formatDuration(ms) {
  if (!isNum(ms) || ms < 0) return '—';
  const totalS = Math.floor(ms / 1000);
  if (totalS < 60) return `${totalS} s`;
  const totalMin = Math.floor(totalS / 60);
  if (totalMin < 60) return `${totalMin} min ${String(totalS % 60).padStart(2, '0')} s`;
  const h = Math.floor(totalMin / 60);
  return `${h} h ${String(totalMin % 60).padStart(2, '0')} min`;
}

/**
 * Formats a number the Brazilian way: `formatNumberBR(1234.5, 1)` → `'1.234,5'`.
 * Deterministic (does not depend on the runtime's Intl data). Negative zero after rounding is
 * printed without the sign.
 * @param {number|null|undefined} v
 * @param {number} [decimals] 0..10 (default 0)
 * @returns {string} '—' for null/undefined/NaN/±Infinity
 */
export function formatNumberBR(v, decimals = 0) {
  if (!isNum(v)) return '—';
  const d = Number.isInteger(decimals) ? Math.min(10, Math.max(0, decimals)) : 0;
  let s = v.toFixed(d);
  if (/e/i.test(s)) return s; // |v| >= 1e21: keep the exponent form
  let negative = s.startsWith('-');
  if (negative) s = s.slice(1);
  if (/^[0.]+$/.test(s)) negative = false; // rounded to zero
  const [intPart, frac] = s.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (negative ? '-' : '') + grouped + (frac !== undefined ? `,${frac}` : '');
}
