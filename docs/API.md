# OBD Livre API

Servidor pequeno (Node.js 22+, sem dependências) que junta as **viagens** medidas pelo app OBD Livre
com os **abastecimentos** que você registra (por exemplo, pelo seu bot). Com os dois, ele calcula
o que nenhum dos lados sabe sozinho:

- **consumo real** entre tanques cheios (km do carro ÷ litros da bomba);
- **custo por km** e gasto por período;
- o **km de uma rota** pelo contador do próprio carro, inclusive o que foi rodado com o app desligado;
- o **fator de calibração**, para o app acertar a própria estimativa.

```
 App OBD Livre ──(viagens)──▶  OBD Livre API  ◀──(abastecimentos, consultas)── bot "Extra"
       ▲                            │
       └──── fator de calibração ───┘
```

## Rodar o servidor

**Num computador sempre ligado, com Linux e Docker** (recomendado): o instalador
`deploy/docker/instalar.sh` sobe o container e liga o HTTPS pelo Tailscale Serve. O app e o bot usam
`https://<servidor>.<sua-rede>.ts.net:8642`, de qualquer lugar. Passo a passo em [SERVIDOR.md](SERVIDOR.md).

**No Windows:** na pasta do OBD Livre, dê dois cliques em **`iniciar-api.bat`**. Ele confere o Node.js,
avisa se o Windows marcou a sua rede como pública e reinicia o servidor sozinho se ele parar de forma
inesperada. **Deixe a janela aberta**: fechando, o app e o bot param de alcançar o servidor. Para abrir
junto com o Windows, crie um atalho do `iniciar-api.bat` na pasta que abre com **Win+R → `shell:startup`**.

Pelo terminal, de dentro da pasta do OBD Livre: `node server/server.js` (ou `npm.cmd run api` no
PowerShell; o `npm run api` costuma ser bloqueado pela política de scripts do Windows).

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
| `OBD_API_DATA` | `server/data` | Pasta dos dados (`db.json`, `config.json` e as cópias de segurança) |
| `OBD_API_PUBLIC_URL` | vazio | Endereço que o app e o bot usam quando o servidor fica atrás do Docker e do Tailscale Serve (ex.: `https://servidor.sua-rede.ts.net:8642`). Com ele, a mensagem de início mostra só esse endereço. O `instalar.sh` preenche. |

**Windows e o celular:** numa rede marcada como **pública**, o firewall do Windows bloqueia as conexões
que vêm do celular. Em **Configurações → Rede e Internet → Wi-Fi → (sua rede)**, escolha **Rede privada**
em "Tipo de perfil de rede", e permita o Node.js em redes privadas quando o Windows perguntar.

**Os dados** ficam em `server/data`: `db.json` (viagens e abastecimentos) e `config.json` (token). Antes da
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
- **Idempotência:** viagens e abastecimentos têm `id`. Reenviar o mesmo `id` atualiza o registro, sem
  duplicar. O app usa isso para reenviar com segurança depois de uma falha de rede, e o bot deve mandar
  sempre um `id` próprio nos abastecimentos.

## Endpoints

### `GET /` e `GET /api/v1` (sem token)
Respondem `{ "ok": true, "service": "obd-livre-api", "version": "1.1.0", "message": "OBD Livre API no ar…" }`.
Serve para conferir, no navegador do celular, que ele alcança o PC.

### `GET /health` (sem token)
`200 { "ok": true, "service": "obd-livre-api", "version": "1.1.0" }`

### `GET /openapi.json` (sem token)
Especificação OpenAPI 3.1 de toda a API, com a descrição de cada campo. Frameworks de bot que importam
ferramentas a partir de OpenAPI podem usar este endereço direto.

### `POST /trips`, usado pelo app
Registra (ou atualiza, pelo `id`) uma viagem. Uma viagem vai da conexão com o carro até desligar
a ignição ou desconectar.

```json
{
  "id": "2f6c3a1e-8d4b-4c1e-9a7f-0b1c2d3e4f50", // obrigatório, texto (UUID gerado pelo app)
  "startedAt": "2026-12-05T08:02:11.000Z", // obrigatório
  "endedAt": "2026-12-05T08:41:57.000Z",   // obrigatório, >= startedAt
  "distanceKm": 18.42,              // obrigatório, >= 0 (km medidos pelo app)
  "fuelUsed": 1.63,                 // estimado pelo app (litros; m³ para GNV), >= 0
  "fuelUnit": "L",                  // "L" | "m³" (padrão: "m³" quando fuel é "gnv", senão "L")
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
Resposta: `201` (nova) ou `200` (atualizada) com a viagem gravada, que inclui `receivedAt`. A viagem
gravada sempre traz todos os campos: os que não vieram ficam `null`, exceto `fuelUnit` e `correction`,
que recebem o padrão. Viagens gravadas antes dos contadores do carro voltam com eles em `null`.

### `GET /trips?from=&to=&limit=`
Lista as viagens com `endedAt` dentro de `[from, to)`, mais recentes primeiro. `limit` vai de 1 a 1000;
o padrão é 100. Resposta: `{ "trips": [ … ], "count": n, "hasMore": false }`. Com `hasMore: true` há
mais viagens no período: peça de novo com um `limit` maior ou um período menor.

### `DELETE /trips/{id}`
`200 { "deleted": true }` ou `404`.

### `POST /fillups`, usado pelo bot
Registra (ou atualiza, pelo `id`) um abastecimento.

```json
{
  "id": "extra-20261205-1820",            // recomendado: um id seu, para reenviar sem duplicar
  "date": "2026-12-05T18:20:00-03:00",   // data E HORA em que abasteceu (padrão: agora)
  "liters": 38.5,                        // obrigatório: litros (m³ para GNV), ou null se não foram anotados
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
- **Correção:** reenviar o mesmo `id` muda **só os campos enviados** (`null` apaga um campo opcional).
  Corrigir só os litros mantém o total pago e recalcula o preço por litro.

Resposta: `201`/`200` com o abastecimento gravado.

### `GET /fillups?from=&to=&limit=`
`{ "fillups": [ … ], "count": n, "hasMore": false }`, mais recentes primeiro (pela `date`).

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

### `GET /calibration`
O fator sugerido com base nos últimos intervalos confiáveis de todo o histórico.
`{ "suggestedCorrection": 1.06, "currentCorrection": 1.0, "basedOnIntervals": 2, "coverage": 0.95,
   "lastInterval": { "from": "…", "to": "…", "distanceKm": 402.1, "realFuel": 37.2, "estimatedFuel": 35.1 },
   "unit": "L", "warnings": [ "avisos sobre os intervalos usados, se houver" ] }`
ou `{ "suggestedCorrection": null, "reason": "explicação em português" }`.

O app **não aplica o fator sozinho**: o usuário toca em **Ajustes → Integração → Aplicar calibração do
servidor**, vê o fator e os avisos, e confirma. O app só aceita fatores entre 0,5 e 2, e na mesma unidade
do combustível configurado.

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

## Modo webhook (alternativa à API)

Se o seu bot tiver um endereço próprio para receber dados, escolha **Webhook** em Ajustes → Integração.
O app manda cada viagem para esse endereço, exatamente como foi digitado, com `POST` e o corpo
`{ "type": "trip", "source": "obd-livre", "trip": { …mesmos campos de POST /trips… } }`, e o token, se
houver, em `Authorization: Bearer`. O botão "Testar conexão" manda `{ "type": "ping", "source": "obd-livre", "sentAt": "…" }`.

- Resposta `2xx`: viagem entregue.
- `400`, `409`, `410`, `413`, `415` ou `422`: viagem recusada. Ela sai da fila e fica guardada no app, em
  "viagens recusadas" (Ajustes → Integração), com a mensagem do servidor, para reenviar ou descartar.
- Qualquer outra resposta ou falha de rede: o app tenta de novo mais tarde, sem perder a viagem.
- Redirecionamentos (`3xx`) não são seguidos, porque transformariam o `POST` em `GET`: use o endereço final.

No modo webhook não há resumo, consumo real nem calibração: isso fica por conta do seu bot.

## Exemplos para o bot

```bash
# endereço do servidor: pelo Tailscale Serve (servidor Linux) ou http://127.0.0.1:8642/api/v1 no mesmo PC
BASE="https://servidor.sua-rede.ts.net:8642/api/v1"

# registrar um abastecimento (quando você contar ao bot "abasteci 38,5 L por R$ 245, enchi o tanque às 18:20")
curl -X POST "$BASE/fillups" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"id":"extra-20261205-1820","date":"2026-12-05T18:20:00-03:00","liters":38.5,"total":245.06,"fuel":"etanol","fullTank":true}'

# resumo do mês, para responder "quanto gastei e qual meu consumo real?"
curl "$BASE/summary?from=2026-12-01&to=2027-01-01" -H "Authorization: Bearer $TOKEN"

# últimas viagens
curl "$BASE/trips?limit=10" -H "Authorization: Bearer $TOKEN"
```

## Segurança

- O token dá acesso total aos dados: não publique. Para trocar no Windows, apague o
  `server/data/config.json` e reinicie (ou defina `OBD_API_TOKEN`); no servidor Linux, veja "Trocar o
  token" no [SERVIDOR.md](SERVIDOR.md). Depois, atualize o token no app e no bot.
- Na rede local o tráfego é HTTP comum. Pelo Tailscale Serve ele vai em HTTPS, só entre os aparelhos
  da sua rede Tailscale. Não exponha o servidor na internet sem HTTPS (e prefira não expor).
- Os dados ficam só no servidor: em `server/data` no PC, ou em `/srv/data/obd-livre` no servidor Linux.
