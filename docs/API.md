# OBD Livre API

Servidor pequeno (Node.js 22+, sem dependências) que junta as **viagens** medidas pelo app OBD Livre
com os **abastecimentos** que você registra (por exemplo, pelo seu bot). O app é só a ponte entre o
adaptador OBD e o servidor: ele manda as **leituras ao vivo**, e é o servidor que as guarda, monta as
viagens e calcula o consumo, com o mesmo código que o app usa na tela. Com viagens e abastecimentos, ele
calcula o que nenhum dos lados sabe sozinho:

- **consumo real** entre tanques cheios (km do carro ÷ litros da bomba);
- **custo por km** e gasto por período;
- o **km de uma rota** pelo contador do próprio carro, inclusive o que foi rodado com o app desligado;
- os **ajustes do veículo** (combustível no tanque, proporção de etanol, preço por litro e fator de
  calibração), deduzidos dos abastecimentos e aplicados sozinhos pelo app.

```
 App OBD Livre ──(leituras)─▶  OBD Livre API  ◀──(abastecimentos, consultas)── bot "Extra"
       ▲                            │
       └─── ajustes do veículo ─────┘
```

## Rodar o servidor

**Num computador sempre ligado, com Linux e Docker** (recomendado): o instalador
`deploy/docker/instalar.sh` sobe o container e liga o HTTPS pelo Tailscale Serve. O app e o bot usam
`https://<servidor>.<sua-rede>.ts.net:8642`, de qualquer lugar. Passo a passo em [SERVIDOR.md](SERVIDOR.md).

**No Windows:** na pasta do OBD Livre, dê dois cliques em **`iniciar-api.bat`**. Ele confere o Node.js,
avisa se o Windows marcou a sua rede como pública e reinicia o servidor sozinho se ele parar de forma
inesperada. **Deixe a janela aberta**: fechando, o app e o bot param de alcançar o servidor. Para abrir
junto com o Windows, crie um atalho do `iniciar-api.bat` na pasta que abre com **Win+R → `shell:startup`**.

Pelo terminal, de dentro da pasta do OBD Livre: `npm run api` (ou direto `node server/server.js`).
No PowerShell do Windows os dois funcionam.

Na primeira execução o servidor cria um **token** de acesso, guarda em `server/data/config.json` e mostra
na janela. Ele tem o formato `k7xq-m2pv-9fzr-4tbn-wq8h`, fácil de digitar no celular. A janela também
mostra os endereços:

- **Neste computador** (`http://127.0.0.1:8642/api/v1`): é o que o bot usa, no mesmo PC.
- **Na rede local**, um por rede, com o nome dela: no app, use o da rede **Wi-Fi** (em geral
  `http://192.168.x.x:8642`). Com o Tailscale no PC e no celular, o endereço `100.x` funciona também fora
  de casa, até pelo 4G.

| Variável de ambiente | Padrão | Para quê |
|---|---|---|
| `PORT` | `8642` | Porta HTTP. Se outro programa já usar a porta, o servidor avisa ao iniciar e explica como trocar (linha `PORT` do `iniciar-api.bat`). |
| `HOST` | `0.0.0.0` | Interface (o padrão aceita conexões da rede local, para o celular alcançar) |
| `OBD_API_TOKEN` | gerado na primeira execução | Token de acesso (sobrescreve o do `config.json`) |
| `OBD_API_DATA` | `server/data` | Pasta dos dados (`db.json`, `config.json`, as cópias de segurança e a pasta `readings`) |
| `OBD_API_PUBLIC_URL` | vazio | Endereço que o app e o bot usam quando o servidor fica atrás do Docker e do Tailscale Serve (ex.: `https://servidor.sua-rede.ts.net:8642`). Com ele, a mensagem de início mostra só esse endereço. O `instalar.sh` preenche. |

**Windows e o celular:** numa rede marcada como **pública**, o firewall do Windows bloqueia as conexões
que vêm do celular. Em **Configurações → Rede e Internet → Wi-Fi → (sua rede)**, escolha **Rede privada**
em "Tipo de perfil de rede", e permita o Node.js em redes privadas quando o Windows perguntar.

**Os dados** ficam em `server/data`: `db.json` (viagens e abastecimentos), `config.json` (token) e a pasta
`readings`, com as leituras ao vivo de cada viagem (veja `POST /trips/{tripId}/readings`). Antes da
primeira gravação de cada dia o servidor copia o `db.json` para `db.json.bak-AAAA-MM-DD` e guarda as 7
cópias mais recentes. Se o `db.json` estiver danificado, o servidor **não inicia** e explica como voltar
para uma cópia. Não edite o `db.json` com o servidor aberto: ele regrava o arquivo e desfaz a edição. Ao
atualizar o OBD Livre, leve a pasta `server/data` junto.

## Regras gerais

- Base: `https://<servidor>.<sua-rede>.ts.net:8642/api/v1` no servidor Linux com Tailscale Serve, ou
  `http://<servidor>:8642/api/v1` com o servidor no PC. No mesmo PC, use `127.0.0.1` e não `localhost`: no Windows,
  `localhost` tenta primeiro o IPv6, que o servidor não escuta, e alguns programas demoram 2 s em cada
  chamada por isso.
- **Autenticação:** cabeçalho `Authorization: Bearer <token>` em todas as rotas, exceto `/`, `GET /health`
  e `GET /openapi.json`. Sem token ou com token errado: `401`.
- **Formato:** JSON UTF-8 nas requisições e respostas. Datas em ISO 8601 (`2026-12-05T08:30:00-03:00`).
  Números com ponto decimal. Corpo de no máximo 1 MB.
- **CORS:** liberado (`Access-Control-Allow-Origin: *`), para a versão web do app funcionar.
- **Erros:** `{ "error": { "code": "...", "message": "mensagem em português" } }` com status
  `400` (dados inválidos), `401`, `404`, `405`, `413` (corpo grande demais) ou `500`. Quando um campo
  é inválido (`code: "validation_error"`), o erro também traz `field` com o nome do campo.
- **Idempotência e correções (uma regra só para viagens e abastecimentos):** os dois têm `id`.
  Reenviar o mesmo `id` **atualiza** o registro, sem duplicar, e **só mudam os campos que vêm no
  pedido**: os outros ficam como estão, e um campo enviado como `null` é apagado. Os campos
  obrigatórios valem só ao criar o registro. O app usa isso para reenviar com segurança depois de uma
  falha de rede, e o bot corrige um registro mandando o mesmo `id` com um campo só.
  As exceções, por campo, estão em cada endpoint: em viagens, `startedAt`, `endedAt` e `distanceKm`
  não podem ser apagados, e `fuelUnit` e `correction` ignoram `null`; em abastecimentos, `fullTank`
  ignora `null`.
- **Para o bot, comece por `GET /briefing`:** numa só chamada vêm os km da rota, o consumo, o último
  abastecimento, a calibração e os avisos. As outras rotas de consulta são para detalhe.

## Endpoints

### `GET /` e `GET /api/v1` (sem token)
Respondem `{ "ok": true, "service": "obd-livre-api", "version": "1.4.0", "message": "OBD Livre API no ar…" }`.
Serve para conferir, no navegador do celular, que ele alcança o PC.

### `GET /health` (sem token)
`200 { "ok": true, "service": "obd-livre-api", "version": "1.4.0" }`

### `GET /openapi.json` (sem token)
Especificação OpenAPI 3.1 de toda a API, com a descrição de cada campo. Frameworks de bot que importam
ferramentas a partir de OpenAPI podem usar este endereço direto.

### `POST /trips`, usado pelo bot e por versões antigas do app
Registra (ou atualiza, pelo `id`) uma viagem. Uma viagem vai da conexão com o carro até desligar
a ignição ou desconectar. O app atual não usa mais esta rota: ele manda as leituras ao vivo
(`POST /trips/{tripId}/readings`, abaixo) e o servidor grava a viagem com estes mesmos campos. Ela
continua aceita para o bot (correções) e para as versões antigas do app.

```json
{
  "id": "2f6c3a1e-8d4b-4c1e-9a7f-0b1c2d3e4f50", // obrigatório, texto (UUID gerado pelo app)
  "startedAt": "2026-12-05T08:02:11.000Z", // obrigatório
  "endedAt": "2026-12-05T08:41:57.000Z",   // obrigatório, >= startedAt
  "distanceKm": 18.42,              // obrigatório, >= 0 (km medidos pelo app)
  "fuelUsed": 1.63,                 // estimado pelo app (litros; m³ para GNV), >= 0
  "fuelUnit": "L",                  // "L" ou "m³" (também aceita "l" e "m3"; padrão: "m³" quando
                                    //   fuel é "gnv", senão "L")
  "idleFuelUsed": 0.12,             // gasto com o carro parado
  "durationS": 2386,
  "maxSpeedKmh": 96,
  "avgKmPerUnit": 11.3,             // pode ser null
  "cost": 10.25,                    // R$ pelo preço configurado no app; pode ser null
  "fuel": "flex",                   // gasolina_c | gasolina_premium | etanol | flex | gnv
  "ethanolShare": 0.5,              // só para "flex" (0 a 1); nos outros fica null
  "method": "map",                  // map | maf | pid5e | null
  "correction": 1.0,                // fator de correção em uso no app (padrão 1)
  "carDistanceStartKm": 12034,      // contador do carro "km desde que os códigos foram apagados"
  "carDistanceEndKm": 12052,        //   (PID 31), no início e no fim; null se o carro não informa
  "odometerStartKm": null,          // hodômetro informado pela central (PID A6), no início e no fim;
  "odometerEndKm": null,            //   poucos carros informam
  "vehicle": { "label": "Meu carro", "vin": "9BW…" },
  "appVersion": "0.3.0"
}
```
Resposta: `201` (nova) ou `200` (atualizada) com a viagem gravada, que inclui `firstReceivedAt` e
`receivedAt`. A viagem gravada sempre traz todos os campos: os que não vieram ficam `null`, exceto
`fuelUnit` e `correction`, que recebem o padrão. Viagens gravadas antes dos contadores do carro voltam
com eles em `null`.

- **Os dois carimbos de chegada:** `receivedAt` é quando o servidor recebeu **esta versão** do
  registro — cada correção o desloca para o momento dela. `firstReceivedAt` é quando o registro
  **chegou pela primeira vez** e é gravado uma única vez: nenhuma correção o move. Por isso ele é a
  evidência de que o celular entregou viagem nova, e é o que o `dataCompleteness` do `/briefing` usa
  (veja `mayBeMissingTrips`). Em viagens gravadas antes deste campo existir, o servidor o preenche com
  o `receivedAt` que elas tinham — o único instante de chegada que esses registros guardaram — e, daí
  em diante, ele também não se move mais; fica `null` apenas se a viagem também não tiver
  `receivedAt`. Abastecimentos têm só o `receivedAt`: nenhum cálculo depende da primeira chegada deles.

- **Correção:** vale a regra única (veja "Regras gerais"): reenviar o mesmo `id` muda **só os campos
  enviados**, e `null` apaga um campo opcional. `startedAt`, `endedAt` e `distanceKm` são obrigatórios
  ao registrar e **não podem ser apagados** depois (`null` neles é `400`); `fuelUnit` e `correction`
  têm padrão e **ignoram `null`** (ficam como estão). `fuelUnit` acompanha o combustível quando não
  vem no pedido, e `ethanolShare` só é gravado em tanque `flex`. A regra `endedAt >= startedAt` é
  conferida no registro já mesclado, não só no que o pedido enviou.

### `GET /trips?from=&to=&limit=`
Lista as viagens com `endedAt` dentro de `[from, to)`, mais recentes primeiro. `limit` vai de 1 a 1000;
o padrão é 100. Resposta: `{ "trips": [ … ], "count": n, "hasMore": false }`. Com `hasMore: true` há
mais viagens no período: peça de novo com um `limit` maior ou um período menor (não há cursor de
página; como a lista vem da mais recente para a mais antiga, use o horário do registro mais antigo
que já recebeu como `to` da janela seguinte).

### `GET /trips/{id}`
`200` com a viagem gravada (o mesmo objeto da lista e do `POST`), ou `404`. Serve para conferir uma
correção sem listar e filtrar.

### `DELETE /trips/{id}`
`200 { "deleted": true }` ou `404`. Apaga também as leituras ao vivo da viagem; uma viagem curta demais,
que só tem leituras, também pode ser apagada assim. `404` só quando não há nem viagem nem leituras.

### `POST /trips/{tripId}/readings`, usado pelo app
O app passou a mandar as **leituras ao vivo**, em vez de montar a viagem no celular: ele não grava mais
nada no aparelho. Durante a viagem ele envia **lotes** com os ciclos de leitura do adaptador, e o
servidor guarda, monta a viagem e calcula o consumo. `tripId` segue a mesma regra do `id` das viagens; o
app gera um por viagem (da conexão com o carro até desligar a ignição ou desconectar), e ele vira o `id`
da viagem em `/trips`.

```json
{
  "seq": 0,                          // obrigatório: número do lote na viagem (0, 1, 2…)
  "startedAt": "2026-12-05T08:02:11.000Z",  // obrigatório: início da viagem (vale o do 1º lote guardado)
  "final": false,                    // true no último lote: a viagem acabou (pode vir com samples vazio)
  "vehicle": { "label": "Meu carro", "vin": "9BW…" },  // opcional; vale o do lote mais recente
  "config": {                        // opcional: os ajustes de consumo do app; vale o do lote mais recente
    "fuel": "flex", "ethanolShare": 0.5, "displacementL": 1.0, "ve": 0.85,
    "correction": 1.0, "pricePerUnit": 6.29, "method": "auto"
  },
  "appVersion": "0.4.0",
  "samples": [                       // obrigatório: de 0 a 1000 ciclos de leitura, em ordem de t
    { "t": 1765000000000, "v": { "0D": 42, "0C": 1800, "0B": 38.5, "1001": 12.6 } }
  ]
}
```
- **`t`** é o instante do ciclo em milissegundos desde 1970. **`v`** tem um valor por PID: a chave é o
  PID em hexadecimal maiúsculo, de 2 a 4 dígitos (`"0D"` velocidade, `"0C"` rotação, `"31"` contador de
  km da central, `"A6"` hodômetro, `"1001"`…), e o valor é um número ou `null` quando a leitura falhou.
  Um PID omitido não foi consultado naquele ciclo. O app manda os valores e as falhas explícitas,
  menos os PIDs que ele mesmo calcula (consumo instantâneo, km/L, distância).
- **Lote inválido é recusado inteiro** (`400 validation_error`, com `field` apontando o problema, por
  exemplo `samples[3].v.0D`). Corpo de no máximo 1 MB, como o resto da API.
- **Resposta:** `200 { "ok": true, "tripId": "…", "seq": 0, "duplicate": false, "stored": 12 }`, só
  depois de o lote estar gravado no disco. `stored` é quantas leituras desse lote o servidor guardou.
- **Idempotência:** reenviar o mesmo `seq` da mesma viagem não grava nada de novo e responde `200` com
  `duplicate: true`. Lotes podem chegar **fora de ordem** (um reenvio depois de falta de rede): o servidor
  ordena as leituras por `t`. Quando dois lotes discordam em `vehicle`, `config` ou `appVersion`, vale o
  de maior `seq`.

**Como a viagem é montada.** Todas as leituras guardadas, ordenadas por `t`, passam pelo mesmo
computador de bordo do app (`js/obd/trip-sample.js` e `js/obd/fuel.js`) com o `config` mais recente, então
o servidor chega aos mesmos km e litros que o app mostra. Daí saem `distanceKm`, `fuelUsed`, `fuelUnit`,
`idleFuelUsed`, `durationS`, `avgKmPerUnit`, `method` e `cost` (litros × `pricePerUnit`; `null` sem
preço). `maxSpeedKmh` é a maior leitura do PID `0D`; `carDistanceStartKm`/`EndKm` são a primeira e a
última do PID `31`, e `odometerStartKm`/`EndKm`, do PID `A6`. `endedAt` é a última leitura (nunca antes
de `startedAt`). A viagem é gravada em `/trips` pelo mesmo caminho do `POST /trips` (mesma validação,
mesmos `firstReceivedAt` e `receivedAt`), então `/briefing`, `/summary`, `/calibration` e o bot a enxergam
como qualquer outra viagem.

- **Viagem em andamento:** enquanto chegam lotes, a viagem em `/trips` é atualizada **no máximo uma vez
  por minuto**, para o bot já enxergar a viagem que está acontecendo.
- **Fim da viagem:** com o lote `final: true`, ou depois de **5 minutos sem lote novo** — inclusive se o
  servidor reiniciou no meio: ao voltar, ele fecha as viagens paradas há 5 minutos e conta o tempo das
  outras. Ao fechar, a viagem é sempre recalculada com tudo o que chegou.
- **Lote atrasado:** um lote que chega depois do fechamento reabre a viagem e a recalcula, com o mesmo
  `id`, sem duplicar.
- **Viagem curta demais** (menos de 0,1 km **e** menos de 2 minutos, a mesma regra do app) não entra em
  `/trips`, mas as leituras ficam guardadas.
- **Onde ficam:** fora do `db.json`, em `readings/<nome seguro>.ndjson` dentro da pasta de dados, uma linha
  por lote, só acrescentando (o nome do arquivo troca por `%XX` os caracteres que o Windows não aceita e
  as letras maiúsculas). O arquivo `<nome seguro>.closed` marca uma viagem já fechada. Se o servidor cair no
  meio de uma gravação, a última linha, incompleta, é ignorada e descartada na leitura seguinte: aquele
  lote nunca foi confirmado ao app, que o reenvia.
  Nomes que excederiam 255 bytes usam SHA-256. O `tripId` gravado no lote permite recuperar a viagem
  na inicialização.

### `GET /trips/{tripId}/readings?from=&to=`
As leituras guardadas da viagem: `{ "tripId": "…", "startedAt": "…", "samples": [ { "t": …, "v": { … } } ] }`,
ordenadas por `t`, sem lotes repetidos. `from` e `to` (opcionais, ISO 8601) filtram pelo instante da
leitura, em `[from, to)`. `404` quando não há leituras dessa viagem.

### `POST /fillups`, usado pelo bot
Registra (ou atualiza, pelo `id`) um abastecimento.

```json
{
  "id": "extra-20261205-1820",            // recomendado: um id seu, para reenviar sem duplicar
  "date": "2026-12-05T18:20:00-03:00",   // data E HORA em que abasteceu (padrão: agora)
  "liters": 38.5,                        // obrigatório: a quantidade — litros, ou m³ quando fuel é
                                         //   "gnv"; null se não foram anotados
  "total": 245.06,                       // R$ pagos; informe total OU pricePerLiter
  "fuel": "etanol",                      // opcional: o que saiu da bomba
  "fullTank": true,                      // obrigatório: encheu até desarmar a bomba? false = parcial
  "odometerKm": 48210,                   // opcional: hodômetro no painel
  "station": "Posto X",                  // opcional
  "note": "texto livre"                  // opcional
}
```
- **`date`** precisa da hora: ela decide quais viagens entram em cada tanque. Só a data (`2026-12-05`) é
  recusada.
- **`fullTank`** é obrigatório ao registrar. Um abastecimento parcial registrado como tanque cheio estraga
  o cálculo de dois tanques.
- **`liters: null`** registra um abastecimento cujos litros não foram anotados. Assim o servidor sabe que
  ele existiu, deixa fora do cálculo os intervalos que dependem dele e avisa. Não deixe de registrar: sem
  ele, o servidor junta os dois tanques vizinhos e calcula um consumo errado.
- **Valor:** com `total` ou `pricePerLiter`, o outro é calculado (total com 2 casas, preço com 3, como na
  bomba). Com os dois, ambos são gravados como vieram.
- **Correção:** vale a mesma regra única de `POST /trips` — reenviar o mesmo `id` muda **só os campos
  enviados**, e `null` apaga um campo opcional. Corrigir só os litros mantém o total pago e recalcula o
  preço por litro. `fullTank` tem padrão e **ignora `null`** (fica como está); `liters` aceita `null`,
  que quer dizer "não foram anotados".
- **GNV:** o campo da quantidade é sempre `liters`. Com `"fuel": "gnv"` ele carrega **m³**, e
  `pricePerLiter` é o preço por m³.

Resposta: `201`/`200` com o abastecimento gravado.

### `GET /fillups?from=&to=&limit=`
`{ "fillups": [ … ], "count": n, "hasMore": false }`, mais recentes primeiro (pela `date`). Mesmo
`limit` e mesma paginação de `GET /trips`.

### `GET /fillups/{id}`
`200` com o abastecimento gravado, ou `404`. É como o bot confere um registro que acabou de mandar.

### `DELETE /fillups/{id}`
`200 { "deleted": true }` ou `404`.

### `GET /summary?from=&to=`
Resumo de um período, padrão últimos 30 dias (só com `to`: os 30 dias antes dele; só com `from`: até
agora). `from` entra no período e **`to` não entra**: para incluir um abastecimento das 17:20, use
`to=…17:21`. É a rota que o bot usa para responder perguntas.

```json
{
  "period": { "from": "…", "to": "…" },
  "unit": "L",                       // unidade das quantidades: "L", ou "m³" quando o carro anda com GNV
  "trips": {
    "count": 23,                     // viagens que terminaram no período
    "distanceKm": 412.8,             // km medidos pelo app
    "carKm": 425,                    // km pelo contador do carro, da 1ª à última viagem (ou null)
    "kmWithoutApp": 12,              // km rodados entre as viagens com o app desligado (ou null)
    "kmWithoutAppBefore": null,      // km com o app desligado logo antes da 1ª viagem (ou null)
    "kmWithoutAppAfter": 3,          // km com o app desligado logo depois da última viagem (ou null)
    "durationH": 11.6,               // horas decimais (11.6 = 11 h 36 min)
    "estimatedFuel": 36.1, "estimatedKmPerUnit": 11.43, "estimatedCost": 228.4,
    "idleFuel": 2.3, "maxSpeedKmh": 118
  },
  "fillups": { "count": 2, "liters": 71.2, "total": 452.1, "avgPricePerLiter": 6.35 },
  "real": {                          // null quando nenhum intervalo entre tanques cheios serve
    "kmPerUnit": 10.8,               // km do carro ÷ litros da bomba, nos intervalos tanque cheio → tanque cheio
    "costPerKm": 0.59,
    "intervals": 1
  },
  "calibration": { "suggestedCorrection": 1.06, "basedOnIntervals": 1, "coverage": 0.97 },  // ou null
  "intervals": [                     // os 10 intervalos tanque cheio → tanque cheio mais recentes
    { "from": "…", "to": "…", "status": "ok", "trips": 31, "km": 402, "appKm": 395.2,
      "kmWithoutApp": 6, "fuel": 37.2, "estimatedFuel": 35.1, "kmPerUnit": 10.81, "total": 236.8,
      "costPerKm": 0.589, "coverage": 0.98, "reference": "counter" }
  ],
  "intervalsTotal": 1,
  "warnings": [ "texto em português explicando limites do cálculo, se houver" ]
}
```
- `trips.carKm` é o melhor número para o **km de uma rota**: é o próprio carro contando, inclusive o que
  foi rodado entre viagens com o app desligado. Sem o contador nas viagens, fica `null`; use `distanceKm`.
- Cada viagem pertence ao período em que **termina**. `kmWithoutAppBefore` e `kmWithoutAppAfter` mostram o
  que o carro rodou com o app desligado nas bordas do período; isso pode ter sido dentro ou fora dele.
- `intervals[].status`: `ok` (entra no consumo e no fator), `unknown_liters` (algum abastecimento do
  intervalo está sem os litros), `short` (menos de 20 km de viagens do app) ou `low_coverage` (o app
  registrou menos de 50% dos km do carro).

### `GET /briefing?from=&to=`
**A chamada preferida do bot.** Mesma janela e mesmas regras de `/summary` (padrão: últimos 30 dias),
mas numa resposta só vem tudo o que ele precisa para fechar uma rota e para falar de consumo — em vez
de `/summary` + `/trips` + `/fillups` + `/calibration`, quatro idas e voltas numa conversa de WhatsApp.

Os números principais vêm **arredondados** na casa que o `docs/BOT.md` manda usar (km 1 casa,
quantidades 2, km/L 1, R$ 2), com o valor cru ao lado quando faz diferença (`…Exact`), e cada bloco
traz um `text` com a **frase pronta em português**.

```json
{
  "generatedAt": "…",
  "period": { "from": "…", "to": "…", "text": "Janela de 05/12/2026 08:00 a 05/12/2026 18:05 (o fim não entra; horário do servidor)." },
  "unit": "L", "unitName": "litros",
  "route": {                       // os km para lançar na rota
    "km": 425.3,                   // null quando nenhuma viagem terminou na janela: não lance km
    "kmExact": 425.28,
    "kmSource": "car_counter",     // "car_counter" (contador do carro, o melhor) | "app" | null
    "kmSourceText": "Contador de km do próprio carro, da primeira à última viagem da janela…",
    "trips": 23, "hours": 11.6,
    "kmWithoutApp": 12.4, "kmWithoutAppBefore": null, "kmWithoutAppAfter": 3.2,
    "text": "23 viagens entre …: 425,3 km contados pelo próprio carro e 11,6 h com o carro ligado. …"
  },
  "consumption": {
    "realKmPerUnit": 10.8, "realKmPerUnitExact": 10.81, "kmPerUnitLabel": "km/L",
    "costPerKm": 0.59, "costPerKmExact": 0.589, "tanksUsed": 1,
    "estimatedKmPerUnit": 11.4,
    "fuelBought": 71.2, "spent": 452.1, "avgPricePerUnit": 6.35, "avgPricePerUnitExact": 6.349,
    "text": "Consumo real: 10,8 km/L (km do carro ÷ litros da bomba, em 1 intervalo…). …"
  },
  "lastFillup": { "fillup": { …igual a GET /fillups/{id}… }, "text": "Último abastecimento registrado: 38,50 L de etanol em …" },
  "lastClosedTank": { "interval": { …igual a um item de summary.intervals… }, "text": "Último tanque fechado, de … a …: 402,0 km com 37,20 L = 10,8 km/L, R$ 0,59 por km." },
  "calibration": {
    "suggestion": { …igual a GET /calibration… },
    "appliedAutomatically": true,  // o app aplica sozinho: não peça nada ao usuário
    "text": "Fator de calibração sugerido 1,060 (o app usava 1,000), de 2 intervalos entre tanques cheios. …"
  },
  "dataCompleteness": {            // o celular já mandou tudo dessa janela?
    "tripsInPeriod": 23,
    "lastTripEndedAt": "…", "lastTripReceivedAt": "…",  // a última viagem nova do celular (primeira chegada)
    "minutesSinceLastTripReceived": 4,
    "mayBeMissingTrips": false,
    "text": "23 viagens nessa janela; … O servidor já tem leituras de depois do fim da janela: tudo o que o celular mandou dessa janela já chegou."
  },
  "warnings": [ "os avisos do resumo, da calibração e dos dados incompletos, sem repetir" ],
  "summary": { …o corpo inteiro de GET /summary para a mesma janela… }
}
```

- `route.km` é `null` quando a janela não teve viagem nenhuma — de propósito, para o bot não lançar
  0 km. O que fazer está em `dataCompleteness.text`.
- `mayBeMissingTrips` diz se ainda pode chegar alguma leitura da janela. O app não guarda viagens: ele
  manda as leituras ao vivo e, sem rede, segura só os últimos ~10 minutos na memória, reenviando quando
  a conexão volta (o que passar disso, ou o que estava no app quando ele foi fechado, se perde). Uma
  viagem em andamento já aparece em `/trips`, atualizada no máximo a cada minuto, e fecha no fim da
  viagem ou 5 minutos depois da última leitura. Por isso é `false` quando:
  - alguma viagem, aberta ou fechada, tem leitura **depois** do fim da janela (`endedAt` depois dele);
  - ou uma viagem **nova** chegou depois do fim da janela: as leituras seguradas sem rede são
    reenviadas da mais antiga para a mais nova, então tudo o que era de antes já tinha sido mandado;
  - ou a janela terminou há **15 minutos ou mais** (`LIVE_ARRIVAL_MS`: os 10 minutos que o app segura,
    mais a atualização por minuto e uma folga): nada mais dela pode chegar, e o texto lembra que
    leituras de um período sem conexão se perderam e que o bot nunca deve inventar km.

  Nos outros casos (janela indo até agora, ou terminada há pouco) é `true`, e o texto diz o que pedir
  ao usuário: conferir se o OBD Livre está aberto no celular e alcançando o servidor (Tailscale) e
  consultar de novo em alguns minutos. "Chegou" aqui é a **primeira** chegada de uma viagem
  (`firstReceivedAt`): corrigir uma viagem antiga reescreve o `receivedAt` dela e **não** conta, para o
  aviso não desaparecer por causa de uma escrita do próprio bot. Na frase, "o celular enviou leituras
  pela última vez" usa a mais recente entre essa primeira chegada e o `endedAt` da última viagem (uma
  viagem em andamento chegou há tempo, mas o fim dela anda a cada leitura).
- `lastFillup` e `lastClosedTank` olham **todo o histórico**, não só a janela (é o que o bot precisa
  para não duplicar um abastecimento e para falar do "último tanque").

### `GET /calibration`
O fator sugerido com base nos últimos intervalos confiáveis de todo o histórico.
`{ "suggestedCorrection": 1.06, "currentCorrection": 1.0, "basedOnIntervals": 2, "coverage": 0.95,
   "lastInterval": { "from": "…", "to": "…", "distanceKm": 402.1, "realFuel": 37.2, "estimatedFuel": 35.1 },
   "unit": "L", "warnings": [ "avisos sobre os intervalos usados, se houver" ] }`
ou `{ "suggestedCorrection": null, "reason": "explicação em português" }`.

O app **aplica esse fator sozinho**, junto com os outros ajustes de `GET /vehicle-settings` (abaixo).
Ele só aceita fatores entre 0,5 e 2 e na mesma unidade do combustível em uso; fora disso, o servidor
nem publica o fator e explica por quê.

### `GET /vehicle-settings`
Os ajustes do veículo que o servidor **deduz dos abastecimentos**, para o usuário não preencher a mesma
informação no app e na conversa com o bot. O app lê esta rota em cada sincronização e aplica sozinho,
sem perguntar.

```json
{
  "version": "3f2a9c1b7d44",       // muda SÓ quando algum valor de "vehicle" muda
  "vehicle": {                     // null = os abastecimentos não dizem; o ajuste do app fica como está
    "fuel": "flex",
    "ethanolShare": 0.62,
    "pricePerUnit": 4.199,
    "correction": 1.109
  },
  "correctionUnit": "L",           // unidade em que o fator foi calculado ("L" | "m³" | null)
  "reasons": {                     // por que cada valor é o que é, em português (inclusive os null)
    "fuel": "Mistura no tanque (flex): 35,00 L de etanol + 15,00 L de gasolina comum/aditivada desde o último tanque cheio (2 abastecimentos).",
    "ethanolShare": "70% de etanol hidratado no tanque, por volume (…); com a gasolina C já sendo E30, isso dá 79% de etanol no total.",
    "pricePerUnit": "R$ 4,199 por litro, do abastecimento de 01/12/2026 18:00.",
    "correction": "Fator 1,109: litros da bomba ÷ o que o app estimou, em 1 intervalo entre tanques cheios (o app vinha usando 1,000)."
  },
  "basedOn": { "lastFillupId": "extra-20261205-1820", "lastFillupDate": "…", "tankFromDate": "…", "fillupsInTank": 2 },
  "warnings": [ "o que faltou para deduzir algum ajuste, em português" ]
}
```

Como cada valor sai:

- **`pricePerUnit`** = `pricePerLiter` do abastecimento mais recente que tem valor (R$/m³ no GNV). Se o
  mais recente não tem preço, vale o último que tem, com aviso.
- **`fuel` e `ethanolShare`** = o que há no tanque **agora**, pela sequência de abastecimentos desde o
  último `fullTank: true` (inclusive). Um combustível só no tanque → esse código. Dois ou mais líquidos
  → `flex`, com `ethanolShare` = fração de **etanol hidratado** por volume, do mesmo jeito que o app
  entende (a gasolina C já é E30 desde 01/08/2025 e a premium é E25, então a conta é feita sobre o
  etanol total e convertida para a escala do app). Uma mistura só de gasolinas fica no tipo mais
  próximo, com aviso. Um abastecimento de GNV mais recente que os líquidos manda `gnv`. Sem nenhum
  tanque cheio registrado, vale só o abastecimento mais recente, com aviso.
- **`correction`** = `suggestedCorrection` de `/calibration`, quando está entre 0,5 e 2 (a faixa que o
  app aceita). Fora dela, ou sem dados, vem `null` com o motivo em `reasons.correction`.
- **`version`** é um resumo (hash) só dos quatro valores de `vehicle`. Entre abastecimentos ela não
  muda, e o app não faz nada: silêncio total. O app guarda a última versão aplicada em
  `localStorage["obd-livre:server-settings"]`.
- **Quando o app lê:** sempre que está aberto e alcança o servidor, mesmo sem viagem. Assim um
  abastecimento registrado pelo bot chega ao app antes da viagem seguinte. Sem endereço e token em
  Ajustes → Integração, o app não faz requisição nenhuma.
- **O servidor sempre ganha:** não há resolução de conflito. O usuário pode mudar esses valores na tela
  **Consumo** do app, e eles valem até o servidor publicar uma versão nova — aí a dele vale. A tela
  **Ajustes → Integração** mostra quais ajustes vieram do servidor, quando, por quê, e avisa que ele
  sobrepõe uma edição local na próxima sincronização.

## Como o consumo real é calculado

1. Os abastecimentos com `fullTank: true` são as âncoras. Entre duas âncoras seguidas (A → B):
   - **litros reais** = soma dos litros de todos os abastecimentos depois de A, até B inclusive (parciais
     entram). Se algum deles estiver sem os litros, o intervalo fica de fora (`unknown_liters`);
   - **viagens** = as que terminaram depois de A, até B inclusive;
   - **km do carro**, nesta ordem: o `odometerKm` de A e B (hodômetro do painel); senão, o contador do
     próprio carro gravado nas viagens (`odometer…` ou `carDistance…`), da primeira à última viagem, mais
     os km do app das viagens fora desse trecho; senão, os km medidos pelo app. Um hodômetro que não
     aumenta, ou que mostra menos km do que o app registrou, é considerado erro de digitação: o servidor
     avisa e usa o contador.
2. **Consumo real** do intervalo = km do carro ÷ litros reais. Só entram intervalos com pelo menos 20 km de
   viagens do app.
3. **Cobertura** = km registrados pelo app ÷ km do carro. Abaixo de 50%, o intervalo é descartado.
   **km sem o app** = o que o carro rodou com o app desligado: entre viagens, pelo contador, ou a diferença
   para o hodômetro. A partir de 2 km (e 2% do intervalo), o resumo avisa. O consumo real já usa os km do
   carro, então esses trechos não o distorcem.
4. **Fator sugerido** = litros reais × (parte dos km rodada com o app) ÷ Σ(`fuelUsed`/`correction` de
   cada viagem), ou seja, o fator que faria a estimativa do app bater com a bomba nos trechos que ele viu.
   Média ponderada pelos km dos até 3 intervalos mais recentes.

## O app só fala com a OBD Livre API

O app é só a ponte entre o adaptador e este servidor: não há mais modo webhook, fila de viagens no
celular, lista de "viagens recusadas" nem o botão "Ajustes → Integração → Enviar agora". Um bot que
queira as viagens lê `GET /trips` ou `GET /briefing` daqui. Sem rede, o app segura só os últimos ~10
minutos de leituras na memória e reenvia quando a conexão volta; se o app fechar ou ficar sem rede por
mais tempo, o que não foi enviado se perde.

## Exemplos para o bot

```bash
# endereço do servidor: pelo Tailscale Serve (servidor Linux) ou http://127.0.0.1:8642/api/v1 no mesmo PC
BASE="https://servidor.sua-rede.ts.net:8642/api/v1"

# registrar um abastecimento (quando você contar ao bot "abasteci 38,5 L por R$ 245, enchi o tanque às 18:20")
curl -X POST "$BASE/fillups" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"id":"extra-20261205-1820","date":"2026-12-05T18:20:00-03:00","liters":38.5,"total":245.06,"fuel":"etanol","fullTank":true}'

# conferir o que ficou gravado
curl "$BASE/fillups/extra-20261205-1820" -H "Authorization: Bearer $TOKEN"

# fechar a rota do dia e falar de consumo: uma chamada só
curl "$BASE/briefing?from=2026-12-05T08:00:00-03:00&to=2026-12-05T18:05:00-03:00"   -H "Authorization: Bearer $TOKEN"

# resumo do mês, para responder "quanto gastei e qual meu consumo real?"
curl "$BASE/summary?from=2026-12-01&to=2027-01-01" -H "Authorization: Bearer $TOKEN"

# últimas viagens
curl "$BASE/trips?limit=10" -H "Authorization: Bearer $TOKEN"

# o que o app vai aplicar sozinho (combustível, etanol, preço e fator)
curl "$BASE/vehicle-settings" -H "Authorization: Bearer $TOKEN"
```

## Segurança

- O token dá acesso total aos dados: não publique. Para trocar no Windows, apague o
  `server/data/config.json` e reinicie (ou defina `OBD_API_TOKEN`); no servidor Linux, veja "Trocar o
  token" no [SERVIDOR.md](SERVIDOR.md). Depois, atualize o token no app e no bot.
- Na rede local o tráfego é HTTP comum. Pelo Tailscale Serve ele vai em HTTPS, só entre os aparelhos
  da sua rede Tailscale. Não exponha o servidor na internet sem HTTPS (e prefira não expor).
- Os dados ficam só no servidor: em `server/data` no PC, ou em `/srv/data/obd-livre` no servidor Linux.
