# Guia para o bot: usar os dados do OBD2 (OBD Livre API)

> Texto para o assistente que cuida do combustível e das rotas. Passe este arquivo para ele, por
> exemplo colando nas instruções ou anexando na conversa. Detalhes completos da API: `docs/API.md`.

## O que mudou

O carro agora tem um adaptador OBD2 ligado ao app **OBD Livre** no celular. Cada vez que o carro
liga e desliga com o app conectado, o app registra uma **viagem** e envia para a **OBD Livre API**,
um servidor no mesmo PC do OpenBot. Cada viagem traz:

- km rodados (medidos pela velocidade do carro, segundo a segundo);
- tempo ao volante;
- litros estimados;
- velocidade máxima;
- o contador de km da central do motor no início e no fim.

Use esses números **no lugar das leituras manuais** (hodômetro, Trip A/B, km/L e barrinhas do painel)
sempre que existirem.

## Acesso

- Endereço base: `http://localhost:8787/api/v1`
- Em toda chamada, menos `/health`: cabeçalho `Authorization: Bearer <TOKEN>`. O token fica em
  `server/data/config.json`, campo `token`, na pasta do OBD Livre.
- Respostas em JSON. Horários em ISO 8601. O app envia em UTC (final `Z`); converta para o horário
  de Brasília ao mostrar ao usuário. Nas consultas pode usar o fuso local, ex. `2026-12-05T08:00:00-03:00`.

## Quando usar

### 1. Ao fechar uma rota (quando chegam o valor e os km)

Você já sabe o início e o fim da rota pelo rascunho do dia. Consulte o resumo dessa janela:

```
GET /summary?from=<início da rota>&to=<fim da rota>
```

- `trips.distanceKm`: **km rodados na rota**. Use como km no SAOL.
- `trips.durationH`: horas com o carro ligado.
- `trips.estimatedFuel`: litros estimados no período.
- `trips.count`: quantas viagens (liga/desliga) houve.

Se `trips.count` for 0, o app não estava conectado nessa janela. Diga isso ao usuário e use o km
informado por ele, como antes. **Nunca invente km.**

Para ver viagem por viagem (por exemplo, para conferir uma parada):
`GET /trips?from=<início>&to=<fim>`. A lista vem da mais recente para a mais antiga.

**Conferir se o app ficou desconectado no meio da rota:** pegue as viagens da janela e compare o
contador do carro da primeira com o da última: `carDistanceEndKm` da mais recente menos
`carDistanceStartKm` da mais antiga. Se essa diferença passar bem de `trips.distanceKm` (mais de
1 km), o carro rodou sem o app entre essas viagens. Avise o usuário e mostre os dois números.
Se algum desses contadores vier `null`, ou se a diferença der negativa (os códigos de falha foram
apagados), não dá para conferir assim.

### 2. Ao registrar um abastecimento

Além de lançar no SAOL, registre também na OBD Livre API, que precisa dos litros reais para
calcular o consumo real e calibrar o app:

```
POST /fillups
{ "date": "2026-12-05T18:20:00-03:00", "liters": 38.5, "total": 245.06,
  "fuel": "etanol", "fullTank": true, "odometerKm": 48210 }
```

- `liters` é obrigatório. Informe `total` **ou** `pricePerLiter`; a API calcula o outro.
- `fullTank`: `true` só se encheu até a bomba desarmar. Parcial é `false`.
- `odometerKm`: se o usuário informar o hodômetro do painel, mande. Melhora a checagem de cobertura.
- `fuel`: `etanol`, `gasolina_c` (comum/aditivada), `gasolina_premium` ou `flex` (misturado no tanque).
- Se um abastecimento antigo estiver sem os litros (como o de 28/11), **não registre com litros
  inventados**: o intervalo entre tanques cheios que depende dele fica sem cálculo, e o próximo par
  de tanques cheios volta a funcionar.

### 3. Para responder sobre consumo e custo

```
GET /summary?from=<início do período>&to=<fim>
```

- `real.kmPerUnit`: **km/L real**, calculado como km medidos pelo OBD ÷ litros da bomba entre tanques
  cheios. É o número mais confiável. Prefira ele ao km/L do painel, que zera ao abastecer.
- `real.costPerKm`: R$ por km com base no que foi pago na bomba.
- `trips.estimatedKmPerUnit`: km/L estimado pelo app. Fica bom depois da calibração.
- `fillups.total`, `fillups.liters`, `fillups.avgPricePerLiter`: gastos no período.
- `warnings`: avisos em português sobre limites do cálculo. Repasse ao usuário quando forem relevantes.

Se `real` vier `null`, ainda não há dois tanques cheios com viagens registradas entre eles no período.

### 4. Calibração

O app busca a calibração sozinho (`GET /calibration`), e você não precisa fazer nada. Se o usuário
perguntar, `GET /calibration` mostra o fator sugerido e em quantos intervalos ele se baseia.

## Como interpretar os números

- **Consumo estimado:** no HB20 1.0 o consumo pelo OBD2 é **calculado** pela pressão no coletor (MAP),
  rotação e temperatura do ar. O carro não informa a vazão de combustível. Antes da primeira calibração
  o erro típico é de 5 a 15%. Depois de calibrar com tanques cheios, fica próximo do real.
- **Contador da central (`carDistanceStartKm`/`carDistanceEndKm`):** é o km que a central conta desde
  a última vez que os códigos de falha foram apagados (PID 31). Ele continua contando mesmo com o app
  desconectado, então a diferença entre duas viagens mostra o km rodado entre elas. Ele **zera** quando
  alguém apaga os códigos de falha.
- **Hodômetro (`odometerStartKm`/`odometerEndKm`):** só aparece se a central do carro informar.
  No HB20 pode vir `null`.
- **Viagens com `distanceKm` 0:** carro ligado parado (aquecendo, esperando). O gasto delas aparece
  em `idleFuelUsed`.
- **Cobertura** (`calibration.coverage`): km registrados pelo app ÷ km que o carro rodou entre os
  tanques cheios. A referência é o `odometerKm` dos abastecimentos; sem ele, o servidor usa o
  contador da central gravado nas viagens. Abaixo de 0,9 houve trajetos sem o app: a bomba conta
  o combustível desses trajetos e o app não conta os km, então o **km/L real sai pior que o
  verdadeiro**. O resumo avisa em `warnings`; repasse o aviso ao usuário junto do número.

## Regras

- Não apague viagens nem abastecimentos sem o usuário pedir (`DELETE /trips/{id}`, `DELETE /fillups/{id}`).
- Arredonde para mostrar: km com 1 casa, litros com 2, km/L com 1, R$ com 2.
- Se a API não responder (`connection refused`), o servidor do OBD Livre está desligado no PC. Avise o
  usuário. O app guarda as viagens e reenvia quando o servidor voltar.
