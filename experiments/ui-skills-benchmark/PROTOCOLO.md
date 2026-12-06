# Protocolo dos ensaios

Oito saídas independentes a partir da mesma base congelada: sete skills candidatas e um
controle sem skill. Esta preparação **não** atribui notas e **não** declara vencedor.

---

## 1. O que é igual nos oito ensaios

| Item | Valor |
|---|---|
| Snapshot | o commit que congela esta pasta (ver `README.md`, seção "Commit que congela a base") |
| Briefing | `BRIEFING.md`, idêntico e imutável |
| Base de partida | `base/` |
| Dados | `scripts/dados-canonicos.json` e a seção 3 do briefing |
| Contrato funcional | os `data-testid` da seção 6 do briefing |
| Agente | **Claude**, o mesmo nos oito ensaios |
| Modelo e esforço | o mesmo nos oito; registrar o valor verdadeiro, nunca inventar |
| Validação | `scripts/verificar.mjs` e `scripts/capturar.mjs`, sem alteração |
| Tamanhos de captura | desktop 1440x1000 e mobile 390x844 |
| Cenários capturados | carregando, dados, vazio, erro, dados-com-detalhe, página inteira |

### Sobre o agente

O briefing original previa Codex. **O coordenador trocou para Claude** depois de o Codex do Orca
falhar duas vezes antes de produzir a base. Claude é o agente dos oito ensaios desta rodada.

Consequência que precisa constar em qualquer leitura dos resultados: **isto mede como cada skill
se comporta com Claude, nesta tela, nesta rodada.** Não é um benchmark de Codex e não se
generaliza para outro agente.

### Sobre modelo e esforço

Cada executor registra, no `relatorio.md` da variante, o modelo e o esforço que o ambiente
realmente lhe deu — o nome exato que o próprio agente informa. Não inventar nome, não inventar
número, não escolher outro modelo. Se o ambiente não expuser o esforço, escrever "não informado
pelo ambiente".

O coordenador confere, antes de consolidar, se os oito registros coincidem. Se um ensaio rodou
com modelo ou esforço diferente, isso é uma divergência de condição experimental e precisa
aparecer na comparação, não ser escondida.

## 2. Os oito ensaios

| Rótulo cego | Ferramenta | Instalação |
|---|---|---|
| (atribuído pelo coordenador) | Impeccable | `.claude/skills/impeccable/` do workspace da variante |
| (atribuído pelo coordenador) | Jakub Krehel — `better-interface` + as sete `better-*` | idem |
| (atribuído pelo coordenador) | Taste Skill — `design-taste-frontend` | idem |
| (atribuído pelo coordenador) | UI UX Pro Max | idem |
| (atribuído pelo coordenador) | Anthropic `frontend-design` | idem |
| (atribuído pelo coordenador) | Vercel `web-design-guidelines` + `references/command.md` | idem |
| (atribuído pelo coordenador) | Emil Kowalski — `emil-design-eng` | idem |
| (atribuído pelo coordenador) | **controle, sem skill de design** | nenhuma |

Os rótulos A–H são sorteados pelo coordenador e guardados fora das pastas das variantes, em
`comparacao-cega/mapa-cego.json` (não versionado). Ver `COMPARACAO-CEGA.md`.

## 3. Isolamento

Regras que fazem o experimento valer alguma coisa:

1. **Um contexto de agente por ensaio.** Nunca dois ensaios no mesmo contexto.
2. **Um workspace por ensaio**, criado a partir do mesmo commit congelado.
3. Nenhuma variante lê a pasta, o relatório, as evidências ou a conversa de outra variante.
4. O executor recebe **apenas**: o briefing, a base, os scripts, a skill designada e as
   dependências oficiais dela, mais as instruções obrigatórias do ambiente e do projeto.
5. **O controle não recebe nada de nenhuma candidata** — nem o nome delas, nem as regras delas,
   nem o resumo do que elas recomendam.
6. O material de pesquisa desta preparação (`FONTES.md`, `fontes/`) fica fora de qualquer pasta
   de descoberta automática de skill e **não entra no prompt de nenhum executor**.

## 4. Instalação da skill de cada ensaio

- A skill é instalada **só no workspace daquela variante**, em `.claude/skills/<nome>/`, no SHA
  fixado em `FONTES.md`.
- **Nunca** instalar as sete juntas. **Nunca** instalar no perfil global do usuário, do Codex,
  do Orca ou de outro projeto.
- Hooks que a skill declara (Impeccable e Taste Skill declaram) ficam confinados ao workspace
  descartável da variante e morrem com ele. Nada de hook persistente no perfil global.
- Para a Taste Skill, a pasta instalada precisa se chamar `design-taste-frontend`, que é o nome
  real da skill, senão o hook dela não encontra o próprio `gate.mjs`.
- Se precisar de um instalador, usar os helpers da skill-installer com destino isolado
  explicitamente escolhido, lendo as instruções locais dele antes.
- O executor registra no relatório: o que instalou, de onde, em que SHA, e se o runtime da skill
  rodou ou falhou.

## 5. Processo de cada ensaio

1. Criar o workspace a partir do commit congelado.
2. Copiar `base/` para `variantes/<rotulo>/`.
3. Instalar a skill designada (o controle pula este passo).
4. Ler `BRIEFING.md`. Executar o trabalho de interface.
5. Rodar as verificações:
   ```sh
   node scripts/servir.mjs --raiz .
   node scripts/verificar.mjs --caminho /variantes/<rotulo>/index.html --saida evidencias/<rotulo>/verificacao.json
   ```
   Todas as checagens precisam passar, em 1440x1000 e em 390x844.
6. Gerar as capturas:
   ```sh
   node scripts/capturar.mjs --variante <rotulo> --caminho /variantes/<rotulo>/index.html
   ```
7. Escrever `variantes/<rotulo>/relatorio.md` no formato da seção 9 do briefing.
8. Preencher o manifesto (`MANIFESTO.md`) e devolver ao coordenador.

## 6. O que fazer quando a skill não serve ou quebra

- Se a skill **não se aplica** a este tipo de tela: registrar exatamente onde ela não se aplica
  e o que, mesmo assim, deu para usar. **Não substituir por outra skill.**
- Se o **runtime falha** (download do binário, Node, Python, hook, gate): registrar o comando, a
  mensagem de erro e o que foi feito em seguida. Seguir com a parte textual da skill, dizendo
  que a parte executável não rodou.
- Nunca declarar uma ferramenta executada quando só a documentação dela foi lida.
- Nunca completar silenciosamente com conhecimento de outra skill.

## 7. Avaliação

Cada item é relatado separando **observação** de **julgamento**.

**Observações** (verificáveis, com número ou citação):

| Dimensão | O que medir |
|---|---|
| Preservação das funções | saída do `verificar.mjs`: quantas checagens passaram, quais falharam |
| Conteúdo | todos os valores, falhas e avisos obrigatórios presentes |
| Contraste | razão de contraste medida dos textos e dos controles |
| Foco | todo controle focável tem indicador visível e nome acessível |
| Layout | a página rola na horizontal em 390 px? algum elemento estoura fora de área rolável? |
| Estados | os quatro cenários aparecem corretos nas capturas |
| Erros | console limpo ao abrir |
| Rede | a tela abre sem nenhuma requisição externa |

**Julgamentos** (opinião fundamentada, escrita como opinião):

- fluxo de leitura e hierarquia: o que o dono do carro vê primeiro, e se é o que importa;
- legibilidade e densidade;
- consistência interna do conjunto;
- adequação ao produto: é um app gratuito de diagnóstico, usado dentro de um carro, por quem
  não é mecânico;
- acabamento.

**Proibido na avaliação:**

- usar estrelas do GitHub, popularidade ou reputação como critério;
- tratar uma execução única como prova universal de superioridade de uma skill;
- prometer equivalência funcional entre uma skill que só orienta e uma que executa scripts;
- declarar vencedor a partir de uma rodada só.

## 8. Limitações que já são conhecidas

1. **Uma rodada, uma tela, um agente.** Não é um benchmark. É um teste comparativo único.
2. **O agente é Claude**, por escolha operacional do coordenador depois de duas falhas do Codex.
   Os resultados são desta rodada com Claude.
3. **As candidatas não são do mesmo tipo.** Três têm scripts e quatro são só texto; duas são
   revisoras e dependem do agente para implementar. Comparar "resultado final" mistura a skill
   com o agente que a aplicou.
4. **A tela é de operação**, e pelo menos duas candidatas se descrevem para páginas de produto
   e landing pages. O desencaixe é esperado e precisa ser registrado, não corrigido trocando de
   skill.
5. **A base foi escrita por este worker.** Ela é simples e correta de propósito, mas qualquer
   base carrega escolhas. As escolhas feitas estão todas visíveis em `base/`.
6. **Variabilidade do modelo.** A mesma skill, rodada de novo, pode dar outro resultado.
   Nenhuma conclusão deve ser apresentada como estável sem repetição.
