# Fontes candidatas, fixadas por SHA

Levantado em **2026-12-06**, direto da API do GitHub de cada repositório oficial. Nenhuma
informação veio de blog, ranking, lista de "melhores skills" ou cópia de terceiros. Os dados
em formato de máquina estão em [`fontes/fontes.json`](fontes/fontes.json).

O número de estrelas de cada repositório foi deliberadamente **omitido**: popularidade não é
critério deste experimento, e registrá-la aqui só induziria o avaliador.

Nenhuma skill foi instalada ou executada nesta etapa de preparação. O que está escrito abaixo
sobre runtime e scripts vem da leitura dos SKILL.md e da listagem das árvores no SHA fixado —
está explicitamente marcado quando é leitura e não execução.

---

## Como obter uma fonte no SHA fixado

Sempre pelo SHA, nunca por `main`:

```sh
git clone --filter=blob:none https://github.com/<dono>/<repo>.git <pasta>
git -C <pasta> checkout <sha>
```

Ou, sem clone:

```sh
gh api repos/<dono>/<repo>/tarball/<sha> > fonte.tar.gz
```

---

## 1. Impeccable

| | |
|---|---|
| Repositório | https://github.com/pbakaus/impeccable |
| SHA | `2c8eadfe116fd49e53ac8bc7e0b90495758335e5` (main, 2026-12-06T00:46:20Z) |
| Licença | Apache-2.0 |
| Skill | `impeccable`, versão **4.13.1** |
| SKILL.md | `.claude/skills/impeccable/SKILL.md` |
| Tipo | orientação + scripts |

Recursos necessários (63 arquivos sob a pasta da skill):

- `.claude/skills/impeccable/reference/` — 56 referências carregadas sob demanda
  (`new-work.md`, `critique.md`, `critique-rubric.md`, `craft-floor.md`, `audit.md`, `polish.md`,
  `typeset.md`, `layout.md`, `live.md`, entre outras).
- `.claude/skills/impeccable/scripts/impeccable` e `impeccable.cmd` — launcher.
- `.claude/skills/impeccable/scripts/command-metadata.json`, `data/font-index.json`,
  `live-browser*.js`, `modern-screenshot.umd.js`, `engine-checksums.txt`, `VERSION`.
- `.claude/agents/impeccable-*.md` — cinco subagentes (produtor de assets, documentador,
  revisor de acabamento, aplicador de edição manual, revisor de motion). Há fallback em
  `reference/degraded/` quando não há ferramenta de subagente.

Pontos de atenção reais:

- O SKILL.md manda rodar `<skill-base-dir>/scripts/impeccable context` **uma vez por sessão** e
  verificar o resultado renderizado com `impeccable shot <página>`. O launcher executa um binário
  autocontido que vem junto ou **é baixado na primeira execução** — exige rede e permissão de
  execução. Não exige Node.
- Em shell Windows sem `sh`, o SKILL.md manda usar `scripts/impeccable.cmd`.
- O repositório traz `.claude/settings.json` com hooks próprios (`SessionStart`,
  `PostToolUse` em `Edit|Write`, `Stop`) que chamam `impeccable hook`. **Só podem existir no
  escopo do workspace da variante.**
- Também é distribuído como plugin (`.claude-plugin/plugin.json`, `marketplace.json`), e o
  repositório mantém cópias da mesma skill para outros agentes (`.agents/`, `.codex/`,
  `.cursor/`, `.gemini/`, …). A cópia canônica para este experimento é a de `.claude/`.

## 2. Jakub Krehel — `better-interface`

| | |
|---|---|
| Repositório | https://github.com/jakubkrehel/skills |
| SHA | `672ae44ace6aaed65b86cbb1e2fd6fbea0e79578` (main, 2026-11-19T04:11:30Z) |
| Licença | MIT |
| Skill de entrada | `better-interface` |
| SKILL.md | `skills/better-interface/SKILL.md` |
| Tipo | revisora, só Markdown, sem runtime |

Dependências que o próprio SKILL.md declara e roteia:

| Skill | Arquivos |
|---|---|
| `skills/better-interface/` | 3 (inclui `review-format.md`) |
| `skills/better-layout/` | 5 |
| `skills/better-typography/` | 9 |
| `skills/better-colors/` | 9 |
| `skills/better-accessibility/` | 9 |
| `skills/better-ui/` | 5 |
| `skills/better-writing/` | 4 |
| `skills/better-motion/` | 10 |

Ponto de atenção: `better-interface` só orquestra e consolida um relatório ranqueado. Ela não
implementa as correções; a implementação fica com o agente. Isso precisa aparecer na avaliação
de cobertura efetiva.

## 3. Taste Skill

| | |
|---|---|
| Repositório | https://github.com/Leonxlnx/taste-skill |
| SHA | `952435f63acece7d2fcb4b4d3c1786c1c43603e0` (main, commit de 2026-11-26T23:58:09Z) |
| Licença | MIT |
| Skill | **`design-taste-frontend`**, versão **tasteskill 2.5.1** |
| SKILL.md | `skills/taste-skill/SKILL.md` |
| Tipo | orientação + scripts + gate automático |

Recursos necessários: `skills/taste-skill/references/` (22), `skills/taste-skill/scripts/` (12:
`gate.mjs`, `start.mjs`, `shoot.mjs`, `consistency.mjs`, `copy-lint.mjs`, `effects.mjs`,
`icons.mjs`, `moments.mjs`, `perf.mjs`, `photos.mjs` e dois templates HTML),
`skills/taste-skill/assets/` (1594 arquivos) e `skills/taste-skill/library/` (2).
O repositório inteiro tem 1665 arquivos.

Pontos de atenção reais:

- **O nome da skill não é o nome da pasta**: a pasta é `taste-skill`, a skill se chama
  `design-taste-frontend`. Instalar com o nome errado quebra o hook dela, que procura
  `.claude/skills/design-taste-frontend/scripts/gate.mjs`.
- O frontmatter declara um **hook `Stop`** que executa `scripts/gate.mjs` (Node) com timeout de
  600 s. Instalar a skill ativa esse hook. Ele só pode existir no escopo do workspace da variante.
- O README antigo do repositório descreve versões anteriores; a fonte de verdade é o SKILL.md
  no SHA acima.
- A descrição da própria skill é de páginas de empresa, landing pages e sites de produto. A tela
  deste experimento é uma tela de operação. Se houver desencaixe de escopo, **registrar**; não
  substituir por outra skill.

## 4. UI UX Pro Max

| | |
|---|---|
| Repositório | https://github.com/nextlevelbuilder/ui-ux-pro-max-skill |
| SHA | `d13dcbe5d2ebc8c31b9bc140614fe3ca55e2634f` (main, 2026-12-05T13:06:20Z) |
| Licença | MIT |
| Skill | `ui-ux-pro-max` |
| SKILL.md | `.claude/skills/ui-ux-pro-max/SKILL.md` |
| Tipo | orientação + base de dados pesquisável + scripts |

Recursos necessários (89 arquivos sob a pasta da skill):

- `data/` — CSVs de estilos, paletas de produto, pares tipográficos, ícones, motion, tipos de
  gráfico, 141 guidelines de UX e 23 stacks.
- `references/quick-reference.md` e `references/pro-rules.md`.
- `scripts/search.py`, `core.py`, `design_system.py`, `preview.py`, `reasoning_contract.py`.

Pontos de atenção reais:

- Runtime é **Python 3** (a máquina tem 3.13.14).
- Copiar só o SKILL.md deixa a skill sem os dados que ela pesquisa. O ensaio precisa da pasta
  completa.
- O mesmo repositório traz outras skills (`design`, `design-system`, `ui-styling`, `brand`,
  `banner-design`, `slides`). **Não são dependências obrigatórias** da `ui-ux-pro-max`; o ensaio
  usa apenas `ui-ux-pro-max` com seus próprios `data/`, `references/` e `scripts/`.

## 5. Anthropic `frontend-design`

| | |
|---|---|
| Repositório | https://github.com/anthropics/skills |
| SHA | `c82f95bc9d46711013adb11f692bcd915f559ce0` (main, 2026-12-04T17:28:56Z) |
| Licença | não declarada no repositório; a skill traz `LICENSE.txt` própria |
| Skill | `frontend-design` |
| SKILL.md | `skills/frontend-design/SKILL.md` |
| Tipo | orientação pura, sem runtime |

A pasta tem apenas dois arquivos: `SKILL.md` e `LICENSE.txt`.

Ponto de atenção: o texto pede identidade visual distintiva e aceita risco estético. Numa tela
de operação isso pode entrar em tensão com a proibição de inventar conteúdo. O conflito deve
ser registrado no relatório da variante, não resolvido inventando dado.

## 6. Vercel `web-design-guidelines`

| | |
|---|---|
| Repositório | https://github.com/vercel-labs/agent-skills |
| SHA | `5a37a6329fbad3666c3207392a6a7c0110e92efb` (main, 2026-11-20T19:19:46Z) |
| Licença | não declarada pela API do repositório |
| Skill | `web-design-guidelines`, versão **1.1.0**, autor `vercel` |
| SKILL.md | `skills/web-design-guidelines/SKILL.md` |
| Tipo | revisora (checklist de conformidade), sem runtime |

**Referência local obrigatória:** `skills/web-design-guidelines/references/command.md`. O próprio
SKILL.md manda lê-la como primeiro passo. O SKILL.md sozinho tem 2 KB e praticamente nenhum
conteúdo de regra — sem a referência o ensaio fica vazio.

Ponto de atenção: é uma revisão de conformidade, não um gerador de design. A implementação das
correções fica com o agente.

## 7. Emil Kowalski — `emil-design-eng`

| | |
|---|---|
| Repositório | https://github.com/emilkowalski/skills |
| SHA | `f2a50de0df80919bea4a498af1c7d2b38bce5ebf` (main, 2026-12-02T15:34:16Z) |
| Licença | MIT |
| Skill | `emil-design-eng` |
| SKILL.md | `skills/emil-design-eng/SKILL.md` (arquivo único, 28 KB) |
| Tipo | orientação pura, sem runtime |

Recurso condicional: `skills/review-animations/SKILL.md` e
`skills/review-animations/STANDARDS.md` — **só** se a variante introduzir animação.

Pontos de atenção reais:

- O SKILL.md instrui o agente a responder apenas uma frase de apresentação quando a skill é
  invocada sem pergunta. O executor precisa invocá-la **já com a tarefa**, ou perde uma rodada.
- O repertório é de polimento de componente e interação (press, hover, popover, tooltip, drag).
  Parte dele não se aplica a esta tela. A cobertura efetiva precisa ser registrada.

---

## Resumo por tipo

| Fonte | Orienta | Revisa | Tem script | Runtime | Hook próprio |
|---|:--:|:--:|:--:|---|:--:|
| Impeccable | sim | sim | sim | binário autocontido, baixado na 1ª execução | sim |
| Jakub Krehel | sim | sim | não | — | não |
| Taste Skill | sim | sim | sim | Node | sim (`Stop`) |
| UI UX Pro Max | sim | sim | sim | Python 3 | não |
| Anthropic frontend-design | sim | não | não | — | não |
| Vercel web-design-guidelines | não | sim | não | — | não |
| Emil Kowalski | sim | sim | não | — | não |

Três candidatas têm script e quatro são só texto. **Isso não é equivalência funcional e não
deve ser tratado como tal na avaliação.** O relatório de cada variante precisa dizer o que a
skill de fato executou e o que ela apenas recomendou.
