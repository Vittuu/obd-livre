/**
 * Tela de diagnóstico do OBD Livre — variante de interface.
 *
 * Cuida só de comportamento: conexão, leitura, cenários e detalhe da falha.
 * O conteúdo fica no HTML; nada aqui inventa ou apaga informação.
 *
 * Em relação à base, mudou o que a revisão de interface pediu:
 *  - os anúncios de mudança de estado passam por duas regiões vivas estáveis,
 *    renderizadas vazias desde o início, em vez de regiões que aparecem junto
 *    com o próprio texto;
 *  - o texto do estado vazio e o da lista de falhas dizem o motivo certo e o
 *    próximo passo possível em cada caso;
 *  - o botão de leitura indisponível ganha, ao lado, a razão em texto visível;
 *  - o histórico avisa, em texto, quando de fato continua para o lado.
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
    vista: '3 partidas do motor',
    km: '48.210 km',
  },
  P0300: {
    codigo: 'P0300',
    titulo: 'Falha de combustão em cilindro não identificado',
    descricao: 'A central registrou falhas de combustão sem identificar um cilindro específico.',
    sistema: 'Ignição e combustão',
    situacao: 'Pendente',
    luz: 'Acesa',
    vista: '1 partida do motor',
    km: '48.210 km',
  },
};

const estado = {
  cenario: CENARIO_PADRAO,
  conectado: true,
  lendo: true,
  falhaAberta: null,
};

/** O primeiro desenho não anuncia nada: a região viva começa vazia. */
let primeiroDesenho = true;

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

/** Deixa o endereço refletindo o cenário, para que uma captura seja reproduzível. */
function gravarCenarioNoEndereco(cenario) {
  const endereco = new URL(window.location.href);
  endereco.searchParams.set('cenario', cenario);
  window.history.replaceState(null, '', endereco);
}

/**
 * Anuncia uma mudança de estado. O texto entra numa região que já estava no
 * documento: é assim que um anúncio repetido é lido de forma confiável.
 * `urgente` escolhe a região assertiva, que é só para erro.
 */
function anunciar(mensagem, { urgente = false } = {}) {
  if (primeiroDesenho) return;
  const polida = alvo('anuncio-situacao');
  const assertiva = alvo('anuncio-erro');
  if (polida) polida.textContent = urgente ? '' : mensagem;
  if (assertiva) assertiva.textContent = urgente ? mensagem : '';
}

/** O texto do estado vazio depende do que, de fato, impede a leitura. */
function textoDoVazio({ conectado, lendo }) {
  if (!conectado) return 'Conecte o adaptador para ver os dados desta leitura.';
  if (!lendo) return 'Inicie a leitura para ver os dados.';
  return 'Inicie a leitura para ver os dados.';
}

/** O mesmo para a lista de falhas: no erro, o app não sabe se há falhas. */
function textoDasFalhas({ cenario, conectado }) {
  if (cenario === 'erro') return 'Não foi possível consultar as falhas nesta leitura.';
  if (!conectado) return 'Conecte o adaptador para consultar as falhas.';
  return 'Nenhuma falha registrada nesta leitura.';
}

/** Revela a dica do histórico só quando a tabela realmente passa da borda. */
function conferirRolagemDoHistorico() {
  const quadro = alvo('historico-rolagem');
  const historico = alvo('historico');
  const dica = alvo('historico-dica');
  if (!quadro || !historico) return;
  const rola = !historico.hidden && quadro.scrollWidth - quadro.clientWidth > 1;
  historico.dataset.rola = rola ? 'sim' : 'nao';
  if (dica) dica.hidden = !rola;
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
    // O rótulo já diz o que o controle vai fazer, então não leva `aria-pressed`:
    // os dois juntos se contradizem na leitura ("Desconectar, pressionado").
    botaoConexao.textContent = conectado ? 'Desconectar' : 'Conectar';
  }

  const botaoLeitura = alvo('btn-leitura');
  if (botaoLeitura) {
    botaoLeitura.textContent = lendo ? 'Pausar leitura' : 'Iniciar leitura';
    botaoLeitura.disabled = !conectado;
  }

  // A razão de o controle estar indisponível fica em texto visível ao lado dele,
  // porque um controle com `disabled` nativo não abre dica no teclado nem no toque.
  mostrar('dica-leitura', !conectado);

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

  texto('estado-vazio-texto', textoDoVazio({ conectado, lendo }));

  // Estados da lista de falhas
  mostrar('falhas-carregando', carregando);
  mostrar('falhas-vazio', (semDados || erro) && !carregando);
  mostrar('lista-falhas', comDados);

  texto('falhas-vazio', textoDasFalhas({ cenario, conectado }));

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

  conferirRolagemDoHistorico();
}

/** Uma frase curta e inteira por mudança de estado, para a região viva. */
function frase() {
  const { cenario, conectado, lendo } = estado;
  if (cenario === 'carregando') return 'Lendo os valores do veículo.';
  if (cenario === 'erro') return 'A leitura foi interrompida. Use o botão Tentar de novo.';
  if (!conectado) return 'Adaptador desconectado. A leitura parou.';
  if (cenario === 'vazio') return 'Sem valores nesta leitura.';
  return lendo ? 'Leitura em andamento.' : 'Leitura pausada. Os valores continuam na tela.';
}

function aplicarCenario(cenario, { gravarEndereco = true } = {}) {
  if (!CENARIOS.includes(cenario)) return;
  estado.cenario = cenario;
  if (cenario === 'erro') estado.lendo = false;
  if (cenario === 'carregando' || cenario === 'vazio') estado.falhaAberta = null;
  if (gravarEndereco) gravarCenarioNoEndereco(cenario);
  desenhar();
  anunciar(frase(), { urgente: cenario === 'erro' });
}

function ligar() {
  const botaoConexao = alvo('btn-conexao');
  if (botaoConexao) {
    botaoConexao.addEventListener('click', () => {
      estado.conectado = !estado.conectado;
      estado.lendo = estado.conectado;
      if (!estado.conectado) estado.falhaAberta = null;
      desenhar();
      anunciar(frase());
    });
  }

  const botaoLeitura = alvo('btn-leitura');
  if (botaoLeitura) {
    botaoLeitura.addEventListener('click', () => {
      if (!estado.conectado) return;
      estado.lendo = !estado.lendo;
      desenhar();
      anunciar(frase());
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
        estado.falhaAberta = estado.falhaAberta === codigo ? null : codigo;
        desenhar();
        if (estado.falhaAberta) {
          // O título do detalhe leva `tabindex="-1"`, então recebe o foco de
          // verdade e o detalhe nunca abre fora da vista de quem usa o teclado.
          const titulo = document.getElementById('titulo-detalhe');
          titulo?.focus();
        }
      });
    }
  }

  const botaoFechar = alvo('btn-fechar-detalhe');
  if (botaoFechar) {
    botaoFechar.addEventListener('click', () => {
      const codigo = estado.falhaAberta;
      estado.falhaAberta = null;
      desenhar();
      const botao = codigo ? alvo(`falha-${codigo}`) : null;
      botao?.focus();
    });
  }

  window.addEventListener('resize', conferirRolagemDoHistorico);
  suprimirTransicoesNaTrocaDeTema();
}

/**
 * A tela tem duas aparências e segue a preferência do sistema. Sem isto, trocar
 * de aparência dispara de uma vez toda transição de cor que existe na tela e o
 * resultado é um borrão. A folha de bloqueio entra, o estilo é recalculado de
 * forma síncrona e ela sai no quadro seguinte.
 */
function suprimirTransicoesNaTrocaDeTema() {
  const consulta = window.matchMedia('(prefers-color-scheme: dark)');
  if (!consulta.addEventListener) return;
  consulta.addEventListener('change', () => {
    const bloqueio = document.createElement('style');
    bloqueio.append(document.createTextNode('*,*::before,*::after{transition:none !important}'));
    document.head.append(bloqueio);
    void document.body.offsetHeight; // força o recálculo síncrono do estilo
    requestAnimationFrame(() => {
      requestAnimationFrame(() => bloqueio.remove());
    });
  });
}

ligar();
aplicarCenario(cenarioDoEndereco(), { gravarEndereco: false });
primeiroDesenho = false;

// Exposto só para o verificador do experimento ler o estado atual.
window.__experimento = {
  estadoAtual: () => ({ ...estado }),
  cenarios: CENARIOS,
};
