// Run the project-pinned CLI from the repository root, without usage telemetry.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = fileURLToPath(new URL('../node_modules/@colbymchenry/codegraph/npm-shim.js', import.meta.url));
const args = process.argv.slice(2);
const result = spawnSync(process.execPath, [cli, ...(args.length ? args : ['status'])], {
  cwd: root,
  env: { ...process.env, CODEGRAPH_TELEMETRY: '0' },
  stdio: 'inherit',
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
