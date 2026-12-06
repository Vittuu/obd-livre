# Apresentação da comparação

Tudo o que foi montado para olhar os oito resultados lado a lado, mais a entrega final.

O resultado está em [`../PARECER-CONSOLIDADO.md`](../PARECER-CONSOLIDADO.md); o parecer bruto do
avaliador cego, preservado sem edição, em [`../avaliacao-cega/`](../avaliacao-cega/).

Estado: **8 de 8 coletadas e avaliadas**. Falta a conferência final do coordenador.

---

## O que tem aqui

| Caminho | O que é |
|---|---|
| [`COLETA.md`](COLETA.md) | integridade, discrepâncias e limitações dos oito ensaios |
| [`classificacao-aplicacao.json`](classificacao-aplicacao.json) | como a ferramenta de cada letra foi aplicada, com evidência |
| [`coleta.json`](coleta.json) | índice de máquina da coleta (gerado) |
| `comparador/` | a galeria A–H, para abrir no navegador |
| `pacote-cego/` | o pacote fechado para o avaliador cego (gerado) |
| `modelos/pacote-leia-me.md` | o texto que vira o `LEIA-ME.md` do pacote |
| `evidencias/` | capturas do comparador e do visual, como prova de que funcionam |
| `anexos-evidencia/` | arquivos tirados do conjunto principal, preservados e identificados |
| `scripts/` | os cinco scripts que montam tudo |
| `../coleta/<letra>/` | a cópia exportada de cada ensaio |

Cada `coleta/<letra>/` tem `implementacao/` (a tela navegável), `relatorio.md`, `manifesto.json`
(bruto, como o ensaio entregou), `evidencias/` e `PROCEDENCIA.json` com workspace, commit e o
sha256 de cada arquivo exportado.

## Como subir o comparador

Um servidor local só, numa porta livre. 8181 e 8191–8199 foram usadas pelos ensaios; 8201 estava
livre nesta máquina.

```sh
cd experiments/ui-skills-benchmark
node scripts/servir.mjs --raiz . --porta 8201
```

Depois, no navegador: **http://127.0.0.1:8201/apresentacao/comparador/index.html**

Não publique, não exponha na rede e não suba link público.

> **Encerrar o servidor.** Anote o PID no momento em que criar o processo e confira que ele ainda
> corresponde a este comando e a este diretório antes de encerrá-lo. **Nunca** encerre processos
> filtrando por nome, por padrão de linha de comando ou por intervalo de portas: outros
> workspaces rodam servidores com o mesmo nome de script, e uma limpeza por nome já derrubou
> dois ensaios em execução nesta máquina.

O comparador traz:

- as oito letras mais a **base como referência separada**, que não é variante;
- seletor de cenário (os seis) e de tamanho (desktop 1440x1000, mobile 390x844);
- três modos de exibição: duas por linha, uma por linha (maior) e comparar duas escolhidas;
- por letra: checagens, tema, tamanho real das capturas e observações de captura;
- link para abrir a **cópia navegável** de cada implementação e a pasta de evidências, servidas
  daqui, sem depender de nenhum servidor dos ensaios;
- botão **Revelar as ferramentas**, que lê `comparacao-cega/mapa-cego.json` só quando alguém
  clica. **Recarregar a página volta ao estado cego.**

## Pacote para a avaliação cega

**Caminho:** `experiments/ui-skills-benchmark/apresentacao/pacote-cego/`

O pacote **passou a ser versionado**: antes era só artefato derivado, e o avaliador cego teve de
procurá-lo num workspace irmão e copiá-lo para uma área temporária antes de conferir os hashes.

A **lista fechada** está em `pacote-cego/ARQUIVOS-DO-PACOTE.txt`, com tamanho e sha256 de cada
arquivo. São **144 arquivos** — um a menos que os 145 que o avaliador conferiu, porque a captura
de página inteira de G em celular saiu do conjunto por artefato de montagem (ver
`anexos-evidencia/`). A lista exata que ele viu está congelada em
`../avaliacao-cega/pacote-avaliado-ARQUIVOS.txt`.

```
pacote-cego/
  ARQUIVOS-DO-PACOTE.txt   a lista fechada
  LEIA-ME.md               instruções e critérios comuns
  BRIEFING.md              o briefing que todas receberam
  dados-funcionais.json    testes, tema, dimensões e limitações de captura, por letra
  capturas/<letra>/        as doze capturas nativas, tamanho original (8 letras)
  capturas/referencia-base/ a tela de partida
  folhas-contato/          34 folhas de contato (ver abaixo)
```

Não entram no pacote: nome de ferramenta, relatório de execução, manifesto, mapa de rótulos,
`FONTES.md`, `classificacao-aplicacao.json`, `COLETA.md`, as capturas auxiliares de modo claro,
as capturas que um ensaio descartou e guardou para auditoria, nem conversa de ninguém.

As oito letras estão no mesmo tamanho: **1440x1000** no desktop e **390x844** no mobile,
conferido pelo cabeçalho PNG de cada arquivo.

### Folhas de contato

Em `pacote-cego/folhas-contato/`, montadas das mesmas capturas, reduzidas proporcionalmente e
**nunca cortadas**. As originais continuam em `capturas/<letra>/`.

| Folha | O que mostra |
|---|---|
| `<letra>-desktop-estados.png` | os cinco cenários daquela letra, em desktop |
| `<letra>-mobile-estados.png` | os mesmos cinco, em mobile |
| `<letra>-pagina-inteira.png` | a página inteira, desktop e mobile |
| `estado-<cenario>-desktop.png` | o mesmo cenário nas oito letras, mesma escala |
| `estado-<cenario>-mobile.png` | idem, em mobile |

## Visual inline do chat

`apresentacao/scripts/gerar_visual_chat.py` monta um HTML autocontido: galeria A–H, alternância
desktop/mobile, clique para ampliar e botão de revelar que só mostra os nomes quando alguém pede.

| Arquivo em `chat-scratch/17fc4bd1c1fc65c1ddd06646b2e6194f/` | O que é |
|---|---|
| `previa-comparacao-telas.html` | a prévia antiga, com seis letras, marcada como incompleta |
| `comparacao-telas-final-a-h.html` | o primeiro final, com as capturas antigas de G |
| `comparacao-telas-final-a-h-v2.html` | a versão com as capturas recapturadas de G |
| `comparacao-telas-resultado-a-h.html` | **o atual**: revelar mostra nomes, posição e a síntese, 342,7 KB |

Os três são autocontidos, sem nenhuma requisição de rede, com as imagens embutidas em `data:`,
tokens do Orca com valor de reserva, sem `100vh` e sem cartão externo envolvendo tudo. Nenhum
arquivo anterior foi sobrescrito: cada geração sai com nome novo.

## Os quatro scripts

```sh
# 1. exporta os ensaios e confere integridade
node apresentacao/scripts/coletar.mjs
node apresentacao/scripts/coletar.mjs --so C,D        # só algumas letras

# 2. monta os dados neutros do comparador e o pacote cego
node apresentacao/scripts/gerar-apresentacao.mjs

# 3. monta as folhas de contato e fecha a lista de arquivos do pacote
python apresentacao/scripts/gerar_folhas_contato.py

# 4. monta o visual do chat
python apresentacao/scripts/gerar_visual_chat.py --destino "<pasta de chat-scratch>" --nome "<novo>.html"

# 5. monta o ZIP autocontido da entrega, com hashes e validação
python apresentacao/scripts/empacotar_entrega.py --destino "<pasta>" --nome "<novo>.zip"
```

`pacote-cego/` é gerado pelos passos 2 e 3 a partir de `coleta/`, e agora também é versionado. A
entrega funciona a partir dos arquivos, sem servidor — o servidor só serve para navegar nas
implementações pelo comparador.

## Regras que esta pasta respeita

- A base, o briefing e os validadores comuns continuam intactos — conferido por `git` nos oito
  ensaios.
- As árvores dos ensaios não foram modificadas: a coleta só exporta snapshots commitados.
- Correção de coleta, quando precisa, é feita na cópia desta pasta e registrada em `COLETA.md`.
  Nenhuma implementação que será avaliada foi editada.
- A identidade das ferramentas mora só em `comparacao-cega/mapa-cego.json`, que não é
  versionado, e em `classificacao-aplicacao.json`, que não entra no pacote cego.
