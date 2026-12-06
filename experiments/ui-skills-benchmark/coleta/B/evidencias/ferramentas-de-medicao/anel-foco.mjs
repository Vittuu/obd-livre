/** Percorre a tela com Tab e lê o anel de foco real de cada parada. */
import { orca, avaliar, argumento, esperar } from '../experiments/ui-skills-benchmark/scripts/orca.mjs';
const base = argumento('base', 'http://127.0.0.1:8181');
const caminho = argumento('caminho', '/base/index.html');
const cenario = argumento('cenario', 'dados');
const largura = Number(argumento('largura', 1440));
const altura = Number(argumento('altura', 1000));
const paradas = Number(argumento('paradas', 8));
const url = `${base}${caminho}?cenario=${cenario}`;
const LER = `JSON.stringify((function(){var a=document.activeElement;if(!a)return null;var s=getComputedStyle(a);var r=a.getBoundingClientRect();return {q:(a.dataset&&a.dataset.testid)||null,tag:a.tagName.toLowerCase(),nome:((a.getAttribute&&a.getAttribute("aria-label"))||a.textContent||"").replace(/[ ]+/g," ").trim().slice(0,45),outlineStyle:s.outlineStyle,outlineWidth:s.outlineWidth,outlineColor:s.outlineColor,outlineOffset:s.outlineOffset,boxShadow:s.boxShadow,fundo:s.backgroundColor,w:Math.round(r.width),h:Math.round(r.height)};})())`;
const pagina = argumento('page', '') || orca(['tab', 'create', '--url', url]).browserPageId;
const args = ['viewport', '--page', pagina, '--width', String(largura), '--height', String(altura), '--scale', '1'];
orca(args); orca(['goto', '--page', pagina, '--url', url]); orca(args); esperar(400);
const linhas = [];
for (let i = 0; i < paradas; i += 1) {
  orca(['keypress', '--page', pagina, '--key', 'Tab']);
  esperar(120);
  linhas.push(avaliar(pagina, LER));
}
process.stdout.write(JSON.stringify(linhas, null, 1));
