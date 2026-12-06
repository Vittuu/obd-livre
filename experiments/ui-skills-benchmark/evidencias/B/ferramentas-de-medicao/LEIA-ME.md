# Ferramentas de medição da variante B

**Isto não faz parte da variante.** A variante entregue (`resultado/`) é três arquivos sem
dependência nenhuma. O que está aqui é o instrumental que mediu a tela no navegador para a
revisão `better-interface` ter evidência medida em vez de opinião, guardado para a medição poder
ser refeita.

Os scripts rodavam de `<workspace>/.ensaio-ferramentas/` e falam com o navegador embutido do Orca
pela ponte `experiments/ui-skills-benchmark/scripts/orca.mjs` do próprio experimento. Para rodar
de novo a partir daqui, os caminhos relativos a `../experiments/...` precisam ser ajustados.

## Como rodar

```sh
# noutro terminal, servindo a raiz do experimento
node scripts/servir.mjs --raiz . --porta 8194

node medir.mjs  --base http://127.0.0.1:8194 --caminho /resultado/index.html --largura 1440 --altura 1000 > B-desktop.json
node contraste.mjs B-desktop.json

node rodar.mjs checar.js  --base http://127.0.0.1:8194 --caminho /resultado/index.html --largura 390 --altura 844 --mobile
node rodar.mjs checar2.js --base http://127.0.0.1:8194 --caminho /resultado/index.html
node rodar.mjs medidor-claro.js --antes aplicar-claro.js --base http://127.0.0.1:8194 --caminho /resultado/index.html
node tokens.mjs
```

## O que é cada arquivo

| Arquivo | O que faz |
|---|---|
| `medir.mjs` | abre a URL no navegador do Orca, ajusta o viewport e roda `medidor.js` na página; devolve medições, console e rede |
| `medidor.js` | roda dentro da página: cor, fundo realmente pintado, corpo, peso, altura de linha, caixa, borda, controles focáveis, elementos passando da borda, medida de linha |
| `contraste.mjs` | lê a saída de `medir.mjs` e calcula o contraste WCAG 2 de cada par com `culori`, já com o limiar certo por corpo e peso |
| `rodar.mjs` | roda um `.js` qualquer dentro da página; `--antes` roda outro antes, `--clicar` clica em `data-testid` |
| `checar.js` | refluxo, excesso de rolagem do histórico, pista visível, textos de estado e visibilidade por cenário |
| `checar2.js` | conectar/desconectar, pausar/iniciar, abrir/fechar o detalhe com foco, e `document.getAnimations()` |
| `aplicar-claro.js` | resolve os tokens do `:root` "pelado" do `estilo.css` para hex e os reaplica em linha, com as transições desligadas, para medir a aparência clara num navegador que só reporta a escura |
| `medidor-claro.js` | a mesma medição de pares, para rodar depois de `aplicar-claro.js` |
| `foco.js`, `foco2.js`, `medir-foco.mjs`, `anel-foco.mjs` | tentativa de medir o anel de foco renderizado e a rolagem do histórico; é o que demonstra que `document.hasFocus()` é `false` na aba do Orca e que `:focus-visible` nunca casa |
| `tokens.mjs` | gera as rampas em OKLCH com `culori`, emite em hex e mede todos os pares que a tela renderiza, nas duas aparências, mais as variantes de contraste aumentado |
| `rampas.mjs` | versão exploratória de `tokens.mjs`, usada para escolher os passos |
| `dados-brutos/` | saída crua de `medir.mjs` para a base e para o resultado, nas duas larguras, mais a aparência clara |

## Dependência

`culori` (4.x), instalada no diretório de rascunho da sessão, fora da variante e fora do
repositório. `contraste.mjs` e `tokens.mjs` a alcançam por um `createRequire` com caminho
absoluto, que precisa ser trocado para rodar noutra máquina.

## Armadilhas encontradas, para quem for repetir

1. **`orca eval` perde barras invertidas no argv.** Uma expressão com `/\s+/g` chega na página
   como `/s+/g`, o que silenciosamente troca cada `s` por espaço e estraga a medição. Por isso
   todo script medidor vai em base64 e é executado como `new Function(atob("..."))`.
2. **O Git Bash do MSYS converte caminhos nos argumentos.** `--url http://127.0.0.1:8181/base/...`
   vira `https://http//127.0.0.1:8181C:/Program Files/Git/base/...`. Os scripts que falam com o
   Orca precisam ser chamados do PowerShell.
3. **A aba embutida não pinta.** `document.hasFocus()` é `false`, `:focus-visible` nunca casa, e
   uma transição de cor em curso fica congelada no valor antigo — `getComputedStyle` devolve o
   valor antigo para sempre. Medir cor depois de trocar token exige desligar as transições antes.
