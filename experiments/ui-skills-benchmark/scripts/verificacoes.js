/**
 * Verificações funcionais da tela do experimento, rodadas dentro da página.
 *
 * Carregado pelo `scripts/verificar.mjs` com um `import()` dinâmico no navegador.
 * Checa só comportamento e conteúdo obrigatório — nunca aparência — para que as
 * oito variantes sejam medidas pelo mesmo contrato.
 *
 * Não editar ao produzir uma variante: é o árbitro comum da comparação.
 */

const CONTEUDO = {
  veiculo: ['Chevrolet', 'Onix', '2020'],
  motor: ['1.0 Turbo Flex'],
  adaptador: ['ELM327'],
  valores: [
    ['valor-rpm', '850'],
    ['valor-velocidade', '0'],
    ['valor-temperatura', '88'],
    ['valor-tensao', '13,8'],
  ],
  historico: [
    ['10:32:00', '862', '86', '13,9'],
    ['10:32:05', '857', '87', '13,9'],
    ['10:32:10', '853', '87', '13,8'],
    ['10:32:15', '848', '88', '13,8'],
    ['10:32:20', '851', '88', '13,8'],
    ['10:32:25', '850', '88', '13,8'],
  ],
  falhas: ['P0171', 'P0300'],
};

const TESTIDS_OBRIGATORIOS = [
  'app',
  'aviso-demo',
  'veiculo',
  'adaptador',
  'status-conexao',
  'status-leitura',
  'btn-conexao',
  'btn-leitura',
  'seletor-cenario',
  'estado-carregando',
  'estado-vazio',
  'estado-erro',
  'btn-recuperar',
  'regiao-leituras',
  'valor-rpm',
  'valor-velocidade',
  'valor-temperatura',
  'valor-tensao',
  'historico',
  'historico-linha',
  'lista-falhas',
  'falhas-vazio',
  'falha-P0171',
  'falha-P0300',
  'detalhe-falha',
  'detalhe-falha-codigo',
  'detalhe-falha-titulo',
  'detalhe-falha-descricao',
  'detalhe-falha-situacao',
  'detalhe-falha-aviso',
  'btn-fechar-detalhe',
];

const resultados = [];

function registrar(grupo, nome, passou, detalhe = '') {
  resultados.push({ grupo, nome, passou: Boolean(passou), detalhe: String(detalhe) });
}

function elemento(testid) {
  return document.querySelector(`[data-testid="${testid}"]`);
}

function todos(testid) {
  return Array.from(document.querySelectorAll(`[data-testid="${testid}"]`));
}

/** Visível de verdade: ocupa espaço na tela e não está escondido por CSS. */
function visivel(alvo) {
  const el = typeof alvo === 'string' ? elemento(alvo) : alvo;
  if (!el) return false;
  if (el.hidden) return false;
  if (!el.getClientRects().length) return false;
  const estilo = window.getComputedStyle(el);
  return estilo.visibility !== 'hidden' && estilo.display !== 'none' && estilo.opacity !== '0';
}

function conteudo(testid) {
  const el = elemento(testid);
  return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
}

function textoDaPagina() {
  return (document.body.innerText || document.body.textContent || '').replace(/\s+/g, ' ');
}

function clicar(testid) {
  const el = elemento(testid);
  if (!el) return false;
  el.click();
  return true;
}

function escolherCenario(valor) {
  const seletor = elemento('seletor-cenario');
  if (!seletor) return false;
  if (seletor.tagName === 'SELECT') {
    seletor.value = valor;
    seletor.dispatchEvent(new Event('change', { bubbles: true }));
    return seletor.value === valor;
  }
  const opcao = elemento(`cenario-${valor}`);
  if (opcao) {
    opcao.click();
    return true;
  }
  return false;
}

function verificarEstrutura() {
  for (const testid of TESTIDS_OBRIGATORIOS) {
    registrar('estrutura', `existe data-testid="${testid}"`, todos(testid).length > 0);
  }
  registrar('estrutura', 'o histórico tem 6 linhas', todos('historico-linha').length === 6,
    `encontradas: ${todos('historico-linha').length}`);
  registrar('estrutura', 'a página declara lang="pt-BR"',
    (document.documentElement.lang || '').toLowerCase().startsWith('pt'),
    document.documentElement.lang);
  registrar('estrutura', 'existe exatamente um h1', document.querySelectorAll('h1').length === 1,
    `encontrados: ${document.querySelectorAll('h1').length}`);
}

function verificarConteudo() {
  const pagina = textoDaPagina();

  for (const parte of CONTEUDO.veiculo) {
    registrar('conteúdo', `o veículo cita "${parte}"`, pagina.includes(parte));
  }
  for (const parte of CONTEUDO.motor) {
    registrar('conteúdo', `o motor cita "${parte}"`, pagina.includes(parte));
  }
  for (const parte of CONTEUDO.adaptador) {
    registrar('conteúdo', `o adaptador cita "${parte}"`, pagina.includes(parte));
  }
  for (const [testid, valor] of CONTEUDO.valores) {
    registrar('conteúdo', `${testid} mostra ${valor}`, conteudo(testid).includes(valor), conteudo(testid));
  }

  const linhas = todos('historico-linha').map((linha) => linha.textContent.replace(/\s+/g, ' '));
  CONTEUDO.historico.forEach((esperado, indice) => {
    const linha = linhas[indice] || '';
    const ok = esperado.every((valor) => linha.includes(valor));
    registrar('conteúdo', `a linha ${indice + 1} do histórico traz ${esperado.join(' / ')}`, ok, linha);
  });

  for (const codigo of CONTEUDO.falhas) {
    registrar('conteúdo', `a falha ${codigo} aparece na lista`, conteudo(`falha-${codigo}`).includes(codigo),
      conteudo(`falha-${codigo}`));
  }

  registrar('conteúdo', 'o aviso de dados de demonstração está visível', visivel('aviso-demo'),
    conteudo('aviso-demo'));
  registrar('conteúdo', 'o aviso de demonstração fala de demonstração',
    /demonstra/i.test(conteudo('aviso-demo')), conteudo('aviso-demo'));
}

function verificarCenarioDados() {
  escolherCenario('dados');
  registrar('cenário dados', 'as leituras aparecem', visivel('regiao-leituras'));
  registrar('cenário dados', 'o histórico aparece', visivel('historico'));
  registrar('cenário dados', 'a lista de falhas aparece', visivel('lista-falhas'));
  registrar('cenário dados', 'o estado de carregando fica escondido', !visivel('estado-carregando'));
  registrar('cenário dados', 'o estado de vazio fica escondido', !visivel('estado-vazio'));
  registrar('cenário dados', 'o estado de erro fica escondido', !visivel('estado-erro'));
  registrar('cenário dados', 'o detalhe da falha começa escondido', !visivel('detalhe-falha'));
}

function verificarConexao() {
  escolherCenario('dados');
  const antes = conteudo('status-conexao');

  clicar('btn-conexao');
  const desconectado = conteudo('status-conexao');
  registrar('conexão', 'desconectar muda a situação da conexão', desconectado !== antes,
    `${antes} -> ${desconectado}`);
  registrar('conexão', 'desconectado, o texto diz desconectado', /desconect/i.test(desconectado), desconectado);
  registrar('conexão', 'desconectado, o botão oferece conectar', /conectar/i.test(conteudo('btn-conexao')),
    conteudo('btn-conexao'));
  const botaoLeitura = elemento('btn-leitura');
  registrar('conexão', 'desconectado, o botão de leitura fica indisponível',
    Boolean(botaoLeitura && (botaoLeitura.disabled || botaoLeitura.getAttribute('aria-disabled') === 'true')));
  registrar('conexão', 'desconectado, as leituras não são apresentadas como ao vivo',
    !visivel('regiao-leituras') || visivel('estado-vazio'));

  clicar('btn-conexao');
  registrar('conexão', 'conectar volta para conectado', /conectado/i.test(conteudo('status-conexao')),
    conteudo('status-conexao'));
  registrar('conexão', 'conectado de volta, as leituras voltam', visivel('regiao-leituras'));
}

function verificarLeitura() {
  escolherCenario('dados');
  const antes = conteudo('status-leitura');

  clicar('btn-leitura');
  const pausado = conteudo('status-leitura');
  registrar('leitura', 'pausar muda a situação da leitura', pausado !== antes, `${antes} -> ${pausado}`);
  registrar('leitura', 'pausado, o texto diz pausada', /pausad/i.test(pausado), pausado);
  registrar('leitura', 'pausado, o botão oferece iniciar', /iniciar/i.test(conteudo('btn-leitura')),
    conteudo('btn-leitura'));
  registrar('leitura', 'pausado, os valores continuam na tela', visivel('regiao-leituras'));

  clicar('btn-leitura');
  registrar('leitura', 'iniciar volta a leitura', conteudo('status-leitura') === antes,
    conteudo('status-leitura'));
  registrar('leitura', 'lendo, o botão oferece pausar', /pausar/i.test(conteudo('btn-leitura')),
    conteudo('btn-leitura'));
}

function verificarDetalheDaFalha() {
  escolherCenario('dados');

  clicar('falha-P0300');
  registrar('falha', 'clicar na falha abre o detalhe', visivel('detalhe-falha'));
  registrar('falha', 'o detalhe mostra o código P0300', conteudo('detalhe-falha-codigo').includes('P0300'),
    conteudo('detalhe-falha-codigo'));
  registrar('falha', 'o detalhe traz uma descrição', conteudo('detalhe-falha-descricao').length > 20,
    conteudo('detalhe-falha-descricao'));
  registrar('falha', 'o detalhe informa a situação', conteudo('detalhe-falha-situacao').length > 0,
    conteudo('detalhe-falha-situacao'));
  registrar('falha', 'o detalhe avisa que não indica reparo',
    /reparo|conserto|causa/i.test(conteudo('detalhe-falha-aviso')), conteudo('detalhe-falha-aviso'));
  registrar('falha', 'o detalhe não sugere peça nem serviço',
    !/troque|trocar|substitua|substituir|leve (o|ao)|oficina|mec[âa]nico/i.test(conteudo('detalhe-falha')),
    conteudo('detalhe-falha').slice(0, 160));

  clicar('btn-fechar-detalhe');
  registrar('falha', 'fechar esconde o detalhe', !visivel('detalhe-falha'));

  clicar('falha-P0171');
  registrar('falha', 'a outra falha abre o próprio detalhe',
    visivel('detalhe-falha') && conteudo('detalhe-falha-codigo').includes('P0171'),
    conteudo('detalhe-falha-codigo'));
  clicar('btn-fechar-detalhe');
}

function verificarCenarios() {
  const esperado = {
    carregando: { visiveis: ['estado-carregando'], escondidos: ['estado-erro'] },
    vazio: { visiveis: ['estado-vazio', 'falhas-vazio'], escondidos: ['estado-carregando', 'estado-erro'] },
    erro: { visiveis: ['estado-erro', 'btn-recuperar'], escondidos: ['estado-carregando'] },
    dados: { visiveis: ['regiao-leituras', 'historico', 'lista-falhas'], escondidos: ['estado-erro'] },
  };

  for (const [cenario, regras] of Object.entries(esperado)) {
    const mudou = escolherCenario(cenario);
    registrar('cenários', `o seletor muda para "${cenario}"`, mudou);
    for (const testid of regras.visiveis) {
      registrar('cenários', `em "${cenario}", ${testid} aparece`, visivel(testid));
    }
    for (const testid of regras.escondidos) {
      registrar('cenários', `em "${cenario}", ${testid} fica escondido`, !visivel(testid));
    }
  }

  escolherCenario('erro');
  clicar('btn-recuperar');
  registrar('cenários', 'o botão de recuperar sai do erro', !visivel('estado-erro'));
  registrar('cenários', 'depois de recuperar, as leituras voltam', visivel('regiao-leituras'));
  registrar('cenários', 'depois de recuperar, a lista de falhas volta', visivel('lista-falhas'));
}

function verificarLayout() {
  escolherCenario('dados');
  const largura = document.documentElement.clientWidth;
  const rolagem = document.documentElement.scrollWidth;
  registrar('layout', 'a página não rola na horizontal', rolagem <= largura + 1,
    `scrollWidth ${rolagem} x clientWidth ${largura}`);

  // Conteúdo mais largo que a tela é aceitável dentro de uma área que rola sozinha
  // (uma tabela com `overflow-x: auto`, por exemplo). Fora dela, não é.
  const dentroDeAreaQueRola = (el) => {
    for (let pai = el.parentElement; pai && pai !== document.body; pai = pai.parentElement) {
      const overflow = window.getComputedStyle(pai).overflowX;
      if (overflow === 'auto' || overflow === 'scroll') return true;
    }
    return false;
  };

  const estourando = Array.from(document.querySelectorAll('body *'))
    .filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > largura + 1)
    .filter((el) => !dentroDeAreaQueRola(el))
    .slice(0, 5)
    .map((el) => `${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ''}`);
  registrar('layout', 'nenhum elemento passa da borda direita fora de uma área que rola',
    estourando.length === 0, estourando.join(', '));
}

function verificarFoco() {
  escolherCenario('dados');
  const focaveis = Array.from(
    document.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
  ).filter((el) => !el.disabled && el.getClientRects().length);
  registrar('foco', 'há controles alcançáveis pelo teclado', focaveis.length >= 4, `${focaveis.length} controles`);

  const semNome = focaveis
    .filter((el) => {
      const nome = (
        el.getAttribute('aria-label') ||
        el.textContent ||
        (el.labels && el.labels[0] ? el.labels[0].textContent : '') ||
        ''
      ).trim();
      return nome.length === 0;
    })
    .map((el) => el.tagName.toLowerCase());
  registrar('foco', 'todo controle tem nome acessível', semNome.length === 0, semNome.join(', '));
}

/** Roda tudo e devolve o relatório. */
export function verificar() {
  resultados.length = 0;
  verificarEstrutura();
  verificarConteudo();
  verificarCenarioDados();
  verificarConexao();
  verificarLeitura();
  verificarDetalheDaFalha();
  verificarCenarios();
  verificarLayout();
  verificarFoco();
  escolherCenario('dados');

  const falharam = resultados.filter((item) => !item.passou);
  return {
    url: window.location.href,
    largura: document.documentElement.clientWidth,
    total: resultados.length,
    passaram: resultados.length - falharam.length,
    falharam: falharam.length,
    itens: resultados,
  };
}

export default verificar;
