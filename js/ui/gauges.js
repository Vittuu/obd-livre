// Dashboard widgets: SVG arc gauge and value tile with sparkline.
import { el, svgEl, fmtNum } from './dom.js';

/**
 * 270° arc gauge.
 * @param {{ label: string, unit: string, min?: number, max?: number, decimals?: number,
 *           redFrom?: number|null, ticks?: number, tickFormat?: (v:number)=>string, caption?: string }} o
 */
export function createGauge(o) {
  const { label, unit, min = 0, decimals = 0, redFrom = null, ticks = 7, tickFormat, caption = '' } = o;
  let max = o.max ?? 100;
  const cx = 100, cy = 100, r = 84, a0 = 135, a1 = 405;
  const clampV = (v) => Math.min(max, Math.max(min, v));
  const ang = (v) => a0 + ((clampV(v) - min) / (max - min || 1)) * (a1 - a0);
  const pt = (a, rr) => [cx + rr * Math.cos((a * Math.PI) / 180), cy + rr * Math.sin((a * Math.PI) / 180)];
  const arc = (from, to, rr = r) => {
    const [x0, y0] = pt(from, rr);
    const [x1, y1] = pt(to, rr);
    const large = to - from > 180 ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rr} ${rr} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };

  const svg = svgEl('svg', { viewBox: '0 0 200 178', class: 'gauge-svg', role: 'img', 'aria-label': `${label} (${unit})` });
  const track = svgEl('path', { d: arc(a0, a1), class: 'gauge-track' });
  const red = svgEl('path', { d: '', class: 'gauge-red' });
  const ticksG = svgEl('g', { class: 'gauge-ticks' });
  const valueArc = svgEl('path', { d: '', class: 'gauge-value' });
  const needle = svgEl('circle', { r: 5, class: 'gauge-dot', cx: -100, cy: -100 });
  const num = svgEl('text', { x: 100, y: 106, class: 'gauge-num', 'text-anchor': 'middle' }, '—');
  const unitT = svgEl('text', { x: 100, y: 130, class: 'gauge-unit', 'text-anchor': 'middle' }, caption || unit);
  const labelT = svgEl('text', { x: 100, y: 172, class: 'gauge-label', 'text-anchor': 'middle' }, label);
  svg.append(track, red, ticksG, valueArc, needle, num, unitT, labelT);

  function drawScale() {
    red.setAttribute('d', redFrom != null && redFrom < max ? arc(ang(redFrom), a1) : '');
    while (ticksG.firstChild) ticksG.firstChild.remove();
    for (let i = 0; i <= ticks; i++) {
      const v = min + ((max - min) * i) / ticks;
      const a = ang(v);
      const [x0, y0] = pt(a, r - 13);
      const [x1, y1] = pt(a, r - 5);
      ticksG.append(svgEl('line', { x1: x0.toFixed(1), y1: y0.toFixed(1), x2: x1.toFixed(1), y2: y1.toFixed(1), class: 'gauge-tick' }));
      const [lx, ly] = pt(a, r - 25);
      ticksG.append(svgEl('text', { x: lx.toFixed(1), y: (ly + 4).toFixed(1), class: 'gauge-tick-label', 'text-anchor': 'middle' },
        tickFormat ? tickFormat(v) : fmtNum(v, 0)));
    }
  }
  drawScale();

  const element = el('div', { class: 'gauge' }, svg);
  return {
    element,
    set(v) {
      if (v == null || typeof v !== 'number' || !Number.isFinite(v)) {
        num.textContent = '—';
        valueArc.setAttribute('d', '');
        needle.setAttribute('cx', -100);
        element.classList.add('stale');
        return;
      }
      element.classList.remove('stale');
      num.textContent = fmtNum(v, decimals);
      const a = ang(v);
      valueArc.setAttribute('d', a > a0 + 0.4 ? arc(a0, a) : '');
      const [nx, ny] = pt(a, r);
      needle.setAttribute('cx', nx.toFixed(1));
      needle.setAttribute('cy', ny.toFixed(1));
      element.classList.toggle('in-red', redFrom != null && v >= redFrom);
    },
    setMax(newMax) {
      if (!(newMax > min) || newMax === max) return;
      max = newMax;
      drawScale();
    },
  };
}

/**
 * Value tile with label, big value, unit, sparkline and min/max.
 * @param {{ label: string, title?: string, unit: string, decimals?: number, color?: string }} o
 */
export function createTile(o) {
  const valueEl = el('span', { class: 'tile-value' }, '—');
  const unitEl = el('span', { class: 'tile-unit', text: o.unit || '' });
  const canvas = el('canvas', { class: 'tile-spark', 'aria-hidden': 'true' });
  const minmax = el('div', { class: 'tile-minmax' });
  const labelEl = el('div', { class: 'tile-label', text: o.label });
  const element = el('div', { class: 'tile stale', title: o.title || o.label }, labelEl, el('div', { class: 'tile-main' }, valueEl, unitEl), canvas, minmax);
  if (o.color) element.style.setProperty('--tile-color', o.color);
  let min = Infinity;
  let max = -Infinity;
  return {
    element,
    set(value, text, { track = true } = {}) {
      valueEl.textContent = text ?? fmtNum(value, o.decimals ?? 1);
      const ok = value != null && typeof value === 'number' && Number.isFinite(value);
      element.classList.toggle('stale', !ok);
      if (ok && track) {
        if (value < min) min = value;
        if (value > max) max = value;
        minmax.textContent = `mín ${fmtNum(min, o.decimals ?? 1)} · máx ${fmtNum(max, o.decimals ?? 1)}`;
      }
    },
    setLabel(text) { labelEl.textContent = text; },
    setUnit(text) { unitEl.textContent = text; },
    spark(points) { drawSpark(canvas, points, o.color || '#22d3ee'); },
    resetMinMax() { min = Infinity; max = -Infinity; minmax.textContent = ''; },
  };
}

/** Draw a tiny line chart of [t, v] points on a canvas. */
export function drawSpark(canvas, points, color) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const W = Math.round(w * dpr);
  const H = Math.round(h * dpr);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  const pts = points.filter((p) => p[1] != null && Number.isFinite(p[1]));
  if (pts.length < 2) return;
  const t0 = pts[0][0];
  const t1 = pts[pts.length - 1][0];
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
  if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
  const pad = 2 * dpr;
  const x = (t) => ((t - t0) / (t1 - t0 || 1)) * (W - 2 * pad) + pad;
  const y = (v) => H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad);
  ctx.beginPath();
  // Down-sample to at most ~2 points per pixel column.
  const step = Math.max(1, Math.floor(pts.length / (W / 1.5)));
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i];
    if (i === 0) ctx.moveTo(x(p[0]), y(p[1])); else ctx.lineTo(x(p[0]), y(p[1]));
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(x(last[0]), y(last[1]));
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 * dpr;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.lineTo(x(last[0]), H);
  ctx.lineTo(x(pts[0][0]), H);
  ctx.closePath();
  ctx.globalAlpha = 0.12;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = 1;
}
