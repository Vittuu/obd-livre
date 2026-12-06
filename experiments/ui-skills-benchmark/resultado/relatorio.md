# Relatório da variante B

Tela de diagnóstico do OBD Livre, melhorada a partir de `base/`, com uma única ferramenta de
interface. Nenhuma comparação com outras variantes e nenhuma nota a esta.

---

## 1. Ferramenta usada

| Campo | Valor |
|---|---|
| Nome (frontmatter) | `better-interface` |
| Origem | https://github.com/jakubkrehel/skills (repositório oficial de Jakub Krehel) |
| SHA pedido (prefixo) | `672ae44a` |
| **SHA completo confirmado** | `672ae44ace6aaed65b86cbb1e2fd6fbea0e79578` |
| Commit | `Merge pull request #68 from jakubkrehel/add-better-motion`, 2026-11-18 23:11:30 −0500 |
| Entrada | `skills/better-interface/SKILL.md` |
| Versão do plugin no repositório | `interfaces` 1.23.0 (`.claude-plugin/plugin.json`) |
| Instalada em | `<workspace>/.claude/skills/` (só deste workspace, fora de qualquer pasta global) |
| **Executada** | **sim** — carregada e seguida como fluxo, não só lida |

### Dependências instaladas junto

A entrada exige, por nome, sete skills `better-*` como fontes de verdade de cada domínio. Todas
as sete foram instaladas no mesmo SHA e todas foram carregadas e aplicadas:

`better-accessibility`, `better-layout`, `better-writing`, `better-typography`, `better-colors`,
`better-ui`, `better-motion` — 54 arquivos no total (os oito `SKILL.md` mais as referências de
cada um: `focus-and-keyboard.md`, `semantics-and-aria.md`, `screen-readers.md`, `hit-areas.md`,
`motion-and-zoom.md`, `grouping-and-alignment.md`, `spacing-and-adaptivity.md`, `patterns.md`,
`spacing-and-sizing.md`, `details-and-accessibility.md`, `wrapping-and-punctuation.md`,
`css-cheat-sheet.md`, `choosing-fonts.md`, `variable-fonts-and-opentype.md`, `contrast.md`,
`color-usage.md`, `palette-structure.md`, `palette-generation.md`, `token-naming.md`,
`color-formats.md`, `surfaces.md`, `icons.md`, `transitions.md`, `enter-exit.md`,
`icon-transitions.md`, `layout-animation.md`, `drag.md`, `performance.md`, `slow-motion.md`,
`review-format.md` e os `reporting.md` de cada domínio).

### Como foi instalada

Não existe helper de `skill-installer` nesta máquina — a busca em `~/.claude/skills`,
`~/.claude/plugins` e nos marketplaces instalados não encontrou nenhum. Então a instalação foi
manual e explicitamente isolada:

```sh
git clone --filter=blob:none --no-checkout https://github.com/jakubkrehel/skills.git .fonte-skill
git -C .fonte-skill checkout --detach 672ae44ace6aaed65b86cbb1e2fd6fbea0e79578
cp -r .fonte-skill/skills/better-{interface,accessibility,layout,writing,typography,colors,ui,motion} .claude/skills/
```

O `npx skills add jakubkrehel/skills` que o README indica **não** foi usado, por dois motivos:
ele instala o repositório inteiro (16 skills, incluindo as que não são desta tarefa) e instala o
`HEAD`, não o SHA fixado. `.claude/skills/` e `.fonte-skill/` ficaram fora do versionamento
(`.git/worktrees/<...>/info/exclude`) e não entraram no commit do ensaio.

### Natureza da skill: é uma skill de revisão

`better-interface` **não** desenha interface. Ela orquestra uma revisão: resolve o escopo, faz
reconhecimento do projeto, carrega as sete skills de domínio como fontes de verdade, consolida
um relatório único ordenado por impacto e termina com `Block` ou `Approve`. O próprio SKILL.md
diz: *"Review without mutating by default. Treat a review request as read-only. Do not edit
source unless the user also asks you to implement the findings. When they do, keep the
consolidated report as the change scope and re-run the relevant verification afterward."*

Foi exatamente isso: a revisão rodou primeiro sobre `base/`, e **todas as mudanças da seção 2
saem de um achado da revisão**. O relatório consolidado, no formato que a skill define
(`review-format.md`), está no **Apêndice A** deste arquivo. Nada foi mudado por gosto fora dessa
lista; o que ficou de fora está na seção 3.

### Scripts e recursos da skill

A skill não traz script executável nenhum — nem no diretório da entrada, nem nas sete
dependências. São 54 arquivos Markdown mais oito `agents/openai.yaml` (metadados de nome e
descrição curta). Não há hook declarado, e nenhum hook foi instalado.

| Recurso | Resultado |
|---|---|
| `npx skills add jakubkrehel/skills` | **não executado** — instalaria o `HEAD` e as 16 skills, contra o protocolo do ensaio |
| Scripts próprios da skill | **não existem** no SHA `672ae44a` |
| Hooks declarados pela skill | **não existem** |
| "Run the safe, relevant checks the project offers" (SKILL.md §5) | **ok** — `node scripts/verificar.mjs`, `node scripts/capturar.mjs`, `node scripts/servir.mjs` do próprio experimento |
| "Inspect the rendered interface" (SKILL.md §5) | **ok** — navegador embutido do Orca; medições em `evidencias/B/medicoes-*.txt` |
| `better-colors`: gerar rampa com biblioteca de cor | **ok** — `culori` 4.x, instalada no scratchpad da sessão, fora da variante |
| `better-motion`: reexecutar animação a 1/10 da velocidade (`slow-motion.md`) | **falhou** — a aba embutida não pinta; `document.getAnimations()` foi lido e as animações enumeradas, mas não houve como assistir à reprodução |
| `better-accessibility`: conferir o anel de foco renderizado | **falhou** — `document.hasFocus()` é `false` na aba do Orca, então `:focus-visible` nunca casa e o estilo computado volta o estado em repouso |
| `better-accessibility`: auditoria automatizada (axe e afins) | **não executado** — exigiria script externo em tempo de execução, proibido pela seção 7 do briefing |

### Servidor, porta e prova de identidade

Instrução do coordenador: servir na porta **8194**, porque a 8181 pertence a outro workspace.

- URL servida: `http://127.0.0.1:8194/resultado/index.html`
- Servidor: `node scripts/servir.mjs --raiz . --porta 8194`, com raiz
  `C:\Users\victo\orca\workspaces\obd-livre\ensaio-ui-jakub\experiments\ui-skills-benchmark`
- Antes de validar e de capturar, os três arquivos foram baixados da URL e comparados por
  SHA-256 com os arquivos em disco. Os três bateram:

| Arquivo | SHA-256 (disco = servido) |
|---|---|
| `index.html` | `0DC6BE01358190D476380715088E38AB653688B9AF3278D5E0AE9656558C08BD` |
| `estilo.css` | `CC347C18274CC46E4012F59EDCCE8F04E5071EC79DFB3BB260AD1305D5C8C298` |
| `app.js` | `C4C08E9D925CFEE7951100179BE7203B49627F9884D918EDD80C4CB0DFDDDD10` |

As medições anteriores à instrução tinham sido feitas na 8181, num servidor iniciado por este
próprio workspace (a prova é que `/resultado/` só existe aqui e respondia 200 nela). Mesmo
assim, **todas as medições e todas as evidências entregues foram refeitas na 8194**, com a
conferência de hash acima. Nenhum processo de outro workspace foi encerrado: os servidores das
portas 8191, 8192 e 8291 continuam de pé.

---

## 2. O que mudou

Cada item nasce de um achado do Apêndice A. O número entre colchetes é o achado.

### Acessibilidade

- **O histórico parou de esconder metade das colunas no celular [A1].** Na base, a 390 px, a
  tabela mede 603 px num quadro de 332 px: 271 px ficam depois da borda, e as colunas
  *Temperatura* e *Tensão* começam em x = 391 px e x = 536 px, ou seja, inteiramente fora da
  tela, sem pista visível nenhuma. Agora o nome da grandeza no cabeçalho vira conteúdo só de
  leitor de tela abaixo de 30 rem (container query) e o cabeçalho visível guarda a unidade
  (`rpm`, `km/h`, `°C`, `V`) — os nomes completos continuam visíveis logo acima, em "Leitura do
  motor". Medido depois: a 390 px o excesso é **0 px** e nenhum elemento passa da borda.
- **A 320 px, o resto que sobra ganhou pista em texto.** Ali ainda faltam 28 px. O `app.js`
  mede `scrollWidth - clientWidth` e, só quando sobra, revela "A tabela rola para o lado. Use o
  dedo, a roda do mouse ou as setas do teclado" e acende um fio de acento na borda por onde a
  tabela continua. A página em si não rola na horizontal em nenhuma das três larguras medidas.
- **O quadro de rolagem virou uma região com nome [A2].** Na base ele já era uma parada de
  teclado (o Chromium torna um scroller focável), mas anônima. Agora é
  `role="region"` + `aria-label="Histórico desta leitura, tabela com rolagem horizontal"` +
  `tabindex="0"`, e a tabela voltou a ser uma `<table>` normal dentro de um `<div>` que rola, em
  vez de uma tabela com `display: block`.
- **Saiu o `aria-pressed` dos dois botões que trocam de rótulo [A3].** Na base,
  `btn-conexao` dizia "Desconectar" **e** `aria-pressed="true"`: o leitor de tela anunciava
  "Desconectar, pressionado", que é contraditório. O rótulo já diz o que o controle faz, então o
  atributo saiu dos dois. Medido depois: `aria-pressed` é `null` em ambos, em todos os estados.
- **Os anúncios passaram a sair de regiões vivas estáveis [A4].** Na base, `role="status"` e
  `role="alert"` ficavam em blocos que apareciam junto com o próprio texto, o que é anunciado de
  forma inconsistente. Agora há duas regiões `.so-leitor` renderizadas vazias desde o começo —
  uma `role="status"` e uma `role="alert"` — e o `app.js` escreve uma frase curta e inteira na
  região certa a cada mudança. Os papéis saíram dos blocos visíveis para não anunciar duas
  vezes, e o primeiro desenho não anuncia nada.
- **O botão de leitura indisponível ganhou a razão em texto visível [A5].** Um controle com
  `disabled` nativo não abre dica no teclado nem no toque. Desconectado, aparece ao lado:
  "Conecte o adaptador para iniciar a leitura."
- **O detalhe da falha passou a receber foco de verdade [A6].** A base chamava
  `titulo.focus?.()` num `<h3>` sem `tabindex` — uma chamada que não fazia nada. O título agora
  tem `tabindex="-1"` e `scroll-margin-block-start`, e o foco vai para ele. Medido:
  `document.activeElement === #titulo-detalhe` é `true` ao abrir, e volta ao botão da falha ao
  fechar.
- **Alvos de toque.** Botões e `select` passaram a ter `min-height: 2.75rem` (44 px medidos),
  acima dos 24 px do critério 2.5.8 e na faixa recomendada para toque. Na base mediam 37–38 px.

### Cor

- **A tela ganhou um sistema de cor em duas camadas [A7].** A base aplicava hex solto nas
  regras. Agora há primitivas (`--neutral-*`, `--cyan-*`, `--red-*`) e semânticas
  (`--color-bg-*`, `--color-text-*`, `--color-border-*`, `--color-accent-*`, `--color-danger-*`),
  e só as semânticas aparecem nos componentes.
- **As rampas foram geradas com biblioteca, não a olho.** `culori`, em OKLCH, emitidas em hex
  (a notação do projeto). Hue constante de ponta a ponta; passo de `L` de 0.040 e 0.050 no
  extremo claro e 0.065 a 0.100 no resto; croma com pico no meio e queda nas duas pontas;
  extremos em `L` 0.985 e 0.155, sem chegar ao branco nem ao preto puros.
- **O acento é o do próprio OBD Livre.** `--accent: #22d3ee` do `css/app.css` mede
  `oklch(0.797 0.134 211.5)`. O hue 211.5 virou o hue do acento e também o do neutro (croma
  0.016 constante, neutro frio da família do acento). Branco sobre `#22d3ee` mede **1,81:1**, ou
  seja, ele não serve de preenchimento sólido no claro: o preenchimento usa `--cyan-700`
  (`#007585`), onde branco mede **5,41:1**, e no escuro usa `--cyan-400` (`#48c2d7`), onde o
  rótulo escuro mede **9,26:1**.
- **O vermelho de erro está a 186,5° de hue do acento** (mínimo pedido: 15°) e só é usado pelo
  estado de erro da leitura.
- **A tela passou a ter as duas aparências [A8].** O app OBD Livre é escuro; a base só tinha
  claro. Agora o claro vive no `:root` e o escuro em `@media (prefers-color-scheme: dark)`, um
  mecanismo só, sem classe e sem `localStorage`. Há ainda blocos de `prefers-contrast: more`
  para cada aparência, cada um afastando o texto secundário pelo menos 0.15 de `L` do fundo.
- **Todos os pares renderizados foram medidos nas duas aparências, zero reprovações:**

| Aparência | Pior par de texto | Pior borda de componente (1.4.11) |
|---|---|---|
| Clara | 4,79:1 (mín. 4,5) — texto secundário sobre a página | 3,44:1 (mín. 3) — borda de controle sobre a página |
| Escura | 6,56:1 (mín. 4,5) — texto secundário sobre o bloco tênue | 3,80:1 (mín. 3) — borda da etiqueta de situação |

### Tipografia

- **A medida de linha foi limitada [A9].** Na base, a 1440 px, o aviso de demonstração media
  **111 caracteres por linha**, a nota do cenário **125** e o rodapé **129** — muito acima da
  faixa de 60 a 75. Todo bloco de prosa agora tem `max-width: 60ch`. Medido depois: 65 ch no
  pior caso.
- **Escala com nome de papel** (`--texto-legenda` 13 px, `--texto-corpo` 16 px, `--texto-secao`
  18 px, `--texto-titulo` 24 px, `--texto-numero` 36 px), com altura de linha por papel em valor
  sem unidade: 1.1 no número grande, 1.2 no `h1`, 1.3 nos títulos de seção, 1.4 na legenda, 1.5
  no corpo. Na base o `h1` de 24 px herdava 1.5 (36 px de altura de linha).
- **`tabular-nums` onde o número muda [A10]:** os quatro valores da leitura, a tabela do
  histórico, o código da falha. Na base, `font-variant-numeric` era `normal` em tudo.
- **Entressombra negativa nos tamanhos grandes:** −0.015 em no `h1` (24 px) e −0.02 em no número
  de 36 px, em `em` para escalar junto.
- **Reticências tipográficas:** "Lendo os valores do veículo…" e "Consultando as falhas…" em vez
  de três pontos.
- **Suavização de fonte uma vez só, na raiz** (`-webkit-font-smoothing`, `-moz-osx-font-smoothing`).
- `text-wrap: balance` nos títulos curtos, `text-wrap: pretty` nos parágrafos,
  `overflow-wrap: break-word` nos trechos de código, e o `select` em 16 px para o Safari do iOS
  não dar zoom ao focar.

### Layout

- **A ordem de leitura foi refeita por importância [A11].** Na base, o seletor de cenário — que
  é instrumento do experimento, não do produto — era a segunda seção, antes da leitura do motor.
  Agora a ordem é: conexão (o caminho de entrada obrigatório), leitura do motor, falhas e, por
  último, o cenário de demonstração, num cartão sem preenchimento que o marca como instrumento.
  A ordem no documento é a ordem na tela; nada foi movido com `order` ou colocação de grade.
- **Espaço no lugar de linhas [A12].** A base cercava cada seção com `border: 1px solid #ccc` e
  espaçava tudo igual — o padrão que a skill descreve como errado. Agora o agrupamento é feito
  por espaço e por forma de fundo: cartão branco (ou escuro) sobre a página tingida, 24 px entre
  seções contra 8 px dentro de um grupo, com fio separador só onde o espaço não daria conta
  (dentro do cartão, entre blocos, e na tabela).
- **Uma aresta de alinhamento só:** respiro de página de 16 px (24/32 px a partir de 48 em),
  respiro de cartão de 16 px, um degrau de 16 px por nível.
- **Propriedades lógicas em tudo que espelha:** `padding-inline`, `margin-inline`,
  `border-block-start`, `border-inline-end`, `text-align: start`, `margin-inline-start: auto`.
  Nenhum `left`/`right` físico, nenhum `100vw`, nenhum `100vh`, nenhuma altura fixa em caixa de
  texto.
- **As grades se adaptam pelo conteúdo, não por preset:** `repeat(auto-fit, minmax(min(100%,
  11rem), 1fr))` nos valores, nos pares de identificação e nos dados do detalhe; a linha de falha
  é flex com quebra, preservando a ordem do documento (código, título, situação, seta) nas duas
  larguras; o histórico usa `@container (width < 30rem)`.
- **`min-height`, nunca `height`, em caixa de texto**, inclusive no piso de duas linhas do rótulo
  dos valores, que alinha os quatro números na mesma aresta a partir de duas colunas.

### Redação

- **O estado vazio passou a dizer o próximo passo certo [A13].** Na base ele sempre dizia
  "Inicie a leitura para ver os dados" — inclusive desconectado, quando o controle de leitura
  está indisponível e o próximo passo é outro. Agora, desconectado, diz "Conecte o adaptador
  para ver os dados desta leitura."
- **A lista de falhas parou de afirmar o que não sabe [A14].** Na base, no cenário de erro,
  aparecia "Nenhuma falha registrada nesta leitura" — uma afirmação sobre o veículo que a tela
  não tem como fazer, já que a leitura falhou. Agora diz "Não foi possível consultar as falhas
  nesta leitura"; desconectado, "Conecte o adaptador para consultar as falhas".
- **O estado vazio e o de erro ganharam título e texto separados**, no padrão de "o que é este
  lugar + o próximo passo", com o controle de recuperação dentro do bloco de erro.
- **"Situação:" entrou como prefixo só de leitor de tela** nas etiquetas Confirmada e Pendente
  da lista, que na base eram um terceiro trecho sem rótulo nenhum.
- Caixa de frase em todos os rótulos, rótulo de botão começando por verbo, sem "oops", sem
  exclamação, sem "por favor" — já era assim na base e continuou.

### Acabamento

- **Raio concêntrico pela fórmula da skill:** raio interno 10 px (o `--radius-sm` do app) +
  respiro de 16 px + borda de 1 px = **27 px** no cartão. O valor está declarado com a conta ao
  lado, em vez de repetir o mesmo raio nas duas camadas.
- **Sombra no lugar de borda de profundidade:** o anel de 1 px e as duas camadas de elevação nos
  valores exatos da skill (opacidades 0.06, 0.06 e 0.04 no claro; um anel claro de 0.08 no
  escuro), com `border: 1px solid transparent` por baixo, porque o modo de cores forçadas apaga
  `box-shadow` e precisa de uma borda para desenhar.
- **`:hover` dentro de `@media (hover: hover)`**, para o estado não grudar depois de um toque, e
  `-webkit-tap-highlight-color: transparent` nos controles que já desenham o próprio estado.
- **`overscroll-behavior-x: contain`** no quadro do histórico, para a rolagem não encadear na
  página.
- **A seta da falha é desenhada em CSS** (sem arquivo externo, como manda a seção 7 do
  briefing), com traço de 2 px, à altura do peso do texto ao lado, e gira ao abrir o detalhe —
  mas a mudança de estado também está no fundo, na borda e no `aria-expanded`, nunca só no
  movimento.

### Movimento

- **Quase nada se move, de propósito.** Só três coisas: a escala de pressão de **0.96** em
  150 ms com `ease-out`, excluída em `:disabled`; a transição de cor e borda de 150 ms com
  `ease-out`, com as propriedades nomeadas uma a uma (nunca `all`); e a barra indeterminada do
  estado "carregando", que anima `translate` em 1200 ms `linear` dentro de
  `@media (prefers-reduced-motion: no-preference)` e, sem isso, fica parada e preenchida.
- **Nada anima opacidade** em elemento cuja visibilidade o verificador comum mede, para nenhuma
  checagem cair num quadro intermediário.
- **A troca de aparência do sistema deixou de borrar [A15].** Este achado apareceu durante a
  própria medição: com transição de cor nos botões e nas linhas de falha, trocar de aparência
  dispara todas as transições de uma vez. O `app.js` agora injeta uma folha que desliga toda
  transição, força o recálculo síncrono de estilo e a remove no quadro seguinte — a receita de
  `better-motion/transitions.md`, em JavaScript puro.

---

## 3. O que não mudou e por quê

- **Nenhum dado, valor, código de falha, aviso ou funcionalidade.** Os quatro valores, as seis
  amostras com os quatro números cada, os dois códigos, os nove campos do detalhe, os dois
  avisos fixos, os quatro cenários, o endereço com `?cenario=`, os 31 `data-testid` e os quatro
  comportamentos continuam iguais. A pasta `base/`, os scripts comuns, o briefing e o aplicativo
  OBD Livre não foram tocados.
- **Nenhuma cor de gravidade nas falhas, embora a paleta tenha um vermelho.** A skill de cor
  sugere rampas de estado para o que o produto mostra, e *Confirmada* / *Pendente* é um estado.
  Mas a seção 4 do briefing proíbe gravidade em escala, e pintar "Confirmada" de vermelho e
  "Pendente" de âmbar diria ao dono do carro qual falha é mais grave — coisa que esta tela não
  sabe. As duas situações são distinguidas por palavra, peso e preenchimento da etiqueta, em
  neutro. O vermelho só aparece no estado de erro **da leitura**, que é um fato sobre o
  adaptador, não sobre o motor. Mesma razão para a luz de injeção ter ficado neutra.
- **A frase de erro "Não foi possível falar com o adaptador ELM327" ficou como está.**
  `better-writing` manda levantar linguagem coloquial só quando ela cria ambiguidade, risco de
  tradução ou tom incompatível. "Falar com o adaptador" é informal, mas é claro para o dono do
  carro e já traz o caminho de volta. É preferência, não defeito.
- **Nenhum link "pular para o conteúdo".** A skill pede um quando há navegação ou chrome
  repetido antes do `<main>`. Aqui não há: antes do `<main>` só existem o `<h1>` e o aviso de
  demonstração.
- **O anel de foco do navegador foi mantido, e o anel azul da base foi removido.** A ordem de
  correção mais barata da skill põe "usar a plataforma" acima de "corrigir o valor". O anel azul
  da base (`#0b57d0`) passava — mede 6,39:1 sobre a página e 5,70:1 sobre o preenchimento do
  botão — mas era um azul que não queria dizer nada no resto da tela, e um anel próprio tem de
  ser reverificado contra cada cor que ele cruza, nas duas aparências. Ficou
  `:focus-visible { outline-offset: 2px }`, que preserva o anel do navegador e só lhe dá
  respiro.
- **A borda das células da tabela não foi "corrigida" para 3:1.** Medida na base: `#dddddd`
  sobre `#ffffff` dá **1,36:1**. O meu verificador marca isso como falha, mas **não é**: o
  critério 1.4.11 cobre limite de componente, estado e gráfico com significado, e uma linha de
  grade de tabela é separador — basta ser perceptível. Fica registrado como medição, não como
  achado. No resultado o separador é `--color-separator`, da mesma família.
- **A hipótese de que `display: block` numa `<table>` destrói a semântica não se confirmou e não
  virou achado.** A árvore de acessibilidade da base, lida no navegador, mostra
  `table` → `rowgroup` → `row` → `columnheader`/`rowheader`/`cell` normalmente. A tabela foi
  envolvida num `<div>` que rola por outro motivo (dar nome e papel à região que rola), não por
  este.
- **Nada de `@container` na linha de falha.** A skill prefere container query para adaptação de
  componente; aqui o cartão ocupa a largura da página inteira, então a largura da janela e a do
  contêiner são a mesma coisa, e a quebra natural do flex resolveu sem consulta nenhuma.
- **Nada do que `better-motion` oferece de animação de entrada, saída, layout compartilhado,
  arraste ou troca de ícone.** A própria skill diz que a primeira pergunta é se deve animar e
  que a resposta costuma ser não. Esta tela não tem overlay, lista reordenável nem navegação.

---

## 4. Limitações

1. **O anel de foco não pôde ser verificado renderizado.** `document.hasFocus()` é `false` na aba
   embutida do Orca, então nem `:focus` nem `:focus-visible` casam, mesmo com o elemento ativo e
   mesmo depois de Tab real. Verificado por código (a regra existe e não há `outline: none` em
   lugar nenhum) e por cálculo. **Não verificado** na tela.
2. **A aparência clara não pôde ser emulada no navegador.** A aba reporta
   `prefers-color-scheme: dark` e o CLI não expõe emulação de mídia. As doze capturas entregues
   são, portanto, **da aparência escura**. A clara foi medida no mesmo navegador por um atalho:
   os tokens semânticos do `:root` "pelado" do próprio `estilo.css` são resolvidos para hex e
   reaplicados em linha no `<html>`, com as transições desligadas — o que dá os valores
   renderizados reais da aparência clara, mas não uma captura dela.
3. **`prefers-reduced-motion` e `prefers-contrast` não puderam ser emulados.** Os dois blocos
   existem e foram revisados no código; o comportamento renderizado sob a preferência está
   **não verificado**.
4. **A revisão em câmera lenta que `better-motion/slow-motion.md` exige não rodou.** A aba não
   pinta, então não há o que assistir. O que deu para fazer foi enumerar
   `document.getAnimations()` no estado "carregando": exatamente duas animações, ambas a barra,
   `translate`, 1200 ms, `linear` — nenhuma animação inesperada e nenhuma de opacidade.
5. **Nenhuma auditoria automatizada de acessibilidade rodou.** A seção 7 do briefing proíbe
   script externo em tempo de execução, e a skill manda reportar como não verificado em vez de
   inventar resultado.
6. **O espelhamento RTL não foi testado.** O código usa propriedades lógicas em tudo e não tem
   `translateX`, `background-position` nem posicionamento físico, mas a tela é `lang="pt-BR"` e
   não existe caminho no experimento para renderizá-la em `dir="rtl"`.
7. **Nada foi testado com leitor de tela de verdade.** As regiões vivas, os papéis e os nomes
   acessíveis foram conferidos na árvore de acessibilidade do navegador, não ouvidos. A própria
   `better-accessibility` avisa que alerta inserido dinamicamente varia entre leitores e precisa
   de teste nos pares alvo.
8. **O meu verificador de contraste marca como falha a borda de um controle medida contra o
   preenchimento dele mesmo.** Foi corrigido para medir contra a superfície do pai no meio do
   ensaio; a linha de 1,36:1 da borda da tabela, na medição da base, é desse tipo de caso e está
   explicada na seção 3.
9. **A skill não cobre nada específico de diagnóstico veicular.** Ela não diz como apresentar um
   código de falha, uma leitura ao vivo ou um histórico curto para quem não é mecânico. Todas as
   decisões de domínio — manter os nomes completos das grandezas visíveis, não pintar gravidade,
   pôr a conexão antes dos valores — vieram do briefing e de julgamento próprio, dentro das
   regras da skill.
10. **Uma passada da revisão, não duas.** A skill não define ciclo de reexecução, e o protocolo
    do experimento também não. A revisão rodou sobre `base/`, as correções foram aplicadas e a
    verificação funcional foi reexecutada; não houve uma segunda revisão completa do resultado.
    O achado A15 foi a exceção: apareceu durante a medição e foi corrigido na hora.

---

## 5. Verificações

`node scripts/verificar.mjs --base http://127.0.0.1:8194 --caminho /resultado/index.html --saida evidencias/B/verificacao.json`

```
OK     desktop 1440x1000: 105/105 checagens
OK     mobile 390x844: 105/105 checagens
OK     ?cenario=carregando abre no estado certo
OK     ?cenario=vazio abre no estado certo
OK     ?cenario=erro abre no estado certo
OK     ?cenario=dados abre no estado certo

Total: 214/214 checagens passaram, 0 falharam.
Relatório salvo em C:\Users\victo\orca\workspaces\obd-livre\ensaio-ui-jakub\experiments\ui-skills-benchmark\evidencias\B\verificacao.json
```

**214 de 214, zero falhas, nas duas dimensões.** A base também dá 214/214, medido neste mesmo
workspace e nesta mesma porta antes de qualquer mudança: nenhuma checagem foi perdida e nenhuma
foi ganha, porque a suíte mede contrato e comportamento, não aparência.

`node scripts/capturar.mjs --base http://127.0.0.1:8194 --variante B --caminho /resultado/index.html`
gerou as doze capturas em `evidencias/B/`.

Outras verificações, todas em `evidencias/B/medicoes-interface.txt`:

| Verificação | Como | Resultado |
|---|---|---|
| Erro no console | `orca console`, nos quatro cenários | nenhuma entrada |
| Pedido de rede externo | `orca network` | três pedidos, os três para `127.0.0.1:8194` (o HTML, o CSS e o JS). Zero externos |
| Rolagem horizontal da página | 1440, 390 e 320 px | `scrollWidth === clientWidth` nas três |
| Elemento passando da borda fora de área que rola | 1440, 390 e 320 px | nenhum |
| Conteúdo escondido depois da borda de rolagem | 1440 / 390 / 320 px | excesso 0 / 0 / 28 px, e a 320 px a dica em texto aparece |
| Contraste, aparência escura | pares renderizados | pior texto 6,56:1 (mín. 4,5); pior borda 3,80:1 (mín. 3) |
| Contraste, aparência clara | pares renderizados com os tokens claros reaplicados | pior texto 4,79:1 (mín. 4,5); pior borda 3,44:1 (mín. 3) |
| Medida de linha | 1440 px | 65 ch no pior caso (base: 129 ch) |
| Conectar / desconectar | clique no navegador | situação, rótulo, indisponibilidade e dica corretos |
| Iniciar / pausar | clique no navegador | situação e rótulo corretos, valores continuam na tela |
| Detalhe da falha | clique no navegador | abre, recebe foco no título, `aria-expanded` certo, fecha e devolve o foco ao botão |
| Animações declaradas | `document.getAnimations()` | duas, ambas a barra de carregando, `translate`, 1200 ms, `linear` |
| Anel de foco renderizado | — | **não verificado**, motivo na seção 4 |
| Aparência clara renderizada em captura | — | **não verificado**, motivo na seção 4 |
| `prefers-reduced-motion` / `prefers-contrast` renderizados | — | **não verificado**, motivo na seção 4 |

---

## 6. Tempo e passos

| Campo | Valor |
|---|---|
| Início | 2026-12-06T01:35:00−03:00 |
| Fim | 2026-12-06T02:35:00−03:00 (aprox., incluindo relatório e manifesto) |
| Agente | Claude, dentro do Orca, como worker supervisionado |
| Modelo informado pelo runtime | `claude-opus-5[1m]` (Opus 5, janela de 1M) |
| Esforço | **não informado pelo ambiente** |
| Node | v24.16.0 |
| Sistema | Microsoft Windows 11 Pro 10.0.26300 |
| Commit base | `02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd` |
| Passadas de edição | **4** — (1) HTML, CSS e JS completos a partir dos achados; (2) correções de CSS vistas na medição (grade de valores inválida, raio do aviso, pista de rolagem); (3) alinhamento dos quatro valores e linha de falha em flex, vistos nas capturas; (4) piso do rótulo só a partir de duas colunas, e corpo do `code` |
| Revisão automática pela skill | **não** — a skill não traz runtime de revisão; o fluxo dela foi executado por leitura e aplicação, e os achados foram verificados um a um no navegador |
| Quanto veio da skill | a lista inteira de achados, a ordem de severidade, a regra de correção mais barata, os valores exatos (0.96 de pressão, 150 ms, opacidades da sombra, fórmula do raio concêntrico, faixa de 60–75 caracteres, altura de linha por papel, `tabular-nums`, 24 px de alvo, forma da rampa em OKLCH, duas camadas de token, regiões vivas estáveis, propriedades lógicas) |
| Quanto veio de julgamento próprio | as decisões de domínio: não usar cor de gravidade nas falhas, qual ordem de seções serve ao dono do carro, mover o nome da grandeza do cabeçalho da tabela para a árvore de acessibilidade no estreito, qual texto exato usar em cada estado vazio, e adotar as duas aparências em vez de só a escura do app |

---

## 7. Onde estão as evidências

Tudo dentro de `experiments/ui-skills-benchmark/`:

| Caminho | O que é |
|---|---|
| `resultado/index.html`, `resultado/estilo.css`, `resultado/app.js` | a variante, autocontida e sem dependência |
| `resultado/relatorio.md` | este arquivo, com a revisão da skill no Apêndice A |
| `manifesto/B.json` | o manifesto, validado contra `manifesto/manifesto.schema.json` com AJV (JSON Schema 2020-12) |
| `evidencias/B/verificacao.json` | saída crua do `verificar.mjs`, 214/214 |
| `evidencias/B/desktop-1440x1000-*.png` (6) | capturas de desktop: carregando, dados, vazio, erro, dados-com-detalhe, página inteira |
| `evidencias/B/mobile-390x844-*.png` (6) | as mesmas seis a 390×844 |
| `evidencias/B/medicoes-interface.txt` | todas as medições do resultado: hashes de identidade, contraste nas duas aparências, refluxo a 1440/390/320, comportamentos, foco, animações, rampas |
| `evidencias/B/medicoes-base-antes.txt` | as mesmas medições sobre `base/`, que são o "antes" citado pelos achados |
| `evidencias/B/ferramentas-de-medicao/` | o instrumental que fez as medições, com `LEIA-ME.md`; não faz parte da variante |

**As doze capturas são da aparência escura**, pelo motivo explicado na limitação 2. A URL
capturada foi `http://127.0.0.1:8194/resultado/index.html?cenario=<cenário>`, com a identidade
dos três arquivos servidos provada por SHA-256 antes de capturar.

---

# Apêndice A — Revisão `better-interface`

Saída no formato que a skill define em `better-interface/review-format.md`.

## Escopo e cobertura

**Escopo resolvido:** a tela de diagnóstico do OBD Livre em
`experiments/ui-skills-benchmark/base/` — `index.html`, `estilo.css`, `app.js` —, nos quatro
cenários (`carregando`, `dados`, `vazio`, `erro`), no detalhe das duas falhas e nos
comportamentos de conectar/desconectar e iniciar/pausar, a 1440×1000 e a 390×844, mais 320 px de
largura para refluxo. Não é revisão de mudança: não há branch, PR nem diff em jogo, então
`interface-review` não se aplica.

**Reconhecimento.** HTML, CSS e JavaScript locais; sem framework, sem bundler, sem passo de
build, sem rede em tempo de execução. Sem sistema de design, sem Storybook, sem token: o
`estilo.css` da base usa hex solto. Documentos de convenção encontrados: `BRIEFING.md` (o
contrato desta tela, que manda em tudo), `README.md` do projeto e `docs/ARCHITECTURE.md`. Não há
`CONTRIBUTING.md`, `CODING_STANDARDS.md`, `AGENTS.md` nem `CLAUDE.md` no repositório. O
aplicativo real tem identidade visual própria em `css/app.css`: tema escuro, acento
`#22d3ee`, `--radius: 16px`, `--radius-sm: 10px`, neutros azulados, tudo em hex — é esse o idioma
do projeto. Comandos que o projeto oferece: `scripts/servir.mjs`, `scripts/verificar.mjs`,
`scripts/capturar.mjs`.

**Fronteira.** Só esta tela. O aplicativo OBD Livre em volta não foi revisado e não está
coberto por nenhum `Approve` aqui.

| Domínio | Evidência inspecionada | Resultado |
|---|---|---|
| Accessibility | `base/index.html`, `base/estilo.css`, `base/app.js`; árvore de acessibilidade do histórico; ordem de Tab percorrida com Tab real; tamanho de cada alvo; `aria-*` em todos os estados | 6 achados (A1–A6) |
| Layout | Refluxo a 1440, 390 e 320 px; `scrollWidth` do histórico; agrupamento e ordem das seções; alinhamento | 2 achados (A11, A12) |
| Writing | Todas as cadeias de `index.html` e de `app.js`, estado por estado, cruzadas com o vocabulário do `README.md` do produto | 2 achados (A13, A14) |
| Typography | Corpo, peso, altura de linha e entressombra computados por elemento; medida de linha; `font-variant-numeric`; pontuação | 2 achados (A9, A10) |
| Colors | Pares renderizados medidos com `culori`; inventário dos literais hex; ausência de camada semântica; aparência do produto | 2 achados (A7, A8) |
| UI polish | Raio, sombra, borda, estados de hover e pressionado, ícones | `Clear` — a base não tem acabamento nenhum para estar errado; raio zero, sem sombra, sem hover. Vira trabalho de implementação, não achado |
| Motion | Todas as regras de animação e transição da base e do resultado | 1 achado (A15), aberto na medição do resultado |

## Achados

| Severidade | Domínio | Local | Antes | Depois | Por quê |
|---|---|---|---|---|---|
| HIGH | Layout | `base/estilo.css:118` (`table { display: block; overflow-x: auto }`) e `base/index.html:95` | A 390 px a tabela mede 603 px num quadro de 332 px; *Temperatura* e *Tensão* começam em x=391 e x=536, fora da tela, sem pista nenhuma | Nome da grandeza vira conteúdo de leitor de tela abaixo de 30 rem e o cabeçalho visível guarda a unidade; a tabela passa a caber (excesso 0 px a 390). A 320 px, onde ainda sobram 28 px, o `app.js` revela uma dica em texto e um fio na borda | **Gatilho de escalada:** conteúdo alcançável só depois de uma borda de rolagem, sem pista visível. Metade dos números do histórico some no celular, e o briefing exige os seis instantes legíveis na tela (A1) |
| HIGH | Accessibility | `base/estilo.css:118` | O quadro que rola é parada de teclado (o Chromium torna um scroller focável) e não tem nome acessível | `<div class="rolagem" role="region" aria-label="Histórico desta leitura, tabela com rolagem horizontal" tabindex="0">` em volta de uma `<table>` normal | Toda parada de teclado precisa de nome acessível. Quem navega por teclado para numa caixa sem nome e sem saber o que ela é (A2) |
| HIGH | Writing | `base/index.html:143` e `base/app.js:118` | No cenário de erro a tela mostra "Nenhuma falha registrada nesta leitura" | "Não foi possível consultar as falhas nesta leitura." Desconectado: "Conecte o adaptador para consultar as falhas." | A tela afirma um fato sobre o veículo que ela não tem como saber: a leitura falhou. Isso engana o dono do carro, que pode concluir que o carro está sem falhas (A14) |
| MEDIUM | Accessibility | `base/app.js:94` e `base/app.js:104` | `aria-pressed` nos dois botões que também trocam de rótulo: "Desconectar" + `aria-pressed="true"` | Atributo removido dos dois; o rótulo carrega o estado sozinho | ARIA errada é pior que ARIA nenhuma: o leitor anuncia "Desconectar, pressionado", e quem ouve não sabe se o adaptador está ligado ou desligado (A3) |
| MEDIUM | Accessibility | `base/index.html:67` (`role="status"`) e `base/index.html:76` (`role="alert"`) | Regiões vivas que entram no documento já com o texto, por `hidden` | Duas regiões `.so-leitor` estáveis e vazias desde o início, uma `role="status"` e uma `role="alert"`, com o texto escrito pelo `app.js`; papéis removidos dos blocos visíveis | Região polida inserida junto com o conteúdo é anunciada de forma inconsistente; alerta inserido dinamicamente varia entre leitores. Quem não vê a tela não fica sabendo que o cenário mudou (A4) |
| MEDIUM | Accessibility | `base/app.js:100` | `botaoLeitura.disabled = !conectado`, sem nenhuma razão visível ao lado | Texto visível "Conecte o adaptador para iniciar a leitura.", revelado junto com a indisponibilidade | Controle com `disabled` nativo não recebe ponteiro nem foco, então nenhuma dica de hover ou de teclado chega até lá. Fica um botão apagado sem explicação (A5) |
| MEDIUM | Accessibility | `base/app.js:200` | `titulo.focus?.()` num `<h3>` sem `tabindex` — a chamada não faz nada | `tabindex="-1"` no título e `scroll-margin-block-start` | A intenção do código é correta e não funciona: o detalhe pode abrir fora da vista, e quem usa teclado continua com o foco no botão (A6) |
| MEDIUM | Typography | `base/estilo.css:14` (nenhum `max-width` em prosa) | 111, 125 e 129 caracteres por linha a 1440 px, medidos no aviso, na nota e no rodapé | `max-width: 60ch` em todo bloco de prosa; 65 ch no pior caso | Linha muito longa faz o olho perder o começo da seguinte. A faixa da skill é 60 a 75 (A9) |
| MEDIUM | Typography | `base/estilo.css` (nenhum `font-variant-numeric`) | Os quatro valores, a tabela do histórico e os códigos de falha em algarismos proporcionais | `font-variant-numeric: tabular-nums` nos três | Valor que muda com algarismo de largura variável dança a cada atualização, e uma coluna de números deixa de alinhar. É um dos valores exatos da skill de tipografia (A10) |
| MEDIUM | Colors | `base/estilo.css` inteiro | Doze literais hex aplicados direto nas regras, sem primitiva nem semântica | Duas camadas: `--neutral-*`/`--cyan-*`/`--red-*` e `--color-bg-*`/`--color-text-*`/`--color-border-*`/`--color-accent-*`/`--color-danger-*`, só as semânticas nos componentes | Sem a costura semântica não há como repontar uma aparência sem auditar cada uso, e o azul do foco não tem papel nenhum no resto da tela (A7) |
| MEDIUM | Colors | `base/estilo.css:11` | Uma aparência só, clara, enquanto o aplicativo OBD Livre é escuro (`css/app.css`) | `:root` claro e `@media (prefers-color-scheme: dark)` escuro, um mecanismo só, mais `prefers-contrast: more` por aparência | Quando o produto tem aparência escura, cada cor própria precisa da variante escura. O navegador desta máquina pede escuro e recebia a tela clara (A8) |
| MEDIUM | Layout | `base/index.html:48` | O seletor de cenário, que é instrumento do experimento, é a segunda seção, antes da leitura do motor | Conexão, leitura, falhas e, por último, o cenário, num cartão sem preenchimento | O número que o dono do carro veio ver fica depois de um controle que não é do produto. A ordem no documento é a ordem na tela, então a correção é mover o conteúdo, não usar `order` (A11) |
| MEDIUM | Layout | `base/estilo.css:36` (`section { margin: 0 0 24px; padding: 12px; border: 1px solid #ccc }`) | Espaçamento uniforme mais uma linha em volta de cada seção | Agrupamento por espaço e por forma de fundo: 24 px entre seções contra 8 px dentro de um grupo, fio separador só onde o espaço não dá conta | É o padrão que a skill descreve como errado: linha usada para compensar espaçamento uniforme. O agrupamento fica fraco e a tela, cercada (A12) |
| MEDIUM | Writing | `base/index.html:71` | "Ainda não há valores desta leitura. Inicie a leitura para ver os dados." mostrado também quando está desconectado | Texto por causa: desconectado, "Conecte o adaptador para ver os dados desta leitura." | O estado vazio manda fazer uma coisa que o estado da tela torna impossível — o controle de leitura está indisponível (A13) |
| LOW | Motion | `resultado/estilo.css` (achado aberto na medição do resultado) | Transição de cor e borda nos botões e nas linhas de falha, com duas aparências seguindo a preferência do sistema e nenhuma supressão | Folha de bloqueio injetada na troca, recálculo síncrono, remoção no quadro seguinte | Sem supressão, mudar a aparência do sistema dispara todas as transições de cor de uma vez e a troca vira um borrão (A15) |

Nenhum achado ficou de fora: são 15, abaixo do teto de 15 da skill, e os três gatilhos de
escalada estão listados.

## Verificação

**Checagens que rodaram**

| Checagem | Comando ou passo | Resultado |
|---|---|---|
| Suíte funcional comum, base | `node scripts/verificar.mjs --base http://127.0.0.1:8194 --caminho /base/index.html` | 214/214 |
| Suíte funcional comum, resultado | `node scripts/verificar.mjs --base http://127.0.0.1:8194 --caminho /resultado/index.html --saida evidencias/B/verificacao.json` | 214/214 |
| Capturas padronizadas | `node scripts/capturar.mjs --base http://127.0.0.1:8194 --variante B --caminho /resultado/index.html` | 12 arquivos |
| Árvore de acessibilidade do histórico | `orca snapshot --selector '[data-testid="historico"]'` | `table`/`rowgroup`/`row`/`columnheader`/`rowheader`/`cell` preservados na base |
| Percurso de teclado | `orca keypress --key Tab`, sete paradas | ordem do documento, sem armadilha, sem `tabindex` positivo |
| Refluxo | 1440, 390 e 320 px | sem rolagem horizontal de página; nenhum elemento fora de área que rola |
| Contraste renderizado | medido com `culori` sobre o fundo realmente pintado, nas duas aparências | zero reprovações |
| Console e rede | `orca console`, `orca network` | sem erro; só os três pedidos locais |
| Comportamentos | cliques reais nos quatro controles | conectar/desconectar, iniciar/pausar, abrir/fechar detalhe e recuperar do erro, todos corretos |
| Animações declaradas | `document.getAnimations()` | duas, ambas a barra de carregando |

**Não verificado**

- Anel de foco renderizado: `document.hasFocus()` é `false` na aba embutida do Orca, então
  `:focus-visible` nunca casa.
- Aparência clara em captura: a aba reporta `prefers-color-scheme: dark` e o CLI não emula mídia.
  Os pares da aparência clara foram medidos reaplicando os tokens claros em linha.
- `prefers-reduced-motion` e `prefers-contrast` renderizados: sem emulação de mídia.
- Reprodução em câmera lenta das animações: a aba não pinta.
- Auditoria automatizada de acessibilidade: exigiria script externo, proibido pela seção 7 do
  briefing.
- Espelhamento RTL: não há caminho no experimento para renderizar em `dir="rtl"`.
- Leitor de tela real: nada foi ouvido.

## Veredito

**`Approve`.** Os três achados `HIGH` (A1, A2, A14) foram corrigidos e reverificados; os doze
restantes, `MEDIUM` e `LOW`, também foram aplicados, já que o pedido incluía implementar os
achados. Nenhum `HIGH` continua de pé.

Este `Approve` cobre apenas os sete domínios marcados como inspecionados na tabela de cobertura,
na fronteira declarada no escopo — esta tela, não o aplicativo OBD Livre em volta —, e com as
checagens marcadas como **não verificadas** acima explicitamente fora dele.
