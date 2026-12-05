/**
 * @file TimeChart — stacked-lane time-series chart on <canvas> (browser only).
 *
 * One lane per series: title top-left, current (or crosshair) value top-right
 * in the series colour, own auto-scaled y axis with min/max labels at the right
 * edge, thin lines with gaps for null samples. A shared time axis sits at the
 * bottom (clock `HH:mm:ss` or elapsed `mm:ss` / `h:mm:ss`).
 *
 * Rendering: devicePixelRatio-exact canvas size (device-pixel-content-box when
 * available) with crisp 1-device-pixel grid lines; rAF-throttled (≈30 fps cap
 * while live); skipped while the chart is hidden (zero size, scrolled away or
 * background tab); lanes with more than 2 points per pixel are M4 min/max
 * decimated per render; the crosshair lives on an overlay canvas so moving it
 * never redraws the lines. Hot loops do not allocate.
 *
 * Interaction
 * - Mouse: hover crosshair. When not live: wheel zooms around the pointer
 *   (horizontal wheel / Shift+wheel pans), drag pans, double-click resets.
 * - Touch (never blocks vertical page scrolling: `touch-action: pan-y`, so the
 *   browser keeps vertical drags and cancels ours): live → touch-hold or a
 *   horizontal drag shows the crosshair until the finger lifts. Not live →
 *   one-finger horizontal drag pans, pinch zooms, hold-then-drag scrubs, tap
 *   pins the crosshair (tap outside hides it), double-tap resets the zoom.
 * - Keyboard (the canvas is focusable): ←/→ move the crosshair (Shift = 10×),
 *   + / − zoom, 0 resets, Esc hides the crosshair.
 *
 * Colours come from the series; grid/text/background from the CSS custom
 * properties `--chart-grid`, `--chart-text`, `--chart-bg` on the container
 * (dark defaults; a transparent `--chart-bg` is supported). No dependencies;
 * all math is in ./chart-math.js.
 * @module chart
 */

import {
  DASH,
  SeriesBuffer,
  axisLabelDecimals,
  clamp,
  clampView,
  crisp,
  decimateMinMax,
  describeChart,
  finiteMinMax,
  formatCursorTime,
  formatNumber,
  formatTimeTick,
  formatValueUnit,
  keepAxis,
  lastFiniteIndex,
  localTzOffsetMs,
  lowerBound,
  nearestIndex,
  panView,
  pinchView,
  resolveView,
  timeAtX,
  timeTicks,
  upperBound,
  valueAxis,
  wheelZoomFactor,
  zoomView,
} from './chart-math.js';

/**
 * @typedef {Object} SeriesDef
 * @property {string|number} key    unique id used by push() / setData()
 * @property {string} [label]       lane title in pt-BR, e.g. 'Rotação' (defaults to the key)
 * @property {string} [unit]        e.g. 'rpm' → title 'Rotação (rpm)', values '2.350 rpm'
 * @property {string} [color]       CSS colour of the line and values (palette default)
 * @property {number} [decimals=1]  decimals of the values shown (0..6)
 * @property {number} [min]         auto-scaling never goes below this (unless data does)
 * @property {number} [max]         auto-scaling never goes above this (unless data does)
 * @property {boolean} [fixed]      with `min` and `max`: the axis is exactly [min, max]
 * @property {boolean} [fill]       faint fill under the line (overrides the chart option)
 */

/**
 * @callback CursorCallback
 * @param {number|null} t time under the crosshair, or null when it is hidden
 * @param {Map<string|number, number|null>|null} values nearest value per series
 *   key (null where there is none), or null when the crosshair is hidden
 * @returns {void}
 */

/**
 * @typedef {Object} TimeChartOptions
 * @property {SeriesDef[]} [series]
 * @property {boolean} [live=false]     follow the newest sample with a window of `windowMs`
 * @property {number} [windowMs=60000]  live window (1 s … 7 days)
 * @property {number} [laneHeight=84]   CSS px per lane (48 … 400)
 * @property {'clock'|'elapsed'} [timeMode='clock'] time labels: wall clock or time since the first sample
 * @property {CursorCallback} [onCursor] crosshair moved / hidden
 * @property {boolean} [fill=false]     faint fill under every line
 * @property {number} [maxGapMs]        also break lines across time gaps longer than this (default: never)
 * @property {number} [minSpanMs=1000]  smallest zoom span
 */

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const FONT_TITLE = '600 11px ' + FONT;
const FONT_VALUE = '700 12.5px ' + FONT;
const FONT_SMALL = '500 10px ' + FONT;
const FONT_AXIS = '500 10.5px ' + FONT;
const FONT_CURSOR = '600 10.5px ' + FONT;

/** Line colours for series without one (readable on dark backgrounds). */
const PALETTE = ['#22d3ee', '#a3e635', '#fbbf24', '#f472b6', '#60a5fa', '#34d399', '#fb923c', '#c084fc'];
const DEFAULT_THEME = Object.freeze({ bg: '#0b1220', grid: 'rgba(148, 165, 194, 0.14)', text: '#94a5c2' });

const HEADER_H = 18;       // title/value row at the top of each lane (CSS px)
const LANE_PAD_B = 3;      // gap between the plot and the lane separator
const PLOT_INSET = 3;      // keeps the 1.5 px strokes off the plot edges
const AXIS_H = 22;         // shared time axis
const PAD_X = 8;           // text inset from the left/right edges
const LABEL_SPACING = 84;  // minimum px per time label
const LINE_W = 1.5;
const MAX_CANVAS_PX = 16384;
const LIVE_FRAME_MS = 32;  // ≈30 fps cap while live (battery)
const HOLD_MS = 280;       // touch-hold before the crosshair appears
const TAP_SLOP = 8;        // px a finger may move and still be a tap/hold
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 32;
const SNAP_PX = 16;        // crosshair shows a value up to this far outside the data
const ARIA_MS = 2000;      // aria-label refresh period while live
const MIN_WINDOW_MS = 1000;
const MAX_WINDOW_MS = 7 * 86400000;

const fin = Number.isFinite;
const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const dprNow = () => (typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1);
const raf = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16));
const caf = (id) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id));

/** True for 'transparent', zero-alpha rgba()/hsla()/'/ 0' colours and empty values. */
function isTransparent(color) {
  const c = String(color || '').replace(/\s+/g, '').toLowerCase();
  return !c || c === 'transparent' || c === '#0000' || c === '#00000000'
    || /,0(\.0*)?\)$/.test(c) || /\/0(\.0*)?%?\)$/.test(c);
}

function sanitizeWindow(ms, fallback) {
  return fin(ms) && ms > 0 ? clamp(ms, MIN_WINDOW_MS, MAX_WINDOW_MS) : fallback;
}

/** Rethrows asynchronously so a failing callback never breaks rendering. */
function reportLater(err) {
  setTimeout(() => { throw err; }, 0);
}

/**
 * Internal lane = normalised SeriesDef + data buffer + render cache.
 * @param {SeriesDef} def
 * @param {number} index
 * @param {SeriesBuffer} buf
 */
function makeLane(def, index, buf) {
  const key = def.key;
  const label = def.label != null && String(def.label).trim() ? String(def.label) : String(key);
  const unit = def.unit != null ? String(def.unit).trim() : '';
  const color = typeof def.color === 'string' && def.color.trim() ? def.color.trim() : PALETTE[index % PALETTE.length];
  return {
    key,
    label,
    unit,
    color,
    decimals: fin(def.decimals) ? clamp(Math.round(def.decimals), 0, 6) : 1,
    min: fin(def.min) ? def.min : undefined,
    max: fin(def.max) ? def.max : undefined,
    fixed: def.fixed === true,
    fill: typeof def.fill === 'boolean' ? def.fill : undefined,
    title: unit ? `${label} (${unit})` : label,
    buf,
    // render cache, written by _renderBase and read by the overlay
    axis: { min: 0, max: 1, step: 1, count: 2, decimals: 0 },
    axisOk: false,
    axisIntervals: 0,
    top: 0,
    plotTop: 0,
    plotBottom: 0,
    yTop: 0,
    yBottom: 0,
    ky: 0,
    vis0: 0,
    vis1: 0,
    visCount: 0,
    visMin: NaN,
    visMax: NaN,
    lastV: NaN,
    valueText: DASH,
    valueTextV: NaN,
    valueReserve: 0,
    titleFit: '',
    titleFitKey: -1,
    maxText: '',
    minText: '',
  };
}

/**
 * Stacked-lane time-series chart. See the module documentation for behaviour.
 *
 * @example
 * const chart = new TimeChart(host, {
 *   series: [{ key: 'rpm', label: 'Rotação', unit: 'rpm', color: '#22d3ee', decimals: 0 }],
 *   live: true, windowMs: 60000,
 * });
 * chart.push('rpm', Date.now(), 2350);
 */
export class TimeChart {
  /**
   * Creates the chart and appends its root element to `container`.
   * @param {HTMLElement|null} container parent element (null: append `chart.element` yourself)
   * @param {TimeChartOptions} [options]
   * @throws {Error} outside a browser (no DOM)
   */
  constructor(container, options = {}) {
    if (typeof document === 'undefined') throw new Error('O gráfico precisa de um navegador (DOM indisponível).');
    const o = options && typeof options === 'object' ? options : {};
    this._live = !!o.live;
    this._windowMs = sanitizeWindow(o.windowMs, 60000);
    this._laneH = fin(o.laneHeight) ? clamp(Math.round(o.laneHeight), 48, 400) : 84;
    this._timeMode = o.timeMode === 'elapsed' ? 'elapsed' : 'clock';
    this._onCursor = typeof o.onCursor === 'function' ? o.onCursor : null;
    this._fill = o.fill === true;
    this._maxGapMs = fin(o.maxGapMs) && o.maxGapMs > 0 ? o.maxGapMs : Infinity;
    this._minSpan = fin(o.minSpanMs) && o.minSpanMs > 0 ? o.minSpanMs : 1000;

    this._lanes = [];
    this._byKey = new Map();
    this._lastT = -Infinity;
    this._originT = NaN;
    /** @type {null|number[]} user zoom (non-live view) */
    this._zoom = null;
    this._view = [0, 0];
    this._tmpView = [0, 0];
    this._extentBuf = [0, 0];
    this._limitsObj = { minSpan: this._minSpan, maxSpan: Infinity, b0: NaN, b1: NaN };
    this._ticks = [];
    this._tickOpts = { mode: this._timeMode, origin: 0, tzOffsetMs: 0 };
    this._mm = new Float64Array(2);
    this._scratchT = new Float64Array(1024);
    this._scratchV = new Float64Array(1024);
    this._dots = [];
    this._pt = { x: 0, y: 0 };
    this._theme = { bg: DEFAULT_THEME.bg, grid: DEFAULT_THEME.grid, text: DEFAULT_THEME.text, bgOpaque: true, backdrop: DEFAULT_THEME.bg };

    this._cssW = 0;
    this._cssH = 0;
    this._sx = 1;
    this._sy = 1;
    this._dpr = dprNow();
    this._devBox = false;
    this._inView = true;
    this._destroyed = false;
    this._raf = 0;
    this._dirtyBase = true;
    this._dirtyOverlay = true;
    this._overlayDrawn = false;
    this._lastBaseAt = -Infinity;
    this._ariaAt = -Infinity;
    this._ariaText = '';

    this._cursor = { active: false, x: 0, source: '', sticky: false };
    this._cursorReported = false;
    this._ptrs = new Map();
    this._gesture = 'none'; // 'none' | 'pending' | 'scrub' | 'pan' | 'pinch' | 'ignore'
    this._holdTimer = 0;
    this._pan = { x: 0, v0: 0, v1: 0 };
    this._pinch = null;
    this._lastTap = { t: -Infinity, x: 0, y: 0 };
    this._mouse = null;
    this._docListening = false;

    const root = document.createElement('div');
    root.className = 'time-chart';
    Object.assign(root.style, {
      position: 'relative', width: '100%', cursor: 'crosshair',
      userSelect: 'none', webkitUserSelect: 'none', webkitTapHighlightColor: 'transparent',
    });
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('tabindex', '0');
    canvas.setAttribute('aria-label', 'Gráfico');
    Object.assign(canvas.style, { display: 'block', width: '100%', height: AXIS_H + this._laneH + 'px' });
    const overlay = document.createElement('canvas');
    overlay.setAttribute('aria-hidden', 'true');
    Object.assign(overlay.style, {
      position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none',
    });
    root.append(canvas, overlay);
    this._root = root;
    this._canvas = canvas;
    this._overlay = overlay;
    this._ctx = canvas.getContext('2d');
    this._octx = overlay.getContext('2d');
    this._applyTouchAction();
    if (container && typeof container.appendChild === 'function') container.appendChild(root);

    this._bind();
    this._observe();
    this.setSeries(Array.isArray(o.series) ? o.series : []);
  }

  /** Root element (a `div.time-chart`) holding the canvases. @type {HTMLDivElement} */
  get element() { return this._root; }

  /** Whether the chart follows the newest sample. @type {boolean} */
  get live() { return this._live; }

  /** Live window length in ms. @type {number} */
  get windowMs() { return this._windowMs; }

  /** Time label mode. @type {'clock'|'elapsed'} */
  get timeMode() { return this._timeMode; }

  /** Currently visible time range `[t0, t1]` (a copy). @type {number[]} */
  get view() {
    const v = this._computeView();
    return [v[0], v[1]];
  }

  /**
   * Replaces the lane list (order = lane order). Data of keys that remain is
   * kept; new keys start empty; duplicate or missing keys are skipped.
   * @param {SeriesDef[]} series
   * @returns {void}
   */
  setSeries(series) {
    if (this._destroyed) return;
    const list = Array.isArray(series) ? series : [];
    const prev = this._byKey;
    const lanes = [];
    const byKey = new Map();
    for (const def of list) {
      if (!def || typeof def !== 'object') continue;
      const key = def.key;
      if (key === undefined || key === null || byKey.has(key)) continue;
      const old = prev.get(key);
      const lane = makeLane(def, lanes.length, old ? old.buf : new SeriesBuffer());
      lanes.push(lane);
      byKey.set(key, lane);
    }
    this._lanes = lanes;
    this._byKey = byKey;
    this._recomputeLastT();
    if (!lanes.some((l) => l.buf.length > 0)) this._originT = NaN;
    this._canvas.style.height = Math.max(1, lanes.length) * this._laneH + AXIS_H + 'px';
    this._ariaAt = -Infinity;
    this._invalidateBase();
  }

  /**
   * Appends one live sample. `v` null/undefined/NaN draws a gap. Unknown keys
   * and non-finite times are ignored. While live, points older than the window
   * (plus a margin of max(5 s, 25 %)) are dropped.
   * @param {string|number} key
   * @param {number} t time in ms (epoch ms for the clock mode)
   * @param {number|null} v
   * @returns {void}
   */
  push(key, t, v) {
    if (this._destroyed) return;
    const lane = this._byKey.get(key);
    if (!lane || !lane.buf.push(t, v)) return;
    if (t > this._lastT) this._lastT = t;
    if (!(this._originT <= t)) this._originT = t;
    if (this._live) lane.buf.trimBefore(this._lastT - this._windowMs - this._margin());
    this._invalidateBase();
  }

  /**
   * Replaces the data of one series. Points are `[t, v]` (or `{ t, v }`);
   * with `valueIndex` whole frames `[t, v0, v1, …]` can be passed without
   * copying. Invalid times are dropped; unsorted input is sorted.
   * @param {string|number} key
   * @param {Array<[number, number|null]>|Iterable<any>} points
   * @param {number} [valueIndex=1] index of the value inside each array point
   * @returns {void}
   */
  setData(key, points, valueIndex = 1) {
    if (this._destroyed) return;
    const lane = this._byKey.get(key);
    if (!lane) return;
    lane.buf.setPoints(points, valueIndex);
    lane.axisOk = false;
    this._recomputeLastT();
    const ext = this._extent();
    this._originT = ext ? ext[0] : NaN;
    this._invalidateBase();
  }

  /**
   * Live mode follows the newest sample. Turning it off freezes the current
   * picture (it becomes the zoom; `resetZoom()` shows everything kept).
   * @param {boolean} live
   * @returns {void}
   */
  setLive(live) {
    if (this._destroyed) return;
    const on = !!live;
    if (on === this._live) return;
    if (on) {
      this._zoom = null;
    } else if (!this._zoom) {
      const v = this._computeView();
      this._zoom = [v[0], v[1]];
    }
    this._live = on;
    this._resetGesture();
    this._hideCursor();
    this._applyTouchAction();
    for (const l of this._lanes) l.axisOk = false;
    this._ariaAt = -Infinity;
    this._invalidateBase();
  }

  /**
   * Sets the live window length (clamped to 1 s … 7 days).
   * @param {number} ms
   * @returns {void}
   */
  setWindow(ms) {
    if (this._destroyed) return;
    const w = sanitizeWindow(ms, this._windowMs);
    if (w === this._windowMs) return;
    this._windowMs = w;
    this._invalidateBase();
  }

  /**
   * Shows `[t0, t1]` when not live (stored and applied once live is turned off).
   * Spans below `minSpanMs` are widened around their centre.
   * @param {number} t0
   * @param {number} t1
   * @returns {void}
   */
  zoomTo(t0, t1) {
    if (this._destroyed || !fin(t0) || !fin(t1) || t0 === t1) return;
    const v = clampView(Math.min(t0, t1), Math.max(t0, t1), { minSpan: this._minSpan }, this._tmpView);
    this._zoom = [v[0], v[1]];
    this._invalidateBase();
  }

  /** Drops the user zoom: a non-live chart shows all its data again. @returns {void} */
  resetZoom() {
    if (this._destroyed) return;
    this._zoom = null;
    this._invalidateBase();
  }

  /**
   * Switches the time labels between wall clock and elapsed time.
   * @param {'clock'|'elapsed'} mode
   * @returns {void}
   */
  setTimeMode(mode) {
    if (this._destroyed) return;
    const m = mode === 'elapsed' ? 'elapsed' : 'clock';
    if (m === this._timeMode) return;
    this._timeMode = m;
    this._invalidateBase();
  }

  /** Re-reads the CSS colours (e.g. after a theme change) and redraws. @returns {void} */
  refresh() {
    if (this._destroyed) return;
    this._readTheme();
    this._invalidateBase();
  }

  /** Removes every point (series stay), the zoom and the crosshair. @returns {void} */
  clear() {
    if (this._destroyed) return;
    for (const l of this._lanes) {
      l.buf.clear();
      l.axisOk = false;
    }
    this._lastT = -Infinity;
    this._originT = NaN;
    this._zoom = null;
    this._resetGesture();
    this._hideCursor();
    this._ariaAt = -Infinity;
    this._invalidateBase();
  }

  /** Stops observers and listeners, removes the element and frees the canvases. Idempotent. @returns {void} */
  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._raf) caf(this._raf);
    this._raf = 0;
    this._clearHold();
    this._listenOutside(false);
    if (this._ro) this._ro.disconnect();
    if (this._io) this._io.disconnect();
    if (this._onWinResize && typeof window !== 'undefined') window.removeEventListener('resize', this._onWinResize);
    this._unbind();
    if (this._root.parentNode) this._root.parentNode.removeChild(this._root);
    for (const c of [this._canvas, this._overlay]) {
      c.width = 0;
      c.height = 0;
    }
    this._lanes = [];
    this._byKey = new Map();
    this._ptrs.clear();
    this._onCursor = null;
  }

  // ------------------------------------------------------------ state helpers

  /** @private Extra history kept while live, beyond the window. */
  _margin() {
    return Math.max(5000, this._windowMs * 0.25);
  }

  /** @private */
  _recomputeLastT() {
    let m = -Infinity;
    for (const l of this._lanes) {
      const z = l.buf.lastT;
      if (z > m) m = z;
    }
    this._lastT = m;
  }

  /** @private Data extent `[first, last]` over all lanes (shared array), or null. */
  _extent() {
    let a = Infinity;
    let b = -Infinity;
    for (const l of this._lanes) {
      const buf = l.buf;
      if (buf.end > buf.start) {
        const f = buf.ts[buf.start];
        const z = buf.ts[buf.end - 1];
        if (f < a) a = f;
        if (z > b) b = z;
      }
    }
    if (!(a <= b)) return null;
    this._extentBuf[0] = a;
    this._extentBuf[1] = b;
    return this._extentBuf;
  }

  /** @private Elapsed-mode zero: first sample seen (stable while live data is trimmed). */
  _origin() {
    if (fin(this._originT)) return this._originT;
    const e = this._extent();
    return e ? e[0] : 0;
  }

  /** @private Zoom/pan limits for user gestures (shared object). */
  _limits() {
    const l = this._limitsObj;
    const ext = this._extent();
    l.minSpan = this._minSpan;
    if (ext) {
      l.b0 = ext[0];
      l.b1 = ext[1];
      l.maxSpan = Infinity;
    } else {
      l.b0 = NaN;
      l.b1 = NaN;
      l.maxSpan = Math.max(this._windowMs, this._minSpan);
    }
    return l;
  }

  /** @private Visible range (shared array `this._view`). */
  _computeView() {
    return resolveView({
      live: this._live,
      windowMs: this._windowMs,
      lastT: this._lastT,
      zoom: this._zoom,
      extent: this._extent(),
      minSpan: this._minSpan,
      now: Date.now(),
    }, this._view);
  }

  /** @private Stores a gesture result as the user zoom. */
  _setUserView(v) {
    if (!fin(v[0]) || !fin(v[1]) || !(v[1] > v[0])) return;
    if (!this._zoom) this._zoom = [v[0], v[1]];
    else {
      this._zoom[0] = v[0];
      this._zoom[1] = v[1];
    }
    this._invalidateBase();
  }

  /** @private */
  _trimAll() {
    if (!(this._lastT > -Infinity)) return;
    const cut = this._lastT - this._windowMs - this._margin();
    for (const l of this._lanes) l.buf.trimBefore(cut);
  }

  /** @private */
  _ensureScratch(n) {
    if (this._scratchT.length >= n) return;
    const c = Math.max(n, this._scratchT.length * 2);
    this._scratchT = new Float64Array(c);
    this._scratchV = new Float64Array(c);
  }

  /** @private Live charts let the browser pinch-zoom the page; otherwise pinch is ours. */
  _applyTouchAction() {
    const ta = this._live ? 'pan-y pinch-zoom' : 'pan-y';
    this._root.style.touchAction = ta;
    this._canvas.style.touchAction = ta;
  }

  // ------------------------------------------------------------ size, theme, visibility

  /** @private */
  _observe() {
    if (typeof ResizeObserver === 'function') {
      this._ro = new ResizeObserver((entries) => this._onResize(entries));
      try {
        this._ro.observe(this._canvas, { box: 'device-pixel-content-box' });
        this._devBox = true;
      } catch {
        this._ro.observe(this._canvas);
        this._devBox = false;
      }
    } else if (typeof window !== 'undefined') {
      this._onWinResize = () => this._measure();
      window.addEventListener('resize', this._onWinResize);
      setTimeout(() => { if (!this._destroyed) this._measure(); }, 0);
    }
    if (typeof IntersectionObserver === 'function') {
      this._io = new IntersectionObserver((entries) => {
        const e = entries[entries.length - 1];
        const was = this._inView;
        this._inView = !!(e && e.isIntersecting);
        if (this._inView && !was) this._kick();
      }, { rootMargin: '120px 0px' });
      this._io.observe(this._root);
    }
  }

  /** @private */
  _onResize(entries) {
    if (this._destroyed) return;
    const e = entries[entries.length - 1];
    if (!e) return;
    const cssW = e.contentRect.width;
    const cssH = e.contentRect.height;
    const box = this._devBox && e.devicePixelContentBoxSize && e.devicePixelContentBoxSize[0];
    if (box) {
      this._applySize(cssW, cssH, box.inlineSize, box.blockSize);
    } else {
      const dpr = dprNow();
      this._applySize(cssW, cssH, Math.round(cssW * dpr), Math.round(cssH * dpr));
    }
  }

  /** @private Fallback sizing (no ResizeObserver / device-pixel box, or DPR change). */
  _measure() {
    if (this._destroyed) return;
    const r = this._canvas.getBoundingClientRect();
    const dpr = dprNow();
    this._applySize(r.width, r.height, Math.round(r.width * dpr), Math.round(r.height * dpr));
  }

  /** @private */
  _applySize(cssW, cssH, devW, devH) {
    this._cssW = cssW > 0 ? cssW : 0;
    this._cssH = cssH > 0 ? cssH : 0;
    const dw = this._cssW > 0 ? Math.min(MAX_CANVAS_PX, Math.max(1, Math.round(devW))) : 0;
    const dh = this._cssH > 0 ? Math.min(MAX_CANVAS_PX, Math.max(1, Math.round(devH))) : 0;
    this._sx = this._cssW > 0 && dw > 0 ? dw / this._cssW : 1;
    this._sy = this._cssH > 0 && dh > 0 ? dh / this._cssH : 1;
    this._dpr = dprNow();
    for (const c of [this._canvas, this._overlay]) {
      if (c.width !== dw) c.width = dw;
      if (c.height !== dh) c.height = dh;
    }
    this._overlayDrawn = false;
    for (const l of this._lanes) {
      l.axisOk = false;
      l.valueReserve = 0;
      l.titleFitKey = -1;
    }
    if (this._cssW > 0) this._readTheme();
    this._dirtyBase = true;
    this._dirtyOverlay = true;
    if (this._isShown()) this._renderNow();
  }

  /** @private Reads `--chart-*` (falls back to dark defaults). */
  _readTheme() {
    const th = this._theme;
    let cs = null;
    try { cs = getComputedStyle(this._root); } catch { cs = null; }
    const read = (name, def) => {
      const v = cs ? cs.getPropertyValue(name).trim() : '';
      return v || def;
    };
    th.grid = read('--chart-grid', DEFAULT_THEME.grid);
    th.text = read('--chart-text', DEFAULT_THEME.text);
    th.bg = read('--chart-bg', DEFAULT_THEME.bg);
    th.bgOpaque = !isTransparent(th.bg);
    th.backdrop = th.bgOpaque ? th.bg : (this._ancestorBackground() || DEFAULT_THEME.bg);
  }

  /** @private Nearest opaque ancestor background, used behind labels when `--chart-bg` is transparent. */
  _ancestorBackground() {
    let el = this._root.parentElement;
    for (let i = 0; el && i < 32; i++, el = el.parentElement) {
      let c = '';
      try { c = getComputedStyle(el).backgroundColor; } catch { c = ''; }
      if (c && !isTransparent(c)) return c;
    }
    return '';
  }

  /** @private */
  _isShown() {
    return !this._destroyed && this._cssW > 0 && this._cssH > 0 && this._inView
      && !(typeof document !== 'undefined' && document.hidden);
  }

  // ------------------------------------------------------------ scheduling

  /** @private */
  _invalidateBase() {
    this._dirtyBase = true;
    this._kick();
  }

  /** @private */
  _invalidateOverlay() {
    this._dirtyOverlay = true;
    this._kick();
  }

  /** @private Schedules one animation frame if something is dirty and the chart is visible. */
  _kick() {
    if (this._raf || this._destroyed || !(this._dirtyBase || this._dirtyOverlay) || !this._isShown()) return;
    if (!this._frameCb) this._frameCb = () => this._frame();
    this._raf = raf(this._frameCb);
  }

  /** @private */
  _frame() {
    this._raf = 0;
    if (!this._isShown()) return; // stays dirty; _kick() runs again once visible
    if (!this._devBox && dprNow() !== this._dpr) {
      this._measure();
      return;
    }
    if (this._dirtyBase && this._live && nowMs() - this._lastBaseAt < LIVE_FRAME_MS) {
      if (this._dirtyOverlay) this._renderOverlay();
      this._raf = raf(this._frameCb);
      return;
    }
    this._renderNow();
  }

  /** @private */
  _renderNow() {
    if (this._dirtyBase) {
      this._renderBase();
      this._lastBaseAt = nowMs();
    }
    if (this._dirtyOverlay) this._renderOverlay();
  }

  // ------------------------------------------------------------ base layer

  /** @private Grid, lines and labels. */
  _renderBase() {
    this._dirtyBase = false;
    const ctx = this._ctx;
    const W = this._cssW;
    const H = this._cssH;
    if (!ctx || !(W > 0) || !(H > 0)) return;
    const th = this._theme;
    const lanes = this._lanes;

    if (this._live) this._trimAll();
    const view = this._computeView();
    const t0 = view[0];
    const t1 = view[1];
    const kx = t1 > t0 ? W / (t1 - t0) : 0;
    const opts = this._tickOpts;
    opts.mode = this._timeMode;
    opts.origin = this._origin();
    opts.tzOffsetMs = this._timeMode === 'clock' ? localTzOffsetMs(t0) : 0;
    const step = timeTicks(t0, t1, Math.max(1, Math.floor(W / LABEL_SPACING)), opts, this._ticks);

    ctx.setTransform(this._sx, 0, 0, this._sy, 0, 0);
    ctx.globalAlpha = 1;
    if (th.bgOpaque) {
      ctx.fillStyle = th.bg;
      ctx.fillRect(0, 0, W, H);
    } else {
      ctx.clearRect(0, 0, W, H);
    }

    for (let i = 0; i < lanes.length; i++) this._prepareLane(lanes[i], i, t0, t1);
    this._drawGrid(ctx, t0, kx, W);
    for (const lane of lanes) this._drawSeries(ctx, lane, t0, t1, kx, W);
    this._drawLaneText(ctx, W);
    this._drawTimeAxis(ctx, t0, kx, step, W);
    this._updateAria();
    if (this._cursor.active || this._overlayDrawn) this._dirtyOverlay = true;
  }

  /** @private Lane geometry, visible index range, stats and y axis. */
  _prepareLane(lane, index, t0, t1) {
    const top = index * this._laneH;
    lane.top = top;
    lane.plotTop = top + HEADER_H;
    lane.plotBottom = top + this._laneH - LANE_PAD_B;
    lane.yTop = lane.plotTop + PLOT_INSET;
    lane.yBottom = lane.plotBottom - PLOT_INSET;
    const buf = lane.buf;
    const a = lowerBound(buf.ts, t0, buf.start, buf.end);
    const b = upperBound(buf.ts, t1, buf.start, buf.end);
    lane.vis0 = a;
    lane.vis1 = b;
    const mm = this._mm;
    lane.visCount = finiteMinMax(buf.vs, a, b, mm);
    lane.visMin = mm[0];
    lane.visMax = mm[1];
    const li = lastFiniteIndex(buf.vs, a, b);
    lane.lastV = li >= 0 ? buf.vs[li] : NaN;

    const plotH = lane.yBottom - lane.yTop;
    const intervals = Math.max(2, Math.floor(plotH / 18));
    const keep = this._live && lane.axisOk && !lane.fixed && lane.axisIntervals === intervals
      && keepAxis(lane.axis.min, lane.axis.max, mm[0], mm[1]);
    if (!keep) {
      valueAxis(mm[0], mm[1], {
        min: lane.min, max: lane.max, fixed: lane.fixed, decimals: lane.decimals, maxIntervals: intervals,
      }, lane.axis);
      lane.axisOk = true;
      lane.axisIntervals = intervals;
      const ax = lane.axis;
      lane.maxText = formatNumber(ax.max, axisLabelDecimals(ax.max, ax.step, lane.decimals));
      lane.minText = formatNumber(ax.min, axisLabelDecimals(ax.min, ax.step, lane.decimals));
    }
    const dd = lane.axis.max - lane.axis.min;
    lane.ky = dd > 0 ? plotH / dd : 0;
  }

  /** @private Horizontal value grid, vertical time grid and lane separators. */
  _drawGrid(ctx, t0, kx, W) {
    const th = this._theme;
    const sx = this._sx;
    const sy = this._sy;
    const ticks = this._ticks;
    ctx.beginPath();
    for (const lane of this._lanes) {
      const ax = lane.axis;
      const step = ax.step;
      if (lane.ky > 0 && step > 0) {
        let v = Math.ceil(ax.min / step - 1e-9) * step;
        for (let g = 0; g < 64 && v <= ax.max + step * 1e-9; g++, v += step) {
          const y = crisp(lane.yBottom - (v - ax.min) * lane.ky, sy);
          ctx.moveTo(0, y);
          ctx.lineTo(W, y);
        }
      }
      for (let k = 0; k < ticks.length; k++) {
        const x = (ticks[k] - t0) * kx;
        if (x < 0 || x > W) continue;
        const cx = crisp(x, sx);
        ctx.moveTo(cx, lane.plotTop);
        ctx.lineTo(cx, lane.plotBottom);
      }
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1 / sy;
    ctx.strokeStyle = th.grid;
    ctx.stroke();
    // lane separators and the axis line: the grid colour twice = stronger
    ctx.beginPath();
    const n = Math.max(1, this._lanes.length);
    for (let i = 1; i <= n; i++) {
      const y = crisp(i * this._laneH, sy);
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.stroke();
    ctx.stroke();
  }

  /** @private One lane's line (decimated when dense), optional fill and isolated-point dots. */
  _drawSeries(ctx, lane, t0, t1, kx, W) {
    const buf = lane.buf;
    if (buf.end <= buf.start || !(kx > 0)) return;
    // one point beyond each edge keeps the line continuous at the borders
    let a = lane.vis0 - 1;
    if (a < buf.start) a = buf.start;
    let b = lane.vis1 + 1;
    if (b > buf.end) b = buf.end;
    if (b <= a) return;
    let T = buf.ts;
    let V = buf.vs;
    if (b - a > 2 * W) {
      this._ensureScratch(b - a);
      const n = decimateMinMax(buf.ts, buf.vs, a, b, t0, t1, Math.max(1, Math.round(W)), this._scratchT, this._scratchV);
      T = this._scratchT;
      V = this._scratchV;
      a = 0;
      b = n;
    }
    const d0 = lane.axis.min;
    const ky = lane.ky;
    const yB = lane.yBottom;
    const maxGap = this._maxGapMs;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, lane.plotTop, W, lane.plotBottom - lane.plotTop);
    ctx.clip();

    if (lane.fill !== undefined ? lane.fill : this._fill) {
      const base = lane.plotBottom;
      ctx.beginPath();
      let open = false;
      let pX = 0;
      let pT = 0;
      for (let i = a; i < b; i++) {
        const v = V[i];
        if (v !== v) {
          if (open) { ctx.lineTo(pX, base); ctx.closePath(); open = false; }
          continue;
        }
        const t = T[i];
        const x = (t - t0) * kx;
        const y = yB - (v - d0) * ky;
        if (open && t - pT <= maxGap) ctx.lineTo(x, y);
        else {
          if (open) { ctx.lineTo(pX, base); ctx.closePath(); }
          ctx.moveTo(x, base);
          ctx.lineTo(x, y);
          open = true;
        }
        pX = x;
        pT = t;
      }
      if (open) { ctx.lineTo(pX, base); ctx.closePath(); }
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = lane.color;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    const dots = this._dots;
    dots.length = 0;
    ctx.beginPath();
    let open = false;
    let seg = 0;
    let prevT = 0;
    let px = 0;
    let py = 0;
    for (let i = a; i < b; i++) {
      const v = V[i];
      if (v !== v) {
        if (seg === 1) dots.push(px, py);
        open = false;
        seg = 0;
        continue;
      }
      const t = T[i];
      const x = (t - t0) * kx;
      const y = yB - (v - d0) * ky;
      if (open && t - prevT <= maxGap) {
        ctx.lineTo(x, y);
        seg++;
      } else {
        if (seg === 1) dots.push(px, py);
        ctx.moveTo(x, y);
        open = true;
        seg = 1;
      }
      prevT = t;
      px = x;
      py = y;
    }
    if (seg === 1) dots.push(px, py);
    ctx.lineWidth = LINE_W;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    ctx.strokeStyle = lane.color;
    ctx.stroke();
    if (dots.length) {
      // isolated samples (gaps on both sides) would be invisible as lines
      ctx.fillStyle = lane.color;
      for (let i = 0; i < dots.length; i += 2) ctx.fillRect(dots[i] - 1.5, dots[i + 1] - 1.5, 3, 3);
    }
    ctx.restore();
  }

  /** @private Titles, current values, min/max labels and empty-lane messages (grouped by font). */
  _drawLaneText(ctx, W) {
    const th = this._theme;
    const lanes = this._lanes;
    const showValues = !this._cursor.active;
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'top';

    ctx.font = FONT_VALUE;
    ctx.textAlign = 'right';
    for (const lane of lanes) {
      if (!Object.is(lane.lastV, lane.valueTextV)) {
        lane.valueText = formatValueUnit(lane.lastV, lane.decimals, lane.unit);
        lane.valueTextV = lane.lastV;
      }
      const w = ctx.measureText(lane.valueText).width;
      if (w > lane.valueReserve) lane.valueReserve = w;
      if (showValues) {
        ctx.fillStyle = lane.color;
        ctx.fillText(lane.valueText, W - PAD_X, lane.top + 3);
      }
    }

    ctx.font = FONT_TITLE;
    ctx.textAlign = 'left';
    for (const lane of lanes) {
      ctx.fillStyle = lane.color;
      ctx.beginPath();
      ctx.arc(PAD_X + 3, lane.top + 9.5, 3, 0, Math.PI * 2);
      ctx.fill();
      const title = this._fitTitle(ctx, lane, W - PAD_X * 2 - 11 - lane.valueReserve - 10);
      if (title) {
        ctx.fillStyle = th.text;
        ctx.fillText(title, PAD_X + 11, lane.top + 4);
      }
    }

    ctx.font = FONT_SMALL;
    for (const lane of lanes) {
      if (lane.visCount > 0) {
        this._edgeLabel(ctx, lane.maxText, W - 4, lane.plotTop + 1, true);
        this._edgeLabel(ctx, lane.minText, W - 4, lane.plotBottom - 1, false);
      } else {
        ctx.globalAlpha = 0.7;
        ctx.fillStyle = th.text;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        let msg = 'Sem dados neste trecho';
        if (lane.buf.length === 0) msg = this._live ? 'Aguardando dados…' : 'Sem dados';
        ctx.fillText(msg, W / 2, (lane.plotTop + lane.plotBottom) / 2);
        ctx.globalAlpha = 1;
      }
    }
    if (!lanes.length) {
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = th.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Nenhuma série selecionada', W / 2, this._laneH / 2);
      ctx.globalAlpha = 1;
    }
  }

  /** @private Right-aligned axis label with a backdrop so it stays legible over lines. */
  _edgeLabel(ctx, text, xRight, y, atTop) {
    if (!text) return;
    const w = ctx.measureText(text).width;
    const h = 12;
    const top = atTop ? y : y - h;
    ctx.globalAlpha = 0.78;
    ctx.fillStyle = this._theme.backdrop;
    ctx.fillRect(xRight - w - 3, top, w + 5, h);
    ctx.globalAlpha = 1;
    ctx.fillStyle = this._theme.text;
    ctx.textAlign = 'right';
    ctx.textBaseline = atTop ? 'top' : 'bottom';
    ctx.fillText(text, xRight, atTop ? y + 1 : y);
  }

  /** @private Truncates the lane title with '…' to `maxW` (cached per width bucket). */
  _fitTitle(ctx, lane, maxW) {
    const key = Math.max(0, Math.floor(maxW / 4));
    if (lane.titleFitKey === key) return lane.titleFit;
    let s = lane.title;
    if (maxW <= 12) s = '';
    else if (ctx.measureText(s).width > maxW) {
      let lo = 0;
      let hi = s.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ctx.measureText(s.slice(0, mid) + '…').width <= maxW) lo = mid;
        else hi = mid - 1;
      }
      s = lo > 0 ? s.slice(0, lo).trimEnd() + '…' : '';
    }
    lane.titleFitKey = key;
    lane.titleFit = s;
    return s;
  }

  /** @private Time labels (non-overlapping, kept inside the canvas) and tick marks. */
  _drawTimeAxis(ctx, t0, kx, step, W) {
    const ticks = this._ticks;
    if (!ticks.length || !(step > 0)) return;
    const th = this._theme;
    const top = Math.max(1, this._lanes.length) * this._laneH;
    const opts = this._tickOpts;
    const clock = this._timeMode === 'clock';
    ctx.font = FONT_AXIS;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = th.text;
    ctx.globalAlpha = 1;
    ctx.beginPath();
    let lastRight = -Infinity;
    for (let k = 0; k < ticks.length; k++) {
      const t = ticks[k];
      const x = (t - t0) * kx;
      if (x < -1 || x > W + 1) continue;
      if (clock) opts.tzOffsetMs = localTzOffsetMs(t); // per tick: correct across DST changes
      const label = formatTimeTick(t, step, opts);
      const w = ctx.measureText(label).width;
      const cx = clamp(x, w / 2 + 2, W - w / 2 - 2);
      if (cx - w / 2 < lastRight + 8) continue;
      ctx.fillText(label, cx, top + 6);
      lastRight = cx + w / 2;
      const gx = crisp(x, this._sx);
      ctx.moveTo(gx, top);
      ctx.lineTo(gx, top + 4);
    }
    ctx.lineWidth = 1 / this._sx;
    ctx.strokeStyle = th.grid;
    ctx.stroke();
  }

  /** @private Keeps the canvas aria-label in sync (throttled while live). */
  _updateAria() {
    const now = nowMs();
    if (this._live && now - this._ariaAt < ARIA_MS) return;
    this._ariaAt = now;
    const text = describeChart({
      live: this._live,
      series: this._lanes.map((l) => ({
        label: l.label,
        unit: l.unit,
        decimals: l.decimals,
        value: l.lastV,
        min: l.visCount ? l.visMin : null,
        max: l.visCount ? l.visMax : null,
      })),
    });
    if (text !== this._ariaText) {
      this._ariaText = text;
      this._canvas.setAttribute('aria-label', text);
    }
  }

  // ------------------------------------------------------------ crosshair overlay

  /** @private Crosshair line, value dots, cursor values and time label. */
  _renderOverlay() {
    this._dirtyOverlay = false;
    const ctx = this._octx;
    if (!ctx) return;
    if (this._overlayDrawn) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this._overlay.width, this._overlay.height);
      this._overlayDrawn = false;
    }
    const W = this._cssW;
    const cur = this._cursor;
    const t0 = this._view[0];
    const t1 = this._view[1];
    if (!cur.active || !(W > 0) || !this._lanes.length || !(t1 > t0)) {
      this._reportCursor(null, null);
      return;
    }
    const th = this._theme;
    const kx = W / (t1 - t0);
    const x = clamp(cur.x, 0, W);
    const t = timeAtX(x, 0, W, t0, t1);
    const tol = SNAP_PX / kx;
    ctx.setTransform(this._sx, 0, 0, this._sy, 0, 0);
    ctx.globalAlpha = 1;

    const cx = crisp(x, this._sx);
    ctx.beginPath();
    for (const lane of this._lanes) {
      ctx.moveTo(cx, lane.plotTop);
      ctx.lineTo(cx, lane.plotBottom);
    }
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 1 / this._sx;
    ctx.strokeStyle = th.text;
    ctx.stroke();
    ctx.globalAlpha = 1;

    const values = new Map();
    ctx.font = FONT_VALUE;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    for (const lane of this._lanes) {
      const buf = lane.buf;
      let v = NaN;
      let tp = NaN;
      const idx = nearestIndex(buf.ts, t, buf.start, buf.end);
      if (idx >= 0 && t >= buf.ts[buf.start] - tol && t <= buf.ts[buf.end - 1] + tol) {
        v = buf.vs[idx];
        tp = buf.ts[idx];
      }
      const val = v === v ? v : null;
      values.set(lane.key, val);
      if (val !== null) {
        const px = (tp - t0) * kx;
        const py = lane.yBottom - (v - lane.axis.min) * lane.ky;
        if (px >= -4 && px <= W + 4 && py >= lane.plotTop - 4 && py <= lane.plotBottom + 4) {
          ctx.beginPath();
          ctx.arc(px, py, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = lane.color;
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = th.backdrop;
          ctx.stroke();
        }
      }
      const text = formatValueUnit(val, lane.decimals, lane.unit);
      const w = ctx.measureText(text).width;
      ctx.fillStyle = th.backdrop;
      ctx.fillRect(W - PAD_X - w - 4, lane.top + 1, w + 8, HEADER_H - 2);
      ctx.fillStyle = lane.color;
      ctx.fillText(text, W - PAD_X, lane.top + 3);
    }

    const span = t1 - t0;
    const label = formatCursorTime(t, {
      mode: this._timeMode,
      origin: this._origin(),
      tzOffsetMs: this._timeMode === 'clock' ? localTzOffsetMs(t) : 0,
      msPerPx: span / W,
    });
    const axisTop = this._lanes.length * this._laneH;
    ctx.font = FONT_CURSOR;
    const bw = ctx.measureText(label).width + 12;
    const bx = clamp(x - bw / 2, 1, Math.max(1, W - bw - 1));
    ctx.fillStyle = th.backdrop;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, axisTop + 2, bw, 17, 4);
    else ctx.rect(bx, axisTop + 2, bw, 17);
    ctx.fill();
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    ctx.strokeStyle = th.text;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = th.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + bw / 2, axisTop + 10.5);

    this._overlayDrawn = true;
    this._reportCursor(t, values);
  }

  /** @private Calls onCursor; a hide is reported once. Callback errors never break rendering. */
  _reportCursor(t, values) {
    if (!this._onCursor) return;
    if (t === null) {
      if (!this._cursorReported) return;
      this._cursorReported = false;
    } else {
      this._cursorReported = true;
    }
    try {
      this._onCursor(t, values);
    } catch (err) {
      reportLater(err);
    }
  }

  /** @private */
  _setCursor(x, source, sticky = false) {
    if (this._destroyed) return;
    const c = this._cursor;
    const was = c.active;
    c.active = true;
    c.x = fin(x) ? x : 0;
    c.source = source;
    c.sticky = sticky;
    this._listenOutside(sticky && source === 'touch');
    if (!was) this._invalidateBase(); // the base hides the current values while the crosshair is up
    this._invalidateOverlay();
  }

  /** @private */
  _hideCursor() {
    const c = this._cursor;
    this._listenOutside(false);
    if (!c.active) return;
    c.active = false;
    c.sticky = false;
    this._invalidateBase();
    this._invalidateOverlay();
  }

  /** @private While a touch crosshair is pinned, a pointerdown outside the chart hides it. */
  _listenOutside(on) {
    if (on === this._docListening || typeof document === 'undefined') return;
    this._docListening = on;
    if (on) document.addEventListener('pointerdown', this._h.docDown, true);
    else document.removeEventListener('pointerdown', this._h.docDown, true);
  }

  // ------------------------------------------------------------ input

  /** @private */
  _bind() {
    const h = {
      down: (e) => this._onDown(e),
      move: (e) => this._onMove(e),
      up: (e) => this._onUp(e),
      cancel: (e) => this._onCancel(e),
      leave: (e) => this._onLeave(e),
      wheel: (e) => this._onWheel(e),
      dbl: (e) => this._onDblClick(e),
      menu: (e) => this._onContextMenu(e),
      key: (e) => this._onKey(e),
      blur: () => { if (this._cursor.source === 'key') this._hideCursor(); },
      docDown: (e) => { if (!this._root.contains(e.target)) this._hideCursor(); },
      vis: () => this._kick(),
    };
    this._h = h;
    const el = this._root;
    el.addEventListener('pointerdown', h.down);
    el.addEventListener('pointermove', h.move);
    el.addEventListener('pointerup', h.up);
    el.addEventListener('pointercancel', h.cancel);
    el.addEventListener('pointerleave', h.leave);
    el.addEventListener('wheel', h.wheel, { passive: false });
    el.addEventListener('dblclick', h.dbl);
    el.addEventListener('contextmenu', h.menu);
    this._canvas.addEventListener('keydown', h.key);
    this._canvas.addEventListener('blur', h.blur);
    document.addEventListener('visibilitychange', h.vis);
  }

  /** @private */
  _unbind() {
    const h = this._h;
    const el = this._root;
    el.removeEventListener('pointerdown', h.down);
    el.removeEventListener('pointermove', h.move);
    el.removeEventListener('pointerup', h.up);
    el.removeEventListener('pointercancel', h.cancel);
    el.removeEventListener('pointerleave', h.leave);
    el.removeEventListener('wheel', h.wheel, { passive: false });
    el.removeEventListener('dblclick', h.dbl);
    el.removeEventListener('contextmenu', h.menu);
    this._canvas.removeEventListener('keydown', h.key);
    this._canvas.removeEventListener('blur', h.blur);
    document.removeEventListener('visibilitychange', h.vis);
  }

  /** @private Pointer position relative to the chart (shared object). */
  _local(e) {
    const r = this._root.getBoundingClientRect();
    this._pt.x = e.clientX - r.left;
    this._pt.y = e.clientY - r.top;
    return this._pt;
  }

  /** @private */
  _clearHold() {
    if (this._holdTimer) clearTimeout(this._holdTimer);
    this._holdTimer = 0;
  }

  /** @private */
  _resetGesture() {
    this._clearHold();
    this._ptrs.clear();
    this._gesture = 'none';
    this._pinch = null;
    this._endMouse();
  }

  /** @private */
  _endMouse(pointerId) {
    if (!this._mouse) return;
    const id = pointerId !== undefined ? pointerId : this._mouse.id;
    this._mouse = null;
    this._root.style.cursor = 'crosshair';
    try {
      if (this._root.hasPointerCapture && this._root.hasPointerCapture(id)) this._root.releasePointerCapture(id);
    } catch { /* pointer already gone */ }
  }

  /** @private */
  _onDown(e) {
    if (this._destroyed) return;
    const p = this._local(e);
    if (e.pointerType === 'mouse') {
      if (e.button !== 0) return;
      const v = this._computeView();
      this._mouse = { id: e.pointerId, x: p.x, v0: v[0], v1: v[1], moved: false };
      try { this._root.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      return;
    }
    this._ptrs.set(e.pointerId, { x: p.x, y: p.y, x0: p.x, y0: p.y });
    if (this._ptrs.size === 1) {
      this._gesture = 'pending';
      this._clearHold();
      const id = e.pointerId;
      this._holdTimer = setTimeout(() => this._onHold(id), HOLD_MS);
    } else if (this._ptrs.size === 2) {
      this._clearHold();
      if (!this._live && this._extent()) this._startPinch();
      else if (this._gesture === 'pending') this._gesture = 'ignore';
    }
  }

  /** @private */
  _onHold(id) {
    this._holdTimer = 0;
    if (this._gesture !== 'pending' || this._ptrs.size !== 1) return;
    const p = this._ptrs.get(id);
    if (!p) return;
    this._gesture = 'scrub';
    this._setCursor(p.x, 'touch');
  }

  /** @private Pinch over the first two active pointers. */
  _startPinch() {
    const it = this._ptrs.entries();
    const [ida, a] = it.next().value;
    const [idb, b] = it.next().value;
    const v = this._computeView();
    this._pinch = { ida, idb, xa: a.x, xb: b.x, v0: v[0], v1: v[1] };
    this._gesture = 'pinch';
    this._hideCursor();
  }

  /** @private */
  _onMove(e) {
    if (this._destroyed) return;
    const p = this._local(e);
    if (e.pointerType === 'mouse') {
      const m = this._mouse;
      if (m && (e.buttons & 1)) {
        if (!m.moved && Math.abs(p.x - m.x) < 3) return;
        if (!this._live && this._extent() && this._cssW > 0) {
          m.moved = true;
          this._root.style.cursor = 'grabbing';
          const span = m.v1 - m.v0;
          this._setUserView(panView(m.v0, m.v1, -((p.x - m.x) / this._cssW) * span, this._limits(), this._tmpView));
        }
        this._setCursor(p.x, 'mouse');
        return;
      }
      if (m) this._endMouse();
      this._setCursor(p.x, 'mouse');
      return;
    }
    const tp = this._ptrs.get(e.pointerId);
    if (!tp) return;
    tp.x = p.x;
    tp.y = p.y;
    if (this._gesture === 'pending') {
      const dx = p.x - tp.x0;
      const dy = p.y - tp.y0;
      if (Math.abs(dx) <= TAP_SLOP && Math.abs(dy) <= TAP_SLOP) return;
      this._clearHold();
      if (Math.abs(dx) <= Math.abs(dy)) {
        this._gesture = 'ignore'; // vertical: the page scrolls, pointercancel follows
        return;
      }
      if (this._live || !this._extent()) {
        this._gesture = 'scrub';
      } else {
        const v = this._computeView();
        this._pan.x = tp.x0;
        this._pan.v0 = v[0];
        this._pan.v1 = v[1];
        this._gesture = 'pan';
        this._hideCursor();
      }
    }
    if (this._gesture === 'scrub') {
      this._setCursor(p.x, 'touch');
    } else if (this._gesture === 'pan') {
      if (!(this._cssW > 0)) return;
      const s = this._pan;
      this._setUserView(panView(s.v0, s.v1, -((p.x - s.x) / this._cssW) * (s.v1 - s.v0), this._limits(), this._tmpView));
    } else if (this._gesture === 'pinch') {
      const pi = this._pinch;
      const a = pi && this._ptrs.get(pi.ida);
      const b = pi && this._ptrs.get(pi.idb);
      if (!a || !b) return;
      this._setUserView(pinchView(pi.v0, pi.v1, pi.xa, pi.xb, a.x, b.x, 0, this._cssW, this._limits(), this._tmpView));
    }
  }

  /** @private */
  _onUp(e) {
    if (this._destroyed) return;
    if (e.pointerType === 'mouse') {
      this._endMouse(e.pointerId);
      return;
    }
    const tp = this._ptrs.get(e.pointerId);
    if (!tp) return;
    this._ptrs.delete(e.pointerId);
    const g = this._gesture;
    if (this._ptrs.size === 0) {
      this._clearHold();
      if (g === 'pending') this._onTap(tp, e.timeStamp);
      else if (g === 'scrub') {
        if (this._live) this._hideCursor();
        else this._setCursor(tp.x, 'touch', true);
      }
      this._gesture = 'none';
      this._pinch = null;
      return;
    }
    if (g === 'pinch' && this._pinch && (e.pointerId === this._pinch.ida || e.pointerId === this._pinch.idb)) {
      if (this._ptrs.size >= 2) {
        this._startPinch();
      } else {
        const rest = this._ptrs.values().next().value;
        const v = this._computeView();
        this._pan.x = rest.x;
        this._pan.v0 = v[0];
        this._pan.v1 = v[1];
        this._gesture = 'pan';
        this._pinch = null;
      }
    }
  }

  /** @private Tap pins the crosshair; a quick second tap resets the zoom. */
  _onTap(tp, time) {
    const lt = this._lastTap;
    if (time - lt.t < DOUBLE_TAP_MS && Math.abs(tp.x - lt.x) < DOUBLE_TAP_PX && Math.abs(tp.y - lt.y) < DOUBLE_TAP_PX) {
      lt.t = -Infinity;
      if (!this._live) this.resetZoom();
      this._hideCursor();
      return;
    }
    lt.t = time;
    lt.x = tp.x;
    lt.y = tp.y;
    this._setCursor(tp.x, 'touch', true);
  }

  /** @private The browser took the gesture (e.g. vertical scroll) or the pointer vanished. */
  _onCancel(e) {
    if (e.pointerType === 'mouse') {
      this._endMouse(e.pointerId);
      return;
    }
    this._ptrs.delete(e.pointerId);
    if (this._ptrs.size === 0) {
      this._clearHold();
      if (this._gesture === 'scrub' && !this._cursor.sticky) this._hideCursor();
      this._gesture = 'none';
      this._pinch = null;
    }
  }

  /** @private */
  _onLeave(e) {
    if (e.pointerType === 'mouse' && !this._mouse && this._cursor.source === 'mouse') this._hideCursor();
  }

  /** @private Wheel zoom (and horizontal-wheel pan) when not live; otherwise the page scrolls. */
  _onWheel(e) {
    if (this._destroyed || this._live || !this._extent() || !(this._cssW > 0)) return;
    let dx = e.deltaX || 0;
    let dy = e.deltaY || 0;
    if (e.shiftKey && !dx) {
      dx = dy;
      dy = 0;
    }
    if (!dx && !dy) return;
    e.preventDefault();
    const W = this._cssW;
    const p = this._local(e);
    const v = this._computeView();
    if (Math.abs(dx) > Math.abs(dy)) {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? W : 1;
      this._setUserView(panView(v[0], v[1], ((dx * unit) / W) * (v[1] - v[0]), this._limits(), this._tmpView));
    } else {
      const anchor = timeAtX(p.x, 0, W, v[0], v[1]);
      const f = wheelZoomFactor(dy, e.deltaMode, this._cssH);
      this._setUserView(zoomView(v[0], v[1], anchor, f, this._limits(), this._tmpView));
    }
    this._setCursor(p.x, 'mouse');
  }

  /** @private */
  _onDblClick(e) {
    if (this._live) return;
    e.preventDefault();
    this.resetZoom();
  }

  /** @private Long-press on touch must not open the context menu while we use the gesture. */
  _onContextMenu(e) {
    if (this._ptrs.size > 0 || this._gesture !== 'none') e.preventDefault();
  }

  /** @private Keyboard exploration on the focused canvas. */
  _onKey(e) {
    if (this._destroyed || !(this._cssW > 0)) return;
    const W = this._cssW;
    const c = this._cursor;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft':
      case 'ArrowRight': {
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        const stepPx = e.shiftKey ? W / 10 : Math.max(1, W / 100);
        this._setCursor(clamp(c.active ? c.x + dir * stepPx : W / 2, 0, W), 'key', true);
        break;
      }
      case '+':
      case '=':
      case '-':
      case '_': {
        if (this._live || !this._extent()) {
          handled = false;
          break;
        }
        const v = this._computeView();
        const anchor = c.active ? timeAtX(c.x, 0, W, v[0], v[1]) : (v[0] + v[1]) / 2;
        const f = e.key === '+' || e.key === '=' ? 0.8 : 1.25;
        this._setUserView(zoomView(v[0], v[1], anchor, f, this._limits(), this._tmpView));
        break;
      }
      case '0':
        this.resetZoom();
        break;
      case 'Escape':
        if (c.active) this._hideCursor();
        else handled = false;
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  }
}
