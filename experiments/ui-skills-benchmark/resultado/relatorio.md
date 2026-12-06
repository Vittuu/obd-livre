# Relatório da variante F

Ensaio de interface sobre a tela-base de diagnóstico do OBD Livre, a partir do commit congelado
`02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd`. A pasta de trabalho é `resultado/`, cópia idêntica de
`base/` no início do ensaio (`sha256` dos três arquivos conferidos antes da primeira edição).

---

## 1. Ferramenta usada

| Item | Valor |
|---|---|
| Skill | `frontend-design` (nome no frontmatter: `frontend-design`) |
| Versão declarada | nenhuma — o frontmatter traz só `name`, `description` e `license` |
| Origem | https://github.com/anthropics/skills |
| SHA fixado (prefixo pedido) | `c82f95bc` |
| SHA completo confirmado | `c82f95bc9d46711013adb11f692bcd915f559ce0` |
| Entrada | `skills/frontend-design/SKILL.md` |
| Arquivos da skill no commit | `skills/frontend-design/SKILL.md` (blob `a5333457c414d20d625f307df945842c0952ecc3`), `skills/frontend-design/LICENSE.txt` (blob `f433b1a53f5b830a205fd2df78e2b34974656c7b`) |
| `sha256` do SKILL.md obtido | `b8009ae690dfa69edc7f08bb8715f32db8817112cfa4388741dbaf876c237df8` |
| Instalada em | `<workspace>/.claude/skills/frontend-design/` (escopo do workspace descartável desta variante) |
| Hooks | nenhum. A skill não declara hook algum. Nada foi instalado em perfil global. |

### Como a fonte foi obtida

`git clone` do repositório oficial para uma pasta isolada no diretório temporário da sessão, fora de
qualquer pasta de descoberta automática global. O checkout completo falhou no Windows
(`fatal: unable to checkout working tree` — o repositório tem caminhos inválidos para NTFS em outras
skills), então foi usado `git sparse-checkout set skills/frontend-design` seguido de
`git checkout c82f95bc9d46711013adb11f692bcd915f559ce0`. O SHA completo foi resolvido com
`git rev-parse c82f95bc`. Só os dois arquivos da skill foram copiados para a instalação isolada.

Não existe helper de `skill-installer` instalado nesta máquina (nada em `~/.claude/plugins` nem em
`~/.claude/skills` com esse nome), então a instalação foi feita por cópia direta para o destino
isolado explícito, como o protocolo permite.

### Ela foi executada ou apenas lida?

**Ela foi aplicada como processo, mas não existe runtime para executar.** Os dois fatos, separados:

1. **A skill não tem script, validador ou revisor.** O commit traz exatamente dois arquivos:
   `SKILL.md` e `LICENSE.txt`. Não há `scripts/`, `references/`, `assets/`, nem comando algum para
   rodar. Portanto **nenhum script da skill foi executado — porque não existe nenhum**. Isso não é
   falha de ambiente; é o escopo da ferramenta.
2. **A invocação formal pelo Skill tool falhou.** `Skill(frontend-design)` devolveu
   `Unknown skill: frontend-design`, porque o registro de skills do agente é carregado na abertura da
   sessão e a skill foi instalada depois dela. Não houve como reiniciar a sessão sem trocar o agente,
   o que o ensaio proíbe.

O que foi feito, então: o `SKILL.md` da instalação isolada foi lido por inteiro e o fluxo que ele
prescreve foi seguido passo a passo e está documentado abaixo — plano com sistema de tokens, revisão
do plano contra os padrões genéricos que a própria skill lista, só então o código, e crítica por
captura durante a construção. É isso que "executar" significa para uma skill que é só instrução.

### O fluxo da skill, como foi cumprido

A skill manda trabalhar em duas passadas: primeiro um plano compacto (cor, tipo, layout, princípios),
depois uma revisão desse plano contra o briefing, e só então o código.

**Passada 1 — plano.**

*Assunto.* A skill manda ancorar o design no assunto antes de desenhar. O assunto aqui não é "app de
carro": é o **registro que a central guardou**, lido pelo dono do veículo, não por um mecânico. Os
dados obrigatórios são uma ficha — código de falha, situação confirmada/pendente, quilometragem do
registro, quantas partidas. O trabalho da tela é fazer esse registro ser crível e legível, não simular
um cockpit.

*Cor (4–6 hexadecimais nomeados).*

```
--tinta       #16222c   ardósia azulada profunda, a tinta do registro
--tinta-media #45596b   rótulo e texto secundário
--papel       #e9edf1   fundo cinza-azulado frio (não creme, não branco)
--papel-alto  #f7f9fb   superfície levantada (detalhe, falhas, chips)
--ambar       #8a4b05   ocre sobre papel: aviso, situação da falha
--ambar-claro #f2b23c   ocre sobre tinta: o erro dentro do painel
```

*Tipo.* Duas famílias, claramente distintas, ambas do sistema (sem rede):
- **Bahnschrift** (DIN 1451 — a letra do desenho técnico e das plaquetas de identificação) para
  estrutura, rótulo, número e controle. Cadeia de reserva: `DIN Alternate`, `Roboto Condensed`,
  `Archivo Narrow`, `Liberation Sans Narrow`, `Segoe UI`, `system-ui`.
- **Constantia** (serifa desenhada para tela) **só** para o que a tela explica em palavras: aviso de
  demonstração, descrição da falha, estados vazio/erro, aviso do detalhe, rodapé. Cadeia de reserva:
  `Iowan Old Style`, `Charter`, `Source Serif 4`, `Georgia`.

A divisão não é decorativa: **a família diz que tipo de coisa aquilo é**. DIN = dado da máquina.
Serifa = a tela falando com a pessoa.

Escala clássica (orientação padrão de *The Elements of Typographic Style*): 14 / 16 / 18 / 21 / 24 /
36 / 48. Pesos: só 400 e 700 — o caráter vem da forma da DIN, não de contraste de peso.

*Layout (wireframe de ideação).*

```
 Diagnóstico do veículo                        h1, DIN 36
▌Dados de demonstração. Nenhum veículo…        serifa 18, fio ocre à esquerda
┌──────────────────────────────────────────┐
│ Conexão e leitura do motor                │  ← a ÚNICA peça forte: painel de tinta
│ ─────────────────┊                        │
│ Veículo          ┊  ─────  ─────  ─────   │
│ Chevrolet Onix…  ┊  Rotação Veloc.  Temp. │
│ ─────────────────┊  850     0       88    │
│ Adaptador        ┊   rpm     km/h    °C   │
│ ELM327 Bluetooth ┊                        │
│ ─────────────────┊  (no erro/vazio, este  │
│ Conexão          ┊   mesmo visor diz por  │
│ Conectado        ┊   que não há número)   │
│ ─────────────────┊                        │
│ [ Desconectar  ] ┊                        │
│ [ Pausar leitura]┊                        │
└──────────────────────────────────────────┘
 Histórico desta leitura                      tabela, 6 amostras, hora fixa na rolagem
 Falhas registradas                           lista | detalhe, lado a lado no desktop
 ─────────────────────────────────────────
 Cenário de demonstração                      instrumento do protótipo, subordinado
```

Alinhamento: tudo **à esquerda**; só os números da tabela vão à direita, porque comparação de
grandeza se faz pela coluna de unidades. Prosa com medida de 58 caracteres.

*Princípios.* Um só gesto forte (o painel de tinta) contra uma página clara **sem caixas**;
hierarquia por espaço, peso e alinhamento, não por molduras; e uma assinatura estrutural única
repetida em todo dado da tela — **um fio fino, o nome pequeno em cima, o valor embaixo** — que vale
para veículo, adaptador, situação, as quatro leituras e a ficha do detalhe.

**Passada 2 — revisão do plano contra o briefing, antes de escrever código.**

A skill lista cinco agrupamentos de design gerado por IA e manda revisar o plano contra eles. O teste
que ela sugere — "pense no que você produziria para um pedido parecido" — para "tela de diagnóstico
OBD" dá, com alta probabilidade: **fundo preto, mostradores circulares, néon, brilho, números
gigantes com gradiente**. Isso é exatamente o padrão 2 da lista dela. Foi daí que saíram as revisões:

| O que o plano tinha | O que virou | Por quê |
|---|---|---|
| Mostradores circulares para rpm/temperatura | Leitura numérica alinhada em régua | Mostrador com zona colorida insinua escala de gravidade, que o briefing proíbe; e o dado é um instantâneo, não telemetria ao vivo |
| Fundo escuro na página inteira | Página clara, **um** bloco de tinta | O escuro total é o reflexo genérico para "carro"; limitar a tinta a uma peça devolve a ela o papel de instrumento |
| Preto esmaecido (`#111`, `#0B0B0B`) | `#16222c`, ardósia com matiz real | A skill marca o preto-tingido como sinal de página gerada |
| Ponto verde/vermelho de status | A palavra, em peso 700, acesa ou apagada | Verde = "tudo bem" é juízo que o briefing proíbe perto de diagnóstico; e o ponto colorido é o clichê da pílula de status |
| Pulsar o indicador de "Lendo" | Removido | Movimento não pedido pela pessoa, e é o "ponto que pisca" genérico. A regra da Chanel: tirar um acessório antes de sair |
| Ícone de motor / lâmpada desenhada | Removido | Enfeite que não serve ao briefing |
| Gradiente, sombra em card | Nenhum dos dois em lugar nenhum | O kit de cards do padrão 4 |

Três padrões da lista foram evitados por construção: nenhum rótulo em CAIXA ALTA, nenhuma palavra
isolada destacada dentro de um título, nenhuma seta `→` em botão ou link. Os dois pontos médios que
aparecem na tela (`Chevrolet Onix 2020 · 1.0 Turbo Flex`) são conteúdo obrigatório do briefing, não
estilo adotado — a skill diz que a palavra do briefing sempre vence.

Um dispositivo de sequência **foi** usado, depois de checar o que a skill manda checar: o histórico é
mesmo uma sequência (seis instantes de cinco em cinco segundos), então ordená-lo pela hora, com a hora
como âncora fixa, codifica informação real.

---

## 2. O que mudou

### Estrutura e fluxo de leitura

- A ordem da tela virou a ordem da tarefa de quem usa: **identificação e conexão → leitura de agora →
  histórico → falhas → instrumento do protótipo**. Na base, o seletor de cenário era a segunda seção,
  acima dos dados; agora ele é o último bloco, separado por um fio e marcado como pertencente ao
  protótipo.
- Conexão, situação e leitura atual foram reunidas num único painel. Antes eram duas seções
  emolduradas separadas, e a pergunta "estou conectado e o que ele está medindo?" exigia duas paradas.
- Os três estados da leitura (`carregando`, `vazio`, `erro`) passaram a ocupar **o mesmo visor** onde
  os valores aparecem, em vez de serem parágrafos soltos acima deles. O estado não é mais um aviso
  avulso: é o que o instrumento mostra quando não há número.
- O histórico virou uma `<section>` própria, e o elemento `data-testid="historico"` é essa seção — o
  título some junto com a tabela nos cenários em que ela não existe, em vez de ficar órfão.
- No desktop, lista de falhas e detalhe ficam lado a lado; no celular, empilhados.

### Tipografia

- Duas famílias com papéis distintos (DIN para dado, serifa para fala), no lugar de `system-ui` para
  tudo. Medido: na base, todo texto medido estava em 16 px, com uma única exceção de 14 px no rodapé.
- Escala em uso agora: 14 / 16 / 18 / 21 / 24 / 36 / 40–48. `h1` passou de 24 px para 36 px no
  desktop e 24 px no celular. Os quatro valores da leitura passaram de 16 px peso 700 para 48 px
  peso 400 no desktop e 40 px no celular, com `tabular-nums`.
- `font-variant-numeric: tabular-nums` em toda a tabela, nas leituras e nos códigos de falha, para as
  colunas de dígitos alinharem.
- Medida da prosa limitada a 58 caracteres. Medido: a descrição da falha passou de **848 px de linha
  na base** (≈ 106 caracteres) para **476 px no desktop** e **306 px no celular**.
- A serifa recebe entrelinha maior (1,6) que o texto em DIN (1,45), como a skill orienta.

### Cor e contraste

- Fundo cinza-azulado frio em vez de branco puro; tinta ardósia em vez de `#111`.
- O ocre aparece **só** onde o conteúdo fala de aviso ou situação: o aviso de demonstração, a situação
  da falha, o aviso do detalhe, e a barra do erro dentro do painel. Em nenhum outro lugar.
- Contrastes medidos no navegador (texto sobre o fundo efetivo), em 1440×1000 e em 390×844:

  | Elemento | Contraste | Tamanho |
  |---|---|---|
  | `h1` | 13,74:1 | 36 px / 24 px |
  | aviso de demonstração | 5,78:1 | 18 px |
  | rótulo do painel | 8,96:1 | 14 px |
  | veículo, situação da conexão | 15,31:1 | 16 px |
  | nome da leitura | 8,96:1 | 14 px |
  | número da leitura | 15,31:1 | 48 px / 40 px |
  | cabeçalho da tabela | 6,17:1 | 14 px |
  | célula e hora da tabela | 13,74:1 | 16 px |
  | código da falha | 15,31:1 (12,92:1 selecionada) | 21 px |
  | título da falha | 15,31:1 (12,92:1 selecionada) | 16 px |
  | situação da falha | 6,44:1 (5,44:1 selecionada) | 14 px |
  | aviso do detalhe | 6,44:1 | 16 px |
  | rodapé, nota, rótulo do seletor | 6,17:1 | 14 px |
  | botões do painel | 15,31:1 | 16 px |

  **Menor valor da tela: 5,44:1.** Todos passam o mínimo de 4,5:1 para texto normal.

  Observação honesta de troca: a base tinha 18,88:1 em quase tudo, porque era preto sobre branco sem
  hierarquia. Esta variante **baixou** o contraste máximo de propósito para criar níveis, e manteve
  todos acima do mínimo. Mais contraste não é melhor quando tudo tem o mesmo.

### Espaçamento e acabamento

- Escala de espaço de 4 px (4/8/12/16/24/32/48) em lugar dos valores avulsos da base.
- As molduras de `1px` em volta de cada seção foram removidas. A separação é espaço e fio.
- Um raio de borda por papel, não um só para tudo: 10 px no painel (carcaça de instrumento), 6 px nos
  controles, 0 no detalhe e na tabela. Nenhuma sombra em lugar nenhum.
- A falha selecionada e o detalhe compartilham o mesmo fio de tinta de 4 px à esquerda, ligando um ao
  outro visualmente.

### Acessibilidade

- Alvos de toque medidos: botões do painel **239×45** no desktop e **326×45** no celular (base:
  109×38 e 117×38); item de falha **544×71** / **358×71** (base: 856×38); seletor **168×44**
  (base: 170×37). Todos ≥ 44 px de altura.
- Anel de foco de 2 px com cor própria em cada fundo: `#10457f` sobre papel (8,19:1) e `#a8d4ff`
  dentro do painel (10,5:1). Verificado por captura, com `Tab` até o botão dentro do painel.
- A tabela ganhou `aria-labelledby` para o título da seção e `aria-describedby` para a nota das seis
  amostras. A nota saiu do `<caption>` e virou parágrafo fora da área que rola, porque dentro dela o
  texto herdava a largura da tabela e não quebrava no celular.
- A coluna de hora fica fixa (`position: sticky`) na rolagem lateral da tabela, com fio próprio: no
  celular você continua sabendo de que amostra é o número que está lendo.
- `#titulo-detalhe` recebeu `tabindex="-1"`, para que o `focus()` que o `app.js` já tentava fazer ao
  abrir o detalhe passe a funcionar de verdade.
- Sem cor como único portador de significado: situação de falha tem palavra + marca cheia/vazada;
  conexão e leitura têm a palavra, que o `app.js` troca.

### Responsividade

- Painel em coluna única até 900 px e em duas colunas acima; leitura em 2×2 no celular e em régua de
  quatro no desktop; falhas empilhadas até caberem lado a lado.
- A página não rola na horizontal em 390 px: medido `scrollWidth 390 / clientWidth 390`. A tabela rola
  dentro da própria área (`overflow-x: auto`), como na base.

### Movimento

- Um único movimento, e só em resposta a uma ação: o detalhe da falha entra com um deslocamento de
  6 px em 160 ms. Mais transições de 120 ms de cor nos controles.
- Tudo dentro de `@media (prefers-reduced-motion: no-preference)`: com movimento reduzido não há
  animação nenhuma.
- A animação **não usa opacidade**, de propósito: o verificador comum trata `opacity: 0` como
  invisível, e um elemento a meio caminho de aparecer seria lido como escondido.

### Palavras

- "Situação da conexão" → "Conexão"; "Situação da leitura" → "Leitura". O valor ao lado ("Conectado",
  "Lendo") já carrega o resto. Nenhum valor mudou.
- Um título de seção novo, "Conexão e leitura do motor", porque a seção agora cobre as duas coisas.
  "Histórico desta leitura" subiu de `h3` para `h2` ao virar seção.
- **Uma frase foi acrescentada:** "O seletor é um instrumento do protótipo, não do aplicativo."
  É afirmação verdadeira sobre o experimento, tirada do próprio briefing (§6: "`seletor-cenario` é
  instrumento do experimento, não do produto"). Não é dado do veículo, nem métrica, nem recomendação.
  Está declarada aqui por ser o único texto que não vem da base.
- Nenhum outro texto factual foi reescrito. O aviso de demonstração, a mensagem de erro, o estado
  vazio, a descrição das falhas, o aviso do detalhe e o rodapé estão **palavra por palavra** como na
  base.

---

## 3. O que não mudou, e por quê

- **`app.js` está byte a byte idêntico ao da base** (`diff` limpo, `sha256`
  `f9fef945b787f917…`). Nenhum comportamento foi reescrito; nada que o verificador mede depende de
  código novo. Toda a mudança é HTML e CSS.
- **Todos os 31 `data-testid` do contrato** continuam no elemento que exerce o papel. `seletor-cenario`
  continua um `<select>` com os quatro valores. `historico-linha` continua marcando as seis linhas.
- **Nenhum valor, nenhuma falha, nenhuma amostra** foi alterada, agrupada de modo a sumir, ou movida
  para tooltip. Os seis instantes do histórico continuam legíveis na tela.
- **O histórico continua tabela.** A skill incentiva tratamentos mais expressivos para o elemento de
  abertura, e um gráfico de linha foi considerado. Foi descartado: o briefing exige que os seis
  instantes e os valores fiquem legíveis na tela, e um gráfico com quatro séries em escalas diferentes
  (rpm na casa das centenas, tensão com uma casa decimal) ou mente sobre a escala ou precisa de quatro
  eixos. A tabela é a forma honesta para este dado.
- **Nenhuma fonte baixada.** A skill fala em escolher tipos deliberadamente; aqui isso teve de caber
  em famílias do sistema, porque o briefing proíbe rede em tempo de execução. Bahnschrift e Constantia
  são escolhas deliberadas dentro dessa restrição, não o que sobrou.
- **Nenhum hook, nenhuma configuração global.** A skill não pede nenhum, e nada foi escrito fora do
  workspace desta variante.
- **O que a skill pediu e não foi feito:** ela sugere anotar em algum lugar o que já se tentou, para
  ajudar passadas futuras. Isso não foi feito como arquivo próprio — as decisões e as revisões estão
  neste relatório, que é onde o experimento as coleta.

---

## 4. Limitações

- **A skill não tem o que rodar.** Nenhum script, validador ou revisor existe no commit fixado: só
  `SKILL.md` e `LICENSE.txt`. Não há saída de ferramenta para colar.
- **A invocação formal pelo Skill tool falhou** com `Unknown skill: frontend-design`, porque o
  registro de skills do agente é lido na abertura da sessão e a instalação é posterior. O conteúdo foi
  lido da instalação isolada e aplicado como processo; não houve reinício de sessão porque o ensaio
  proíbe trocar agente ou configuração.
- **A skill é de direção estética, não de auditoria.** Ela não cobre contraste calculado, ordem de
  foco, nome acessível, alvo de toque, semântica de tabela ou comportamento de leitor de tela. Tudo
  isso saiu de julgamento próprio e foi medido à parte, no navegador. Separando honestamente: a
  direção visual (assunto, paleta, pareamento tipográfico, um gesto forte, recusa aos padrões
  genéricos, crítica por captura) veio da skill; a acessibilidade, a responsividade e a preservação do
  contrato de testes vieram de mim.
- **Só um par de fontes foi verificado de verdade.** As capturas são de Windows 11, onde Bahnschrift e
  Constantia existem. Em macOS e Linux a tela cai na cadeia de reserva e **não foi possível verificar
  como fica** — é a limitação mais concreta desta entrega. O risco é contido: as reservas são
  condensadas/serifadas equivalentes, e nenhuma medida depende de métrica de fonte específica.
- **Leitor de tela não foi testado.** A semântica foi revisada à mão (`dl` com `div` de agrupamento,
  `aria-labelledby`/`describedby`, `role="status"`/`"alert"` preservados, um só `h1`), mas nenhum
  NVDA, JAWS ou VoiceOver foi executado.
- **`prefers-reduced-motion: reduce` não foi exercitado no navegador.** A regra está escrita como
  `@media (prefers-reduced-motion: no-preference)`, isto é, a animação só existe dentro dessa
  condição; a ausência foi conferida lendo o CSS, não emulando a preferência.
- **Uma reordenação visual sem par no DOM:** nenhuma. Foi evitada de propósito — o código da falha
  ocupa duas linhas da grade à esquerda justamente para que a ordem visual (código, título, situação)
  seja a mesma do DOM.
- **Tensão de conteúdo no briefing, registrada e não resolvida:** o aviso obrigatório diz "Nenhum
  veículo está conectado" enquanto o painel, também obrigatório, diz "Conectado". Os dois são conteúdo
  fixo. O que deu para fazer foi colocar o aviso acima de tudo, para enquadrar o resto como simulação.
  Seguindo o briefing §1, fica registrado em vez de corrigido.
- **Tropeço de ferramenta, não da tela:** as duas primeiras tentativas de rodar `verificar.mjs` pelo
  Git Bash falharam porque o MSYS converteu o argumento `/resultado/index.html` num caminho Windows
  (`C:/Program Files/Git/resultado/index.html` → `ERR_NAME_NOT_RESOLVED`). Resolvido rodando pelo
  PowerShell. Nenhuma relação com a variante.

---

## 5. Verificações

Servido com `node scripts/servir.mjs --raiz . --porta 8197` (a porta 8181 estava ocupada por outro
workspace). Identidade do que o servidor entrega, conferida por `sha256` contra o disco **depois da
última edição**, para não restar dúvida sobre o que foi testado:

```
index.html     servido=1035a27ee5b9b9fa  disco=1035a27ee5b9b9fa  IGUAL
estilo.css     servido=6544bbe81fec25c3  disco=6544bbe81fec25c3  IGUAL
app.js         servido=f9fef945b787f917  disco=f9fef945b787f917  IGUAL
relatorio.md   servido=a90cb254dffa8532  disco=a90cb254dffa8532  IGUAL
```

Ordem dos fatos, pelas marcas de gravação dos arquivos: última edição do `estilo.css` às 02:32:40,
`verificacao.json` gerado às 02:34:41, capturas às 02:35:00. Nenhuma edição de estilo ou de HTML
aconteceu depois da verificação ou das capturas.

Saída de `node scripts/verificar.mjs --base http://127.0.0.1:8197 --caminho /resultado/index.html
--saida evidencias/F/verificacao.json`:

```
OK     desktop 1440x1000: 105/105 checagens
OK     mobile 390x844: 105/105 checagens
OK     ?cenario=carregando abre no estado certo
OK     ?cenario=vazio abre no estado certo
OK     ?cenario=erro abre no estado certo
OK     ?cenario=dados abre no estado certo

Total: 214/214 checagens passaram, 0 falharam.
Relatório salvo em …\experiments\ui-skills-benchmark\evidencias\F\verificacao.json
```

**214/214, zero falhas — o mesmo total da base.** Nenhuma diferença de contagem.

Console e rede, lidos no navegador do Orca depois de percorrer os quatro cenários:

```
console: nenhuma entrada (0 mensagens, 0 erros)
rede:    só http://127.0.0.1:8197/resultado/{index.html,estilo.css,app.js}
         0 requisições externas
```

Capturas comparáveis, mesmos tamanhos e mesmos cenários da base, em `evidencias/F/`:
`desktop-1440x1000-{carregando,dados,vazio,erro,dados-com-detalhe,pagina-inteira}.png` e
`mobile-390x844-{…}.png` — doze arquivos.

Comportamentos conferidos também a olho, por captura, além da suíte: conectar/desconectar (a situação
vira "Desconectado"/"Parada", os botões viram "Conectar"/"Iniciar leitura", o de leitura fica
desabilitado e visivelmente apagado, e o visor passa a mostrar o estado vazio), iniciar/pausar,
abrir e fechar o detalhe das duas falhas, e a recuperação a partir do erro.

---

## 6. Tempo e passos

| Item | Valor |
|---|---|
| Início | 2026-12-06T02:14:15-03:00 |
| Fim | 2026-12-06T02:45:00-03:00 |
| Passadas de edição | 6 |
| Revisão automática pela skill | não — a skill não tem revisor |

As seis passadas: (1) HTML e CSS a partir do plano revisado; (2) ajuste de tokens de contraste antes
da primeira renderização, com os valores calculados à mão; (3) correções depois da primeira captura
— `<code>` quebrando no meio do token, marcas de estado que pareciam caixas de seleção, leitura
esticada em 2×2 no desktop, tabela ocupando largura demais; (4) troca de `:has()` por seletores de
atributo, por robustez; (5) centragem vertical do visor, que tinha ficado com um vazio escuro embaixo;
(6) coluna de hora fixa na rolagem da tabela.

Quanto veio de onde, honestamente: a skill decidiu **o que o design é** — ancorar no assunto real
(um registro técnico, não um cockpit), gastar a ousadia num lugar só, as duas famílias com papéis
distintos, a escala clássica, e sobretudo a lista de padrões genéricos a recusar, que foi o que matou
mostrador circular, fundo preto, ponto verde e pulso piscando antes de virarem código. A crítica por
captura, que ela pede explicitamente, pegou quatro dos problemas corrigidos na passada 3. O que não
veio dela: todo o contraste medido, os alvos de toque, a ordem de foco, a semântica da tabela, a
coluna de hora fixa, a preservação dos 31 `data-testid` e a decisão de não tocar no `app.js`.

Nenhuma nota foi atribuída a esta variante, e nenhuma comparação foi feita com qualquer outra.
