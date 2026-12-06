# Relatório da variante A — Taste Skill (design-taste-frontend 2.5.1)

Tela de diagnóstico do OBD Livre, melhorada a partir de `base/` com a Taste Skill.
Pasta entregue: `experiments/ui-skills-benchmark/resultado/`.

---

## 1. Ferramenta usada

| Campo | Valor |
|---|---|
| Nome declarado no frontmatter | `design-taste-frontend` (o texto se chama "tasteskill 2.5", a descrição diz 2.5.1) |
| Origem | https://github.com/Leonxlnx/taste-skill |
| SHA pedido | prefixo `952435f6` |
| **SHA completo conferido** | `952435f63acece7d2fcb4b4d3c1786c1c43603e0` |
| Entrada | `skills/taste-skill/SKILL.md` |
| Instalada em | `experiments/ui-skills-benchmark/.ferramenta/skills/design-taste-frontend/` (39 MB, 1631 arquivos) |
| **Executada?** | **Sim.** Sete scripts dela rodaram de verdade; as saídas estão em `evidencias/resultado/taste-skill/` |

### Como foi obtida e instalada

`git clone` do repositório oficial para uma pasta temporária, `git checkout` no commit
`952435f63acece7d2fcb4b4d3c1786c1c43603e0`, e cópia de `skills/taste-skill/` inteiro (SKILL.md,
`assets/`, `library/`, `references/`, `scripts/`) para o destino acima.

**Desvio do PROTOCOLO.md seção 4, declarado:** o protocolo manda instalar em
`.claude/skills/<nome>/`. A tarefa deste ensaio manda trabalhar só dentro de
`experiments/ui-skills-benchmark/`. Para respeitar as duas, instalei em
`experiments/ui-skills-benchmark/.ferramenta/skills/design-taste-frontend/` — dentro do
experimento, com o nome de pasta exigido (`design-taste-frontend`), fora de qualquer pasta de
descoberta automática global. A pasta foi excluída do git (`info/exclude`) para não entrar no
commit de entrega.

**skill-installer:** não existe nesta máquina. Procurei em `~/.claude/skills/`,
`~/.claude/plugins/` e no marketplace oficial instalado (`claude-plugins-official`): nenhum
helper de skill-installer. Instalei manualmente com `git clone` + `checkout` + cópia, que é o que
o `install.sh` do próprio repositório faz.

**Hooks:** o frontmatter da skill declara um hook `Stop` que chama `scripts/gate.mjs`. **Nenhum
hook foi instalado.** Não escrevi em `settings.json` nem global nem do projeto, e a skill não
está em pasta de descoberta automática, então o harness não a carregou como skill viva. Rodei o
gate à mão, que é o modo documentado em `references/gate.md` ("The manual gate").

### Scripts da skill que rodaram

Saídas completas em `evidencias/resultado/taste-skill/`.

| Comando | Resultado | Saída |
|---|---|---|
| `gate.mjs --start index.html --kind software --category "..." --primary "Iniciar leitura"` | ok | `gate: build started for index.html (software), 3 rounds` |
| `assets/layout/deal.mjs --type software --has ui` | ok | sorteou o herói `collage` |
| `start.mjs deal --page software --trade "car diagnostics app"` | ok | paletas `mint-pink-accounts`, `cool-white-slate`, `soot-pale-lime`; pares `host`, `gabarito`, `instrument` |
| `start.mjs css --page software --palette mint-pink-accounts --type host --radius round` | ok | bloco `:root` usado tal como impresso |
| `moments.mjs pick --page software --count 1 --fits section,statement` | ok | sorteou `marquee-row` (não implementado, ver seção 3) |
| `copy-lint.mjs index.html --kind software` | ok | **0 FAIL, 1 WARN** (`copy-stat-strip`) · `copy-lint.txt` |
| `consistency.mjs --widths 1440,1024,820,768,390 --rhythm-widths 1440,820,768,390` | ok | 137 FAIL, 11 WARN em 18 verificações distintas · `consistency-resumo.txt`, `consistency-report.json` |
| `assets/layout/check.mjs --sizes 1440x900,1024x768,820x1180,768x1024,390x844` | ok | 40 achados, todos de 4 regras (`screen-short`, `hero-fold`, `neighbour`, `screen-height`) · `layout-check.txt` |
| `perf.mjs index.html` | ok | **0 FAIL, 2 WARN** (ambos "host CPU load", a máquina estava ocupada) · `perf.txt` |
| `gate.mjs index.html` (manual) | ok | **`GATE: FAIL 33`** · `gate.txt`, `gate.json` |
| `shoot.mjs` | **não executado** | só gera o `share.jpg` de og:image, que esta tela não usa (seção 3) |
| `photos.mjs`, `icons.mjs`, `effects.mjs`, `moments.mjs shoot` | **não executado** | o briefing proíbe imagem, fonte, script e CDN externos, e proíbe inventar conteúdo; nada deles cabe numa tela de dados de demonstração sem ativos |

**Ciclos do gate.** O gate rodou três vezes ao todo: `FAIL 33 (round 1 of 3)`, depois
`FAIL 33 (round 2 of 3)` já com a tela final. Entre as rodadas eu não mudei nada por causa do
gate, porque todo FAIL aberto pede algo que o briefing imutável proíbe (seção 3 abaixo). Depois
apaguei `resultado/.taste-skill/` (211 MB de perfis de Chrome) para a pasta da variante ficar
autocontida como o briefing seção 7 exige; isso apagou `build.json` e `gate.json`, então a
terceira execução, rearmada, reporta `GATE: FAIL 33 (round 1 of 3)` de novo. **O número 33 é o
mesmo nas três.** Os artefatos salvos são dessa última.

**Nenhum waiver foi escrito.** `references/gate.md` limita a 5 waivers e diz "mais de 5 é por si
um FAIL: conserte". Os 33 FAIL abertos estão em 17 verificações distintas; waiver não é o
instrumento certo aqui, e eu não ia escrever cinco para esconder trinta.

---

## 2. O que mudou

### Cor, tipografia e raio — vieram do sorteio, não do meu gosto

A skill manda sortear ("Deal, never choose by taste"). Usei o que saiu, sem repetir o sorteio:

- Paleta `mint-pink-accounts`: fundo `#f8f8f8`, superfície `#eeeeee`, tinta `#0a0a0a`, cinza de
  rótulo `#6a6a6a`, ação `#1f6b3a` com rótulo branco. O bloco `:root` está no CSS tal como
  `start.mjs css` imprimiu.
- Par tipográfico `host`: **Host Grotesk** (texto e títulos) + **JetBrains Mono** (todo número).
  Peso de display 500, tracking −3,5% (−4% no h1), como a skill imprimiu.
- Raio `round`: 10 / 16 / 24 px. `round` é o que `system.md` manda para app de consumidor, e
  quem usa o OBD Livre é o dono do carro.
- Um só sistema: escala de espaço 4-8-12-16-24-32-48-64, um par de botões, uma receita de
  cartão, um fio (`12%` da tinta), um anel de foco, uma camada de interação.

### Hierarquia e tipografia

- Escala em degraus, um tamanho por nível e o h1 sempre o maior: h1 34/32/28 px,
  h2 28/26/24, h3 20/19/18, número 28/26/24, texto 16, miúdo 14, rótulo 13 em peso 500.
  Os quatro valores do motor ficam **no tamanho do h2, nunca acima** — `heading-scale` da skill
  reprova um número acima de 1,08× o h2 ("um stat se lê como dado, não como título").
- O h1 ganhou o fato duro logo abaixo: `Chevrolet Onix 2020 · 1.0 Turbo Flex` em 18 px.
- Todo número (valores, histórico, código da falha, quilometragem) em JetBrains Mono com
  `tabular-nums`, então as colunas do histórico alinham dígito a dígito.
- Rótulos em 13 px / peso 500, em caixa de frase, nunca versalete nem caixa alta.
- Nada abaixo de 13 px; nenhuma linha passa de 62 caracteres (`max-width: 62ch`).

### Hierarquia e agrupamento

- **O instrumento saiu do produto.** O aviso de demonstração, o seletor de cenário e a nota do
  `?cenario=` agora ficam juntos numa faixa no topo, separada por um fio. O bloco do título passou
  a ser só h1 + veículo. Antes a nota técnica do endereço disputava atenção com o dado do carro.
- **Conexão virou um cartão de estado**: adaptador, situação da conexão e situação da leitura em
  três colunas iguais, da linha esquerda à direita do cartão, e os dois controles abaixo de um fio.
- **Leitura do motor virou quatro cartões** (4 colunas no desktop, 2 no tablet, 2 no telefone):
  rótulo em cima, número grande em mono, unidade ao lado — e o número nunca se separa da unidade.
- **Falhas viraram dois cartões lado a lado** (6+6), cada um com código em mono, selo de situação
  e título. O detalhe abre num cartão abaixo, com a ficha de 5 campos em colunas.
- Os selos "Confirmada" e "Pendente" são **neutros e iguais**: cinza de superfície com fio. Não dei
  cor a nenhum dos dois, de propósito — cor ali viraria escala de gravidade, que o briefing proíbe.

### Um botão cheio por vista, e sempre o que está vivo

A skill exige "exactly one filled button marks the main action in any view". Numa tela de estados
a ação principal muda, então quem recebe o preenchimento é decidido por CSS pelo estado:

| Estado | Botão cheio | Secundários |
|---|---|---|
| conectado, cenário normal | Pausar/Iniciar leitura | Desconectar adaptador |
| desconectado | Conectar adaptador | leitura (indisponível) |
| cenário `erro` | Tentar de novo | leitura e conexão |

Rótulos viraram verbo + objeto, como `copy.md` manda: "Conectar adaptador" /
"Desconectar adaptador" (eram "Conectar" / "Desconectar"). "Iniciar leitura" e "Pausar leitura"
já eram.

### Acessibilidade

- **Link de salto** como `system.md` especifica: `<a class="skip-link" href="#top">` como primeiro
  filho do `.wrap` do cabeçalho, apontando para `main#top`, invisível até o primeiro Tab, com 44 px
  de altura.
- **Todo controle com 44 px ou mais.** Medido: as alturas na base eram 37 e 38 px; agora são 44 px
  (e 109 px nos cartões de falha).
- Anel de foco de 2 px na cor de ação, 2 px afastado, sem transição, nunca sob nada.
- O `<h3>` do detalhe recebeu `tabindex="-1"`. O `app.js` já chamava `titulo.focus?.()` ao abrir a
  falha, mas um `<h3>` sem tabindex não aceita foco — a chamada não fazia nada. Agora faz.
- `main` com `tabindex="-1"` para o salto pousar de fato.
- Tabela do histórico com papéis ARIA explícitos (`table`/`rowgroup`/`row`/`columnheader`/
  `rowheader`/`cell`), para as funções de tabela sobreviverem à mudança de `display` no telefone.
- Um só `h1`, `lang="pt-BR"`, ordem de títulos h1→h2→h3, nenhum `tabindex` acima de 0.

### Responsividade

- `.wrap` de 1280 px no máximo, com margem de 80 px no desktop, 48 no tablet, 24 no telefone.
- **No telefone cada amostra do histórico vira um bloco**: a hora em cima, os quatro valores em
  duas colunas, cada um com o próprio rótulo visível. Os títulos de coluna saem da tela e da
  árvore de acessibilidade juntos (`display: none`), e o rótulo de cada célula entra no lugar —
  no desktop esse rótulo está em `display: none`, então nunca é lido duas vezes. Assim as seis
  amostras e os vinte e quatro valores ficam legíveis **sem rolagem lateral nenhuma** em 390 px.
  Na base a tabela rolava dentro de si.
- Botões e seletor ocupam a largura toda abaixo de 640 px.
- Nada passa da borda em 320 px (`consistency.mjs` caminhou a página nessa largura: 0 FAIL).

### Movimento

Só a camada de interação de `motion.md`, com os tokens dela: 150 ms entrando, 120 ms saindo,
90 ms no clique, curva `cubic-bezier(.2,.8,.2,1)`.

- Botão: sobe 1 px no ponteiro, afunda 1 px e escala .985 no clique; o preenchimento anda 14% na
  direção da tinta.
- Cartão de falha (é um controle): sobe 2 px, o fio escurece, sombra suave só no hover.
- Hover só com `(hover: hover) and (pointer: fine)`.
- `prefers-reduced-motion`: só cor e fio mudam, nenhum deslocamento, nenhuma animação. Verificado
  pelo `reduced-motion` do `consistency.mjs` (PASS).

### Desempenho e isolamento

- **Zero requisição externa.** As duas fontes são arquivos `.woff2` locais em `resultado/fontes/`
  (subconjunto latin, 20,3 KB + 31,4 KB = 50,9 KB). O ícone da aba é um SVG em `data:` URI. Medido
  no browser do Orca: 6 requisições, todas em `127.0.0.1` ou `data:`, nenhuma externa.
- **Console limpo**: 0 entradas.
- Transferência total 64,6 KB, 203 nós de DOM.
- `<link rel="preload">` nas duas fontes zerou o deslocamento de layout: o `perf.mjs` media
  **CLS 0,223 em 1440 px antes do preload e 0,000 depois** (3 execuções cada).

---

## 3. O que não mudou, e por quê

### O que a skill pediu e eu não fiz

A Taste Skill é uma skill de **site institucional**: ela constrói páginas de empresa no nível de
figma.com e x.ai. A tela deste briefing é a **tela de dados de um aplicativo**. A parte dela que é
sistema de design (cor, tipo, espaço, botões, cartões, foco, movimento, medidas) serviu inteira. A
parte que é forma-de-página não serve, e eu não a apliquei:

| O que a skill pede | Por que não fiz | O que o checador acusa |
|---|---|---|
| Herói sozinho na primeira tela, 100svh | A tela é um painel de dados. Um herói de tela cheia empurraria os quatro valores e as falhas para baixo da dobra. | `hero-fill`, `hero-screen`, `hero-fold` |
| Cada seção com exatamente uma ou duas telas de altura | Mesma razão: faria a tela ter 5 telas de rolagem para 348 palavras e 28 números. | `section-height`, `screen-short`, `screen-height`, `one-section`, `one-heading`, `neighbour` |
| Barra de navegação fixa com logo, 4-6 palavras e botão | Não existe site. É uma tela só, sem outras seções para navegar. | `nav` |
| Uma foto, ícone, mock ou efeito por seção | O briefing seção 7 proíbe imagem externa, e a seção 4 proíbe inventar conteúdo. Não há foto do carro, nem logo, nem ícone de produto real para mostrar. | `no-visual`, `text-only` |
| Um "momento" sorteado (`marquee-row`) | O `marquee-row` passa uma fileira de "palavras de clientes, ofícios, cidades ou formatos". Nada disso existe aqui e inventar é proibido. Sorteei, registrei, não implementei. | `moment-none` |
| Botão na primeira seção e na última antes do rodapé | Os controles ficam onde o dado está. Pôr um botão no fim das falhas seria um botão para lugar nenhum. | `cta` |
| O h1 nomeando a categoria vendida | Nada é vendido: o app é gratuito, sem cadastro. O `--category` que passei ao gate foi inventado por mim para armá-lo, então o checador compara o h1 contra uma categoria que não existe. "Diagnóstico do veículo" é o nome da tela. | `copy-headline` |
| Todo bloco começando na linha do `.wrap` | O texto dentro dos cartões começa 33 px adentro, que é o padding do cartão — a própria skill permite ("A filled column is a card and may pad its text"), mas o checador mede contra a `.wrap` da seção. | `container-edges`, `row-lines` |
| `<div>` só como `header.nav`, `main`, `footer.closing` | `#app` com `data-testid="app"` é contrato do experimento (briefing seção 6). | `container-edges` |
| Fonte do Google Fonts por `<link>` | O briefing seção 7 proíbe rede em tempo de execução. Baixei os dois `.woff2` e sirvo localmente, que o briefing permite ("arquivos de fonte locais na própria pasta da variante"). O par é o sorteado. | — |
| `og:image` / `share.jpg` do `shoot.mjs` | É um protótipo de comparação, não uma página para compartilhar. Não rodei o `shoot.mjs`. | `share-meta` (WARN) |

**Eu não deformei a tela para o gate passar.** `references/gate.md` diz que um FAIL julgado falso
vira waiver com razão, e que mais de cinco waivers já é falha. Aqui são 33 FAIL em 17
verificações, e o conserto que cada uma pede é o mesmo: virar página institucional. O briefing é
imutável e ganha. Registro os 33 abertos e a razão de cada família.

### WARN do copy-lint que ficou

`copy-stat-strip` ("uma fileira de números"): são exatamente os quatro valores do motor e as seis
amostras do histórico, que a seção 3 do briefing torna **conteúdo obrigatório**. `copy.md` diz
para "consertar ou manter e dizer por quê no relatório" — mantive, pelo briefing.

### WARN do `skip-link` que ficou, e que é limitação da ferramenta

O `consistency.mjs` avisa "o primeiro Tab não é um link de salto". Ele detecta link de salto por
uma expressão regular que conhece inglês, alemão, francês, espanhol, italiano, holandês, sueco e
dinamarquês — `skip|zum inhalt|springen|contenu|contenido|contenuto|inhoud|innehåll|indhold` — e
**não conhece português**. "Pular para o conteúdo" não casa com nenhuma. O link existe, é o
primeiro Tab, aparece no foco, tem 44 px e leva a `main#top`. Não troquei por "Skip to content"
numa página `lang="pt-BR"` só para o checador reconhecer.

### O que não mudou no conteúdo

Nenhum valor, falha, descrição, aviso ou linha do histórico mudou de valor ou de significado.
Mudaram rótulos de botão ("Conectar adaptador"), o h2 da conexão ("Conexão com o adaptador") e
entrou uma linha de orientação na seção de falhas ("Abra uma falha para ver o que a central
registrou sobre ela"), que descreve a interface e não afirma nada sobre o carro. Não entrou
diagnóstico, causa, reparo, peça, oficina, preço, nota, gravidade em escala, métrica, depoimento
nem selo.

---

## 4. Limitações

1. **O menor contraste de texto piorou em relação à base.** Medido em 1440 px: o menor contraste
   da base é **9,74:1** (uma nota de 15 px); o do resultado é **5,09:1**, no rótulo de 13 px
   "Mostrar a tela no cenário", que usa o `--p-muted: #6a6a6a` da paleta sorteada. Passa em
   WCAG AA (4,5:1) e cumpre a regra da própria skill (cinza só em rótulo, data e meta, 4,5:1 ou
   mais), mas não chega aos 7:1 que a base tinha em tudo. Mantive o token como o sorteio imprimiu,
   porque `layout-v4.md` manda manter o bloco `:root` como impresso. Quem priorizar contraste
   acima da fidelidade ao sorteio deve escurecer esse token.
2. **A Taste Skill não cobre o problema central desta tela.** Ela não tem nada sobre leitura de
   grandezas ao vivo, estados de conexão, tabela de amostras, recuperação de erro ou vocabulário
   para um dono de carro sem conhecimento técnico. Tudo isso veio de julgamento próprio dentro do
   briefing; da skill vieram o sistema visual e os checadores.
3. **Os 33 FAIL do gate ficam abertos** e não foram waived. Estão listados na seção 3 e em
   `evidencias/resultado/taste-skill/gate.txt`.
4. **Os dois WARN do `perf.mjs` são de máquina ocupada** ("host CPU load 100/100%"), não da
   página: o próprio script diz que nesse caso ele limita os vereditos de tempo a WARN. Os números
   de tempo (FCP/LCP 236 ms em 1440, 144 ms em 390) não são comparáveis com os de outra execução
   em máquina ociosa.
5. **O hook `Stop` da skill nunca rodou.** Como não instalei hooks, a skill nunca bloqueou uma
   parada minha; todo o gate foi manual. Não sei dizer se o comportamento em sessão com o hook
   ativo seria diferente.
6. **Não verifiquei com leitor de tela real.** Os papéis ARIA da tabela e a troca de rótulos no
   telefone foram verificados por código e pelo `consistency.mjs`, não ouvidos no NVDA ou no VoiceOver.
7. **Não testei em navegador que não seja Chromium.** O verificador, o capturador e os scripts da
   skill usam Chrome/Chromium. `color-mix()` e `text-wrap: balance` têm suporte amplo hoje, mas não
   olhei Firefox nem Safari.
8. **O sorteio é um sorteio.** Outra execução de `start.mjs deal` daria outra paleta e outro par
   tipográfico, e a tela ficaria diferente sem que nada do método mudasse.

---

## 5. Verificações

### Verificador comum do experimento

Servido por `node scripts/servir.mjs --raiz . --porta 8195`, URL
`http://127.0.0.1:8195/resultado/index.html`.

**Identidade da página servida, conferida antes de validar e capturar** (a porta padrão 8181 estava
ocupada por outra árvore de trabalho — nela `/resultado/index.html` respondia 200 mas
`/resultado/fontes/…woff2` dava 404, e esse arquivo existe no meu resultado; nunca validei nem
capturei por 8181, e não encerrei processo de ninguém):

```
arquivo       sha256 (disco)    sha256 (HTTP)     igual?
index.html    48facffca33e3622  48facffca33e3622  sim
estilo.css    a94c9af6abb70a18  a94c9af6abb70a18  sim
app.js        93fe388084cd4a3f  93fe388084cd4a3f  sim
```

(16 primeiros caracteres; a conferência foi sobre o hash inteiro. O servidor imprime a raiz
`C:\Users\victo\orca\workspaces\obd-livre\ensaio-ui-taste\experiments\ui-skills-benchmark`.)

Saída de `node scripts/verificar.mjs --base http://127.0.0.1:8195 --caminho /resultado/index.html
--saida evidencias/resultado/verificacao.json`:

```
OK     desktop 1440x1000: 105/105 checagens
OK     mobile 390x844: 105/105 checagens
OK     ?cenario=carregando abre no estado certo
OK     ?cenario=vazio abre no estado certo
OK     ?cenario=erro abre no estado certo
OK     ?cenario=dados abre no estado certo

Total: 214/214 checagens passaram, 0 falharam.
```

**214/214, zero falhas, nas duas dimensões.** A base passou 214/214; o resultado passa as mesmas
214. Nenhuma diferença de contagem.

Durante o trabalho uma checagem chegou a falhar e foi consertada: em 390 px, `layout | nenhum
elemento passa da borda direita fora de uma área que rola | tr, th, th` — os títulos de coluna
escondidos por `position: absolute` + `white-space: nowrap` ainda tinham caixa de layout larga.
Troquei por `display: none` nos títulos e rótulo visível por célula.

### Console e rede, no browser do Orca

```
console: 0 entradas
rede:    6 requisições, 0 externas
         200 http://127.0.0.1:8195/resultado/index.html?cenario=dados
         200 http://127.0.0.1:8195/resultado/estilo.css
         200 http://127.0.0.1:8195/resultado/app.js
         200 http://127.0.0.1:8195/resultado/fontes/host-grotesk-latin-var.woff2
         200 http://127.0.0.1:8195/resultado/fontes/jetbrains-mono-latin-var.woff2
         200 data:image/svg+xml,... (ícone da aba e seta do seletor)
```

### Checadores da Taste Skill

```
copy-lint.mjs   0 FAIL, 1 WARN (copy-stat-strip, mantido com razão)
perf.mjs        0 FAIL, 2 WARN (host CPU load; CLS 0,000; 64,6 KB; 6 requisições)
consistency.mjs 137 FAIL, 11 WARN em 18 verificações distintas
layout check.mjs 40 achados em 4 regras
gate.mjs        GATE: FAIL 33
```

FAIL do `consistency.mjs` por verificação (execução final completa):

```
  57 section-height     16 one-section      15 container-edges   10 cta
   8 no-visual           8 one-heading       7 hero-screen        5 nav
   4 hero-fill           3 row-lines         3 text-only          1 copy-headline
```

Doze verificações, todas da forma-de-página institucional, menos `row-lines` e parte de
`container-edges`, que medem o padding do cartão contra a linha da seção. `heading-scale`, que
reprovava quatro vezes na primeira execução, passa depois da escala em degraus.

O que o `consistency.mjs` **aprova** é o que importa aqui: `a11y-name`, `img-alt`, `field-label`,
`heading-order`, `tabindex`, `focus-ring`, `focus-visible`, `focus-hidden`, `lang`, `page-meta`,
`contrast`, `text-contrast`, `body-size`, `collide`, `tap-size`, `off-viewport`, `overlap-text`,
`cut-text`, `reduced-motion`, `hidden-content`, `motion-layer`, `hover`, `hover-move`,
`button-styles`, `button-shape`, `card-family`, `card-layout`, `nesting`, `link-styles`,
`font-load`, `unit-break`, `run-on`, `links`, `empty-area`, `section-tile`, `off-grid`,
`col-edge`, `right-edge`, `spill`, `stagger`, `heading-align` — e a caminhada em 320 px: 0 FAIL.

O `check.mjs` de layout não achou **nenhum** problema de borda, linha de grade, vazamento ou
rolagem lateral (`edge-left`, `edge-right`, `spill`, `bleed-one-side`, `one-sided`, `lines`,
`overflow-x`: zero em cinco larguras). Os 40 achados são só `screen-short` (14), `hero-fold` (14),
`neighbour` (9) e `screen-height` (3).

### Medidas, base contra resultado, em 1440 px

| Medida | base | resultado |
|---|---|---|
| Menor contraste de texto | 9,74:1 (15 px) | 5,09:1 (rótulo 13 px) |
| Altura dos controles | 37–38 px | 44 px (e 109 px nos cartões de falha) |
| Tamanho do h1 | 24 px | 34 px |
| Níveis de tamanho na página | 5 (14, 15, 16, 18, 24) | 7 (13, 14, 16, 18, 20, 28, 34) |
| Famílias tipográficas | system-ui, ui-monospace | Host Grotesk, JetBrains Mono (locais) |
| Rolagem horizontal em 390 px | não (tabela rola dentro de si) | não (tabela vira blocos, nada rola) |
| Requisições externas | 0 | 0 |
| Deslocamento de layout (CLS) | não medido na base | 0,000 |

---

## 6. Tempo e passos

- **Início** 2026-12-06T04:34:30Z · **Fim** 2026-12-06T05:30Z · cerca de 56 minutos.
- **Passadas de edição: 8.** (1) primeira escrita de HTML/CSS/JS; (2) rótulos e grade do histórico
  no telefone; (3) escala em degraus, linha da conexão e marcação do link de salto, pelos achados
  do `consistency.mjs`; (4) títulos de coluna em `display: none`, pelo FAIL do verificador comum;
  (5) `preload` das fontes, pelo WARN de CLS do `perf.mjs`; (6) faixa de instrumento separada e
  largura do histórico, por leitura das capturas; (7) respiro no cabeçalho do detalhe; (8) alvo de
  44 px no link de salto e texto corrido fora do cinza de rótulo.
- **Houve revisão automática?** Sim. Quatro das oito passadas foram disparadas por achado de script
  da própria skill (`consistency.mjs` nas 3, `perf.mjs` na 5, e a 8 por medida minha com a regra
  dela). Uma foi disparada pelo verificador comum do experimento (passada 4). Três vieram de
  olhar as capturas, que é o passo 6 da skill ("read every screenshot against the checklist").
- **Quanto veio da skill.** Da skill: toda a paleta, o par tipográfico, o peso e o tracking de
  display, o raio, a escala de espaço, os números de movimento, a receita de cartão, a regra de um
  botão cheio por vista, a regra do número nunca acima do h2, a regra do cinza só em rótulo, a
  marcação do link de salto, as tags de cabeça, e os cinco checadores que encontraram os problemas.
  De julgamento próprio dentro do briefing: a arquitetura da tela (o que é instrumento e o que é
  produto, o que vira cartão, o que vira tabela), a troca do botão cheio conforme o estado, a
  tabela que vira blocos no telefone com os papéis ARIA preservados, os selos de situação
  deliberadamente sem cor, o `tabindex="-1"` no título do detalhe, e a decisão de não implementar o
  momento sorteado nem inventar um visual.
- **Tokens gastos:** não informado pelo ambiente.

---

## 7. Natureza da ferramenta

A Taste Skill **não é só uma skill de revisão**: ela constrói (sorteia paleta, tipo, herói,
momento; manda copiar `starter.html` e o kit de `assets/`) **e** revisa (`copy-lint`,
`consistency`, `check`, `perf`, `gate`). Neste ensaio a parte de construção foi usada no que cabia
numa tela de aplicativo — os sorteios de cor, tipo e raio, e as receitas de sistema, botão, cartão,
foco e movimento — e **não** foi usada no que é forma de site: o kit de 39 MB não foi copiado para
a pasta da variante, o `starter.html` não foi usado como esqueleto, e nenhum herói, nav, rodapé
institucional, foto, ícone, efeito, cena ou momento entrou. As melhorias listadas na seção 2 que
saíram de achado de checador estão marcadas como tal na seção 6.
