# OBD Livre API

Servidor pequeno (Node.js 22+, sem dependências) que junta as **viagens** medidas pelo app OBD Livre
com os **abastecimentos** que você registra (por exemplo, pelo seu bot). Com os dois, ele calcula
o que nenhum dos lados sabe sozinho:

- **consumo real** entre tanques cheios (km medidos pelo OBD ÷ litros da bomba);
- **custo por km** e gasto por período;
- o **fator de calibração**, para o app acertar a própria estimativa.

```
 App OBD Livre ──(viagens)──▶  OBD Livre API  ◀──(abastecimentos, consultas)── bot "extra"
       ▲                            │
       └──── fator de calibração ───┘
```

## Rodar o servidor

```powershell
node server/server.js
```

Também dá para usar o `iniciar-api.bat` (Windows). Na primeira execução o servidor cria um **token**
de acesso, guarda em `server/data/config.json` e mostra no terminal. Use o mesmo token no app
(Ajustes → Integração) e no bot.

| Variável de ambiente | Padrão | Para quê |
|---|---|---|
| `PORT` | `8787` | Porta HTTP |
| `HOST` | `0.0.0.0` | Interface (o padrão aceita conexões da rede local, para o celular alcançar) |
| `OBD_API_TOKEN` | gerado na primeira execução | Token de acesso (sobrescreve o do `config.json`) |
| `OBD_API_DATA` | `server/data` | Pasta dos dados (`db.json`, `config.json`) |

**Onde rodar:** na mesma máquina do openbot. O celular precisa alcançar o servidor para enviar as
viagens:
- **PC em casa:** o app envia quando o celular estiver no mesmo Wi-Fi. Enquanto isso, as viagens ficam na fila.
- **Servidor/VPS, ou PC exposto por túnel** (Cloudflare Tunnel, Tailscale…): o app envia de qualquer lugar.

## Regras gerais

- Base: `http://<servidor>:8787/api/v1`
- **Autenticação:** cabeçalho `Authorization: Bearer <token>` em todas as rotas, exceto `GET /health`
  e `GET /openapi.json`. Sem token ou com token errado: `401`.
- **Formato:** JSON UTF-8 nas requisições e respostas. Datas em ISO 8601 (`2026-12-05T08:30:00-03:00`).
  Números com ponto decimal. Corpo de no máximo 1 MB.
- **CORS:** liberado (`Access-Control-Allow-Origin: *`), para a versão web do app funcionar.
- **Erros:** `{ "error": { "code": "...", "message": "mensagem em português" } }` com status
  `400` (dados inválidos), `401`, `404`, `405`, `413` (corpo grande demais) ou `500`. Quando um campo
  é inválido (`code: "validation_error"`), o erro também traz `field` com o nome do campo.
- **Idempotência:** viagens e abastecimentos têm `id`. Reenviar o mesmo `id` atualiza o registro, sem
  duplicar. O app usa isso para reenviar com segurança depois de uma falha de rede.

## Endpoints

### `GET /health` (sem token)
`200 { "ok": true, "service": "obd-livre-api", "version": "1.0.0" }`

### `GET /openapi.json` (sem token)
Especificação OpenAPI 3.1 de toda a API. Frameworks de bot que importam ferramentas a partir de
OpenAPI podem usar este endereço direto.

### `POST /trips`, usado pelo app
Registra (ou atualiza, pelo `id`) uma viagem. Uma viagem vai da conexão com o carro até desligar
a ignição ou desconectar.

```json
{
  "id": "2f6c3a1e-…",               // obrigatório, texto (UUID gerado pelo app)
  "startedAt": "2026-12-05T08:02:11.000Z", // obrigatório
  "endedAt": "2026-12-05T08:41:57.000Z",   // obrigatório, >= startedAt
  "distanceKm": 18.42,              // obrigatório, >= 0
  "fuelUsed": 1.63,                 // estimado pelo app (litros; m³ para GNV), >= 0
  "fuelUnit": "L",                  // "L" | "m³" (padrão "L")
  "idleFuelUsed": 0.12,             // gasto com o carro parado
  "durationS": 2386,
  "maxSpeedKmh": 96,
  "avgKmPerUnit": 11.3,             // pode ser null
  "cost": 10.25,                    // R$ pelo preço configurado no app; pode ser null
  "fuel": "flex",                   // gasolina_c | gasolina_premium | etanol | flex | gnv
  "ethanolShare": 0.5,              // só para "flex" (0 a 1)
  "method": "map",                  // map | maf | pid5e | null
  "correction": 1.0,                // fator de correção em uso no app quando a viagem foi medida
  "carDistanceStartKm": 12034,      // contador do carro "km desde que os códigos foram apagados"
  "carDistanceEndKm": 12052,        //   (PID 31), no início e no fim; null se o carro não informa
  "odometerStartKm": null,          // hodômetro informado pela central (PID A6), no início e no fim;
  "odometerEndKm": null,            //   poucos carros informam
  "vehicle": { "label": "Meu carro", "vin": "9BW…" },
  "appVersion": "0.2.5"
}
```
Resposta: `201` (nova) ou `200` (atualizada) com a viagem gravada, que inclui `receivedAt`. A viagem
gravada sempre traz todos os campos; os que não vieram ficam `null` (viagens gravadas antes dos
contadores do carro também voltam com eles em `null`).

### `GET /trips?from=&to=&limit=`
Lista as viagens com `endedAt` dentro de `[from, to)`, mais recentes primeiro. `limit` vai de 1 a 1000;
o padrão é 100. Resposta: `{ "trips": [ … ], "count": n }`.

### `DELETE /trips/{id}`
`200 { "deleted": true }` ou `404`.

### `POST /fillups`, usado pelo bot
Registra (ou atualiza, pelo `id`) um abastecimento.

```json
{
  "id": "opcional; gerado pelo servidor quando ausente",
  "date": "2026-12-05T18:20:00-03:00",   // padrão: agora
  "liters": 38.5,                        // obrigatório, > 0 (m³ para GNV)
  "total": 245.06,                       // R$ pagos; informe total OU pricePerLiter
  "pricePerLiter": 6.37,                 // o outro valor é calculado
  "fuel": "etanol",                      // opcional, mesmos códigos das viagens
  "fullTank": true,                      // encheu até desarmar a bomba? padrão true
  "odometerKm": 48210,                   // opcional: hodômetro no painel (melhora a checagem)
  "station": "Posto X",                  // opcional
  "note": "texto livre"                  // opcional
}
```
Resposta: `201`/`200` com o abastecimento gravado (`total` e `pricePerLiter` sempre preenchidos
quando um deles foi informado).

### `GET /fillups?from=&to=&limit=`
`{ "fillups": [ … ], "count": n }`, mais recentes primeiro.

### `DELETE /fillups/{id}`
`200 { "deleted": true }` ou `404`.

### `GET /summary?from=&to=`
Resumo de um período, padrão últimos 30 dias. É a rota que o bot usa para responder perguntas.

```json
{
  "period": { "from": "…", "to": "…" },
  "unit": "L",                       // unidade das quantidades: "L", ou "m³" quando o carro anda com GNV
  "trips": { "count": 23, "distanceKm": 412.8, "durationH": 11.6,
             "estimatedFuel": 36.1, "estimatedKmPerUnit": 11.43, "estimatedCost": 228.4,
             "idleFuel": 2.3, "maxSpeedKmh": 118 },
  "fillups": { "count": 2, "liters": 71.2, "total": 452.1, "avgPricePerLiter": 6.35 },
  "real": {                          // null quando ainda não há dois tanques cheios no período
    "kmPerUnit": 10.8,               // km do OBD ÷ litros da bomba, nos intervalos tanque cheio → tanque cheio
    "costPerKm": 0.59,
    "intervals": 1
  },
  "calibration": { "suggestedCorrection": 1.06, "basedOnIntervals": 1, "coverage": 0.97 },  // ou null
  "warnings": [ "texto em português explicando limites do cálculo, se houver" ]
}
```

### `GET /calibration`
O fator sugerido com base nos últimos intervalos confiáveis. O app usa para acertar a estimativa.
`{ "suggestedCorrection": 1.06, "currentCorrection": 1.0, "basedOnIntervals": 2, "coverage": 0.95,
   "lastInterval": { "from": "…", "to": "…", "distanceKm": 402.1, "realFuel": 37.2, "estimatedFuel": 35.1 },
   "unit": "L", "warnings": [ "avisos sobre os intervalos usados, se houver" ] }`
ou `{ "suggestedCorrection": null, "reason": "explicação em português" }`. O app só aplica fatores
entre 0,5 e 2; fora disso, o aviso explica o que conferir.

## Como o consumo real é calculado

1. Os abastecimentos com `fullTank: true` são as âncoras. Entre duas âncoras seguidas (A → B):
   - **litros reais** = soma dos litros de todos os abastecimentos depois de A, até B inclusive (parciais entram);
   - **km** = soma de `distanceKm` das viagens que terminaram entre A e B;
   - **litros estimados** = soma de `fuelUsed` dessas viagens.
2. **Consumo real** do intervalo = km ÷ litros reais. Só entram intervalos com pelo menos 20 km.
3. **Fator sugerido** = litros reais ÷ (Σ `fuelUsed`/`correction` de cada viagem), ou seja, o fator
   que faria a estimativa bater com a bomba. Média ponderada pelos km dos até 3 intervalos mais recentes.
4. **Cobertura** = km registrados pelo app ÷ km que o carro realmente rodou. Abaixo de 90% significa
   que houve trajetos sem o app conectado: a bomba conta a gasolina desses trajetos e o app não conta
   os km, então o **consumo real sai pior que o verdadeiro** (menos km/L) e o **fator sugerido sai
   maior que o necessário**. O resumo avisa em `warnings`, e intervalos abaixo de 50% são descartados.
   A referência de km rodados vem, nesta ordem:
   - do `odometerKm` dos dois tanques cheios (hodômetro do painel), quando o bot informa;
   - senão, dos contadores do próprio carro que o app grava em cada viagem (`odometerStartKm`/`EndKm`,
     ou `carDistanceStartKm`/`EndKm`). Eles mostram trajetos sem o app **entre** duas viagens, mas não
     antes da primeira nem depois da última viagem do intervalo. Se o contador voltar (códigos de
     falha apagados no meio do intervalo), ele não é usado.

## Exemplos para o bot

```bash
# registrar um abastecimento (quando você contar ao bot "abasteci 38,5 L por R$ 245")
curl -X POST http://localhost:8787/api/v1/fillups \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"liters":38.5,"total":245.06,"fuel":"etanol","fullTank":true}'

# resumo do mês, para responder "quanto gastei e qual meu consumo real?"
curl "http://localhost:8787/api/v1/summary?from=2026-12-01&to=2027-01-01" -H "Authorization: Bearer $TOKEN"

# últimas viagens
curl "http://localhost:8787/api/v1/trips?limit=10" -H "Authorization: Bearer $TOKEN"
```

## Segurança

- O token dá acesso total aos dados: não publique. Para trocar, apague `server/data/config.json` e
  reinicie (ou defina `OBD_API_TOKEN`).
- Na rede local o tráfego é HTTP comum. Se expuser o servidor na internet, use HTTPS (por exemplo,
  um túnel do Cloudflare ou um proxy reverso com certificado).
- Os dados ficam só no `server/data/db.json`, na sua máquina.
