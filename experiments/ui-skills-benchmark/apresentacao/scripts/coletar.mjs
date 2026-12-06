#!/usr/bin/env node
/**
 * Coleta os resultados concluídos dos ensaios para `coleta/<letra>/`.
 *
 *   node apresentacao/scripts/coletar.mjs
 *   node apresentacao/scripts/coletar.mjs --so A,B
 *
 * Exporta cada ensaio do commit indicado com `git archive`, sem tocar na árvore do ensaio
 * e sem misturar o `resultado/` de um com o do outro. Depois confere integridade:
 * ancestralidade do commit base, se os arquivos comuns (base/, BRIEFING, PROTOCOLO,
 * scripts, fontes) continuam intactos, se o escopo ficou dentro do experimento, se o
 * manifesto tem os campos obrigatórios, e se as evidências batem com o que foi declarado.
 *
 * Não altera nenhum resultado. Discrepância vira linha de relatório, não correção.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPERIMENTO = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RAIZ_WORKSPACES = path.resolve('C:/Users/victo/orca/workspaces/obd-livre');
const CAMINHO_NO_REPO = 'experiments/ui-skills-benchmark';
const COMMIT_BASE = '02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd';

/** Arquivos que precisam continuar idênticos à base em todos os ensaios. */
const IMUTAVEIS = [
  `${CAMINHO_NO_REPO}/base/`,
  `${CAMINHO_NO_REPO}/BRIEFING.md`,
  `${CAMINHO_NO_REPO}/PROTOCOLO.md`,
  `${CAMINHO_NO_REPO}/scripts/`,
  `${CAMINHO_NO_REPO}/FONTES.md`,
  `${CAMINHO_NO_REPO}/fontes/`,
  `${CAMINHO_NO_REPO}/manifesto/manifesto.schema.json`,
];

/** As doze capturas padronizadas que todo ensaio precisa entregar. */
const CENARIOS = ['carregando', 'dados', 'vazio', 'erro', 'dados-com-detalhe', 'pagina-inteira'];
const CAPTURAS_CANONICAS = [
  ...CENARIOS.map((c) => `desktop-1440x1000-${c}.png`),
  ...CENARIOS.map((c) => `mobile-390x844-${c}.png`),
];

/**
 * Ensaios. `pendente: true` significa que o coordenador ainda não entregou o commit:
 * o workspace NÃO é lido nem tocado enquanto estiver assim.
 */
export const ENSAIOS = [
  { letra: 'A', workspace: 'ensaio-ui-taste', commit: '8f7acd5386ea0ab116f7e3ec98c02f6939fe1e43', evidencias: 'evidencias/resultado' },
  { letra: 'B', workspace: 'ensaio-ui-jakub', commit: '3e1ae0224e48ca93a2c3e1bd30ef6254a8f32580', evidencias: 'evidencias/B' },
  { letra: 'C', workspace: 'ensaio-ui-vercel', commit: '31082fb3f01d8bec76f62ceb08d55dc59b556e47', evidencias: 'evidencias/C' },
  { letra: 'D', workspace: 'ensaio-ui-emil', commit: '55ab194aafa8a17ada110e30e1fda241ef8af870', evidencias: 'evidencias/D' },
  { letra: 'E', workspace: 'ensaio-ui-uiux', commit: 'ae324d6898069e2a34b30873c7f9e73b967d1857', evidencias: 'evidencias/E' },
  { letra: 'F', workspace: 'ensaio-ui-anthropic', commit: 'b259314ef8fd0bc77bed3463fb74c69ef0a16204', evidencias: 'evidencias/F' },
  { letra: 'G', workspace: 'ensaio-ui-controle', commit: 'e86aa56985c1e9f6436d04f45cb39083cb39426a', evidencias: 'evidencias/resultado' },
  { letra: 'H', workspace: 'ensaio-ui-impeccable', commit: '29d12955b2600fdd6dc16f54300b301a081ff9f2', evidencias: 'evidencias/H' },
];

function argumento(nome, padrao) {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : padrao;
}

function git(dir, args, { binario = false } = {}) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: binario ? 'buffer' : 'utf8',
    maxBuffer: 512 * 1024 * 1024,
  });
}

function gitSilencioso(dir, args) {
  try {
    return git(dir, args).trim();
  } catch {
    return null;
  }
}

/** Largura e altura de um PNG, lidas direto do cabeçalho IHDR. */
function dimensoesPng(arquivo) {
  const cabecalho = Buffer.alloc(24);
  const descritor = fs.openSync(arquivo, 'r');
  try {
    fs.readSync(descritor, cabecalho, 0, 24, 0);
  } finally {
    fs.closeSync(descritor);
  }
  if (cabecalho.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { largura: cabecalho.readUInt32BE(16), altura: cabecalho.readUInt32BE(20) };
}

function sha256(arquivo) {
  return crypto.createHash('sha256').update(fs.readFileSync(arquivo)).digest('hex');
}

function limpar(destino) {
  fs.rmSync(destino, { recursive: true, force: true });
  fs.mkdirSync(destino, { recursive: true });
}

/**
 * Extrai um subdiretório de um commit, arquivo por arquivo, preservando os bytes exatos.
 * Sem `tar`: o bsdtar do Windows tropeça em caminhos com letra de unidade.
 */
function extrair(dir, commit, caminhoNoRepo, destino) {
  fs.mkdirSync(destino, { recursive: true });
  const lista = (gitSilencioso(dir, ['ls-tree', '-r', '--name-only', commit, '--', caminhoNoRepo]) || '')
    .split('\n')
    .filter(Boolean);

  for (const arquivo of lista) {
    const relativo = arquivo.slice(`${caminhoNoRepo}/`.length);
    const alvo = path.join(destino, relativo.replaceAll('/', path.sep));
    fs.mkdirSync(path.dirname(alvo), { recursive: true });
    fs.writeFileSync(alvo, git(dir, ['show', `${commit}:${arquivo}`], { binario: true }));
  }
  return lista.length;
}

function listarArquivos(dir, prefixo = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const relativo = prefixo ? `${prefixo}/${item.name}` : item.name;
    return item.isDirectory()
      ? listarArquivos(path.join(dir, item.name), relativo)
      : [relativo];
  });
}

const CAMPOS_OBRIGATORIOS = [
  'rotulo', 'ferramenta', 'ambiente', 'execucao', 'verificacao', 'capturas', 'conteudo', 'limitacoes',
];

function conferirManifesto(manifesto, letra, verificacaoReal) {
  const problemas = [];
  for (const campo of CAMPOS_OBRIGATORIOS) {
    if (!(campo in manifesto)) problemas.push(`falta o campo obrigatório "${campo}"`);
  }
  if (manifesto.rotulo !== letra) problemas.push(`o rótulo do manifesto é "${manifesto.rotulo}", não "${letra}"`);
  if (manifesto.ambiente?.commitBase !== COMMIT_BASE) {
    problemas.push(`commitBase declarado "${manifesto.ambiente?.commitBase}" difere do commit da base`);
  }
  if (Array.isArray(manifesto.limitacoes) && manifesto.limitacoes.length === 0) {
    problemas.push('limitacoes está vazio');
  }
  if (verificacaoReal) {
    const declarado = manifesto.verificacao || {};
    for (const chave of ['total', 'passaram', 'falharam']) {
      if (declarado[chave] !== verificacaoReal[chave]) {
        problemas.push(
          `verificacao.${chave}: manifesto diz ${declarado[chave]}, o verificacao.json do ensaio diz ${verificacaoReal[chave]}`,
        );
      }
    }
  } else {
    problemas.push('não há verificacao.json nas evidências para conferir os números do manifesto');
  }
  if (manifesto.ferramenta?.tipo === 'skill' && manifesto.ferramenta?.executada !== true) {
    problemas.push('ferramenta do tipo skill com executada diferente de true');
  }
  return problemas;
}

function coletarUm(ensaio) {
  const { letra, workspace, commit, evidencias } = ensaio;
  const dir = path.join(RAIZ_WORKSPACES, workspace);
  const destino = path.join(EXPERIMENTO, 'coleta', letra);
  const relato = { letra, workspace, commit, avisos: [], erros: [] };

  if (!fs.existsSync(dir)) {
    relato.erros.push(`workspace não encontrado: ${dir}`);
    return relato;
  }
  if (gitSilencioso(dir, ['cat-file', '-t', commit]) !== 'commit') {
    relato.erros.push(`commit ${commit} não existe em ${workspace}`);
    return relato;
  }

  // Ancestralidade: o ensaio tem de descender do commit que congelou a base.
  let ancestral = false;
  try {
    git(dir, ['merge-base', '--is-ancestor', COMMIT_BASE, commit]);
    ancestral = true;
  } catch {
    ancestral = false;
  }
  relato.descendeDaBase = ancestral;
  if (!ancestral) relato.erros.push('o commit do ensaio não descende do commit base');

  relato.commitsDesdeABase = Number(gitSilencioso(dir, ['rev-list', '--count', `${COMMIT_BASE}..${commit}`]) || 0);

  // Um ensaio pode ter mais de um commit. Isso não relaxa a integridade: cada commit extra é
  // listado e classificado, e tocar a implementação depois do primeiro vira aviso explícito.
  const cadeia = (gitSilencioso(dir, ['log', '--reverse', '--format=%H %cI %s', `${COMMIT_BASE}..${commit}`]) || '')
    .split('\n')
    .filter(Boolean)
    .map((linha) => {
      const [sha, data, ...resto] = linha.split(' ');
      return { sha, data, assunto: resto.join(' ') };
    });
  relato.cadeiaDeCommits = cadeia;

  if (cadeia.length > 1) {
    const primeiro = cadeia[0].sha;
    const alteradosDepois = (gitSilencioso(dir, ['diff', '--name-only', primeiro, commit]) || '')
      .split('\n')
      .filter(Boolean)
      .map((a) => a.replace(`${CAMINHO_NO_REPO}/`, ''));

    // relatorio.md fica em resultado/, mas é metadado do ensaio, não implementação.
    const implementacaoTocada = alteradosDepois.filter(
      (a) => a.startsWith('resultado/') && !a.endsWith('relatorio.md'),
    );
    relato.commitsExtras = {
      depoisDe: primeiro,
      arquivosAlterados: alteradosDepois.length,
      implementacaoTocada,
      somenteEvidenciasEMetadados: implementacaoTocada.length === 0,
    };
    if (implementacaoTocada.length) {
      relato.avisos.push(
        `commits posteriores ao primeiro alteraram a implementação: ${implementacaoTocada.join(', ')}`,
      );
    }

    // Prova byte a byte de que a tela avaliada não mudou entre o primeiro commit e este.
    const diferentes = [];
    for (const arquivo of ['index.html', 'estilo.css', 'app.js']) {
      const caminho = `${CAMINHO_NO_REPO}/resultado/${arquivo}`;
      const antes = gitSilencioso(dir, ['rev-parse', `${primeiro}:${caminho}`]);
      const agora = gitSilencioso(dir, ['rev-parse', `${commit}:${caminho}`]);
      if (antes && agora && antes !== agora) diferentes.push(arquivo);
    }
    relato.commitsExtras.implementacaoIdenticaAoPrimeiroCommit = diferentes.length === 0;
    if (diferentes.length) {
      relato.erros.push(`a implementação mudou entre os commits do ensaio: ${diferentes.join(', ')}`);
    }
  }
  relato.assunto = gitSilencioso(dir, ['log', '-1', '--format=%s', commit]);
  relato.dataCommit = gitSilencioso(dir, ['log', '-1', '--format=%cI', commit]);

  // Os arquivos comuns precisam estar intactos.
  const tocouImutavel = (gitSilencioso(dir, ['diff', '--name-only', COMMIT_BASE, commit, '--', ...IMUTAVEIS]) || '')
    .split('\n').filter(Boolean);
  relato.imutaveisIntactos = tocouImutavel.length === 0;
  if (tocouImutavel.length) relato.erros.push(`alterou arquivo comum: ${tocouImutavel.join(', ')}`);

  // Escopo: nada fora da pasta do experimento.
  const alterados = (gitSilencioso(dir, ['diff', '--name-only', COMMIT_BASE, commit]) || '')
    .split('\n').filter(Boolean);
  const foraDoEscopo = alterados.filter((a) => !a.startsWith(`${CAMINHO_NO_REPO}/`));
  relato.arquivosAlterados = alterados.length;
  relato.foraDoEscopo = foraDoEscopo;
  if (foraDoEscopo.length) relato.erros.push(`alterou arquivo fora do experimento: ${foraDoEscopo.join(', ')}`);

  // Exportação.
  limpar(destino);
  extrair(dir, commit, `${CAMINHO_NO_REPO}/resultado`, path.join(destino, 'implementacao'));
  extrair(dir, commit, `${CAMINHO_NO_REPO}/${evidencias}`, path.join(destino, 'evidencias'));

  const relatorioOrigem = path.join(destino, 'implementacao', 'relatorio.md');
  if (fs.existsSync(relatorioOrigem)) {
    fs.renameSync(relatorioOrigem, path.join(destino, 'relatorio.md'));
  } else {
    relato.erros.push('o ensaio não entregou relatorio.md');
  }

  const manifestoBruto = gitSilencioso(dir, ['show', `${commit}:${CAMINHO_NO_REPO}/manifesto/${letra}.json`]);
  if (!manifestoBruto) {
    relato.erros.push(`manifesto/${letra}.json não existe no commit`);
  } else {
    fs.writeFileSync(path.join(destino, 'manifesto.json'), `${manifestoBruto}\n`, 'utf8');
  }

  // Conferência das evidências de fato presentes.
  const arquivosEvidencia = listarArquivos(path.join(destino, 'evidencias'));
  const faltando = CAPTURAS_CANONICAS.filter((nome) => !arquivosEvidencia.includes(nome));
  const extras = arquivosEvidencia.filter((nome) => !CAPTURAS_CANONICAS.includes(nome));
  relato.capturasCanonicas = CAPTURAS_CANONICAS.length - faltando.length;
  relato.capturasFaltando = faltando;
  relato.evidenciasExtras = extras;
  if (faltando.length) relato.erros.push(`faltam capturas padronizadas: ${faltando.join(', ')}`);

  // Dimensões das capturas padronizadas. O screenshot do Orca sai em pixels CSS, então
  // a largura de desktop aparece como 1440 ou 1425 (com a barra de rolagem) e mobile como 390.
  relato.dimensoes = {};
  for (const nome of CAPTURAS_CANONICAS) {
    const arquivo = path.join(destino, 'evidencias', nome);
    if (!fs.existsSync(arquivo)) continue;
    const d = dimensoesPng(arquivo);
    if (d) relato.dimensoes[nome] = `${d.largura}x${d.altura}`;
  }
  const viewportDesktop = new Set(
    CENARIOS.filter((c) => c !== 'pagina-inteira')
      .map((c) => relato.dimensoes[`desktop-1440x1000-${c}.png`])
      .filter(Boolean),
  );
  const viewportMobile = new Set(
    CENARIOS.filter((c) => c !== 'pagina-inteira')
      .map((c) => relato.dimensoes[`mobile-390x844-${c}.png`])
      .filter(Boolean),
  );
  relato.dimensoesViewport = { desktop: [...viewportDesktop], mobile: [...viewportMobile] };
  if (viewportDesktop.size > 1 || viewportMobile.size > 1) {
    relato.avisos.push(
      `as capturas de viewport não têm um tamanho único: desktop ${[...viewportDesktop].join(' e ')}, ` +
        `mobile ${[...viewportMobile].join(' e ')}`,
    );
  }

  let verificacaoReal = null;
  const caminhoVerificacao = path.join(destino, 'evidencias', 'verificacao.json');
  if (fs.existsSync(caminhoVerificacao)) {
    verificacaoReal = JSON.parse(fs.readFileSync(caminhoVerificacao, 'utf8'));
    relato.verificacao = {
      total: verificacaoReal.total,
      passaram: verificacaoReal.passaram,
      falharam: verificacaoReal.falharam,
      gerado: verificacaoReal.gerado,
      tamanhos: (verificacaoReal.tamanhos || []).map((t) => ({
        tamanho: t.tamanho, passaram: t.passaram, total: t.total,
      })),
    };
  }

  if (manifestoBruto) {
    const manifesto = JSON.parse(manifestoBruto);
    relato.manifesto = {
      ferramenta: manifesto.ferramenta?.nome,
      tipo: manifesto.ferramenta?.tipo,
      executada: manifesto.ferramenta?.executada,
      scriptsRodados: (manifesto.ferramenta?.scriptsRodados || []).length,
      scriptsComFalha: (manifesto.ferramenta?.scriptsRodados || []).filter((s) => s.resultado === 'falhou').length,
      agente: manifesto.ambiente?.agente,
      modelo: manifesto.ambiente?.modelo,
      esforco: manifesto.ambiente?.esforco,
      passadasDeEdicao: manifesto.execucao?.passadasDeEdicao,
      consoleLimpo: manifesto.verificacao?.consoleLimpo,
      requisicoesExternas: manifesto.verificacao?.requisicoesExternas,
      obrigatorioCompleto: manifesto.conteudo?.obrigatorioCompleto,
      inventouConteudo: manifesto.conteudo?.inventouConteudo,
      observacoes: (manifesto.observacoes || []).length,
      julgamentos: (manifesto.julgamentos || []).length,
      limitacoes: (manifesto.limitacoes || []).length,
    };
    relato.avisos.push(...conferirManifesto(manifesto, letra, verificacaoReal));
  }

  // Observação factual de tema: a implementação responde ao modo escuro do sistema?
  const css = path.join(destino, 'implementacao', 'estilo.css');
  const html = path.join(destino, 'implementacao', 'index.html');
  const fontes = [css, html].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  relato.respondeAoTemaDoSistema = /prefers-color-scheme\s*:\s*dark/.test(fontes);
  relato.declaraColorScheme = /color-scheme\s*:/.test(fontes);

  // Procedência, com hash de cada arquivo exportado.
  const arquivosImplementacao = listarArquivos(path.join(destino, 'implementacao'));
  const procedencia = {
    letra,
    origem: { workspace, caminho: dir, commit, assunto: relato.assunto, dataCommit: relato.dataCommit },
    commitBase: COMMIT_BASE,
    exportadoEm: new Date().toISOString(),
    aviso: 'Cópia exportada só para apresentação. Não editar: a árvore do ensaio é a fonte de verdade.',
    implementacao: Object.fromEntries(
      arquivosImplementacao.map((nome) => [nome, sha256(path.join(destino, 'implementacao', nome))]),
    ),
    evidencias: Object.fromEntries(
      arquivosEvidencia.map((nome) => [nome, sha256(path.join(destino, 'evidencias', nome))]),
    ),
  };
  fs.writeFileSync(path.join(destino, 'PROCEDENCIA.json'), `${JSON.stringify(procedencia, null, 2)}\n`, 'utf8');

  relato.arquivosImplementacao = arquivosImplementacao;
  relato.totalEvidencias = arquivosEvidencia.length;
  return relato;
}

function main() {
  const filtro = argumento('so', '');
  const letras = filtro ? filtro.split(',').map((l) => l.trim().toUpperCase()) : null;

  const relatos = [];
  for (const ensaio of ENSAIOS) {
    if (letras && !letras.includes(ensaio.letra)) continue;
    if (ensaio.pendente) {
      relatos.push({ letra: ensaio.letra, pendente: true });
      process.stdout.write(`${ensaio.letra}: pendente — o coordenador ainda não entregou o commit\n`);
      continue;
    }
    const relato = coletarUm(ensaio);
    relatos.push(relato);
    const marca = relato.erros.length ? 'ERRO ' : relato.avisos.length ? 'AVISO' : 'OK   ';
    process.stdout.write(
      `${marca} ${relato.letra}: ${relato.capturasCanonicas ?? 0}/12 capturas, ` +
        `${relato.verificacao ? `${relato.verificacao.passaram}/${relato.verificacao.total} checagens` : 'sem verificacao.json'}, ` +
        `${relato.totalEvidencias ?? 0} evidências\n`,
    );
    for (const erro of relato.erros) process.stdout.write(`      erro:  ${erro}\n`);
    for (const aviso of relato.avisos) process.stdout.write(`      aviso: ${aviso}\n`);
  }

  const indice = {
    gerado: new Date().toISOString(),
    commitBase: COMMIT_BASE,
    coletados: relatos.filter((r) => !r.pendente).map((r) => r.letra),
    pendentes: relatos.filter((r) => r.pendente).map((r) => r.letra),
    relatos,
  };
  const destinoIndice = path.join(EXPERIMENTO, 'apresentacao', 'coleta.json');
  fs.mkdirSync(path.dirname(destinoIndice), { recursive: true });
  fs.writeFileSync(destinoIndice, `${JSON.stringify(indice, null, 2)}\n`, 'utf8');
  process.stdout.write(`\nÍndice em ${destinoIndice}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
