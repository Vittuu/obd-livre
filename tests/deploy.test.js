// Static checks of the Docker deployment (deploy/docker): the compose file, the install and update
// scripts and the server agree on paths, ports and image, and nothing is published beyond 127.0.0.1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_BASE_PATH } from '../server/openapi.js';
import { DEFAULT_PORT } from '../server/server.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIR = path.join(ROOT, 'deploy', 'docker');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const COMPOSE = read('docker-compose.yml');
const INSTALL = read('instalar.sh');
const UPDATE = read('atualizar.sh');

/** Value of `${NAME:-default}` in the compose file. */
function composeDefault(name) {
  const match = new RegExp(`\\$\\{${name}:-([^}]*)\\}`).exec(COMPOSE);
  assert.ok(match, `${name} in docker-compose.yml`);
  return match[1];
}

/** Value of `NAME="${OBD_LIVRE_X:-default}"` in a script. */
function scriptDefault(script, variable) {
  const match = new RegExp(`\\$\\{${variable}:-([^}]*)\\}`).exec(script);
  assert.ok(match, `${variable} in the script`);
  return match[1];
}

test('the API port is published only on the loopback of the server', () => {
  const ports = [...COMPOSE.matchAll(/^\s+- "([^"]*:8642)"\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(ports, ['127.0.0.1:${OBD_LIVRE_PORTA:-8642}:8642']);
  assert.doesNotMatch(COMPOSE, /network_mode:\s*host/);
  assert.match(COMPOSE, /PORT: "8642"/);
  assert.equal(DEFAULT_PORT, 8642);
});

test('the container runs read-only, without capabilities, with the code mounted read-only', () => {
  assert.match(COMPOSE, /^\s+read_only: true$/m);
  assert.match(COMPOSE, /^\s+cap_drop: \[ALL\]$/m);
  assert.match(COMPOSE, /no-new-privileges:true/);
  assert.match(COMPOSE, /restart: unless-stopped/);
  assert.match(COMPOSE, /"\$\{OBD_LIVRE_CODIGO:-[^}]+\}:\/app:ro"/);
  assert.match(COMPOSE, /"\$\{OBD_LIVRE_DADOS:-[^}]+\}:\/data"/);
  assert.match(COMPOSE, /OBD_API_DATA: \/data/);
  assert.match(COMPOSE, /TZ: "\$\{OBD_LIVRE_TZ:-America\/Sao_Paulo\}"/, 'dates without offset are local time');
  assert.match(COMPOSE, /max-size: "1m"/, 'one log line per request: logs must rotate');
});

test('the scripts and the compose file agree on image, folders and port', () => {
  const image = /^\s+image: (\S+)$/m.exec(COMPOSE)?.[1];
  assert.equal(image, 'node:24-slim');
  assert.match(INSTALL, new RegExp(`^IMAGEM="${image.replace('.', '\\.')}"`, 'm'));
  assert.equal(scriptDefault(INSTALL, 'OBD_LIVRE_DADOS'), composeDefault('OBD_LIVRE_DADOS'));
  assert.equal(scriptDefault(INSTALL, 'OBD_LIVRE_SEGREDO'), composeDefault('OBD_LIVRE_SEGREDO'));
  assert.equal(scriptDefault(INSTALL, 'OBD_LIVRE_PORTA'), composeDefault('OBD_LIVRE_PORTA'));
  assert.equal(scriptDefault(INSTALL, 'OBD_LIVRE_STACK'), scriptDefault(UPDATE, 'OBD_LIVRE_STACK'));
  assert.equal(composeDefault('OBD_LIVRE_CODIGO'), '/srv/projects/active/obd-livre');
  for (const script of [INSTALL, UPDATE]) {
    assert.match(script, /container_name|CONTAINER="obd-livre-api"/);
    assert.ok(script.includes(`${API_BASE_PATH}/health`), 'health check path');
  }
  assert.match(COMPOSE, /container_name: obd-livre-api/);
  assert.ok(COMPOSE.includes(`http://127.0.0.1:8642${API_BASE_PATH}/health`), 'healthcheck path');
});

test('the installer keeps the token out of the output and the Serve step behind sudo', () => {
  assert.doesNotMatch(INSTALL, /echo[^\n]*\$token/, 'never prints the token');
  assert.match(INSTALL, /unset token/);
  assert.match(INSTALL, /chmod 600/);
  assert.match(INSTALL, /sudo tailscale serve --bg --https=\$PORTA http:\/\/127\.0\.0\.1:\$PORTA/);
  assert.doesNotMatch(INSTALL, /tailscale funnel/i, 'never on the public internet');
  assert.doesNotMatch(INSTALL, /serve reset/, 'would drop other Serve routes of the machine');
});

test('the shell scripts are bash with strict mode and Unix line endings', () => {
  for (const [name, text] of [['instalar.sh', INSTALL], ['atualizar.sh', UPDATE]]) {
    assert.ok(text.startsWith('#!/usr/bin/env bash\n'), `${name}: shebang`);
    assert.match(text, /^set -euo pipefail$/m, `${name}: strict mode`);
    assert.ok(!text.includes('\r'), `${name}: no CR (bash would choke on it)`);
  }
  const attributes = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
  assert.match(attributes, /^\* text=auto eol=lf$/m);
  assert.doesNotMatch(attributes, /\.sh\b.*crlf/);
});

test('bash accepts the syntax of the scripts', { skip: process.platform === 'win32' && 'bash on Windows may be WSL' }, () => {
  for (const name of ['instalar.sh', 'atualizar.sh']) {
    const result = spawnSync('bash', ['-n', path.join(DIR, name)], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
});
