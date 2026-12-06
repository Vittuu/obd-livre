/** Mede o anel de foco e a rolagem do histórico. */
import fs from 'node:fs';
import { orca, avaliar, argumento, esperar } from '../experiments/ui-skills-benchmark/scripts/orca.mjs';
const base = argumento('base', 'http://127.0.0.1:8181');
const caminho = argumento('caminho', '/base/index.html');
const largura = Number(argumento('largura', 1440));
const altura = Number(argumento('altura', 1000));
const escala = Number(argumento('escala', 1));
const mobile = process.argv.includes('--mobile');
const url = `${base}${caminho}?cenario=dados`;
const corpo = fs.readFileSync(new URL('./foco.js', import.meta.url), 'utf8');
const EXPR = `JSON.stringify((new Function(atob("${Buffer.from(corpo, 'utf8').toString('base64')}")))())`;
const pagina = argumento('page', '') || orca(['tab', 'create', '--url', url]).browserPageId;
const args = ['viewport', '--page', pagina, '--width', String(largura), '--height', String(altura), '--scale', String(escala)];
if (mobile) args.push('--mobile');
orca(args); orca(['goto', '--page', pagina, '--url', url]); orca(args); esperar(500);
process.stdout.write(JSON.stringify(avaliar(pagina, EXPR), null, 2));
