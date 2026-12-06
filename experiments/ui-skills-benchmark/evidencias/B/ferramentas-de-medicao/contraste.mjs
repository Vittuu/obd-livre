/** Mede contraste WCAG 2 e APCA-lite dos pares medidos. Uso: node contraste.mjs <arquivo.json> */
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('C:/Users/victo/AppData/Local/Temp/claude/C--Users-victo-orca-workspaces-obd-livre-ensaio-ui-jakub/881c5884-1052-426a-bc64-052eda02507e/scratchpad/cor/package.json');
const culori = require('culori');

const dados = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^﻿/, ''));

function hex(c) { return culori.formatHex({ mode: 'rgb', r: c.r / 255, g: c.g / 255, b: c.b / 255 }); }
function wcag(a, b) { return Math.round(culori.wcagContrast(hex(a), hex(b)) * 100) / 100; }
function L(c) { const o = culori.oklch(hex(c)); return Math.round(o.l * 1000) / 1000; }

const limiar = (px, peso) => {
  const grande = px >= 24 || (px >= 18.67 && Number(peso) >= 700);
  return grande ? 3 : 4.5;
};

const linhas = [];
for (const it of dados.medidas.itens) {
  if (!it.cor || !it.fundo) continue;
  const r = wcag(it.cor, it.fundo);
  const lim = limiar(it.fontePx, it.peso);
  linhas.push({
    el: `${it.tag}${it.testid ? '[' + it.testid + ']' : ''}`,
    texto: it.texto,
    fg: hex(it.cor), bg: hex(it.fundo), fundoDe: it.fundoDe,
    px: it.fontePx, peso: it.peso, lh: it.alturaLinha,
    ratio: r, limiar: lim, passa: r >= lim,
    Lfg: L(it.cor), Lbg: L(it.fundo),
  });
}

// Bordas de componentes (1.4.11 → 3:1). A borda vale contra a superficie em
// volta do controle, nao contra o preenchimento do proprio controle.
const bordas = [];
for (const it of dados.medidas.itens) {
  if (!it.corBorda) continue;
  const atras = it.fundoDoPai || it.fundo;
  if (!atras) continue;
  const r = wcag(it.corBorda, atras);
  bordas.push({ el: `${it.tag}${it.testid ? '[' + it.testid + ']' : ''}`, borda: hex(it.corBorda), largura: it.larguraBorda, contraSuperficie: hex(atras), ratio: r, passa3: r >= 3 });
}

const unicos = (arr, chave) => {
  const m = new Map();
  for (const x of arr) { const k = chave(x); if (!m.has(k)) m.set(k, x); }
  return [...m.values()];
};

console.log('== PARES DE TEXTO (reprovados primeiro) ==');
for (const l of unicos(linhas, (x) => `${x.fg}|${x.bg}|${x.px}|${x.peso}`).sort((a, b) => a.ratio - b.ratio)) {
  console.log(`${l.passa ? 'ok  ' : 'FALHA'} ${String(l.ratio).padStart(6)}:1 (min ${l.limiar}) ${l.fg} on ${l.bg} (${l.fundoDe}) ${l.px}px/${l.peso} lh=${l.lh} | ${l.el} "${l.texto}"`);
}
console.log('\n== BORDAS / 1.4.11 (3:1) ==');
for (const b of unicos(bordas, (x) => `${x.borda}|${x.contraSuperficie}`).sort((a, b2) => a.ratio - b2.ratio)) {
  console.log(`${b.passa3 ? 'ok  ' : 'FALHA'} ${String(b.ratio).padStart(5)}:1 borda ${b.borda} (${b.largura}) sobre ${b.contraSuperficie} | ${b.el}`);
}
console.log('\n== FOCAVEIS ==');
for (const f of dados.medidas.focaveis) {
  console.log(`${f.visivel ? 'vis' : '---'} ${String(f.w).padStart(4)}x${String(f.h).padStart(3)} ${f.desabilitado ? 'disabled' : '        '} ${f.tag}[${f.testid}] "${f.nome}" outline=${f.outline}`);
}
console.log('\n== LAYOUT ==');
console.log(`clientWidth=${dados.medidas.clientWidth} scrollWidth=${dados.medidas.scrollWidth} scrollHeight=${dados.medidas.scrollHeight} temaEscuro=${dados.medidas.temaEscuro} movimentoReduzido=${dados.medidas.movimentoReduzido} ponteiro=${dados.medidas.ponteiro}`);
console.log('estourando:', JSON.stringify(dados.medidas.estourando));
console.log('\n== MEDIDA (line length) ==');
for (const m of dados.medidas.medidas) console.log(`${m.testid}: ${m.chars} chars em ${m.larguraPx}px @${m.fontePx}px ~= ${m.aprox_ch}ch`);
console.log('\n== CONSOLE ==');
console.log(JSON.stringify(dados.console).slice(0, 1500));
console.log('\n== REDE (hosts) ==');
const reqs = JSON.stringify(dados.rede);
console.log(reqs.slice(0, 1200));
