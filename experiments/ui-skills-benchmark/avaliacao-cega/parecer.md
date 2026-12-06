# Parecer da avaliação cega — oito interfaces de diagnóstico (A–H)

Avaliação feita sobre o pacote fechado `apresentacao/pacote-cego/`, com a rubrica de
[`rubrica.md`](rubrica.md) fixada e commitada **antes** de qualquer imagem ser aberta. Os pesos
de prioridade não foram alterados depois.

Prioridade declarada, em ordem: **P1** compreensão da tarefa (conectar → ler → falhas) ·
**P2** hierarquia e legibilidade · **P3** adaptação e densidade em celular ·
**P4** clareza e consistência dos estados · **P5** acabamento e adequação ao produto.

---

## 1. Recomendação

**Escolho G para este painel. Segunda opção: H.**

### Por que G

G é a única letra que resolve a tarefa inteira nas duas larguras sem pedir rolagem para a parte
que importa.

- **Desktop, a tarefa inteira numa tela.** Em `capturas/G/desktop-1440x1000-dados.png`, dentro
  dos 1000 px visíveis estão: situação da conexão e da leitura com os botões (faixa superior do
  card "Conexão", y≈240–280), os quatro valores em grade 2×2 (coluna esquerda, y≈470–655),
  cinco das seis linhas do histórico (y≈790–990) e **as duas falhas na coluna direita**
  (y≈470–630). A, B, F e H deixam as falhas fora da dobra no desktop.
- **O detalhe da falha não desloca nada.** Em
  `capturas/G/desktop-1440x1000-dados-com-detalhe.png`, o painel "Detalhes da falha" abre dentro
  da própria coluna direita (y≈650–1000), logo abaixo da lista, e a falha selecionada ganha anel
  azul (card P0171, y≈470–550). A leitura do motor e o histórico continuam no lugar. Compare com
  A, B, E, F e H, cujas capturas do mesmo cenário aparecem **roladas**, com o topo da tela fora
  de vista (ver `folhas-contato/estado-dados-com-detalhe-desktop.png`, quadros A, B, E, F, H).
- **Celular entrega os quatro valores.** Em `capturas/G/mobile-390x844-dados.png`, acima da
  dobra cabem o aviso de demonstração, as duas situações, os dois botões, veículo e adaptador e
  **os quatro valores inteiros** (850 rpm, 0 km/h, 88 °C, 13,8 V, y≈610–810). Só F e H também
  conseguem isso; B entrega três, D dois, e A, C e E nenhum.
- **Estados com código visual próprio.** No erro
  (`folhas-contato/estado-erro-desktop.png`, quadro G) a mensagem está em caixa rosa com ícone de
  alerta e o botão "Tentar de novo" em vermelho; o marcador de "Situação da leitura" muda de cor
  quando passa a *Pausada* (`folhas-contato/estado-erro-mobile.png`, quadro G, topo do card de
  conexão). Nos chips de falha, CONFIRMADA é sólido preto e PENDENTE é contornado
  (`capturas/G/desktop-1440x1000-dados.png`, coluna direita) — distinção que não depende só de
  cor.

### Por que H em segundo

H perde em P1 por duas razões concretas, mas ganha em P3 e P4 como nenhuma outra:

- **A página mais econômica das oito em celular.** A captura
  `capturas/H/mobile-390x844-pagina-inteira.png` tem **1662 px** de altura — a menor do conjunto
  e menor que a própria base (1726 px) —, ainda assim contendo cabeçalho, status, botões, os
  quatro valores, as seis linhas do histórico, as duas falhas e o rodapé.
- **O único `carregando` que não é só um texto trocado.** Em
  `folhas-contato/estado-carregando-mobile.png` e `estado-carregando-desktop.png`, quadro H, o
  estado de carregamento desenha **blocos de esqueleto no formato dos cards de valor e das linhas
  de falha**; o `vazio` (quadro H de `estado-vazio-desktop.png`) é um texto centrado com uma
  segunda linha, "Assim que chegarem valores desta leitura, eles aparecem aqui". Nas outras sete
  letras, `carregando` e `vazio` são a mesma caixa com outra frase dentro.
- **Detalhe da falha bem resolvido.** Em
  `capturas/H/desktop-1440x1000-dados-com-detalhe.png`, o painel traz os nove campos em grade de
  quatro colunas (y≈660–750) e o aviso de não-reparo em caixa âmbar com ícone (y≈780–825), a
  caixa mais legível desse aviso entre as oito.

O que impede H de ficar em primeiro: nos dois tamanhos, o **instrumento do experimento abre a
página**. Em `capturas/H/mobile-390x844-dados.png` os primeiros ~190 px são o seletor de cenário
e o parágrafo de `?cenario=...`, antes de qualquer coisa do produto; e no desktop as falhas ficam
fora da dobra. Registro, porque é útil para a decisão: **removido o seletor — que não existe no
app real — H passaria a disputar o primeiro lugar com G.**

---

## 2. Avaliação por letra

Cada letra abaixo está ancorada em observações com caminho de captura e região da tela. Onde
escrevo julgamento, ele vem rotulado como julgamento.

### A

**Pontos fortes.** Tipografia de maior personalidade do conjunto, com hierarquia de título bem
construída (`capturas/A/desktop-1440x1000-dados.png`, y≈225–295: título, subtítulo com veículo,
seção "Conexão com o adaptador"). É a única, junto com B, que mantém **as quatro grandezas do
histórico legíveis em celular sem gesto nenhum**: em
`capturas/A/mobile-390x844-pagina-inteira.png` o histórico vira um cartão por instante, cada um
com rotação, velocidade, temperatura e tensão (y≈1080–1560). A hierarquia de ação também é a mais
correta do conjunto: "Pausar leitura" é o botão primário preenchido e "Desconectar adaptador" o
secundário (y≈525–570) — o inverso do que B, C, D, G e H fazem.

**Problema mais relevante.** A tela entrega o instrumento do experimento antes do produto, e em
celular isso custa tudo. Em `capturas/A/mobile-390x844-dados.png`, os primeiros ~280 px são
"Mostrar a tela no cenário", o `select` e o parágrafo de `?cenario=...`; o título principal só
aparece em y≈310 e **nenhum valor do motor cabe acima da dobra**. É a pior densidade das oito: a
página inteira em celular tem **2784 px**, 61 % mais alta que a base (1726 px).

Junto disso, os estados quase não se distinguem. Em `capturas/A/desktop-1440x1000-erro.png`, a
falha de comunicação está numa **caixa cinza neutra, sem ícone e sem cor de alerta**
(y≈720–870), com o botão de recuperação em **verde** — a mesma caixa, na mesma posição, que
carrega as mensagens de `carregando` e `vazio` (`folhas-contato/estado-carregando-desktop.png` e
`estado-vazio-desktop.png`, quadros A). Quem olha de relance não sabe se a leitura está
começando, se está vazia ou se quebrou.

Há ainda dois defeitos tipográficos visíveis: o valor da tensão sai com a vírgula separada dos
dígitos — "13 , 8" em `capturas/A/desktop-1440x1000-dados.png` (card de tensão, y≈805) —, e em
celular o parágrafo "Seis amostras tomadas de cinco em cinco segundos." quebra numa coluna
estreitíssima, uma ou duas palavras por linha, ocupando seis linhas
(`capturas/A/mobile-390x844-pagina-inteira.png`, y≈975–1060).

**Adequação ao produto.** Baixa, por uso e não por gosto. O acabamento é de peça editorial; o
contexto é leitura rápida num celular dentro de um carro, e é exatamente aí que A entrega menos.

**O que melhorar primeiro.** Mover o bloco de cenário para o rodapé e subir a leitura do motor
para logo depois do status. Em seguida, dar ao erro cor e ícone próprios e trocar o verde do
botão de recuperação.

### B

**Pontos fortes.** A melhor solução de histórico em celular do conjunto: em
`capturas/B/mobile-390x844-pagina-inteira.png` (y≈955–1230) a tabela abrevia os cabeçalhos para
`Hora · rpm · km/h · °C · V` e **as quatro grandezas dos seis instantes cabem em 390 px sem
rolagem horizontal nenhuma**. Nenhuma outra tabela faz isso — C, D, E, F, G e H empurram duas
colunas para fora da área visível. No desktop, a ordem do card de conexão é a da tarefa: situação
da conexão e da leitura primeiro, veículo e adaptador depois
(`capturas/B/desktop-1440x1000-dados.png`, y≈205–330). O aviso de demonstração tem ícone, caixa e
barra lateral (y≈75–115), tratamento mais firme que o de A ou F. O seletor de cenário está no fim
da página, fora do caminho.

**Problema mais relevante.** No desktop, B usa uma coluna de ~960 px centrada em 1440, deixando
~230 px vazios de cada lado, e empilha tudo verticalmente: em
`capturas/B/desktop-1440x1000-dados.png` as "Falhas registradas" aparecem apenas como um título
cortado na borda inferior (y≈995). A pergunta "tem falha registrada?" custa uma rolagem que C, D,
E e G não cobram. Em celular, os quatro valores ficam em coluna única, um por linha
(y≈600–844 de `capturas/B/mobile-390x844-dados.png`), e a tensão é cortada pela dobra — gasto
vertical que a grade 2×2 de D, F, G e H evita.

Detalhe de consistência: na caixa de erro vermelha, o botão "Tentar de novo" é **teal**
(`folhas-contato/estado-erro-mobile.png`, quadro B) — a mesma cor que a tela usa como realce
positivo em "Conectado" e no botão "Desconectar".

**Adequação ao produto.** Boa. É sóbria, escura por respeitar o tema do sistema, e não inventa
nada. O que falta é aproveitamento de espaço.

**O que melhorar primeiro.** Pôr leitura e falhas lado a lado no desktop e passar os quatro
valores a 2×2 no celular; depois, corrigir a cor do botão de recuperação.

### C

**Pontos fortes.** É a letra que melhor explica a tela a quem não é mecânico. Sob cada seção há
uma frase em linguagem de dono de carro: "Valores que a central está informando agora" e "Toque
numa falha para ver o que a central guardou sobre ela"
(`capturas/C/desktop-1440x1000-dados.png`, y≈497, nas duas colunas). O aviso de demonstração é o
mais inequívoco das oito: etiqueta "DEMONSTRAÇÃO" em âmbar sólido sobre faixa amarela com borda
esquerda grossa (y≈137–182). E é das poucas que **enquadram o instrumento como instrumento**: no
rodapé, em caixa tracejada, com a legenda "Controle do ensaio de interface; não faz parte do
aplicativo" (`capturas/C/desktop-1440x1000-pagina-inteira.png`, y≈1210–1365).

**Problema mais relevante.** A densidade em celular. Em `capturas/C/mobile-390x844-dados.png`, os
844 px visíveis acabam na linha de rótulos "Rotação do motor / Velocidade" — **nenhum valor
aparece**. O custo está no topo: título, subtítulo de duas linhas, aviso de demonstração de três
linhas (y≈140–235) e um card de conexão que empilha quatro campos antes de dois botões de largura
total (y≈255–690). A página inteira em celular tem 2299 px, a segunda mais alta do conjunto.

No desktop há desperdício grande de superfície: em
`capturas/C/desktop-1440x1000-pagina-inteira.png` a coluna direita termina em y≈745 e fica vazia
até y≈1170 — cerca de 425 px de altura por 440 px de largura sem nada, enquanto o histórico à
esquerda está espremido numa coluna de ~610 px.

Acabamento: na tabela de histórico em celular, a coluna "Velocidade (km/h)" é cortada no meio do
caractere, e os zeros aparecem pela metade na borda direita
(`capturas/C/mobile-390x844-pagina-inteira.png`, y≈1030–1250). C avisa que a tabela rola, o que é
correto, mas o corte podia cair entre colunas.

**Adequação ao produto.** Alta na intenção, média na execução. A escrita é a mais próxima do
público certo; a ocupação de tela é a que menos serve ao uso no celular.

**O que melhorar primeiro.** Encurtar o topo em celular (subtítulo e aviso) e passar os dois
botões para lado a lado, para que a grade de valores suba acima da dobra.

### D

**Pontos fortes.** É a letra que mais entrega no desktop por pixel. Em
`capturas/D/desktop-1440x1000-dados.png`, dentro dos 1000 px estão: o aviso de demonstração em
faixa larga (y≈20–65), o card de conexão resolvido numa única faixa horizontal com os quatro
campos e os dois botões (y≈175–385), os quatro valores em linha (y≈480–615), **as seis linhas do
histórico completas** (y≈690–985) e as duas falhas na coluna direita (y≈480–610). Nenhuma outra
letra mostra as seis linhas e as duas falhas ao mesmo tempo. Dois acertos finos: a linha mais
recente do histórico vem em negrito (`capturas/D/mobile-390x844-pagina-inteira.png`, y≈1300) e o
seletor de cenário fica no rodapé dentro de uma **caixa tracejada**, marcado como algo que não
pertence ao app (y≈1620–1760).

**Problema mais relevante.** A mesma coluna direita que resolve as falhas cria o maior vazio do
desktop: em `capturas/D/desktop-1440x1000-dados.png` o card de falhas termina em y≈635 e a coluna
segue vazia até o fim da tela, ~360 px de altura por ~500 px de largura. Em celular, a entrega
acima da dobra é média: `capturas/D/mobile-390x844-dados.png` mostra apenas dois dos quatro
valores inteiros (850 rpm e 0 km/h, y≈690–800), porque o card de conexão gasta cerca de 400 px
empilhando veículo, adaptador e dois chips de situação em linhas separadas.

Observação de cor: "Conectado" e "Lendo" são dois chips azuis idênticos (y≈275–300 do desktop).
Funciona como rótulo, mas não distingue os dois eixos nem muda de natureza no erro — ali o chip
de leitura vira "Pausada" com a mesma moldura (`folhas-contato/estado-erro-mobile.png`, quadro
D), e o botão "Tentar de novo" fica em rosa claro com texto escuro, o elemento de menor presença
de toda a caixa de erro.

**Adequação ao produto.** Alta. É sóbria, densa e trata o seletor como aparato de teste.

**O que melhorar primeiro.** Compactar o card de conexão em celular (veículo e adaptador lado a
lado, chips na mesma linha) para que os quatro valores subam; no desktop, deixar o histórico
ocupar a largura liberada pela coluna direita vazia.

### E

**Pontos fortes.** O melhor desktop do conjunto em aproveitamento: é a única que usa de fato os
1440 px, com barra lateral de conexão e coluna principal
(`capturas/E/desktop-1440x1000-dados.png`). Dentro de 1000 px cabem conexão com status, os quatro
valores, **as seis linhas do histórico** e **as duas falhas** (y≈860–990) — a tela mais completa
sem rolagem de todas. A página inteira em desktop é a mais curta das oito: 1163 px. Os estados de
conexão e leitura ganham ícone além de cor (círculo com tique e traçado de onda, y≈335–415), e os
chips de falha distinguem CONFIRMADA (vermelho, com ícone) de PENDENTE (neutro, com relógio).

**Problema mais relevante.** Em celular o layout se inverte contra o usuário: a barra lateral
desce, e o card **"Cenário de demonstração" ocupa a segunda posição da página**, antes da leitura
do motor. Em `capturas/E/mobile-390x844-dados.png`, os 844 px visíveis terminam dentro do
parágrafo de `?cenario=...` e **nenhum valor do motor aparece**. Na página inteira
(`capturas/E/mobile-390x844-pagina-inteira.png`) a leitura do motor só começa em y≈830, depois de
um bloco de cerca de 250 px que é instrumento de teste.

Segundo problema, menor: o valor da tensão sai com a vírgula destacada dos dígitos — "13 , 8" no
card de tensão em desktop (y≈305) e em celular (y≈1040 da página inteira). A fonte tabular ajuda
a tabela, mas atrapalha o número que o dono do carro mais olha de relance.

**Adequação ao produto.** Alta no desktop, baixa no celular — e o celular é o uso real.

**O que melhorar primeiro.** Mandar o card de cenário para o fim da página em celular. É uma
mudança de ordem, e sozinha ela levaria E ao grupo da frente.

### F

**Pontos fortes.** Entrega os quatro valores acima da dobra em celular
(`capturas/F/mobile-390x844-dados.png`, y≈610–800) dentro de um único painel escuro que agrupa
conexão e leitura — decisão de agrupamento que nenhuma outra tomou e que funciona no estreito. É
a mais explícita sobre o aparato: "O seletor é um instrumento do protótipo, não do aplicativo"
(`capturas/F/desktop-1440x1000-erro.png`, y≈860). Nas falhas, a situação é marcada por **forma
além de cor**: círculo preenchido para "Confirmada", vazado para "Pendente"
(`capturas/F/mobile-390x844-pagina-inteira.png`, y≈1355 e y≈1465).

**Problema mais relevante.** O erro não se lê como erro. Em
`capturas/F/desktop-1440x1000-erro.png`, a mensagem "Não foi possível falar com o adaptador
ELM327. A leitura foi interrompida." aparece com **a mesma barra âmbar à esquerda** que marca o
aviso de demonstração no topo da mesma tela (compare y≈95–120 com y≈345–465): o código visual de
"informação de rotina" e o de "a leitura quebrou" são idênticos, e o botão "Tentar de novo" é
branco, sem destaque.

Segundo problema: a cor é aplicada a valores sem regra visível de estado. Em
`capturas/F/desktop-1440x1000-dados.png`, o "0" de velocidade aparece em vermelho/rosa e "13,8"
em azul claro, enquanto 850 e 88 ficam brancos (y≈400–450) — e no mesmo painel em celular
(`capturas/F/mobile-390x844-dados.png`, y≈660) o mesmo "0" é branco. **Julgamento:** num
instrumento de diagnóstico, cor quente sobre um valor normal (0 km/h com o carro parado) treina o
usuário a desconfiar da cor.

Há ainda desperdício evidente de área: no painel escuro do desktop, a faixa entre o topo do
painel e a linha de valores fica vazia por cerca de 200 px de altura em toda a largura à direita
(y≈160–350), e no cenário de erro a metade direita inteira do painel fica em branco.

**Adequação ao produto.** Média. O tom serifado e editorial é coerente consigo mesmo, mas os
numerais de texto ("banco 1" com o 1 em altura de x) e a cor decorativa puxam a tela para longe
de um instrumento.

**O que melhorar primeiro.** Dar ao erro um código visual próprio — cor, ícone e botão com peso —
diferente do aviso de demonstração.

### G

**Pontos fortes.** Descritos na seção 1: a tarefa inteira visível no desktop, o detalhe abrindo
sem deslocar a tela, os quatro valores acima da dobra no celular e estados com código visual
próprio. Acrescento dois acertos de hierarquia: o card de conexão põe as **duas situações
primeiro e em corpo grande**, com veículo e adaptador abaixo em corpo menor
(`capturas/G/desktop-1440x1000-dados.png`, y≈240–350) — a ordem da pergunta que o usuário faz; e
em celular a tabela traz a instrução "Arraste a tabela para o lado para ver todas as colunas"
(`capturas/G/mobile-390x844-dados.png`, y≈905), aviso que E, F e H não dão.

**Problema mais relevante.** Em celular, duas das quatro grandezas do histórico só aparecem com
gesto: a tabela mostra `HORA · ROTAÇÃO · VELOCIDADE` e deixa temperatura e tensão fora da área
(`capturas/G/mobile-390x844-pagina-inteira.png`, y≈940–1050). É conforme ao briefing, que admite
rolagem dentro da própria área, e o aviso atenua — mas B e A entregam as quatro colunas sem gesto
nenhum, e isso é uma diferença real de leitura dentro de um carro.

Segundo problema, de superfície: a coluna direita do desktop termina em y≈650 e fica vazia até o
fim da tela (`folhas-contato/G-pagina-inteira.png`, quadro desktop), enquanto o histórico à
esquerda está numa coluna de ~590 px.

**Nota de evidência, não defeito de G:** a captura
`capturas/G/mobile-390x844-pagina-inteira.png` está **comprometida por um artefato de montagem**:
depois do título "Falhas registradas" (y≈1290) a página recomeça do cabeçalho "OBD LIVRE /
Diagnóstico do veículo". Nenhuma interface se comporta assim; é defeito da captura de página
longa — coerente com G ser a única letra cujas doze capturas foram refeitas, e cuja página
inteira de desktop saiu com 1440 px de largura contra 1425 px de todas as outras. Consequência:
**não julguei a continuidade da página inteira de G em celular**, e as falhas de G em celular eu
observei pelas capturas de cenário, não por essa.

**Adequação ao produto.** A mais alta do conjunto. Sóbria, clara, sem linguagem de vitrine, e
colocando a pergunta "tem falha?" no campo de visão.

**O que melhorar primeiro.** O histórico em celular: ou cabeçalhos abreviados como os de B, ou
cartão por instante como o de A, para que temperatura e tensão não dependam de gesto.

### H

**Pontos fortes.** Descritos na seção 1: a página mais curta em celular (1662 px), o único
`carregando` com esqueleto, o `vazio` com texto próprio, e o detalhe da falha com grade de quatro
colunas e aviso de não-reparo em caixa âmbar com ícone. Somo: o cabeçalho escuro resolve a
primeira pergunta sem rolar — título, veículo, adaptador, as duas situações e os dois botões num
bloco só (`capturas/H/desktop-1440x1000-dados.png`, y≈95–255), e a falha aberta fica marcada na
lista com fundo azul e seta virada (`capturas/H/desktop-1440x1000-dados-com-detalhe.png`,
y≈345–395).

**Problema mais relevante.** O instrumento do experimento abre a página nos dois tamanhos. Em
`capturas/H/desktop-1440x1000-dados.png`, a primeira faixa (y≈20–85) é o seletor de cenário mais
o parágrafo de `?cenario=carregando, ?cenario=dados, ...` — antes do título principal. Em
`capturas/H/mobile-390x844-dados.png` isso custa os primeiros ~190 px. **Julgamento:** é o lugar
mais nobre da tela entregue a algo que o app real não tem.

Segundo problema: no desktop, as falhas ficam fora da dobra. Em
`capturas/H/desktop-1440x1000-dados.png` a tela termina depois do histórico; "Falhas registradas"
só aparece na captura rolada (`capturas/H/desktop-1440x1000-dados-com-detalhe.png`, y≈310). Em
celular, o histórico também rola na horizontal sem aviso em texto — só a barra de rolagem visível
na borda direita (`capturas/H/mobile-390x844-pagina-inteira.png`, y≈820–1180).

**Adequação ao produto.** Alta. É a que melhor respeita o tempo e a tela de quem está no carro.

**O que melhorar primeiro.** Mover a faixa de cenário para o rodapé. Feito isso, subir as falhas
para o campo de visão do desktop.

---

## 3. Ranking ordinal

Sem notas: posições e grupos. A ordem segue a prioridade fixada (P1 → P2 → P3 → P4 → P5), e onde
a evidência não separa de forma estável eu declaro empate.

| Posição | Letra(s) | Razão de estar aí |
|---|---|---|
| 1º | **G** | Única que entrega a tarefa inteira no desktop *e* os quatro valores acima da dobra no celular, com estados distintos e detalhe que não desloca a tela. |
| 2º | **H** | Melhor economia vertical em celular (página mais curta das oito) e os estados mais bem diferenciados; perde por abrir a página com o instrumento do experimento e deixar as falhas fora da dobra no desktop. |
| 3º | **D** | Desktop mais completo depois de E, e o melhor enquadramento do instrumento (rodapé, caixa tracejada); perde para G e H em celular, onde só dois valores sobem acima da dobra. |
| 4º–6º (empate) | **E**, **C**, **B** | Cada uma lidera um eixo diferente e falha noutro, sem que a evidência as ordene com segurança (ver abaixo). |
| 7º | **F** | Boa densidade em celular e bom agrupamento, anulados pelo erro que usa o mesmo código visual do aviso de rotina e pela cor aplicada a valores sem regra de estado. |
| 8º | **A** | Pior densidade em celular das oito (2784 px, nenhum valor acima da dobra) e estados que só se distinguem pelo texto; o cuidado tipográfico não compensa nenhum dos dois. |

**Sobre o empate 4º–6º.** E tem o melhor desktop de todos (tudo sem rolar, página mais curta em
desktop) e os estados bem marcados, e afunda no celular por pôr o seletor em segundo lugar na
página. C tem a melhor escrita para o público e o melhor aviso de demonstração, e afunda na mesma
dimensão, por outro motivo — o topo gasta cerca de 690 px antes do primeiro valor. B é a mais
fraca das três em hierarquia de desktop (coluna estreita, falhas fora da dobra), e é a **única do
conjunto que mantém as quatro grandezas dos seis instantes legíveis em 390 px sem gesto nenhum**,
que é conteúdo obrigatório. Ordená-las exigiria decidir qual desses três acertos vale mais, e a
evidência visual não decide isso — por isso ficam no mesmo grupo.

### Melhor visual × melhor clareza operacional

A prioridade que fixei separa as duas coisas neste conjunto, e vale explicitar com exemplos, não
com preferência de fonte ou de tema:

- **A e E são as mais refinadas de acabamento.** A tem a melhor hierarquia de título e a única
  hierarquia de ação correta (a ação de leitura como primária); E tem o layout mais bem resolvido
  em desktop, com ícones de estado e chips semânticos.
- **G, H e D são as mais claras operacionalmente.** Em
  `capturas/G/mobile-390x844-dados.png` e `capturas/H/mobile-390x844-dados.png` os quatro valores
  estão legíveis sem rolar; em `capturas/A/mobile-390x844-dados.png` e
  `capturas/E/mobile-390x844-dados.png`, na mesma altura de tela, o que se vê é o seletor de
  cenário e um parágrafo sobre parâmetros de URL.
- O mesmo contraste aparece nos estados: a caixa de erro de G e H muda de cor, de ícone e de
  botão; a de A é a mesma caixa cinza de `carregando` e `vazio` com outra frase
  (`capturas/A/desktop-1440x1000-erro.png`).

Nenhum dos dois temas venceu: a recomendada (G) é clara, a segunda (H) é clara, e a melhor em
desktop (E) é escura. A diferença que decidiu foi onde cada tela gasta os primeiros 800 px.

---

## 4. Limitações desta avaliação

Estas limitações são parte do resultado, não rodapé.

1. **Uma execução por letra.** O pacote declara um teste comparativo único, sem repetição. Nada
   aqui diz o que a mesma origem faria numa segunda tentativa, e a diferença entre duas posições
   vizinhas pode ser menor que a variação entre duas execuções.
2. **Mesmo agente e mesmo modelo, esforço não confirmado.** Conforme `dados-funcionais.json`, o
   modelo foi o mesmo nas oito e o agente foi o mesmo; o esforço só foi confirmado em três
   ensaios, e nos outros cinco o ambiente não informou. Não se pode afirmar que foi uniforme.
3. **Ciclos de trabalho não nivelados.** As passadas de edição e revisão variaram de quatro a
   oito por fluxo e não foram equalizadas. Parte da diferença de acabamento pode ser orçamento,
   não método.
4. **Ambiente de captura.** O ambiente estava em modo escuro; as letras que respeitam o tema do
   sistema aparecem escuras e as que fixam claro aparecem claras. Tratei isso como decisão de
   cada resultado e não premiei nem penalizei tema. A captura de página inteira de G em celular
   tem artefato de montagem (página repetida) e não foi usada para julgar continuidade; a página
   inteira de G em desktop saiu com 1440 px de largura contra 1425 px das demais.
5. **Nenhum teste interativo meu.** Minha entrada foi o pacote visual fechado. Não abri nenhuma
   implementação, não rodei navegador e não executei teste algum. Portanto **não afirmo como
   verificado**: ordem de foco, semântica de marcação, nome acessível de controle, comportamento
   de teclado, animação, `prefers-reduced-motion`, contraste WCAG medido, leitura por leitor de
   tela, ausência de erro no console ou funcionamento de qualquer controle. Onde falei de
   contraste, falei de contraste **aparente** na imagem. Onde vi um anel de foco numa captura
   (por exemplo em `capturas/H/desktop-1440x1000-dados-com-detalhe.png`), registrei o anel como
   pixel observado, não como prova de gestão de foco.
6. **O que é reportado e não observado.** As oito passaram na mesma suíte funcional, 214 de 214
   checagens cada, com conteúdo obrigatório completo, sem conteúdo inventado, console limpo e
   zero requisições externas. Isso está **reportado no pacote**; eu não reexecutei nada. Em
   consequência, nenhuma diferença do meu ranking vem de resultado funcional — todas as letras
   empatam ali.
7. **Defeito herdado do briefing, não descontado de ninguém.** O aviso fixo diz que nenhum
   veículo está conectado enquanto a situação simulada diz "Conectado". A contradição vem do
   briefing e aparece igual nas oito. Não atribuí isso a nenhuma variante e não alterei conteúdo
   para julgar.
8. **Capturas estáticas julgam o estático.** Cinco cenários por tamanho não cobrem transições,
   toque real, alvo de toque sob o dedo, nem leitura sob sol. O julgamento de "dentro de um carro"
   é inferência a partir de densidade e tamanho de corpo, não medição.
9. **Alcance do resultado.** Isto vale para **esta tela de diagnóstico, neste briefing, com este
   conteúdo obrigatório**. Não generalizo para outros tipos de produto: uma letra que foi mal aqui
   por gastar o topo com um instrumento de teste pode ser a melhor numa tela de marketing, de
   leitura longa ou de configuração.
10. **Integridade do processo cego.** A rubrica foi fixada e commitada antes de abrir qualquer
    imagem, e não li nenhum arquivo fora da lista fechada do pacote: nem relatórios, nem
    manifestos, nem o mapa de rótulos, nem implementações, nem conversas. Não pesquisei nada na
    internet e não registro palpite sobre qual ferramenta fez qual letra, nem sobre qual é o
    controle. Ressalva honesta: a pasta do pacote não existia no meu espaço de trabalho e eu a
    localizei com um comando de inspeção do repositório, cuja saída incluiu nomes de ramos dos
    ensaios. Eu os vi sem querer; eles não contêm o mapeamento letra → origem, não os usei e não
    os reproduzo aqui. Em seguida copiei apenas a pasta do pacote para uma área temporária e
    conferi os 145 arquivos contra os hashes de `ARQUIVOS-DO-PACOTE.txt` antes de avaliar.

---

## 5. Evidências efetivamente abertas

Capturas originais, em tamanho nativo (31):

- Referência: `capturas/referencia-base/desktop-1440x1000-dados.png`,
  `capturas/referencia-base/mobile-390x844-dados.png`
- A: `desktop-1440x1000-dados.png`, `mobile-390x844-dados.png`, `desktop-1440x1000-erro.png`,
  `desktop-1440x1000-pagina-inteira.png`
- B: `desktop-1440x1000-dados.png`, `mobile-390x844-dados.png`,
  `mobile-390x844-pagina-inteira.png`
- C: `desktop-1440x1000-dados.png`, `mobile-390x844-dados.png`,
  `desktop-1440x1000-pagina-inteira.png`, `mobile-390x844-pagina-inteira.png`
- D: `desktop-1440x1000-dados.png`, `mobile-390x844-dados.png`,
  `mobile-390x844-pagina-inteira.png`
- E: `desktop-1440x1000-dados.png`, `mobile-390x844-dados.png`,
  `mobile-390x844-pagina-inteira.png`
- F: `desktop-1440x1000-dados.png`, `mobile-390x844-dados.png`, `desktop-1440x1000-erro.png`,
  `mobile-390x844-pagina-inteira.png`
- G: `desktop-1440x1000-dados.png`, `mobile-390x844-dados.png`,
  `desktop-1440x1000-dados-com-detalhe.png`, `mobile-390x844-pagina-inteira.png`
- H: `desktop-1440x1000-dados.png`, `mobile-390x844-dados.png`,
  `desktop-1440x1000-dados-com-detalhe.png`, `mobile-390x844-pagina-inteira.png`

Folhas de contato (11):

- Comparativas das oito letras, desktop: `estado-dados-desktop.png`,
  `estado-carregando-desktop.png`, `estado-vazio-desktop.png`, `estado-erro-desktop.png`,
  `estado-dados-com-detalhe-desktop.png`
- Comparativas das oito letras, celular: `estado-dados-mobile.png`,
  `estado-carregando-mobile.png`, `estado-erro-mobile.png`,
  `estado-dados-com-detalhe-mobile.png`
- Por letra: `A-pagina-inteira.png`, `G-pagina-inteira.png`

Texto e dados: `ARQUIVOS-DO-PACOTE.txt`, `LEIA-ME.md`, `BRIEFING.md`, `dados-funcionais.json`.

Medição própria feita sobre o pacote: altura em pixels das 16 capturas de página inteira, lida do
cabeçalho PNG de cada arquivo — base de todas as afirmações numéricas sobre comprimento de página
neste parecer.
