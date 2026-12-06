# Pacote de avaliação cega

Este pacote é tudo o que você recebe. Ele é fechado de propósito: não há nome de ferramenta,
relatório de execução, mapa de rótulos, lista de fontes nem conversa de ninguém aqui dentro.

## O que tem aqui

| Arquivo | O que é |
|---|---|
| `ARQUIVOS-DO-PACOTE.txt` | a **lista fechada**: estes arquivos, e apenas estes |
| `BRIEFING.md` | o briefing único que todas as variantes receberam |
| `capturas/<letra>/` | as doze capturas nativas daquela variante, em tamanho original |
| `capturas/referencia-base/` | a tela de partida, igual para todas — **referência, não variante** |
| `folhas-contato/` | as mesmas capturas montadas lado a lado, para comparar |
| `dados-funcionais.json` | contagem de testes, tema, dimensões e limitações de captura, por letra |

Cada pasta de letra traz, em desktop 1440x1000 e mobile 390x844, os cenários
`dados`, `carregando`, `vazio`, `erro`, `dados-com-detalhe` e `pagina-inteira`.

As oito letras **A a H** estão aqui. Nenhuma falta.

### Folhas de contato

Montadas a partir das mesmas capturas, reduzidas proporcionalmente e **nunca cortadas**. As
originais continuam em `capturas/<letra>/` e são a fonte para qualquer detalhe.

| Folha | O que mostra |
|---|---|
| `<letra>-desktop-estados.png` | os cinco cenários daquela letra, em desktop |
| `<letra>-mobile-estados.png` | os mesmos cinco, em mobile |
| `<letra>-pagina-inteira.png` | a página inteira, desktop e mobile |
| `estado-<cenario>-desktop.png` | **o mesmo cenário nas oito letras**, mesma escala |
| `estado-<cenario>-mobile.png` | idem, em mobile |

Para comparar as letras entre si, comece pelas folhas `estado-*`. Para examinar uma letra a
fundo, use a folha dela e depois a captura original.

## O produto

**OBD Livre**: app gratuito, sem anúncios e sem cadastro, que lê a central de um carro por um
adaptador ELM327. Quem usa é o dono do carro, não um mecânico, muitas vezes dentro do veículo.
A tela é um protótipo com dados simulados, marcado como demonstração na própria interface.

O briefing completo, com o conteúdo obrigatório e o que era proibido inventar, está em
`BRIEFING.md`. Leia antes de olhar as capturas.

## Como avaliar

Separe sempre **observação** de **julgamento**:

- **Observação** é o que dá para medir ou citar: um texto que sumiu, um estado que não se
  distingue de outro, um elemento cortado, um contraste visivelmente baixo, uma informação
  obrigatória ausente.
- **Julgamento** é opinião, e deve ser escrita como opinião, com o porquê.

Dimensões, nesta ordem:

1. **Preservação do conteúdo** — todos os valores, as seis linhas do histórico, as duas falhas,
   os avisos de demonstração e de "não indica reparo" continuam na tela?
2. **Fluxo de leitura e hierarquia** — o que o dono do carro vê primeiro é o que importa?
3. **Legibilidade e densidade** — dá para ler rápido, dentro de um carro, no celular?
4. **Estados** — `carregando`, `vazio` e `erro` se distinguem entre si e de `dados`?
5. **Comportamento visível** — o detalhe da falha aparece legível e sem sugerir reparo?
6. **Consistência e acabamento** — o conjunto parece um sistema só?
7. **Adequação ao produto** — é um app gratuito de diagnóstico, não uma landing page.

## Limitações que você precisa levar em conta

As notas em `dados-funcionais.json` valem como parte das instruções:

- **Tema.** O ambiente de captura estava em modo escuro. As variantes que respeitam o tema do
  sistema aparecem escuras; as que fixam claro aparecem claras. Isso é decisão de cada
  resultado, não diferença de ambiente. Nenhum token foi injetado e nenhum estilo foi mudado
  para igualar o tema. Capturas auxiliares em modo claro, quando existem, estão marcadas como
  modificadas e não substituem as padronizadas.
- **Medições.** As medições de contraste e acessibilidade de cada variante foram feitas por quem
  executou, com cobertura diferente entre elas. Não forme ranking numérico a partir delas.
- **Tempo.** Tempo de execução não compara velocidade: a máquina rodou vários ensaios em
  paralelo.
- **Orçamento.** As passadas de edição e de revisão variaram por fluxo, de 4 a 8, e não foram
  niveladas. **Isto não é um benchmark científico com orçamento idêntico**: é um teste
  comparativo único, uma execução por ferramenta.
- **Modelo e esforço.** O modelo foi o mesmo nas oito, e o agente foi Claude em todas. O
  esforço só foi confirmado em três ensaios; nos outros cinco o ambiente não informou. Não se
  pode afirmar que o esforço foi uniforme.
- **Dimensões.** As oito letras estão no mesmo tamanho: **1440x1000** nos cenários de desktop e
  **390x844** nos de mobile, conferido arquivo a arquivo pelo cabeçalho PNG. A página inteira tem
  a largura do viewport e a altura natural da página, que varia de uma letra para outra porque as
  telas têm comprimentos diferentes — isso é resultado, não defeito de captura.
- **Testes.** Todas as variantes coletadas passaram na mesma suíte funcional. A contagem está em
  `dados-funcionais.json`. Passar na suíte não diz nada sobre qualidade visual.

## O que não fazer

- Não tente descobrir qual ferramenta fez qual letra, e não registre palpite sobre isso.
- Não dê nota numérica, não monte ranking e não declare vencedor sem que isso lhe seja pedido
  explicitamente.
- Não trate "mudou mais" como "melhor": uma variante pode acertar mudando pouco.
- Não premie uma tela que ficou bonita removendo informação obrigatória.
- Uma das letras é um **controle sem skill nenhuma**. Não tente adivinhar qual.
