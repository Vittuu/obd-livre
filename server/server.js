#!/usr/bin/env node
/**
 * OBD Livre API — entry point (pure Node 22+, no dependencies). See docs/API.md.
 *
 *   node server/server.js        → http://0.0.0.0:8642/api/v1 (reachable from the phone on the LAN)
 *
 * Environment: PORT (8642), HOST (0.0.0.0), OBD_API_TOKEN (overrides the token in config.json),
 * OBD_API_DATA (data folder, default server/data; relative paths start at the project folder) and
 * OBD_API_PUBLIC_URL (the address the phone and the bot use, when the server sits behind Docker and
 * Tailscale Serve: see deploy/docker and docs/SERVIDOR.md; the banner then shows only that address).
 * On the first run a random token is created, saved to <data>/config.json and printed once.
 *
 * Importing this module starts nothing: tests call startServer() in-process.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHandler, storeTrip } from './api.js';
import { API_BASE_PATH, API_VERSION } from './openapi.js';
import { openLiveTrips } from './readings.js';
import { CorruptDatabaseError, fileTimestamp, openStore, renameWithRetry, writeFileAtomic } from './store.js';

/** Project folder (parent of server/). */
export const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const DEFAULT_DATA_DIR = path.join(REPO_ROOT, 'server', 'data');
/** Not 8787: RStudio Server and other local tools (Helm, on the user's PC) already use it. */
export const DEFAULT_PORT = 8642;
export const DEFAULT_HOST = '0.0.0.0';
export const CONFIG_FILE = 'config.json';

/** Time given to in-flight requests on shutdown before connections are cut. */
const SHUTDOWN_GRACE_MS = 5000;
const SHORT_TOKEN = 16;

/** A configuration problem with a pt-BR message for the terminal. */
export class ConfigError extends Error {}

/**
 * Parses a port number.
 * @param {unknown} value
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
 * Problem with a token, in pt-BR, or null when it is usable in an `Authorization: Bearer` header.
 * @param {unknown} token
 * @returns {string|null}
 */
export function checkToken(token) {
  if (typeof token !== 'string' || token === '') return 'o token está vazio.';
  if (token.length > 512) return 'o token passa de 512 caracteres.';
  if (!/^[\x21-\x7e]+$/.test(token)) return 'use só letras sem acento, números e símbolos, sem espaços.';
  return null;
}

/**
 * Parses OBD_API_PUBLIC_URL, the address the phone and the bot use when the server sits behind a proxy
 * (Tailscale Serve in front of a Docker container). A trailing "/" or "/api/v1" is dropped.
 * @param {unknown} value
 * @returns {string|null} e.g. "https://servidor.exemplo.ts.net:8642", or null when empty
 * @throws {ConfigError} when it is not a plain http(s) address
 */
export function parsePublicUrl(value) {
  const text = String(value ?? '').trim();
  if (text === '') return null;
  let url = null;
  try {
    url = new URL(text);
  } catch {
    // reported below
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new ConfigError(
      `OBD_API_PUBLIC_URL inválido: "${text.slice(0, 200)}". Use só o endereço, como https://servidor.exemplo.ts.net:8642`,
    );
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith(API_BASE_PATH)) pathname = pathname.slice(0, -API_BASE_PATH.length);
  return `${url.origin}${pathname}`;
}

/**
 * Reads the configuration from environment variables.
 * @param {Record<string, string|undefined>} [env=process.env]
 * @returns {{ port: number, host: string, dataDir: string, token: string|null, publicUrl: string|null }}
 *   token null = use config.json; publicUrl null = show the local addresses in the banner
 * @throws {ConfigError} with a pt-BR message
 */
export function resolveConfig(env = process.env) {
  const port = parsePort(env.PORT);
  if (port === null) throw new ConfigError(`Valor inválido em PORT: "${env.PORT}". Use um número de 0 a 65535.`);
  const host = String(env.HOST ?? '').trim() || DEFAULT_HOST;
  const dataText = String(env.OBD_API_DATA ?? '').trim();
  const dataDir = dataText ? path.resolve(REPO_ROOT, dataText) : DEFAULT_DATA_DIR;
  const tokenText = String(env.OBD_API_TOKEN ?? '').trim();
  if (tokenText) {
    const problem = checkToken(tokenText);
    if (problem) throw new ConfigError(`OBD_API_TOKEN inválido: ${problem}`);
  }
  const publicUrl = parsePublicUrl(env.OBD_API_PUBLIC_URL);
  return { port, host, dataDir, token: tokenText || null, publicUrl };
}

/** Letters and digits that cannot be mistaken for one another on a phone keyboard (no 0/o, 1/l/i). */
const TOKEN_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

/**
 * A new access token in five groups of four, like "k7xq-m2pv-9fzr-4tbn-wq8h": about 99 bits of
 * randomness, and easy to type on the phone (lowercase, no look-alike characters).
 * @returns {string}
 */
export function newToken() {
  const groups = [];
  for (let group = 0; group < 5; group++) {
    let part = '';
    for (let i = 0; i < 4; i++) part += TOKEN_ALPHABET[crypto.randomInt(TOKEN_ALPHABET.length)];
    groups.push(part);
  }
  return groups.join('-');
}

/**
 * Loads the access token from <dataDir>/config.json, creating it on the first run
 * (see newToken: easy to type on a phone). An unreadable config.json is kept as config.json.corrupt-<timestamp>
 * and replaced by a new token.
 * @param {string} dataDir
 * @param {{ log?: (line: string) => void }} [options]
 * @returns {Promise<{ token: string, created: boolean, file: string }>}
 */
export async function loadOrCreateToken(dataDir, { log = () => {} } = {}) {
  const file = path.join(dataDir, CONFIG_FILE);
  let text = null;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (text !== null) {
    let config = null;
    try {
      config = JSON.parse(text.replace(/^﻿/, ''));
    } catch {
      // handled below
    }
    const token = typeof config?.token === 'string' ? config.token.trim() : '';
    if (checkToken(token) === null) return { token, created: false, file };
    const backup = `${file}.corrupt-${fileTimestamp()}`;
    await renameWithRetry(file, backup);
    log(`Atenção: ${file} não tinha um token válido. Ele foi guardado como ${backup} e um token novo foi criado.`);
  }
  const token = newToken();
  await fsp.mkdir(dataDir, { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify({ token, createdAt: new Date().toISOString() }, null, 2)}\n`);
  return { token, created: true, file };
}

/**
 * Starts the API server.
 * @param {{ port?: number, host?: string, dataDir?: string, token?: string|null,
 *   log?: (line: string) => void, clock?: { now: () => number, setTimeout: Function, clearTimeout: Function } }} [options]
 *   port 0 picks a free port; without `token` the one in <dataDir>/config.json is used (created on the
 *   first run); `log` gets warnings and one line per request; `clock` (tests) drives the receipt times
 *   and the closing of idle trips (default: the real clock).
 * @returns {Promise<{ url: string, port: number, host: string, token: string, tokenCreated: boolean,
 *   dataDir: string, server: import('node:http').Server, live: import('./readings.js').LiveTrips,
 *   close: () => Promise<void> }>}
 *   `url` is the API base (e.g. http://127.0.0.1:8642/api/v1); `close()` stops accepting connections,
 *   lets in-flight requests finish (up to 5 s) and waits for pending writes. Rejects with the listen
 *   error (err.code 'EADDRINUSE', 'EACCES', …) or a data-folder error.
 */
export async function startServer({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  dataDir = DEFAULT_DATA_DIR,
  token = null,
  log = (line) => console.log(line),
  clock = null,
} = {}) {
  const dir = path.resolve(dataDir);
  await fsp.mkdir(dir, { recursive: true });
  let tokenCreated = false;
  if (token === null || token === undefined || token === '') {
    const loaded = await loadOrCreateToken(dir, { log });
    token = loaded.token;
    tokenCreated = loaded.created;
  } else {
    const problem = checkToken(token);
    if (problem) throw new ConfigError(`Token inválido: ${problem}`);
  }

  const store = await openStore(dir, { log });
  const now = clock ? () => clock.now() : Date.now;
  const live = await openLiveTrips(dir, {
    writeTrip: (record) => storeTrip(store, record, now),
    now,
    timers: clock ?? globalThis,
    log,
  });
  const handler = createHandler({ store, token, version: API_VERSION, live, log, now });
  const server = http.createServer();
  server.headersTimeout = 20_000;
  server.requestTimeout = 60_000;

  let active = 0;
  let whenIdle = null;
  server.on('request', (req, res) => {
    active++;
    res.once('close', () => {
      active--;
      if (active === 0 && whenIdle) whenIdle();
    });
    void handler(req, res);
  });

  await listen(server, port, host);
  server.on('error', (err) => log(`Erro no servidor: ${err?.message ?? err}`));
  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;

  let closing = null;
  const close = () => {
    closing ??= (async () => {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
        const cut = () => server.closeAllConnections();
        if (active === 0) {
          cut();
        } else {
          whenIdle = cut;
          setTimeout(cut, SHUTDOWN_GRACE_MS).unref();
        }
      });
      await live.close();
      await store.flush();
    })();
    return closing;
  };

  return {
    url: `http://${connectHost(host)}:${actualPort}${API_BASE_PATH}`,
    port: actualPort,
    host,
    token,
    tokenCreated,
    dataDir: dir,
    server,
    live,
    close,
  };
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/** Address a local client can connect to for a bind address (wildcards → loopback). */
function connectHost(host) {
  if (host === '' || host === '0.0.0.0') return '127.0.0.1';
  if (host === '::') return '[::1]';
  return host.includes(':') ? `[${host}]` : host;
}

/**
 * IPv4 addresses of this machine with their interface names: home-network ranges first (192.168.x.x,
 * then 10.x, then 172.16–31.x), Tailscale last.
 * @returns {{ address: string, name: string }[]}
 */
export function lanAddresses(interfaces = os.networkInterfaces()) {
  const rank = ({ address }) => {
    if (address.startsWith('192.168.')) return 0;
    if (address.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 2;
    return isTailscaleAddress(address) ? 4 : 3;
  };
  const addresses = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if ((entry.family === 'IPv4' || entry.family === 4) && !entry.internal) addresses.push({ address: entry.address, name });
    }
  }
  return addresses.sort((a, b) => rank(a) - rank(b));
}

/** Tailscale gives each device an address in 100.64.0.0/10. */
export function isTailscaleAddress(address) {
  const match = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(address);
  return match !== null && Number(match[1]) >= 64 && Number(match[1]) <= 127;
}

/**
 * Message for a port that is already taken: another window of this API, or another program.
 * @param {number} port
 * @param {{ probe?: (port: number) => Promise<boolean> }} [options] probe: does an OBD Livre API answer there?
 * @returns {Promise<string>}
 */
export async function describeBusyPort(port, { probe = isObdLivreApi } = {}) {
  if (await probe(port)) {
    return [
      `A OBD Livre API já está aberta em outra janela, na porta ${port}.`,
      'Use a que está aberta, ou feche-a e tente de novo.',
    ].join('\n');
  }
  const other = port === 8650 ? 8651 : 8650;
  return [
    `Outro programa deste computador já usa a porta ${port}.`,
    'Escolha outra porta para a OBD Livre API: abra o iniciar-api.bat no Bloco de Notas e troque a linha',
    `  rem set "PORT=${DEFAULT_PORT}"`,
    'por',
    `  set "PORT=${other}"`,
    `(ou, no PowerShell, rode $env:PORT=${other} antes de iniciar). Depois use a porta nova no endereço do app e do bot.`,
  ].join('\n');
}

/** Whether an OBD Livre API answers on 127.0.0.1:<port>. */
async function isObdLivreApi(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${API_BASE_PATH}/health`, { signal: AbortSignal.timeout(1500) });
    const body = await res.json();
    return body?.service === 'obd-livre-api';
  } catch {
    return false;
  }
}

function isLoopback(host) {
  return host === 'localhost' || host === '::1' || host.startsWith('127.');
}

function describeStartError(err, { host, port, dataDir }) {
  if (err instanceof ConfigError || err instanceof CorruptDatabaseError) return err.message;
  if (err?.syscall === 'listen') {
    switch (err.code) {
      case 'EADDRINUSE':
        return [
          `A porta ${port} já está em uso, por outra janela da OBD Livre API ou por outro programa.`,
          'Para usar outra porta: set PORT=8650 (cmd) ou $env:PORT=8650 (PowerShell) antes de iniciar.',
        ].join('\n');
      case 'EACCES':
        return `Sem permissão para usar a porta ${port}. Tente outra, por exemplo 8650.`;
      case 'EADDRNOTAVAIL':
      case 'ENOTFOUND':
        return `O endereço ${host} não existe neste computador. Use 0.0.0.0 (rede local) ou 127.0.0.1 (só este computador).`;
      default:
        return `Não foi possível abrir a porta ${port}: ${err.message}`;
    }
  }
  if (err?.path || err?.syscall) {
    const why =
      err.code === 'EEXIST' || err.code === 'ENOTDIR'
        ? 'o caminho existe, mas não é uma pasta'
        : err.code === 'EACCES' || err.code === 'EPERM'
          ? 'sem permissão para gravar nela'
          : err.message;
    return `Não foi possível usar a pasta de dados ${dataDir}: ${why}. Confira OBD_API_DATA.`;
  }
  return `Não foi possível iniciar o servidor: ${err?.stack ?? err}`;
}

function printTokenBanner(handle, file) {
  const rule = '='.repeat(72);
  console.log(
    [
      '',
      `  ${rule}`,
      '   PRIMEIRA EXECUÇÃO: token de acesso criado',
      `  ${rule}`,
      `   Token: ${handle.token}`,
      `   Guardado em: ${file}`,
      '',
      '   Use este mesmo token:',
      '    - no app OBD Livre: Ajustes → Integração;',
      '    - no bot: cabeçalho "Authorization: Bearer <token>".',
      '',
      '   Não publique este token: ele dá acesso total aos seus dados.',
      '   Para trocar, apague o config.json e reinicie o servidor (ou defina OBD_API_TOKEN).',
      `  ${rule}`,
    ].join('\n'),
  );
}

function printReadyBanner(handle, config) {
  const base = (hostname) => `http://${hostname}:${handle.port}${API_BASE_PATH}`;
  const lines = ['', `  OBD Livre API ${API_VERSION} no ar.`];
  const wildcard = config.host === '0.0.0.0' || config.host === '::';
  let spec = `${base(wildcard ? '127.0.0.1' : connectHost(config.host))}/openapi.json`;
  if (config.publicUrl) {
    // Behind Docker and Tailscale Serve the container's own addresses would mislead: show only the
    // address the phone and the bot really use.
    lines.push(
      `   Endereço do app:   ${config.publicUrl}  (Ajustes → Integração)`,
      `   Endereço do bot:   ${config.publicUrl}${API_BASE_PATH}`,
    );
    spec = `${config.publicUrl}${API_BASE_PATH}/openapi.json`;
  } else {
    pushLocalAddresses(lines, base, config, wildcard);
  }
  lines.push(
    `   Especificação:     ${spec}`,
    `   Dados:             ${handle.dataDir}`,
    config.token
      ? '   Token:             definido na variável OBD_API_TOKEN'
      : `   Token:             em ${path.join(handle.dataDir, CONFIG_FILE)} (campo "token")`,
    '',
  );
  // In a container this text is only read through "docker logs", where Ctrl+C stops the log view,
  // not the server.
  if (!config.publicUrl) lines.push('  Para parar, pressione Ctrl+C ou feche esta janela.', '');
  console.log(lines.join('\n'));
}

/** Banner lines with the addresses of this machine (the server runs straight on the PC). */
function pushLocalAddresses(lines, base, config, wildcard) {
  // 127.0.0.1, not "localhost": on Windows "localhost" resolves to ::1 first, where this server
  // (IPv4) does not listen, and some clients do not retry on IPv4.
  if (wildcard || isLoopback(config.host)) lines.push(`   Neste computador:  ${base('127.0.0.1')}  (use este no bot)`);
  if (wildcard) {
    const lan = lanAddresses();
    if (lan.length === 0) {
      lines.push('   Na rede local:     nenhum endereço de rede encontrado (o computador está conectado?)');
    } else {
      const width = Math.max(...lan.map(({ address }) => base(address).length));
      lan.forEach(({ address, name }, index) =>
        lines.push(`   ${index === 0 ? 'Na rede local:    ' : '                  '} ${base(address).padEnd(width)}  (${name})`),
      );
      lines.push('                      No app do celular, use o endereço da rede Wi-Fi (em geral o 192.168.x.x).');
      if (lan.some(({ address }) => isTailscaleAddress(address))) {
        lines.push('                      Com o Tailscale também no celular, o endereço 100.x funciona fora de casa.');
      }
      if (process.platform === 'win32') {
        lines.push(
          '                      Se o celular não conectar pelo Wi-Fi: no Windows, a rede precisa estar como',
          '                      "Rede privada" e o Node.js liberado no firewall para redes privadas.',
        );
      }
    }
  } else if (isLoopback(config.host)) {
    lines.push(`   Atenção: com HOST=${config.host} o celular não alcança o servidor. Use HOST=0.0.0.0 para a rede local.`);
  } else {
    lines.push(`   Endereço:          ${base(config.host.includes(':') ? `[${config.host}]` : config.host)}`);
  }
}

function timestampedLog(line) {
  const time = new Date().toLocaleTimeString('pt-BR', { hour12: false });
  console.log(`  [${time}] ${line}`);
}

/**
 * Exit code for a startup problem already explained on screen (busy port, bad config, damaged data,
 * old Node.js): iniciar-api.bat restarts the server only after an unexpected exit (code 1).
 */
export const EXIT_STARTUP_ERROR = 2;

/** Oldest Node.js major version the server runs on (ES2023 arrays, fetch, AbortSignal.timeout…). */
export const MIN_NODE_MAJOR = 22;

/**
 * pt-BR message when this Node.js is too old for the server, else null.
 * @param {string} [version=process.versions.node]
 * @returns {string|null}
 */
export function nodeVersionProblem(version = process.versions.node) {
  const major = Number(String(version).split('.')[0]);
  if (Number.isFinite(major) && major >= MIN_NODE_MAJOR) return null;
  return (
    `A OBD Livre API precisa do Node.js ${MIN_NODE_MAJOR} ou mais novo, e este computador tem o ${version}. ` +
    'Instale a versão LTS em https://nodejs.org/ e abra o servidor de novo.'
  );
}

async function main() {
  const tooOld = nodeVersionProblem();
  if (tooOld) {
    console.error(tooOld);
    process.exitCode = EXIT_STARTUP_ERROR;
    return;
  }
  let config;
  try {
    config = resolveConfig(process.env);
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : String(err));
    process.exitCode = EXIT_STARTUP_ERROR;
    return;
  }
  let handle;
  try {
    handle = await startServer({ ...config, log: timestampedLog });
  } catch (err) {
    const busy = err?.syscall === 'listen' && err.code === 'EADDRINUSE';
    console.error(busy ? await describeBusyPort(config.port) : describeStartError(err, config));
    process.exitCode = EXIT_STARTUP_ERROR;
    return;
  }
  if (handle.tokenCreated) printTokenBanner(handle, path.join(handle.dataDir, CONFIG_FILE));
  else if (config.token && config.token.length < SHORT_TOKEN) {
    console.log(`  Atenção: o token em OBD_API_TOKEN é curto (menos de ${SHORT_TOKEN} caracteres); prefira um mais longo.`);
  }
  printReadyBanner(handle, config);

  let stopping = false;
  const shutdown = () => {
    if (stopping) {
      process.exit(1); // second Ctrl+C: stop now
    }
    stopping = true;
    console.log('  Encerrando o servidor…');
    const force = setTimeout(() => {
      console.error('  O encerramento demorou demais; saindo assim mesmo.');
      process.exit(1);
    }, SHUTDOWN_GRACE_MS + 2000);
    force.unref();
    handle.close().then(
      () => process.exit(0),
      (err) => {
        console.error(`  Erro ao encerrar: ${err?.message ?? err}`);
        process.exit(1);
      },
    );
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])]) {
    process.on(signal, shutdown);
  }
}

function isMainModule() {
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    let resolved = path.resolve(entry);
    try {
      resolved = fs.realpathSync(resolved);
    } catch {
      // keep the unresolved path
    }
    const a = pathToFileURL(resolved).href;
    const b = import.meta.url;
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main();
}
