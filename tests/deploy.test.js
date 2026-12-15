// The Docker deployment (deploy/docker): static checks that the compose file, the scripts and the
// server agree on paths, ports and image, and that nothing is published beyond 127.0.0.1; then the
// real instalar.sh runs against fake docker/tailscale/curl to check the token and the saved choices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { API_BASE_PATH } from '../server/openapi.js';
import { DEFAULT_PORT } from '../server/server.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIR = path.join(ROOT, 'deploy', 'docker');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const COMPOSE = read('docker-compose.yml');
const INSTALL = read('instalar.sh');
const UPDATE = read('atualizar.sh');
const TOKEN_FORMAT = /^[2-9a-hjkmnp-z]{4}(-[2-9a-hjkmnp-z]{4}){4}$/;

/** Value of `${NAME:-default}` in the compose file. */
function composeDefault(name) {
  const match = new RegExp(`\\$\\{${name}:-([^}]*)\\}`).exec(COMPOSE);
  assert.ok(match, `${name} in docker-compose.yml`);
  return match[1];
}

/** Value of a `NAME=value` constant at the start of a line in a script (a comment may follow). */
function constant(script, name) {
  const match = new RegExp(`^${name}=(\\S+)`, 'm').exec(script);
  assert.ok(match, `${name} in the script`);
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
  assert.equal(constant(INSTALL, 'IMAGEM'), `"${image}"`);
  assert.equal(constant(INSTALL, 'PADRAO_DADOS'), composeDefault('OBD_LIVRE_DADOS'));
  assert.equal(constant(INSTALL, 'PADRAO_SEGREDO'), composeDefault('OBD_LIVRE_SEGREDO'));
  assert.equal(constant(INSTALL, 'PADRAO_PORTA'), composeDefault('OBD_LIVRE_PORTA'));
  assert.equal(constant(INSTALL, 'PADRAO_STACK'), constant(UPDATE, 'PADRAO_STACK'));
  assert.equal(composeDefault('OBD_LIVRE_CODIGO'), '/srv/projects/active/obd-livre');
  for (const script of [INSTALL, UPDATE]) {
    assert.equal(constant(script, 'CONTAINER'), '"obd-livre-api"');
    assert.ok(script.includes(`${API_BASE_PATH}/health`), 'health check path');
    assert.ok(script.includes('.stack'), 'both scripts find the stack through deploy/docker/.stack');
  }
  assert.match(COMPOSE, /container_name: obd-livre-api/);
  assert.ok(COMPOSE.includes(`http://127.0.0.1:8642${API_BASE_PATH}/health`), 'healthcheck path');
  const ignored = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(ignored, /^deploy\/docker\/\.env$/m);
  assert.match(ignored, /^deploy\/docker\/\.stack$/m);
});

test('the installer keeps the token out of the output and the Serve step behind sudo', () => {
  assert.doesNotMatch(INSTALL, /echo[^\n]*\$token/, 'never prints the token');
  assert.match(INSTALL, /unset token/);
  assert.match(INSTALL, /chmod 600/);
  assert.match(INSTALL, /--log-driver none/, 'the helper container that prints the token keeps no log');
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
  assert.match(UPDATE, /^main "\$@"$/m, 'atualizar.sh is parsed whole before git pull can replace it');
  const attributes = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
  assert.match(attributes, /^\* text=auto eol=lf$/m);
  assert.doesNotMatch(attributes, /\.sh\b.*crlf/);
});

// ---------------------------------------------------------------------------------------------
// instalar.sh against fake docker, tailscale and curl. Needs a real bash: on Windows set
// OBD_TEST_BASH to Git Bash (for example C:/Program Files/Git/bin/bash.exe); WSL's bash cannot run it.

const BASH = process.env.OBD_TEST_BASH || (process.platform === 'win32' ? '' : 'bash');
const SKIP_BASH = BASH ? false : 'needs bash (set OBD_TEST_BASH on Windows)';

const FAKE_DOCKER = `#!/usr/bin/env bash
# "docker run ... IMAGE node ARGS" runs the local node in the /app folder, with /data mapped; the rest succeeds.
echo "docker $*" >> "$SIM_LOG"
[ "$1" = run ] || exit 0
shift
app=""; data=""
while [ $# -gt 0 ]; do
  case "$1" in
    --rm|-i) shift ;;
    --network|--user|-w|--log-driver) shift 2 ;;
    -v) m="\${2%:ro}"; shift 2; ctr="\${m##*:}"; host="\${m%:*}"
        if [ "$ctr" = /app ]; then app="$host"; fi
        if [ "$ctr" = /data ]; then data="$host"; fi ;;
    node:*) shift; break ;;
    *) echo "fake docker: unexpected argument $1" >&2; exit 99 ;;
  esac
done
[ "$1" = node ] && shift
if command -v cygpath > /dev/null; then app="$(cygpath -m "$app")"; data="$(cygpath -m "$data")"; fi
export MAP_DATA_DIR="$data"
cd "$app" && exec node --import "$SIM_PRELOAD" "$@"
`;

const FAKE_TAILSCALE = `#!/usr/bin/env bash
echo "tailscale $*" >> "$SIM_LOG"
[ "$1" = status ] && { echo '{"Self":{"DNSName":"servidor.exemplo.ts.net."}}'; exit 0; }
[ "$1" = serve ] && [ "$2" = status ] && { echo '{}'; exit 0; }
exit 1 # "tailscale serve --bg" without sudo is refused
`;

const FAKE_CURL = `#!/usr/bin/env bash
echo '{"ok":true,"service":"obd-livre-api","version":"teste"}'
`;

const PRELOAD = `import fs from 'node:fs';
const read = fs.readFileSync;
fs.readFileSync = function (file, ...rest) {
  if (typeof file === 'string' && file.startsWith('/data/')) file = process.env.MAP_DATA_DIR + file.slice(5);
  return read.call(this, file, ...rest);
};
`;

/** Path as bash sees it (C:\\x → /c/x under Git Bash). */
function bashPath(file) {
  const slashed = file.split(path.sep).join('/');
  return process.platform === 'win32' ? slashed.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`) : slashed;
}

/** A copy of the parts of the repository the installer uses, fake tools and the folders of one server. */
function makeServer() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'obd-instalar-'));
  const repo = path.join(root, 'repo');
  const serverDir = path.join(ROOT, 'server');
  fs.cpSync(serverDir, path.join(repo, 'server'), { recursive: true, filter: (src) => !path.relative(serverDir, src).startsWith('data') });
  // The server builds the trips with the app's own fuel code (server/readings.js imports js/obd/).
  fs.cpSync(path.join(ROOT, 'js'), path.join(repo, 'js'), { recursive: true });
  fs.cpSync(DIR, path.join(repo, 'deploy', 'docker'), { recursive: true, filter: (src) => !/\.(env|stack)$/.test(src) });
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  for (const [name, text] of [['docker', FAKE_DOCKER], ['tailscale', FAKE_TAILSCALE], ['curl', FAKE_CURL]]) {
    fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(root, 'map-data.mjs'), PRELOAD);
  const srv = path.join(root, 'srv');
  const paths = {
    root,
    repo,
    data: path.join(srv, 'data', 'obd-livre'),
    secret: path.join(srv, 'secrets', 'obd-livre.env'),
    stack: path.join(srv, 'stacks', 'apps', 'obd-livre'),
  };
  const env = {
    ...process.env,
    SIM_BIN: bashPath(bin),
    SIM_LOG: bashPath(path.join(root, 'log.txt')),
    SIM_PRELOAD: pathToFileURL(path.join(root, 'map-data.mjs')).href,
    OBD_LIVRE_DADOS: bashPath(paths.data),
    OBD_LIVRE_SEGREDO: bashPath(paths.secret),
    OBD_LIVRE_STACK: bashPath(paths.stack),
  };
  /** Runs instalar.sh; `extra` adds or removes (undefined) environment variables. */
  const install = (args = [], extra = {}) => {
    const runEnv = { ...env, ...extra };
    for (const [key, value] of Object.entries(extra)) if (value === undefined) delete runEnv[key];
    // The fakes go first in PATH from inside bash: Git Bash's launcher puts its own folders (with a
    // real curl) in front of whatever PATH it receives.
    const script = bashPath(path.join(repo, 'deploy', 'docker', 'instalar.sh'));
    const result = spawnSync(BASH, ['-c', 'export PATH="$SIM_BIN:$PATH"; exec bash "$@"', 'bash', script, ...args], {
      env: runEnv,
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { status: result.status, out: `${result.stdout}${result.stderr}`, error: result.error };
  };
  const secret = () => Object.fromEntries(
    fs.readFileSync(paths.secret, 'utf8').trim().split('\n').map((line) => line.split(/=(.*)/s).slice(0, 2)),
  );
  return { paths, install, secret, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const WINDOWS_TOKEN = 'wwww-xxxx-yyyy-zzzz-2345';
const writeWindowsConfig = (dir, extra = '') => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), `${extra}{\n  "token": "${WINDOWS_TOKEN}",\n  "createdAt": "2026-11-01T10:00:00.000Z"\n}\n`);
};

test('instalar.sh: first install, a second run keeps everything, --novo-token replaces the token', { skip: SKIP_BASH }, (t) => {
  const server = makeServer();
  t.after(server.cleanup);

  const first = server.install();
  assert.equal(first.status, 0, first.out);
  const one = server.secret();
  assert.match(one.OBD_API_TOKEN, TOKEN_FORMAT);
  assert.equal(one.OBD_API_PUBLIC_URL, 'https://servidor.exemplo.ts.net:8642');
  assert.ok(!first.out.includes(one.OBD_API_TOKEN), 'the token is never printed');
  assert.match(first.out, /Token novo criado\./);
  assert.match(first.out, /sudo tailscale serve --bg --https=8642 http:\/\/127\.0\.0\.1:8642/);
  const stackEnv = fs.readFileSync(path.join(server.paths.stack, '.env'), 'utf8');
  assert.match(stackEnv, new RegExp(`^OBD_LIVRE_DADOS=${bashPath(server.paths.data)}$`, 'm'));
  assert.match(stackEnv, /^OBD_LIVRE_PORTA=8642$/m);
  assert.doesNotMatch(stackEnv, /OBD_LIVRE_TZ/, 'no time zone line until one is chosen');
  assert.equal(fs.readFileSync(path.join(server.paths.repo, 'deploy', 'docker', '.stack'), 'utf8').trim(), bashPath(server.paths.stack));

  // Choices made by hand stay; the second run needs none of the variables again.
  fs.appendFileSync(path.join(server.paths.stack, '.env'), 'OBD_LIVRE_TZ=America/Manaus\n# minha nota\n');
  const second = server.install([], { OBD_LIVRE_DADOS: undefined, OBD_LIVRE_SEGREDO: undefined, OBD_LIVRE_STACK: undefined });
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /Mantido o token que já existia\./);
  assert.equal(server.secret().OBD_API_TOKEN, one.OBD_API_TOKEN);
  const again = fs.readFileSync(path.join(server.paths.stack, '.env'), 'utf8');
  assert.match(again, /^OBD_LIVRE_TZ=America\/Manaus$/m);
  assert.match(again, /^# minha nota$/m);
  assert.match(again, new RegExp(`^OBD_LIVRE_DADOS=${bashPath(server.paths.data)}$`, 'm'), 'folders found through .stack');
  assert.equal(again.match(/^OBD_LIVRE_PORTA=/gm).length, 1, 'no duplicated lines');
  assert.match(second.out, /Fuso: +America\/Manaus/);

  const third = server.install(['--novo-token']);
  assert.equal(third.status, 0, third.out);
  assert.match(third.out, /Token novo criado: o anterior deixou de valer/);
  const three = server.secret();
  assert.match(three.OBD_API_TOKEN, TOKEN_FORMAT);
  assert.notEqual(three.OBD_API_TOKEN, one.OBD_API_TOKEN);
  assert.equal(three.OBD_API_PUBLIC_URL, one.OBD_API_PUBLIC_URL, 'other lines of the file stay');
  assert.ok(!third.out.includes(three.OBD_API_TOKEN), 'the new token is not printed either');
});

test('instalar.sh: a config.json from Windows is kept on the first install only, then retired', { skip: SKIP_BASH }, (t) => {
  const server = makeServer();
  t.after(server.cleanup);
  writeWindowsConfig(server.paths.data, '\uFEFF'); // Notepad may save it with a BOM

  const first = server.install();
  assert.equal(first.status, 0, first.out);
  assert.equal(server.secret().OBD_API_TOKEN, WINDOWS_TOKEN, 'the app and the bot keep working');
  assert.match(first.out, /Mantido o token do config\.json/);
  assert.ok(!fs.existsSync(path.join(server.paths.data, 'config.json')), 'config.json retired');
  assert.ok(fs.existsSync(path.join(server.paths.data, 'config.json.antigo')));

  // Deleting the line (the old way to rotate) now gives a new token, never the Windows one.
  const file = fs.readFileSync(server.paths.secret, 'utf8').replace(/^OBD_API_TOKEN=.*\n/m, '');
  fs.writeFileSync(server.paths.secret, file);
  const second = server.install();
  assert.equal(second.status, 0, second.out);
  assert.match(server.secret().OBD_API_TOKEN, TOKEN_FORMAT);
  assert.notEqual(server.secret().OBD_API_TOKEN, WINDOWS_TOKEN);
});

test('instalar.sh: a config.json copied after the install never brings its token back', { skip: SKIP_BASH }, (t) => {
  const server = makeServer();
  t.after(server.cleanup);
  assert.equal(server.install().status, 0);
  const installed = server.secret().OBD_API_TOKEN;

  writeWindowsConfig(server.paths.data);
  const kept = server.install();
  assert.equal(kept.status, 0, kept.out);
  assert.equal(server.secret().OBD_API_TOKEN, installed, 'the installed token stays');
  assert.ok(fs.existsSync(path.join(server.paths.data, 'config.json.antigo')), 'and config.json is retired');

  writeWindowsConfig(server.paths.data);
  const rotated = server.install(['--novo-token']);
  assert.equal(rotated.status, 0, rotated.out);
  assert.notEqual(server.secret().OBD_API_TOKEN, WINDOWS_TOKEN);
  assert.notEqual(server.secret().OBD_API_TOKEN, installed);
});

test('instalar.sh refuses bad choices with a clear message', { skip: SKIP_BASH }, (t) => {
  const server = makeServer();
  t.after(server.cleanup);
  const relative = server.install([], { OBD_LIVRE_DADOS: 'dados' });
  assert.equal(relative.status, 1);
  assert.match(relative.out, /use caminhos completos, começando com \/: dados/);
  const port = server.install([], { OBD_LIVRE_PORTA: '70000' });
  assert.equal(port.status, 1);
  assert.match(port.out, /porta inválida em OBD_LIVRE_PORTA: 70000/);
  const zone = server.install([], { OBD_LIVRE_TZ: 'America/Atlantida' });
  assert.equal(zone.status, 1);
  assert.match(zone.out, /fuso desconhecido em OBD_LIVRE_TZ: America\/Atlantida/);
  const option = server.install(['--apagar-tudo']);
  assert.equal(option.status, 1);
  assert.match(option.out, /opção desconhecida: --apagar-tudo/);
  assert.ok(!fs.existsSync(server.paths.secret), 'nothing was created by the refused runs');
});

test('bash accepts the syntax of the scripts', { skip: SKIP_BASH }, () => {
  for (const name of ['instalar.sh', 'atualizar.sh']) {
    const result = spawnSync(BASH, ['-n', bashPath(path.join(DIR, name))], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
});
