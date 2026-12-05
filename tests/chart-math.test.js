import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DASH,
  TIME_STEPS,
  SeriesBuffer,
  axisLabelDecimals,
  clamp,
  clampSpan,
  clampView,
  crisp,
  decimalsForStep,
  decimateMinMax,
  describeChart,
  finiteMinMax,
  formatClock,
  formatCursorTime,
  formatElapsed,
  formatNumber,
  formatTimeTick,
  formatValueUnit,
  keepAxis,
  lastFiniteIndex,
  linearScale,
  localTzOffsetMs,
  lowerBound,
  nearestIndex,
  niceScale,
  niceStep,
  panView,
  pickTimeStep,
  pinchView,
  resolveView,
  roundTo,
  timeAtX,
  timeTicks,
  upperBound,
  valueAxis,
  wheelZoomFactor,
  xAtTime,
  zoomView,
} from '../js/ui/chart-math.js';

const BRT = -3 * 3600000; // Brasília, UTC-3
const IST = 5.5 * 3600000; // India, UTC+5:30 (half-hour offset)

function near(actual, expected, eps = 1e-9, msg = '') {
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} expected ${expected}, got ${actual}`);
}

/** Deterministic PRNG (LCG) for property tests. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function isNice(step) {
  const e = Math.floor(Math.log10(step));
  const m = step / Math.pow(10, e);
  return [1, 2, 2.5, 5, 10].some((x) => Math.abs(m - x) < 1e-9);
}

// ---------------------------------------------------------------------------

describe('clamp / roundTo', () => {
  test('clamp bounds and NaN passthrough', () => {
    assert.equal(clamp(5, 0, 3), 3);
    assert.equal(clamp(-1, 0, 3), 0);
    assert.equal(clamp(2, 0, 3), 2);
    assert.ok(Number.isNaN(clamp(NaN, 0, 1)));
  });

  test('roundTo removes binary noise and normalises -0', () => {
    assert.equal(roundTo(0.1 + 0.2, 1), 0.3);
    assert.equal(roundTo(7 * 0.1, 1), 0.7);
    assert.ok(Object.is(roundTo(-0.0001, 2), 0));
    assert.ok(Number.isNaN(roundTo(NaN, 2)));
    assert.equal(roundTo(1e22, 2), 1e22);
  });
});

describe('linearScale / timeAtX / xAtTime', () => {
  test('maps an upward y axis onto pixels and inverts', () => {
    const s = linearScale(0, 100, 80, 0);
    assert.equal(s.map(0), 80);
    assert.equal(s.map(100), 0);
    assert.equal(s.map(50), 40);
    assert.equal(s.invert(40), 50);
    assert.equal(s.k, -0.8);
  });

  test('degenerate domain maps to the range middle; degenerate range inverts to d0', () => {
    const a = linearScale(5, 5, 0, 10);
    assert.equal(a.k, 0);
    assert.equal(a.map(123), 5);
    assert.equal(a.invert(3), 5);
    const b = linearScale(0, 10, 7, 7);
    assert.equal(b.map(5), 7);
    assert.equal(b.invert(7), 0);
  });

  test('timeAtX and xAtTime are inverses', () => {
    const x = xAtTime(1234, 10, 300, 1000, 2000);
    near(x, 10 + 0.234 * 300, 1e-9);
    near(timeAtX(x, 10, 300, 1000, 2000), 1234, 1e-9);
    assert.equal(timeAtX(50, 0, 0, 1000, 2000), 1000, 'zero width → t0');
    assert.equal(xAtTime(1500, 7, 300, 1000, 1000), 7, 'zero span → plotX');
  });
});

describe('crisp', () => {
  test('centres 1-device-pixel lines on device pixels', () => {
    assert.equal(crisp(10, 1), 10.5);
    assert.equal(crisp(10.7, 1), 10.5);
    assert.equal(crisp(10, 2), 10.25);
    assert.equal(crisp(10.3, 2), 10.25);
    assert.equal(crisp(3, 0), 3.5, 'invalid dpr falls back to 1');
  });

  test('even widths snap to pixel boundaries', () => {
    assert.equal(crisp(10.3, 1, 2), 10);
    assert.equal(crisp(10.6, 2, 2), 10.5);
  });

  test('property: snapped device coordinate is always x.5 and within one device pixel', () => {
    const r = rng(7);
    for (const dpr of [1, 1.25, 1.5, 2, 2.625, 3, 3.5]) {
      for (let i = 0; i < 200; i++) {
        const x = r() * 2000 - 100;
        const c = crisp(x, dpr);
        const dev = c * dpr;
        near(dev - Math.floor(dev), 0.5, 1e-6, `dpr ${dpr} x ${x}`);
        assert.ok(Math.abs(c - x) <= 1 / dpr + 1e-9);
      }
    }
  });
});

describe('niceStep / decimalsForStep', () => {
  test('rounds up to 1, 2, 2.5, 5 × 10^n', () => {
    const cases = [
      [0.07, 0.1], [0.13, 0.2], [0.21, 0.25], [0.3, 0.5], [0.6, 1], [1, 1], [7, 10],
      [12, 20], [23, 25], [1000, 1000], [1001, 2000], [0.000123, 0.0002], [4.9e6, 5e6],
    ];
    for (const [x, want] of cases) assert.equal(niceStep(x), want, `niceStep(${x})`);
  });

  test('invalid input gives 1; custom mantissas are honoured', () => {
    for (const x of [0, -5, NaN, Infinity, undefined]) assert.equal(niceStep(x), 1);
    assert.equal(niceStep(3, [1, 2, 5, 10]), 5);
    assert.equal(niceStep(2.2, [1, 2, 5, 10]), 5);
    assert.equal(niceStep(11, [1, 2, 5, 10]), 20);
  });

  test('decimalsForStep', () => {
    const cases = [[1, 0], [0.5, 1], [0.25, 2], [2.5, 1], [1000, 0], [0.001, 3], [0.0002, 4], [0, 0], [NaN, 0]];
    for (const [s, d] of cases) assert.equal(decimalsForStep(s), d, `decimalsForStep(${s})`);
  });
});

describe('niceScale', () => {
  test('RPM-like range with three intervals', () => {
    assert.deepEqual(niceScale(731, 3912, 3), { min: 0, max: 4000, step: 2000, count: 3, decimals: 0 });
  });

  test('unit range in quarters; reversed input; no floating noise', () => {
    assert.deepEqual(niceScale(0, 1, 4), { min: 0, max: 1, step: 0.25, count: 5, decimals: 2 });
    const r = niceScale(10, 0, 5);
    assert.equal(r.min, 0);
    assert.equal(r.max, 10);
    assert.equal(r.step, 2);
    const f = niceScale(0.1, 0.7, 6);
    assert.equal(f.min, 0.1);
    assert.equal(f.max, 0.7);
    assert.equal(f.step, 0.1);
  });

  test('degenerate and invalid ranges are widened', () => {
    for (const v of [5, 0, -3, 1e-9]) {
      const s = niceScale(v, v, 4);
      assert.ok(s.min <= v && s.max >= v && s.max > s.min, `value ${v}`);
    }
    const bad = niceScale(NaN, 3, 4);
    assert.equal(bad.min, 0);
    assert.equal(bad.max, 1);
  });

  test('reuses the out object', () => {
    const out = {};
    assert.equal(niceScale(1, 2, 3, out), out);
  });

  test('property: covers the range with nice steps and at most maxIntervals intervals', () => {
    const r = rng(42);
    for (let i = 0; i < 2000; i++) {
      const mag = Math.pow(10, Math.floor(r() * 12) - 5);
      const a = (r() * 2 - 1) * mag * 10;
      const b = a + r() * mag * 5;
      const n = 1 + Math.floor(r() * 8);
      const s = niceScale(a, b, n);
      const eps = Math.abs(s.step) * 1e-6;
      assert.ok(s.min <= Math.min(a, b) + eps, `min ${s.min} > ${a}`);
      assert.ok(s.max >= Math.max(a, b) - eps, `max ${s.max} < ${b}`);
      assert.ok(s.count - 1 <= Math.max(2, n) && s.count >= 2, `count ${s.count} for n ${n}`);
      assert.ok(s.max - s.min <= Math.max(b - a, 1e-300) * 6 + s.step, `axis ${s.min}..${s.max} far wider than ${a}..${b}`);
      assert.ok(isNice(s.step), `step ${s.step}`);
      near(s.min / s.step, Math.round(s.min / s.step), 1e-6);
      near(s.max / s.step, Math.round(s.max / s.step), 1e-6);
    }
  });
});

describe('valueAxis', () => {
  test('auto-scales to a nice outward range', () => {
    const a = valueAxis(731, 3912, { decimals: 0, maxIntervals: 3 });
    assert.equal(a.min, 0);
    assert.equal(a.max, 4000);
    assert.equal(a.step, 2000);
  });

  test('flat signals get a minimum span (decimals / 2 % of magnitude)', () => {
    const c = valueAxis(90, 90, { decimals: 0 });
    assert.ok(c.min <= 88 && c.max >= 92, `coolant ${c.min}..${c.max}`);
    assert.ok(c.max - c.min <= 10);
    const v = valueAxis(14.1, 14.1, { decimals: 1 });
    assert.ok(v.min <= 14.1 && v.max >= 14.1 && v.max - v.min >= 0.4 - 1e-9 && v.max - v.min <= 2);
    const rpm = valueAxis(800, 800, { decimals: 0 });
    assert.ok(rpm.max - rpm.min >= 16, 'RPM span at least 2 % of 800');
  });

  test('limits keep nice rounding and flat expansion inside them', () => {
    const z = valueAxis(0, 0, { min: 0, decimals: 0 });
    assert.equal(z.min, 0);
    assert.ok(z.max > 0);
    const top = valueAxis(100, 100, { max: 100, decimals: 0 });
    assert.equal(top.max, 100);
    assert.ok(top.min < 100);
    const pct = valueAxis(3, 97, { min: 0, max: 100, maxIntervals: 3 });
    assert.ok(pct.min >= 0 && pct.max <= 100 && pct.min <= 3 && pct.max >= 97);
  });

  test('data outside the limits is never cut', () => {
    const a = valueAxis(-5, 120, { min: 0, max: 100 });
    assert.ok(a.min <= -5 && a.max >= 120);
  });

  test('fixed axis uses the limits exactly, grown only by outliers', () => {
    const f = valueAxis(20, 30, { min: 0, max: 100, fixed: true });
    assert.equal(f.min, 0);
    assert.equal(f.max, 100);
    assert.ok(f.step > 0);
    const g = valueAxis(-10, 30, { min: 0, max: 100, fixed: true });
    assert.equal(g.min, -10);
    assert.equal(g.max, 100);
    const h = valueAxis(20, 30, { min: 0, fixed: true });
    assert.ok(h.max <= 40, 'fixed without both limits auto-scales');
  });

  test('invalid limits are ignored', () => {
    const a = valueAxis(1, 2, { min: 5, max: 3 });
    assert.ok(a.min <= 1 && a.max >= 2 && a.max <= 3);
  });

  test('no data: limits or a default 0..1 axis', () => {
    const none = valueAxis(Infinity, -Infinity);
    assert.equal(none.min, 0);
    assert.equal(none.max, 1);
    const both = valueAxis(Infinity, -Infinity, { min: 0, max: 100 });
    assert.equal(both.min, 0);
    assert.equal(both.max, 100);
    const lo = valueAxis(NaN, NaN, { min: 10 });
    assert.ok(lo.min === 10 && lo.max > 10);
    const hi = valueAxis(NaN, NaN, { max: 5 });
    assert.ok(hi.max === 5 && hi.min < 5);
  });

  test('reuses the out object and tolerates missing options', () => {
    const out = {};
    assert.equal(valueAxis(1, 2, undefined, out), out);
    assert.equal(valueAxis(1, 2, null, out), out);
  });
});

describe('keepAxis / axisLabelDecimals', () => {
  test('keeps the previous axis only while data fits and fills it enough', () => {
    assert.equal(keepAxis(0, 4000, 800, 3900), true);
    assert.equal(keepAxis(0, 4000, 780, 820), false, 'too little of the axis used');
    assert.equal(keepAxis(0, 4000, -1, 3000), false, 'data outside');
    assert.equal(keepAxis(0, 4000, 1000, 4001), false, 'data outside');
    assert.equal(keepAxis(NaN, 1, 0, 1), false);
    assert.equal(keepAxis(0, 1, Infinity, -Infinity), false, 'no data');
    assert.equal(keepAxis(0, 100, 40, 50, 0.05), true, 'custom fill ratio');
  });

  test('edge labels use tick precision for multiples, series precision otherwise', () => {
    assert.equal(axisLabelDecimals(4000, 2000, 0), 0);
    assert.equal(axisLabelDecimals(0.5, 0.25, 0), 2);
    assert.equal(axisLabelDecimals(3.27, 1, 2), 2);
    assert.equal(axisLabelDecimals(3, 0, 1), 1);
    assert.equal(axisLabelDecimals(NaN, 1, 3), 3);
  });
});

describe('formatNumber / formatValueUnit (pt-BR)', () => {
  test('decimal comma and dot grouping', () => {
    assert.equal(formatNumber(1234.5, 1), '1.234,5');
    assert.equal(formatNumber(12345.67, 1), '12.345,7');
    assert.equal(formatNumber(1234567, 0), '1.234.567');
    assert.equal(formatNumber(999, 0), '999');
    assert.equal(formatNumber(-12345.6, 1), '-12.345,6');
    assert.equal(formatNumber(13.84, 1), '13,8');
    assert.equal(formatNumber(13.86, 1), '13,9');
    assert.equal(formatNumber(2350.4, 0), '2.350');
    assert.equal(formatNumber(0.875, 3), '0,875');
  });

  test('never prints -0', () => {
    assert.equal(formatNumber(-0.04, 1), '0,0');
    assert.equal(formatNumber(-0, 0), '0');
    assert.equal(formatNumber(-0.4, 0), '0');
  });

  test('grouping can be disabled', () => {
    assert.equal(formatNumber(2350, 0, { grouping: false }), '2350');
    assert.equal(formatNumber(-1234.5, 1, { grouping: false }), '-1234,5');
  });

  test('invalid values give a dash; invalid decimals fall back sensibly', () => {
    for (const v of [null, undefined, NaN, Infinity, -Infinity, '12', {}]) assert.equal(formatNumber(v, 1), DASH);
    assert.equal(formatNumber(1.234, NaN), '1,2');
    assert.equal(formatNumber(1.234, -2), '1');
    assert.equal(formatNumber(1, 20), '1,0000000000');
    assert.equal(formatNumber(1e21, 0), '1e+21');
  });

  test('value with unit', () => {
    assert.equal(formatValueUnit(2350, 0, 'rpm'), '2.350 rpm');
    assert.equal(formatValueUnit(45, 0, '%'), '45%');
    assert.equal(formatValueUnit(12.5, 1, '°'), '12,5°');
    assert.equal(formatValueUnit(90, 0, '°C'), '90 °C');
    assert.equal(formatValueUnit(13.8, 1, ''), '13,8');
    assert.equal(formatValueUnit(13.8, 1), '13,8');
    assert.equal(formatValueUnit(null, 1, 'V'), DASH);
  });
});

describe('time ticks', () => {
  test('TIME_STEPS is frozen and ascending', () => {
    assert.ok(Object.isFrozen(TIME_STEPS));
    for (let i = 1; i < TIME_STEPS.length; i++) assert.ok(TIME_STEPS[i] > TIME_STEPS[i - 1]);
  });

  test('pickTimeStep', () => {
    const day = 86400000;
    const cases = [[0, 100], [150, 200], [1000, 1000], [1001, 2000], [40000, 60000], [day, day],
      [1.5 * day, 2 * day], [3 * day, 5 * day], [12 * day, 20 * day], [NaN, 100]];
    for (const [x, want] of cases) assert.equal(pickTimeStep(x), want, `pickTimeStep(${x})`);
  });

  test('clock ticks align to local time (Brasília)', () => {
    const t0 = Date.UTC(2026, 11, 5, 15, 0, 3); // 12:00:03 local
    const out = [];
    const step = timeTicks(t0, t0 + 57000, 5, { tzOffsetMs: BRT }, out);
    assert.equal(step, 15000);
    assert.deepEqual(out.map((t) => formatTimeTick(t, step, { tzOffsetMs: BRT })),
      ['12:00:15', '12:00:30', '12:00:45', '12:01:00']);
  });

  test('hour ticks align to local hours with a half-hour offset', () => {
    const t0 = Date.UTC(2026, 0, 1, 0, 0, 0); // 05:30 local
    const out = [];
    const step = timeTicks(t0, t0 + 6 * 3600000, 3, { mode: 'clock', tzOffsetMs: IST }, out);
    assert.equal(step, 7200000);
    assert.deepEqual(out.map((t) => formatClock(t, IST, { seconds: false })), ['06:00', '08:00', '10:00']);
    assert.deepEqual(out.map((t) => formatTimeTick(t, step, { tzOffsetMs: IST })), ['06:00', '08:00', '10:00']);
  });

  test('elapsed ticks are multiples from the origin (fractional origin)', () => {
    const origin = 1000.5;
    const out = [];
    const step = timeTicks(origin + 7300, origin + 65000, 6, { mode: 'elapsed', origin }, out);
    assert.equal(step, 10000);
    assert.deepEqual(out.map((t) => formatTimeTick(t, step, { mode: 'elapsed', origin })),
      ['00:10', '00:20', '00:30', '00:40', '00:50', '01:00']);
  });

  test('invalid ranges give step 0 and clear the output', () => {
    const out = [1, 2, 3];
    assert.equal(timeTicks(5, 5, 4, {}, out), 0);
    assert.equal(out.length, 0);
    assert.equal(timeTicks(NaN, 5, 4, {}, out), 0);
    assert.equal(timeTicks(10, 5, 4, null, out), 0);
  });

  test('property: ticks stay inside the range, respect maxTicks and are step-aligned', () => {
    const r = rng(11);
    const out = [];
    for (let i = 0; i < 3000; i++) {
      const t0 = Date.UTC(2026, 0, 1) + Math.floor(r() * 365 * 86400000);
      const span = 500 + r() * 3 * 86400000 * (r() < 0.2 ? 1 : 0.001);
      const maxTicks = 2 + Math.floor(r() * 11);
      const elapsed = r() < 0.5;
      const origin = t0 - Math.floor(r() * 100000);
      const opts = elapsed ? { mode: 'elapsed', origin } : { tzOffsetMs: BRT };
      const step = timeTicks(t0, t0 + span, maxTicks, opts, out);
      assert.ok(step >= span / maxTicks, `step ${step} too small for span ${span}/${maxTicks}`);
      assert.ok(out.length <= maxTicks + 1, `${out.length} ticks for max ${maxTicks}`);
      for (let k = 0; k < out.length; k++) {
        assert.ok(out[k] >= t0 - 1e-6 && out[k] <= t0 + span + 1e-6);
        const rel = elapsed ? out[k] - origin : out[k] + BRT;
        near(rel / step, Math.round(rel / step), 1e-6, 'alignment');
        if (k > 0) near(out[k] - out[k - 1], step, 1e-6, 'spacing');
      }
    }
  });
});

describe('time formatting', () => {
  const t = Date.UTC(2026, 11, 5, 17, 5, 30, 999); // 14:05:30.999 in Brasília

  test('formatClock truncates like a clock and supports HH:mm and tenths', () => {
    assert.equal(formatClock(t, BRT), '14:05:30');
    assert.equal(formatClock(t, BRT, { seconds: false }), '14:05');
    assert.equal(formatClock(t, BRT, { tenths: true }), '14:05:30,9');
    assert.equal(formatClock(Date.UTC(2026, 11, 5, 2, 0, 0), BRT), '23:00:00', 'wraps before midnight');
    assert.equal(formatClock(Date.UTC(2026, 11, 5, 0, 0, 0), 0), '00:00:00');
    assert.equal(formatClock(NaN, BRT), DASH);
    assert.equal(formatClock(t, NaN), '17:05:30', 'invalid offset = UTC');
  });

  test('formatElapsed: mm:ss below one hour, h:mm:ss above', () => {
    const cases = [[0, '00:00'], [65000, '01:05'], [3599999, '59:59'], [3600000, '1:00:00'],
      [3725000, '1:02:05'], [36000000, '10:00:00'], [-5000, '-00:05'], [-400, '00:00'], [999.9999999, '00:01']];
    for (const [ms, want] of cases) assert.equal(formatElapsed(ms), want, `formatElapsed(${ms})`);
    assert.equal(formatElapsed(65300, { tenths: true }), '01:05,3');
    assert.equal(formatElapsed(-300, { tenths: true }), '-00:00,3');
    assert.equal(formatElapsed(NaN), DASH);
  });

  test('formatTimeTick picks the precision from the step', () => {
    const half = Date.UTC(2026, 11, 5, 17, 5, 30, 500);
    const whole = Date.UTC(2026, 11, 5, 17, 5, 30);
    assert.equal(formatTimeTick(half, 500, { tzOffsetMs: BRT }), '14:05:30,5');
    assert.equal(formatTimeTick(whole, 15000, { tzOffsetMs: BRT }), '14:05:30');
    assert.equal(formatTimeTick(whole, 300000, { tzOffsetMs: BRT }), '14:05');
    assert.equal(formatTimeTick(5000 + 10000, 10000, { mode: 'elapsed', origin: 5000 }), '00:10');
    assert.equal(formatTimeTick(5000 + 200, 200, { mode: 'elapsed', origin: 5000 }), '00:00,2');
    assert.equal(formatTimeTick(whole, 1000, null), '17:05:30');
  });

  test('formatCursorTime adds tenths only when zoomed in', () => {
    const half = Date.UTC(2026, 11, 5, 17, 5, 30, 500);
    assert.equal(formatCursorTime(half, { tzOffsetMs: BRT, msPerPx: 10 }), '14:05:30,5');
    assert.equal(formatCursorTime(half, { tzOffsetMs: BRT, msPerPx: 200 }), '14:05:30');
    assert.equal(formatCursorTime(1000 + 3725000, { mode: 'elapsed', origin: 1000, msPerPx: 1000 }), '1:02:05');
  });

  test('localTzOffsetMs matches Date and never fails', () => {
    const at = Date.UTC(2026, 6, 1);
    assert.equal(localTzOffsetMs(at), -new Date(at).getTimezoneOffset() * 60000 || 0);
    assert.ok(Number.isFinite(localTzOffsetMs(NaN)));
    assert.ok(Number.isFinite(localTzOffsetMs()));
  });
});

describe('zoom and pan', () => {
  test('clampSpan', () => {
    assert.equal(clampSpan(500, { minSpan: 1000 }), 1000);
    assert.equal(clampSpan(5e6, { b0: 0, b1: 1e6 }), 1e6);
    assert.equal(clampSpan(NaN, { minSpan: 2000 }), 2000);
    assert.equal(clampSpan(5, { minSpan: 1000, b0: 0, b1: 100 }), 1000, 'minSpan wins over a tiny extent');
    assert.equal(clampSpan(5000, { maxSpan: 3000 }), 3000);
    assert.equal(clampSpan(50), 50);
  });

  test('clampView keeps valid views and shifts others inside the extent', () => {
    const L = { b0: 0, b1: 1000 };
    assert.deepEqual(clampView(100, 200, L), [100, 200]);
    assert.deepEqual(clampView(-50, 50, L), [0, 100]);
    assert.deepEqual(clampView(950, 1050, L), [900, 1000]);
    assert.deepEqual(clampView(0, 2000, L), [0, 1000]);
    assert.deepEqual(clampView(0, 10, { minSpan: 1000, b0: 500, b1: 500 }), [0, 1000], 'single point: centred');
    assert.deepEqual(clampView(NaN, NaN, { minSpan: 100, b0: 0, b1: 1000 }), [450, 550]);
    const out = [0, 0];
    assert.equal(clampView(1, 2, {}, out), out);
  });

  test('zoomView keeps the anchor fixed on screen', () => {
    const v = zoomView(0, 1000, 250, 0.5, {});
    assert.deepEqual(v, [125, 625]);
    near((250 - v[0]) / (v[1] - v[0]), 0.25);
    assert.deepEqual(zoomView(0, 1000, 500, 4, { b0: 0, b1: 2000 }), [0, 2000], 'zoom out stops at the extent');
    assert.deepEqual(zoomView(0, 1000, 500, 0.001, { minSpan: 100 }), [450, 550], 'zoom in stops at minSpan');
    assert.deepEqual(zoomView(0, 1000, 500, NaN, {}), [0, 1000]);
    assert.deepEqual(zoomView(0, 1000, NaN, 0.5, {}), [250, 750], 'NaN anchor = centre');
    assert.deepEqual(zoomView(0, 1000, 5000, 0.5, {}), [500, 1000], 'anchor clamped into the view');
  });

  test('panView shifts and stops at the extent', () => {
    const L = { b0: 0, b1: 1000 };
    assert.deepEqual(panView(100, 200, 50, L), [150, 250]);
    assert.deepEqual(panView(100, 200, 5000, L), [900, 1000]);
    assert.deepEqual(panView(100, 200, -5000, L), [0, 100]);
    assert.deepEqual(panView(100, 200, NaN, L), [100, 200]);
  });

  test('pinchView zooms around the finger midpoint and pans with it', () => {
    assert.deepEqual(pinchView(0, 1000, 450, 550, 400, 600, 0, 1000, {}), [250, 750], 'spread = zoom in');
    assert.deepEqual(pinchView(0, 1000, 450, 550, 600, 400, 0, 1000, {}), [250, 750], 'crossed fingers');
    assert.deepEqual(pinchView(0, 1000, 400, 600, 300, 500, 0, 1000, {}), [100, 1100], 'same distance = pan');
    assert.deepEqual(pinchView(0, 1000, 450, 550, 400, 600, 0, 1000, { b0: 0, b1: 1000, minSpan: 600 }), [200, 800]);
    const close = pinchView(0, 1000, 500, 500.5, 300, 300.2, 0, 1000, {});
    near(close[1] - close[0], 1000, 1e-9, 'fingers together only pan');
    near(close[0], 200.15, 1e-9);
    assert.deepEqual(pinchView(0, 1000, NaN, 550, 400, 600, 0, 1000, {}), [0, 1000]);
    assert.deepEqual(pinchView(0, 1000, 450, 550, 400, 600, 0, 0, {}), [0, 1000], 'zero width');
  });

  test('wheelZoomFactor', () => {
    const f = wheelZoomFactor(100);
    assert.ok(f > 1);
    near(f * wheelZoomFactor(-100), 1, 1e-12);
    assert.equal(wheelZoomFactor(0), 1);
    assert.equal(wheelZoomFactor(NaN), 1);
    assert.equal(wheelZoomFactor(3, 1), wheelZoomFactor(48), 'lines → 16 px');
    assert.equal(wheelZoomFactor(1, 2, 500), wheelZoomFactor(400), 'pages, capped');
    assert.equal(wheelZoomFactor(10000), wheelZoomFactor(400));
    assert.equal(wheelZoomFactor(-10000), wheelZoomFactor(-400));
  });
});

describe('resolveView', () => {
  test('live follows the newest sample, ignoring the zoom', () => {
    assert.deepEqual(resolveView({ live: true, windowMs: 60000, lastT: 1e6, zoom: [1, 2], extent: [0, 1e6], now: 5 }), [940000, 1e6]);
    assert.deepEqual(resolveView({ live: true, windowMs: 60000, lastT: -Infinity, zoom: null, extent: null, now: 5e5 }), [440000, 5e5]);
  });

  test('not live: zoom, then extent (widened to minSpan), then the window ending now', () => {
    const base = { live: false, windowMs: 30000, lastT: 5000, zoom: null, extent: null, now: 1e5 };
    assert.deepEqual(resolveView({ ...base, zoom: [100, 200] }), [100, 200]);
    assert.deepEqual(resolveView({ ...base, zoom: [200, 100], extent: [1000, 5000] }), [1000, 5000]);
    assert.deepEqual(resolveView({ ...base, extent: [1000, 1100], minSpan: 1000 }), [550, 1550]);
    assert.deepEqual(resolveView({ ...base, extent: [1000, 1000] }), [500, 1500]);
    assert.deepEqual(resolveView(base), [70000, 1e5]);
    assert.deepEqual(resolveView({ ...base, windowMs: -1 }), [40000, 1e5]);
    const out = [0, 0];
    assert.equal(resolveView(base, out), out);
  });
});

describe('searching and scanning', () => {
  const arr = [1, 2, 2, 2, 5];

  test('lowerBound / upperBound (arrays and typed arrays, sub-ranges)', () => {
    for (const a of [arr, Float64Array.from(arr)]) {
      assert.equal(lowerBound(a, 2), 1);
      assert.equal(upperBound(a, 2), 4);
      assert.equal(lowerBound(a, 0), 0);
      assert.equal(lowerBound(a, 6), 5);
      assert.equal(upperBound(a, 5), 5);
      assert.equal(upperBound(a, 0), 0);
      assert.equal(lowerBound(a, 2, 2, 4), 2);
      assert.equal(upperBound(a, 2, 0, 3), 3);
    }
  });

  test('nearestIndex', () => {
    const a = [0, 10, 20];
    assert.equal(nearestIndex(a, 4), 0);
    assert.equal(nearestIndex(a, 6), 1);
    assert.equal(nearestIndex(a, 5), 0, 'tie → earlier');
    assert.equal(nearestIndex(a, -100), 0);
    assert.equal(nearestIndex(a, 100), 2);
    assert.equal(nearestIndex(a, 5, 1, 1), -1, 'empty range');
    assert.equal(nearestIndex(a, NaN), -1);
    assert.equal(nearestIndex([0, 10, 20, 30], 1, 2, 4), 2, 'sub-range');
  });

  test('finiteMinMax skips gaps and infinities', () => {
    const out = new Float64Array(2);
    assert.equal(finiteMinMax([3, NaN, -1, 7, NaN], 0, 5, out), 3);
    assert.deepEqual([...out], [-1, 7]);
    assert.equal(finiteMinMax([Infinity, 2, -Infinity], 0, 3, out), 1);
    assert.deepEqual([...out], [2, 2]);
    assert.equal(finiteMinMax([1, 2], 1, 1, out), 0);
    assert.deepEqual([...out], [Infinity, -Infinity]);
    assert.equal(finiteMinMax([3, NaN, -1, 7, NaN], 2, 4, out), 2);
  });

  test('lastFiniteIndex', () => {
    assert.equal(lastFiniteIndex([1, 2, NaN], 0, 3), 1);
    assert.equal(lastFiniteIndex([NaN, NaN], 0, 2), -1);
    assert.equal(lastFiniteIndex([1, 2, 3], 0, 2), 1);
    assert.equal(lastFiniteIndex([1, Infinity], 0, 2), 0);
  });
});

describe('decimateMinMax (M4)', () => {
  test('keeps first, min, max and last of each column in time order', () => {
    const ts = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const vs = [0, 5, -3, 2, 2, 9, 1, 1, 1, 4];
    const oT = new Float64Array(10);
    const oV = new Float64Array(10);
    const n = decimateMinMax(ts, vs, 0, 10, 0, 10, 2, oT, oV);
    assert.equal(n, 7);
    assert.deepEqual([...oT.slice(0, n)], [0, 1, 2, 4, 5, 6, 9]);
    assert.deepEqual([...oV.slice(0, n)], [0, 5, -3, 2, 9, 1, 4]);
  });

  test('gaps survive as single NaN markers', () => {
    const ts = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const vs = [1, 2, NaN, NaN, 3, 4, NaN, 5, 6, 7];
    const oT = [];
    const oV = [];
    const n = decimateMinMax(ts, vs, 0, 10, 0, 10, 1, oT, oV);
    assert.equal(n, 8);
    assert.deepEqual(oT.slice(0, n), [0, 1, 2, 4, 5, 6, 7, 9]);
    assert.deepEqual(oV.slice(0, n).map((v) => (Number.isNaN(v) ? 'gap' : v)), [1, 2, 'gap', 3, 4, 'gap', 5, 7]);
  });

  test('points outside [tA, tB] pass through; degenerate input is copied', () => {
    const oT = [];
    const oV = [];
    const n = decimateMinMax([-5, 0, 1, 2, 3, 15], [10, 1, 2, 3, 4, 20], 0, 6, 0, 10, 1, oT, oV);
    assert.deepEqual(oT.slice(0, n), [-5, 0, 3, 15]);
    assert.deepEqual(oV.slice(0, n), [10, 1, 4, 20]);
    assert.equal(decimateMinMax([1, 2, 3], [4, 5, 6], 0, 3, 5, 5, 10, oT, oV), 3, 'tA = tB');
    assert.equal(decimateMinMax([1, 2, 3], [4, 5, 6], 0, 3, 0, 10, 0, oT, oV), 3, 'no buckets');
    assert.equal(decimateMinMax([1, 2, 3], [4, 5, 6], 2, 2, 0, 10, 5, oT, oV), 0, 'empty range');
  });

  test('property: per-column extremes, endpoints and gaps are preserved; output ≤ input', () => {
    const r = rng(2026);
    const N = 20000;
    const ts = new Float64Array(N);
    const vs = new Float64Array(N);
    let v = 0;
    let gapRuns = 0;
    for (let i = 0; i < N; i++) {
      ts[i] = i * 10 + (r() < 0.1 ? 0 : 3); // irregular but sorted
      if (i > 0 && i < N - 1 && r() < 0.004) {
        const len = 1 + Math.floor(r() * 3);
        for (let j = 0; j < len && i < N - 1; j++, i++) {
          ts[i] = i * 10;
          vs[i] = NaN;
        }
        gapRuns++;
        i--;
        continue;
      }
      v += (r() - 0.5) * 10;
      vs[i] = v;
    }
    const cols = 300;
    const tA = ts[0];
    const tB = ts[N - 1];
    const oT = new Float64Array(N);
    const oV = new Float64Array(N);
    const n = decimateMinMax(ts, vs, 0, N, tA, tB, cols, oT, oV);
    assert.ok(n <= N);
    // each gap can close one column aggregate early (≤ 4 more points) plus its marker
    assert.ok(n <= 4 * cols + 5 * gapRuns, `n ${n}`);
    for (let i = 1; i < n; i++) assert.ok(oT[i] >= oT[i - 1], 'time order');
    assert.equal(oT[0], ts[0]);
    assert.equal(oV[0], vs[0]);
    assert.equal(oT[n - 1], ts[N - 1]);
    let markers = 0;
    for (let i = 0; i < n; i++) if (Number.isNaN(oV[i])) markers++;
    assert.equal(markers, gapRuns, 'one marker per gap run');
    const k = cols / (tB - tA);
    const col = (t) => Math.min(cols - 1, Math.floor((t - tA) * k));
    const inMin = new Array(cols).fill(Infinity);
    const inMax = new Array(cols).fill(-Infinity);
    const outMin = new Array(cols).fill(Infinity);
    const outMax = new Array(cols).fill(-Infinity);
    for (let i = 0; i < N; i++) {
      if (Number.isNaN(vs[i])) continue;
      const c = col(ts[i]);
      inMin[c] = Math.min(inMin[c], vs[i]);
      inMax[c] = Math.max(inMax[c], vs[i]);
    }
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(oV[i])) continue;
      const c = col(oT[i]);
      outMin[c] = Math.min(outMin[c], oV[i]);
      outMax[c] = Math.max(outMax[c], oV[i]);
    }
    assert.deepEqual(outMin, inMin);
    assert.deepEqual(outMax, inMax);
  });
});

describe('SeriesBuffer', () => {
  test('appends in order and reports its bounds', () => {
    const b = new SeriesBuffer(4);
    assert.equal(b.length, 0);
    assert.ok(Number.isNaN(b.firstT) && Number.isNaN(b.lastT));
    for (let i = 0; i < 10; i++) assert.equal(b.push(i * 100, i), true);
    assert.equal(b.length, 10);
    assert.equal(b.firstT, 0);
    assert.equal(b.lastT, 900);
    assert.deepEqual(b.toArray().slice(0, 3), [[0, 0], [100, 1], [200, 2]]);
  });

  test('non-finite values become gaps; invalid times are rejected', () => {
    const b = new SeriesBuffer();
    [null, undefined, NaN, Infinity, '7'].forEach((v, i) => b.push(i, v));
    assert.deepEqual(b.toArray(), [[0, null], [1, null], [2, null], [3, null], [4, null]]);
    for (const t of [NaN, Infinity, '5', null, undefined]) assert.equal(b.push(t, 1), false);
    assert.equal(b.length, 5);
  });

  test('late samples are inserted in time order (stable for equal times)', () => {
    const b = new SeriesBuffer();
    b.push(1, 10);
    b.push(3, 30);
    b.push(2, 20);
    assert.deepEqual(b.toArray(), [[1, 10], [2, 20], [3, 30]]);
    b.push(1, 11);
    b.push(3, 31);
    assert.deepEqual(b.toArray(), [[1, 10], [1, 11], [2, 20], [3, 30], [3, 31]]);
  });

  test('grows past its initial capacity', () => {
    const b = new SeriesBuffer(4);
    const ref = [];
    for (let i = 0; i < 1000; i++) {
      b.push(i, i * 2);
      ref.push([i, i * 2]);
    }
    assert.deepEqual(b.toArray(), ref);
  });

  test('trimBefore keeps one point before the cut for line continuity', () => {
    const make = () => {
      const b = new SeriesBuffer();
      for (let i = 0; i < 10; i++) b.push(i, i);
      return b;
    };
    let b = make();
    assert.equal(b.trimBefore(5), 4);
    assert.equal(b.firstT, 4);
    assert.equal(b.length, 6);
    b = make();
    b.trimBefore(5, 0);
    assert.equal(b.firstT, 5);
    b = make();
    b.trimBefore(100);
    assert.deepEqual(b.toArray(), [[9, 9]]);
    b = make();
    b.trimBefore(100, 0);
    assert.equal(b.length, 0);
    b = make();
    assert.equal(b.trimBefore(NaN), 0);
    assert.equal(b.trimBefore(-5), 0);
    assert.equal(b.length, 10);
  });

  test('live usage (push + trim) stays correct with bounded memory', () => {
    const b = new SeriesBuffer(8);
    const ref = [];
    const r = rng(3);
    for (let i = 0; i < 20000; i++) {
      const t = i * 10;
      const v = r() < 0.05 ? null : Math.round(r() * 1000);
      b.push(t, v);
      ref.push([t, v]);
      const cut = t - 2000;
      b.trimBefore(cut);
      let j = 0;
      while (j < ref.length && ref[j][0] < cut) j++;
      if (j - 1 > 0) ref.splice(0, j - 1);
    }
    assert.deepEqual(b.toArray(), ref);
    assert.ok(b.ts.length <= 1024, `capacity ${b.ts.length}`);
  });

  test('setPoints accepts pairs, objects, frames, typed arrays and iterables', () => {
    const b = new SeriesBuffer();
    assert.equal(b.setPoints([[3, 1], [1, null], [2, 5]]), 3);
    assert.deepEqual(b.toArray(), [[1, null], [2, 5], [3, 1]]);
    b.setPoints([{ t: 1, v: 2 }, { t: 2, v: null }]);
    assert.deepEqual(b.toArray(), [[1, 2], [2, null]]);
    b.setPoints([[0, 10, 20], [1, 11, 21]], 2);
    assert.deepEqual(b.toArray(), [[0, 20], [1, 21]]);
    b.setPoints([[0, 10, 20]], -1);
    assert.deepEqual(b.toArray(), [[0, 10]], 'invalid valueIndex → 1');
    b.setPoints([Float64Array.of(1, 5)]);
    assert.deepEqual(b.toArray(), [[1, 5]]);
    b.setPoints(new Set([[1, 2], [2, 3]]));
    assert.deepEqual(b.toArray(), [[1, 2], [2, 3]]);
    b.setPoints((function* gen() { yield [5, 1]; yield [4, 2]; })());
    assert.deepEqual(b.toArray(), [[4, 2], [5, 1]]);
  });

  test('setPoints drops invalid entries, sorts stably and replaces old content', () => {
    const b = new SeriesBuffer();
    b.push(100, 1);
    b.setPoints([[NaN, 1], [null, 2], ['3', 3], [4, 4], null, 5, undefined, [Infinity, 6]]);
    assert.deepEqual(b.toArray(), [[4, 4]]);
    b.setPoints([[2, 1], [1, 9], [2, 2], [2, 3]]);
    assert.deepEqual(b.toArray(), [[1, 9], [2, 1], [2, 2], [2, 3]]);
    for (const bad of [null, undefined, 42, 'abc']) {
      assert.equal(b.setPoints(bad), bad === 'abc' ? 0 : 0);
      assert.equal(b.length, 0);
    }
    const big = Array.from({ length: 50000 }, (_, i) => [i, i % 7]);
    assert.equal(b.setPoints(big), 50000);
    assert.equal(b.lastT, 49999);
    b.clear();
    assert.equal(b.length, 0);
  });
});

describe('describeChart', () => {
  test('pt-BR summary with current value and range', () => {
    assert.equal(
      describeChart({
        live: true,
        series: [
          { label: 'Rotação', unit: 'rpm', decimals: 0, value: 2350, min: 800, max: 3900 },
          { label: 'Velocidade', unit: 'km/h', decimals: 0, value: null, min: null, max: null },
        ],
      }),
      'Gráfico ao vivo com 2 séries. Rotação: 2.350 rpm (mínimo 800, máximo 3.900); Velocidade: sem dados.',
    );
    assert.equal(
      describeChart({ series: [{ label: 'Tensão', unit: 'V', decimals: 1, value: 13.84, min: 12.1, max: 14.2 }] }),
      'Gráfico com 1 série. Tensão: 13,8 V (mínimo 12,1, máximo 14,2).',
    );
  });

  test('empty charts, missing values and bad entries', () => {
    assert.equal(describeChart({}), 'Gráfico sem séries.');
    assert.equal(describeChart(null), 'Gráfico sem séries.');
    assert.equal(describeChart({ live: true, series: [] }), 'Gráfico ao vivo sem séries.');
    assert.equal(describeChart({ series: [{ label: 'X', value: null, min: 1, max: 2 }] }),
      'Gráfico com 1 série. X: sem valor atual (mínimo 1,0, máximo 2,0).');
    assert.equal(describeChart({ series: [null, { value: 1, decimals: 0 }] }), 'Gráfico com 1 série. Série: 1.');
  });
});
