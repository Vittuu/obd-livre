import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { columnStats, downsampleMinMax, formatDuration, formatNumberBR } from '../js/data/stats.js';

describe('columnStats', () => {
  const frames = [
    [1000, 800, 20],
    [2000, null, 22],
    [3000, 1200, null],
    [4000, 1000, NaN],
  ];

  it('computes min, max, avg, last and count over finite values', () => {
    assert.deepEqual(columnStats(frames, 0), { min: 800, max: 1200, avg: 1000, last: 1000, count: 3 });
    assert.deepEqual(columnStats(frames, 1), { min: 20, max: 22, avg: 21, last: 22, count: 2 });
  });

  it('colIndex refers to the session columns (frame[colIndex + 1]), not to t', () => {
    const s = columnStats([[5000, 1], [6000, 3]], 0);
    assert.equal(s.min, 1);
    assert.equal(s.max, 3);
  });

  it('returns nulls and count 0 when there is no data', () => {
    const empty = { min: null, max: null, avg: null, last: null, count: 0 };
    assert.deepEqual(columnStats([], 0), empty);
    assert.deepEqual(columnStats(frames, 5), empty);
    assert.deepEqual(columnStats([[1, null], [2, null]], 0), empty);
    assert.deepEqual(columnStats(/** @type {any} */ (null), 0), empty);
    assert.deepEqual(columnStats(frames, -1), empty);
    assert.deepEqual(columnStats(frames, /** @type {any} */ ('0')), empty);
  });

  it('skips malformed rows and non-numeric values', () => {
    const messy = [null, 'x', [1, '5'], [2, 4], { 0: 3, 1: 9 }, [3, 6], [4, Infinity]];
    assert.deepEqual(columnStats(/** @type {any} */ (messy), 0), { min: 4, max: 6, avg: 5, last: 6, count: 2 });
  });

  it('keeps the average accurate on long sessions', () => {
    const many = Array.from({ length: 100000 }, (_, i) => [i, 0.1]);
    const s = columnStats(many, 0);
    assert.equal(s.count, 100000);
    assert.ok(Math.abs(s.avg - 0.1) < 1e-15, String(s.avg));
  });
});

describe('downsampleMinMax', () => {
  /** @param {number} n */
  const wave = (n) => Array.from({ length: n }, (_, i) => /** @type {[number, number]} */ ([i * 100, Math.sin(i / 7) * 50 + i / 100]));

  it('returns a copy when there are already few points', () => {
    const pts = wave(10);
    const out = downsampleMinMax(pts, 5);
    assert.deepEqual(out, pts);
    assert.notEqual(out, pts);
    out[0][1] = 999;
    assert.notEqual(pts[0][1], 999, 'input not modified');
  });

  it('reduces to at most 2 points per bucket plus the ends, in time order', () => {
    const pts = wave(10000);
    const out = downsampleMinMax(pts, 100);
    assert.ok(out.length <= 2 * 100 + 2, String(out.length));
    assert.ok(out.length >= 100);
    for (let i = 1; i < out.length; i++) assert.ok(out[i][0] > out[i - 1][0], 'strictly increasing time');
    assert.deepEqual(out[0], pts[0]);
    assert.deepEqual(out[out.length - 1], pts[pts.length - 1]);
  });

  it('preserves the global extremes and every bucket extreme', () => {
    const pts = wave(5000);
    pts[1234] = [pts[1234][0], 500]; // spike
    pts[4321] = [pts[4321][0], -500]; // dip
    const out = downsampleMinMax(pts, 50);
    const values = out.map((p) => p[1]);
    assert.ok(values.includes(500));
    assert.ok(values.includes(-500));
    const t0 = pts[0][0];
    const span = pts[pts.length - 1][0] - t0;
    for (let b = 0; b < 50; b++) {
      const inBucket = pts.filter(([t]) => Math.min(49, Math.floor(((t - t0) / span) * 50)) === b);
      const max = Math.max(...inBucket.map((p) => p[1]));
      const min = Math.min(...inBucket.map((p) => p[1]));
      assert.ok(values.includes(max) && values.includes(min), `bucket ${b}`);
    }
  });

  it('keeps gaps (null values) as markers', () => {
    const pts = wave(1000).map((p, i) => (i >= 400 && i < 450 ? [p[0], null] : p));
    const out = downsampleMinMax(/** @type {any} */ (pts), 20);
    const gaps = out.filter((p) => p[1] === null);
    assert.ok(gaps.length >= 1);
    for (const [t] of gaps) assert.ok(t >= 400 * 100 && t < 450 * 100);
  });

  it('handles identical timestamps by index and tolerates garbage', () => {
    const same = Array.from({ length: 100 }, (_, i) => [0, i]);
    const out = downsampleMinMax(/** @type {any} */ (same), 10);
    assert.ok(out.length <= 22);
    assert.ok(out.some((p) => p[1] === 0) && out.some((p) => p[1] === 99));
    assert.deepEqual(downsampleMinMax(/** @type {any} */ (null), 10), []);
    assert.deepEqual(downsampleMinMax(/** @type {any} */ ([[1, 2], 'x', [NaN, 3], [2, 'y']]), 10), [[1, 2], [2, null]]);
    assert.deepEqual(downsampleMinMax([[1, 2], [2, 3], [3, 4]], 0), [[1, 2], [2, 3], [3, 4]]);
  });
});

describe('formatDuration', () => {
  it('formats seconds, minutes and hours', () => {
    assert.equal(formatDuration(0), '0 s');
    assert.equal(formatDuration(12000), '12 s');
    assert.equal(formatDuration(59999), '59 s');
    assert.equal(formatDuration(60000), '1 min 00 s');
    assert.equal(formatDuration(185000), '3 min 05 s');
    assert.equal(formatDuration(3599999), '59 min 59 s');
    assert.equal(formatDuration(3600000), '1 h 00 min');
    assert.equal(formatDuration(3720000), '1 h 02 min');
    assert.equal(formatDuration(26 * 3600000 + 5 * 60000), '26 h 05 min');
  });

  it('returns — for invalid input', () => {
    assert.equal(formatDuration(-1), '—');
    assert.equal(formatDuration(NaN), '—');
    assert.equal(formatDuration(/** @type {any} */ (null)), '—');
    assert.equal(formatDuration(/** @type {any} */ ('100')), '—');
  });
});

describe('formatNumberBR', () => {
  it('uses dot for thousands and comma for decimals', () => {
    assert.equal(formatNumberBR(1234.5, 1), '1.234,5');
    assert.equal(formatNumberBR(1234567.891, 2), '1.234.567,89');
    assert.equal(formatNumberBR(12, 0), '12');
    assert.equal(formatNumberBR(999.999, 2), '1.000,00');
    assert.equal(formatNumberBR(0.5, 3), '0,500');
    assert.equal(formatNumberBR(-1234.56, 1), '-1.234,6');
    assert.equal(formatNumberBR(1000), '1.000');
    assert.equal(formatNumberBR(14.2, 1), '14,2');
  });

  it('drops the sign of values that round to zero', () => {
    assert.equal(formatNumberBR(-0.04, 1), '0,0');
    assert.equal(formatNumberBR(-0, 0), '0');
  });

  it('returns — for missing values and sanitizes decimals', () => {
    assert.equal(formatNumberBR(null, 1), '—');
    assert.equal(formatNumberBR(undefined, 1), '—');
    assert.equal(formatNumberBR(NaN, 1), '—');
    assert.equal(formatNumberBR(Infinity, 1), '—');
    assert.equal(formatNumberBR(1.26, /** @type {any} */ ('x')), '1');
    assert.equal(formatNumberBR(1.5, -2), '2');
    assert.equal(formatNumberBR(1.123456789012, 20), '1,1234567890');
  });
});
