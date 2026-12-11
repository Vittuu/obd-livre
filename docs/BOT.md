# Guia para o bot: usar os dados do OBD2 (OBD Livre API)

> Texto para o assistente que cuida do combustível e das rotas. Passe este arquivo para ele, por
> exemplo colando nas instruções ou anexando na conversa. Detalhes completos da API: `docs/API.md`
> (ou `GET /openapi.json`).

## O que mudou

O carro agora tem um adaptador OBD2 ligado ao app **OBD Livre** no celular. Cada vez que o carro
liga e desliga com o app conectado, o app registra uma **viagem** e envia para a **OBD Livre API**,
um servidor sempre ligado, que você acessa pelo Tailscale. Cada viagem traz:

- km rodados (medidos pela velocidade do carro, segundo a segundo);
- tempo ao volante;
- litros estimados;
- velocidade máxima;
- o contador de km da central do motor no início e no fim.

O app manda as leituras ao vivo e o servidor monta a viagem: uma viagem **em andamento** já aparece
em `/trips` e no `/briefing`, atualizada no máximo uma vez por minuto, e fica completa quando a
ignição desliga ou, se o app perdeu a conexão, até 5 minutos depois do último dado recebido.

Use esses números **no lugar das leituras manuais** (hodômetro, Trip A/B, km/L e barrinhas do painel)
sempre que existirem.

## Acesso

- **Endereço base:** o que o usuário te passar, terminado em `/api/v1`. Há dois cenários, e o
  endereço muda entre eles — use só o que o usuário informou, nunca os dois:
  - **servidor Linux com Docker** (o recomendado, descrito em `docs/SERVIDOR.md`): o endereço tem a
    forma `https://<servidor>.<rede>.ts.net:8642/api/v1` e funciona de qualquer máquina conectada ao
    Tailscale;
  - **servidor no PC do SAOL** (Windows, com a janela do `iniciar-api.bat` aberta): também é
    alcançado pelo Tailscale, no mesmo formato. Se o servidor estiver no **mesmo PC** que você, use
    `http://127.0.0.1:8642/api/v1` (`127.0.0.1`, não `localhost`: no Windows o `localhost` tenta
    primeiro o IPv6 e cada chamada pode demorar 2 s ou falhar).
- **Token:** cabeçalho `Authorization: Bearer <TOKEN>` em todas as chamadas, **menos** `GET /health`,
  `GET /openapi.json` e a raiz (`GET /` e `GET /api/v1`), que respondem sem token. O usuário te passa
  o token; ele fica guardado no servidor (`/srv/secrets/obd-livre.env` no servidor Linux,
  `server/data/config.json` no Windows).
- Se a conexão falhar (servidor desligado ou Tailscale desconectado), diga isso ao usuário. Nunca
  invente km nem litros para cobrir a falta de resposta.
- Respostas em JSON. Horários em ISO 8601. O app envia em UTC (final `Z`); converta para o horário
  de Brasília ao mostrar ao usuário. Nas consultas use o fuso local, ex. `2026-12-05T08:00:00-03:00`
  (o `-` do fuso não precisa de codificação na URL; um `+` precisaria virar `%2B`).
- Nunca edite os arquivos de dados do servidor (o servidor desfaz as edições); use sempre a API.

## Quando usar

### 1. Ao fechar uma rota, e para falar de consumo: `GET /briefing`

**Esta é a chamada preferida.** Numa resposta só vem tudo o que você precisa para fechar a rota e
para responder sobre consumo e gasto. As outras rotas (`/summary`, `/trips`, `/fillups`,
`/calibration`) ficam para detalhe.

```
GET /briefing?from=<início da rota>&to=<fim da rota + alguns minutos>
```

- Cada viagem pertence ao período em que **termina**, e o `to` não entra no período. Use como `to` um
  horário um pouco depois do último desligar da ignição da rota. Sem `from` e `to`: últimos 30 dias.
- Os números principais já vêm **arredondados** na casa certa (km 1 casa, quantidades 2, km/L 1,
  R$ 2) e cada bloco traz um campo `text` com a **frase pronta** em português, que você pode repassar.

O que ler na resposta:

- **`route.km`** — os km para lançar no SAOL. Já é o melhor número disponível: o contador do próprio
  carro quando há (`route.kmSource: "car_counter"`), senão a distância medida pelo app
  (`"app"`). Quando é `null`, **nenhuma viagem terminou na janela**: não lance km, leia
  `dataCompleteness` e veja o item abaixo.
  - `route.kmWithoutApp`: km rodados entre as viagens com o app desligado (já incluídos em
    `route.km`). Acima de 2 km, avise que o app ficou desconectado em parte da rota.
  - `route.kmWithoutAppBefore` / `route.kmWithoutAppAfter`: km rodados com o app desligado logo antes
    da primeira viagem ou logo depois da última. Podem ser ou não da rota: **pergunte ao usuário** e,
    se forem, some.
  - `route.trips`: quantas viagens (liga/desliga) houve. `route.hours`: horas com o carro ligado, em
    horas decimais (2,63 = 2 h 38 min).
- **`dataCompleteness`** — se tudo o que o celular mandou já chegou. O app **não guarda viagens**:
  ele manda as leituras ao vivo e, sem rede, segura só os últimos ~10 minutos na memória, reenviando
  quando a conexão volta. Por isso `mayBeMissingTrips` só é `true` com a janela indo até agora (pode
  haver viagem em andamento) ou terminada há menos de 15 minutos sem nada chegando depois. Nesse caso
  o campo `text` diz o que pedir ao usuário: conferir se o OBD Livre está aberto no celular e alcançando
  o servidor (Tailscale conectado); depois de alguns minutos, consulte de novo. Passado esse tempo,
  nada mais daquela janela vai chegar: se o celular ficou sem conexão por mais tempo, ou o app foi
  fechado, as leituras desse trecho **se perderam** — o `route.kmWithoutApp` mostra o que o contador do
  carro rodou sem o app, e, se a janela ficou sem a viagem, use o km que o usuário informar, como
  antes. **Nunca invente km.**
- **`consumption`** — `realKmPerUnit` é o **km/L real** (km do carro ÷ litros da bomba, entre tanques
  cheios): é o número mais confiável, melhor que o km/L do painel, que zera ao abastecer.
  `costPerKm` é o R$ por km pelo que foi pago na bomba. `estimatedKmPerUnit` é a estimativa do app.
  `fuelBought`, `spent` e `avgPricePerUnit` são os gastos da janela. Os campos `…Exact` trazem o mesmo
  valor com mais casas, para contas.
- **`lastFillup`** — o abastecimento mais recente registrado (de todo o histórico), com o registro
  inteiro em `lastFillup.fillup`. Confira aqui antes de registrar um novo, para não duplicar.
- **`lastClosedTank`** — o último intervalo de tanque cheio a tanque cheio fechado, com km, litros,
  km/L e custo. Quando o `status` não é `ok`, o `text` diz por que ele ficou fora do cálculo.
- **`calibration`** — o fator sugerido para o app (veja a seção 4). `appliedAutomatically` é sempre
  `true`: **o app aplica sozinho**.
- **`warnings`** — avisos em português, já reunidos (do resumo, da calibração e dos dados
  incompletos). Repasse os que forem relevantes.
- **`summary`** — o corpo completo de `GET /summary` para a mesma janela, com todas as casas decimais
  e os até 10 últimos intervalos de tanque. Use quando precisar de detalhe.

### 2. Ao registrar um abastecimento

Além de lançar no SAOL, registre também na OBD Livre API, que precisa dos litros reais para
calcular o consumo real, calibrar o app e manter os ajustes do veículo em dia:

```
POST /fillups
{ "id": "extra-20261205-1820", "date": "2026-12-05T18:20:00-03:00", "liters": 38.5,
  "total": 245.06, "fuel": "etanol", "fullTank": true, "odometerKm": 48210 }
```

- `id`: **mande sempre** um id seu e estável (ex.: `extra-` + data e hora do abastecimento, ou o id do
  lançamento no SAOL). Reenviar com o mesmo id atualiza em vez de duplicar, mesmo que a chamada seja
  repetida. Antes de registrar, confira `lastFillup` do `/briefing` (ou
  `GET /fillups?from=<2 h antes>&to=<2 h depois>`) para não lançar o mesmo abastecimento duas vezes.
- `date`: a **data e a hora em que abasteceu**, não a hora da mensagem. A hora decide quais viagens
  entram em cada tanque. Se o usuário não disse a hora, pergunte. Só a data é recusada.
- `fullTank`: **obrigatório**. `true` só se encheu até a bomba desarmar; parcial é `false`. Se o
  usuário não disse, pergunte: um parcial registrado como cheio estraga o cálculo de dois tanques.
- `liters`: obrigatório. **É sempre o campo da quantidade**: litros nos combustíveis líquidos e
  **m³ quando `fuel` é `gnv`** (não existe campo de m³ separado). Informe `total` **ou**
  `pricePerLiter`; a API calcula o outro — e no GNV `pricePerLiter` é o preço por m³.
- **Litros não anotados:** registre mesmo assim, com `"liters": null` e o resto que souber (data e
  hora, `fullTank`, `total`). Se souber o total e o preço por litro, litros = total ÷ preço. **Nunca
  invente litros e nunca deixe de registrar**: sem esse registro, o servidor junta os tanques vizinhos
  e calcula um consumo errado; com ele, deixa esses intervalos fora do cálculo e avisa.
- `fuel`: **o que saiu da bomba**: `etanol`, `gasolina_c` (comum ou aditivada), `gasolina_premium` ou
  `gnv`. Não use `flex` num abastecimento: `flex` é a mistura no tanque, que o servidor calcula a
  partir da sequência de abastecimentos.
- `odometerKm`: se o usuário informar o hodômetro do painel, mande. O servidor usa como referência de
  km.

### 3. Para corrigir e para conferir um registro

**A regra é uma só para viagens e abastecimentos:** reenvie com o mesmo `id` **só os campos que
mudaram**; o resto fica como está, e um campo enviado como `null` é apagado. Os campos obrigatórios
valem só na criação do registro.

```
POST /fillups
{ "id": "extra-20261205-1820", "liters": 39.2 }
```

- Corrigir só os litros mantém o total pago e recalcula o preço por litro.
- Em abastecimentos, `fullTank` não aceita `null` (fica como está). Em viagens, `startedAt`, `endedAt`
  e `distanceKm` não podem ser apagados, e `fuelUnit` e `correction` ignoram `null`.
- Normalmente você não mexe em viagens: elas são do app. Se precisar, vale a mesma regra. Corrigir uma
  viagem **não** muda o `dataCompleteness` do `/briefing`: o servidor guarda a primeira chegada de cada
  registro (`firstReceivedAt`) separada da última escrita (`receivedAt`), e o aviso de leituras que
  ainda podem chegar olha só a primeira. Ou seja, a sua correção nunca apaga esse aviso. Uma viagem que
  o app ainda está mandando é recalculada pelo servidor e pode desfazer a sua correção: corrija só
  viagens já fechadas.

Para **conferir** o que ficou gravado, sem listar e filtrar:

```
GET /fillups/{id}      → 200 com o abastecimento, ou 404 se esse id não existe
GET /trips/{id}        → 200 com a viagem, ou 404
```

### 4. Ajustes do veículo: o servidor decide e o app aplica sozinho

O app precisa saber o combustível no tanque, a proporção de etanol, o preço por litro e o fator de
correção para estimar consumo e custo. **Esses quatro ajustes são deduzidos dos abastecimentos que
você registra** e o app os aplica sozinho, sem perguntar nada ao usuário (`GET /vehicle-settings`):

- **preço por litro** (por m³ no GNV) = o do abastecimento mais recente que tem valor;
- **combustível e proporção de etanol** = o que há no tanque agora, pela sequência de abastecimentos
  desde o último tanque cheio (dois combustíveis no mesmo tanque viram `flex` com a proporção por
  volume);
- **fator de correção** = o que a calibração calcula, quando está na faixa que o app aceita.

Por isso:

- **Não peça ao usuário para mexer nesses ajustes no app.** Registrar o abastecimento certo já
  resolve. Se algum número do app estiver errado, o que falta é um abastecimento registrado (ou
  corrigido), não um toque na tela.
- **A calibração é aplicada sozinha.** Não existe mais "Ajustes → Integração → Aplicar calibração":
  depois de cada tanque cheio o app pega o fator novo na sincronização seguinte. Você pode só contar
  ao usuário o que mudou, usando `calibration.text` do `/briefing`.
- **Quando isso chega ao celular:** o app lê os ajustes do servidor sempre que está aberto e
  alcança o servidor, mesmo sem viagem. Então, se o usuário abastecer e você registrar na hora, o
  preço e a mistura novos já valem na viagem seguinte, desde que o celular alcance o servidor.
- Se quiser conferir, `GET /vehicle-settings` mostra cada valor, o motivo dele em português
  (`reasons`) e o que faltou (`warnings`) — por exemplo um abastecimento sem `fuel` ou sem os litros,
  que é algo que **você** pode corrigir.

### 5. Detalhe, quando o `/briefing` não basta

- `GET /summary?from=&to=` — o mesmo bloco `summary` do briefing, sozinho.
- `GET /trips?from=&to=&limit=1000` — viagem por viagem (por exemplo, para conferir uma parada). A
  lista vem da mais recente para a mais antiga.
- `GET /fillups?from=&to=&limit=1000` — os abastecimentos do período, da `date` mais recente para a
  mais antiga.
- `GET /calibration` — o fator sugerido com base em todo o histórico (o mesmo que vem em
  `calibration.suggestion` do briefing).
- **Paginação:** `limit` vai de 1 a 1000 e o padrão é 100. Se a resposta vier com
  `"hasMore": true`, há mais registros no período além dos que você recebeu. Não existe cursor nem
  página 2: peça de novo com um `limit` maior (até 1000) ou **divida o período em janelas menores**
  (por exemplo mês a mês) e junte os resultados. Como as listas vêm da mais recente para a mais
  antiga, o `to` da próxima janela é o horário do registro mais antigo que você já tem.

## O que fazer com cada erro

As respostas de erro têm sempre a forma `{ "error": { "code": "...", "message": "..." } }`, com a
mensagem em português. Em erros de validação vem também `error.field`, com o nome do campo.

| Status | O que é | O que fazer |
|---|---|---|
| `400` | Dados inválidos (`error.field` diz o campo) | É um erro do seu pedido: **não repita igual**. Corrija o campo que o `field` aponta (número com ponto decimal, data com hora, `fullTank` informado) e mande de novo. Se o problema é uma informação que falta, pergunte ao usuário. |
| `401` | Token ausente ou errado | Peça o token ao usuário (está no servidor). Não tente outros tokens. |
| `404` | Esse `id` não existe (ou a rota está errada) | Num `GET /fillups/{id}`, significa que o registro não foi gravado: registre com `POST`. Confira também se o endereço base termina em `/api/v1`. |
| `409` | **A API nunca responde 409.** Se vier um, é de um proxy ou do túnel no caminho | Trate como falha temporária: espere alguns segundos e tente de novo, no máximo umas poucas vezes. Se insistir, avise o usuário. |
| `413` | Corpo maior que 1 MB | Só acontece com um pedido grande demais: mande um abastecimento por vez, sem anexar texto longo em `note` (limite de 1000 caracteres). Não repita o mesmo pedido. |
| `500` | Erro interno do servidor (ou `storage_error`, falha ao gravar no disco) | Nada foi gravado. Espere alguns segundos e tente **o mesmo pedido, com o mesmo `id`** (reenviar o mesmo id nunca duplica). Se repetir, avise o usuário para olhar o terminal (ou o `docker logs obd-livre-api`) e não insista. |
| sem resposta, tempo esgotado, `502`, `503` | Servidor fora do ar ou fora do Tailscale | Avise o usuário (veja "Regras"). Tente de novo mais tarde; o `POST` com o mesmo `id` é seguro. |

## Como interpretar os números

- **Consumo estimado:** no HB20 1.0 o consumo pelo OBD2 é **calculado** pela pressão no coletor (MAP),
  rotação e temperatura do ar. O carro não informa a vazão de combustível. Antes da primeira calibração
  o erro típico é de 5 a 15%. Depois de calibrar com tanques cheios, fica próximo do real.
- **Contador da central (`carDistanceStartKm`/`carDistanceEndKm` em cada viagem):** é o km que a central
  conta desde a última vez que os códigos de falha foram apagados (PID 31), em km inteiros. Ele continua
  contando com o app desconectado, e o servidor usa isso para `route.km` e `kmWithoutApp`.
- **Apagar os códigos de falha zera esse contador.** Se o usuário contar que apagou os códigos (no app,
  na aba **Falhas → Apagar códigos**, ou numa oficina), saiba que a conferência de km daquele trecho se
  perde: o servidor vê o contador andar para trás e deixa de usá-lo ali, então `route.km` pode cair para
  os km medidos pelo app (`kmSource: "app"`) e `kmWithoutApp` vir `null` naquele período. Nesse caso,
  confie no que o app mediu e, se o trecho importar, confirme o km com o usuário.
- **Hodômetro (`odometerStartKm`/`odometerEndKm`):** só aparece se a central do carro informar.
  No HB20 deve vir `null`.
- **Viagens com `distanceKm` 0:** carro ligado parado (aquecendo, esperando). O gasto parado aparece em
  `summary.trips.idleFuel` no resumo e em `idleFuelUsed` em cada viagem.
- **Cobertura** (`coverage`): km registrados pelo app ÷ km do carro. Abaixo de 1 houve km sem o app. O
  consumo real já usa os km do carro, então não é distorcido por isso; o resumo avisa quando a diferença
  passa de 2 km.
- **Unidades:** em carros a GNV tudo vem em **m³** — `liters` no abastecimento, `fuelBought` no
  resumo e `km/m³` no consumo (`consumption.kmPerUnitLabel` diz qual escrever).

## Regras

- Não apague viagens nem abastecimentos sem o usuário pedir (`DELETE /trips/{id}`, `DELETE /fillups/{id}`).
- Arredonde para mostrar: km com 1 casa, litros com 2, km/L com 1, R$ com 2. Os campos do `/briefing`
  já vêm assim.
- Se a API não responder (`connection refused`, tempo esgotado ou erro `502`), o servidor do OBD Livre
  está fora do ar, ou este computador saiu do Tailscale. Avise o usuário: no servidor Linux, o comando
  `docker ps --filter name=obd-livre-api` mostra se o container está rodando; com o servidor no
  Windows, ele precisa abrir o `iniciar-api.bat` e deixar a janela aberta. O app não guarda viagens:
  com o servidor fora do ar, ele segura só os últimos ~10 minutos de leituras e reenvia quando o
  servidor voltar; o que rodou antes disso se perde (o contador do carro ainda mostra os km).
