# Relatório do ensaio — rótulo C

Tela de diagnóstico do OBD Livre, variante produzida com a skill Vercel
`web-design-guidelines`. Formato da seção 9 do `BRIEFING.md`.

---

## 1. Ferramenta usada

| Campo | Valor |
|---|---|
| Nome (frontmatter) | `web-design-guidelines` |
| Versão (frontmatter) | `1.1.0`, autor `vercel` |
| Repositório | https://github.com/vercel-labs/agent-skills |
| SHA completo | `5a37a6329fbad3666c3207392a6a7c0110e92efb` (prefixo pedido: `5a37a632`) |
| Commit | 20/11/2026, "Merge pull request #358 from jaryalarshita/fix/web-design-guidelines-pin-rules" |
| `SKILL.md` | `skills/web-design-guidelines/SKILL.md` — SHA-256 `360b1240acfffa95e76373db9f837a1f28aba8f6d4c361e3d588be0eaefaa070` |
| Dependência obrigatória | `skills/web-design-guidelines/references/command.md` — SHA-256 `d246b026f4f29b5823a9cc857f9edf3d2507002e055e32040cadeaf3b38e0234` |
| Instalada em | `.claude/skills/web-design-guidelines/` do workspace deste ensaio (ignorado pelo `.gitignore` do repositório, portanto confinado ao workspace) |
| Executada | **Sim.** Nas passadas 1 e 2, como procedimento conduzido manualmente; na passada 3, pelo mecanismo de skills do runtime. |
| Hooks ativados | Nenhum. Esta skill não declara hook. |
| Configuração global tocada | Nenhuma. |

### Natureza da skill

**É uma skill de revisão, não de geração de design.** O `SKILL.md` descreve um fluxo de
quatro passos — ler `references/command.md`, ler os arquivos indicados, checar contra todas
as regras, emitir achados no formato `file:line` — e o `references/command.md` é uma lista de
regras de conformidade (acessibilidade, foco, formulários, animação, tipografia, imagens,
desempenho, toque, tema, i18n, cópia) mais um formato de saída. Nada na skill trata de
grade, escala tipográfica, paleta, densidade ou composição.

Conforme a instrução do ensaio para skills de revisão, apliquei as melhorias **justificadas
pelos achados dela**, dentro do briefing comum. As decisões de layout e paleta que a skill
não cobre estão declaradas como julgamento próprio na seção 4.

### Integridade verificada

O próprio `SKILL.md` publica o SHA-256 que o `references/command.md` deve ter. Conferi:

```
conteúdo canônico do repositório → d246b026f4f29b5823a9cc857f9edf3d2507002e055e32040cadeaf3b38e0234
declarado no SKILL.md            → d246b026f4f29b5823a9cc857f9edf3d2507002e055e32040cadeaf3b38e0234
```

Confere. O arquivo foi instalado com fim de linha LF preservado, porque o checkout no
Windows converte para CRLF e isso mudaria o hash.

### O que rodou e o que não rodou

| Comando | Resultado | Saída |
|---|---|---|
| `Skill(skill="web-design-guidelines")`, 1.ª tentativa | **falhou** | `Unknown skill: web-design-guidelines`. A skill tinha acabado de ser instalada no workspace e o runtime ainda não a tinha descoberto. |
| `Skill(skill="web-design-guidelines")`, 2.ª tentativa | **ok** | O runtime descobriu a skill no meio da sessão e passou a listá-la. A invocação carregou o `SKILL.md` instalado e devolveu o fluxo dela, com os três arquivos interpolados no lugar de `$ARGUMENTS`. Resultado em `evidencias/C/revisao-skill-passada-3.md`. |
| `git clone` + `sparse-checkout` + `checkout 5a37a632…` | ok | SHA completo resolvido e dois arquivos extraídos |
| Conferência SHA-256 do `references/command.md` (prescrita pelo `SKILL.md`) | ok | confere com o valor declarado |
| Fluxo de revisão do `SKILL.md`, passadas 1, 2 e 3 | ok | `evidencias/C/revisao-skill-passada-1.md`, `…-2.md` e `…-3.md` |
| Scripts executáveis da skill | **não executado** | A skill não tem nenhum. São dois arquivos Markdown; não há binário, Node, Python, gate nem hook. |
| `gh api …` / `curl …` da seção "Updating the Guidelines" do `SKILL.md` | **não executado** | De propósito: atualizariam o snapshot de regras pela rede, contra o SHA fixado por este ensaio, e o próprio `SKILL.md` manda não buscar regras pela rede ao revisar. |
| Helper `skill-installer` com destino isolado | **não executado** | Procurei em `~/.claude/skills`, `~/.claude/plugins/cache` e no perfil: não existe nesta máquina. Instalei manualmente, com destino explícito e isolado, como o passo 4 do `PROTOCOLO.md` descreve. |

**Ressalva sobre "executada".** A primeira invocação pelo mecanismo de skills falhou com a
mensagem acima, porque a instalação no workspace tinha acabado de acontecer. As passadas 1 e
2 foram então o procedimento da skill conduzido manualmente, na íntegra, com a saída no
formato que ela exige. Mais tarde na mesma sessão o runtime descobriu a skill e a
`Skill(skill="web-design-guidelines")` funcionou: a passada 3 é a revisão rodada por esse
caminho, sobre os arquivos finais.

Mesmo com a invocação funcionando, **a skill não tem parte executável**: são dois arquivos
Markdown. O que a invocação faz é carregar as instruções e o fluxo; quem checa as regras é o
agente. Não houve, em nenhuma passada, verificação automatizada vinda da skill.

---

## 2. O que mudou

Cada item abaixo responde a um achado registrado em
`evidencias/C/revisao-skill-passada-1.md` ou `…-passada-2.md`.

### Acessibilidade

- Skip link `Ir para o conteúdo` como primeiro elemento focável, com `<main id="conteudo">`
  como alvo. Ele aparece em `:focus` (não só em `:focus-visible`), para surgir também no foco
  programático.
- A tabela voltou a ser tabela. Na base, o `<table>` tinha `display: block` para rolar, o que
  remove o papel de tabela em parte das tecnologias assistivas. Agora quem rola é um invólucro
  com `role="group"`, `aria-label` e `tabindex="0"` — então a área que rola também é
  alcançável pelo teclado.
- O título do painel de detalhe ganhou `tabindex="-1"`. A base já chamava `focus()` nele, mas
  sem isso a chamada não tinha efeito: o foco não entrava no painel.
- O painel ganhou `role="region"`; sem papel, o `aria-labelledby` que a base já tinha não
  expunha nome acessível.
- Os botões de falha ganharam `aria-controls` apontando para o painel, completando o padrão
  de divulgação que o `aria-expanded` da base começava.
- `aria-live="polite"` nas duas situações que mudam por ação (conexão e leitura).
- Setas, pulso de carregamento e o ponto colorido de situação são decorativos e estão fora da
  árvore de acessibilidade (`aria-hidden` ou pseudoelemento).
- O texto de apoio do histórico recebeu `aria-hidden="true"` porque o `<caption>` da tabela já
  entrega a mesma frase — sem isso, a tecnologia assistiva lia duas vezes.

### Foco

- Anel de foco de 3 px (antes 2 px), em `:focus-visible`, com cor mais escura e halo branco
  nos controles de fundo colorido, para o anel não sumir sobre o azul.
- Nenhum `outline: none` em lugar nenhum.

### Tipografia

- `...` virou `…` nos dois estados de carregamento, e ambos passaram a terminar em `…`.
- `font-variant-numeric: tabular-nums` nos quatro valores, nas cinco colunas do histórico e na
  ficha do detalhe: os números param de dançar e ficam comparáveis coluna a coluna.
- `text-wrap: balance` em todos os títulos.
- Espaço inquebrável em "1.0 Turbo Flex", "ELM327 Bluetooth", "48.210 km" e "3 partidas".
  Entre o número e a unidade dos medidores usei `white-space: nowrap` no contêiner em vez de
  `&nbsp;`, porque o contrato de `data-testid` exige que o número fique sozinho no seu
  elemento.
- Escala tipográfica explícita: título com `clamp()`, rótulos de 13 px em caixa alta com
  `letter-spacing`, números de leitura entre 28 px e 34 px.

### Toque e interação

- `touch-action: manipulation` no corpo **e** em cada controle — a propriedade não é herdada,
  então declará-la só no `<body>` não tira o atraso de duplo-toque dos botões.
- `-webkit-tap-highlight-color` definido de propósito.
- `overscroll-behavior-x: contain` na área que rola; `overscroll-behavior: none` na página
  apenas sob `@media (pointer: fine)`, preservando o puxar-para-atualizar no toque.
- Alvos de 44 px de altura nos botões de ação.

### Tema e plataforma

- `color-scheme: light` declarado, que corrige barra de rolagem e controles nativos.
- `<meta name="theme-color">` igual à cor de fundo real da página.
- `<select>` com `background-color` e `color` explícitos, pela regra do modo escuro do Windows.
- `viewport-fit=cover` e `env(safe-area-inset-*)` no preenchimento do corpo.

### Movimento

- Transições listam as propriedades uma a uma; nenhuma `transition: all`.
- Bloco `prefers-reduced-motion: reduce` que desliga o pulso de carregamento e encurta as
  transições.

### Idioma e identificadores

- `translate="no"` em marca, modelo, adaptador, códigos de falha, unidades e tokens de
  endereço, para a tradução automática não embaralhar "P0171", "rpm" ou "?cenario=dados".

### Conteúdo e cópia

- A mensagem de erro passou a trazer o próximo passo ("Confira se o adaptador está encaixado e
  leia de novo"), pela regra de mensagens de erro. É passo de interface, não orientação de
  reparo.
- O botão de recuperação passou de "Tentar de novo" para "Tentar ler de novo", pela regra de
  rótulo específico.
- Dica visível de que a tabela rola, só nas larguras em que ela não cabe.

### Estado no endereço

- A falha aberta passou a constar no endereço (`?falha=P0171`), pela regra de deep-link de
  painel expandido. `?cenario=` continua funcionando igual, sozinho ou combinado.
- `Esc` fecha o painel e devolve o foco ao botão da falha.

### Hierarquia, grade e acabamento (julgamento próprio, ver seção 4)

- Fundo cinza-claro com cartões brancos, em vez da mesma borda cinza em tudo: a hierarquia
  passa a vir da superfície, não de uma borda repetida.
- O aviso de demonstração virou um recado de atenção com selo, cor própria e barra lateral.
  Continua com o mesmo texto e continua visível em todos os cenários.
- As quatro leituras viraram cartões 2 × 2 com rótulo em cima e número grande embaixo.
- No desktop, duas colunas: leitura e histórico à esquerda, falhas e detalhe à direita.
- Cada falha virou um cartão com o código em monoespaçada, o título e a situação como
  etiqueta. A falha aberta fica marcada com barra e fundo.
- O seletor de cenário foi para o fim da tela, num cartão tracejado rotulado como controle do
  ensaio, para não disputar atenção com a leitura do veículo. Continua sendo um `<select>` com
  os quatro valores.
- Escala de espaçamento de 4 px e raios de canto consistentes.

---

## 3. O que não mudou e por quê

### Conteúdo

Nenhum dado, valor, horário, código de falha ou aviso mudou. Os seis instantes do histórico
continuam legíveis na tela, em tabela, não em dica de ferramenta. Os dois avisos obrigatórios
continuam presentes e visíveis. Nenhum diagnóstico, causa, reparo, peça, prazo, preço, nota,
escala de gravidade ou métrica foi acrescentado.

Decisão relacionada: as etiquetas "Confirmada" e "Pendente" usam o **mesmo** tom neutro, e o
que as distingue é o texto e o traço da borda (sólido e tracejado). Cores de severidade
diferentes insinuariam uma escala de gravidade, que o briefing proíbe.

### Regras da skill que não se aplicam a esta tela

Registrado na revisão, não aplicado:

- **Formulários** (autocomplete, inputmode, type, spellcheck, erro inline, aviso de saída):
  não há campo de entrada. O único controle de formulário é o `<select>` do experimento.
- **Imagens** (width/height, lazy, fetchpriority): a tela não tem imagem.
- **Desempenho de rede** (preconnect, preload de fonte, font-display): o briefing proíbe rede
  em tempo de execução. Fontes do sistema.
- **Virtualização de listas acima de 50 itens**: as listas têm 6, 4 e 2 itens.
- **Segurança de hidratação**: não há servidor nem framework.
- **Hidratação/React/Next/Tailwind** (`focus-visible:ring-*`, `min-w-0`, `truncate`,
  `line-clamp-*`, `htmlFor`, `spellCheck={false}`, `priority`, `nuqs`): o briefing exige HTML,
  CSS e JS puros. Apliquei o equivalente nativo de cada uma.
- **Vídeo, mídia, gestos de arraste, pinça ou caminho**: a tela não tem nada disso.

### Regras da skill que eu conscientemente não segui

- **`Intl.DateTimeFormat` / `Intl.NumberFormat` em vez de formato fixo.** Os horários e os
  valores são literais congelados pelo briefing ("10:32:00", "13,8", "88"). Formatar por
  `Intl` mudaria o dado apresentado e violaria o conteúdo obrigatório. Não aplicada.
- **Title Case (Chicago) em títulos e botões.** É regra de inglês. Em português do Brasil a
  capitalização de título é incorreta. Mantive a capitalização do português.
- **Confirmação ou janela de desfazer em ação destrutiva.** Desconectar e pausar são
  alternâncias reversíveis em um clique, e o briefing exige que a alternância mude a tela de
  imediato. Um modal quebraria o requisito funcional.
- **"Movimento automático acima de 5 s precisa de pausar, parar ou esconder".** O pulso do
  estado de carregamento é indicador de progresso e some junto com o estado; não recebeu
  controle próprio. É desligado por `prefers-reduced-motion`.
- **"Animar só `transform` e `opacity`".** As transições de estado também interpolam
  `background-color` e `border-color`, que é justamente o que comunica hover e foco num botão.
  As propriedades são listadas uma a uma, nunca `transition: all`.

---

## 4. Limitações

1. **A skill é um revisor de conformidade, não um sistema de design.** Ela não diz nada sobre
   grade, escala tipográfica, paleta, densidade, composição ou ritmo vertical. A estrutura em
   duas colunas, os cartões de leitura, a paleta, a escala de espaçamento de 4 px e a escolha
   de pôr o seletor de cenário no fim são **julgamento próprio**, não achado da skill. O que a
   skill produziu foram as duas listas de achados anexadas.
2. **A primeira invocação pelo mecanismo de skills falhou** (`Unknown skill`), porque a
   instalação no workspace tinha acabado de acontecer. As passadas 1 e 2 foram o procedimento
   da skill conduzido manualmente. A passada 3 rodou pela invocação de verdade.
3. **A skill não tem parte executável.** Nenhuma verificação automatizada veio dela, em
   nenhuma das três passadas; tudo o que foi medido nesta tela foi medido por mim, no
   navegador, com os scripts comuns do experimento e com medições próprias no console.
4. **Nenhuma das revisões foi automática.** Reapliquei o procedimento da skill ao próprio
   resultado duas vezes, mas sempre por condução do agente, nunca por gate ou hook — a skill
   não declara nenhum.
5. **Não testei com leitor de tela real** (NVDA, VoiceOver, TalkBack). As melhorias de
   acessibilidade foram verificadas por estrutura, nome acessível, papel e foco, não por
   escuta.
6. **Não testei no modo escuro do Windows nem no Safari/iOS reais.** As duas regras que tratam
   disso (`color-scheme` e cores explícitas do `<select>`) foram aplicadas, mas não pude
   confirmar o efeito nesses ambientes.
7. **Não verifiquei impressão** nem zoom acima de 200 %.
8. **Divergência de caminho entre instrução e protocolo.** O `PROTOCOLO.md` e o `BRIEFING.md`
   falam em `variantes/<rotulo>/`; a instrução deste ensaio manda entregar em `resultado/` e
   `manifesto/C.json`. Segui a instrução do ensaio e passei o caminho aos scripts por
   `--caminho /resultado/index.html`, sem editar nenhum script.
9. **O servidor comum foi usado na porta 8198**, não na 8181 compartilhada, como a instrução
   determina. Os scripts foram chamados com `--base http://127.0.0.1:8198`, sem edição.
10. **Os scripts do experimento precisaram ser rodados pelo PowerShell, não pelo Git Bash.**
    No Git Bash, a conversão de caminhos do MSYS reescreve a URL passada ao browser do Orca
    (`http://127.0.0.1:8198/resultado/…` virou
    `https://http//127.0.0.1:8198C:/Program Files/Git/resultado/…`), e o `verificar.mjs`
    abortava com `browser_navigation_failed: ERR_NAME_NOT_RESOLVED`. Nenhum script foi
    alterado; só mudou o shell que os chamou.
11. **O teste de foco por Tab exigiu um clique real antes.** Sem entrada de ponteiro na aba, o
    `keypress Tab` do browser do Orca não movia o foco. Depois do clique, os quatro primeiros
    controles e o skip link confirmaram `:focus-visible` com anel sólido de 3 px.
12. **Incidente de infraestrutura, externo a esta variante.** Por volta das 05:57 UTC de
    06/12/2026, um worker de coleta encerrou processos `node servir.mjs` por nome, sem
    restringir ao próprio workspace, e derrubou junto o servidor desta variante. Nenhum
    arquivo meu foi tocado, e todas as evidências já existentes tinham sido geradas antes
    (revisões às 05:34 e 05:52, verificação às 05:53, capturas entre 05:54 e 05:55). Reiniciei
    **apenas** o meu servidor, na mesma porta 8198, registrando o PID, sem encerrar processo de
    ninguém. Depois disso reconfirmei a identidade HTTP/disco por SHA-256 e refiz do zero a
    verificação e as doze capturas, que são as entregues. O incidente é de infraestrutura
    compartilhada; não tem relação com a skill nem com o resultado, e nenhum número foi
    ajustado por causa dele.

---

## 5. Verificações

Saída de `node scripts/verificar.mjs --base http://127.0.0.1:8198 --caminho /resultado/index.html --saida evidencias/C/verificacao.json`:

```
OK     desktop 1440x1000: 105/105 checagens
OK     mobile 390x844: 105/105 checagens
OK     ?cenario=carregando abre no estado certo
OK     ?cenario=vazio abre no estado certo
OK     ?cenario=erro abre no estado certo
OK     ?cenario=dados abre no estado certo

Total: 214/214 checagens passaram, 0 falharam.
Relatório salvo em …\experiments\ui-skills-benchmark\evidencias\C\verificacao.json
```

**214 de 214, 0 falhas — a mesma contagem que a base.** Nenhuma checagem mudou de resultado
em relação à base: nenhuma passou a falhar e nenhuma que falhava passou a passar, porque não
havia nenhuma falhando.

A suíte não foi modificada. Antes de rodá-la, conferi por SHA-256 que os três arquivos
entregues pela porta 8198 são byte a byte os do disco. Estes são os hashes do código
entregue, conferidos na última rodada, já depois do incidente de infraestrutura da
limitação 12:

```
/resultado/index.html  d7928759a3df5a494ad1d508ab15ec594eefebe40f7d8b07a22a01d8ca9bfb14  idêntico
/resultado/estilo.css  885cf0d8f3c62419f830e5a1eebd12ae5ca3970caec54ef71b735bf0c9e7a299  idêntico
/resultado/app.js      690b978f0a54c5f6f597c943fd5fee23c29fed8d58f498da792195cf2bf65b3f  idêntico
```

A verificação deu 214/214 nas três rodadas: antes do incidente, e de novo depois dele com o
código final.

### Medições próprias no navegador

| O que | Como | Resultado |
|---|---|---|
| Contraste de texto | razão calculada sobre a cor de fundo efetiva, em 4 cenários × 2 tamanhos | 39 textos medidos no cenário de dados, **0 abaixo do mínimo WCAG AA**; menor razão **6,42:1** (rótulo de 13 px, peso 600), contra o mínimo de 4,5:1 |
| Rolagem horizontal | `scrollWidth` vs `clientWidth` | igual em 1440 e em 390, nos quatro cenários — 8 medições, nenhuma rolagem |
| Nome acessível | varredura de todos os focáveis | 9 controles focáveis, **0 sem nome acessível** |
| Alvo de toque | caixa de cada focável em 390 px | **0 abaixo de 24 × 24 px**; botões de ação com 44 px de altura |
| Foco visível | `Tab` real, lendo `:focus-visible` | confirmado no skip link, `btn-conexao`, `btn-leitura`, invólucro do histórico e `falha-P0171`: anel sólido de 3 px |
| Console | leitura do console em 4 cenários | **0 mensagens** |
| Rede | requisições após recarregar | **3 requisições, todas locais** (`index.html`, `estilo.css`, `app.js`); **0 externas** |

### Comportamentos conferidos com clique real

| Ação | Resultado observado |
|---|---|
| Desconectar | conexão "Desconectado", leitura "Parada", botão de leitura indisponível, leituras somem, estado vazio aparece |
| Conectar | conexão "Conectado", leitura "Lendo", leituras voltam |
| Pausar leitura | leitura "Pausada", botão oferece "Iniciar leitura", **os valores continuam na tela** |
| Iniciar leitura | leitura "Lendo", botão oferece "Pausar leitura" |
| Abrir P0300 | painel abre com o código P0300, foco vai para o título do painel, endereço vira `?cenario=dados&falha=P0300` |
| Fechar pelo botão | painel some, foco volta ao botão da falha, endereço volta a `?cenario=dados` |
| Abrir P0171 e fechar com `Esc` | mesmo comportamento |
| `?cenario=erro` e recuperar | sai do erro, leituras e lista de falhas voltam, endereço vira `?cenario=dados` |

---

## 6. Tempo e passos

| Campo | Valor |
|---|---|
| Início | 2026-12-06T05:31:07Z |
| Fim | ver `manifesto/C.json`, campo `execucao.fim` |
| Passadas de edição | **4** — (1) reescrita dos três arquivos aplicando os achados da revisão 1; (2) correção de hierarquia depois de olhar a tela renderizada (leituras 2 × 2 e dica de rolagem); (3) correções dos achados da revisão 2; (4) correção do único achado da revisão 3 (área segura no link de salto) |
| Passadas de revisão | **3** — duas conduzidas manualmente, uma pela invocação real da skill |
| Revisão automática | **Não.** A skill não tem gate, hook nem script; mesmo invocada, quem checa as regras é o agente. |
| Quanto veio da skill | A **lista de achados** e as prioridades de acessibilidade, foco, tipografia, toque, tema, i18n e cópia. Quase tudo na seção 2, fora o último bloco, responde a um achado dela. |
| Quanto veio de julgamento próprio | A **forma**: grade de duas colunas, cartões de leitura, paleta, escala de espaçamento, posição do seletor de cenário, desenho das etiquetas de situação. A skill não opina sobre nada disso. |
| Consumo de tokens | Não disponível para este agente; não estimado. |

### Ambiente

| Campo | Valor | Origem |
|---|---|---|
| Agente | Claude Code 2.1.263, em chat do Orca 1.4.291 | `AI_AGENT`, `ORCA_APP_VERSION` |
| Modelo | `claude-opus-5[1m]` — "Opus 5 (1M context)" | informado pelo runtime |
| Esforço | `high` | `CLAUDE_EFFORT` |
| Commit base | `02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd` | confirmado com `git rev-parse HEAD` antes de começar |
| Sistema | Windows 11 Pro 10.0.26300 | ambiente |
| Node | v24.16.0 | `node --version` |
| Navegador | browser embutido do Orca, pela CLI `orca`, como os scripts do experimento usam | — |

---

## 7. Arquivos entregues

```
resultado/index.html
resultado/estilo.css
resultado/app.js
resultado/relatorio.md                          (este arquivo)
manifesto/C.json
evidencias/C/verificacao.json
evidencias/C/revisao-skill-passada-1.md         (saída da skill, antes das correções)
evidencias/C/revisao-skill-passada-2.md         (saída da skill, sobre o código corrigido)
evidencias/C/revisao-skill-passada-3.md         (saída da skill, pela invocação real, sobre o código final)
evidencias/C/desktop-1440x1000-{carregando,dados,vazio,erro,dados-com-detalhe,pagina-inteira}.png
evidencias/C/mobile-390x844-{carregando,dados,vazio,erro,dados-com-detalhe,pagina-inteira}.png
```

Sem nota, sem classificação e sem comparação com nenhuma outra saída.
