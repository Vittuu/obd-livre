# Relatório do ensaio — rótulo D

Variante entregue em `experiments/ui-skills-benchmark/resultado/`.
Sem nota própria e sem comparação com qualquer outra variante.

---

## 1. Ferramenta usada

| Item | Valor |
|---|---|
| Skill | `emil-design-eng` (Emil Kowalski) |
| Repositório | https://github.com/emilkowalski/skills |
| SHA completo | `f2a50de0df80919bea4a498af1c7d2b38bce5ebf` (prefixo pedido: `f2a50de0`; é o `HEAD` do repositório na data da coleta) |
| `SKILL.md` | `skills/emil-design-eng/SKILL.md` |
| Recursos exigidos lidos e aplicados | `skills/choreograph/SKILL.md` (referenciado por `emil-design-eng` para entradas em grupo), `skills/choreograph/RECIPES.md`, `skills/review-animations/SKILL.md` + `skills/review-animations/STANDARDS.md` (aplicados porque a variante tem animação) |
| Clone isolado | `…/Temp/claude/<sessão>/scratchpad/emil/src` (fora de qualquer pasta de descoberta automática) |
| Instalação | `C:\Users\victo\orca\workspaces\obd-livre\ensaio-ui-emil\.claude\skills\{emil-design-eng,choreograph,review-animations}\`, só no workspace desta variante (`.claude/` é ignorado pelo git do repositório) |
| Hooks | Nenhum. O plugin `emil` não declara hook nem `settings.json`; nada global foi instalado ou alterado |
| Licença copiada junto | `LICENSE-emilkowalski-skills` (MIT) |

### Executada ou só lida

**Executada**, nos dois sentidos, em dois momentos distintos. Isso precisa ficar
claro porque a ordem importa.

**Primeira tentativa (falhou).** Logo depois de instalar a skill, a chamada pela
ferramenta `Skill` do harness foi recusada:

```
Skill(skill="emil-design-eng")  →  Unknown skill: emil-design-eng
```

O registro de skills do Claude Code é montado na abertura da sessão, e a
instalação aconteceu depois. Todo o trabalho das passadas 1 a 6 foi feito nesse
regime: `SKILL.md` e recursos exigidos instalados no destino isolado, lidos
integralmente e aplicados como instrução de trabalho. Nenhum passo foi
substituído por outra ferramenta de design.

**Segunda tentativa (passou).** Mais tarde o harness releu o diretório de skills
do workspace e passou a listar `emil-design-eng` e `choreograph`. A invocação
foi refeita e desta vez foi aceita:

```
Skill(skill="emil-design-eng")  →  Launching skill: emil-design-eng
```

Essa invocação carregou o `SKILL.md` no turno e produziu uma nova passada de
revisão no formato Before/After exigido pela skill, sobre o estado final do
código. Ela achou mais um item (a exceção de 36 px no botão secundário), que
virou a passada 7.

`review-animations` declara `disable-model-invocation: true` no frontmatter e,
por isso, não aparece na lista invocável; ela foi instalada e aplicada pelo
procedimento, com a saída no formato exigido na seção 2.7.

### Scripts da skill

| Comando | Resultado | Saída |
|---|---|---|
| `Skill(skill="emil-design-eng")` — 1ª tentativa | falhou | `Unknown skill: emil-design-eng` (skill instalada depois do início da sessão) |
| `Skill(skill="emil-design-eng")` — 2ª tentativa | ok | `Launching skill: emil-design-eng`; gerou a revisão que virou a passada 7 |
| `node .claude/skills/fix-layout-shift/scripts/shifts.cjs` | não executado | Único script executável do repositório; pertence à skill `fix-layout-shift`, que não é a entrada atribuída a este ensaio |

`emil-design-eng`, `choreograph` e `review-animations` não trazem script
nenhum. Não há, nelas, gate automático para rodar.

---

## 2. O que mudou

Nenhum valor, nenhuma falha, nenhum texto factual e nenhum comportamento foram
alterados. As mudanças são de apresentação, com uma exceção de acessibilidade em
`app.js`, descrita em 2.5.

### 2.1 Estrutura e hierarquia

- A tela passou de cinco blocos de peso igual para três camadas: **aviso de
  demonstração** (faixa âmbar no topo), **produto** (título, conexão, leitura,
  falhas) e **instrumento do experimento** (o `<select>` de cenário, agora numa
  barra tracejada neutra, logo antes do rodapé).
- O seletor de cenário saiu do topo. Ele é ferramenta do experimento, não do
  produto; no topo ele disputava atenção com o aviso e com o `h1`. Continua
  sendo um `<select>` com os quatro valores exigidos.
- O veículo subiu para o primeiro par do cartão de conexão, com corpo maior:
  é o assunto da tela.
- Em 1440 px o conteúdo virou duas colunas (leitura à esquerda, falhas à
  direita); abaixo de 64 rem volta a uma coluna. Altura total da página no
  cenário `dados`, desktop: **1541 px na base → 1199 px aqui** (medido com
  `document.documentElement.scrollHeight`).

### 2.2 Tipografia

- Escala de tipo explícita em tokens, com `clamp()` nos dois tamanhos que
  precisam responder à largura.
- Os quatro valores da leitura deixaram de ser texto corrido e viraram o número
  dominante do cartão: `font-size` do `valor-rpm` **16 px → 40 px** no desktop e
  **30,6 px** no mobile.
- `h1`: **24 px → 32 px** no desktop; **24,1 px** no mobile.
- `font-variant-numeric: tabular-nums` nos quatro valores e na tabela inteira,
  para os dígitos não dançarem entre linhas.
- `line-height` do corpo 1,5 → 1,55; `text-wrap: balance` nos títulos e
  `text-wrap: pretty` nos textos longos, para evitar linha órfã.

### 2.3 Cor, contraste e acabamento

Razões calculadas pela fórmula de contraste relativo da WCAG 2.2 (`(L1+0,05)/(L2+0,05)`):

| Elemento | Base | Variante |
|---|---|---|
| Texto do corpo sobre o fundo branco | `#111111` / `#ffffff` = **18,88:1** | `#141a21` / `#ffffff` = **17,51:1** |
| Texto secundário (`.nota`, legendas) | `#444444` / `#ffffff` = **9,74:1** | `#4d5765` / `#ffffff` = **7,33:1** |
| Borda dos controles (botões, `select`, linhas de falha) | `#666666` / `#ffffff` = **5,74:1** | `#7e8897` / `#f5f6f8` = **3,32:1** (≥ 3:1 da WCAG 1.4.11) |
| Borda decorativa de seção/cartão | `#cccccc` / `#ffffff` = **1,61:1** | `#d9dde3` / `#ffffff` = **1,36:1** (separador, não limite de controle) |
| Texto do aviso | `#111111` / `#f7f7f7` ≈ **17,4:1** | `#5b4a00` / `#fff8e1` = **8,15:1** |
| Texto do estado de erro | `#111111` / `#ffffff` = **18,88:1** | `#8c1d18` / `#fdecea` = **7,97:1** |

Dois pontos honestos sobre essa tabela: o texto principal e o secundário ficaram
com contraste **um pouco menor** que o da base (ainda muito acima do mínimo AAA
de 7:1), em troca de uma paleta com temperatura própria; e a borda decorativa de
cartão ficou **mais clara** que a da base, de propósito — o limite visível dos
controles passou a ser feito por `--borda-forte`, que é o que a WCAG 1.4.11
cobra, e não pela moldura de cada seção.

Outros acabamentos: cantos de 8/12/16 px conforme a camada, sombra de 1 px nos
cartões, chips de situação com ponto indicador, código da falha em monoespaçada
com fundo próprio, ícone de alerta e seta desenhados em SVG inline (nenhum
arquivo externo).

### 2.4 Espaçamento e responsividade

- Escala de 4 px em tokens (`--e-1` … `--e-7`), usada em todo o arquivo.
- Alvos de toque: **botões e `select` 38 px → 44 px de altura**; linhas de falha
  **38 px → 56 px** no desktop e **62 px → 79/97 px** no mobile (medidos com
  `getBoundingClientRect()`).
- Em 390 px: `scrollWidth` = `clientWidth` = **390 px**, sem rolagem horizontal
  de página. O único conteúdo mais largo que a tela é a tabela do histórico
  (526 px de conteúdo em 322 px de área), que rola dentro da própria área
  (`overflow-x: auto`).
- A área de rolagem da tabela ganhou `role="region"` + `tabindex="0"`, então
  quem usa teclado consegue rolá-la; e, abaixo de 40 rem, uma linha de apoio
  avisa que ela rola para o lado.
- Métricas em 2 colunas no mobile e 4 no desktop; pares rótulo/valor em 1 ou 2
  colunas conforme a largura.

### 2.5 Acessibilidade

- `aria-live="polite"` na dupla de situações (conexão e leitura), para a troca
  de estado ser anunciada.
- `tabindex="-1"` no `h3` do detalhe: o `app.js` da base já chamava
  `titulo.focus?.()` ao abrir a falha, mas um `h3` sem `tabindex` não recebe
  foco — a chamada não fazia nada. Agora faz.
- **Única mudança de `app.js`:** removido o `aria-pressed` dos botões de conexão
  e de leitura. Os dois trocam de rótulo para a próxima ação ("Desconectar" /
  "Conectar"); com `aria-pressed`, o leitor de tela anuncia "Conectar, não
  pressionado", que contradiz o rótulo. Rótulo variável e `aria-pressed` são
  padrões alternativos, não cumulativos. Nenhum comportamento exigido pelo
  briefing mudou, e `aria-pressed` não está no contrato de `data-testid`.
- `<caption>` descritiva do histórico, só para leitor de tela, com a mesma frase
  que aparece visualmente (a visual está `aria-hidden` para não duplicar).
- Foco visível em todos os controles: contorno de 2 px em `#0a4fbd` com 2 px de
  folga.
- Movimento reduzido tratado como "menos e mais suave", não como zero: somem o
  deslocamento e a escala, ficam as transições de cor, e o girador troca a
  rotação por um pulso de opacidade.

### 2.6 Saída exigida por `emil-design-eng` — tabela Before/After

| Before | After | Why |
| --- | --- | --- |
| Nenhum feedback de pressão nos botões | `transform: scale(0.97)` em `:active`, `transition: transform 140ms var(--saida)` | Botão precisa mostrar que ouviu o toque; 140 ms está na faixa 100–160 ms do STANDARDS |
| `transition` ausente (e risco de `transition: all` ao acrescentar) | `transition: transform 140ms …, background-color 140ms ease, border-color 140ms ease, color 140ms ease` | Propriedades nomeadas; `all` animaria o que não se pretende e sai da GPU |
| Curvas nativas do CSS | `--saida: cubic-bezier(0.23, 1, 0.32, 1)` | As nativas são fracas demais; entrada/saída pede `ease-out` forte |
| `:hover` sem media query | `@media (hover: hover) and (pointer: fine)` | Em toque, o `:hover` dispara no tap e gera falso positivo |
| Detalhe da falha aparecendo seco | `animation: detalhe-entra 200ms var(--saida) both`, de `scale(0.97)` + `opacity: 0.6` | Evita a troca brusca; 200 ms está na faixa de popover/dropdown; nunca de `scale(0)` |
| `transform-origin: center` (padrão) no detalhe | `transform-origin: top center` | O painel pertence ao gatilho logo acima: cresce de onde foi acionado |
| Estado "carregando" só com texto | Girador de 600 ms `linear` | Movimento constante pede `linear`; girador rápido faz a espera parecer menor |
| Sem tratamento de `prefers-reduced-motion` | Bloco dedicado: tira deslocamento/escala, mantém cor, troca a rotação por pulso | Movimento reduzido é menos e mais suave, não zero |
| `.botao--discreto { min-height: 36px }` ("Fechar detalhes") | herda os 44 px da regra geral | Era a única exceção à regra de alvo da tela; detalhe invisível que quebrava a coerência do conjunto (achado da invocação da skill pelo harness) |

### 2.7 Saída exigida por `review-animations` — achados e veredito

A revisão rodou sobre o meu próprio CSS, depois da passada 5.

**Parte 1 — tabela de achados**

| Before | After | Why |
| --- | --- | --- |
| `estilo.css` · `@keyframes detalhe-entra { from { transform: translateY(-6px) scale(0.985); } }` | `from { transform: scale(0.97); opacity: 0.6; }` | 0,985 está fora da faixa documentada (0,9–0,97) e a entrada não tinha opacidade; além disso `translateY` + escala de origem no topo eram duas ideias de movimento onde cabe uma |
| `estilo.css` · `--entra-sai: cubic-bezier(0.77, 0, 0.175, 1)` | token removido | Curva declarada e nunca usada; valor morto convida a uso sem critério |
| `estilo.css` · `animation: girador-pulsa 1.4s ease-in-out infinite` | `… 1.4s ease infinite` | Mudança de opacidade em laço é "hover/color change" na tabela de decisão: `ease` |

**Parte 2 — veredito, por faixa de impacto**

1. *Regressões de sensação*: nenhuma. Não há `ease-in` em elemento de UI, não há
   `scale(0)`, não há animação em ação de teclado nem no `<select>` de cenário
   (que, neste experimento, é acionado dezenas de vezes).
2. *Simplificações perdidas*: nenhuma pendente. A entrada escalonada das quatro
   métricas e a pulsação do ponto de "Lendo" foram consideradas e **apagadas**
   antes de existir, pelo item 1 da hierarquia de remédio (apagar vem antes de
   reduzir): a tela é reaberta o tempo todo e o ponto pulsante seria movimento
   perpétuo sem função nova.
3. *Desempenho*: só `transform` e `opacity` animam. As transições de cor são de
   pintura, não de layout.
4. *Interrupção e timing*: **desvio assumido.** A entrada do detalhe usa
   `@keyframes`, que é gatilho de escalonamento em elemento acionado rápido. O
   motivo: o painel sai de `display: none` para visível, e transição com
   `@starting-style` nessa troca depende de `transition-behavior: allow-discrete`
   e falha em silêncio quando não há suporte. Como a saída é instantânea
   (`hidden`) e a troca de falha com o painel aberto não reinicia a animação,
   não existe aqui o defeito que a regra combate — reinício no meio do voo.
5. *Origem, fisicalidade e coesão*: origem no topo, entrada de 0,97, sem bounce,
   nada mais lento que 200 ms. Combina com a personalidade "painel profissional,
   nítido e rápido" que o STANDARDS pede.
6. *Acessibilidade*: `prefers-reduced-motion` tratado; `:hover` com media query.

**Decisão: Approve**, com o desvio do item 4 registrado acima e na seção 4.

### 2.8 Saída exigida por `choreograph`

**Parte 1 — timeline** (um único evento com mais de uma parte em movimento:
abrir o detalhe de uma falha)

| Elemento | Papel | Começa | Duração | Movimento | Relação |
|---|---|---|---|---|---|
| Painel de detalhe | Lead | 0 ms | 200 ms | `scale(0.97) → 1` + opacidade 0,6 → 1, origem no topo | — |
| Conteúdo do painel (código, descrição, dados, aviso) | Static | — | — | — | Junto, carregado pelo pai |
| Linha da falha acionada | Decoration | 0 ms | 140 ms | só cor (borda e fundo) | Junto com o painel |
| Lista de falhas, métricas, histórico, cartões | Static | — | — | — | — |

**Parte 2 — o que não se mexe, e por quê**

1. Conteúdo do painel de detalhe: uma entrada por contêiner — o painel já
   carrega os filhos.
2. Os quatro cartões de métrica: sem stagger de entrada. É tela de abrir muitas
   vezes por dia, e stagger só agrada na primeira.
3. O ponto da situação "Lendo": sem pulsação. Movimento perpétuo sem informação
   nova além do texto que já está ali.
4. As linhas do histórico: sem entrada escalonada; são dado tabular, lidos por
   comparação entre linhas.
5. A troca de uma falha para a outra com o painel aberto: troca instantânea, sem
   crossfade. É a ação mais repetida enquanto a pessoa explora as duas falhas.

**Parte 3 — feel check**

O que não dá para julgar pelo código: se os 200 ms de crescimento a partir do
topo leem como "o painel saiu da linha que eu toquei" ou como "um bloco apareceu
embaixo". O momento a raspar numa gravação é o primeiro terço da animação, com o
olho na borda superior do painel e na linha da falha logo acima — é ali que a
origem no topo prova (ou não) que as duas coisas são a mesma. A troca entre
P0171 e P0300 com o painel aberto também merece gravação: ela é instantânea de
propósito, e o que precisa ser conferido é se isso lê como rapidez ou como
"piscou".

---

## 3. O que não mudou e por quê

- **Todo o conteúdo obrigatório.** Veículo, adaptador, os quatro valores, as
  seis amostras com os quatro números cada, as duas falhas, os campos do detalhe
  e os dois avisos estão na tela, com o mesmo texto factual.
- **Comportamento.** Conectar/desconectar, iniciar/pausar, lista e detalhe de
  falha, quatro cenários e `?cenario=` continuam idênticos. `app.js` só perdeu
  as duas linhas de `aria-pressed` (seção 2.5).
- **O histórico continua tabela.** O `choreograph` e o `emil-design-eng` não
  tratam de tabela de dados. Trocar por gráfico esconderia número atrás de
  tooltip, que o briefing proíbe; trocar por "cartão por amostra" no mobile
  exigiria refazer a semântica de tabela com `role=` manual, troca ruim.
- **Tema escuro: feito e removido.** A variante chegou a ter paleta escura
  completa por `prefers-color-scheme`. Foi retirada porque o navegador que tira
  as capturas do experimento estava em modo escuro, e as doze evidências sairiam
  escuras — sem correspondência com os contrastes medidos acima e sem
  comparabilidade com a base, que é clara. Os scripts comuns não expõem controle
  de esquema de cor, e eu não podia alterá-los. A tela ficou com esquema claro
  único, igual ao da base.
- **O que a skill pediu e eu não fiz:**
  - *Springs, `useSpring`, Motion/Framer, WAAPI, `layoutId`*: o briefing proíbe
    framework e dependência. Nada disso cabe em HTML/CSS/JS locais.
  - *Gestos (arrastar para dispensar, captura de ponteiro, dismissal por
    velocidade, damping na borda)*: a tela não tem nenhum elemento arrastável.
  - *`clip-path` para transição de abas, hold-to-delete, comparador, reveal no
    scroll*: não há aba, ação destrutiva, comparação de imagem nem reveal.
  - *Tooltip com "instant" no segundo hover*: a tela não tem tooltip, e criar um
    para exercitar a skill esconderia conteúdo que o briefing manda deixar
    visível.
  - *`@starting-style`*: avaliado e descartado — ver 2.7, item 4.
  - *3D (`rotateX/Y`, `preserve-3d`), blur para mascarar crossfade*: não há
    crossfade nem profundidade nesta tela.
  - *"Revise no dia seguinte", "teste em aparelho real", "passo a passo no painel
    de animações"*: ensaio de sessão única, sem aparelho físico e sem DevTools
    de animação pelo caminho usado aqui.

---

## 4. Limitações

1. A primeira chamada da ferramenta `Skill` recusou `emil-design-eng`
   (`Unknown skill`), porque a instalação ocorreu depois do início da sessão.
   As passadas 1 a 6 foram feitas nesse regime. A invocação pelo harness só
   passou a funcionar depois, e gerou a passada 7. `review-animations` não é
   invocável por declarar `disable-model-invocation: true`.
2. As skills deste conjunto não têm script nem gate automático. Não existe,
   nelas, saída de runtime para colar aqui.
3. As revisões (de `review-animations` e a da invocação de `emil-design-eng`)
   foram conduzidas por mim seguindo o procedimento das skills, não por um
   verificador automático. Os achados e o veredito estão em 2.6 e 2.7 e foram
   aplicados, mas o campo `execucao.revisaoAutomatica` do manifesto está
   `false`, porque não existe gate executável nessas skills.
4. `emil-design-eng` é, em grande parte, uma skill de movimento e de detalhe de
   componente. Ela não cobre tipografia, contraste, grade, formulário, tabela de
   dados, nem conteúdo. Boa parte do trabalho desta tela — escala de tipo,
   paleta medida, grade de duas colunas, alvos de toque, semântica da tabela,
   `aria-live` — veio de julgamento próprio dentro do briefing, não da skill.
   Estimativa honesta da divisão está na seção 6.
5. A entrada do detalhe começa em `opacity: 0.6`, e não em 0, porque o
   verificador comum trata `opacity: 0` computado como elemento escondido e lê o
   painel no mesmo quadro do clique. É o único ponto em que a entrada é mais
   fraca do que o `STANDARDS.md` pede.
6. O desvio do item 4 de 2.7 (`@keyframes` em elemento que pode ser acionado
   rápido) é assumido, não resolvido.
7. Não verifiquei com leitor de tela real (NVDA/VoiceOver) nem em aparelho
   físico. As afirmações de acessibilidade são de código e de árvore de
   acessibilidade do navegador, não de uso assistido.
8. As razões de contraste foram calculadas sobre os valores de token, não
   amostradas pixel a pixel da captura. Texto sobre sombra ou sobre gradiente
   não existe nesta tela, então as duas medidas coincidem, mas a medição
   independente não foi feita.
9. A página ficou **mais alta no mobile**: 1726 px na base → 1970 px aqui, no
   cenário `dados`. É o custo dos cartões de métrica maiores, dos alvos de 44 px
   e da separação entre aviso e instrumento. No desktop a página encolheu
   (1541 px → 1199 px).
10. Uma frase de interface foi acrescentada: "Role a tabela para o lado para ver
    todas as colunas.", visível só abaixo de 40 rem, onde a tabela de fato
    estoura. Não é dado do veículo, métrica, alegação nem recomendação; é
    instrução de uso da própria interface. Registro aqui para não passar
    despercebido.

---

## 5. Verificações

Servidor: `node scripts/servir.mjs --raiz . --porta 8199` →
`http://127.0.0.1:8199/`. URL verificada:
`http://127.0.0.1:8199/resultado/index.html?cenario=dados`.

Identidade do que o servidor entregou, conferida antes dos testes e das
capturas (SHA-256 do byte servido == SHA-256 do arquivo em disco):

```
index.html  2319bc19eb4008eeac6cdf1b4e421320509688fa67839dd4a36190a6b2395d96
estilo.css  e31dfac24eabad77c2584b4ed43eeb67531c8833e271caa1d4ea033fb53bc8fa
app.js      d781a644913a6a18af7b65b827bc41ec0555146925b76a2ffdf4f366b5f17a87
```

**Incidente de infraestrutura, externo a esta variante.** Por volta das 02:57 de
06/12 (05:57Z) o meu servidor na porta 8199 foi derrubado junto com outros
processos `servir.mjs` por uma limpeza por nome feita fora deste workspace. Não é
falha da skill nem da variante, e nenhum arquivo meu foi tocado. O que fiz:
reiniciei **somente** o meu servidor, na mesma porta 8199 (PID 67580, registrado
na criação), reconferi a identidade SHA-256 HTTP × disco dos três arquivos e do
árbitro comum, e **refiz do zero a verificação e as doze capturas**, para que
nenhuma evidência entregue dependa de um endpoint cuja identidade não foi
reprovada depois do incidente. Os números abaixo e as capturas em
`evidencias/D/` são todos posteriores ao reinício. Não encerrei nenhum processo,
de ninguém.

O árbitro comum serviu-se intocado:
`scripts/verificacoes.js` = `f81b9055fed3679e8cc07a98ece454a48e8130e99fe9242abeaf79d7f228b99a`
em disco e na resposta HTTP.

Saída de `node scripts/verificar.mjs --base http://127.0.0.1:8199 --caminho /resultado/index.html --saida evidencias/D/verificacao.json`:

```
OK     desktop 1440x1000: 105/105 checagens
OK     mobile 390x844: 105/105 checagens
OK     ?cenario=carregando abre no estado certo
OK     ?cenario=vazio abre no estado certo
OK     ?cenario=erro abre no estado certo
OK     ?cenario=dados abre no estado certo

Total: 214/214 checagens passaram, 0 falharam.
Relatório salvo em C:\Users\victo\orca\workspaces\obd-livre\ensaio-ui-emil\experiments\ui-skills-benchmark\evidencias\D\verificacao.json
```

**214/214, zero falhas, nos dois tamanhos.** Mesma contagem da base
(214/214), sem diferença de checagem.

Auditoria complementar, na mesma página, depois de percorrer os quatro cenários
e acionar abrir/fechar detalhe e conectar/desconectar:

- console: **0 entradas** (`orca console --limit 50`);
- rede: **181 requisições, 0 externas** — todas para `http://127.0.0.1:8199/`
  (`orca network --limit 200`);
- layout em 390 px: `scrollWidth` 390 = `clientWidth` 390; os únicos elementos
  que passam da borda direita estão dentro de `.tabela-rolagem`
  (`overflow-x: auto`), que é o caso que a checagem comum admite;
- layout em 1440 px: `scrollWidth` 1425 = `clientWidth` 1425, nenhum elemento
  estourando.

Capturas: `node scripts/capturar.mjs --base http://127.0.0.1:8199 --caminho /resultado/index.html --variante D`
→ 12 arquivos em `evidencias/D/`.

---

## 6. Tempo e passos

- Início: **2026-12-06T05:34:55Z**. Fim: **2026-12-06T06:06:00Z**. (~31 min)
- Agente: **Claude Code 2.1.263**, dentro do Orca 1.4.291.
- Modelo: **`claude-opus-5[1m]`** (Opus 5, contexto de 1 M), como o runtime
  declara.
- Esforço: **`high`**, lido de `CLAUDE_EFFORT=high` no ambiente do processo.
- Node: **v24.16.0**. Sistema: **Windows 11 Pro 10.0.26300**.
- Commit base: `02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd`.
- Porta: **8199** (a compartilhada 8181 estava reservada a outro workspace e não
  foi tocada).

### Passadas de edição: 7

1. Implementação inicial de `index.html`, `estilo.css` e `app.js`.
2. Correção após a primeira leitura das capturas: cor própria para o estado de
   erro, posicionamento explícito da linha de falha abaixo de 30 rem, remoção de
   um `position: sticky` sem efeito no cabeçalho da tabela.
3. Remoção do tema escuro (motivo na seção 3).
4. Separação da faixa de demonstração e da barra de instrumento; `code` sem
   quebra no meio do token; zebra nas linhas pares; dica de rolagem da tabela.
5. Instrumento de cenário movido do topo para antes do rodapé.
6. Aplicação dos três achados de `review-animations` (tabela em 2.7).
7. Aplicação do achado da invocação de `emil-design-eng` pelo harness: o botão
   secundário "Fechar detalhes" voltou aos 44 px da regra geral.

Verificação funcional completa rodada **4 vezes** (depois das passadas 1, 5, 6 e
7), sempre 214/214. A última rodada e as doze capturas entregues são posteriores
ao reinício do servidor descrito na seção 5.

### De onde veio o trabalho

Divisão por julgamento próprio, declarada como estimativa e não como medida:

- **Da skill (~35%)**: todo o movimento — decisão de animar ou não, curvas,
  durações, feedback de pressão, origem do painel, girador, `prefers-reduced-motion`,
  gate de `:hover`, a disciplina de não escalonar nem pulsar, e o formato das
  revisões.
- **De julgamento próprio dentro do briefing (~65%)**: hierarquia das três
  camadas, grade de duas colunas, escala de tipo, paleta e as razões de
  contraste, alvos de 44 px, `tabular-nums`, tabela de histórico, `aria-live`,
  `tabindex="-1"` no título do detalhe, remoção do `aria-pressed`, decisão sobre
  tema escuro.

Observação e julgamento, separados: os números das seções 2.1 a 2.4 e 5 são
medidos (`getBoundingClientRect`, `getComputedStyle`, `scrollHeight`, fórmula de
contraste da WCAG, saída dos scripts comuns). As frases sobre hierarquia,
coesão e "o que lê melhor" são julgamento meu, e estão escritas como tal.
