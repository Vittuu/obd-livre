# Relatório do ensaio — rótulo E

Tela de diagnóstico do OBD Livre, a partir de `base/`, no commit congelado
`02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd`.

---

## 1. Ferramenta usada

| Item | Valor |
|---|---|
| Skill | `ui-ux-pro-max` — "UI/UX Pro Max", versão `2.15.0` no frontmatter/`skill.json` |
| Origem | https://github.com/nextlevelbuilder/ui-ux-pro-max-skill |
| SHA pedido | prefixo `d13dcbe5` |
| SHA completo confirmado | `d13dcbe5d2ebc8c31b9bc140614fe3ca55e2634f` ("feat(search): Traditional Chinese aliases and script-aware CJK typography (#641)", 2026-12-05) |
| `SKILL.md` no repositório | `.claude/skills/ui-ux-pro-max/SKILL.md` |
| Dados/scripts/templates | `src/ui-ux-pro-max/{data,scripts,templates}` |
| Instalada em | `<workspace>/.claude/skills/ui-ux-pro-max/` (workspace descartável do ensaio) |
| Executada? | **Sim.** Não foi só leitura: os scripts Python da skill rodaram e a saída deles está em `evidencias/E/ui-ux-pro-max/` |
| Hooks | A skill não declara hook nenhum (`.claude-plugin/plugin.json` só aponta `skills`). Nada global foi instalado |

### Como foi obtida e instalada

Clone completo em pasta temporária fora de qualquer pasta de descoberta automática, `git checkout`
no SHA fixado, e cópia manual para o destino isolado. Não existe helper de `skill-installer` nesta
máquina (`~/.claude/skills`, `~/.claude/plugins` e `~/.agents/skills` não têm nenhum), então a
instalação foi manual, com destino explícito, conforme a seção 4 do `PROTOCOLO.md`.

O repositório traz duas cópias dos dados: `src/ui-ux-pro-max/data` (fixada em LF pelo
`.gitattributes`, porque o `catalog-summary.json` guarda hashes sha256 dos bytes) e
`.claude/skills/ui-ux-pro-max/data` (que veio em CRLF no checkout do Windows). Conferido:
o conteúdo é idêntico, a diferença é só de fim de linha. Instalei os dados de `src/`, como pedido,
para o verificador de integridade da própria skill bater.

### Scripts da skill que rodaram

| Comando | Resultado | Saída |
|---|---|---|
| `python scripts/validate_data.py` (na skill instalada) | ok | `OK: validated 12 domain files, 23 stack files, and ui-reasoning.csv` |
| `python -m pytest scripts/tests -q` (na skill instalada, menos 5 arquivos) | ok | `233 passed, 3 skipped, 8457 subtests passed in 48.56s` |
| `python -m pytest src/ui-ux-pro-max/scripts/tests -q` (no clone completo, no SHA fixado) | ok | `281 passed, 8502 subtests passed in 78.12s` |
| `python scripts/search.py "vehicle diagnostics tool dashboard readings" --design-system --density 7 --motion 2 --variance 2 -p "OBD Livre Diagnostico"` | ok | design system em ASCII (padrão, estilo, paleta, tipografia, efeitos, checklist) |
| o mesmo com `--persist --tokens css --output-dir evidencias/E/ui-ux-pro-max` | ok | gravou `MASTER.md`, `tokens.json`, `tokens.css` |
| o mesmo com `… dark mode … --tokens css` | ok | devolveu a paleta escura do mesmo perfil |
| `search.py "<consulta>" --domain ux -n 3..4` (7 consultas) | ok | diretrizes de estados, erro, cor-não-sozinha, tabela, região viva, foco, alvo de toque |
| `search.py "accessible contrast pairs light" --domain color -n 2` | ok | paletas de referência |
| `search.py "accessible semantic markup responsive" --stack html-tailwind -n 4` | ok | 4 resultados, 3 deles específicos de Tailwind (ver limitações) |
| `python -m pytest scripts/tests` sem venv | falhou e foi contornado | `No module named pytest`. Resolvido com um venv descartável no diretório temporário da sessão (`python -m venv` + `pip install pytest`), sem tocar no Python do sistema |
| os 5 testes `test_catalog_refresh`, `test_catalog_summary_line_endings`, `test_design_system_tokens`, `test_relevance_evaluator`, `test_skill_script_paths` na skill **instalada** | falhou na coleta | `StopIteration` em `REPO = next(...)`: esses testes sobem a árvore procurando a raiz do repositório, que não existe numa instalação achatada. Os mesmos cinco passam no clone completo (281 testes acima) |

### O que a skill mandou fazer e o que eu de fato segui

O fluxo do `SKILL.md` é: (1) analisar o pedido, (2) gerar o design system, (3) complementar com
buscas por domínio, (4) buscar o stack. Segui os quatro passos nessa ordem.

Passo 1 — análise: produto do tipo ferramenta/painel de dados; público é o dono do carro, sem
conhecimento técnico; palavras de estilo: claro, legível, confiável, denso mas calmo. Stack: o
`SKILL.md` manda **nunca presumir stack** e detectar por `package.json`/`pubspec.yaml`/etc. Não há
nenhum deles: é HTML, CSS e JS locais, sem build. Registrei isso como "sem stack detectável" em vez
de escolher um.

Passo 2 — `--design-system` com os três diais: `--variance 2` (centrado/minimal), `--motion 2`
(sutil) e `--density 7` (padrão/denso, que é o que o guia recomenda para ferramenta interna).
O que voltou e foi aplicado:

- **Padrão:** *App Shell (Sidebar + Filterable Data Table + Detail Panel)*, com as seções
  "KPI / Status Strip", "Primary Data Table" e "Detail Panel".
- **Estilo:** *Minimalism & Swiss Style* — grade, muito branco, alto contraste, sans geométrica.
- **Paleta:** os 16 tokens de cor, claros e escuros, estão no CSS com os mesmos valores.
- **Escala de espaço:** 4/8/16/24/32/48 px, como vieram do dial de densidade.
- **Raio e sombra:** 8 px em controle, 12 px em cartão, sombra `0 1px 2px` — do `MASTER.md`.
- **Checklist de pré-entrega:** sem emoji como ícone, `cursor: pointer`, transição de 150–300 ms,
  4,5:1 em modo claro, foco visível, `prefers-reduced-motion`, responsivo em 375/768/1024/1440.

Passo 3 — buscas por domínio, uma intenção dominante por consulta, como o contrato de consulta
pede. As que mudaram o código estão citadas item a item na seção 2.

Passo 4 — stack: sem stack detectável, rodei `--stack html-tailwind` como a aproximação mais
próxima. Dos 4 resultados, 3 são específicos do Tailwind 4.3 (`@theme`, utilitários `bg-primary`,
`hidden md:block`) e não se aplicam a CSS puro sem build — o briefing proíbe bundler e CDN. O único
aplicável, "Icon buttons: `aria-label` em botão só de ícone", já está atendido: nenhum botão desta
tela é só de ícone, todos têm texto visível.

`references/pro-rules.md` foi lido e **não** foi usado como checklist: ele mesmo diz, no aviso de
escopo, que é para UI nativa/móvel (iOS/Android/React Native/Flutter) e manda usar
`references/quick-reference.md` para web. Usei o `quick-reference.md` (seções 1, 2, 5, 6, 7 e 10).

---

## 2. O que mudou

### Estrutura e hierarquia

- A tela virou o *app shell* do design system: uma grade de duas colunas a partir de 1024 px —
  coluna de controle (conexão e instrumento de cenário) e coluna de dados (leitura, histórico,
  falhas) — e uma coluna só abaixo disso. Antes eram quatro blocos empilhados na mesma largura,
  com o mesmo peso visual.
- Cabeçalho com identidade do produto ("OBD Livre" como sobre-título) e o `h1` como título da tela.
  Um `h1`, hierarquia `h1 → h2 → h3` sem salto (`heading-hierarchy`).
- Conexão e leitura deixaram de ser dois pares `dt/dd` no meio de uma lista de definições e viraram
  a *KPI / Status Strip* do padrão: duas linhas de situação com ícone, rótulo e valor.
- Os quatro valores do motor viraram cartões de medidor num grid que se reacomoda
  (`repeat(auto-fit, minmax(150px, 1fr))`): 2 colunas em 390 px, 4 em 1440 px. Antes era uma lista
  vertical onde rótulo, número e unidade tinham o mesmo peso.
- O detalhe da falha virou o *Detail Panel*: borda de realce à esquerda, código em destaque,
  campos em grade, aviso no fim e o controle de fechar no topo.
- O seletor de cenário ficou num painel visualmente mais discreto (fundo neutro, título menor,
  sem sombra) porque é instrumento do experimento e não do produto. Continua sendo um `<select>`
  com os quatro valores, como o contrato exige.

### Tipografia

- Escala declarada: 12 / 13 / 15 / 16 / 17 / 18 / 22 / 28 px. Antes havia 1.5/1.125/1/0.875 rem
  sem relação entre si e tudo com o mesmo peso.
- `font-variant-numeric: tabular-nums` e uma família monoespaçada nos números do medidor, nos
  códigos de falha e na tabela (`number-tabular` do guia da ferramenta). A coluna "Hora" e as
  colunas numéricas alinham por dígito.
- Rótulos em caixa alta, 12 px, `letter-spacing: 0.06–0.08em`, cor de apoio — para separar rótulo
  de valor sem usar negrito em tudo.
- Comprimento de linha limitado: `max-width: 60–70ch` nos parágrafos de apoio, nota e rodapé
  (`line-length-control`: 60–75 caracteres no desktop).
- `text-wrap: balance` nos títulos (`heading-line-balance`), e `overflow-wrap: anywhere` nos
  valores e no `<code>` (`long-token-wrapping`).

### Cor e contraste

- Os 16 tokens do design system entraram como variáveis CSS semânticas, não como hex solto nos
  componentes (`color-semantic`).
- A regra `color-accessible-pairs` da própria ferramenta manda **verificar** os pares. Verifiquei
  os 28 pares em `evidencias/E/contraste.py`, saída em `evidencias/E/contraste.txt`. Três pares
  da paleta entregue não passam e foram corrigidos, sem sair da paleta:
  - `--color-border: #E4E7EB` rende **1,24:1** sobre o cartão e **1,19:1** sobre o fundo. Abaixo
    dos 3:1 que o guia exige para contorno de controle. Ficou só como divisória decorativa; criei
    `--cor-borda-controle: #64748b` (**4,76:1** sobre o cartão) para contorno de botão, de
    `<select>` e da área que rola.
  - No modo escuro, `--color-border: #475569` rende **2,07:1** sobre o cartão; usei `#94a3b8`
    (**6,11:1**).
  - No modo escuro, `--color-destructive: #EF4444` como **texto** rende **4,16:1** sobre o cartão.
    O vermelho ficou como superfície e contorno (4,05:1 e 4,74:1, que é o limite de elemento
    não-textual) e o texto do erro passou a `#FCA5A5` (**8,03:1**).
  - Anotado e não usado: `#FFFFFF` sobre `--color-accent: #059669` rende **3,77:1**. O par do
    próprio token (`--color-on-accent: #000000`, **5,57:1**) é o que está no botão de recuperação.
- Modo escuro com a paleta escura do mesmo design system, pedida à ferramenta na mesma consulta.
  Todos os pares do escuro medidos; os dois reprovados acima foram corrigidos.
- `prefers-color-scheme` passou a ser respeitado. A base fixa `#111` sobre `#fff` e ignora a
  preferência do sistema.

### Acessibilidade

- **Cor nunca sozinha** (`color-not-only`, severidade alta): a situação da conexão e a da leitura
  ganharam ícone **e** palavra. O ícone troca de forma — círculo com visto / círculo riscado,
  pulso / pausa — e não só de cor. As etiquetas "Confirmada" e "Pendente" têm ícone próprio
  (alerta e relógio) além de cor e texto.
- **Região viva com frase completa** (`contextual-live-badge-updates`): tirei o
  `aria-live="polite"` da lista de valores — nada ali muda nesta tela, e o guia chama de
  anti-padrão anunciar número solto. No lugar, o bloco das duas situações é um
  `role="status" aria-atomic="true"`, então a mudança é anunciada como
  "Situação da conexão Desconectado Situação da leitura Parada".
- **`aria-busy`** na seção de leituras enquanto o cenário é `carregando` (`loading-indicators`:
  "preserve accessible busy status").
- **Foco do painel de detalhe**: o `h3` do detalhe recebe `tabindex="-1"` e o foco ao abrir. A base
  chamava `titulo.focus?.()` num `h3` sem `tabindex`, o que não move o foco. Fechar devolve o foco
  ao item que abriu, e **Esc** fecha. (O detalhe é divulgação em linha, não modal: não há armadilha
  de Tab, de propósito.)
- **`aria-expanded`** continua nos itens da lista e agora tem efeito visual: borda de realce à
  esquerda no item aberto.
- **`aria-pressed` removido** dos dois botões alternáveis. O rótulo deles já muda
  ("Desconectar"/"Conectar", "Pausar leitura"/"Iniciar leitura"); mudar rótulo e estado ao mesmo
  tempo faz o leitor de tela anunciar as duas coisas em conflito.
- **Tamanho de alvo** (`web-target-size`, WCAG 2.2 AA, 24 px; `touch-target-size`, 44 pt): todo
  controle alcançável pelo teclado mede pelo menos 44 px de altura nos dois tamanhos de tela.
  Medido: `abaixoDe24px: []`, `alturaAbaixoDe44px: []` em 1440×1000 e em 390×844
  (`evidencias/E/sonda-acessibilidade.json`).
- **Área que rola com nome e teclado**: a tabela foi para dentro de um
  `role="region" tabindex="0" aria-label="Histórico desta leitura, tabela que rola na horizontal"`,
  para quem usa só teclado conseguir rolá-la. A base deixava a própria `<table>` rolar, sem foco.
- **Ordem de tabulação igual à ordem visual** (`keyboard-nav`): a ordem do DOM é a ordem da leitura
  nos dois tamanhos; nada é reposicionado por CSS fora da ordem. Medido:
  `btn-conexao → btn-leitura → seletor-cenario → tabela-rolagem → falha-P0171 → falha-P0300`.
- **Foco visível** com `2px` de contorno e `outline-offset: 2px`; o anel rende 10,99:1 no claro e
  17,85:1 no escuro (`focus-appearance` pede 3:1).
- Nenhum emoji como ícone: todos são SVG em linha, traço de 1,75–2 px, tamanhos 16/20/24 px
  (`no-emoji-as-icons`, `consistent-icon-sizing`, `stroke-consistency`). Os decorativos levam
  `aria-hidden="true"`, porque estão ao lado de texto visível (`icon-context`).

### Estados, erro e vazio

- Os três estados ganharam forma própria em vez de parágrafo solto: carregando com girador e
  contorno tracejado, vazio com ícone neutro e contorno tracejado, erro com superfície vermelha,
  ícone de alerta e barra lateral de 4 px.
- `role="alert"` no erro e `role="status"` nos dois "carregando" continuam onde estavam.
- O botão de recuperação virou ação de destaque (cor de acento do design system), e não mais um
  botão cinza igual aos outros (`error-recovery`: "clear next steps"; `submit-feedback`).
- O ícone do "Nenhuma falha registrada nesta leitura." começou como um visto dentro de um círculo e
  foi trocado por um traço neutro: no cenário de erro, um visto verde sugeriria "está tudo bem",
  que é leitura falsa. Está em `evidencias/E/desktop-1440x1000-erro.png`.

### Responsividade

- Pontos de quebra em 768, 1024 e 1280 px (`breakpoint-consistency`).
- Nada rola na horizontal: medido `scrollWidth − clientWidth = 0` em 1440 e em 390. O histórico rola
  dentro da própria área (`table-handling`), com a coluna "Hora" fixa (`position: sticky`) para o
  instante não sumir enquanto se rola, e uma sombra na borda direita avisando que há mais conteúdo.
- Corpo de 16 px (`readable-font-size`), `-webkit-text-size-adjust: 100%`, `viewport` sem travar o
  zoom.

### Movimento

- Só transições de 180 ms em cor, borda e sombra, e o girador. Nada anima largura, altura nem
  posição (`transform-performance`, `layout-shift-avoid`).
- `prefers-reduced-motion: reduce` zera animação e transição e deixa o girador parado, mas
  reconhecível (`reduced-motion`).
- Não usei o trecho GSAP que veio com `--motion 2`: GSAP é script externo e o briefing proíbe rede
  e dependência em tempo de execução.

---

## 3. O que não mudou e por quê

- **Todo o conteúdo obrigatório.** Veículo, adaptador, os quatro valores, as seis amostras com os
  quatro números cada, as duas falhas, os oito campos do detalhe e os dois avisos estão lá, com o
  mesmo valor. Os rótulos continuam os mesmos, com uma exceção deliberada: "Veículo" e "Adaptador"
  são rótulos de ficha em caixa alta, e "Situação da conexão"/"Situação da leitura" viraram rótulo
  de linha de situação. O texto não mudou.
- **Todos os 31 `data-testid`**, no elemento que exerce o papel.
- **O histórico continua tabela.** A ferramenta sugere gráfico para série temporal
  (`chart-type`), mas: (a) o briefing exige os seis instantes legíveis na tela, não em tooltip;
  (b) a própria regra `data-table` da ferramenta diz que gráfico sozinho não serve para leitor de
  tela; (c) a variação real é pequena (862→850 rpm, 86→88 °C), então um gráfico quase reto
  acrescentaria ruído sem acrescentar leitura. Mantida a tabela, com a legibilidade melhorada.
- **Sem link de pular para o conteúdo.** `skip-links` está na lista crítica da ferramenta, mas esta
  tela não tem navegação repetida antes do conteúdo: o link não teria o que pular. Recomendação da
  skill conscientemente não aplicada.
- **Sem sidebar nem barra de busca/filtro**, que o padrão *App Shell* traz. Não há outra tela para
  navegar nem lista para filtrar; inventá-las seria inventar produto, o que a seção 4 do briefing
  proíbe. Usei do padrão só o que existe: faixa de situação, tabela de dados e painel de detalhe.
- **Fontes Fira Code / Fira Sans não foram usadas.** São as recomendadas pelo design system, mas só
  existem via Google Fonts e o briefing proíbe rede em tempo de execução. Mantidos os **papéis** da
  recomendação: uma sans de interface e uma monoespaçada para dados, resolvidas por pilha de fontes
  do sistema.
- **Classes do Tailwind** dos resultados de `--stack html-tailwind` não foram usadas: exigiriam
  build ou CDN, ambos proibidos.
- **Coluna lateral não é `sticky`.** Seria natural no padrão, mas `focus-not-obscured` (WCAG 2.2 AA)
  pede cuidado com UI fixa cobrindo o controle em foco, e eu não teria como testar isso em todas as
  alturas de tela. Preferi não fixar.
- **A lógica dos cenários e o fluxo conectar/ler continuam iguais**, inclusive o detalhe de a tela
  mostrar "Conectado" no cenário de erro: isso vem da tela-base e é comportamento, não interface.

---

## 4. Limitações

- **O design system veio do catálogo da ferramenta, não de pesquisa com dono de carro.** O perfil
  escolhido ("App Shell / Minimalism & Swiss Style / navy + verde") é o que a busca devolveu para
  "vehicle diagnostics tool dashboard readings"; não houve teste com usuário.
- **Três pares de cor da paleta entregue reprovaram no contraste** e tiveram de ser ajustados por
  mim (seção 2). A ferramenta manda verificar, mas não verifica sozinha: nenhum script dela mede
  contraste.
- **A ferramenta não tem revisão automática do código produzido.** Ela busca e recomenda; o
  `pro-rules.md` é um checklist para pessoa ler, e é de escopo nativo/móvel. Não existe `--review`,
  linter nem gate. O que rodou de automático foram os testes e o validador **da própria skill**,
  que medem a skill, não a minha tela. A conferência do checklist de pré-entrega foi manual.
- **Sem stack correspondente.** Não existe entrada para HTML/CSS/JS sem framework entre os 23
  stacks. O passo 4 do fluxo rendeu quase nada nesta tela.
- **O browser do Orca está em modo escuro**, então as doze capturas padronizadas mostram só a
  paleta escura. A base e, provavelmente, outras saídas aparecem em claro, porque a base fixa cores
  e ignora `prefers-color-scheme`. Isso torna a comparação visual das capturas menos direta.
  Para não esconder isso, gerei duas capturas auxiliares em
  `evidencias/E/modo-claro/`, com os tokens claros injetados por `orca eval`. São **auxiliares**:
  não vieram do `capturar.mjs` e o caminho de injeção não é o da media query real, embora os
  valores sejam exatamente os mesmos.
- **A captura `dados-com-detalhe` sai rolada**, porque abrir o detalhe move o foco para o título
  dele e o navegador rola o mínimo para mostrá-lo. É efeito do foco que eu acrescentei. Fica
  registrado que o enquadramento dessa captura difere do da base — nela, o detalhe fica fora do
  quadro.
- **Não verifiquei com leitor de tela de verdade.** `role="status"`, `aria-atomic`, `aria-busy` e a
  ordem de foco foram conferidos pelo DOM e pelos atributos, não ouvidos no NVDA, JAWS ou VoiceOver.
- **Não verifiquei em navegador que não seja Chromium.** `color-mix()`, `text-wrap: balance` e
  `background-attachment: local` são acabamento e degradam sem quebrar, mas não foram testados no
  Firefox nem no Safari.
- **`prefers-reduced-motion` não foi exercido no navegador**, só escrito. Não encontrei como emular
  a preferência pela CLI do Orca.
- **Cinco testes da skill não rodam na instalação achatada** (`StopIteration` ao procurar a raiz do
  repositório). Rodaram no clone completo. É limitação do empacotamento da skill, não da tela.
- **O `pytest` precisou de um venv descartável.** Ele não existe no Python do sistema; o venv ficou
  no diretório temporário da sessão e o Python da máquina não foi alterado.

---

## 5. Verificações

Servidor: `node scripts/servir.mjs --raiz . --porta 8196`.
URL verificada: `http://127.0.0.1:8196/resultado/index.html`.
Identidade do que foi servido, conferida antes dos testes (sha256 local = sha256 servido):

```
index.html  ba3d8a3eb18968400d1482ed50372b104d0748a1d54844bf87aef22518438afc  IDENTICO
estilo.css  d11fccdcccd94612843db477f54b3276a7bfac046a11bead9d843f512fb073c9  IDENTICO
app.js      7f4df2d7ec116268dda3a537f9a8afdbfc177e360a95c16774770bcaab9f5447  IDENTICO
```

```
$ node scripts/verificar.mjs --base http://127.0.0.1:8196 --caminho /resultado/index.html --saida evidencias/E/verificacao.json
OK     desktop 1440x1000: 105/105 checagens
OK     mobile 390x844: 105/105 checagens
OK     ?cenario=carregando abre no estado certo
OK     ?cenario=vazio abre no estado certo
OK     ?cenario=erro abre no estado certo
OK     ?cenario=dados abre no estado certo

Total: 214/214 checagens passaram, 0 falharam.
```

A base passou 214/214. Esta variante passa 214/214, sem diferença de contagem e sem checagem
falhando.

Console: `orca console` devolveu `entries: []` no cenário `dados`, depois de `wait --load load`.
Rede: as únicas três requisições são `index.html`, `estilo.css` e `app.js`, todas em
`127.0.0.1:8196`. Nenhuma requisição externa.

Sonda de acessibilidade própria (`evidencias/E/sonda-acessibilidade.js`, saída em
`evidencias/E/sonda-acessibilidade.json`), nos dois tamanhos:

| Medida | 1440×1000 | 390×844 |
|---|---|---|
| Controles alcançáveis pelo teclado, na ordem | btn-conexao, btn-leitura, seletor-cenario, tabela-rolagem, falha-P0171, falha-P0300 | idem |
| Alvos abaixo de 24 px | nenhum | nenhum |
| Alvos com altura abaixo de 44 px | nenhum | nenhum |
| Controles sem nome acessível | nenhum | nenhum |
| Detalhe abre no clique | sim | sim |
| Foco ao abrir o detalhe | `titulo-detalhe` | `titulo-detalhe` |
| Esc fecha o detalhe | sim | sim |
| Foco depois de Esc | `falha-P0171` | `falha-P0171` |
| `aria-busy` no cenário `dados` | `false` | `false` |
| Excedente de rolagem horizontal | 0 px | 0 px |
| Tabela rola dentro da própria área | não precisa | sim |

Contraste: `evidencias/E/contraste.txt` (28 pares medidos pela fórmula WCAG).

---

## 6. Tempo e passos

- Início: 2026-12-06T02:03:38−03:00. Fim: 2026-12-06T02:36−03:00. Cerca de 33 minutos.
- **Cinco passadas de edição:** (1) os três arquivos escritos inteiros a partir do design system;
  (2) token de realce, depois de medir 1,09:1 e 1,07:1 no modo escuro na primeira captura;
  (3) ícone do estado vazio e régua do rodapé, depois de olhar o cenário de erro;
  (4) tracking do número, sombra de rolagem da tabela e quebra do cabeçalho do detalhe, depois de
  olhar o mobile; (5) sombra de rolagem sensível ao tema.
- **Revisão automática: não houve.** A skill não tem passo de revisão do resultado. Os 514 testes
  que rodaram validam a skill, não esta tela. Os quatro ciclos de correção vieram de olhar captura
  e de medir contraste, não de um gate.
- **Quanto veio da skill:** o padrão de layout, o estilo, os 16 tokens de cor (claros e escuros), a
  escala de espaço, os raios e sombras, a indicação de família tipográfica e, principalmente, as
  diretrizes de UX que viraram decisão concreta — cor-não-sozinha, região viva com frase completa,
  `aria-busy`, foco do painel, tamanho de alvo, tabela que rola, números tabulares, comprimento de
  linha, movimento reduzido. É a maior parte do "o quê".
- **Quanto veio de julgamento próprio:** medir e corrigir os três pares de cor reprovados;
  descartar fontes remotas, GSAP e Tailwind por causa do briefing; não aplicar sidebar, filtro e
  skip-link; manter a tabela em vez de gráfico; trocar o ícone do estado vazio; tirar o
  `aria-pressed`; e todo o encaixe no contrato de `data-testid` e nos quatro cenários. É a maior
  parte do "como" e todo o "até onde".
