import { createRequire } from 'node:module';
const require = createRequire('C:/Users/victo/AppData/Local/Temp/claude/C--Users-victo-orca-workspaces-obd-livre-ensaio-ui-jakub/881c5884-1052-426a-bc64-052eda02507e/scratchpad/cor/package.json');
const culori = require('culori');

const PASSOS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const L = [0.985, 0.945, 0.895, 0.830, 0.755, 0.675, 0.595, 0.515, 0.435, 0.355, 0.255];

function rampa(hue, cromas) {
  const saida = {};
  PASSOS.forEach((p, i) => {
    const cor = culori.clampChroma({ mode: 'oklch', l: L[i], c: cromas[i], h: hue }, 'oklch', 'rgb');
    saida[p] = {
      hex: culori.formatHex(cor),
      L: Math.round(culori.oklch(cor).l * 1000) / 1000,
      C: Math.round(culori.oklch(cor).c * 1000) / 1000,
      H: Math.round(culori.oklch(cor).h * 10) / 10,
    };
  });
  return saida;
}

const HUE_ACENTO = 211.5; // hue OKLCH do --accent do projeto (#22d3ee)
const cianoC = [0.014, 0.030, 0.055, 0.085, 0.110, 0.130, 0.135, 0.125, 0.105, 0.085, 0.055];
const neutroC = PASSOS.map(() => 0.016);
const vermelhoPeak = [0.014, 0.032, 0.060, 0.095, 0.130, 0.165, 0.180, 0.170, 0.145, 0.115, 0.075];

const ciano = rampa(HUE_ACENTO, cianoC);
const neutro = rampa(HUE_ACENTO, neutroC);
const vermelho = rampa(25, vermelhoPeak);

function mostra(nome, r) {
  console.log(`\n--- ${nome} ---`);
  let anterior = null;
  for (const p of PASSOS) {
    const x = r[p];
    const d = anterior === null ? '' : `ΔL=${(anterior - x.L).toFixed(3)}`;
    console.log(`${String(p).padStart(3)}: ${x.hex}  L=${x.L.toFixed(3)} C=${x.C.toFixed(3)} H=${x.H}  ${d}`);
    anterior = x.L;
  }
}
mostra('ciano (acento, hue 211.5)', ciano);
mostra('neutro (hue 211.5, C=0.016)', neutro);
mostra('vermelho (danger, hue 25)', vermelho);

const r = (a, b) => Math.round(culori.wcagContrast(a, b) * 100) / 100;
console.log('\n--- pares candidatos (claro) ---');
const bgPage = neutro[50].hex, surface = '#ffffff', sunken = neutro[100].hex;
console.log('bg-page', bgPage, 'surface', surface, 'sunken', sunken);
for (const passo of [600, 700, 800, 900, 950]) {
  console.log(`neutro-${passo} ${neutro[passo].hex} sobre surface: ${r(neutro[passo].hex, surface)} | sobre bg-page: ${r(neutro[passo].hex, bgPage)} | sobre sunken: ${r(neutro[passo].hex, sunken)}`);
}
console.log('');
for (const passo of [600, 700, 800]) {
  console.log(`ciano-${passo} ${ciano[passo].hex}: branco sobre ele = ${r('#ffffff', ciano[passo].hex)} | ele sobre surface = ${r(ciano[passo].hex, surface)} | ele sobre bg-page = ${r(ciano[passo].hex, bgPage)}`);
}
console.log('');
for (const passo of [300, 400, 500]) {
  console.log(`borda ciano-${passo} ${ciano[passo].hex} sobre surface: ${r(ciano[passo].hex, surface)} (precisa 3)`);
}
for (const passo of [200, 300, 400]) {
  console.log(`borda neutro-${passo} ${neutro[passo].hex} sobre surface: ${r(neutro[passo].hex, surface)} (precisa 3 em controle)`);
}
console.log('');
for (const passo of [700, 800]) {
  console.log(`danger-${passo} ${vermelho[passo].hex} sobre ${vermelho[50].hex}: ${r(vermelho[passo].hex, vermelho[50].hex)} | sobre surface: ${r(vermelho[passo].hex, surface)}`);
}
console.log(`borda danger-400 ${vermelho[400].hex} sobre ${vermelho[50].hex}: ${r(vermelho[400].hex, vermelho[50].hex)}`);

console.log('\n--- pares candidatos (escuro) ---');
const dbg = neutro[950].hex, dsurf = neutro[900].hex, draised = neutro[800].hex;
console.log('dark bg-page', dbg, 'surface', dsurf, 'raised', draised);
for (const passo of [50, 100, 200, 300, 400]) {
  console.log(`neutro-${passo} ${neutro[passo].hex} sobre dark surface ${dsurf}: ${r(neutro[passo].hex, dsurf)} | sobre dark page ${dbg}: ${r(neutro[passo].hex, dbg)}`);
}
for (const passo of [300, 400, 500]) {
  console.log(`ciano-${passo} ${ciano[passo].hex} sobre dark surface: ${r(ciano[passo].hex, dsurf)} | preto sobre ele: ${r('#000000', ciano[passo].hex)} | neutro-950 sobre ele: ${r(neutro[950].hex, ciano[passo].hex)}`);
}
for (const passo of [300, 400]) {
  console.log(`danger-${passo} ${vermelho[passo].hex} sobre dark surface: ${r(vermelho[passo].hex, dsurf)}`);
}
console.log('\nseparacao de hue acento/danger:', Math.abs(211.5 - 25).toFixed(1), 'graus');
