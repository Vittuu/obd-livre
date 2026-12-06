/** Roda um arquivo .js dentro da página servida. node rodar.mjs <arquivo.js> [--caminho ...] */
import fs from 'node:fs';
import path from 'node:path';
import { orca, avaliar, argumento, esperar } from '../experiments/ui-skills-benchmark/scripts/orca.mjs';
const arquivo = process.argv[2];
const base = argumento('base', 'http://127.0.0.1:8181');
const caminho = argumento('caminho', '/base/index.html');
const cenario = argumento('cenario', 'dados');
const largura = Number(argumento('largura', 1440));
const altura = Number(argumento('altura', 1000));
const escala = Number(argumento('escala', 1));
const mobile = process.argv.includes('--mobile');
const url = `${base}${caminho}?cenario=${cenario}`;
const corpo = fs.readFileSync(path.resolve(arquivo), 'utf8');
const EXPR = `JSON.stringify((new Function(atob("${Buffer.from(corpo, 'utf8').toString('base64')}")))())`;
const pagina = argumento('page', '') || orca(['tab', 'create', '--url', url]).browserPageId;
const args = ['viewport', '--page', pagina, '--width', String(largura), '--height', String(altura), '--scale', String(escala)];
if (mobile) args.push('--mobile');
orca(args); orca(['goto', '--page', pagina, '--url', url]); orca(args); esperar(450);
const antes = argumento('antes', '');
if (antes) {
  const corpoAntes = fs.readFileSync(path.resolve(antes), 'utf8');
  orca(['eval', '--page', pagina, '--expression', `JSON.stringify((new Function(atob("${Buffer.from(corpoAntes, 'utf8').toString('base64')}")))())`]);
  esperar(600);
}
const clicar = argumento('clicar', '');
if (clicar) { for (const t of clicar.split(',')) { orca(['click', '--page', pagina, '--selector', `[data-testid="${t}"]`]); esperar(250); } }
process.stdout.write(JSON.stringify(avaliar(pagina, EXPR), null, 1));
