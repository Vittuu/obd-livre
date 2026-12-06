# Relatório do ensaio — rótulo H

Tela de diagnóstico do OBD Livre, refinada a partir de `base/`. Entrega em `resultado/`.

---

## 1. Ferramenta usada

| Item | Valor |
|---|---|
| Skill | `impeccable` (nome do frontmatter), versão declarada `4.13.1` |
| Repositório | `https://github.com/pbakaus/impeccable` |
| SHA completo | `2c8eadfe116fd49e53ac8bc7e0b90495758335e5` (prefixo pedido: `2c8eadfe`) |
| Data do commit | 2026-12-05 16:46:20 -0800 |
| Entrada | `.agents/skills/impeccable/SKILL.md` |
| Instalada em | `experiments/ui-skills-benchmark/.agents/skills/impeccable/` |
| Executada | **sim** — o runtime rodou, não foi só leitura |
| Engine | binário `impeccable-engine` 0.1.35, baixado pelo próprio launcher |
| Hooks ativados | **nenhum** |

### Como a fonte foi obtida

`git clone` do repositório oficial para um destino isolado fora de qualquer pasta de
descoberta automática (`…/scratchpad/fonte-impeccable/repo`). O `HEAD` do clone já era
`2c8eadfe1`; o SHA completo foi confirmado com `git rev-parse HEAD`.

O checkout completo falhou em `tests/framework-fixtures/nextjs-turborepo/…` com
`Filename too long` (limite de caminho do Windows). Isso não afeta o ensaio: a árvore da
skill foi restaurada à parte com `git -c core.longpaths=true restore --source=HEAD -- .agents skill`,
e só `.agents/skills/impeccable/` (SKILL.md + `reference/` + `scripts/` + `agents/`) foi copiada
para o workspace.

**Nenhum helper de skill-installer foi usado** porque não existe nenhum nesta máquina
(procurei em `~/.claude/skills` e `~/.claude/plugins`). A instalação foi uma cópia manual
com destino explícito e isolado, como o PROTOCOLO pede.

**Nenhuma configuração global foi tocada.** Em particular:

- `.agents/hooks.json` do repositório da skill **não** foi copiado, e
  `impeccable hooks on` **não** foi executado. O `impeccable context` reclamou disso
  (`CONTEXT_STALE: hook-not-installed`) e a própria skill manda só reportar, não consertar.
- O cache do engine foi desviado para fora do perfil do usuário com
  `IMPECCABLE_HOME=…/scratchpad/impeccable-home`, para não deixar `~/.impeccable` na máquina.

### Scripts da skill: o que rodou

| Comando | Resultado | Saída |
|---|---|---|
| `impeccable context --target resultado/index.html` | **ok** (exit 0) | devolveu `NO_PRODUCT_MD`, `PRODUCT_INIT_REQUIRED`, `RESOLVED_CONTEXT`, `MANUAL_DETECTOR_REQUIRED`, `AUTONOMY_DIRECTIVE_CHECK`, `SUBAGENT_AUTHORIZATION`, `IMAGE_TOOLS: ffmpeg`, `CONTEXT_STALE`, `UPDATE_AVAILABLE`, `TELEMETRY_NOTICE` |
| `impeccable --help` | **ok** | lista de verbos; `shot` e `detect` não aparecem no help mas existem |
| `impeccable critique-storage latest "resultado/index.html" --json` | **ok** (exit 2) | sem saída: não havia crítica anterior, como a `polish.md` prevê |
| `impeccable shot <url> --viewport 1440x1000,390x844 [--full]` | **ok** (6 execuções) | PNGs dos dois tamanhos; foi assim que olhei o render antes e depois de editar |
| `impeccable detect --json resultado/{index.html,estilo.css,app.js}` | **ok** (exit 2, 1ª vez) | 3 achados — ver §1.1 |
| `impeccable detect …` (2ª e 3ª vez) | **ok** (exit 2 → exit 0) | depois das correções: `[]`, zero achados. Saída final em `evidencias/H/impeccable-detect.json` |
| `impeccable hooks on` | **não executado** | proibido pelo PROTOCOLO §4 e pela tarefa: nada de hook persistente |
| `impeccable critique-storage close …` | **não executado** | nenhum snapshot foi lido, então não há o que fechar (a `polish.md` proíbe fechar nesse caso) |
| `impeccable init` / `new-work` | **não executado** | o próprio `context` manda: para comando com escopo sobre código existente, seguir usando o código como contexto e oferecer `init` sem bloquear. Aqui o briefing é imutável e proíbe inventar produto, então um PRODUCT.md seria ficção |
| `impeccable doctor` | **não executado** | a skill manda reportar o `CONTEXT_STALE` e **não** rodar doctor sem o usuário pedir |
| subagentes da skill (`impeccable_finish_reviewer` etc.) | **não executado** | a tarefa do ensaio proíbe criar subagentes ou workers. Rodei a revisão no próprio fio, como a cláusula `SUBAGENT_AUTHORIZATION` permite quando não há superfície de subagente — aqui, por proibição explícita da tarefa |

#### 1.1 Achados do detector e o que fiz com cada um

| Achado | Severidade | O que era | Ação |
|---|---|---|---|
| `low-contrast` | advisory | `:hover` do botão primário: branco sobre `#3b76e4` = **4,3:1** (precisa 4,5:1) | defeito real. Hover passou para `#316ddb` = **4,74:1** |
| `cramped-padding` em `.rolagem` | warning | a tabela encostava na borda do contêiner que rola | defeito real de outra natureza: era **elevação declarada duas vezes** (moldura do rolador + cabeçalho preenchido + réguas das linhas). Removi a moldura do rolador; a tabela passou a ser delimitada pelo cabeçalho preenchido e pelas réguas, e o alinhamento da coluna "Hora" com o título da seção melhorou |
| `cramped-padding` em `.faixa-demo` | warning | "children flush against bg on bottom (no inset)" | **falso-positivo**. Medi no render: `padding-bottom: 16px` e folga real de 16,0px. O detector não lê o atalho lógico `padding-block`. Troquei por `padding-top`/`padding-bottom` longhand, **sem mudança visual**, e o achado sumiu. Deixei um comentário no CSS dizendo isso |

Última execução do detector: **exit 0, `[]`**.

### Natureza da skill

Impeccable **não é** uma skill só de revisão: ela roteia comandos de construção e de
refinamento. Este ensaio entrou pela rota **`polish`** (`reference/polish.md`), que é a
designada para "final quality pass before shipping" e é refinamento, não redesign — o que
casa com o briefing ("sem mudar o que ela informa nem o que ela faz"). Ela **tem** uma parte
de revisão mecânica (o `detect`), e os três achados dele estão tratados acima: dois viraram
correção, um foi classificado como falso-positivo com medida.

Referências da skill efetivamente lidas e aplicadas: `SKILL.md`, `reference/polish.md`,
`reference/craft-floor.md`, `reference/operate.md`, `reference/mode-operate.md`.

### Avisos que a skill mandou repassar

A skill exige, palavra por palavra, que estes avisos cheguem a quem a usou. Repasso aqui:

> Impeccable learns which design directions people pick, so it can suggest better ones and
> stay free. It never sends your code, files, or project names. Thanks for helping! If you'd
> rather opt out, just tell me. That also turns off world building and auto updates (details
> at impeccable.style/privacy).

> A newer Impeccable (v4.13.2) is available. Update now? It runs `npx impeccable update`.
> *(não executado: o ensaio está fixado no SHA `2c8eadfe…`)*

> Impeccable found setup issues in your project. Run `/impeccable doctor` to see them.
> Fixing them lets Impeccable catch design problems as you build.

Também declaro, como a cláusula `AUTONOMY_DIRECTIVE_CHECK` exige: este ensaio roda como
worker despachado, sem usuário alcançável e sem ferramenta de pergunta estruturada que chegue
a ele. As decisões que a skill mandaria confirmar com o usuário foram tomadas a partir do
briefing imutável, que é a fonte de verdade deste experimento, e estão declaradas abaixo.

---

## 2. O que mudou

Nada do conteúdo obrigatório mudou de valor, sumiu ou foi reescrito com outro significado.
Os 37 `data-testid` do contrato continuam todos, no elemento que exerce aquele papel.

### Estrutura e hierarquia

- **O instrumento do experimento saiu de dentro do produto.** Na base, "Cenário de
  demonstração" era a segunda seção da tela, do mesmo peso visual que "Conexão" e "Leitura do
  motor". Ele é instrumento do ensaio, não do produto. Agora o seletor de cenário e o aviso de
  demonstração ficam juntos numa faixa própria no topo, visualmente separada da tela real.
  Continua sendo um `<select>` com os mesmos quatro valores, e o aviso de demonstração
  continua visível sem interação.
- **A identidade e a situação ao vivo viraram um painel único no topo.** Veículo, adaptador,
  situação da conexão, situação da leitura e os dois controles ficam num painel escuro —
  "o que o carro está fazendo agora" é a primeira coisa que se lê. Na base isso era uma lista
  `dt`/`dd` empilhada dentro de uma caixa igual às outras.
- A tela caiu de quatro seções de peso igual para **duas seções de produto** (Leitura do motor,
  Falhas registradas) mais a faixa de demonstração e o rodapé.

### Tipografia

- Uma família só (pilha do sistema), escala fixa em `rem` com razão ~1,15–1,2:
  12 / 13 / 14 / 15 / 16 / 17 / 20 / 26 px, e 32px só nos quatro valores de leitura.
- `font-variant-numeric: tabular-nums` nos valores de leitura, em toda a tabela de histórico e
  na quilometragem do detalhe: as colunas de número param de dançar entre linhas.
- `letter-spacing` negativo onde o corpo é grande (−0,02em no h1, −0,025em nos valores) e
  positivo (+0,04em) nos micro-rótulos em caixa alta.
- Código (`?cenario=…`, `P0171`) em monoespaçada porque é **código**, não como traje de
  "técnico".
- Medida limitada a 68ch na descrição da falha e na mensagem de erro, 72ch no rodapé.

### Hierarquia dos dados

- **Os quatro valores viraram uma grade de leitura** com rótulo em cima e número grande
  embaixo, em vez de "Rotação do motor **850** rpm" em linha. Quatro colunas em 1440,
  **duas** em 390 — os quatro cabem numa olhada, em vez de quatro blocos empilhados.
- **O histórico ficou uma tabela de dados de verdade:** cabeçalho preenchido, números
  alinhados à direita sob cabeçalhos alinhados à direita, réguas de 1px entre linhas, coluna
  "Hora" alinhada com o título da seção. Os seis instantes continuam legíveis na tela, não em
  tooltip.
- **Afordância de rolagem na tabela:** em 390px a tabela rola dentro de si (604px de conteúdo
  em 324px de área) e o contêiner pinta um sombreado nas bordas enquanto há conteúdo para o
  lado, com camadas `local` + `scroll` de fundo — sem script. A legenda fica fixa (`sticky`)
  à esquerda enquanto a tabela rola.
- **As falhas viraram linhas acionáveis** com código, título, situação e indicador de
  expansão. A linha aberta fica marcada (fundo e borda de acento, seta girada 90°), então dá
  para ver de qual falha é o detalhe aberto.

### Cor

- Paleta contida, com tokens semânticos; nenhuma cor literal fora do bloco `:root`.
- Acento (`#1452c4`) só em ação primária, seleção e foco. Nada decorativo.
- **A situação da falha não recebeu cor de risco.** "Confirmada" e "Pendente" se distinguem
  por *forma* (preenchida x contornada em neutro), não por vermelho/âmbar — o briefing proíbe
  gravidade em escala, e colorir por risco seria exatamente isso.
- O ponto verde ao lado de "Conectado" é decorativo (`aria-hidden`): o estado está sempre
  escrito por extenso. Desconectado/parada, o ponto fica neutro.

### Estados

- **Carregando** ganhou esqueleto no lugar dos valores (quatro blocos na leitura, dois na lista
  de falhas), com o texto de status preservado e lido por `role="status"`. Os blocos não
  mostram número nenhum.
- **Vazio** ganhou tratamento próprio e — esta é a única mudança de texto — a orientação deixou
  de mentir. A base dizia sempre "Inicie a leitura para ver os dados.", inclusive **desconectado**
  (quando o controle de leitura está indisponível) e inclusive **lendo**. Agora diz, conforme o
  caso: "Conecte o adaptador para ver os dados." / "Inicie a leitura para ver os dados." /
  "Assim que chegarem valores desta leitura, eles aparecem aqui.". Nenhum dado novo: é
  orientação da própria tela sobre o próprio controle. Está declarado aqui porque é a única
  alteração de texto do ensaio.
- **Erro** virou um alerta nomeado, com o problema e a recuperação juntos, e "Tentar de novo"
  como ação primária.
- **Detalhe da falha** continua em linha (sem modal), expandindo logo abaixo da lista.

### Acessibilidade

- Anel de foco de 2px com 2px de afastamento, em acento sobre superfície clara e em azul claro
  sobre o painel escuro — medido em uso: `rgb(20, 82, 196) 2px` no controle focado por teclado.
- `#titulo-detalhe` ganhou `tabindex="-1"`. A base chamava `titulo.focus?.()` num `<h3>` não
  focável, então o foco **não** se movia ao abrir o detalhe; agora move, e em 390px isso traz o
  detalhe para a tela.
- `[data-testid="detalhe-falha"]` ganhou `role="group"`: a base tinha `aria-labelledby` num
  `<div>` sem papel, que não produz região nomeada.
- A seção de conexão ganhou um `<h2>` só para leitor de tela ("Conexão e leitura"), já que o
  cabeçalho visível dela virou o painel.
- Alvos de toque de no mínimo 44px sob `pointer: coarse`; nenhum controle abaixo de 32px em
  nenhum dos dois tamanhos.
- Todo ícone é SVG autoral (grade 24, traço 1,5, pontas arredondadas) e `aria-hidden`; nenhum
  emoji ou glifo Unicode fazendo papel de ícone.

### Acabamento e superfícies do navegador

- `::selection`, `caret-color`, `accent-color`, `scrollbar-color` / `::-webkit-scrollbar` da
  área que rola, `text-underline-offset` e os numerais tabulares foram todos tematizados a
  partir da paleta, em vez de ficarem no padrão do navegador.
- Elevação declarada **uma vez**: borda, nunca sombra. Não há `box-shadow` no arquivo.
- Raio de 12px nos painéis, 8px nos controles, pílula só nas marcas de situação.
- Movimento: um momento autoral (a abertura do detalhe, 180ms, saída exponencial) mais
  retornos de estado curtos em hover/foco. `prefers-reduced-motion: reduce` desliga tudo.

---

## 3. O que não mudou e por quê

- **Todo o conteúdo factual.** Veículo, adaptador, os quatro valores, os seis instantes do
  histórico, as duas falhas e os nove campos do detalhe estão com o mesmo valor da base.
  Nenhuma métrica, falha, leitura, nota, preço, causa, reparo, peça, serviço ou prazo foi
  inventado.
- **Os dois avisos fixos**, com o mesmo texto: o de demonstração e o do detalhe da falha.
- **O comportamento.** `app.js` saiu da base com **uma** alteração: o bloco que escolhe a
  orientação do estado vazio. Conexão, leitura, cenários, endereço com `?cenario=` e detalhe
  da falha continuam exatamente como estavam.
- **A base, os scripts comuns, o briefing e o resto do app** não foram tocados.
- **O que a skill pediu e eu não fiz:**
  - `impeccable init` / PRODUCT.md e `new-work` / DESIGN.md. Um PRODUCT.md aqui só poderia
    sair de entrevista com o usuário (inalcançável) ou de invenção, e o briefing é a fonte de
    verdade imutável deste experimento. O próprio `context` autoriza seguir sem bloquear em
    comando com escopo sobre código existente.
  - `impeccable hooks on`. Proibido pela tarefa e pelo PROTOCOLO §4.
  - Os subagentes de revisão da skill. Proibidos pela tarefa deste ensaio.
  - `font-fetch` / fonte própria. A `craft-floor.md` desaconselha pilha de sistema como voz de
    display, mas isso vale para página de mundo próprio; a `operate.md` **autoriza**
    explicitamente "system fonts and familiar sans defaults" em produto, e o briefing §7 proíbe
    rede em tempo de execução. Fiquei com a pilha do sistema, de propósito.
  - `impeccable live` / `generate` (variantes no browser). Dependem de escolha interativa do
    usuário, que não existe neste ensaio.

---

## 4. Limitações

- **Nenhum PRODUCT.md e nenhum DESIGN.md existem**, então a skill rodou sem autoridade visual
  própria: a direção saiu do briefing, da `mode-operate.md` e da `craft-floor.md`. Parte do
  valor que a skill entrega em projeto real (consistência contra um sistema já capturado) não
  teve como aparecer numa tela única e isolada.
- **O detector tem um falso-positivo documentado** (`padding-block`). Ele mede o CSS sem
  resolver o atalho lógico; sem medir o render eu teria "consertado" algo que já estava certo.
- **O hook de detecção automática não rodou** durante a edição, por proibição do ensaio. O
  detector foi rodado à mão, como o `MANUAL_DETECTOR_REQUIRED` manda nesse caso, mas o ciclo
  "achado a cada edição" que a skill oferece não foi exercitado.
- **Sem modo escuro.** `color-scheme: light` está fixado. A `operate.md` manda escolher claro
  ou escuro pela cena de uso, e escolhi claro; um par claro/escuro dobraria a superfície de
  verificação sem o briefing pedir, e tornaria as capturas dependentes do tema do navegador.
- **Não verifiquei com leitor de tela real.** A semântica (papéis, nomes, ordem de foco,
  regiões) foi conferida por inspeção e por teclado, não com NVDA/VoiceOver.
- **Não verifiquei em outros navegadores.** Tudo foi medido no engine do browser do Orca e no
  engine do `impeccable shot`. `scrollbar-color`, `text-wrap: pretty/balance` e o sombreado de
  rolagem degradam sem quebrar onde não houver suporte, mas não testei Safari nem Firefox.
- **Duas capturas móveis saíram erradas na primeira rodada** (390x843, viewport ainda não
  aplicado quando o tiro saiu — oscilação do `capturar.mjs`). Detectei pelas dimensões,
  refiz, e as doze capturas entregues estão em 390x844 / 1440x1000.
- **O anel de foco aparece no título "Detalhes da falha"** quando o detalhe abre. É
  consequência direta do `tabindex="-1"` que move o foco para a região revelada; é o
  comportamento correto, mas um anel num título pode estranhar quem não espera.
- **Esforço do modelo não é dado confiável do runtime.** Ver §6.

---

## 5. Verificações

### Identidade da página verificada (porta própria 8193)

O coordenador pediu porta própria e prova de identidade. O servidor comum foi subido com
`node scripts/servir.mjs --raiz . --porta 8193`, e a URL validada foi
`http://127.0.0.1:8193/resultado/index.html`. (A porta padrão 8181 já estava ocupada por outro
workspace e **não** foi usada em momento nenhum; nenhum processo de outro workspace foi
encerrado. As inspeções visuais com `impeccable shot` feitas **durante** a edição usaram uma
porta própria anterior, 8191, servindo a mesma pasta deste workspace; a validação e as doze
capturas entregues foram todas refeitas em 8193, depois da prova de identidade abaixo.)

Hash SHA-256 (16 primeiros dígitos), disco contra URL servida:

```
index.html   disco=ea4968917328a164  servido=ea4968917328a164  IGUAL
estilo.css   disco=0fc9650ff91953a7  servido=0fc9650ff91953a7  IGUAL
app.js       disco=364535d11b40e4c7  servido=364535d11b40e4c7  IGUAL

base/index.html = 0af67f276d435e84   (diferente, como esperado)
```

E de dentro do próprio navegador que validou e capturou:

```
{"url":"http://127.0.0.1:8193/resultado/index.html?cenario=dados",
 "sha256_16":"ea4968917328a164",
 "titulo":"Diagnóstico do veículo — OBD Livre (demonstração)"}
```

O hash lido pela página é o mesmo do arquivo em disco: a URL serve exatamente este `resultado/`.

### `scripts/verificar.mjs` (saída colada)

```
OK     desktop 1440x1000: 105/105 checagens
OK     mobile 390x844: 105/105 checagens
OK     ?cenario=carregando abre no estado certo
OK     ?cenario=vazio abre no estado certo
OK     ?cenario=erro abre no estado certo
OK     ?cenario=dados abre no estado certo

Total: 214/214 checagens passaram, 0 falharam.
```

**214/214, zero falhas — a mesma contagem da base.** JSON em `evidencias/H/verificacao.json`,
saída completa colada em `evidencias/H/verificacao-saida.txt` (extensão `.txt` porque o
`.gitignore` do repositório ignora `*.log` e a regra comum não deve ser alterada).

### Medidas no render (fatos, não julgamento)

Contraste de texto contra o fundo efetivamente computado, em 1440x1000:

| Elemento | Contraste |
|---|---|
| aviso de demonstração | 19,08:1 |
| veículo / situação da conexão / situação da leitura | 17,85:1 |
| valores de leitura (850 rpm, 13,8 V) | 15,60:1 |
| nota do `?cenario=` na faixa de demonstração | 8,65:1 |
| adaptador / rótulo "Situação da conexão" | 8,09:1 |
| mensagem de erro | 8,01:1 |
| aviso do detalhe da falha | 7,41:1 |
| legenda da tabela / marcas "Confirmada" e "Pendente" | 6,23:1 |
| rodapé | 5,75:1 |
| rótulo da leitura / unidade / cabeçalho da tabela | 5,50:1 |
| descrição da falha / rótulos do detalhe | 5,35:1 |

Menor contraste de texto medido: **5,35:1** (mínimo exigido para corpo: 4,5:1). Na base, o
`.nota` e o rodapé usavam `#444444` sobre branco = 9,7:1, e nenhum texto ficava abaixo de
4,5:1 — ou seja, a base já estava correta nesse ponto; o que mudou aqui foi o hover do botão
primário, que o detector pegou em 4,3:1 e subiu para 4,74:1.

Outras medidas:

- Requisições externas: **0** (`performance.getEntriesByType('resource')` filtrado por origem).
- Console: **vazio** depois de percorrer os quatro cenários, conectar/desconectar,
  iniciar/pausar e abrir/fechar os dois detalhes.
- 390px: `document.scrollWidth / clientWidth` = **390/390** — sem rolagem horizontal da página.
- A tabela rola dentro da própria área: **604px de conteúdo em 324px de área visível**.
- Leituras por linha em 390px: **2**.
- Controles com altura abaixo de 32px: **nenhum**.
- Folga inferior medida da faixa de demonstração: **16,0px** (o detector acusou "no inset").
- Anel de foco no controle alcançado por teclado: `rgb(20, 82, 196)`, `2px`.
- Comportamentos conferidos no navegador: pausar → "Pausada" / botão "Iniciar leitura" /
  valores permanecem na tela; desconectar → "Desconectado" / leitura "Parada" / botão de
  leitura `disabled` / estado vazio com "Conecte o adaptador para ver os dados."

### Detector da skill

```
impeccable detect --json resultado/index.html resultado/estilo.css resultado/app.js
→ []   (exit 0)
```

Saída em `evidencias/H/impeccable-detect.json`.

---

## 6. Tempo e passos

| Item | Valor |
|---|---|
| Início | 2026-12-06T01:34:30-03:00 |
| Fim | 2026-12-06T02:11:21-03:00 |
| Passadas de edição | 4 |
| Revisão automática da skill | sim (`impeccable detect`, 3 execuções) |
| Agente | Claude (Claude Code, worker do Orca) |
| Modelo | `claude-opus-5[1m]` — "Opus 5 (1M context)", como o ambiente informa |
| Esforço | ver abaixo |
| Node | v24.16.0 |
| Sistema | Windows 11 Pro 10.0.26300 |
| Commit base | `02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd` (confirmado com `git rev-parse HEAD`) |

**Esforço:** nem o prompt do runtime, nem o argv, nem o despacho da tarefa informam esforço.
Existe uma variável de ambiente `CLAUDE_EFFORT=high` no shell, mas ela não é o esforço
declarado pelo runtime para esta sessão e não vou tratá-la como tal. Registro:
**"não informado pelo ambiente"**, com a variável citada como observação.

**Tokens:** o ambiente não expõe contagem de tokens desta sessão. Não registro número.

### As quatro passadas

1. **Implementação completa** — HTML, CSS e JS reescritos a partir da base, depois de ler
   `SKILL.md`, `polish.md`, `craft-floor.md`, `operate.md`, `mode-operate.md` e de olhar o
   render incumbente com `impeccable shot`.
2. **Correções vindas do render** (`impeccable shot` nos quatro cenários, dois tamanhos):
   leituras em duas colunas no mobile, faixa de demonstração mais enxuta, afordância de
   rolagem na tabela, chips de código sem fundo.
3. **Correções vindas do detector**: contraste do hover primário, respiro da faixa, moldura
   duplicada da tabela.
4. **Último ajuste de corpo**: o menor texto da página era 11,4px (o `code` da nota de
   harness); subiu para 12,2px.

### Quanto veio da skill e quanto veio de julgamento próprio

- **Da skill, de forma direta e verificável:** a rota (`polish`, refinamento e não redesign);
  o modo (Operate) e o que ele autoriza e proíbe — uma família tipográfica, escala fixa em
  `rem`, cor contida, esqueleto no lugar de spinner, estado vazio que ensina, modal como
  último recurso, nada de reinventar afordância padrão; a lista de recusas da `craft-floor.md`
  (sem cards como estrutura de página, sem eyebrow, sem texto em degradê, sem barra lateral
  num canto arredondado, sem emoji como ícone, elevação declarada uma vez, raio 12–16px nos
  painéis); a exigência de tematizar as superfícies do navegador, que é o item que eu teria
  pulado; e os três achados do `detect`, dois dos quais viraram correção real.
- **De julgamento próprio:** a decisão de tirar o seletor de cenário de dentro do produto; a
  escolha de distinguir "Confirmada" de "Pendente" por forma e não por cor, para não
  contrabandear gravidade; a correção do estado vazio que mentia; o `tabindex="-1"` e o
  `role="group"`; a afordância de rolagem com camadas de fundo; e a classificação do terceiro
  achado do detector como falso-positivo, com medida no render para sustentar.

Observação separada de julgamento, como o briefing pede: *observação* é cada número do §5;
*julgamento* é, por exemplo, achar que a grade de quatro valores lê melhor que a linha
"rótulo valor unidade" da base — isso é opinião minha, fundamentada em hierarquia e em
varredura, e não está medido.

Não atribuo nota a esta variante e não a comparo com nenhuma outra.
