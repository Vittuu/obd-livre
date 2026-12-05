#!/usr/bin/env node
/**
 * OBD Livre API — entry point (pure Node 22+, no dependencies). See docs/API.md.
 *
 *   node server/server.js        → http://0.0.0.0:8787/api/v1 (reachable from the phone on the LAN)
 *
 * Environment: PORT (8787), HOST (0.0.0.0), OBD_API_TOKEN (overrides the token in config.json) and
 * OBD_API_DATA (data folder, default server/data; relative paths start at the project folder).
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
import { createHandler } from './api.js';
import { API_BASE_PATH, API_VERSION } from './openapi.js';
import { fileTimestamp, openStore, renameWithRetry, writeFileAtomic } from './store.js';

/** Project folder (parent of server/). */
export const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const DEFAULT_DATA_DIR = path.join(REPO_ROOT, 'server', 'data');
export const DEFAULT_PORT = 8787;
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
 * Reads the configuration from environment variables.
 * @param {Record<string, string|undefined>} [env=process.env]
 * @returns {{ port: number, host: string, dataDir: string, token: string|null }} token null = use config.json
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
  return { port, host, dataDir, token: tokenText || null };
}

/**
 * Loads the access token from <dataDir>/config.json, creating it on the first run
 * (crypto.randomBytes(24) as hex). An unreadable config.json is kept as config.json.corrupt-<timestamp>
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
  const token = crypto.randomBytes(24).toString('hex');
  await fsp.mkdir(dataDir, { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify({ token, createdAt: new Date().toISOString() }, null, 2)}\n`);
  return { token, created: true, file };
}

/**
 * Starts the API server.
 * @param {{ port?: number, host?: string, dataDir?: string, token?: string|null,
 *   log?: (line: string) => void }} [options] port 0 picks a free port; without `token` the one in
 *   <dataDir>/config.json is used (created on the first run); `log` gets warnings and one line per request.
 * @returns {Promise<{ url: string, port: number, host: string, token: string, tokenCreated: boolean,
 *   dataDir: string, server: import('node:http').Server, close: () => Promise<void> }>}
 *   `url` is the API base (e.g. http://127.0.0.1:8787/api/v1); `close()` stops accepting connections,
 *   lets in-flight requests finish (up to 5 s) and waits for pending writes. Rejects with the listen
 *   error (err.code 'EADDRINUSE', 'EACCES', …) or a data-folder error.
 */
export async function startServer({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  dataDir = DEFAULT_DATA_DIR,
  token = null,
  log = (line) => console.log(line),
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
  const handler = createHandler({ store, token, version: API_VERSION, log });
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

/** IPv4 addresses of this machine, home-network ranges first (192.168.x.x, then 10.x, then 172.16–31.x). */
function lanAddresses() {
  const rank = (address) => {
    if (address.startsWith('192.168.')) return 0;
    if (address.startsWith('10.')) return 1;
    return /^172\.(1[6-9]|2\d|3[01])\./.test(address) ? 2 : 3;
  };
  const addresses = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if ((entry.family === 'IPv4' || entry.family === 4) && !entry.internal) addresses.push(entry.address);
    }
  }
  return addresses.sort((a, b) => rank(a) - rank(b));
}

function isLoopback(host) {
  return host === 'localhost' || host === '::1' || host.startsWith('127.');
}

function describeStartError(err, { host, port, dataDir }) {
  if (err instanceof ConfigError) return err.message;
  if (err?.syscall === 'listen') {
    switch (err.code) {
      case 'EADDRINUSE':
        return [
          `A porta ${port} já está em uso: a OBD Livre API provavelmente já está aberta em outra janela.`,
          'Use a que está aberta, ou feche-a e tente de novo.',
          'Para usar outra porta: set PORT=8788 (cmd) ou $env:PORT=8788 (PowerShell) antes de iniciar.',
        ].join('\n');
      case 'EACCES':
        return `Sem permissão para usar a porta ${port}. Tente outra, por exemplo 8788.`;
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
  if (wildcard || isLoopback(config.host)) lines.push(`   Neste computador:  ${base('localhost')}`);
  if (wildcard) {
    const lan = lanAddresses();
    if (lan.length === 0) {
      lines.push('   Na rede local:     nenhum endereço de rede encontrado (o computador está conectado?)');
    } else {
      lan.forEach((address, index) => lines.push(`   ${index === 0 ? 'Na rede local:    ' : '                  '} ${base(address)}`));
      lines.push('                      (no app do celular, use o endereço da rede do Wi-Fi, em geral o 192.168.x.x)');
    }
  } else if (isLoopback(config.host)) {
    lines.push(`   Atenção: com HOST=${config.host} o celular não alcança o servidor. Use HOST=0.0.0.0 para a rede local.`);
  } else {
    lines.push(`   Endereço:          ${base(config.host.includes(':') ? `[${config.host}]` : config.host)}`);
  }
  lines.push(
    `   Especificação:     ${base(wildcard ? 'localhost' : connectHost(config.host))}/openapi.json`,
    `   Dados:             ${handle.dataDir}`,
    config.token
      ? '   Token:             definido na variável OBD_API_TOKEN'
      : `   Token:             em ${path.join(handle.dataDir, CONFIG_FILE)} (campo "token")`,
    '',
    '  Para parar, pressione Ctrl+C ou feche esta janela.',
    '',
  );
  console.log(lines.join('\n'));
}

function timestampedLog(line) {
  const time = new Date().toLocaleTimeString('pt-BR', { hour12: false });
  console.log(`  [${time}] ${line}`);
}

async function main() {
  let config;
  try {
    config = resolveConfig(process.env);
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : String(err));
    process.exitCode = 1;
    return;
  }
  let handle;
  try {
    handle = await startServer({ ...config, log: timestampedLog });
  } catch (err) {
    console.error(describeStartError(err, config));
    process.exitCode = 1;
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
