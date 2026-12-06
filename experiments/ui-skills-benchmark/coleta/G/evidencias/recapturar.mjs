/**
 * Recaptura das evidências do ensaio G, com dimensão verificada no cabeçalho PNG.
 *
 * Mesmos seis cenários, mesmos tamanhos e mesmos nomes de arquivo que
 * `scripts/capturar.mjs` produz — este arquivo não substitui o capturador comum,
 * ele só refaz as imagens deste ensaio garantindo a dimensão combinada.
 *
 * O que muda em relação à primeira execução:
 *  1. o viewport é reaplicado imediatamente antes de cada captura;
 *  2. cada PNG tem largura e altura lidas do IHDR logo depois de salvo, e a
 *     captura é repetida se a dimensão não bater (até 4 tentativas);
 *  3. a página inteira é capturada num viewport da largura do ensaio e de altura
 *     igual à altura natural do documento, estabilizada por iteração. Sem isso o
 *     `full-screenshot` sai com a largura do conteúdo (1425 px no desktop), porque
 *     a barra de rolagem clássica do Windows ocupa 15 px da largura do viewport.
 *
 * Nenhum pixel é esticado, recortado ou acrescentado: o que não fecha é reportado.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { orca, avaliar, argumento, esperar } from '../../scripts/orca.mjs';

const PASTA = path.resolve(fileURLToPath(new URL('.', import.meta.url)));

const TAMANHOS = [
  { nome: 'desktop', largura: 1440, altura: 1000, escala: 1, mobile: false },
  { nome: 'mobile', largura: 390, altura: 844, escala: 3, mobile: true },
];

const CENARIOS = [
  { id: 'carregando', url: 'carregando' },
  { id: 'dados', url: 'dados' },
  { id: 'vazio', url: 'vazio' },
  { id: 'erro', url: 'erro' },
  {
    id: 'dados-com-detalhe',
    url: 'dados',
    acao: `(function () {
      var b = document.querySelector('[data-testid="falha-P0171"]');
      if (b) b.click();
      return 'ok';
    })()`,
  },
];

const MEDIDAS = `JSON.stringify({
  innerW: window.innerWidth, innerH: window.innerHeight,
  clientW: document.documentElement.clientWidth,
  clientH: document.documentElement.clientHeight,
  scrollH: document.documentElement.scrollHeight,
  dpr: window.devicePixelRatio
})`;

const base = argumento('base', 'http://127.0.0.1:8201');
const caminho = argumento('caminho', '/resultado/index.html');
const pagina = argumento('page', '');
const urlDe = (cenario) => `${base}${caminho}?cenario=${cenario}`;

function tamanhoPng(arquivo) {
  const b = fs.readFileSync(arquivo);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error(`${arquivo} não é PNG`);
  return { largura: b.readUInt32BE(16), altura: b.readUInt32BE(20) };
}

function aplicarViewport(p, largura, altura, escala, mobile) {
  const args = [
    'viewport', '--page', p,
    '--width', String(largura),
    '--height', String(altura),
    '--scale', String(escala),
  ];
  if (mobile) args.push('--mobile');
  orca(args);
  return args;
}

const relatorio = { gerado: new Date().toISOString(), base, caminho, itens: [] };
const p = pagina || orca(['tab', 'create', '--url', urlDe('dados')]).browserPageId;

/** Captura e confere a dimensão; repete enquanto não bater. */
function capturarConferindo(nomeArquivo, esperado, preparar, { inteira = false, tentativas = 4 } = {}) {
  let ultima = null;
  for (let i = 1; i <= tentativas; i += 1) {
    const medidas = preparar();
    const tiro = orca([inteira ? 'full-screenshot' : 'screenshot', '--page', p, '--format', 'png']);
    const png = tamanhoPng(tiro.path);
    ultima = { png, medidas, tentativa: i, origem: tiro.path };
    const larguraOk = png.largura === esperado.largura;
    const alturaOk = esperado.altura === null ? png.altura > 0 : png.altura === esperado.altura;
    if (larguraOk && alturaOk) {
      const destino = path.join(PASTA, nomeArquivo);
      fs.copyFileSync(tiro.path, destino);
      const conferido = tamanhoPng(destino);
      relatorio.itens.push({
        arquivo: nomeArquivo,
        esperado,
        obtido: conferido,
        ok: true,
        tentativas: i,
        medidasDaPagina: medidas,
      });
      process.stdout.write(
        `OK     ${nomeArquivo.padEnd(38)} ${conferido.largura}x${conferido.altura} (tentativa ${i})\n`,
      );
      return true;
    }
    process.stdout.write(
      `repete ${nomeArquivo.padEnd(38)} saiu ${png.largura}x${png.altura}, esperado ` +
        `${esperado.largura}x${esperado.altura ?? 'natural'} (tentativa ${i})\n`,
    );
    esperar(500);
  }
  relatorio.itens.push({
    arquivo: nomeArquivo,
    esperado,
    obtido: ultima ? ultima.png : null,
    ok: false,
    tentativas,
    medidasDaPagina: ultima ? ultima.medidas : null,
  });
  process.stdout.write(`FALHOU ${nomeArquivo}: não atingiu a dimensão pedida em ${tentativas} tentativas\n`);
  return false;
}

let tudoOk = true;

for (const t of TAMANHOS) {
  const prefixo = `${t.nome}-${t.largura}x${t.altura}`;

  for (const c of CENARIOS) {
    const ok = capturarConferindo(
      `${prefixo}-${c.id}.png`,
      { largura: t.largura, altura: t.altura },
      () => {
        orca(['goto', '--page', p, '--url', urlDe(c.url)]);
        aplicarViewport(p, t.largura, t.altura, t.escala, t.mobile);
        esperar(450);
        if (c.acao) orca(['eval', '--page', p, '--expression', c.acao]);
        esperar(250);
        aplicarViewport(p, t.largura, t.altura, t.escala, t.mobile);
        esperar(200);
        return avaliar(p, MEDIDAS);
      },
    );
    tudoOk = tudoOk && ok;
  }

  // Página inteira: largura do ensaio, altura natural do documento.
  // O viewport é esticado na vertical até o documento caber, o que elimina a
  // barra de rolagem e devolve a largura cheia do ensaio ao layout.
  let alturaAlvo = t.altura;
  let medidas = null;
  orca(['goto', '--page', p, '--url', urlDe('dados')]);
  for (let i = 0; i < 5; i += 1) {
    aplicarViewport(p, t.largura, alturaAlvo, t.escala, t.mobile);
    esperar(400);
    medidas = avaliar(p, MEDIDAS);
    const precisa = medidas.scrollH;
    if (precisa === alturaAlvo && medidas.clientW === t.largura) break;
    alturaAlvo = precisa;
  }

  const ok = capturarConferindo(
    `${prefixo}-pagina-inteira.png`,
    { largura: t.largura, altura: alturaAlvo },
    () => {
      aplicarViewport(p, t.largura, alturaAlvo, t.escala, t.mobile);
      esperar(350);
      return avaliar(p, MEDIDAS);
    },
    { inteira: true },
  );
  tudoOk = tudoOk && ok;
  relatorio[`alturaNatural_${t.nome}`] = alturaAlvo;
}

const saida = argumento('saida', '');
if (saida) {
  fs.writeFileSync(path.resolve(PASTA, saida), `${JSON.stringify(relatorio, null, 2)}\n`, 'utf8');
  process.stdout.write(`\nRelatório de captura em ${path.resolve(PASTA, saida)}\n`);
}

process.stdout.write(`\n${tudoOk ? 'Todas as capturas bateram a dimensão pedida.' : 'HOUVE CAPTURA FORA DA DIMENSÃO.'}\n`);
process.exitCode = tudoOk ? 0 : 1;
