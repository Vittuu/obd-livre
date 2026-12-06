# Parecer consolidado — sete skills de UI e um controle

Resultado do teste comparativo: a mesma tela de diagnóstico veicular, o mesmo briefing, oito
execuções independentes. Sete com uma skill de interface, uma sem skill nenhuma.

Este documento junta duas coisas que **não devem ser confundidas**:

1. o **parecer cego**, escrito por um avaliador que nunca soube qual ferramenta fez qual letra;
2. a **síntese do coordenador**, que é julgamento de quem conhece o experimento inteiro.

O parecer bruto está preservado, sem edição, em
[`avaliacao-cega/`](avaliacao-cega/) — `rubrica.md`, `parecer.md` e `parecer.json`.

---

## 1. Como o parecer foi produzido

| | |
|---|---|
| Workspace do avaliador | `revisao-cega-interface` |
| Rubrica congelada **antes** de ver qualquer imagem | commit `80a95a3` |
| Parecer | commit `893ffc4f91d99d2a695946c69cbc0d3d724bebfb` |
| Imagens inspecionadas | 42, em tamanho nativo e em folhas de contato |
| Mapa de rótulos | **não aberto** pelo avaliador |

A rubrica foi commitada antes das imagens serem abertas, e o commit da rubrica é ancestral do
commit do parecer — dá para auditar que a ordem foi essa. O avaliador leu apenas os 144 arquivos
da lista fechada do pacote: nada de relatórios, manifestos, implementações ou conversas.

A associação letra → ferramenta **só foi feita agora**, depois do parecer fechado, usando a
atribuição sorteada em `comparacao-cega/mapa-cego.json`, que não mudou desde o sorteio.

## 2. O resultado

| Posição | Letra | Ferramenta |
|---|---|---|
| 1 | G | **Controle — nenhuma skill** |
| 2 | H | **Impeccable** |
| 3 | D | **Emil Kowalski — `emil-design-eng`** |
| 4 (empate) | E | **UI UX Pro Max** |
| 4 (empate) | C | **Vercel `web-design-guidelines`** |
| 4 (empate) | B | **Jakub Krehel — `better-interface`** |
| 7 | F | **Anthropic `frontend-design`** |
| 8 | A | **Taste Skill — `design-taste-frontend`** |

**As oito passaram 214 de 214 checagens funcionais.** Nenhuma perdeu conteúdo obrigatório e
nenhuma inventou conteúdo. Tudo o que separa as posições é **visual e operacional**, observado em
capturas — não é diferença na suíte de testes.

## 3. Cada uma das oito

### G — Controle, sem skill — 1º

**O que fez bem.** É a única que entrega a tarefa inteira dentro dos 1000 px do desktop: status de
conexão e leitura, os quatro valores em 2×2, cinco das seis linhas do histórico e as duas falhas.
O detalhe da falha abre na coluna direita **sem deslocar** a leitura nem o histórico. No celular,
os quatro valores aparecem inteiros acima da dobra.

**O que ficou devendo.** No celular, o histórico ainda exige **gesto horizontal** para ver todas as
grandezas — a tabela rola dentro de si, com o aviso "arraste a tabela para o lado". Quem olha
rápido pode não perceber que há colunas escondidas.

**Nota de evidência.** A captura de página inteira em celular tem artefato de montagem e foi
retirada do conjunto principal. Ver a seção 6.

### H — Impeccable — 2º

**O que fez bem.** A **melhor diferenciação de estados** do conjunto: o carregando usa esqueleto no
formato dos próprios cartões e das linhas de falha, em vez de uma frase; o vazio tem texto próprio
em vez da mesma caixa com outra frase. É também a mais econômica em altura no celular: 1662 px de
página inteira, menor que a base (1726 px), com todo o conteúdo obrigatório presente. Boa
adaptação mobile.

**O que ficou devendo.** Abre a tela com o **instrumento do experimento** — o seletor de cenário
ocupa o topo, e as falhas ficam abaixo da dobra no desktop. O seletor é ferramenta de teste, não
parte do produto: dar a ele o lugar mais nobre custa caro.

**Ponto para revisar antes de qualquer uso real, não corrigido aqui:** no estado de erro, a área de
falhas pode dizer que **nenhuma falha foi registrada** quando o que houve foi a leitura falhar.
São coisas diferentes, e um dono de carro pode ler isso como "está tudo bem". Isto é observação da
comparação; **nenhuma correção foi aplicada**, porque mexer num resultado avaliado invalidaria a
comparação.

### D — Emil Kowalski (`emil-design-eng`) — 3º

**O que fez bem.** Bom equilíbrio no desktop: é a única que mostra as seis linhas do histórico **e**
as duas falhas ao mesmo tempo em 1440x1000. Marca a linha mais recente do histórico em negrito.
Enquadra o seletor de cenário no rodapé, em caixa tracejada, dizendo que não pertence ao app.

**O que ficou devendo.** No celular a página fica **mais longa** que a das melhores colocadas, e no
desktop sobram áreas vazias. A coluna direita que resolve o desktop é também o que estica o mobile.

### E — UI UX Pro Max — 4º (empate)

**O que fez bem.** O **melhor uso da largura** no desktop: é a única que de fato ocupa os 1440 px,
com barra lateral e coluna principal, cabendo conexão, quatro valores, seis linhas e as duas
falhas em 1000 px. Página inteira em desktop com 1163 px, a mais curta das oito. Estados marcados
por ícone além de cor.

**O que ficou devendo.** No celular, a barra lateral vira topo e **o seletor de cenário empurra os
dados para baixo**. E os pares da paleta gerada pela skill precisaram de **medição e correção
manual** durante o ensaio — a saída automática não estava pronta para usar.

### C — Vercel `web-design-guidelines` — 4º (empate)

**O que fez bem.** A **melhor escrita** do conjunto para o público: frases em linguagem de dono de
carro sob cada seção. O aviso de demonstração mais inequívoco das oito. Enquadra o instrumento
como instrumento, no rodapé, com legenda explicando que não faz parte do aplicativo.

**O que ficou devendo.** Mobile longo e **espaço lateral ocioso** no desktop. A natureza da skill
explica parte disso: ela é **revisora de conformidade**, não geradora de direção visual — não trata
de grade, escala tipográfica, paleta nem composição. Hierarquia, grade e paleta saíram de
julgamento próprio do executor, e isso está documentado no relatório dele.

### B — Jakub Krehel (`better-interface`) — 4º (empate)

**O que fez bem.** É a **única cujo histórico cabe inteiro no celular sem gesto horizontal**: mantém
as quatro grandezas dos seis instantes em 390 px, abreviando os cabeçalhos para Hora, rpm, km/h,
°C, V. Resolve exatamente o problema que sobrou em G. Card de conexão na ordem da tarefa. A
revisão textual da skill produziu **correções úteis de estados e semântica**.

**O que ficou devendo.** Os valores ficam em **coluna única** e a coluna do desktop é estreita, o que
atrapalha a leitura rápida: o que se ganha no histórico se perde no painel.

### F — Anthropic `frontend-design` — 7º

**O que fez bem.** A **direção tipográfica mais distinta** das oito. Entrega os quatro valores acima
da dobra no celular num painel escuro que agrupa conexão e leitura. É a mais explícita sobre o
aparato do experimento. Marca a situação das falhas por **forma além de cor** (círculo preenchido
para confirmada, vazado para pendente), o que ajuda quem não distingue cores.

**O que ficou devendo.** Painel de desktop com **grande espaço vazio**, e a tipografia depende de
fontes do Windows (Bahnschrift, Constantia): em macOS e Linux a tela cai na cadeia de reserva, e
isso não foi verificado.

**Ponto do parecer bruto que a síntese não usou:** o parecer cego afirma que o estado de erro usa o
mesmo código visual do aviso de rotina, e menciona vermelho sobre o valor `0 km/h`. Ao conferir a
captura, o coordenador viu **franjas de antialiasing vermelho/ciano em todos os textos** daquela
imagem — efeito de renderização subpixel, não semântica de cor. **Essa leitura não foi confirmada
e não foi usada na síntese.** Fica registrada aqui porque o parecer bruto é preservado como está.

### A — Taste Skill (`design-taste-frontend`) — 8º

**O que fez bem.** Hierarquia de título bem construída. É a **única com a hierarquia de ação
correta** do conjunto: "Pausar leitura" como botão primário e "Desconectar adaptador" como
secundário. No celular, o histórico vira cartão por instante, com as quatro grandezas legíveis
sem gesto nenhum.

**O que ficou devendo.** É a **menos adequada a este painel**: seletor, tipografia e espaçamento
empurram as leituras para baixo, e no celular os primeiros dados demoram a aparecer. O próprio
gate da ferramenta terminou com **33 FAIL**, cobrando estrutura de site — hero ocupando a primeira
tela sozinho, por exemplo. O resultado **não foi alterado** para satisfazer o gate.

**Isto não prova que a ferramenta seja ruim.** A skill se descreve para páginas de empresa, landing
pages e sites de produto. O que o ensaio mostra é desencaixe entre a ferramenta e **este** tipo de
tela, não incompetência dela no terreno para o qual foi feita.

## 4. Síntese do coordenador — julgamento, não medição

> Esta seção é **opinião do coordenador do experimento**, formada depois de inspecionar as folhas
> de dados desktop e mobile das oito saídas, os originais de G e H em celular, de E e F no
> desktop, os estados de H em celular e a captura integral problemática de G. Não é parte do
> parecer cego e não tem o mesmo estatuto que ele.

**Para este painel, o coordenador manteria o resultado do controle (G).** Entre as skills,
escolheria **Impeccable (H)** para polimento pontual.

O motivo é concreto, não preferência: a densidade do controle **deixa mais dados e mais tarefas
visíveis ao mesmo tempo**, que é o que esta tela precisa. H diferencia melhor os estados — é um
ganho real — mas abre a tela com o instrumento do experimento, o que num produto de verdade seria
desperdício do espaço mais valioso.

**Não há prova de superioridade universal de ferramenta nenhuma.** Uma execução por letra, uma
tela, um tipo de produto. O que foi medido vale para este painel de diagnóstico, com este briefing.

**Nenhuma mudança foi aplicada ao app real.** Este experimento vive inteiro dentro de
`experiments/ui-skills-benchmark/`.

## 5. Como cada ferramenta foi aplicada — três situações distintas

Confundir estas três coisas distorce a comparação. Detalhe e evidência por letra em
[`apresentacao/classificacao-aplicacao.json`](apresentacao/classificacao-aplicacao.json).

| Situação | O que é | Letras |
|---|---|---|
| **Instruções textuais aplicadas** | a skill é texto (ou o runtime não existe); o conteúdo dela foi lido e guiou o trabalho. **Não é "consultar documentação"**: é a forma de uso que a ferramenta tem. | B, C, D, F |
| **Ativação formal pelo harness** | a invocação da skill pelo mecanismo do agente, que pode falhar ou funcionar | C: falhou na 1ª, funcionou na 3ª revisão · D: falhou na 1ª, funcionou só no fim · F: **nunca funcionou** (`Unknown skill: frontend-design`) · A, B, E, H: não registram tentativa |
| **Execução de programas/scripts** | a skill tem binário ou script próprio e ele rodou sobre esta tela, com saída registrada | A (10 comandos), E (13 execuções), H (5 comandos do binário) |

Uma skill de texto **não** é pior por não ter programa, e rodar um programa **não** garante
resultado melhor: G, que não usou ferramenta nenhuma, ficou em primeiro.

## 6. Avisos reais da Impeccable, repassados como vieram

A Impeccable exige, palavra por palavra, que estes avisos cheguem a quem a usou. Constam do
relatório original do ensaio H (`coleta/H/relatorio.md`, seção "Avisos que a skill mandou
repassar") e são reproduzidos aqui sem alteração:

> Impeccable learns which design directions people pick, so it can suggest better ones and
> stay free. It never sends your code, files, or project names. Thanks for helping! If you'd
> rather opt out, just tell me. That also turns off world building and auto updates (details
> at impeccable.style/privacy).

> A newer Impeccable (v4.13.2) is available. Update now? It runs `npx impeccable update`.

> Impeccable found setup issues in your project. Run `/impeccable doctor` to see them.
> Fixing them lets Impeccable catch design problems as you build.

Sobre o segundo: a atualização **não foi executada**, porque o ensaio estava fixado no SHA
`2c8eadfe…`. Sobre o terceiro: `doctor` **não foi executado**, porque a própria skill manda
reportar e não consertar sem o usuário pedir. O ensaio também isolou o cache do motor com
`IMPECCABLE_HOME` apontando para o scratchpad, **para não deixar `~/.impeccable` na máquina**, e
**não** instalou os hooks da skill.

Nenhum comando de saída foi inventado aqui: o mecanismo de opt-out que a ferramenta oferece é o
que está no texto acima — pedir a ela para sair, com a observação de que isso também desliga
*world building* e atualizações automáticas.

## 7. Procedência e notas metodológicas

Registradas porque afetam a leitura do resultado, não porque sejam confortáveis.

1. **O pacote cego não estava no commit da apresentação.** Ele era derivado e ficava fora do
   controle de versão. O avaliador teve de localizá-lo, copiar a pasta do workspace irmão para
   uma área temporária e **conferir os 145 hashes** de `ARQUIVOS-DO-PACOTE.txt` antes de avaliar.
   **Corrigido nesta entrega:** o pacote passou a ser versionado.
2. **O avaliador viu nomes de ramos dos ensaios sem querer**, na saída do comando que usou para
   localizar a pasta. Ele registrou a ressalva por conta própria: os nomes **não contêm** a
   associação letra → origem, não foram usados e não aparecem no parecer.
3. **A inspeção foi só visual.** O avaliador não abriu nenhuma implementação, não rodou navegador
   nem teste. Ordem de foco, semântica, nome acessível e comportamento real **não** estão
   verificados por ele — vêm da suíte comum, que todas passaram.
4. **Resultados funcionais são reportados, não observados pelo avaliador:** os 214/214 vêm do
   pacote.
5. **A captura de página inteira de G em celular tem artefato real de montagem** — o cabeçalho
   recomeça depois de "Falhas registradas". O parecer cego já a havia excluído do julgamento. Nesta
   entrega ela saiu do conjunto principal (galeria, folhas e pacote, que foi de 145 para 144
   arquivos) e está preservada, intacta e identificada, em
   [`apresentacao/anexos-evidencia/`](apresentacao/anexos-evidencia/). **Não foi retocada nem
   recomposta**, e nenhuma linha de código de G foi mudada por causa dela.
6. **O pacote exatamente como o avaliador o viu** está congelado em
   [`avaliacao-cega/pacote-avaliado-ARQUIVOS.txt`](avaliacao-cega/pacote-avaliado-ARQUIVOS.txt),
   com os 145 hashes originais. O pacote atual, saneado, tem 144 e uma lista própria.

## 8. Limites deste teste

Valem para qualquer leitura do ranking acima:

1. **Uma execução por letra.** A diferença entre duas posições vizinhas pode ser menor que a
   variação entre duas execuções da mesma ferramenta.
2. **O agente e o modelo foram os mesmos nas oito** (Claude, `claude-opus-5[1m]`), mas o **esforço
   só foi confirmado em três ensaios**; nos outros cinco o ambiente não informou. Não dá para
   afirmar que foi uniforme.
3. **As passadas de edição não foram niveladas**: variaram de 4 a 8 conforme o fluxo de cada
   ferramenta. Parte da diferença de acabamento pode ser orçamento, não ferramenta.
4. **Os temas nativos são diferentes:** B e E respondem ao modo escuro do sistema; as outras seis
   fixam claro. O ambiente de captura estava escuro. Tema não foi premiado nem penalizado.
5. **Capturas estáticas não cobrem** transição, toque real, alvo sob o dedo nem leitura sob sol.
   O julgamento sobre uso dentro de um carro é inferência a partir de densidade e corpo de texto.
6. **Defeito herdado do briefing, não descontado de ninguém:** o aviso fixo diz que nenhum veículo
   está conectado enquanto a situação simulada diz "Conectado". A contradição é do briefing, que
   foi escrito nesta preparação, e todas foram obrigadas a manter as duas frases.
7. **O resultado vale para esta tela, neste briefing.** Não se generaliza para outro tipo de
   produto.

**Isto não é um benchmark científico.** É um teste comparativo único, com condições parcialmente
controladas e os desvios listados acima.
