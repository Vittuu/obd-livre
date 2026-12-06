/**
 * Diagnóstico do mecanismo de viewport do navegador do Orca.
 *
 * Reproduz a sequência exata de `scripts/capturar.mjs` e mede, a cada passo,
 * o viewport visto pela página e o tamanho real do PNG lido do cabeçalho IHDR.
 * Não altera nada: só observa. Apoio do relatório, não faz parte da suíte comum.
 */
import fs from 'node:fs';
import { orca, avaliar, argumento, esperar } from '../../scripts/orca.mjs';

const base = argumento('base', 'http://127.0.0.1:8201');
const caminho = argumento('caminho', '/resultado/index.html');
const pagina = argumento('page', '');

const MEDIDAS = `JSON.stringify({
  innerW: window.innerWidth, innerH: window.innerHeight,
  clientW: document.documentElement.clientWidth,
  clientH: document.documentElement.clientHeight,
  dpr: window.devicePixelRatio,
  scrollH: document.documentElement.scrollHeight
})`;

const ACAO_DETALHE = `(function () {
  var b = document.querySelector('[data-testid="falha-P0171"]');
  if (b) b.click();
  return 'ok';
})()`;

function tamanhoPng(arquivo) {
  const b = fs.readFileSync(arquivo);
  return { largura: b.readUInt32BE(16), altura: b.readUInt32BE(20) };
}

const TAMANHOS = [
  { nome: 'desktop', largura: 1440, altura: 1000, escala: 1, mobile: false },
  { nome: 'mobile', largura: 390, altura: 844, escala: 3, mobile: true },
];

const CENARIOS = [
  { id: 'carregando', url: 'carregando' },
  { id: 'dados', url: 'dados' },
  { id: 'vazio', url: 'vazio' },
  { id: 'erro', url: 'erro' },
  { id: 'dados-com-detalhe', url: 'dados', acao: ACAO_DETALHE },
];

const p = pagina || orca(['tab', 'create', '--url', `${base}${caminho}?cenario=dados`]).browserPageId;
const linhas = [];

for (const t of TAMANHOS) {
  const argsViewport = [
    'viewport', '--page', p,
    '--width', String(t.largura),
    '--height', String(t.altura),
    '--scale', String(t.escala),
  ];
  if (t.mobile) argsViewport.push('--mobile');
  orca(argsViewport);

  for (const c of CENARIOS) {
    orca(['goto', '--page', p, '--url', `${base}${caminho}?cenario=${c.url}`]);
    orca(argsViewport);
    esperar(400);
    if (c.acao) orca(['eval', '--page', p, '--expression', c.acao]);
    esperar(250);
    const m = avaliar(p, MEDIDAS);
    const tiro = orca(['screenshot', '--page', p, '--format', 'png']);
    const png = tamanhoPng(tiro.path);
    linhas.push({ tamanho: t.nome, cenario: c.id, tipo: 'viewport', medidas: m, png });
    process.stdout.write(
      `${t.nome.padEnd(8)} ${c.id.padEnd(18)} innerW=${m.innerW} clientW=${m.clientW} innerH=${m.innerH} -> PNG ${png.largura}x${png.altura}\n`,
    );
  }

  orca(['goto', '--page', p, '--url', `${base}${caminho}?cenario=dados`]);
  orca(argsViewport);
  esperar(400);
  const m = avaliar(p, MEDIDAS);
  const inteira = orca(['full-screenshot', '--page', p, '--format', 'png']);
  const png = tamanhoPng(inteira.path);
  linhas.push({ tamanho: t.nome, cenario: 'pagina-inteira', tipo: 'full', medidas: m, png });
  process.stdout.write(
    `${t.nome.padEnd(8)} ${'pagina-inteira'.padEnd(18)} innerW=${m.innerW} clientW=${m.clientW} scrollH=${m.scrollH} -> PNG ${png.largura}x${png.altura}\n`,
  );
}

const destino = argumento('saida', '');
if (destino) fs.writeFileSync(destino, `${JSON.stringify(linhas, null, 2)}\n`, 'utf8');
