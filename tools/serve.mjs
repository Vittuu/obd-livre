#!/usr/bin/env node
/**
 * OBD Livre — small static file server for local use (pure Node, no dependencies).
 *
 *   node tools/serve.mjs                         → http://localhost:8080/
 *   PORT=8099 node tools/serve.mjs               (cmd: set PORT=8099 · PowerShell: $env:PORT=8099)
 *   HOST=0.0.0.0 node tools/serve.mjs            (LAN; browsers then require HTTPS for the PWA features)
 *
 * Serves the project folder on 127.0.0.1 — localhost is a secure context, so the service worker,
 * Web Serial and Web Bluetooth work — with correct MIME types, `Cache-Control: no-cache`, ETag/304
 * revalidation, GET/HEAD only, no directory listings, no dotfiles (.git…) and protection against
 * path traversal (encoded separators, Windows device names, 8.3 aliases, symlinks/junctions).
 *
 * The module can also be imported (tests do): nothing starts on import.
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

/** Folder served by default: the project root (parent of tools/). */
export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8080;

/** Content-Type by lowercase file extension. */
export const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
});

const FALLBACK_TYPE = 'application/octet-stream';
const MAX_URL_LENGTH = 4096;
const DEFAULT_BUFFER_LIMIT = 8 * 1024 * 1024;
/** Reserved DOS device names (with or without extension) that Windows maps to devices in any folder. */
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
/** Characters that are invalid in Windows file names (plus control characters). */
const INVALID_NAME_CHARS = /[<>:"|?*\\\u0000-\u001f]/;

const MESSAGES = Object.freeze({
  400: 'Requisição inválida.',
  403: 'Acesso negado.',
  404: 'Arquivo não encontrado.',
  405: 'Método não permitido. Use GET ou HEAD.',
  500: 'Erro interno do servidor.',
});

/**
 * Content-Type for a file path, from its extension (case-insensitive).
 * @param {string} filePath
 * @returns {string} e.g. 'text/javascript; charset=utf-8'; 'application/octet-stream' when unknown
 */
export function contentTypeFor(filePath) {
  const ext = path.extname(String(filePath ?? '')).toLowerCase();
  return Object.prototype.hasOwnProperty.call(MIME_TYPES, ext) ? MIME_TYPES[ext] : FALLBACK_TYPE;
}

/**
 * Parses the PORT environment value.
 * @param {string|number|undefined|null} value
 * @param {number} [fallback=DEFAULT_PORT] used when value is empty/undefined
 * @returns {number|null} 0..65535 (0 = any free port), or null when invalid
 */
export function parsePort(value, fallback = DEFAULT_PORT) {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim();
  if (text === '') return fallback;
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port <= 65535 ? port : null;
}

/**
 * Maps a request URL to a file path inside `rootDir` without touching the disk.
 * Rejects malformed URLs (400), traversal attempts and Windows-special names (403) and hidden
 * files/folders such as .git (404).
 * @param {string} rootDir absolute folder being served
 * @param {string} requestUrl `req.url` (origin-form like '/js/main.js?x=1', or absolute-form)
 * @returns {{ ok: true, filePath: string, pathname: string, search: string, trailingSlash: boolean }
 *   | { ok: false, status: 400|403|404, message: string }}
 */
export function resolveRequestPath(rootDir, requestUrl) {
  if (typeof requestUrl !== 'string' || requestUrl.length === 0 || requestUrl.length > MAX_URL_LENGTH) return fail(400);
  let url;
  try {
    url = new URL(requestUrl, 'http://localhost'); // also normalizes '.', '..', '%2e%2e' and '\'
  } catch {
    return fail(400);
  }
  let decoded;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return fail(400); // malformed percent-encoding
  }
  if (decoded.includes('\0')) return fail(400);
  const segments = decoded.split('/').filter((segment) => segment.length > 0);
  for (const segment of segments) {
    const problem = checkSegment(segment);
    if (problem) return fail(problem);
  }
  const root = path.resolve(rootDir);
  const filePath = path.join(root, ...segments);
  if (!isInside(root, filePath)) return fail(403);
  return { ok: true, filePath, pathname: url.pathname, search: url.search, trailingSlash: decoded.endsWith('/') };
}

/** @returns {0|400|403|404} 0 when the path segment is acceptable */
function checkSegment(segment) {
  if (segment === '.' || segment === '..') return 403; // only reachable through encoded separators
  if (segment.includes('\\') || segment.includes(':')) return 403; // encoded separators, drives, NTFS streams
  if (INVALID_NAME_CHARS.test(segment)) return 400;
  if (segment.startsWith('.')) return 404; // dotfiles: .git, .env, .nojekyll …
  if (/[. ]$/.test(segment)) return 404; // Windows silently strips trailing dots/spaces (aliasing)
  if (WINDOWS_DEVICE_NAME.test(segment)) return 404;
  return 0;
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function fail(status) {
  return { ok: false, status, message: MESSAGES[status] };
}

/**
 * Creates the request handler (usable with http.createServer or with fake req/res objects).
 * @param {{ root?: string, log?: (line: string) => void, bufferLimit?: number }} [options]
 *   root: folder to serve (default PROJECT_ROOT); log: receives one line per 4xx/5xx response;
 *   bufferLimit: files up to this many bytes (default 8 MiB) are read whole and sent with an exact
 *   Content-Length, larger ones are streamed (chunked).
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 *   never rejects
 */
export function createRequestHandler({ root = PROJECT_ROOT, log = () => {}, bufferLimit = DEFAULT_BUFFER_LIMIT } = {}) {
  const rootDir = path.resolve(root);
  let realRootPromise = null;
  const realRoot = () => {
    if (!realRootPromise) realRootPromise = fsp.realpath(rootDir).catch(() => rootDir);
    return realRootPromise;
  };

  return async function handleRequest(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    const rawUrl = typeof req.url === 'string' ? req.url : '/';
    const send = (status, extraHeaders) => {
      if (status >= 400) safeLog(log, `${status} ${method} ${rawUrl.slice(0, 200)}`);
      sendText(res, status, MESSAGES[status] || '', method, extraHeaders);
    };
    try {
      if (method !== 'GET' && method !== 'HEAD') return send(405, { Allow: 'GET, HEAD' });

      const target = resolveRequestPath(rootDir, rawUrl);
      if (!target.ok) return send(target.status);

      let filePath = target.filePath;
      let stat = await statOrNull(filePath);
      if (!stat) return send(404);
      if (stat.isDirectory()) {
        if (!target.trailingSlash) {
          // Redirect so relative URLs inside the page resolve against the folder. Leading slashes are
          // collapsed so the Location can never become protocol-relative ('//other-host/').
          return redirect(res, `/${target.pathname.replace(/^\/+/, '')}/${target.search}`, method);
        }
        filePath = path.join(filePath, 'index.html');
        stat = await statOrNull(filePath);
        if (!stat) return send(404); // no directory listings
      } else if (target.trailingSlash) {
        return send(404); // '/file.js/' is not a folder
      }
      if (!stat.isFile()) return send(404); // devices, pipes, sockets

      // Resolve symlinks, junctions and 8.3 short names (GIT~1 → .git) and re-check the real path.
      const realFile = await fsp.realpath(filePath).catch(() => null);
      const rootReal = await realRoot();
      if (!realFile || !isInside(rootReal, realFile)) return send(403);
      const relative = path.relative(rootReal, realFile);
      if (relative.split(path.sep).some((segment) => segment.startsWith('.'))) return send(404);

      const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      const lastModified = new Date(Math.floor(stat.mtimeMs / 1000) * 1000).toUTCString();
      const cacheHeaders = {
        'Cache-Control': 'no-cache',
        ETag: etag,
        'Last-Modified': lastModified,
        'X-Content-Type-Options': 'nosniff',
      };
      if (isNotModified(req.headers || {}, etag, stat.mtimeMs)) {
        res.writeHead(304, cacheHeaders);
        res.end();
        return;
      }
      const type = contentTypeFor(realFile); // real name: an 8.3 alias (PACKAG~1.JSO) keeps the right type
      if (method === 'HEAD') {
        res.writeHead(200, { ...cacheHeaders, 'Content-Type': type, 'Content-Length': stat.size });
        res.end();
        return;
      }
      if (stat.size <= bufferLimit) {
        // Read first, then send: Content-Length always matches the body, even if an editor is rewriting
        // the file right now (a stale length would leave the browser waiting for bytes that never come).
        let body;
        try {
          body = await fsp.readFile(filePath);
        } catch (err) {
          if (err && (err.code === 'ENOENT' || err.code === 'EISDIR')) return send(404); // vanished meanwhile
          throw err;
        }
        res.writeHead(200, { ...cacheHeaders, 'Content-Type': type, 'Content-Length': body.length });
        res.end(body);
        return;
      }
      // Large files are streamed without Content-Length (chunked), for the same reason.
      res.writeHead(200, { ...cacheHeaders, 'Content-Type': type });
      await pipeline(fs.createReadStream(filePath), res);
    } catch (err) {
      if (!res.headersSent) {
        safeLog(log, `500 ${method} ${rawUrl.slice(0, 200)} (${err && err.message ? err.message : err})`);
        sendText(res, 500, MESSAGES[500], method);
      } else if (typeof res.destroy === 'function') {
        res.destroy(); // client went away mid-transfer, or the file vanished
      }
    }
  };
}

async function statOrNull(filePath) {
  try {
    return await fsp.stat(filePath);
  } catch {
    return null;
  }
}

function isNotModified(headers, etag, mtimeMs) {
  const ifNoneMatch = headers['if-none-match'];
  if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim() !== '') {
    const wanted = etag.replace(/^W\//, '');
    return ifNoneMatch.split(',').some((tag) => {
      const t = tag.trim();
      return t === '*' || t.replace(/^W\//, '') === wanted;
    });
  }
  const ifModifiedSince = headers['if-modified-since'];
  if (typeof ifModifiedSince === 'string' && ifModifiedSince.trim() !== '') {
    const since = Date.parse(ifModifiedSince);
    return Number.isFinite(since) && Math.floor(mtimeMs / 1000) * 1000 <= since;
  }
  return false;
}

function sendText(res, status, message, method, extraHeaders = {}) {
  const body = Buffer.from(message ? `${message}\n` : '', 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(method === 'HEAD' ? undefined : body);
}

function redirect(res, location, method) {
  const body = Buffer.from(`${location}\n`, 'utf8');
  res.writeHead(301, {
    Location: location,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
  });
  res.end(method === 'HEAD' ? undefined : body);
}

function safeLog(log, line) {
  try {
    log(line);
  } catch {
    // logging must never break a response
  }
}

/**
 * URL to print/open for a bound address ('localhost' for loopback and wildcard addresses).
 * @param {string} host
 * @param {number} port
 * @returns {string}
 */
export function displayUrl(host, port) {
  const h = String(host || '').trim();
  if (h === '' || h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '0.0.0.0' || h === '::') {
    return `http://localhost:${port}/`;
  }
  return h.includes(':') ? `http://[${h}]:${port}/` : `http://${h}:${port}/`;
}

/**
 * Starts the server.
 * @param {{ root?: string, host?: string, port?: number, log?: (line: string) => void }} [options]
 *   port 0 picks a free port.
 * @returns {Promise<{ server: import('node:http').Server, port: number, url: string, close: () => Promise<void> }>}
 *   rejects with the listen error (err.code 'EADDRINUSE', 'EACCES', …)
 */
export function startServer({ root = PROJECT_ROOT, host = DEFAULT_HOST, port = DEFAULT_PORT, log = () => {} } = {}) {
  const handler = createRequestHandler({ root, log });
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      server.on('error', (err) => safeLog(log, `Erro no servidor: ${err && err.message ? err.message : err}`));
      const address = server.address();
      const actualPort = address && typeof address === 'object' ? address.port : port;
      resolve({ server, port: actualPort, url: displayUrl(host, actualPort), close: () => closeServer(server) });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => resolve());
  });
}

function describeListenError(err, host, port) {
  switch (err && err.code) {
    case 'EADDRINUSE':
      return [
        `A porta ${port} já está em uso.`,
        'O OBD Livre provavelmente já está aberto em outra janela: use-o, ou feche aquela janela e tente de novo.',
        'Para usar outra porta: set PORT=8081 (cmd) ou $env:PORT=8081 (PowerShell) antes de iniciar.',
      ].join('\n');
    case 'EACCES':
      return `Sem permissão para usar a porta ${port}. Tente outra porta, por exemplo 8081.`;
    case 'EADDRNOTAVAIL':
      return `O endereço ${host} não existe neste computador. Use 127.0.0.1.`;
    default:
      return `Não foi possível iniciar o servidor: ${err && err.message ? err.message : err}`;
  }
}

function isLoopback(host) {
  return ['127.0.0.1', 'localhost', '::1'].includes(String(host).trim());
}

async function main() {
  const port = parsePort(process.env.PORT, DEFAULT_PORT);
  if (port === null) {
    console.error(`Valor inválido em PORT: "${process.env.PORT}". Use um número entre 0 e 65535.`);
    process.exitCode = 1;
    return;
  }
  const host = String(process.env.HOST || '').trim() || DEFAULT_HOST;
  let handle;
  try {
    handle = await startServer({ root: PROJECT_ROOT, host, port, log: (line) => console.log(`  ${line}`) });
  } catch (err) {
    console.error(describeListenError(err, host, port));
    process.exitCode = 1;
    return;
  }
  console.log('');
  console.log(`  OBD Livre rodando em ${handle.url}`);
  console.log(`  Pasta servida: ${PROJECT_ROOT}`);
  if (!isLoopback(host)) {
    console.log('  Atenção: fora do localhost o navegador só libera service worker, Web Serial e Bluetooth com HTTPS.');
  }
  console.log('  Para parar o servidor, feche esta janela ou pressione Ctrl+C.');
  console.log('');

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const force = setTimeout(() => process.exit(0), 2000);
    force.unref();
    handle.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (process.platform === 'win32') process.on('SIGBREAK', shutdown);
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
  main();
}
