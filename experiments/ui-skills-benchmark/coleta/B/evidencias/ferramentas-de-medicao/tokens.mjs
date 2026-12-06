import { createRequire } from 'node:module';
const require = createRequire('C:/Users/victo/AppData/Local/Temp/claude/C--Users-victo-orca-workspaces-obd-livre-ensaio-ui-jakub/881c5884-1052-426a-bc64-052eda02507e/scratchpad/cor/package.json');
const culori = require('culori');

const HUE = 211.5; // hue OKLCH do --accent do app OBD Livre (#22d3ee)
const HUE_DANGER = 25;

// L por passo: mais fino no extremo claro (0.040-0.050), 0.065-0.100 no resto.
const NEUTRO_L = { 50: 0.985, 100: 0.945, 200: 0.895, 300: 0.830, 400: 0.755, 500: 0.675, 600: 0.595, 700: 0.515, 800: 0.435, 900: 0.355, 950: 0.255, 975: 0.205, 1000: 0.155 };
const ACENTO_L = { 100: 0.945, 200: 0.895, 300: 0.830, 400: 0.755, 500: 0.675, 600: 0.595, 700: 0.515, 800: 0.435, 900: 0.355, 950: 0.255 };
const DANGER_L = { 50: 0.985, 200: 0.895, 300: 0.830, 400: 0.755, 600: 0.595, 800: 0.435, 950: 0.255 };

const ACENTO_C = { 100: 0.030, 200: 0.055, 300: 0.085, 400: 0.110, 500: 0.130, 600: 0.135, 700: 0.125, 800: 0.105, 900: 0.085, 950: 0.055 };
const DANGER_C = { 50: 0.010, 200: 0.055, 300: 0.094, 400: 0.130, 600: 0.180, 800: 0.145, 950: 0.075 };

function faz(Ls, Cs, hue) {
  const r = {};
  for (const k of Object.keys(Ls)) {
    const c = culori.clampChroma({ mode: 'oklch', l: Ls[k], c: Cs ? Cs[k] : 0.016, h: hue }, 'oklch', 'rgb');
    const o = culori.oklch(c);
    r[k] = { hex: culori.formatHex(c), L: +o.l.toFixed(3), C: +o.c.toFixed(3), H: +(o.h || 0).toFixed(1) };
  }
  return r;
}

const N = faz(NEUTRO_L, null, HUE);
const A = faz(ACENTO_L, ACENTO_C, HUE);
const D = faz(DANGER_L, DANGER_C, HUE_DANGER);
const BRANCO = '#ffffff';

const sem = { ...N, ...A, ...D };
const ratio = (a, b) => +culori.wcagContrast(a, b).toFixed(2);

const CLARO = {
  'bg-page': N[100].hex, 'bg-surface': BRANCO, 'bg-subtle': N[100].hex,
  'text-primary': N[950].hex, 'text-secondary': N[700].hex, 'text-disabled': N[500].hex, 'text-on-accent': BRANCO,
  'border-subtle': N[200].hex, 'border-strong': N[600].hex, 'separator': N[300].hex,
  'accent-subtle': A[100].hex, 'accent-border': A[600].hex, 'accent-solid': A[700].hex, 'accent-solid-hover': A[800].hex, 'accent-text': A[800].hex,
  'danger-subtle': D[50].hex, 'danger-border': D[600].hex, 'danger-text': D[800].hex,
};
const ESCURO = {
  'bg-page': N[1000].hex, 'bg-surface': N[950].hex, 'bg-subtle': N[900].hex,
  'text-primary': N[50].hex, 'text-secondary': N[300].hex, 'text-disabled': N[600].hex, 'text-on-accent': N[1000].hex,
  'border-subtle': N[800].hex, 'border-strong': N[500].hex, 'separator': N[800].hex,
  'accent-subtle': A[950].hex, 'accent-border': A[500].hex, 'accent-solid': A[400].hex, 'accent-solid-hover': A[300].hex, 'accent-text': A[300].hex,
  'danger-subtle': D[950].hex, 'danger-border': D[600].hex, 'danger-text': D[300].hex,
};

// Pares que a tela realmente renderiza: [fg, bg, minimo, descricao]
function pares(T) {
  return [
    [T['text-primary'], T['bg-page'], 4.5, 'texto principal sobre a pagina'],
    [T['text-primary'], T['bg-surface'], 4.5, 'texto principal sobre o cartao'],
    [T['text-primary'], T['bg-subtle'], 4.5, 'texto principal sobre o bloco tenue (cabecalho da tabela)'],
    [T['text-secondary'], T['bg-page'], 4.5, 'texto secundario sobre a pagina'],
    [T['text-secondary'], T['bg-surface'], 4.5, 'texto secundario sobre o cartao'],
    [T['text-secondary'], T['bg-subtle'], 4.5, 'texto secundario sobre o bloco tenue'],
    [T['accent-text'], T['bg-surface'], 4.5, 'texto de acento sobre o cartao'],
    [T['accent-text'], T['bg-page'], 4.5, 'texto de acento sobre a pagina'],
    [T['text-on-accent'], T['accent-solid'], 4.5, 'rotulo sobre o botao de acento'],
    [T['text-on-accent'], T['accent-solid-hover'], 4.5, 'rotulo sobre o botao de acento em hover'],
    [T['danger-text'], T['danger-subtle'], 4.5, 'texto de erro sobre o bloco de erro'],
    [T['text-primary'], T['danger-subtle'], 4.5, 'texto principal sobre o bloco de erro'],
    [T['border-strong'], T['bg-surface'], 3, 'borda de controle sobre o cartao (1.4.11)'],
    [T['border-strong'], T['bg-page'], 3, 'borda de controle sobre a pagina (1.4.11)'],
    [T['accent-border'], T['bg-surface'], 3, 'borda de acento sobre o cartao (1.4.11)'],
    [T['accent-solid'], T['bg-surface'], 3, 'preenchimento de acento sobre o cartao (1.4.11)'],
    [T['accent-solid'], T['bg-page'], 3, 'preenchimento de acento sobre a pagina (1.4.11)'],
    [T['danger-border'], T['danger-subtle'], 3, 'borda do bloco de erro (1.4.11)'],
    [T['danger-border'], T['bg-surface'], 3, 'borda do bloco de erro sobre o cartao (1.4.11)'],
  ];
}

function relatorio(nome, T) {
  console.log(`\n===== ${nome} =====`);
  for (const [k, v] of Object.entries(T)) console.log(`  --color-${k}: ${v};`);
  console.log(`  -- pares medidos --`);
  let falhas = 0;
  for (const [fg, bg, min, desc] of pares(T)) {
    const r = ratio(fg, bg);
    const ok = r >= min;
    if (!ok) falhas += 1;
    console.log(`  ${ok ? 'ok   ' : 'FALHA'} ${String(r).padStart(6)}:1 (min ${min}) ${fg} / ${bg} — ${desc}`);
  }
  console.log(`  ${falhas} falhas`);
}

console.log('===== PRIMITIVAS =====');
console.log('/* neutro, hue 211.5, C 0.016 */');
for (const k of Object.keys(NEUTRO_L)) console.log(`  --neutral-${k}: ${N[k].hex}; /* L=${N[k].L} C=${N[k].C} H=${N[k].H} */`);
console.log('/* ciano (acento do OBD Livre), hue 211.5 */');
for (const k of Object.keys(ACENTO_L)) console.log(`  --cyan-${k}: ${A[k].hex}; /* L=${A[k].L} C=${A[k].C} H=${A[k].H} */`);
console.log('/* vermelho (danger), hue 25 */');
for (const k of Object.keys(DANGER_L)) console.log(`  --red-${k}: ${D[k].hex}; /* L=${D[k].L} C=${D[k].C} H=${D[k].H} */`);
console.log(`\nseparacao de hue acento/danger: ${Math.abs(HUE - HUE_DANGER).toFixed(1)} graus (min 15)`);
console.log(`acento do app #22d3ee: L=${culori.oklch('#22d3ee').l.toFixed(3)} -> encaixa no passo 300 (L=${A[300].L}) / 400 (L=${A[400].L})`);

relatorio('CLARO', CLARO);
relatorio('ESCURO', ESCURO);

console.log('\n===== CONTRASTE AUMENTADO (prefers-contrast: more) =====');
console.log(`claro  text-secondary ${CLARO['text-secondary']} (L=${N[700].L}) -> ${N[900].hex} (L=${N[900].L}) deltaL=${(N[700].L - N[900].L).toFixed(3)} | ratio sobre cartao ${ratio(N[900].hex, BRANCO)}`);
console.log(`escuro text-secondary ${ESCURO['text-secondary']} (L=${N[300].L}) -> ${N[50].hex} (L=${N[50].L}) deltaL=${(N[50].L - N[300].L).toFixed(3)} | ratio sobre a pagina ${ratio(N[50].hex, N[1000].hex)}`);
console.log(`claro  border-strong ${CLARO['border-strong']} -> ${N[800].hex} | ratio sobre cartao ${ratio(N[800].hex, BRANCO)}`);
console.log(`escuro border-strong ${ESCURO['border-strong']} -> ${N[300].hex} | ratio sobre a pagina ${ratio(N[300].hex, N[1000].hex)}`);
