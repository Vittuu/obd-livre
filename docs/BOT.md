# Guia para o bot: usar os dados do OBD2 (OBD Livre API)

> Texto para o assistente que cuida do combustível e das rotas. Passe este arquivo para ele, por
> exemplo colando nas instruções ou anexando na conversa. Detalhes completos da API: `docs/API.md`
> (ou `GET /openapi.json`).

## O que mudou

O carro agora tem um adaptador OBD2 ligado ao app **OBD Livre** no celular. Cada vez que o carro
liga e desliga com o app conectado, o app registra uma **viagem** e envia para a **OBD Livre API**,
um servidor sempre ligado (no PC do SAOL), que você acessa pelo Tailscale. Cada viagem traz:

- km rodados (medidos pela velocidade do carro, segundo a segundo);
- tempo ao volante;
- litros estimados;
- velocidade máxima;
- o contador de km da central do motor no início e no fim.

Use esses números **no lugar das leituras manuais** (hodômetro, Trip A/B, km/L e barrinhas do painel)
sempre que existirem.

## Acesso

- Endereço base: o que o usuário te passar, terminado em `/api/v1`. Com o servidor no PC do SAOL, ele
  tem a forma `https://<servidor>.<rede>.ts.net:8642/api/v1` e funciona de qualquer computador
  conectado ao Tailscale. Se o servidor rodar no mesmo PC do OpenBot, use
  `http://127.0.0.1:8642/api/v1` (`127.0.0.1`, não `localhost`: no Windows o `localhost` tenta primeiro
  o IPv6 e cada chamada pode demorar 2 s ou falhar).
- Em toda chamada, menos `/health`: cabeçalho `Authorization: Bearer <TOKEN>`. O usuário te passa o
  token. Ele fica guardado no servidor (`/srv/secrets/obd-livre.env` no servidor Linux,
  `server/data/config.json` no Windows).
- Se a conexão falhar (servidor desligado ou Tailscale desconectado), diga isso ao usuário. Nunca
  invente km nem litros para cobrir a falta de resposta.
- Respostas em JSON. Horários em ISO 8601. O app envia em UTC (final `Z`); converta para o horário
  de Brasília ao mostrar ao usuário. Nas consultas use o fuso local, ex. `2026-12-05T08:00:00-03:00`
  (o `-` do fuso não precisa de codificação na URL; um `+` precisaria virar `%2B`).
- Nunca edite os arquivos de dados do servidor (o servidor desfaz as edições); use sempre a API.

## Quando usar

### 1. Ao fechar uma rota (quando chegam o valor e os km)

Você já sabe o início e o fim da rota pelo rascunho do dia. Consulte o resumo dessa janela:

```
GET /summary?from=<início da rota>&to=<fim da rota + alguns minutos>
```

- Cada viagem pertence ao período em que **termina**, e o `to` não entra no período. Use como `to` um
  horário um pouco depois do último desligar da ignição da rota.
- **km da rota:** use `trips.carKm` quando não for `null`. É o próprio carro contando, da primeira à
  última viagem, inclusive o que foi rodado com o app desligado entre elas. Se for `null` (o carro não
  informou o contador), use `trips.distanceKm`. Arredonde para 1 casa e lance no SAOL.
- `trips.kmWithoutApp`: km rodados com o app desligado entre as viagens (já incluídos em `carKm`). Se
  passar de 2 km, avise o usuário de que o app ficou desconectado em parte da rota.
- `trips.kmWithoutAppBefore` / `trips.kmWithoutAppAfter`: km rodados com o app desligado logo antes da
  primeira viagem ou logo depois da última. Podem ter sido dentro ou fora da rota: se passarem de 2 km,
  pergunte ao usuário se fazem parte da rota e, se sim, some ao km.
- `trips.durationH`: horas com o carro ligado, em horas decimais (2,63 = 2 h 38 min).
- `trips.estimatedFuel`: litros estimados no período. `trips.count`: quantas viagens (liga/desliga) houve.
- `warnings`: avisos em português. Repasse os que forem relevantes.

**Se `trips.count` for 0** (ou vier menor que o esperado), as viagens podem **ainda estar no celular**: o
app guarda e só envia quando alcança o servidor (no fim de cada viagem, ao abrir o app e a cada 2 minutos
com ele aberto). Confira `GET /trips?limit=1`: se a viagem mais recente terminou antes do fim da rota, o
celular ainda não enviou. Peça ao usuário para conferir se o Tailscale está conectado no celular e abrir
o OBD Livre (ou tocar em **Ajustes → Integração → Enviar agora**), e consulte de novo. Só conclua que o
app não estava conectado se continuar vazio depois disso; aí use o km informado pelo usuário, como antes.
**Nunca invente km.**

Para ver viagem por viagem (por exemplo, para conferir uma parada):
`GET /trips?from=<início>&to=<fim>&limit=1000`. A lista vem da mais recente para a mais antiga; se vier
`hasMore: true`, há mais viagens no período.

### 2. Ao registrar um abastecimento

Além de lançar no SAOL, registre também na OBD Livre API, que precisa dos litros reais para
calcular o consumo real e calibrar o app:

```
POST /fillups
{ "id": "extra-20261205-1820", "date": "2026-12-05T18:20:00-03:00", "liters": 38.5,
  "total": 245.06, "fuel": "etanol", "fullTank": true, "odometerKm": 48210 }
```

- `id`: **mande sempre** um id seu e estável (ex.: `extra-` + data e hora do abastecimento, ou o id do
  lançamento no SAOL). Reenviar com o mesmo id atualiza em vez de duplicar, mesmo que a chamada seja
  repetida. Antes de registrar, confira `GET /fillups?from=<2 h antes>&to=<2 h depois>` para não lançar o
  mesmo abastecimento duas vezes.
- `date`: a **data e a hora em que abasteceu**, não a hora da mensagem. A hora decide quais viagens entram
  em cada tanque. Se o usuário não disse a hora, pergunte. Só a data é recusada.
- `fullTank`: **obrigatório**. `true` só se encheu até a bomba desarmar; parcial é `false`. Se o usuário
  não disse, pergunte: um parcial registrado como cheio estraga o cálculo de dois tanques.
- `liters`: obrigatório. Informe `total` **ou** `pricePerLiter`; a API calcula o outro.
- **Litros não anotados** (como o abastecimento de 28/11): registre mesmo assim, com `"liters": null` e o
  resto que souber (data e hora, `fullTank`, `total`). Se souber o total e o preço por litro, litros =
  total ÷ preço. **Nunca invente litros e nunca deixe de registrar**: sem esse registro, o servidor junta
  os tanques vizinhos e calcula um consumo errado; com ele, deixa esses intervalos fora do cálculo e avisa.
- `fuel`: **o que saiu da bomba**: `etanol`, `gasolina_c` (comum ou aditivada), `gasolina_premium` ou
  `gnv`. Não use `flex` num abastecimento (flex é a mistura no tanque, que o app calcula).
- `odometerKm`: se o usuário informar o hodômetro do painel, mande. O servidor usa como referência de km.
- **Para corrigir** um abastecimento, reenvie com o mesmo `id` **só os campos que mudaram** (ex.:
  `{"id": "extra-20261205-1820", "liters": 39.2}`): o resto é mantido. Corrigir só os litros mantém o total
  pago e recalcula o preço por litro.

### 3. Para responder sobre consumo e custo

```
GET /summary?from=<início do período>&to=<fim>
```

- `real.kmPerUnit`: **km/L real**: km do carro ÷ litros da bomba, entre tanques cheios. É o número mais
  confiável. Prefira ele ao km/L do painel, que zera ao abastecer.
- `real.costPerKm`: R$ por km com base no que foi pago na bomba.
- `intervals`: os 10 tanques mais recentes do período, cada um de um tanque cheio ao seguinte, com `km`,
  `fuel` (litros), `kmPerUnit`, `costPerKm` e `status`. Use para "qual foi o consumo do último tanque?" ou
  para comparar etanol × gasolina (veja o `fuel` dos abastecimentos de cada intervalo em `GET /fillups`).
  `status` diferente de `ok` diz por que o tanque ficou fora do cálculo: `unknown_liters` (abastecimento
  sem litros), `short` (menos de 20 km de viagens com o app) ou `low_coverage` (o app viu menos de metade
  dos km).
- `trips.estimatedKmPerUnit`: km/L estimado pelo app. Fica bom depois da calibração.
- `fillups.total`, `fillups.liters`, `fillups.avgPricePerLiter`: gastos no período.
- `warnings`: avisos em português sobre limites do cálculo. Repasse ao usuário quando forem relevantes.

O `to` não entra no período: para incluir um abastecimento das 17:20, use `to` às 17:21 ou o dia seguinte.
Se `real` vier `null`, nenhum par de tanques cheios do período serve: pode haver menos de dois tanques
cheios, menos de 20 km de viagens entre eles, cobertura abaixo de 50% ou abastecimento sem litros. Os
`warnings` dizem qual.

### 4. Calibração

O app **não aplica a calibração sozinho**. Depois de cada novo tanque cheio, consulte `GET /calibration`.
Se `suggestedCorrection` estiver entre 0,5 e 2, diferir de `currentCorrection` em mais de 0,02, `coverage`
for 0,9 ou mais (ou `null`) e `warnings` vier vazio, sugira ao usuário: **Ajustes → Integração → Aplicar
calibração do servidor → Aplicar**. Se houver avisos, explique-os e não sugira.

## Como interpretar os números

- **Consumo estimado:** no HB20 1.0 o consumo pelo OBD2 é **calculado** pela pressão no coletor (MAP),
  rotação e temperatura do ar. O carro não informa a vazão de combustível. Antes da primeira calibração
  o erro típico é de 5 a 15%. Depois de calibrar com tanques cheios, fica próximo do real.
- **Contador da central (`carDistanceStartKm`/`carDistanceEndKm` em cada viagem):** é o km que a central
  conta desde a última vez que os códigos de falha foram apagados (PID 31), em km inteiros. Ele continua
  contando com o app desconectado, e o servidor usa isso para `carKm` e `kmWithoutApp`. Ele **zera** quando
  alguém apaga os códigos de falha; aí o servidor deixa de usá-lo naquele trecho.
- **Hodômetro (`odometerStartKm`/`odometerEndKm`):** só aparece se a central do carro informar.
  No HB20 deve vir `null`.
- **Viagens com `distanceKm` 0:** carro ligado parado (aquecendo, esperando). O gasto parado aparece em
  `trips.idleFuel` no resumo e em `idleFuelUsed` em cada viagem.
- **Cobertura** (`coverage`): km registrados pelo app ÷ km do carro. Abaixo de 1 houve km sem o app. O
  consumo real já usa os km do carro, então não é distorcido por isso; o resumo avisa quando a diferença
  passa de 2 km.

## Regras

- Não apague viagens nem abastecimentos sem o usuário pedir (`DELETE /trips/{id}`, `DELETE /fillups/{id}`).
- Arredonde para mostrar: km com 1 casa, litros com 2, km/L com 1, R$ com 2.
- Se a API não responder (`connection refused`, tempo esgotado ou erro `502`), o servidor do OBD Livre
  está fora do ar, ou este computador saiu do Tailscale. Avise o usuário: no PC do SAOL, o comando
  `docker ps --filter name=obd-livre-api` mostra se o container está rodando (com o servidor no Windows,
  ele precisa abrir o `iniciar-api.bat`). O app guarda as viagens no celular e envia quando o servidor
  voltar.
