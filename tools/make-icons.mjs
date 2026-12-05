#!/usr/bin/env node
/**
 * OBD Livre — procedural icon generator (pure Node, no dependencies).
 *
 * Draws the app icon — a dark rounded square with a gauge arc (cyan → green) and a needle — using
 * signed distance fields with analytic anti-aliasing, encodes it as PNG with `node:zlib` and writes:
 *
 *   icons/icon-192.png           192×192, purpose "any"
 *   icons/icon-512.png           512×512, purpose "any"
 *   icons/icon-maskable-512.png  512×512, purpose "maskable" (full bleed, gauge inside the safe zone)
 *   icons/icon.svg               vector version of the same drawing
 *
 * Usage:  node tools/make-icons.mjs [outputDir]      (default: <project>/icons)
 *
 * The module can also be imported (tests do): nothing runs on import.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Default output directory: `<project root>/icons`. */
export const DEFAULT_OUT_DIR = fileURLToPath(new URL('../icons/', import.meta.url));

/** Colors shared by the PNG and SVG renderers (hex, sRGB). */
export const PALETTE = Object.freeze({
  bgTop: '#16233c',
  bgBottom: '#0b1220',
  border: '#2b3c5f',
  track: '#1d2b47',
  arcStart: '#22d3ee', // cyan
  arcEnd: '#4ade80', // green
  needle: '#ecfeff',
  hubDot: '#0b1220',
});

/**
 * Drawing geometry, in fractions of the icon size. Angles in degrees, screen orientation
 * (0° = right, 90° = down), so the 270° gauge opens at the bottom.
 */
export const GEOMETRY = Object.freeze({
  cornerRadius: 0.225,
  borderWidth: 0.012,
  /** Scale applied to the gauge in the maskable icon so it stays inside every launcher mask. */
  maskableScale: 0.78,
  gauge: Object.freeze({
    cx: 0.5,
    cy: 0.545,
    radius: 0.3,
    width: 0.08,
    startDeg: 135,
    sweepDeg: 270,
    value: 0.68,
    needleLength: 0.215,
    needleBase: 0.034,
    needleTip: 0.012,
    hubRadius: 0.06,
    hubDotRadius: 0.022,
  }),
});

/** Files produced by {@link writeIcons}. */
export const ICON_SPECS = Object.freeze([
  Object.freeze({ file: 'icon-192.png', size: 192, maskable: false }),
  Object.freeze({ file: 'icon-512.png', size: 512, maskable: false }),
  Object.freeze({ file: 'icon-maskable-512.png', size: 512, maskable: true }),
]);

/** Name of the SVG icon written by {@link writeIcons}. */
export const SVG_FILE = 'icon.svg';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------------------------
// CRC32 + PNG encoding

let crcTable = null;

function getCrcTable() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  return crcTable;
}

/**
 * CRC-32 (ISO-HDLC / zlib / PNG polynomial 0xEDB88320).
 * @param {Uint8Array} bytes
 * @param {number} [previous=0] CRC of the preceding data, to compute a running CRC.
 * @returns {number} unsigned 32-bit CRC
 */
export function crc32(bytes, previous = 0) {
  const table = getCrcTable();
  let c = (previous ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'latin1');
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBytes.copy(out, 4);
  Buffer.from(data.buffer, data.byteOffset, data.length).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Encodes 8-bit RGBA pixels (straight alpha, row-major, top-down) as a PNG file.
 * Uses per-row adaptive filtering (minimum sum of absolute differences) and zlib level 9.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array|Uint8ClampedArray|Buffer} rgba  width × height × 4 bytes
 * @returns {Buffer}
 */
export function encodePng(width, height, rgba) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384) {
    throw new RangeError(`Dimensões de PNG inválidas: ${width}×${height}`);
  }
  if (!rgba || typeof rgba.length !== 'number' || rgba.length !== width * height * 4) {
    throw new TypeError(`Esperados ${width * height * 4} bytes RGBA, recebidos ${rgba ? rgba.length : 0}`);
  }
  const stride = width * 4;
  const bpp = 4;
  const raw = Buffer.alloc((stride + 1) * height);
  const zeroRow = new Uint8Array(stride);
  const candidates = Array.from({ length: 5 }, () => new Uint8Array(stride));

  for (let y = 0; y < height; y++) {
    const row = rgba.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? rgba.subarray((y - 1) * stride, y * stride) : zeroRow;
    let bestFilter = 0;
    let bestScore = Infinity;
    for (let filter = 0; filter < 5; filter++) {
      const out = candidates[filter];
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const x = row[i];
        const a = i >= bpp ? row[i - bpp] : 0;
        const b = up[i];
        const c = i >= bpp ? up[i - bpp] : 0;
        let v;
        switch (filter) {
          case 0: v = x; break;
          case 1: v = x - a; break;
          case 2: v = x - b; break;
          case 3: v = x - ((a + b) >> 1); break;
          default: v = x - paeth(a, b, c); break;
        }
        v &= 0xff;
        out[i] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filter;
      }
    }
    const offset = y * (stride + 1);
    raw[offset] = bestFilter;
    raw.set(candidates[bestFilter], offset + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: truecolor + alpha
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter method: adaptive
  ihdr[12] = 0; // no interlace

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('sRGB', Buffer.from([0])), // perceptual rendering intent
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Reads the basic header of a PNG file (signature + IHDR), validating the IHDR CRC.
 * @param {Uint8Array} bytes
 * @returns {{ width: number, height: number, bitDepth: number, colorType: number, interlace: number }}
 * @throws {Error} when the data is not a valid PNG header
 */
export function readPngInfo(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('Não é um arquivo PNG (assinatura inválida).');
  const length = buf.readUInt32BE(8);
  if (buf.toString('latin1', 12, 16) !== 'IHDR' || length !== 13) throw new Error('PNG inválido: o primeiro bloco não é IHDR.');
  const expected = buf.readUInt32BE(29);
  if (crc32(buf.subarray(12, 29)) !== expected) throw new Error('PNG inválido: CRC do IHDR não confere.');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
    interlace: buf[28],
  };
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers (pixel space)

const deg2rad = (deg) => (deg * Math.PI) / 180;
const clamp01 = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v);

/** Normalizes an angle to [0, 2π). */
function wrapAngle(a) {
  const r = a % TAU;
  return r < 0 ? r + TAU : r;
}

/**
 * Parses '#rrggbb' into [r, g, b] in 0..1.
 * @param {string} color
 * @returns {number[]}
 */
export function hexToRgb(color) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color).trim());
  if (!m) throw new TypeError(`Cor inválida: ${color}`);
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
}

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
}

/** Exact distance to a round-capped arc band (centerline radius `radius`, half thickness `hw`). */
function sdArc(px, py, cx, cy, radius, hw, start, sweep) {
  const dx = px - cx;
  const dy = py - cy;
  const rel = wrapAngle(Math.atan2(dy, dx) - start);
  if (rel <= sweep) return Math.abs(Math.hypot(dx, dy) - radius) - hw;
  const e0x = cx + radius * Math.cos(start);
  const e0y = cy + radius * Math.sin(start);
  const e1x = cx + radius * Math.cos(start + sweep);
  const e1y = cy + radius * Math.sin(start + sweep);
  return Math.min(Math.hypot(px - e0x, py - e0y), Math.hypot(px - e1x, py - e1y)) - hw;
}

/** Position 0..1 along an arc, used for the gradient; points in the gap snap to the nearest end. */
function arcProgress(px, py, cx, cy, start, sweep) {
  const rel = wrapAngle(Math.atan2(py - cy, px - cx) - start);
  if (rel <= sweep) return sweep > 0 ? rel / sweep : 0;
  return rel < sweep + (TAU - sweep) / 2 ? 1 : 0;
}

/**
 * Tapered capsule from (cx, cy) with radius r1 to the point `length` away along `angle` with radius r2
 * (Inigo Quilez' "uneven capsule", evaluated in the needle's local frame).
 */
function sdNeedle(px, py, cx, cy, angle, length, r1, r2) {
  const dx = px - cx;
  const dy = py - cy;
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const along = dx * ux + dy * uy;
  const across = Math.abs(-dx * uy + dy * ux);
  const b = (r1 - r2) / length;
  const a = Math.sqrt(1 - b * b);
  const k = -b * across + a * along;
  if (k < 0) return Math.hypot(across, along) - r1;
  if (k > a * length) return Math.hypot(across, along - length) - r2;
  return across * a + along * b - r1;
}

/**
 * Gauge geometry in pixels for an icon of `size` pixels, scaled around the icon center.
 * @param {number} size
 * @param {number} [scale=1]
 */
export function gaugeGeometry(size, scale = 1) {
  const g = GEOMETRY.gauge;
  const k = size * scale;
  const start = deg2rad(g.startDeg);
  const sweep = deg2rad(g.sweepDeg);
  const valueSweep = sweep * g.value;
  return {
    cx: size * (0.5 + (g.cx - 0.5) * scale),
    cy: size * (0.5 + (g.cy - 0.5) * scale),
    radius: g.radius * k,
    halfWidth: (g.width * k) / 2,
    start,
    sweep,
    valueSweep,
    needleAngle: start + valueSweep,
    needleLength: g.needleLength * k,
    needleBase: g.needleBase * k,
    needleTip: g.needleTip * k,
    hubRadius: g.hubRadius * k,
    hubDotRadius: g.hubDotRadius * k,
  };
}

// ---------------------------------------------------------------------------------------------
// Raster renderer (premultiplied float RGBA, "over" compositing, 1 px analytic anti-aliasing)

function coverage(distance) {
  return clamp01(0.5 - distance);
}

function paint(canvas, sdf, color) {
  const { size, data } = canvas;
  for (let y = 0; y < size; y++) {
    const py = y + 0.5;
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const cov = coverage(sdf(px, py));
      if (cov <= 0) continue;
      const c = color(px, py);
      const a = cov * (c.length > 3 ? c[3] : 1);
      const i = (y * size + x) * 4;
      const keep = 1 - a;
      data[i] = c[0] * a + data[i] * keep;
      data[i + 1] = c[1] * a + data[i + 1] * keep;
      data[i + 2] = c[2] * a + data[i + 2] * keep;
      data[i + 3] = a + data[i + 3] * keep;
    }
  }
}

function toRgba8(canvas) {
  const { size, data } = canvas;
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    const a = clamp01(data[i + 3]);
    if (a <= 0) continue; // fully transparent pixels stay 0,0,0,0
    out[i] = Math.round(clamp01(data[i] / a) * 255);
    out[i + 1] = Math.round(clamp01(data[i + 1] / a) * 255);
    out[i + 2] = Math.round(clamp01(data[i + 2] / a) * 255);
    out[i + 3] = Math.round(a * 255);
  }
  return out;
}

/**
 * Renders the OBD Livre icon.
 * @param {number} size  edge length in pixels (16..4096)
 * @param {{ maskable?: boolean }} [options]  maskable: full-bleed background and the gauge shrunk into
 *   the safe zone (radius ≤ 30 % of the size, inside both the W3C 40 % circle and Android's 66/108 dp).
 * @returns {Uint8Array} straight-alpha RGBA bytes, size × size × 4
 */
export function renderIcon(size, { maskable = false } = {}) {
  if (!Number.isInteger(size) || size < 16 || size > 4096) throw new RangeError(`Tamanho de ícone inválido: ${size}`);
  const canvas = { size, data: new Float64Array(size * size * 4) };
  const bgTop = hexToRgb(PALETTE.bgTop);
  const bgBottom = hexToRgb(PALETTE.bgBottom);
  const background = (_x, y) => mix(bgTop, bgBottom, clamp01(y / size));

  if (maskable) {
    paint(canvas, () => -Infinity, background);
  } else {
    // Rounded square; the subtle border is blended into the same layer to avoid edge seams.
    const half = size / 2;
    const radius = GEOMETRY.cornerRadius * size;
    const bw = GEOMETRY.borderWidth * size;
    const border = hexToRgb(PALETTE.border);
    const box = (x, y) => sdRoundedBox(x, y, half, half, half, half, radius);
    paint(canvas, box, (x, y) => mix(background(x, y), border, 0.7 * coverage(Math.abs(box(x, y) + bw / 2) - bw / 2)));
  }

  const g = gaugeGeometry(size, maskable ? GEOMETRY.maskableScale : 1);
  const track = hexToRgb(PALETTE.track);
  const arcStart = hexToRgb(PALETTE.arcStart);
  const arcEnd = hexToRgb(PALETTE.arcEnd);

  // Track and value arc share their edges, so they are drawn as one layer: the value arc's coverage
  // relative to the track's decides the color (no dark fringe where both edges overlap).
  const trackSdf = (x, y) => sdArc(x, y, g.cx, g.cy, g.radius, g.halfWidth, g.start, g.sweep);
  const valueSdf = (x, y) => sdArc(x, y, g.cx, g.cy, g.radius, g.halfWidth, g.start, g.valueSweep);
  paint(canvas, trackSdf, (x, y) => {
    const covTrack = coverage(trackSdf(x, y));
    const covValue = coverage(valueSdf(x, y));
    const t = covTrack > 0 ? clamp01(covValue / covTrack) : 0;
    const gradient = mix(arcStart, arcEnd, arcProgress(x, y, g.cx, g.cy, g.start, g.valueSweep));
    return mix(track, gradient, t);
  });

  const needle = hexToRgb(PALETTE.needle);
  paint(canvas, (x, y) => sdNeedle(x, y, g.cx, g.cy, g.needleAngle, g.needleLength, g.needleBase, g.needleTip), () => needle);
  paint(canvas, (x, y) => sdCircle(x, y, g.cx, g.cy, g.hubRadius), () => needle);
  const hubDot = hexToRgb(PALETTE.hubDot);
  paint(canvas, (x, y) => sdCircle(x, y, g.cx, g.cy, g.hubDotRadius), () => hubDot);

  return toRgba8(canvas);
}

// ---------------------------------------------------------------------------------------------
// SVG

function fmt(n) {
  const v = Math.round(n * 100) / 100;
  return Object.is(v, -0) ? '0' : String(v);
}

/**
 * Builds the SVG version of the icon (512 × 512 user units, same geometry and colors as the PNGs;
 * the arc gradient is linear from the arc start to the needle instead of angular).
 * @returns {string} standalone SVG document (UTF-8 text, no external references)
 */
export function iconSvg() {
  const S = 512;
  const g = gaugeGeometry(S, 1);
  const radius = GEOMETRY.cornerRadius * S;
  const bw = GEOMETRY.borderWidth * S;
  const point = (angle) => [g.cx + g.radius * Math.cos(angle), g.cy + g.radius * Math.sin(angle)];
  const arcPath = (sweep) => {
    const [x0, y0] = point(g.start);
    const [x1, y1] = point(g.start + sweep);
    const large = sweep > Math.PI ? 1 : 0;
    return `M${fmt(x0)} ${fmt(y0)}A${fmt(g.radius)} ${fmt(g.radius)} 0 ${large} 1 ${fmt(x1)} ${fmt(y1)}`;
  };
  // Needle outline in a local frame whose +y axis points from the hub to the tip.
  const h = g.needleLength;
  const r1 = g.needleBase;
  const r2 = g.needleTip;
  const b = (r1 - r2) / h;
  const a = Math.sqrt(1 - b * b);
  const needlePath =
    `M${fmt(r1 * a)} ${fmt(r1 * b)}L${fmt(r2 * a)} ${fmt(h + r2 * b)}` +
    `A${fmt(r2)} ${fmt(r2)} 0 0 1 ${fmt(-r2 * a)} ${fmt(h + r2 * b)}` +
    `L${fmt(-r1 * a)} ${fmt(r1 * b)}A${fmt(r1)} ${fmt(r1)} 0 1 1 ${fmt(r1 * a)} ${fmt(r1 * b)}Z`;
  const needleRotation = (g.needleAngle * 180) / Math.PI - 90;
  const [gx0, gy0] = point(g.start);
  const [gx1, gy1] = point(g.start + g.valueSweep);
  const stroke = fmt(g.halfWidth * 2);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">`,
    '<title>OBD Livre</title>',
    '<defs>',
    `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PALETTE.bgTop}"/><stop offset="1" stop-color="${PALETTE.bgBottom}"/></linearGradient>`,
    `<linearGradient id="arc" gradientUnits="userSpaceOnUse" x1="${fmt(gx0)}" y1="${fmt(gy0)}" x2="${fmt(gx1)}" y2="${fmt(gy1)}"><stop offset="0" stop-color="${PALETTE.arcStart}"/><stop offset="1" stop-color="${PALETTE.arcEnd}"/></linearGradient>`,
    '</defs>',
    `<rect width="${S}" height="${S}" rx="${fmt(radius)}" fill="url(#bg)"/>`,
    `<rect x="${fmt(bw / 2)}" y="${fmt(bw / 2)}" width="${fmt(S - bw)}" height="${fmt(S - bw)}" rx="${fmt(radius - bw / 2)}" fill="none" stroke="${PALETTE.border}" stroke-opacity="0.7" stroke-width="${fmt(bw)}"/>`,
    `<path d="${arcPath(g.sweep)}" fill="none" stroke="${PALETTE.track}" stroke-width="${stroke}" stroke-linecap="round"/>`,
    `<path d="${arcPath(g.valueSweep)}" fill="none" stroke="url(#arc)" stroke-width="${stroke}" stroke-linecap="round"/>`,
    `<path transform="translate(${fmt(g.cx)} ${fmt(g.cy)}) rotate(${fmt(needleRotation)})" d="${needlePath}" fill="${PALETTE.needle}"/>`,
    `<circle cx="${fmt(g.cx)}" cy="${fmt(g.cy)}" r="${fmt(g.hubRadius)}" fill="${PALETTE.needle}"/>`,
    `<circle cx="${fmt(g.cx)}" cy="${fmt(g.cy)}" r="${fmt(g.hubDotRadius)}" fill="${PALETTE.hubDot}"/>`,
    '</svg>',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Output

/**
 * Renders every icon and writes it to `outDir` (created when missing). Each PNG is read back and its
 * header verified.
 * @param {string} [outDir=DEFAULT_OUT_DIR]
 * @returns {{ file: string, path: string, width: number, height: number, bytes: number }[]}
 */
export function writeIcons(outDir = DEFAULT_OUT_DIR) {
  mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const spec of ICON_SPECS) {
    const png = encodePng(spec.size, spec.size, renderIcon(spec.size, { maskable: spec.maskable }));
    const target = path.join(outDir, spec.file);
    writeFileSync(target, png);
    const info = readPngInfo(readFileSync(target));
    if (info.width !== spec.size || info.height !== spec.size) {
      throw new Error(`${spec.file}: dimensões gravadas ${info.width}×${info.height}, esperado ${spec.size}×${spec.size}`);
    }
    written.push({ file: spec.file, path: target, width: info.width, height: info.height, bytes: png.length });
  }
  const svg = iconSvg();
  const svgPath = path.join(outDir, SVG_FILE);
  writeFileSync(svgPath, svg, 'utf8');
  written.push({ file: SVG_FILE, path: svgPath, width: 512, height: 512, bytes: Buffer.byteLength(svg) });
  return written;
}

function isMainModule() {
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const a = path.resolve(entry);
    const b = fileURLToPath(import.meta.url);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    const outDir = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_OUT_DIR;
    const written = writeIcons(outDir);
    console.log(`Ícones gerados em ${outDir}`);
    for (const item of written) {
      console.log(`  ${item.file.padEnd(24)} ${item.width}×${item.height}  ${item.bytes} bytes`);
    }
  } catch (err) {
    console.error(`Falha ao gerar os ícones: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  }
}
