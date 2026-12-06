# Comparação cega A–H

As oito variantes são avaliadas com rótulo, não com nome. Quem avalia só descobre qual skill
produziu qual tela **depois** de escrever as anotações.

## Por que cega

Os nomes das candidatas carregam reputação, e reputação contamina a leitura de uma tela. O
rótulo tira isso do caminho. O controle sem skill entra no mesmo sorteio, de propósito: se
ninguém conseguir distingui-lo das candidatas, isso também é um resultado.

## Como preparar

1. Gerar o sorteio, uma única vez:

   ```sh
   node scripts/sortear-rotulos.mjs
   # ou, para um sorteio reproduzível:
   node scripts/sortear-rotulos.mjs --semente 20261206
   ```

   Isso grava `comparacao-cega/mapa-cego.json`. O script **recusa** sobrescrever um mapa
   existente, para não embaralhar um ensaio em andamento.

2. O mapa **não é versionado** (está no `.gitignore` do experimento). O coordenador o guarda
   fora das pastas das variantes e não o repassa a nenhum executor.

3. Cada ensaio é rodado com o rótulo sorteado: a pasta da variante é `variantes/<rotulo>/` e as
   evidências vão para `evidencias/<rotulo>/`. **O executor não precisa saber o rótulo de mais
   ninguém, e não deve saber.**

## Como avaliar

```sh
node scripts/servir.mjs --raiz .
```

Abra `http://127.0.0.1:8181/comparacao-cega/index.html`.

A página mostra as oito variantes lado a lado, com seletor de cenário (carregando, dados, vazio,
erro, detalhe da falha aberto, página inteira) e de tamanho (desktop 1440x1000, mobile 390x844).

Para cada rótulo há dois campos:

- **Observação** — o que dá para medir ou citar: contraste medido, elemento que estourou,
  estado que não apareceu, texto que sumiu, erro no console.
- **Julgamento** — opinião, escrita como opinião, com o porquê: fluxo de leitura, hierarquia,
  legibilidade, consistência, adequação a um app de diagnóstico usado dentro do carro.

O botão **"Montar JSON das anotações"** junta tudo num JSON para colar no quadro consolidado.

**Não há campo de nota, de estrela ou de classificação, de propósito.**

## Quando revelar

Só depois que as anotações dos oito rótulos estiverem escritas. Aí o botão
**"Revelar as ferramentas"** lê o `mapa-cego.json` e escreve o nome de cada uma sob o rótulo.

Depois da revelação, não reescreva as anotações. Se a revelação mudar sua leitura, escreva isso
como um comentário novo, datado, dizendo que veio depois de saber o nome.

## Ordem de leitura sugerida

1. Cenário `dados`, desktop: o que a tela entrega primeiro.
2. Cenário `dados`, mobile: o que sobrevive em 390 px.
3. `carregando`, `vazio` e `erro`: se os estados continuam distinguíveis.
4. `dados-com-detalhe`: se o detalhe da falha continua legível e sem sugerir reparo.
5. `pagina-inteira`: ritmo e consistência do conjunto.

## O que não fazer

- Não usar popularidade, estrelas do GitHub ou reputação do autor como critério.
- Não declarar vencedor a partir desta rodada. São oito execuções únicas, numa tela, com um
  agente. Ver `PROTOCOLO.md`, seção 8.
- Não comparar "quem fez mais mudanças": uma variante pode acertar mudando pouco.
- Não premiar uma variante que ficou bonita removendo informação. Isso é falha de aceitação, e o
  `verificar.mjs` precisa tê-la pegado.
