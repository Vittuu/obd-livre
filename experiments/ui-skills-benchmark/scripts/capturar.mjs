#!/usr/bin/env node
/**
 * Tira as capturas padronizadas da tela, pelo browser do Orca.
 *
 *   node scripts/servir.mjs --raiz .            (noutro terminal)
 *   node scripts/capturar.mjs --variante base
 *   node scripts/capturar.mjs --variante C --caminho /variantes/C/index.html
 *
 * Gera, em `evidencias/<variante>/`:
 *   desktop-1440x1000-<cenario>.png   e   mobile-390x844-<cenario>.png
 *   para carregando, dados, vazio, erro e dados-com-detalhe
 *   mais desktop-1440x1000-pagina-inteira.png e mobile-390x844-pagina-inteira.png
 *
 * Mesmos tamanhos e mesmos cenários para as oito variantes, para a comparação ser justa.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { orca, argumento, esperar } from './orca.mjs';

const PASTA_EXPERIMENTO = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const TAMANHOS = [
  { nome: 'desktop', largura: 1440, altura: 1000, escala: 1, mobile: false },
  { nome: 'mobile', largura: 390, altura: 844, escala: 3, mobile: true },
];

/** Cenários capturados, na ordem. `acao` roda na página depois do carregamento. */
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

const base = argumento('base', 'http://127.0.0.1:8181');
const caminho = argumento('caminho', '/base/index.html');
const variante = argumento('variante', 'base');
const destino = path.resolve(PASTA_EXPERIMENTO, argumento('destino', `evidencias/${variante}`));

const urlDe = (cenario) => `${base}${caminho}?cenario=${cenario}`;

function ajustarTamanho(pagina, tamanho) {
  const args = [
    'viewport', '--page', pagina,
    '--width', String(tamanho.largura),
    '--height', String(tamanho.altura),
    '--scale', String(tamanho.escala),
  ];
  if (tamanho.mobile) args.push('--mobile');
  orca(args);
  return args;
}

function guardar(origem, nome) {
  fs.mkdirSync(destino, { recursive: true });
  const arquivo = path.join(destino, nome);
  fs.copyFileSync(origem, arquivo);
  return arquivo;
}

function main() {
  const pagina = argumento('page', '') || orca(['tab', 'create', '--url', urlDe('dados')]).browserPageId;
  const geradas = [];

  for (const tamanho of TAMANHOS) {
    const argsViewport = ajustarTamanho(pagina, tamanho);
    const prefixo = `${tamanho.nome}-${tamanho.largura}x${tamanho.altura}`;

    for (const cenario of CENARIOS) {
      orca(['goto', '--page', pagina, '--url', urlDe(cenario.url)]);
      // Cada navegação zera o tamanho forçado: reaplicar antes de capturar.
      orca(argsViewport);
      esperar(400);
      if (cenario.acao) orca(['eval', '--page', pagina, '--expression', cenario.acao]);
      esperar(250);

      const tiro = orca(['screenshot', '--page', pagina, '--format', 'png']);
      const arquivo = guardar(tiro.path, `${prefixo}-${cenario.id}.png`);
      geradas.push(arquivo);
      process.stdout.write(`${path.relative(PASTA_EXPERIMENTO, arquivo)}\n`);
    }

    orca(['goto', '--page', pagina, '--url', urlDe('dados')]);
    orca(argsViewport);
    esperar(400);
    const inteira = orca(['full-screenshot', '--page', pagina, '--format', 'png']);
    const arquivoInteiro = guardar(inteira.path, `${prefixo}-pagina-inteira.png`);
    geradas.push(arquivoInteiro);
    process.stdout.write(`${path.relative(PASTA_EXPERIMENTO, arquivoInteiro)}\n`);
  }

  process.stdout.write(`\n${geradas.length} capturas em ${destino}\n`);
}

main();
