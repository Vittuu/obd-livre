// Tests for tools/make-icons.mjs, the generated icons, tools/serve.mjs (request handling with fake
// req/res objects: no sockets), iniciar.bat and .nojekyll.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  crc32,
  encodePng,
  readPngInfo,
  renderIcon,
  iconSvg,
  writeIcons,
  hexToRgb,
  gaugeGeometry,
  ICON_SPECS,
  PALETTE,
  GEOMETRY,
} from '../tools/make-icons.mjs';
import {
  contentTypeFor,
  parsePort,
  resolveRequestPath,
  createRequestHandler,
  displayUrl,
  MIME_TYPES,
  PROJECT_ROOT,
} from '../tools/serve.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tempDirs = [];
const makeTempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obd-livre-test-'));
  tempDirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
// Independent PNG decoder (zlib.inflateSync + unfiltering) used to verify the encoder

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

const referenceCrc = typeof zlib.crc32 === 'function' ? (bytes) => zlib.crc32(bytes) : crc32;

function decodePng(buffer) {
  assert.deepEqual([...buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature');
  let offset = 8;
  const types = [];
  const idat = [];
  let header = null;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    assert.equal(buffer.readUInt32BE(offset + 8 + length), referenceCrc(buffer.subarray(offset + 4, offset + 8 + length)), `CRC of ${type}`);
    types.push(type);
    if (type === 'IHDR') {
      header = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), bitDepth: data[8], colorType: data[9], interlace: data[12] };
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    offset += 12 + length;
    if (type === 'IEND') break;
  }
  assert.equal(offset, buffer.length, 'no trailing bytes after IEND');
  assert.equal(types[0], 'IHDR');
  assert.equal(types.at(-1), 'IEND');
  const { width, height } = header;
  const stride = width * 4;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, height * (stride + 1));
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    assert.ok(filter <= 4, `filter type ${filter}`);
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= 4 ? pixels[y * stride + i - 4] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const c = i >= 4 && y > 0 ? pixels[(y - 1) * stride + i - 4] : 0;
      const predictor = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      pixels[y * stride + i] = (x + predictor) & 0xff;
    }
  }
  return { ...header, types, pixels };
}

const pixelAt = (pixels, size, x, y) => [...pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];

// ---------------------------------------------------------------------------------------------
// make-icons: CRC and PNG encoding

test('crc32 matches the standard check values and zlib', () => {
  assert.equal(crc32(Buffer.alloc(0)), 0);
  assert.equal(crc32(Buffer.from('123456789', 'ascii')), 0xcbf43926);
  assert.equal(crc32(Buffer.from('IEND', 'ascii')), 0xae426082);
  const random = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7919 + 13) & 0xff));
  assert.equal(crc32(random), referenceCrc(random));
  assert.equal(crc32(random.subarray(500), crc32(random.subarray(0, 500))), crc32(random), 'running CRC');
});

test('encodePng round-trips arbitrary RGBA pixels through every filter type', () => {
  const width = 37;
  const height = 23;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // Mix of gradients (Sub/Up/Average/Paeth friendly) and noise (None friendly).
      rgba[i] = (x * 7) & 0xff;
      rgba[i + 1] = (y * 11) & 0xff;
      rgba[i + 2] = y % 3 === 0 ? (x * 31 + y * 17) * 2654435761 >>> 24 : (x + y) & 0xff;
      rgba[i + 3] = x % 5 === 0 ? 0 : 255 - y;
    }
  }
  const png = encodePng(width, height, rgba);
  const decoded = decodePng(png);
  assert.deepEqual(decoded.types, ['IHDR', 'sRGB', 'IDAT', 'IEND']);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.bitDepth, 8);
  assert.equal(decoded.colorType, 6);
  assert.equal(decoded.interlace, 0);
  assert.deepEqual(decoded.pixels, rgba);
  assert.deepEqual(readPngInfo(png), { width, height, bitDepth: 8, colorType: 6, interlace: 0 });
});

test('encodePng validates its input and readPngInfo rejects non-PNG data', () => {
  assert.throws(() => encodePng(0, 10, new Uint8Array(0)), RangeError);
  assert.throws(() => encodePng(2.5, 2, new Uint8Array(20)), RangeError);
  assert.throws(() => encodePng(2, 2, new Uint8Array(15)), TypeError);
  assert.throws(() => encodePng(2, 2, null), TypeError);
  assert.throws(() => readPngInfo(Buffer.from('not a png at all, definitely not one')), /PNG/);
  assert.throws(() => readPngInfo(undefined), /PNG/);
  const png = encodePng(1, 1, new Uint8Array([1, 2, 3, 4]));
  const corrupted = Buffer.from(png);
  corrupted[17] ^= 0xff; // width byte inside IHDR
  assert.throws(() => readPngInfo(corrupted), /CRC/);
});

// ---------------------------------------------------------------------------------------------
// make-icons: drawing

function backgroundAt(size, y) {
  const top = hexToRgb(PALETTE.bgTop);
  const bottom = hexToRgb(PALETTE.bgBottom);
  const t = Math.min(1, Math.max(0, (y + 0.5) / size));
  return top.map((c, i) => Math.round((c + (bottom[i] - c) * t) * 255));
}

test('renderIcon draws a transparent-cornered rounded square with the gauge in cyan/green', () => {
  const size = 192;
  const pixels = renderIcon(size);
  assert.equal(pixels.length, size * size * 4);
  assert.equal(pixelAt(pixels, size, 0, 0)[3], 0, 'corner outside the rounded square is transparent');
  assert.equal(pixelAt(pixels, size, size - 1, size - 1)[3], 0);
  assert.equal(pixelAt(pixels, size, size >> 1, 2)[3], 255, 'edge midpoint is opaque');

  const g = gaugeGeometry(size);
  const at = (angle) => pixelAt(pixels, size, Math.round(g.cx + g.radius * Math.cos(angle) - 0.5), Math.round(g.cy + g.radius * Math.sin(angle) - 0.5));
  const [r0, g0, b0] = at(g.start + 0.05); // arc start: cyan
  assert.ok(b0 > 180 && g0 > 150 && r0 < 120, `cyan at arc start: ${[r0, g0, b0]}`);
  const [r1, g1, b1] = at(g.start + g.valueSweep - 0.05); // arc end: green
  assert.ok(g1 > 170 && g1 > b1 && r1 < 140, `green at arc end: ${[r1, g1, b1]}`);
  const [rt, gt, bt] = at(g.start + g.sweep - 0.1); // remaining track: dark
  assert.ok(rt < 60 && gt < 70 && bt < 100, `dark track: ${[rt, gt, bt]}`);
  const tip = g.needleLength * 0.6;
  const needle = pixelAt(pixels, size, Math.round(g.cx + tip * Math.cos(g.needleAngle) - 0.5), Math.round(g.cy + tip * Math.sin(g.needleAngle) - 0.5));
  assert.ok(needle.slice(0, 3).every((c) => c > 200), `light needle: ${needle}`);
});

test('the maskable icon is full-bleed and keeps the whole gauge inside the safe zone', () => {
  const size = 512;
  const pixels = renderIcon(size, { maskable: true });
  const safeRadius = 0.31 * size; // stricter than the W3C 40 % and Android's ~30.5 % safe circles
  let checked = 0;
  for (let y = 0; y < size; y++) {
    const expected = backgroundAt(size, y);
    for (let x = 0; x < size; x++) {
      const p = pixelAt(pixels, size, x, y);
      assert.equal(p[3], 255);
      if (Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) > safeRadius) {
        checked++;
        for (let c = 0; c < 3; c++) {
          if (Math.abs(p[c] - expected[c]) > 1) assert.fail(`pixel ${x},${y} = ${p} is not background ${expected}`);
        }
      }
    }
  }
  assert.ok(checked > size * size * 0.6);
  assert.ok(GEOMETRY.maskableScale < 1);
});

test('renderIcon validates the size', () => {
  for (const bad of [0, 15, 4097, 12.5, NaN, '192']) assert.throws(() => renderIcon(bad), RangeError);
});

test('iconSvg is a standalone SVG with the same palette and no external references', () => {
  const svg = iconSvg();
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"'));
  assert.ok(svg.trimEnd().endsWith('</svg>'));
  for (const color of [PALETTE.bgTop, PALETTE.bgBottom, PALETTE.track, PALETTE.arcStart, PALETTE.arcEnd, PALETTE.needle]) {
    assert.ok(svg.includes(color), `uses ${color}`);
  }
  const withoutNamespace = svg.replace('http://www.w3.org/2000/svg', '');
  assert.equal(/https?:|xlink:href|<image|<script|NaN|undefined/.test(withoutNamespace), false);
  const opened = (svg.match(/<(svg|defs|linearGradient)\b/g) || []).length;
  const closed = (svg.match(/<\/(svg|defs|linearGradient)>/g) || []).length;
  assert.equal(opened, closed, 'balanced container elements');
});

test('writeIcons writes the three PNGs and the SVG', () => {
  const dir = makeTempDir();
  const written = writeIcons(path.join(dir, 'icons'));
  assert.deepEqual(written.map((w) => w.file), ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'icon.svg']);
  for (const item of written) assert.ok(fs.statSync(item.path).size === item.bytes && item.bytes > 0);
});

test('icons/ in the project are up to date with tools/make-icons.mjs', () => {
  for (const spec of ICON_SPECS) {
    const file = path.join(ROOT, 'icons', spec.file);
    assert.ok(fs.existsSync(file), `${spec.file} exists (run: node tools/make-icons.mjs)`);
    const decoded = decodePng(fs.readFileSync(file));
    assert.equal(decoded.width, spec.size);
    assert.equal(decoded.height, spec.size);
    const fresh = renderIcon(spec.size, { maskable: spec.maskable });
    let maxDiff = 0;
    for (let i = 0; i < fresh.length; i++) maxDiff = Math.max(maxDiff, Math.abs(fresh[i] - decoded.pixels[i]));
    assert.ok(maxDiff <= 1, `${spec.file} differs from the generator by ${maxDiff} (run: node tools/make-icons.mjs)`);
  }
  assert.equal(fs.readFileSync(path.join(ROOT, 'icons', 'icon.svg'), 'utf8'), iconSvg());
});

// ---------------------------------------------------------------------------------------------
// serve.mjs: pure helpers

test('contentTypeFor maps the app file types (case-insensitive) and falls back to octet-stream', () => {
  assert.equal(contentTypeFor('index.html'), 'text/html; charset=utf-8');
  assert.equal(contentTypeFor('js/main.js'), 'text/javascript; charset=utf-8');
  assert.equal(contentTypeFor('tools/serve.mjs'), 'text/javascript; charset=utf-8');
  assert.equal(contentTypeFor('C:\\obd\\MAIN.JS'), 'text/javascript; charset=utf-8');
  assert.equal(contentTypeFor('css/app.css'), 'text/css; charset=utf-8');
  assert.equal(contentTypeFor('package.json'), 'application/json; charset=utf-8');
  assert.equal(contentTypeFor('manifest.webmanifest'), 'application/manifest+json; charset=utf-8');
  assert.equal(contentTypeFor('icons/icon.svg'), 'image/svg+xml');
  assert.equal(contentTypeFor('icons/icon-192.png'), 'image/png');
  assert.equal(contentTypeFor('docs/ARCHITECTURE.md'), 'text/markdown; charset=utf-8');
  assert.equal(contentTypeFor('iniciar.bat'), 'application/octet-stream');
  assert.equal(contentTypeFor('Makefile'), 'application/octet-stream');
  assert.equal(contentTypeFor(undefined), 'application/octet-stream');
  assert.equal(contentTypeFor('x.constructor'), 'application/octet-stream', 'no prototype lookups');
  assert.ok(Object.isFrozen(MIME_TYPES));
});

test('parsePort accepts 0..65535 and rejects anything else', () => {
  assert.equal(parsePort(undefined), 8080);
  assert.equal(parsePort(''), 8080);
  assert.equal(parsePort('  '), 8080);
  assert.equal(parsePort(null, 1234), 1234);
  assert.equal(parsePort('8099'), 8099);
  assert.equal(parsePort(' 0 '), 0);
  assert.equal(parsePort(65535), 65535);
  for (const bad of ['65536', '-1', '80.5', 'abc', '8080x', '0x50', '1e3', '999999']) assert.equal(parsePort(bad), null, bad);
});

test('displayUrl prints localhost for loopback/wildcard addresses', () => {
  assert.equal(displayUrl('127.0.0.1', 8080), 'http://localhost:8080/');
  assert.equal(displayUrl('0.0.0.0', 8099), 'http://localhost:8099/');
  assert.equal(displayUrl('::1', 80), 'http://localhost:80/');
  assert.equal(displayUrl('192.168.0.10', 8080), 'http://192.168.0.10:8080/');
  assert.equal(displayUrl('fe80::1', 8080), 'http://[fe80::1]:8080/');
  assert.equal(PROJECT_ROOT, path.resolve(ROOT));
});

test('resolveRequestPath maps URLs inside the root and refuses traversal and Windows tricks', () => {
  const root = path.resolve(os.tmpdir(), 'obd-root');
  const ok = (url) => {
    const result = resolveRequestPath(root, url);
    assert.equal(result.ok, true, `${url} → ${JSON.stringify(result)}`);
    return result;
  };
  const status = (url) => resolveRequestPath(root, url).status;

  assert.equal(ok('/').filePath, root);
  assert.equal(ok('/').trailingSlash, true);
  assert.equal(ok('/js/main.js?v=2#x').filePath, path.join(root, 'js', 'main.js'));
  assert.equal(ok('/js/main.js?v=2').search, '?v=2');
  assert.equal(ok('/docs').trailingSlash, false);
  assert.equal(ok('/a%20b.txt').filePath, path.join(root, 'a b.txt'));
  assert.equal(ok('/js/../css/app.css').filePath, path.join(root, 'css', 'app.css'), 'normalized by the URL parser');
  assert.equal(ok('/../../windows/win.ini').filePath, path.join(root, 'windows', 'win.ini'), 'cannot climb above /');
  assert.equal(ok('/%2e%2e/%2E%2E/x.txt').filePath, path.join(root, 'x.txt'));
  assert.equal(ok('http://evil.example/js/main.js').filePath, path.join(root, 'js', 'main.js'), 'absolute-form');

  assert.equal(status('/..%2f..%2fsecret.txt'), 403, 'encoded slash traversal');
  assert.equal(status('/js/..%2F..%2F..%2Fsecret.txt'), 403);
  assert.equal(status('/..%5c..%5csecret.txt'), 403, 'encoded backslash');
  assert.equal(status('/C:/Windows/win.ini'), 403, 'drive letter');
  assert.equal(status('/C%3A%5CWindows%5Cwin.ini'), 403);
  assert.equal(status('/index.html::$DATA'), 403, 'NTFS alternate data stream');
  assert.equal(status('/index.html%00.png'), 400, 'NUL byte');
  assert.equal(status('/%E0%A4%A'), 400, 'malformed percent-encoding');
  assert.equal(status('/a%22b'), 400, 'invalid file name character');
  assert.equal(status('/a%3Fb'), 400);
  assert.equal(status(''), 400);
  assert.equal(status(`/${'a'.repeat(5000)}`), 400, 'too long');
  assert.equal(status('/.git/config'), 404, 'dotfiles are hidden');
  assert.equal(status('/.env'), 404);
  assert.equal(status('/sub/.hidden/x.js'), 404);
  assert.equal(status('/con'), 404, 'Windows device name');
  assert.equal(status('/js/NUL.js'), 404);
  assert.equal(status('/com1'), 404);
  assert.equal(status('/lpt9.txt'), 404);
  assert.equal(status('/index.html.'), 404, 'trailing dot alias');
  assert.equal(status('/index.html%20'), 404, 'trailing space alias');
  assert.equal(resolveRequestPath(root, undefined).status, 400);
});

// ---------------------------------------------------------------------------------------------
// serve.mjs: request handler against a temporary folder

class FakeResponse extends Writable {
  constructor() {
    super();
    this.statusCode = 0;
    this.headers = {};
    this.headersSent = false;
    this.chunks = [];
  }

  writeHead(status, headers = {}) {
    this.statusCode = status;
    for (const [key, value] of Object.entries(headers)) this.headers[key.toLowerCase()] = String(value);
    this.headersSent = true;
    return this;
  }

  _write(chunk, _encoding, callback) {
    this.chunks.push(Buffer.from(chunk));
    callback();
  }

  get body() {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

function makeSite() {
  const base = makeTempDir();
  const root = path.join(base, 'site');
  const write = (rel, content) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  write('index.html', '<!doctype html><title>raiz</title>');
  write('app.js', 'export const x = 1;\n');
  write('style.css', 'body{}');
  write('data.json', '{"ok":true}');
  write('manifest.webmanifest', '{}');
  write('icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  write('notes.md', '# Notas');
  write('blob.xyz', 'binário');
  write('sub/index.html', '<p>sub</p>');
  write('empty/.keep', '');
  write('.secret', 'segredo');
  write('.git/config', '[remote "origin"]');
  fs.writeFileSync(path.join(base, 'outside.txt'), 'fora da raiz');
  return { base, root };
}

async function request(handler, url, { method = 'GET', headers = {} } = {}) {
  const res = new FakeResponse();
  await handler({ method, url, headers }, res);
  return res;
}

test('handler serves files with MIME type, no-cache, nosniff, ETag and 304 revalidation', async () => {
  const { root } = makeSite();
  const handler = createRequestHandler({ root });

  const home = await request(handler, '/');
  assert.equal(home.statusCode, 200);
  assert.equal(home.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(home.headers['cache-control'], 'no-cache');
  assert.equal(home.headers['x-content-type-options'], 'nosniff');
  assert.equal(home.body, '<!doctype html><title>raiz</title>');

  const expectations = {
    '/app.js': 'text/javascript; charset=utf-8',
    '/style.css': 'text/css; charset=utf-8',
    '/data.json': 'application/json; charset=utf-8',
    '/manifest.webmanifest': 'application/manifest+json; charset=utf-8',
    '/icon.svg': 'image/svg+xml',
    '/notes.md': 'text/markdown; charset=utf-8',
    '/blob.xyz': 'application/octet-stream',
    '/index.html': 'text/html; charset=utf-8',
    '/app.js?v=123': 'text/javascript; charset=utf-8',
  };
  for (const [url, type] of Object.entries(expectations)) {
    const res = await request(handler, url);
    assert.equal(res.statusCode, 200, url);
    assert.equal(res.headers['content-type'], type, url);
  }

  const js = await request(handler, '/app.js');
  assert.equal(js.headers['content-length'], String(Buffer.byteLength('export const x = 1;\n')));
  assert.match(js.headers.etag, /^W\/"[0-9a-f]+-[0-9a-f]+"$/);
  assert.ok(js.headers['last-modified']);

  const head = await request(handler, '/app.js', { method: 'HEAD' });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['content-length'], js.headers['content-length']);

  const notModified = await request(handler, '/app.js', { headers: { 'if-none-match': `"x", ${js.headers.etag}` } });
  assert.equal(notModified.statusCode, 304);
  assert.equal(notModified.body, '');
  const strongForm = await request(handler, '/app.js', { headers: { 'if-none-match': js.headers.etag.slice(2) } });
  assert.equal(strongForm.statusCode, 304, 'weak comparison');
  const since = await request(handler, '/app.js', { headers: { 'if-modified-since': js.headers['last-modified'] } });
  assert.equal(since.statusCode, 304);
  const changed = await request(handler, '/app.js', { headers: { 'if-none-match': 'W/"0-0"' } });
  assert.equal(changed.statusCode, 200);
  const oldDate = await request(handler, '/app.js', { headers: { 'if-modified-since': 'Thu, 01 Jan 1998 00:00:00 GMT' } });
  assert.equal(oldDate.statusCode, 200);
});

test('handler: folders, missing files, hidden files, methods and traversal attempts', async () => {
  const { root } = makeSite();
  const logged = [];
  const handler = createRequestHandler({ root, log: (line) => logged.push(line) });

  const redirect = await request(handler, '/sub?x=1');
  assert.equal(redirect.statusCode, 301);
  assert.equal(redirect.headers.location, '/sub/?x=1');
  const sneaky = await request(handler, '/a/..//sub');
  assert.equal(sneaky.statusCode, 301);
  assert.equal(sneaky.headers.location, '/sub/', 'never a protocol-relative Location');

  const sub = await request(handler, '/sub/');
  assert.equal(sub.statusCode, 200);
  assert.equal(sub.body, '<p>sub</p>');

  const cases = [
    ['/empty/', 404], // no directory listing
    ['/missing.js', 404],
    ['/index.html/', 404],
    ['/.secret', 404],
    ['/.git/config', 404],
    ['/..%2foutside.txt', 403],
    ['/sub/..%5c..%5coutside.txt', 403],
    ['/../outside.txt', 404], // normalized to /outside.txt, which is not inside the root
    ['/%E0%A4%A', 400],
    ['/con', 404],
  ];
  for (const [url, status] of cases) {
    const res = await request(handler, url);
    assert.equal(res.statusCode, status, url);
    assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8', url);
    assert.ok(!res.body.includes('fora da raiz') && !res.body.includes('segredo') && !res.body.includes('remote'), url);
  }
  const notFound = await request(handler, '/missing.js');
  assert.equal(notFound.body, 'Arquivo não encontrado.\n');

  const post = await request(handler, '/app.js', { method: 'POST' });
  assert.equal(post.statusCode, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');
  const headMissing = await request(handler, '/missing.js', { method: 'HEAD' });
  assert.equal(headMissing.statusCode, 404);
  assert.equal(headMissing.body, '');
  assert.ok(logged.some((line) => line.startsWith('404 GET /missing.js')));
});

test('handler streams files above the buffer limit (chunked) and buffers smaller ones with an exact length', async () => {
  const root = makeTempDir();
  const big = 'x'.repeat(5000);
  fs.writeFileSync(path.join(root, 'big.js'), big);
  fs.writeFileSync(path.join(root, 'small.js'), 'let a;');
  const handler = createRequestHandler({ root, bufferLimit: 1024 });

  const streamed = await request(handler, '/big.js');
  assert.equal(streamed.statusCode, 200);
  assert.equal(streamed.headers['content-length'], undefined, 'no stale length when streaming');
  assert.equal(streamed.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(streamed.body, big);

  const head = await request(handler, '/big.js', { method: 'HEAD' });
  assert.equal(head.headers['content-length'], '5000');
  assert.equal(head.body, '');

  const small = await request(handler, '/small.js');
  assert.equal(small.headers['content-length'], '6');
  assert.equal(small.body, 'let a;');
});

test('handler answers 404 for "/" when there is no index.html', async () => {
  const root = makeTempDir();
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  const handler = createRequestHandler({ root });
  assert.equal((await request(handler, '/')).statusCode, 404);
  assert.equal((await request(handler, '/a.txt')).statusCode, 200);
});

test('handler refuses links (junctions/symlinks) that point outside the root', async (t) => {
  const { base, root } = makeSite();
  const outsideDir = path.join(base, 'outside-dir');
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'fora');
  try {
    fs.symlinkSync(outsideDir, path.join(root, 'escape'), 'junction');
  } catch (err) {
    t.skip(`links cannot be created here (${err.code})`);
    return;
  }
  const res = await request(createRequestHandler({ root }), '/escape/secret.txt');
  assert.equal(res.statusCode, 403);
  assert.ok(!res.body.includes('fora'));
});

test('handler does not expose hidden folders through Windows 8.3 short names', async (t) => {
  const { root } = makeSite();
  if (!fs.existsSync(path.join(root, 'GIT~1', 'config'))) {
    t.skip('8.3 short names are not generated on this volume');
    return;
  }
  const res = await request(createRequestHandler({ root }), '/GIT~1/config');
  assert.equal(res.statusCode, 404);
  assert.ok(!res.body.includes('remote'));
});

test('handler never rejects, even with broken request objects', async () => {
  const handler = createRequestHandler({ root: makeTempDir() });
  const res = new FakeResponse();
  await handler({ method: undefined, url: undefined, headers: undefined }, res);
  assert.ok([200, 404].includes(res.statusCode));
  const weird = new FakeResponse();
  await handler({ method: 'GET', url: 42, headers: null }, weird);
  assert.ok(weird.statusCode >= 200);
});

// ---------------------------------------------------------------------------------------------
// Launcher and GitHub Pages marker

test('iniciar.bat is ASCII-only, CRLF, checks for node and starts tools\\serve.mjs', () => {
  const bytes = fs.readFileSync(path.join(ROOT, 'iniciar.bat'));
  assert.ok(bytes.every((b) => b < 128), 'ASCII only (console code pages differ)');
  const text = bytes.toString('latin1');
  if (process.platform === 'win32') {
    assert.equal(/(^|[^\r])\n/.test(text), false, 'CRLF line endings');
  }
  assert.match(text, /where node/i);
  assert.match(text, /https:\/\/nodejs\.org\//);
  assert.match(text, /node tools\\serve\.mjs/);
  assert.match(text, /chrome\.exe/);
  assert.match(text, /msedge\.exe/);
  assert.match(text, /set "PORTA=8080"/);
  assert.match(text, /http:\/\/localhost:%PORTA%\//);
});

test('.nojekyll exists for GitHub Pages', () => {
  assert.ok(fs.existsSync(path.join(ROOT, '.nojekyll')));
});
