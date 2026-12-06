/**
 * Tela de diagnóstico do OBD Livre — variante do experimento de skills de UI.
 *
 * Cuida só de comportamento: conexão, leitura, cenários e detalhe da falha.
 * O conteúdo fica no HTML; nada aqui inventa ou apaga informação.
 *
 * Mudanças desta variante em relação à base, todas vindas de achados da revisão
 * `web-design-guidelines` (ver evidencias/C/revisao-skill-passada-1.md):
 *   - a falha aberta passa a constar no endereço (`?falha=P0171`), porque a regra
 *     pede que painel expandido seja deep-linkable e não só estado em memória;
 *   - o foco entra no painel aberto de verdade (o título ganhou `tabindex="-1"`
 *     no HTML; sem isso o `focus()` da base não tinha efeito);
 *   - Esc fecha o painel e devolve o foco ao botão da falha.
 */

const CENARIOS = ['carregando', 'dados', 'vazio', 'erro'];
const CENARIO_PADRAO = 'dados';

/** Detalhes de cada falha de demonstração. Nenhuma recomendação de reparo, de propósito. */
const DETALHES_FALHA = {
  P0171: {
    codigo: 'P0171',
    titulo: 'Mistura muito pobre no banco 1',
    descricao:
      'A central indica que a mistura de ar e combustível do banco 1 está fora da faixa esperada, para o lado pobre.',
    sistema: 'Combustível e ar',
    situacao: 'Confirmada',
    luz: 'Acesa',
    vista: '3 partidas do motor',
    km: '48.210 km',
  },
  P0300: {
    codigo: 'P0300',
    titulo: 'Falha de combustão em cilindro não identificado',
    descricao: 'A central registrou falhas de combustão sem identificar um cilindro específico.',
    sistema: 'Ignição e combustão',
    situacao: 'Pendente',
    luz: 'Acesa',
    vista: '1 partida do motor',
    km: '48.210 km',
  },
};

const estado = {
  cenario: CENARIO_PADRAO,
  conectado: true,
  lendo: true,
  falhaAberta: null,
};

/** Primeiro elemento com este `data-testid`, ou `null`. */
function alvo(testid) {
  return document.querySelector(`[data-testid="${testid}"]`);
}

/** Todos os elementos com este `data-testid`. */
function alvos(testid) {
  return Array.from(document.querySelectorAll(`[data-testid="${testid}"]`));
}

function mostrar(testid, visivel) {
  for (const elemento of alvos(testid)) {
    elemento.hidden = !visivel;
  }
}

function texto(testid, valor) {
  const elemento = alvo(testid);
  if (elemento) elemento.textContent = valor;
}

function cenarioDoEndereco() {
  const pedido = new URLSearchParams(window.location.search).get('cenario');
  return CENARIOS.includes(pedido) ? pedido : CENARIO_PADRAO;
}

function falhaDoEndereco() {
  const pedido = new URLSearchParams(window.location.search).get('falha');
  return pedido && Object.prototype.hasOwnProperty.call(DETALHES_FALHA, pedido) ? pedido : null;
}

/**
 * Deixa o endereço refletindo o estado da tela, para que uma captura seja
 * reproduzível e para que o painel aberto possa ser compartilhado por link.
 */
function gravarEstadoNoEndereco() {
  const endereco = new URL(window.location.href);
  endereco.searchParams.set('cenario', estado.cenario);
  if (estado.falhaAberta) endereco.searchParams.set('falha', estado.falhaAberta);
  else endereco.searchParams.delete('falha');
  window.history.replaceState(null, '', endereco);
}

function desenhar() {
  const raiz = alvo('app');
  const { cenario, conectado, lendo, falhaAberta } = estado;

  if (raiz) {
    raiz.dataset.cenario = cenario;
    raiz.dataset.conexao = conectado ? 'conectado' : 'desconectado';
    raiz.dataset.leitura = lendo ? 'ativa' : 'pausada';
  }

  // Conexão e leitura
  texto('status-conexao', conectado ? 'Conectado' : 'Desconectado');
  texto('status-leitura', !conectado ? 'Parada' : lendo ? 'Lendo' : 'Pausada');

  const botaoConexao = alvo('btn-conexao');
  if (botaoConexao) {
    botaoConexao.textContent = conectado ? 'Desconectar' : 'Conectar';
    botaoConexao.setAttribute('aria-pressed', String(conectado));
  }

  const botaoLeitura = alvo('btn-leitura');
  if (botaoLeitura) {
    botaoLeitura.textContent = lendo ? 'Pausar leitura' : 'Iniciar leitura';
    botaoLeitura.disabled = !conectado;
    botaoLeitura.setAttribute('aria-pressed', String(lendo && conectado));
  }

  const seletor = alvo('seletor-cenario');
  if (seletor && seletor.value !== cenario) seletor.value = cenario;

  // Estados da leitura. Sem conexão a tela fica no estado vazio, com o motivo no status.
  const carregando = cenario === 'carregando';
  const erro = cenario === 'erro';
  const semDados = cenario === 'vazio' || !conectado;
  const comDados = !carregando && !erro && !semDados;

  mostrar('estado-carregando', carregando);
  mostrar('estado-erro', erro);
  mostrar('estado-vazio', semDados && !carregando && !erro);
  mostrar('regiao-leituras', comDados);
  mostrar('historico', comDados);

  // Estados da lista de falhas
  mostrar('falhas-carregando', carregando);
  mostrar('falhas-vazio', (semDados || erro) && !carregando);
  mostrar('lista-falhas', comDados);

  // Detalhe da falha
  const detalhe = DETALHES_FALHA[falhaAberta];
  const detalheVisivel = Boolean(detalhe) && comDados;
  mostrar('detalhe-falha', detalheVisivel);

  if (detalheVisivel) {
    texto('detalhe-falha-codigo', detalhe.codigo);
    texto('detalhe-falha-titulo', detalhe.titulo);
    texto('detalhe-falha-descricao', detalhe.descricao);
    texto('detalhe-falha-sistema', detalhe.sistema);
    texto('detalhe-falha-situacao', detalhe.situacao);
    texto('detalhe-falha-luz', detalhe.luz);
    texto('detalhe-falha-vista', detalhe.vista);
    texto('detalhe-falha-km', detalhe.km);
  }

  for (const codigo of Object.keys(DETALHES_FALHA)) {
    const botao = alvo(`falha-${codigo}`);
    if (botao) botao.setAttribute('aria-expanded', String(detalheVisivel && falhaAberta === codigo));
  }
}

function aplicarCenario(cenario, { gravarEndereco = true } = {}) {
  if (!CENARIOS.includes(cenario)) return;
  estado.cenario = cenario;
  if (cenario === 'erro') estado.lendo = false;
  if (cenario === 'carregando' || cenario === 'vazio') estado.falhaAberta = null;
  if (gravarEndereco) gravarEstadoNoEndereco();
  desenhar();
}

/** Abre o painel da falha e leva o foco até ele. */
function abrirFalha(codigo) {
  estado.falhaAberta = codigo;
  gravarEstadoNoEndereco();
  desenhar();
  const titulo = document.getElementById('titulo-detalhe');
  if (titulo && !alvo('detalhe-falha')?.hidden) titulo.focus();
}

/** Fecha o painel e devolve o foco ao botão da falha que o abriu. */
function fecharFalha() {
  const codigo = estado.falhaAberta;
  if (!codigo) return;
  estado.falhaAberta = null;
  gravarEstadoNoEndereco();
  desenhar();
  alvo(`falha-${codigo}`)?.focus();
}

function ligar() {
  const botaoConexao = alvo('btn-conexao');
  if (botaoConexao) {
    botaoConexao.addEventListener('click', () => {
      estado.conectado = !estado.conectado;
      estado.lendo = estado.conectado;
      if (!estado.conectado) estado.falhaAberta = null;
      gravarEstadoNoEndereco();
      desenhar();
    });
  }

  const botaoLeitura = alvo('btn-leitura');
  if (botaoLeitura) {
    botaoLeitura.addEventListener('click', () => {
      if (!estado.conectado) return;
      estado.lendo = !estado.lendo;
      desenhar();
    });
  }

  const seletor = alvo('seletor-cenario');
  if (seletor) {
    seletor.addEventListener('change', (evento) => aplicarCenario(evento.target.value));
  }

  const botaoRecuperar = alvo('btn-recuperar');
  if (botaoRecuperar) {
    botaoRecuperar.addEventListener('click', () => {
      estado.conectado = true;
      estado.lendo = true;
      aplicarCenario('dados');
    });
  }

  for (const codigo of Object.keys(DETALHES_FALHA)) {
    const botao = alvo(`falha-${codigo}`);
    if (botao) {
      botao.addEventListener('click', () => {
        if (estado.falhaAberta === codigo) fecharFalha();
        else abrirFalha(codigo);
      });
    }
  }

  const botaoFechar = alvo('btn-fechar-detalhe');
  if (botaoFechar) {
    botaoFechar.addEventListener('click', fecharFalha);
  }

  // Esc fecha o painel: alternativa de teclado para quem não vai até o botão.
  document.addEventListener('keydown', (evento) => {
    if (evento.key === 'Escape' && estado.falhaAberta) {
      evento.preventDefault();
      fecharFalha();
    }
  });
}

ligar();
estado.falhaAberta = falhaDoEndereco();
aplicarCenario(cenarioDoEndereco(), { gravarEndereco: false });

// Exposto só para o verificador do experimento ler o estado atual.
window.__experimento = {
  estadoAtual: () => ({ ...estado }),
  cenarios: CENARIOS,
};
