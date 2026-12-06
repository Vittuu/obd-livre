/**
 * Medição da tela servida, pelo browser do Orca. Ferramenta do ensaio, fora da variante.
 *   node .ensaio-ferramentas/medir.mjs --caminho /resultado/index.html --largura 390 --altura 844 --escala 3 --mobile
 * O código medidor vai em base64 porque o `orca eval` perde barras invertidas no argv.
 */
import fs from 'node:fs';
import { orca, avaliar, argumento, esperar } from '../experiments/ui-skills-benchmark/scripts/orca.mjs';

const base = argumento('base', 'http://127.0.0.1:8181');
const caminho = argumento('caminho', '/base/index.html');
const cenario = argumento('cenario', 'dados');
const largura = Number(argumento('largura', 1440));
const altura = Number(argumento('altura', 1000));
const escala = Number(argumento('escala', 1));
const mobile = process.argv.includes('--mobile');
const acaoTestid = argumento('clicar', '');
const url = `${base}${caminho}?cenario=${cenario}`;

const corpo = fs.readFileSync(new URL('./medidor.js', import.meta.url), 'utf8');
const b64 = Buffer.from(corpo, 'utf8').toString('base64');
const MEDIR = `JSON.stringify((new Function(atob("${b64}")))())`;

function viewport(pagina) {
  const args = ['viewport', '--page', pagina, '--width', String(largura), '--height', String(altura), '--scale', String(escala)];
  if (mobile) args.push('--mobile');
  orca(args);
  return args;
}

const pagina = argumento('page', '') || orca(['tab', 'create', '--url', url]).browserPageId;
const args = viewport(pagina);
orca(['goto', '--page', pagina, '--url', url]);
orca(args);
esperar(500);
if (acaoTestid) {
  orca(['click', '--page', pagina, '--selector', `[data-testid="${acaoTestid}"]`]);
  esperar(300);
}
const dados = avaliar(pagina, MEDIR);
const console_ = orca(['console', '--page', pagina, '--limit', '50']);
const rede = orca(['network', '--page', pagina, '--limit', '80']);
process.stdout.write(JSON.stringify({ pagina, medidas: dados, console: console_, rede }));
