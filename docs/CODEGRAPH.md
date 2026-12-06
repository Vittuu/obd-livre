# CodeGraph no OBD Livre

O [CodeGraph](https://github.com/colbymchenry/codegraph) está fixado na versão 1.6.7
como dependência de desenvolvimento. Ele indexa o repositório num grafo de símbolos
(funções, classes, importações) e responde quem chama o quê, o que uma mudança afeta
e quais testes cobrem o trecho alterado.

O aplicativo continua sem dependências em tempo de execução: o CodeGraph é só
ferramenta de desenvolvimento, não entra no bundle nem no APK — o APK copia apenas os
assets declarados em `android/app/build.gradle`.

## Preparar o índice

Na raiz do projeto, com Node.js 22 ou mais recente:

```powershell
npm ci
npm run codegraph:init
npm run codegraph:status
```

O índice fica em `.codegraph/` e **não é versionado** (há uma entrada para a pasta no
`.gitignore`). Cada clone, worktree ou máquina gera o seu próprio — inclusive as
worktrees do Orca, que também precisam do `npm ci` antes do `codegraph:init`.

No PowerShell, use `npm.cmd` se a política de execução bloquear o `npm.ps1`.

## Consultar pela linha de comando

```powershell
npm run codegraph:status
npm run codegraph -- explore "App beginDrive endDrive syncNow" --max-files 3
npm run codegraph -- impact syncNow --file js/data/sync.js --depth 2
npm run codegraph -- affected js/main.js js/data/sync.js
npm run codegraph -- cycles
npm run codegraph -- help
```

| Comando | Para que serve |
| --- | --- |
| `explore <consulta>` | Localiza os símbolos de um fluxo e mostra o código com o caminho de chamadas |
| `impact <símbolo>` | Lista o que depende do símbolo e quebra se ele mudar |
| `affected <arquivos>` | Aponta os arquivos de teste ligados aos arquivos alterados |
| `cycles` | Lista importações circulares (sai com código 1 se houver alguma) |
| `sync` | Atualiza o índice depois de editar arquivos |
| `status` | Mostra o tamanho do índice e se ele está atualizado |

Rode `npm run codegraph:sync` antes de consultar depois de editar arquivos. A
atualização automática só acontece enquanto o servidor MCP está ativo, pois é ele que
mantém o observador de arquivos.

O wrapper `tools/codegraph.mjs` chama o CLI instalado em `node_modules`, fixa a pasta
do projeto como raiz e desliga a telemetria de uso (`CODEGRAPH_TELEMETRY=0`).

## Integração MCP

O `.mcp.json` na raiz do repositório está versionado, então qualquer agente que abra
este projeto recebe a ferramenta `codegraph_explore` sem configuração por máquina:

```json
{
  "mcpServers": {
    "codegraph": {
      "type": "stdio",
      "command": "node",
      "args": ["tools/codegraph.mjs", "serve", "--mcp", "--path", ".", "--no-telemetry"]
    }
  }
}
```

Os caminhos são relativos à raiz do projeto, que é o diretório de trabalho do cliente
MCP — por isso o arquivo funciona em qualquer máquina e em qualquer worktree, sem
precisar de ajuste. O único requisito é que o `npm ci` tenha sido executado naquele
checkout, porque o wrapper usa o CLI de `node_modules`.

A ferramenta exposta é `codegraph_explore`: ela aceita uma pergunta em linguagem
natural ou uma lista de nomes de símbolos e devolve o código com número de linha, o
caminho de chamadas entre eles e o raio de impacto da mudança.

O servidor pode ser iniciado à mão com `npm run codegraph:mcp` — útil só para
depuração, já que ele fala JSON-RPC por stdio e não tem saída legível.

Quando dois processos abrem o mesmo checkout, o segundo avisa que está servindo
`in-process (degraded)`: ele responde às consultas, mas sem observador de arquivos.
Nesse caso rode `npm run codegraph:sync` depois de editar, ou encerre o processo
concorrente com `npm run codegraph -- daemon`.

## Como usar antes de mudar código

1. Sincronizar o índice e consultar `explore` para localizar o fluxo desejado.
2. Consultar `impact` com o símbolo e `--file` para evitar nomes ambíguos.
3. Consultar `affected` com os arquivos planejados e revisar os testes sugeridos.
4. Confirmar no código e rodar os testes; o grafo não comprova cobertura.

Chamadas dinâmicas, eventos, WebView e Bluetooth exigem confirmação direta no código.
A seleção de testes é uma ajuda, não substitui `npm test` nem a validação no aparelho.

## No CI (GitHub Actions)

O `.github/workflows/testes.yml` roda a **suíte inteira** (`npm test`) nos três
eventos: `pull_request`, `push` em `main` e `workflow_dispatch`. Não há seleção de
testes no CI, e não há `continue-on-error` em passo nenhum: falha de teste reprova o
check. O job de PR roda `npm ci` antes (a suíte em si não tem dependências; o `npm ci`
está ali para o dia em que tiver).

O `.github/workflows/android.yml` continua como estava: ele roda `npm test` inteiro
antes de compilar o APK no push para `main`.

### Por que a seleção pelo diff não está no CI

A seleção com `codegraph affected` foi montada, medida no runner e descartada. Medido
no mesmo runner `ubuntu-latest`, na mesma corrida:

| | Testes | Passo dos testes | Job inteiro |
| --- | --- | --- | --- |
| Seleção pelo diff (`js/data/sync.js` + `js/obd/dtc.js`) | 329 em 9 arquivos | 5 s | 20 s |
| Suíte inteira | 935 em 23 arquivos | 7 s | 15 s |

Com a suíte deste tamanho a seleção **não** economiza tempo de parede: os 2 s
poupados nos testes não cobrem o `npm ci` (3 s), o `codegraph:init` (4 s) e o checkout
com histórico completo. O custo de indexar é fixo e o da suíte cresce, então **vale
revisar esta escolha quando o tempo da suíte passar de uns 30 s.** O comando que o CI
usaria é este:

```bash
git fetch --no-tags origin "+refs/heads/$BASE:refs/remotes/origin/$BASE"
git diff --name-only "origin/$BASE...HEAD" |
  node tools/codegraph.mjs affected --stdin --quiet
```

A saída com `--quiet` é só a lista de caminhos, um por linha, que vai direto para
`node --test`. Ele precisa do checkout com `fetch-depth: 0` (o `git diff` contra a base
precisa da base mesclada) e do `npm run codegraph:init` antes.

Além do tempo, há um ponto cego a tratar antes de voltar com a seleção: os arquivos que
os testes leem como **texto**, e não por `import`, não aparecem no grafo. Medido neste
repositório, `affected` devolve lista vazia para `sw.js`, `index.html`,
`deploy/docker/instalar.sh` e `android/app/build.gradle` — mesmo havendo
`tests/sw.test.js`, `tests/pwa.test.js` e `tests/deploy.test.js` cobrindo exatamente
esses arquivos.

### O `affected` como ferramenta local

Antes de abrir PR, use o `affected` na sua máquina para rodar só o que a sua mudança
alcança e ter resposta em segundos:

```powershell
npm run codegraph:sync
npm run codegraph -- affected js/data/sync.js js/obd/dtc.js
```

Em PowerShell, com o diff do seu branch:

```powershell
git diff --name-only origin/main...HEAD | node tools/codegraph.mjs affected --stdin --quiet
```

É uma ajuda para o laço curto de edição, não o critério de merge: antes de abrir o PR,
rode `npm test` inteiro — é o que o CI vai rodar.

### O `tests/deploy.test.js` no Linux

No runner Linux não há o problema do Windows: o `bash` existe, então os 5 testes que
chamam o `instalar.sh` de verdade rodam (no Windows eles ficam ignorados sem a variável
`OBD_TEST_BASH`). Dos 935 testes, só 1 fica ignorado no Linux, e é um caso de nome
curto 8.3 do Windows.
