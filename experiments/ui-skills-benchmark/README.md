# Comparação de sete skills de UI — base congelada

Experimento autocontido: a mesma tela, melhorada oito vezes de forma independente — por sete
skills de UI e por um controle sem skill — para comparar o que cada uma entrega.

Esta pasta é **só a preparação**. Nenhuma variante foi produzida aqui, nenhuma skill foi
instalada ou executada, nenhuma nota foi atribuída e nenhum vencedor foi declarado.

Nada fora de `experiments/ui-skills-benchmark/` foi tocado. O aplicativo OBD Livre continua
exatamente como estava.

---

## O que cada executor precisa ler

Na ordem, e só isto:

| Ordem | Arquivo | Para quê |
|---|---|---|
| 1 | [`BRIEFING.md`](BRIEFING.md) | o trabalho, o conteúdo obrigatório, o contrato e os critérios de aceitação |
| 2 | [`base/index.html`](base/index.html), [`base/estilo.css`](base/estilo.css), [`base/app.js`](base/app.js) | a tela de partida |
| 3 | [`PROTOCOLO.md`](PROTOCOLO.md), seções 4 e 5 | como instalar a skill designada e como rodar o ensaio |
| 4 | [`MANIFESTO.md`](MANIFESTO.md) | o que entregar ao final |

**Um executor não lê** `FONTES.md`, `fontes/`, `COMPARACAO-CEGA.md`, `comparacao-cega/`, nem a
pasta ou o relatório de qualquer outra variante. Esse material é do coordenador.

O executor de controle não recebe nem o nome das candidatas.

## Estrutura

```
experiments/ui-skills-benchmark/
  README.md                 este índice
  BRIEFING.md               briefing imutável das oito variantes
  PROTOCOLO.md              protocolo dos ensaios, isolamento, avaliação, limitações
  FONTES.md                 as sete fontes oficiais, fixadas por SHA  (coordenador)
  MANIFESTO.md              formato de coleta
  COMPARACAO-CEGA.md        avaliação com rótulos A–H                 (coordenador)

  base/                     a tela de partida: index.html, estilo.css, app.js
  scripts/                  servir, verificar, capturar, sortear rótulos
  fontes/fontes.json        metadados das fontes, em JSON             (coordenador)
  manifesto/                esquema e exemplo do manifesto
  comparacao-cega/          página de comparação A–H                  (coordenador)
  evidencias/base/          verificação e capturas da base
  variantes/<rotulo>/       criado por cada ensaio (ainda não existe)
```

## A tela-base

Uma tela de diagnóstico veicular, feita para o dono do carro: conectar o adaptador, iniciar a
leitura, entender os valores e as falhas. **Protótipo com dados simulados**, marcado como
demonstração na própria interface — não é ferramenta de diagnóstico real.

Dados fictícios fixos: Chevrolet Onix 2020, 1.0 Turbo Flex; adaptador ELM327 Bluetooth; 850 rpm,
0 km/h, 88 °C, 13,8 V; histórico de seis amostras; falhas P0171 e P0300 com descrição factual
curta e sem recomendação de reparo.

Comportamentos: conectar/desconectar, iniciar/pausar leitura, lista de falhas, detalhe de uma
falha, e quatro cenários alternáveis (`carregando`, `dados`, `vazio`, `erro`) pelo seletor da
tela ou pelo endereço (`?cenario=…`).

HTML, CSS e JavaScript locais. Sem framework, sem build, sem dependência, sem rede. A base é
correta e funcional, e **sem refinamento visual de propósito** — é esse refinamento que cada
variante vai propor.

## Comandos

Tudo roda a partir desta pasta, com Node 22 ou mais novo. Não há nada para instalar.

```sh
# 1. servir (deixe rodando num terminal)
node scripts/servir.mjs --raiz .
#    http://127.0.0.1:8181/base/index.html

# 2. verificar as funcionalidades, em desktop e mobile
node scripts/verificar.mjs --saida evidencias/base/verificacao.json
#    de uma variante:
node scripts/verificar.mjs --caminho /variantes/C/index.html --saida evidencias/C/verificacao.json

# 3. capturar desktop 1440x1000 e mobile 390x844, nos mesmos cenários
node scripts/capturar.mjs --variante base
node scripts/capturar.mjs --variante C --caminho /variantes/C/index.html

# 4. sortear os rótulos cegos (uma vez só, pelo coordenador)
node scripts/sortear-rotulos.mjs
```

`verificar.mjs` e `capturar.mjs` dirigem o **browser embutido do Orca** pela CLI `orca`,
seguindo a referência `references/browser.md` do `orca-cli`. Eles usam `ORCA_CLI_COMMAND` quando
o Orca a define, e caem em `orca` fora dela. Reaproveitar uma aba já aberta:
`--page <browserPageId>` (o id vem de `orca tab list --json`).

## Evidências da base

Verificação: **214 de 214 checagens passaram**, 0 falharam — 105 em desktop 1440x1000, 105 em
mobile 390x844, mais 4 do cenário aberto pelo endereço. Relatório completo em
[`evidencias/base/verificacao.json`](evidencias/base/verificacao.json).

Capturas em [`evidencias/base/`](evidencias/base/): doze arquivos, seis por tamanho
(`carregando`, `dados`, `vazio`, `erro`, `dados-com-detalhe`, `pagina-inteira`).

As checagens cobrem estrutura (todos os `data-testid`, `lang`, um `h1`), conteúdo obrigatório
(veículo, motor, adaptador, os quatro valores, as seis linhas do histórico, as duas falhas, o
aviso de demonstração), os quatro cenários, conectar/desconectar, iniciar/pausar, abrir e fechar
o detalhe da falha, ausência de sugestão de reparo, recuperação a partir do erro, overflow
horizontal e nome acessível de cada controle focável.

## O que esta preparação não faz

- Não produz nenhuma das oito variantes.
- Não instala e não executa nenhuma skill. O que `FONTES.md` diz sobre scripts e runtime vem da
  leitura dos SKILL.md e da listagem das árvores nos SHA fixados, e está marcado como tal.
- Não atribui nota, não classifica e não declara vencedor.
- Não abre PR, não publica e não faz push.

## Limitações conhecidas

Estão todas em [`PROTOCOLO.md`](PROTOCOLO.md), seção 8. As três mais importantes:

1. É **uma rodada, uma tela, um agente** — não é um benchmark.
2. O agente dos oito ensaios é **Claude**, escolha operacional do coordenador depois de duas
   falhas do Codex. Os resultados valem para esta rodada com Claude e não se generalizam para
   outro agente.
3. As candidatas **não são do mesmo tipo**: três têm scripts, quatro são só texto, e duas são
   revisoras que dependem do agente para implementar. Não há equivalência funcional entre elas.

## Commit que congela a base

O commit desta pasta é o ponto de partida dos oito ensaios. Todos os workspaces de variante
são criados a partir dele, sem exceção. O SHA está no relatório entregue ao coordenador e em
`git log -- experiments/ui-skills-benchmark`.
