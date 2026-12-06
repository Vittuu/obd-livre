#!/usr/bin/env node
/**
 * Monta, a partir de `apresentacao/coleta.json`:
 *
 *   apresentacao/comparador/dados.json   dados neutros da galeria A–H (sem identidade)
 *   apresentacao/pacote-cego/            pacote fechado para o avaliador cego
 *
 *   node apresentacao/scripts/gerar-apresentacao.mjs
 *
 * Nada aqui escreve avaliação, nota ou vencedor, e nada revela qual ferramenta fez qual
 * letra: a identidade mora só em `comparacao-cega/mapa-cego.json`, que não entra no pacote.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPERIMENTO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const COLETA = path.join(EXPERIMENTO, 'apresentacao', 'coleta.json');
const COMPARADOR = path.join(EXPERIMENTO, 'apresentacao', 'comparador');
const PACOTE = path.join(EXPERIMENTO, 'apresentacao', 'pacote-cego');

const LETRAS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const CENARIOS = [
  { id: 'dados', rotulo: 'Dados disponíveis' },
  { id: 'carregando', rotulo: 'Carregando' },
  { id: 'vazio', rotulo: 'Vazio' },
  { id: 'erro', rotulo: 'Erro' },
  { id: 'dados-com-detalhe', rotulo: 'Detalhe da falha aberto' },
  { id: 'pagina-inteira', rotulo: 'Página inteira' },
];
const TAMANHOS = [
  { id: 'desktop-1440x1000', rotulo: 'Desktop 1440x1000' },
  { id: 'mobile-390x844', rotulo: 'Mobile 390x844' },
];

/**
 * Capturas tiradas do conjunto principal por defeito do próprio arquivo, não do resultado.
 * O original fica preservado em `coleta/<letra>/evidencias/` e em
 * `apresentacao/anexos-evidencia/`, identificado. Nada é retocado nem recomposto.
 */
const CAPTURAS_EXCLUIDAS = {
  G: {
    'mobile-390x844-pagina-inteira.png':
      'Artefato de montagem: a imagem repete o cabeçalho depois de "Falhas registradas", ' +
      'então não serve para julgar continuidade da página. É defeito da captura, não da tela. ' +
      'O original está em apresentacao/anexos-evidencia/ e a tela real pode ser vista na cópia ' +
      'navegável. O parecer cego já havia excluído esta imagem do julgamento.',
  },
};

function exclusao(letra, nome) {
  return CAPTURAS_EXCLUIDAS[letra]?.[nome] || null;
}

function copiarPasta(origem, destino, filtro = () => true) {
  fs.mkdirSync(destino, { recursive: true });
  for (const item of fs.readdirSync(origem, { withFileTypes: true })) {
    const de = path.join(origem, item.name);
    const para = path.join(destino, item.name);
    if (item.isDirectory()) copiarPasta(de, para, filtro);
    else if (filtro(item.name)) fs.copyFileSync(de, para);
  }
}

/** Linha neutra de uma letra: nada que diga qual ferramenta foi usada. */
function linhaNeutra(relato) {
  if (!relato || relato.pendente) {
    return { letra: relato?.letra, estado: 'pendente', motivo: 'o ensaio ainda está em execução' };
  }
  const pngsExtras = (relato.evidenciasExtras || []).filter((nome) => nome.endsWith('.png'));
  // Capturas que o próprio ensaio descartou e guardou só para auditoria. Não são auxiliares
  // de comparação e não entram em lugar nenhum da apresentação.
  const substituidas = pngsExtras.filter((nome) => /capturas-invalidas/i.test(nome));
  const auxiliares = pngsExtras.filter((nome) => !/capturas-invalidas/i.test(nome));
  return {
    letra: relato.letra,
    estado: 'coletado',
    checagens: {
      total: relato.verificacao?.total ?? null,
      passaram: relato.verificacao?.passaram ?? null,
      falharam: relato.verificacao?.falharam ?? null,
      porTamanho: relato.verificacao?.tamanhos ?? [],
      geradoEm: relato.verificacao?.gerado ?? null,
    },
    capturasPadronizadas: relato.capturasCanonicas ?? 0,
    capturasAuxiliares: auxiliares,
    capturasSubstituidas: substituidas.length,
    capturasExcluidas: Object.entries(CAPTURAS_EXCLUIDAS[relato.letra] || {}).map(
      ([nome, motivo]) => ({ nome, motivo }),
    ),
    tema: relato.respondeAoTemaDoSistema
      ? 'responde ao modo escuro do sistema'
      : 'fixa o tema claro',
    dimensoesViewport: relato.dimensoesViewport || null,
    avisosDeCaptura: relato.avisos || [],
    declaraColorScheme: Boolean(relato.declaraColorScheme),
    conteudoObrigatorioCompleto: relato.manifesto?.obrigatorioCompleto ?? null,
    inventouConteudo: relato.manifesto?.inventouConteudo ?? null,
    consoleLimpo: relato.manifesto?.consoleLimpo ?? null,
    requisicoesExternas: relato.manifesto?.requisicoesExternas ?? null,
    implementacao: `../../coleta/${relato.letra}/implementacao/index.html`,
    evidencias: `../../coleta/${relato.letra}/evidencias`,
  };
}

const NOTA_AMBIENTE = [
  'As capturas são nativas: cada variante foi fotografada como ela mesma se desenha, no mesmo',
  'ambiente (browser embutido do Orca, desktop 1440x1000 e mobile 390x844, nos mesmos cenários).',
  'O ambiente estava em modo escuro, então as variantes que respeitam o tema do sistema aparecem',
  'escuras e as que fixam claro aparecem claras. Isso é decisão de cada resultado, não diferença',
  'de ambiente: nenhum token foi injetado e nenhum estilo foi mudado para igualar o tema.',
  'Capturas auxiliares em modo claro, quando existem, estão marcadas como modificadas e não',
  'substituem as padronizadas.',
].join(' ');

const NOTA_MEDICOES = [
  'Medições de contraste e acessibilidade foram feitas por cada ensaio, com cobertura diferente',
  'entre eles. Elas valem como reportadas/medidas por quem executou, e não formam um ranking',
  'numérico: as amostras não são as mesmas.',
].join(' ');

const NOTA_ORCAMENTO = [
  'As passadas de edição e de revisão variaram por fluxo, de 4 a 8, e não foram niveladas.',
  'Isto não é um benchmark científico com orçamento idêntico: é um teste comparativo único,',
  'com uma execução por ferramenta.',
].join(' ');

const NOTA_MODELO = [
  'O modelo observado foi o mesmo nas oito variantes (claude-opus-5[1m]), e o agente foi Claude',
  'em todas. O esforço, porém, só foi confirmado em três ensaios, que leram CLAUDE_EFFORT=high;',
  'os outros cinco registram "não informado pelo ambiente". Não dá para afirmar que o esforço foi',
  'uniforme, apenas que não há evidência de que tenha sido diferente.',
].join(' ');

const NOTA_DIMENSOES = [
  'As capturas saem em pixels CSS e as oito letras estão no mesmo tamanho: 1440x1000 nos cenários',
  'de desktop e 390x844 nos de mobile, conferido arquivo a arquivo pelo cabeçalho PNG. A página',
  'inteira tem a largura do viewport e a altura natural da página, que muda de variante para',
  'variante. Uma letra tinha tamanhos mistos na primeira entrega; o próprio ensaio recapturou e',
  'guardou as antigas à parte, sem mudar uma linha da implementação, que continua byte a byte a',
  'mesma. As capturas descartadas não entram na comparação nem no pacote.',
].join(' ');

const NOTA_TEMPO = [
  'Tempo total de execução não compara velocidade: a máquina rodou vários ensaios em paralelo.',
].join(' ');

function main() {
  if (!fs.existsSync(COLETA)) {
    process.stderr.write(`Rode antes: node apresentacao/scripts/coletar.mjs\n`);
    process.exitCode = 1;
    return;
  }
  const coleta = JSON.parse(fs.readFileSync(COLETA, 'utf8'));
  const porLetra = Object.fromEntries(coleta.relatos.map((r) => [r.letra, r]));

  const dados = {
    gerado: new Date().toISOString(),
    commitBase: coleta.commitBase,
    cenarios: CENARIOS,
    tamanhos: TAMANHOS,
    notas: {
      ambiente: NOTA_AMBIENTE,
      medicoes: NOTA_MEDICOES,
      tempo: NOTA_TEMPO,
      orcamento: NOTA_ORCAMENTO,
      modelo: NOTA_MODELO,
      dimensoes: NOTA_DIMENSOES,
    },
    base: {
      letra: 'Base',
      estado: 'referência',
      implementacao: '../../base/index.html',
      evidencias: '../../evidencias/base',
      descricao: 'A tela de partida, igual para todos. Não é uma variante e não entra na comparação.',
    },
    variantes: LETRAS.map((letra) => linhaNeutra(porLetra[letra] || { letra, pendente: true })),
  };

  fs.mkdirSync(COMPARADOR, { recursive: true });
  fs.writeFileSync(path.join(COMPARADOR, 'dados.json'), `${JSON.stringify(dados, null, 2)}\n`, 'utf8');
  process.stdout.write(`comparador/dados.json: ${dados.variantes.filter((v) => v.estado === 'coletado').length} coletadas, ` +
    `${dados.variantes.filter((v) => v.estado === 'pendente').length} pendentes\n`);

  // --- Pacote cego -------------------------------------------------------
  fs.rmSync(PACOTE, { recursive: true, force: true });
  fs.mkdirSync(path.join(PACOTE, 'capturas'), { recursive: true });

  let copiadas = 0;
  for (const variante of dados.variantes) {
    if (variante.estado !== 'coletado') continue;
    const origem = path.join(EXPERIMENTO, 'coleta', variante.letra, 'evidencias');
    const destino = path.join(PACOTE, 'capturas', variante.letra);
    fs.mkdirSync(destino, { recursive: true });
    // Só as doze capturas padronizadas: nada de log, script ou relatório que revele a ferramenta.
    for (const tamanho of TAMANHOS) {
      for (const cenario of CENARIOS) {
        const nome = `${tamanho.id}-${cenario.id}.png`;
        if (exclusao(variante.letra, nome)) continue;
        const arquivo = path.join(origem, nome);
        if (fs.existsSync(arquivo)) {
          fs.copyFileSync(arquivo, path.join(destino, nome));
          copiadas += 1;
        }
      }
    }
  }

  copiarPasta(
    path.join(EXPERIMENTO, 'evidencias', 'base'),
    path.join(PACOTE, 'capturas', 'referencia-base'),
    (nome) => nome.endsWith('.png'),
  );

  fs.copyFileSync(path.join(EXPERIMENTO, 'BRIEFING.md'), path.join(PACOTE, 'BRIEFING.md'));
  fs.copyFileSync(
    path.join(EXPERIMENTO, 'apresentacao', 'modelos', 'pacote-leia-me.md'),
    path.join(PACOTE, 'LEIA-ME.md'),
  );

  const funcionais = {
    gerado: dados.gerado,
    aviso: 'Dados funcionais neutros. Nenhuma linha aqui diz qual ferramenta produziu qual letra.',
    notas: dados.notas,
    variantes: dados.variantes.map((v) =>
      v.estado === 'coletado'
        ? {
            letra: v.letra,
            estado: v.estado,
            checagens: v.checagens,
            capturasPadronizadas: v.capturasPadronizadas,
            tema: v.tema,
            dimensoesViewport: v.dimensoesViewport,
            capturasSubstituidas: v.capturasSubstituidas,
            capturasExcluidas: v.capturasExcluidas,
            avisosDeCaptura: v.avisosDeCaptura,
            conteudoObrigatorioCompleto: v.conteudoObrigatorioCompleto,
            inventouConteudo: v.inventouConteudo,
            consoleLimpo: v.consoleLimpo,
            requisicoesExternas: v.requisicoesExternas,
          }
        : v,
    ),
  };
  fs.writeFileSync(
    path.join(PACOTE, 'dados-funcionais.json'),
    `${JSON.stringify(funcionais, null, 2)}\n`,
    'utf8',
  );

  process.stdout.write(`pacote-cego: ${copiadas} capturas de variantes + a referência da base\n`);
  process.stdout.write(`${PACOTE}\n`);
}

main();
