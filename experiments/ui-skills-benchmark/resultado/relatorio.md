# Relatório do ensaio — tratamento: controle (sem skill)

Rótulo cego: **G** (atribuído pelo coordenador; manifesto em `manifesto/G.json`).

Tela de diagnóstico do OBD Livre, pasta `resultado/`, a partir de `base/` no commit congelado
`02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd`.

---

## 1. Ferramenta usada

**Nenhuma.** Este é o ensaio de controle.

| Item | Valor |
|---|---|
| Tipo de tratamento | controle |
| Skill | `null` — nenhuma skill de design/UI instalada, lida, executada ou consultada |
| Repositório / SHA / `SKILL.md` | `null` |
| Instalada em | `null` (nada foi instalado; `.claude/skills/` deste workspace continua inexistente) |
| Executada | `false` |
| Scripts da ferramenta | nenhum — não há ferramenta |
| Hooks ativados | nenhum |

Não li `FONTES.md`, `fontes/`, `COMPARACAO-CEGA.md`, `comparacao-cega/`, manifestos de outros
ensaios nem pastas de outras variantes. O trabalho usou apenas o `BRIEFING.md`, a `base/`, as
seções 4 e 5 do `PROTOCOLO.md`, o `MANIFESTO.md` com o esquema, e as instruções obrigatórias do
ambiente e do projeto.

**Ferramentas do ambiente que foram de fato executadas** (não são skills de design):

| Comando | Resultado | Saída |
|---|---|---|
| `node scripts/servir.mjs --raiz . --porta 8192` | ok | servidor estático local |
| `node scripts/verificar.mjs --base http://127.0.0.1:8192 --caminho /resultado/index.html --saida evidencias/resultado/verificacao.json` | ok | 214/214 |
| `node scripts/capturar.mjs --base http://127.0.0.1:8192 --variante resultado --caminho /resultado/index.html` | ok | 12 capturas |
| `orca skills get orca-cli` + `--reference browser` | ok | referência do navegador do Orca, carregada antes de dirigir o browser, conforme a ferramenta que o projeto indica nos próprios scripts (`scripts/orca.mjs`) |
| `evidencias/resultado/medicao.mjs` | ok | medições de contraste, foco e layout na página real |

Nenhum script comum do experimento foi alterado. `base/`, `BRIEFING.md`, `PROTOCOLO.md` e o
aplicativo OBD Livre fora de `experiments/` continuam intocados (`git status` só mostra
`resultado/` e `evidencias/resultado/` como novos).

### Falha de ambiente registrada

1. **Porta 8181 ocupada.** O `servir.mjs` padrão não subiu: `EADDRINUSE 127.0.0.1:8181`. A porta
   já estava servindo a raiz de **outro** workspace — `curl http://127.0.0.1:8181/resultado/index.html`
   devolveu um arquivo com md5 `dcf40dcb…`, diferente do meu `2c028db7…`. Troquei para a porta
   8192, confirmei que o md5 servido bate com o meu arquivo e passei `--base http://127.0.0.1:8192`
   ao verificador e ao capturador. Sem isso, o ensaio teria medido a tela de outra variante.
2. **Conversão de caminhos do Git Bash.** Rodar `node scripts/verificar.mjs … --caminho /resultado/index.html`
   pelo shell POSIX corrompeu os argumentos (o MSYS reescreveu `/resultado/…` como
   `C:/Program Files/Git/resultado/…` e `http://` como `http//`), e o Orca abriu
   `https://http//127.0.0.1:8192C:/Program%20Files/Git/resultado/index.html`, falhando com
   `browser_navigation_failed: ERR_NAME_NOT_RESOLVED`. Fechei a aba inútil e passei a rodar os
   scripts pelo PowerShell, onde os argumentos chegam íntegros.

---

## 2. O que mudou

A cópia inicial de `base/` para `resultado/` era idêntica (`diff -r base resultado` sem saída).
A partir daí, mudaram apenas `index.html` e `estilo.css`. **`app.js` não foi tocado: é
byte-idêntico ao da base.** Nenhum arquivo novo foi criado dentro de `resultado/` além do
`relatorio.md`.

### Hierarquia e estrutura

- A tela virou quatro blocos com título próprio e moldura: **Conexão**, **Leitura do motor**,
  **Falhas registradas** e **Cenário de demonstração**. A ordem segue o que o dono do carro
  precisa primeiro (ligar o adaptador → ver os valores → ver as falhas) e deixa o instrumento do
  experimento por último.
- Em telas de 1000 px ou mais, "Leitura do motor" e "Falhas registradas" ficam lado a lado
  (`grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr)`); "Conexão" e "Cenário" ocupam a
  largura toda. Abaixo de 1000 px tudo empilha numa coluna.
- O bloco Conexão passou a abrir pelas duas informações que mudam — situação da conexão e
  situação da leitura — com os dois botões de ação na mesma linha, e deixou veículo e adaptador
  como ficha secundária abaixo de um filete.
- O seletor de cenário, que é instrumento do experimento e não do produto, foi movido para o fim
  da página e recebeu moldura tracejada e título menor, para não disputar atenção com os dados.
  Continua sendo um `<select>` com os mesmos quatro valores.

### Tipografia

- Pilha de fontes do sistema (`system-ui, -apple-system, "Segoe UI", Roboto, …`), sem nenhuma
  fonte de rede nem arquivo de fonte local.
- Escala explícita: h1 30 px em desktop e 26 px em mobile (era 24 px fixo), título de bloco
  18 px, corpo 16 px, apoio 15 px, rótulos e metadados 12–13 px.
- Os quatro valores da leitura viraram números de 32 px com peso 650 e `font-variant-numeric:
  tabular-nums`, com a unidade ao lado em 14 px. A tabela do histórico também usa algarismos
  tabulares, então as colunas de números alinham na vertical.
- Rótulos de metadado (VEÍCULO, ADAPTADOR, SITUAÇÃO DA CONEXÃO, cabeçalhos da tabela) em
  caixa-alta curta de 12 px com `letter-spacing`, separados do valor por peso e tamanho, não por
  cor forte.
- `text-wrap: balance` nos títulos e `text-wrap: pretty` nos textos longos, para evitar linha
  órfã de uma palavra.

### Espaçamento

- Escala de espaço em variáveis de 4 px (`--e-1` a `--e-6`); todos os espaçamentos saem dela.
  Antes havia valores soltos de 6, 8, 12, 16 e 24 px misturados.
- Respiro do painel passa de 16 px (abaixo de 560 px) para 24 px nas telas maiores; a margem do
  corpo acompanha.
- Separadores: filete sob o título de cada painel, filete entre o estado da conexão e a ficha do
  veículo, filete entre os valores e o histórico. Nenhum bloco encosta no outro sem motivo.

### Legibilidade dos dados

- Os quatro valores viraram cartões (2×2 em celular, 4 colunas entre 420 e 999 px, 2×2 na coluna
  estreita do desktop), com o rótulo completo acima do número. Nenhum rótulo foi abreviado.
- O histórico continua sendo uma `<table>` com `<caption>`, `<th scope="col">` e `<th scope="row">`.
  Ganhou cabeçalho com fundo próprio, zebrado discreto, coluna da hora fixa (`position: sticky`)
  ao rolar na horizontal e unidade destacada do nome da grandeza no cabeçalho.
- A legenda "Seis amostras tomadas de cinco em cinco segundos" saiu da `<caption>` visual e virou
  um parágrafo sob o título (a `<caption>` continua no DOM, acessível a leitor de tela, com o
  mesmo conteúdo). Em telas abaixo de 560 px aparece também a dica "Arraste a tabela para o lado
  para ver todas as colunas."
- Cada falha virou um cartão acionável com o código em etiqueta monoespaçada, a situação em
  pílula e o título em linha própria, com uma seta à direita indicando que abre detalhe.
- O detalhe da falha ganhou cabeçalho com filete, identificação (código + título) destacada,
  descrição em texto corrido e os cinco campos em ficha de duas colunas. O aviso de que o
  protótipo não indica causa nem reparo ficou em caixa própria, logo antes do botão de fechar.

### Estados

- **Carregando**: a mensagem vem primeiro e abaixo dela há três barras de esqueleto com brilho,
  marcadas `aria-hidden`. A mesma forma, com duas barras, no bloco de falhas.
- **Vazio**: caixa de borda tracejada com ícone neutro e a mesma frase da base.
- **Erro**: caixa vermelha (`#8a3324` sobre `#fdf3f1`) com ícone de alerta, a mensagem e o botão
  "Tentar de novo" em vermelho preenchido, dentro da própria caixa — antes o botão ficava solto
  num parágrafo abaixo. O `role="alert"` foi mantido.
- Um ponto de farol ao lado de cada situação espelha o estado real lido dos atributos
  `data-conexao`, `data-leitura` e `data-cenario` que o `app.js` já escrevia: verde conectado,
  cinza desconectado, azul pulsando enquanto lê, vermelho no erro. É só CSS; nenhuma lógica nova.

### Acessibilidade

- Anel de foco de 3 px declarado, com deslocamento de 2 px. No botão preenchido o anel muda para
  a tinta escura (`#10151c`), porque azul sobre azul não separaria. Medido na página:
  `outline-width: 2.4px`, `outline-color: rgb(16, 21, 28)` no botão focado (o navegador do Orca
  reporta larguras de contorno com fator 0,8 neste ambiente).
- Link "Pular para a leitura do motor" no topo, escondido até receber foco; a seção de leitura
  recebeu `tabindex="-1"` para que o salto realmente mova o foco.
- O título do detalhe da falha recebeu `tabindex="-1"`: o `app.js` já chamava `.focus()` nele,
  mas na base um `<h3>` não é focável, então o foco não saía do lugar. Agora o foco acompanha a
  abertura do detalhe.
- A área que rola do histórico virou `role="region"` com `tabindex="0"` e
  `aria-label="Tabela do histórico desta leitura, rola na horizontal"`, então quem navega por
  teclado consegue rolá-la.
- Todos os ícones são SVG inline com `aria-hidden="true"` e `focusable="false"`; nenhum deles
  carrega informação que não esteja em texto.
- `@media (prefers-reduced-motion: reduce)` zera animações e transições e troca o brilho do
  esqueleto por uma cor chapada.
- Alvos de toque: botões e `<select>` com `min-height: 44px`.

### Responsividade

- Uma coluna até 999 px, duas acima disso. Cartões de valor 2×2 em celular.
- A página não rola na horizontal em 390 px (medido: `scrollWidth` 390 = `clientWidth` 390).
  Só a tabela do histórico rola dentro de si mesma (medido: `historicoRolaDentro: true` em 390 px,
  `false` em 1440 px).

### Acabamento

- Paleta em variáveis, com um azul de ação (`#0b57d0`), um vermelho de alerta (`#8a3324`), um
  verde só para o farol de conexão e três níveis de tinta.
- Cantos de 8–14 px, sombra de um nível só nos painéis e nos botões, estados `:hover` e
  `:active` em todos os controles.
- Nenhuma imagem, fonte, script ou folha de estilo externa. Em todos os carregamentos observados
  a página fez exatamente três requisições, todas locais: `index.html`, `estilo.css` e `app.js`.

---

## 3. O que não mudou e por quê

- **`app.js`**: byte-idêntico ao da base. Todo o visual novo saiu de CSS lendo os atributos
  `data-*` que o próprio `app.js` já escrevia no `#app`. Mexer no comportamento não era o pedido
  e só adicionaria risco.
- **Todo o conteúdo factual**: veículo, motor, adaptador, os quatro valores, as seis linhas do
  histórico com os quatro números de cada uma, os dois códigos de falha com título e situação, os
  cinco campos do detalhe e os dois avisos fixos. Nenhum valor mudou e nenhum texto foi reescrito
  com outro significado. As únicas frases novas na tela são de interface, não de dado: a dica
  "Arraste a tabela para o lado para ver todas as colunas." e o link "Pular para a leitura do
  motor".
- **Os `data-testid`**: os 31 do contrato continuam no elemento que exerce aquele papel, e
  `historico-linha` continua marcando as seis linhas.
- **O aviso de demonstração**: continua visível em todos os cenários, no topo, e continua dizendo
  que os dados são de demonstração e que nenhum veículo está conectado.
- **O `<select>` do cenário**: continua `<select>` com `carregando`, `dados`, `vazio` e `erro`, e
  `?cenario=` continua abrindo a tela no cenário pedido.
- **Nada de interpretação**: não há nota, escala de gravidade, índice de saúde, causa provável,
  recomendação de reparo, peça, oficina, prazo, preço, métrica comercial, selo ou depoimento. O
  ícone do estado "nenhuma falha registrada" começou como um ✓ e foi trocado por um ícone neutro
  de documento justamente porque o ✓ lia como um veredito de "está tudo bem" — que seria um
  diagnóstico que o protótipo não pode dar.
- **Modo escuro**: não foi implementado. A base é só clara, e introduzir tema escuro mudaria as
  capturas conforme a preferência do sistema de quem roda, o que atrapalharia a comparação. Está
  nas limitações.
- **Gráfico no lugar da tabela**: o briefing permite, mas a tabela mantém os seis instantes e os
  quatro números de cada um legíveis como texto, o que um gráfico de seis pontos quase planos não
  faria melhor.

---

## 4. Limitações

1. **Tabela em celular.** Em 390 px as colunas de temperatura e tensão só aparecem rolando a
   tabela para o lado. Isso é igual ao comportamento da base (que já usava `overflow-x: auto`),
   mas continua sendo uma limitação real: para caber as cinco colunas sem rolagem seria preciso
   baixar o cabeçalho para ~10 px, o que pioraria a legibilidade. Escolhi rolagem com coluna de
   hora fixa e dica escrita. Não resolvido, classificado como escolha de projeto.
2. **Anel de foco medido abaixo do declarado.** O CSS declara 3 px; a página reporta
   `outline-width: 2.4px` e `outline-offset: 1.6px` no navegador do Orca sob emulação de
   viewport (fator 0,8 consistente em todos os valores de contorno). Não investiguei a causa no
   motor do navegador. Visualmente o anel aparece nítido na captura
   `evidencias/resultado/extra-desktop-foco-teclado.png`.
3. **`prefers-reduced-motion` não foi verificado sob emulação.** A regra existe no CSS e foi
   conferida por leitura, mas não consegui emular a preferência no navegador do Orca para ver a
   tela com ela ligada.
4. **O link "pular para" tem 39 px de altura**, abaixo da recomendação de 44 px. Ele fica fora da
   tela até receber foco e nunca é alvo de toque, então não mexi. Todos os outros controles
   alcançáveis estão em 44 px ou mais.
5. **Contraste não foi medido em todos os pares.** Medi 18 combinações de texto e fundo na página
   real (`evidencias/resultado/medicoes.json`); a menor é 5,86:1. Não medi contraste de bordas,
   ícones nem do anel de foco contra fundos adjacentes (WCAG 1.4.11).
6. **Nenhum leitor de tela real foi usado.** A semântica foi conferida por marcação e pelo
   verificador, não ouvindo NVDA ou VoiceOver.
7. **Um só navegador.** Tudo foi verificado no navegador embutido do Orca. Não testei Firefox nem
   Safari; `text-wrap: pretty`, `text-wrap: balance` e `font-weight: 650` degradam sem quebrar,
   mas não vi isso acontecer.
8. **Sem ferramenta, sem checklist externo.** Sendo o controle, não houve lista de verificação de
   nenhuma skill: o que foi olhado foi o que eu decidi olhar, e o que não me ocorreu não aparece
   aqui como pendência conhecida.

---

## 5. Verificações

Saída de `node scripts/verificar.mjs --base http://127.0.0.1:8192 --caminho /resultado/index.html --saida evidencias/resultado/verificacao.json`,
colada:

```
OK     desktop 1440x1000: 105/105 checagens
OK     mobile 390x844: 105/105 checagens
OK     ?cenario=carregando abre no estado certo
OK     ?cenario=vazio abre no estado certo
OK     ?cenario=erro abre no estado certo
OK     ?cenario=dados abre no estado certo

Total: 214/214 checagens passaram, 0 falharam.
Relatório salvo em C:\Users\victo\orca\workspaces\obd-livre\ensaio-ui-controle\experiments\ui-skills-benchmark\evidencias\resultado\verificacao.json
```

214 de 214, zero falhas — a mesma contagem que a base registrou em
`evidencias/base/verificacao.json` (214 total, 214 passaram, 0 falharam). Nenhuma diferença de
contagem entre a base e este resultado.

Console: `orca console` devolveu lista vazia em todos os carregamentos observados, nos quatro
cenários e nos dois tamanhos.

Rede: `orca network` listou exatamente três requisições por carregamento —
`/resultado/index.html`, `/resultado/estilo.css` e `/resultado/app.js`. Zero requisições externas.

Medições na página real (`evidencias/resultado/medicoes.json`), nos dois tamanhos:

| Medida | 1440×1000 | 390×844 |
|---|---|---|
| `scrollWidth` × `clientWidth` | 1440 × 1440 | 390 × 390 |
| Rolagem horizontal da página | não | não |
| Histórico rola dentro de si | não | sim |
| Controles alcançáveis pelo teclado | 7 | 7 |
| Controles sem nome acessível | 0 | 0 |
| Controles com lado menor que 44 px | 1 (o link "pular para", 39 px) | 1 (o mesmo) |

Contraste medido (cor computada contra o fundo efetivo), em ordem crescente:

| Razão | Tamanho | Elemento |
|---|---|---|
| 5,86:1 | 14 px | unidade do valor (rpm, km/h, °C, V) |
| 5,86:1 | 12 px | rótulo da situação (SITUAÇÃO DA CONEXÃO) |
| 7,26:1 | 12 px | cabeçalho da tabela do histórico |
| 7,59:1 | 13 px | nota do cenário e rodapé |
| 8,22:1 | 13–15 px | rótulo do valor, célula da tabela, título da falha, pílulas de situação |
| 9,11:1 | 14–15 px | aviso de demonstração e código da falha |
| 16,92:1 | 16–30 px | corpo e h1 |
| 18,32:1 | 15–32 px | número do valor, hora da tabela, valor da situação |

Para comparação, os valores declarados na base: texto principal `#111111` sobre `#ffffff`
(18,88:1), textos de apoio `#444444` sobre `#ffffff` (9,74:1), botão desabilitado `#666666` sobre
`#f2f2f2` (5,13:1). **A base já estava acessível nesse quesito**: este ensaio não corrigiu um
problema de contraste, apenas manteve todo texto acima de 5,8:1 enquanto reorganizava a
hierarquia. O texto de apoio pequeno ficou em 7,59:1, abaixo dos 9,74:1 da base, em troca de uma
separação de níveis mais clara.

---

## 6. Tempo e passos

- **Início**: 2026-12-06T04:34:32Z. **Fim**: 2026-12-06T04:59:26Z.
- **Passadas de edição**: 4.
  1. Reescrita completa de `index.html` e `estilo.css` a partir da cópia idêntica.
  2. Depois da primeira revisão por captura: seta do cartão de falha centralizada nas duas
     linhas; anel de foco do título do detalhe deixou de ser uma caixa da largura toda.
  3. Depois da revisão dos quatro cenários: mensagem antes do esqueleto no estado de carregando;
     ícone de ✓ trocado por ícone neutro no "nenhuma falha registrada".
  4. Depois das medições na página: anel de foco de 2 px para 3 px e escuro no botão preenchido;
     `<select>` de 42 px para 44 px; textos corridos pequenos de 5,41:1 para 7,59:1.
- **Revisão automática**: não houve. Nenhuma skill revisou o resultado, porque nenhuma skill foi
  usada. A revisão foi manual: sete capturas de inspeção nos dois tamanhos e um script de medição
  que eu mesmo escrevi.
- **Quanto veio da ferramenta**: zero, por definição do ensaio. Todo o julgamento de hierarquia,
  tipografia, espaçamento, cor e acessibilidade é meu, apoiado no `BRIEFING.md`, no verificador
  comum e nas medições feitas na própria página.
- **Ciclos de verificação**: 3 execuções completas de `verificar.mjs` (todas 214/214) e 2
  execuções de `capturar.mjs`; valem as últimas.

---

## 7. Distinção entre observação e julgamento

**Observações** (medidas, no arquivo `evidencias/resultado/medicoes.json`): 214/214 checagens
passaram nos dois tamanhos; `scrollWidth` igual a `clientWidth` em 390 px e em 1440 px; 7
controles alcançáveis pelo teclado, nenhum sem nome acessível; menor contraste de texto 5,86:1;
três requisições por carregamento, todas locais; console vazio.

**Julgamentos** (opinião minha, escrita como opinião): acho que a tela ficou mais fácil de
percorrer porque a situação da conexão e os quatro valores agora têm peso visual maior que o
instrumento de cenário, que na base dividia a página em pé de igualdade com os dados; acho que os
números em 32 px com algarismos tabulares são o ganho mais direto para quem só quer saber se está
tudo normal; e acho que o maior risco do que fiz é a tabela que rola em celular, porque exige uma
ação a mais para ver duas das cinco colunas. Não atribuo nota a este resultado e não o comparo com
nenhum outro.

---

## 8. Correção das capturas (após a coleta final)

A coleta final conferiu os cabeçalhos PNG e encontrou capturas fora da dimensão combinada. Esta
seção registra só essa correção. **A implementação não foi tocada**: `index.html`, `estilo.css` e
`app.js` continuam byte-idênticos aos do commit `d76120c8c40703444df6d2671938e027a7478ff2`,
conferidos por SHA-256 contra os objetos do próprio commit. A suíte funcional não foi repetida,
porque as verificações não dependem da dimensão do arquivo de imagem e já tinham passado.

### O que estava errado

A conferência lida do IHDR de cada arquivo mostrou que **nove das doze** capturas padronizadas
estavam fora da dimensão — mais do que os dois casos apontados na coleta:

| Arquivo | Antes | Agora |
|---|---|---|
| `desktop-1440x1000-carregando.png` | 1440×1000 | 1440×1000 |
| `desktop-1440x1000-dados.png` | **1425×1000** | 1440×1000 |
| `desktop-1440x1000-vazio.png` | 1440×1000 | 1440×1000 |
| `desktop-1440x1000-erro.png` | 1440×1000 | 1440×1000 |
| `desktop-1440x1000-dados-com-detalhe.png` | **1425×1000** | 1440×1000 |
| `desktop-1440x1000-pagina-inteira.png` | **1779×1664** | **1440×1339** |
| `mobile-390x844-carregando.png` | **390×843** | 390×844 |
| `mobile-390x844-dados.png` | **390×843** | 390×844 |
| `mobile-390x844-vazio.png` | **390×843** | 390×844 |
| `mobile-390x844-erro.png` | **390×843** | 390×844 |
| `mobile-390x844-dados-com-detalhe.png` | **390×843** | 390×844 |
| `mobile-390x844-pagina-inteira.png` | **488×2393** | **390×1923** |

### Causa, medida no próprio navegador

1. **Barra de rolagem clássica do Windows.** Nos cenários em que a página é mais alta que o
   viewport, `window.innerWidth` continua 1440 mas `document.documentElement.clientWidth` cai
   para 1425, porque a barra ocupa 15 px. O `full-screenshot` captura a largura do conteúdo, não
   a do viewport, então a página inteira saía 1425 px de largura — ou na largura real do painel
   do navegador quando o viewport forçado não estava em vigor (1779 px no desktop, 488 px no
   mobile). Medições em `evidencias/resultado/diagnostico-captura.json`.
2. **Viewport forçado perdido entre a navegação e a captura.** Cada `goto` zera o tamanho
   forçado; quando a reaplicação não chega a valer antes do disparo, a captura sai no tamanho do
   painel. Foi o que produziu também o 390×843 do mobile.

### Como foi corrigido

`evidencias/resultado/recapturar.mjs`, servindo o mesmo resultado do commit `d76120c`:

1. O viewport é reaplicado pelo mecanismo real do navegador (`orca viewport --width --height
   --scale [--mobile]`) imediatamente antes de cada disparo.
2. Cada PNG tem largura e altura lidas do cabeçalho IHDR logo depois de salvo; se não bater, a
   captura é refeita (até 4 tentativas). Todas bateram na primeira.
3. Para a página inteira, o viewport recebe a largura do ensaio e altura igual à altura natural
   do documento, estabilizada por iteração até `scrollHeight` parar de mudar. Sem barra de
   rolagem, `clientWidth` volta a ser a largura cheia do ensaio. O CSS desta variante não usa
   nenhuma unidade de altura de viewport (`vh`, `svh`, `dvh`, `lvh`, `vmin`, `vmax`) nem media
   query de altura — só `min-width`/`max-width` —, então esticar o viewport na vertical não muda
   o layout, apenas evita o corte.

**Nenhuma imagem foi esticada, recortada, redimensionada ou retocada**, e os arquivos antigos não
foram alterados: estão preservados, byte a byte, em
`evidencias/resultado/capturas-invalidas-2026-12-06/`, com `LEIA-ME.md` explicando por que saíram
do conjunto principal.

### Conferência

```
OK     desktop-1440x1000-carregando.png           1440x1000  esperado 1440x1000
OK     desktop-1440x1000-dados-com-detalhe.png    1440x1000  esperado 1440x1000
OK     desktop-1440x1000-dados.png                1440x1000  esperado 1440x1000
OK     desktop-1440x1000-erro.png                 1440x1000  esperado 1440x1000
OK     desktop-1440x1000-pagina-inteira.png       1440x1339  esperado 1440xnatural
OK     desktop-1440x1000-vazio.png                1440x1000  esperado 1440x1000
-      extra-desktop-foco-teclado.png             1440x1000  (fora do conjunto padronizado)
OK     mobile-390x844-carregando.png              390x844  esperado 390x844
OK     mobile-390x844-dados-com-detalhe.png       390x844  esperado 390x844
OK     mobile-390x844-dados.png                   390x844  esperado 390x844
OK     mobile-390x844-erro.png                    390x844  esperado 390x844
OK     mobile-390x844-pagina-inteira.png          390x1923  esperado 390xnatural
OK     mobile-390x844-vazio.png                   390x844  esperado 390x844

12 imagens do conjunto padronizado conferidas, 0 fora da dimensão.
```

Identidade do que foi servido, conferida antes de capturar (servidor próprio na porta 8201,
PID 49160, dono do socket confirmado por `Get-NetTCPConnection`):

| Arquivo | SHA-256 por HTTP | SHA-256 em disco | No commit `d76120c` |
|---|---|---|---|
| `index.html` | `b20128c8fca05b7a…` | `b20128c8fca05b7a…` | `b20128c8fca05b7a…` |
| `estilo.css` | `046feea8853cf6a1…` | `046feea8853cf6a1…` | `046feea8853cf6a1…` |
| `app.js` | `f9fef945b787f917…` | `f9fef945b787f917…` | `f9fef945b787f917…` |

### Observação de variação do ambiente

No diagnóstico de hoje, o cenário `dados` em 1440 px reporta `clientWidth` 1425 (barra de rolagem
clássica presente); nas medições da primeira execução, guardadas em
`evidencias/resultado/medicoes.json`, o mesmo cenário reportou 1440. A checagem de layout do
verificador compara `scrollWidth` com `clientWidth`, e as duas encolhem juntas, então o resultado
funcional é o mesmo nos dois estados — por isso a suíte não foi repetida. Registro a variação
como fato observado, sem alterar nenhum número já medido.

### Arquivos novos desta correção

- `evidencias/resultado/recapturar.mjs` — recaptura com verificação de cabeçalho.
- `evidencias/resultado/conferir-dimensoes.mjs` — conferidor independente, lê o IHDR do arquivo.
- `evidencias/resultado/diagnostico-captura.mjs` e `diagnostico-captura.json` — medição do
  mecanismo de viewport que explica a causa.
- `evidencias/resultado/captura-verificacao.json` — o que cada captura produziu, com tentativas.
- `evidencias/resultado/dimensoes-conferidas.json` — conferência do conjunto válido.
- `evidencias/resultado/dimensoes-capturas-invalidas.json` — conferência do conjunto descartado.
- `evidencias/resultado/capturas-invalidas-2026-12-06/` — as doze imagens antigas e o `LEIA-ME.md`.

Nenhum desses arquivos é da suíte comum: `scripts/capturar.mjs`, `scripts/verificar.mjs`,
`scripts/verificacoes.js`, `scripts/servir.mjs`, `scripts/orca.mjs`, `base/`, `BRIEFING.md` e
`PROTOCOLO.md` continuam intocados.
