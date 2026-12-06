# Apresentação da comparação

Tudo o que foi montado para olhar os resultados lado a lado. **Nada aqui avalia, dá nota ou
declara vencedor** — isso é da etapa seguinte, com um avaliador cego que o coordenador inicia.

Estado: **6 de 8 variantes coletadas**. C e D ainda em execução.

---

## O que tem aqui

| Caminho | O que é |
|---|---|
| [`COLETA.md`](COLETA.md) | integridade, discrepâncias e limitações dos ensaios coletados |
| [`classificacao-aplicacao.json`](classificacao-aplicacao.json) | como a ferramenta de cada letra foi aplicada, com evidência |
| [`coleta.json`](coleta.json) | índice de máquina da coleta (gerado) |
| `comparador/` | a galeria A–H, para abrir no navegador |
| `pacote-cego/` | o pacote fechado para o avaliador cego |
| `modelos/pacote-leia-me.md` | o texto que vira o `LEIA-ME.md` do pacote |
| `evidencias/` | capturas do comparador e do visual, como prova de que funcionam |
| `scripts/` | os três scripts que montam tudo |
| `../coleta/<letra>/` | a cópia exportada de cada ensaio |

Cada `coleta/<letra>/` tem `implementacao/` (a tela navegável), `relatorio.md`, `manifesto.json`
(bruto, como o ensaio entregou), `evidencias/` e `PROCEDENCIA.json` com workspace, commit e o
sha256 de cada arquivo exportado.

## Como subir o comparador

Um servidor local só, numa porta livre. 8181 costuma estar ocupada pelos ensaios; 8201 estava
livre nesta máquina.

```sh
cd experiments/ui-skills-benchmark
node scripts/servir.mjs --raiz . --porta 8201
```

Depois, no navegador: **http://127.0.0.1:8201/apresentacao/comparador/index.html**

Não publique, não exponha na rede e não suba link público.

O comparador traz:

- as oito letras mais a **base como referência separada**, que não é variante;
- seletor de cenário (os seis) e de tamanho (desktop 1440x1000, mobile 390x844);
- três modos de exibição: duas por linha, uma por linha (maior) e comparar duas escolhidas —
  nada de oito miniaturas ilegíveis;
- **pendente** onde o ensaio ainda não chegou, sem tela inventada;
- link para abrir a **cópia navegável** de cada implementação e a pasta de evidências, servidas
  daqui, sem depender de nenhum servidor dos ensaios;
- botão **Revelar as ferramentas**, que lê `comparacao-cega/mapa-cego.json` só quando alguém
  clica. Recarregar a página volta ao estado cego.

## Pacote para a avaliação cega

`apresentacao/pacote-cego/` é o que o novo avaliador recebe, e **só isso**:

```
pacote-cego/
  LEIA-ME.md               instruções e critérios comuns
  BRIEFING.md              o briefing que todas receberam
  dados-funcionais.json    contagem de testes, tema e limitações de captura, por letra
  capturas/<letra>/        as doze capturas nativas
  capturas/referencia-base/ a tela de partida
```

Não entram no pacote: nome de ferramenta, relatório de execução, manifesto, mapa de rótulos,
`FONTES.md`, `classificacao-aplicacao.json`, `COLETA.md` nem conversa de ninguém.

## Visual inline do chat

`apresentacao/scripts/gerar_visual_chat.py` monta um HTML autocontido para mostrar dentro do
chat: galeria A–H, alternância desktop/mobile, clique para ampliar e botão de revelar que só
mostra os nomes quando alguém pede.

```sh
python apresentacao/scripts/gerar_visual_chat.py --destino "<pasta de chat-scratch do chat>"
```

A prévia atual, **incompleta e marcada como tal**, está em
`chat-scratch/17fc4bd1c1fc65c1ddd06646b2e6194f/previa-comparacao-telas.html` (260 KB, sem nenhuma
requisição de rede, imagens embutidas em `data:`). O arquivo final sai do mesmo script, depois
de C e D entrarem na coleta.

## Os três scripts

```sh
# 1. exporta os ensaios concluídos e confere integridade
node apresentacao/scripts/coletar.mjs
node apresentacao/scripts/coletar.mjs --so C,D        # só os que faltavam

# 2. monta os dados neutros do comparador e o pacote cego
node apresentacao/scripts/gerar-apresentacao.mjs

# 3. monta o visual do chat
python apresentacao/scripts/gerar_visual_chat.py --destino "<pasta do chat>"
```

Para incluir C e D quando chegarem, basta trocar `pendente: true` pelo workspace, commit e pasta
de evidências na lista `ENSAIOS` do topo de `coletar.mjs`, e rodar os três na ordem.

## Regras que esta pasta respeita

- A base, o briefing e os validadores comuns continuam intactos — conferido por `git` em todos
  os ensaios.
- As árvores dos ensaios não foram modificadas: a coleta só exporta.
- Correção de coleta, se precisar, é feita na cópia desta pasta e registrada em `COLETA.md`.
  Nenhuma implementação que será avaliada foi editada.
- A identidade das ferramentas mora só em `comparacao-cega/mapa-cego.json`, que não é
  versionado, e em `classificacao-aplicacao.json`, que não entra no pacote cego.
