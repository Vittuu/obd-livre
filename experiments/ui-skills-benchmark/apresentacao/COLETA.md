# Coleta e integridade — as oito variantes

Relatório da coleta dos oito ensaios e da verificação de integridade. **Sem avaliação, sem nota,
sem vencedor.** Nenhum resultado foi alterado: o que está em `coleta/` é cópia exportada do
commit de cada ensaio.

Gerado a partir de `apresentacao/coleta.json`, produzido por
`node apresentacao/scripts/coletar.mjs`.

**Esta é a coleta, não a comparação.** O resultado está em
[`../PARECER-CONSOLIDADO.md`](../PARECER-CONSOLIDADO.md) e o parecer bruto em
[`../avaliacao-cega/`](../avaliacao-cega/).

---

## Situação

| Letra | Workspace | Commit | Checagens | Capturas | Passadas |
|---|---|---|---|---|---|
| A | `ensaio-ui-taste` | `8f7acd5` | 214/214 | 12/12 | 8 |
| B | `ensaio-ui-jakub` | `3e1ae02` | 214/214 | 12/12 | 4 |
| C | `ensaio-ui-vercel` | `31082fb` | 214/214 | 12/12 | 4 |
| D | `ensaio-ui-emil` | `55ab194` | 214/214 | 12/12 | 7 |
| E | `ensaio-ui-uiux` | `ae324d6` | 214/214 | 12/12 | 5 |
| F | `ensaio-ui-anthropic` | `b259314` | 214/214 | 12/12 | 6 |
| G | `ensaio-ui-controle` | `e86aa56` | 214/214 | 12/12 | 4 |
| H | `ensaio-ui-impeccable` | `29d1295` | 214/214 | 12/12 | 4 |

## Integridade

Confirmado com `git` contra o commit base `02e926ba1d9dbbc95e023671ee8a4f3460d7ecdd`, para os
oito:

- **Ancestralidade:** todos descendem do commit base. Sete têm 1 commit à frente; G tem 2, o
  segundo só de evidências e metadados (ver abaixo).
- **Arquivos comuns intactos:** nenhum ensaio tocou `base/`, `BRIEFING.md`, `PROTOCOLO.md`,
  `scripts/`, `FONTES.md`, `fontes/` ou `manifesto/manifesto.schema.json`.
- **Escopo:** nenhum arquivo alterado fora de `experiments/ui-skills-benchmark/`.
- **Manifestos:** os oito campos obrigatórios presentes; rótulo correto; `commitBase` igual ao
  da base; `limitacoes` nunca vazio; os números declarados batem com o `verificacao.json`
  entregue.
- **Evidências:** as doze capturas padronizadas presentes nas oito letras.
- **Dimensões:** medidas arquivo a arquivo, do cabeçalho PNG. **As oito letras estão no mesmo
  tamanho**: 1440x1000 nos cinco cenários de desktop e 390x844 nos cinco de mobile. A página
  inteira tem a largura do viewport e a altura natural da página.
- **Commits extras:** quando um ensaio tem mais de um commit, a coleta lista a cadeia inteira,
  separa o que mudou depois do primeiro commit em implementação versus evidências/metadados, e
  compara os blobs de `index.html`, `estilo.css` e `app.js` entre o primeiro commit e o coletado.
  Mudança de implementação num commit posterior é **erro**, não aviso.

Os números de verificação **não foram reproduzidos**: cada ensaio entregou o `verificacao.json`
gerado pela suíte comum (105 desktop + 105 mobile + 4 cenários por URL = 214), com data e divisão
por tamanho. Não havia lacuna nem contradição que justificasse rerodar a mesma suíte.

## O incidente da limpeza, e a correção

Na coleta anterior, ao encerrar o meu servidor de teste, encerrei **processos `node` filtrando
por `servir.mjs`**, sem restringir ao meu workspace. Isso derrubou os servidores locais de C e D,
que ainda executavam. Os dois ensaios se recuperaram, reconfirmaram a identidade HTTP/disco do
que estava sendo servido e **refizeram as evidências finais**; ambos registram o incidente nas
próprias limitações (C, item 16; D, item 9).

**Correção adotada e aplicada nesta coleta:** processo não se encerra por nome, por padrão de
linha de comando, por intervalo de portas nem por qualquer filtro global. Só se encerra um PID
registrado no ato da criação, e só depois de confirmar que aquele PID ainda corresponde ao
comando e ao diretório exatos do meu servidor. Sem essa prova, não se encerra nada e se reporta.
Servidor de outro workspace não se reinicia.

Nesta coleta o servidor de validação foi criado com `Start-Process -PassThru`, com o PID
registrado na criação e conferido contra o `CommandLine` antes de qualquer ação.

## Discrepâncias registradas

1. **Esforço do modelo.** Três ensaios (C, D e G) leram `CLAUDE_EFFORT=high` do ambiente. Os
   outros cinco (A, B, E, F, H) registram `não informado pelo ambiente`. O modelo é o mesmo nos
   oito (`claude-opus-5[1m]`) e o agente foi Claude em todos. **Não dá para afirmar que o esforço
   foi uniforme** — só que não há evidência de que tenha sido diferente.
2. **Passadas de edição.** Variaram de 4 a 8, conforme o fluxo de cada ferramenta, e **não foram
   niveladas**. Isto não é um benchmark científico com orçamento idêntico.
3. **Ativação formal da skill.** C, D e F tentaram invocar a skill pelo mecanismo do agente e
   **falharam na primeira tentativa** (`Unknown skill`), porque o registro de skills é carregado
   na abertura da sessão e a instalação isolada é posterior. Em C a invocação passou a funcionar
   e guiou a terceira revisão; em D funcionou só no fim, depois de seis passadas por leitura; em
   F nunca funcionou. A, B, E e H não registram tentativa. Nada disso foi escondido nem corrigido.
4. **Tema.** B e E respondem ao modo escuro do sistema; A, C, D, F, G e H fixam o tema claro. O
   ambiente de captura estava em modo escuro, então B e E aparecem escuras nas capturas nativas.
   **É decisão de cada resultado, no mesmo ambiente.** Nenhum token foi injetado e nenhum estilo
   foi mudado para igualar o tema.
5. **Capturas auxiliares de E.** `modo-claro/desktop-1440x1000-dados-pagina-inteira.png` e
   `modo-claro/mobile-390x844-dados-pagina-inteira.png` são identificadas como **modificadas**,
   ficam fora da comparação principal e não substituem as padronizadas. Não entram no pacote cego.
6. **Dimensões de G — resolvido pelo próprio ensaio.** Na primeira entrega, G era a única letra
   com capturas de viewport em tamanhos mistos (desktop em `1440x1000` e `1425x1000`, mobile em
   `390x843`, página inteira mais larga). O ensaio recapturou as doze e entregou um **segundo
   commit, `e86aa56`, só de evidências e metadados**. Conferido na coleta:

   - `index.html`, `estilo.css` e `app.js` têm **o mesmo blob** nos dois commits
     (`dbd1a27`, `5276ec7`, `48422d1`): a tela avaliada não mudou uma linha;
   - o diff entre `d76120c` e `e86aa56` toca apenas `evidencias/resultado/`, `manifesto/G.json`
     e `resultado/relatorio.md`;
   - as doze capturas novas medem 1440x1000 e 390x844 pelo cabeçalho PNG, como as outras sete;
   - as antigas ficaram preservadas em
     `evidencias/resultado/capturas-invalidas-2026-12-06/`, **fora do conjunto principal e fora
     do pacote cego**, só para auditoria.

   **Esta limitação está encerrada.** Não há mais divergência de dimensões entre as letras, e
   nenhuma implementação foi alterada para chegar lá. Resta só uma diferença menor e sem efeito:
   a página inteira de G tem 1440 de largura e as outras sete têm 1425, porque a recaptura não
   teve barra de rolagem na foto.
7. **Pastas de evidência com nome diferente.** A e G gravaram em `evidencias/resultado/`; as
   demais em `evidencias/<letra>/`. A coleta normaliza em `coleta/<letra>/evidencias/`; o
   original de cada ensaio não foi tocado.
8. **Captura de página inteira de G em celular — artefato real.** A imagem repete o cabeçalho
   depois de "Falhas registradas" e termina no meio de um segundo "Leitura do motor". É defeito de
   montagem da captura de página longa, **não é o que a tela faz**. O parecer cego já a havia
   excluído do julgamento por conta própria. Nesta entrega ela saiu do conjunto principal — o
   pacote foi de 145 para 144 arquivos — e está preservada, intacta e identificada, em
   [`anexos-evidencia/`](anexos-evidencia/). **Não foi retocada nem recomposta** e nenhuma linha
   de código de G foi alterada por causa dela. No comparador, escolher *página inteira · mobile*
   em G mostra a nota e manda para a tela real.
9. **O pacote cego não estava no commit.** Ele era artefato derivado e ficava fora do controle de
   versão, então o avaliador precisou localizá-lo, copiá-lo de um workspace irmão para uma área
   temporária e conferir os 145 hashes antes de avaliar. Na mesma busca ele **viu nomes de ramos
   dos ensaios sem querer**, registrou a ressalva por conta própria, e esses nomes não contêm a
   associação letra → origem. **Corrigido:** o pacote passou a ser versionado, e a lista exata que
   ele conferiu está congelada em
   [`../avaliacao-cega/pacote-avaliado-ARQUIVOS.txt`](../avaliacao-cega/pacote-avaliado-ARQUIVOS.txt).
10. **Divergência de caminho no briefing.** C registra que a instrução do ensaio mandava gravar em
   `resultado/` e `manifesto/C.json`, enquanto `PROTOCOLO.md` e `BRIEFING.md` falam em
   `variantes/<rotulo>/`. Todos os ensaios seguiram a instrução do ensaio. É inconsistência da
   documentação da preparação, não falha de variante.

## Como cada ferramenta foi aplicada

Detalhe e evidência em [`classificacao-aplicacao.json`](classificacao-aplicacao.json).

| Letra | Como foi aplicada | Ativação formal pelo Skill tool |
|---|---|---|
| A | runtime da skill executado (10 scripts próprios, com logs) | não registrada |
| B | **workflow textual aplicado** — a skill é só Markdown | não registrada |
| C | **workflow textual aplicado** — revisora sem parte executável | falhou na 1ª, funcionou na 3ª revisão |
| D | **workflow textual aplicado** — sem script nem gate | falhou na 1ª, funcionou só no fim |
| E | runtime da skill executado (13 execuções de `search.py` e afins) | não registrada |
| F | **workflow textual aplicado** — só SKILL.md e LICENSE.txt no commit | **falhou** |
| G | sem ferramenta (controle) | não se aplica |
| H | runtime da skill executado (5 comandos do binário) | não registrada |

Os três níveis — **runtime executado**, **workflow textual aplicado** e **documentação apenas
consultada** — são categorias distintas e **não formam escala de qualidade**. Nenhuma letra está
no nível "documentação apenas consultada".

## Limitações que os ensaios relataram

- **A — gate da ferramenta.** Terminou com **33 FAIL abertos**
  (`coleta/A/evidencias/taste-skill/gate.txt`), cobrando estruturas de landing page — o hero
  ocupando a primeira tela, por exemplo — incompatíveis com um painel de diagnóstico. O resultado
  não foi alterado para satisfazer o gate.
- **B — verificações de ambiente.** Três checagens que a própria skill pede falharam por limite
  de ambiente, não por falha da skill: animações a 1/10 da velocidade, indicador de foco
  renderizado e emulação de `prefers-color-scheme` / `prefers-reduced-motion` / `prefers-contrast`.
- **C — escopo da skill.** É revisora de conformidade: não trata de grade, escala tipográfica,
  paleta, densidade nem composição. **Hierarquia, grade e paleta saíram de julgamento próprio do
  executor**, documentado como tal. Quatro regras da skill foram deliberadamente não aplicadas,
  com justificativa: `Intl` sobre valores congelados pelo briefing, Title Case do inglês,
  confirmação em ação destrutiva e controle de pausa no pulso do carregamento.
- **D — escopo e desvio assumido.** A skill cobre movimento e detalhe de componente, não
  tipografia, contraste, grade nem tabela de dados. **Desvio assumido e não resolvido:** a entrada
  do painel de detalhe usa `@keyframes`, que a revisão de animações da própria casa trataria como
  gatilho de escalonamento. A entrada começa em `opacity: 0,6` e não em 0 porque o verificador
  comum lê `opacity: 0` como elemento escondido. **Mobile ficou mais alto** que o das outras e a
  decisão de fixar o tema claro foi deliberada. Sem teste em aparelho físico nem leitor de tela.
- **E — paleta.** Os pares de cor da paleta gerada pela skill precisaram de correção pelo executor.
- **F — tipografia de Windows.** As capturas usam Bahnschrift e Constantia, que existem no
  Windows 11. Em macOS e Linux a tela cai na cadeia de reserva, e isso não foi verificado. F
  entregou `app.js` idêntico ao da base.
- **H — cobertura parcial.** O detector foi executado à mão. Os hooks da skill não foram ativados
  e os subagentes dela não rodaram.
- **Comum a quase todas:** nenhuma foi testada com leitor de tela real nem em aparelho físico.

## Um problema do briefing, não das variantes

O briefing exige, como conteúdo obrigatório, o aviso fixo **"Dados de demonstração. Nenhum
veículo está conectado."** — e, ao mesmo tempo, que a tela mostre **"Situação da conexão:
Conectado"** no cenário `dados`, com valores simulados chegando.

As duas frases se contradizem na mesma tela. Isso vem do briefing, escrito nesta preparação, e
**não é falha de nenhuma variante**: todas foram obrigadas a manter as duas. Fica registrado para
que a avaliação não penalize ninguém por isso, e para corrigir o briefing numa segunda rodada.

## Comparações que não valem

- **Velocidade.** Tempo total de worker não compara nada: a máquina rodou vários ensaios em
  paralelo.
- **Orçamento.** As passadas variaram de 4 a 8 e não foram niveladas. Nenhuma conclusão pode
  tratar isso como condição igual.
- **Medições de contraste e acessibilidade.** Cada ensaio mediu o que quis, com cobertura
  diferente. Valem como reportadas/medidas por quem executou, atribuídas a ele, e **não formam
  ranking numérico**.
- **"Passou nos testes".** Os oito passaram 214/214 na mesma suíte. Isso diz que o conteúdo e o
  comportamento foram preservados, e **nada** sobre qualidade visual.
