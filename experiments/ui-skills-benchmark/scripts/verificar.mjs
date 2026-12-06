#!/usr/bin/env node
/**
 * Roda as verificações funcionais da tela num navegador de verdade, pelo browser do Orca.
 *
 *   node scripts/servir.mjs --raiz .            (noutro terminal)
 *   node scripts/verificar.mjs --saida evidencias/base/verificacao.json
 *   node scripts/verificar.mjs --caminho /variantes/C/index.html --saida evidencias/C/verificacao.json
 *
 * O roteiro das checagens está em `scripts/verificacoes.js` e roda dentro da página,
 * então vale igual para qualquer variante. Sai com código 1 se alguma checagem falhar.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { orca, avaliar, argumento, esperar } from './orca.mjs';

const PASTA_EXPERIMENTO = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const TAMANHOS = [
  { nome: 'desktop', largura: 1440, altura: 1000, escala: 1, mobile: false },
  { nome: 'mobile', largura: 390, altura: 844, escala: 3, mobile: true },
];

const base = argumento('base', 'http://127.0.0.1:8181');
const caminho = argumento('caminho', '/base/index.html');
const saida = argumento('saida', '');
const urlDe = (cenario) => `${base}${caminho}?cenario=${cenario}`;

const RODAR_VERIFICACOES = `import('/scripts/verificacoes.js?v=' + Date.now()).then(function (m) {
  return JSON.stringify(m.verificar());
})`;

const CENARIO_PELA_URL = `JSON.stringify((function () {
  function visivel(testid) {
    var el = document.querySelector('[data-testid="' + testid + '"]');
    if (!el || el.hidden || !el.getClientRects().length) return false;
    var s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none';
  }
  return {
    carregando: visivel('estado-carregando'),
    vazio: visivel('estado-vazio'),
    erro: visivel('estado-erro'),
    leituras: visivel('regiao-leituras'),
  };
})())`;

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

function abrirPagina() {
  const existente = argumento('page', '');
  if (existente) return existente;
  return orca(['tab', 'create', '--url', urlDe('dados')]).browserPageId;
}

function main() {
  const pagina = abrirPagina();
  const relatorio = {
    gerado: new Date().toISOString(),
    url: urlDe('dados'),
    pagina,
    tamanhos: [],
    cenariosPelaUrl: [],
    total: 0,
    passaram: 0,
    falharam: 0,
  };

  for (const tamanho of TAMANHOS) {
    const args = ajustarTamanho(pagina, tamanho);
    orca(['goto', '--page', pagina, '--url', urlDe('dados')]);
    // Cada navegação zera o tamanho forçado, então ele é reaplicado depois do goto.
    orca(args);
    esperar(300);

    const resultado = avaliar(pagina, RODAR_VERIFICACOES);
    relatorio.tamanhos.push({ tamanho: tamanho.nome, ...resultado });
    relatorio.total += resultado.total;
    relatorio.passaram += resultado.passaram;
    relatorio.falharam += resultado.falharam;

    process.stdout.write(
      `${resultado.falharam === 0 ? 'OK    ' : 'FALHOU'} ${tamanho.nome} ` +
        `${tamanho.largura}x${tamanho.altura}: ${resultado.passaram}/${resultado.total} checagens\n`,
    );
    for (const item of resultado.itens.filter((i) => !i.passou)) {
      process.stdout.write(`       - ${item.grupo} | ${item.nome}${item.detalhe ? ` | ${item.detalhe}` : ''}\n`);
    }
  }

  // O endereço com ?cenario= precisa continuar abrindo a tela no cenário pedido:
  // é assim que as capturas de todas as variantes são tiradas.
  const esperadoPelaUrl = { carregando: 'carregando', vazio: 'vazio', erro: 'erro', dados: 'leituras' };
  ajustarTamanho(pagina, TAMANHOS[0]);
  for (const [cenario, chave] of Object.entries(esperadoPelaUrl)) {
    orca(['goto', '--page', pagina, '--url', urlDe(cenario)]);
    esperar(200);
    const visto = avaliar(pagina, CENARIO_PELA_URL);
    const passou = visto[chave] === true;
    relatorio.cenariosPelaUrl.push({ cenario, passou, visto });
    relatorio.total += 1;
    relatorio[passou ? 'passaram' : 'falharam'] += 1;
    process.stdout.write(
      `${passou ? 'OK    ' : 'FALHOU'} ?cenario=${cenario} abre no estado certo` +
        `${passou ? '' : ` ${JSON.stringify(visto)}`}\n`,
    );
  }

  process.stdout.write(
    `\nTotal: ${relatorio.passaram}/${relatorio.total} checagens passaram, ${relatorio.falharam} falharam.\n`,
  );

  if (saida) {
    const destino = path.resolve(PASTA_EXPERIMENTO, saida);
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    fs.writeFileSync(destino, `${JSON.stringify(relatorio, null, 2)}\n`, 'utf8');
    process.stdout.write(`Relatório salvo em ${destino}\n`);
  }

  process.exitCode = relatorio.falharam === 0 ? 0 : 1;
}

main();
