# Coleta e integridade — 6 de 8 variantes

Relatório da coleta dos ensaios concluídos e da verificação de integridade. **Sem avaliação, sem
nota, sem vencedor.** Nenhum resultado foi alterado: o que está em `coleta/` é cópia exportada
do commit de cada ensaio.

Gerado a partir de `apresentacao/coleta.json`, que é produzido por
`node apresentacao/scripts/coletar.mjs`.

---

## Situação

| Letra | Estado | Workspace | Commit | Checagens | Capturas |
|---|---|---|---|---|---|
| A | coletado | `ensaio-ui-taste` | `8f7acd5` | 214/214 | 12/12 |
| B | coletado | `ensaio-ui-jakub` | `3e1ae02` | 214/214 | 12/12 |
| C | **pendente** | — | — | — | — |
| D | **pendente** | — | — | — | — |
| E | coletado | `ensaio-ui-uiux` | `ae324d6` | 214/214 | 12/12 |
| F | coletado | `ensaio-ui-anthropic` | `b259314` | 214/214 | 12/12 |
| G | coletado | `ensaio-ui-controle` | `d76120c` | 214/214 | 12/12 |
| H | coletado | `ensaio-ui-impeccable` | `29d1295` | 214/214 | 12/12 |

Os workspaces de C e D **não foram lidos** e seus agentes não foram consultados.

## Integridade — tudo passou

Para os seis ensaios coletados, confirmado com `git` contra o commit base
`02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd`:

- **Ancestralidade:** todos descendem do commit base, cada um com exatamente 1 commit à frente.
- **Arquivos comuns intactos:** nenhum ensaio tocou `base/`, `BRIEFING.md`, `PROTOCOLO.md`,
  `scripts/`, `FONTES.md`, `fontes/` ou `manifesto/manifesto.schema.json`.
- **Escopo:** nenhum arquivo alterado fora de `experiments/ui-skills-benchmark/`.
- **Manifestos:** os oito campos obrigatórios presentes em todos; rótulo correto; `commitBase`
  igual ao da base; `limitacoes` nunca vazio; os números declarados batem com o
  `verificacao.json` entregue.
- **Evidências:** as doze capturas padronizadas presentes em todos os seis.

Os números de verificação **não foram reproduzidos**: cada ensaio entregou o `verificacao.json`
gerado pela suíte comum, com data e divisão por tamanho (105 desktop + 105 mobile + 4 cenários
por URL = 214). Não havia lacuna nem contradição que justificasse rerodar a mesma suíte.

## Discrepâncias registradas

1. **Esforço do modelo.** Cinco ensaios registram `não informado pelo ambiente`; **G registra
   `high`, lido da variável `CLAUDE_EFFORT`**. O modelo é o mesmo nos seis
   (`claude-opus-5[1m]`), e o agente é Claude em todos. Fica registrado que o esforço efetivo só
   foi confirmado em um dos seis, não que ele tenha sido diferente.
2. **Ativação formal da skill.** Só F registra tentativa de ativação pelo Skill tool, e ela
   **falhou** (`Unknown skill: frontend-design`, porque o registro de skills é carregado na
   abertura da sessão e a instalação isolada é posterior). Os outros cinco não registram
   tentativa. A falha não foi escondida nem corrigida.
3. **Tema.** B e E respondem ao modo escuro do sistema (`prefers-color-scheme: dark` no CSS);
   A, F, G e H fixam o tema claro. O ambiente de captura estava em modo escuro, então B e E
   aparecem escuras nas capturas nativas. **É decisão de cada resultado, no mesmo ambiente.**
   Nenhum token foi injetado e nenhum estilo foi mudado para igualar o tema.
4. **Capturas auxiliares de E.** `modo-claro/desktop-1440x1000-dados-pagina-inteira.png` e
   `modo-claro/mobile-390x844-dados-pagina-inteira.png` são identificadas como **modificadas**,
   ficam fora da comparação principal e não substituem as padronizadas.
5. **Pastas de evidência com nome diferente.** A e G gravaram em `evidencias/resultado/`;
   B, E, F e H em `evidencias/<letra>/`. A coleta normaliza isso em
   `coleta/<letra>/evidencias/`; o original de cada ensaio não foi tocado.

## Como cada ferramenta foi aplicada

Detalhe e evidência em [`classificacao-aplicacao.json`](classificacao-aplicacao.json). Resumo:

| Letra | Como foi aplicada | Ativação formal pelo Skill tool |
|---|---|---|
| A | runtime da skill executado (10 scripts próprios, com logs) | não registrada pelo ensaio |
| B | **workflow textual aplicado** — a skill é só Markdown, não há runtime | não registrada pelo ensaio |
| E | runtime da skill executado (13 execuções de `search.py` e afins) | não registrada pelo ensaio |
| F | **workflow textual aplicado** — o commit da skill só tem SKILL.md e LICENSE.txt | **falhou** (`Unknown skill: frontend-design`) |
| G | sem ferramenta (controle) | não se aplica |
| H | runtime da skill executado (5 comandos do binário) | não registrada pelo ensaio |

Os três níveis — **runtime executado**, **workflow textual aplicado** e **documentação apenas
consultada** — são categorias distintas e **não formam escala de qualidade**. Uma skill de texto
não é pior por não ter programa, e rodar um programa não garante resultado melhor. Nenhuma letra
está no nível "documentação apenas consultada".

## Limitações que os ensaios relataram

- **A (gate da ferramenta).** O gate terminou com **33 FAIL abertos**
  (`coleta/A/evidencias/taste-skill/gate.txt`). As falhas cobram estruturas de landing page — por
  exemplo, o hero ocupando a primeira tela sozinho — incompatíveis com o briefing de painel de
  diagnóstico. O resultado não foi alterado para satisfazer o gate.
- **H (cobertura parcial).** O detector foi executado à mão. Os hooks da skill não foram
  ativados e os subagentes dela não rodaram.
- **E (paleta).** Os pares de cor da paleta gerada pela skill precisaram de correção pelo
  executor.
- **B (verificações de ambiente).** Três checagens que a própria skill pede ficaram como
  falharam por limite de ambiente, não por falha da skill: reexecutar animações a 1/10 da
  velocidade, conferir o indicador de foco renderizado e emular
  `prefers-color-scheme` / `prefers-reduced-motion` / `prefers-contrast`.
- **F (tipografia de Windows).** As capturas usam Bahnschrift e Constantia, que existem no
  Windows 11. Em macOS e Linux a tela cai na cadeia de reserva, e isso não foi verificado.
  F também entregou `app.js` idêntico ao da base.

## Um problema do briefing, não das variantes

O briefing exige, como conteúdo obrigatório, o aviso fixo **"Dados de demonstração. Nenhum
veículo está conectado."** — e, ao mesmo tempo, que a tela mostre **"Situação da conexão:
Conectado"** no cenário `dados`, com valores simulados chegando.

As duas frases se contradizem na mesma tela. Isso vem do briefing, escrito nesta preparação, e
**não é falha de nenhuma variante**: todas foram obrigadas a manter as duas. Fica registrado
aqui para que a avaliação não penalize ninguém por isso, e para corrigir o briefing numa
eventual segunda rodada.

## Comparações que não valem

- **Velocidade.** Tempo total de worker não compara nada: a máquina rodou vários ensaios em
  paralelo.
- **Medições de contraste e acessibilidade.** Cada ensaio mediu o que quis medir, com cobertura
  diferente. Valem como reportadas/medidas por quem executou, atribuídas a ele, e **não formam
  ranking numérico** — as amostras não são as mesmas.
- **"Passou nos testes".** Os seis passaram 214/214 na mesma suíte. Isso diz que o conteúdo e o
  comportamento foram preservados, e **nada** sobre qualidade visual.
