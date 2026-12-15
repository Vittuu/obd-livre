/**
 * OBD Livre API — the contract: constants shared with the validators in api.js and the OpenAPI 3.1
 * document served at GET /api/v1/openapi.json (docs/API.md describes the same API in prose).
 *
 * Validation limits, enums and the document come from the same constants, so the published spec and
 * the handlers cannot drift apart; tests/server.test.js also checks that every route has exactly one
 * operation here (same path, method, operationId and authentication).
 */

/** Version reported by GET /health and in the OpenAPI document. */
export const API_VERSION = '1.4.0';
/** Every route lives under this path. */
export const API_BASE_PATH = '/api/v1';
/** Service name reported by GET /health. */
export const SERVICE_NAME = 'obd-livre-api';

/** Fuel codes, the same as the app's (js/obd/fuel.js). */
export const FUEL_CODES = Object.freeze(['gasolina_c', 'gasolina_premium', 'etanol', 'flex', 'gnv']);
/** Units of fuel amounts: liters, or cubic meters for natural gas (GNV). */
export const FUEL_UNITS = Object.freeze(['L', 'm³']);
/** How the app estimated the fuel flow. */
export const TRIP_METHODS = Object.freeze(['map', 'maf', 'pid5e']);
/** Largest accepted request body (1 MB). */
export const MAX_BODY_BYTES = 1024 * 1024;
/** Page size of GET /trips and GET /fillups. */
export const LIST_LIMIT = Object.freeze({ min: 1, max: 1000, default: 100 });
/** Record ids: 1 to 128 URL-safe characters starting with a letter or digit (UUIDs fit). */
export const ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$';
/** Largest value accepted in any numeric field (keeps sums meaningful). */
export const MAX_NUMBER = 1e9;
/** Most samples in one batch of POST /trips/{tripId}/readings (the same as server/readings.js). */
export const MAX_READING_SAMPLES = 1000;
/** Highest batch number (seq) of the readings. */
export const MAX_READING_SEQ = 1e9;
/** Keys of the readings: PID in uppercase hex, 2 to 4 digits ("0D", "1001"). */
export const READING_KEY_PATTERN = '^[0-9A-F]{2,4}$';
/** Maximum lengths of the free-text fields. */
export const TEXT_LIMITS = Object.freeze({ label: 100, vin: 32, appVersion: 50, station: 120, note: 1000 });

const schema = (name) => ({ $ref: `#/components/schemas/${name}` });
const response = (name) => ({ $ref: `#/components/responses/${name}` });
const parameter = (name) => ({ $ref: `#/components/parameters/${name}` });
const jsonContent = (schemaObject) => ({ 'application/json': { schema: schemaObject } });
const jsonResponse = (description, schemaObject) => ({ description, content: jsonContent(schemaObject) });
const dateTime = (description) => ({ type: 'string', format: 'date-time', description });
const amount = (description, extra = {}) => ({ type: 'number', minimum: 0, maximum: MAX_NUMBER, description, ...extra });
const optionalAmount = (description, extra = {}) => ({ ...amount(description, extra), type: ['number', 'null'] });
const optionalText = (description, maxLength) => ({ type: ['string', 'null'], maxLength, description });
const nullableRef = (name, description) => ({ anyOf: [schema(name), { type: 'null' }], description });
/** The one rule of POST /trips and POST /fillups: the same text in both operations. */
const MERGE_RULE =
  'Num pedido com um id que já existe, só mudam os campos que vêm no pedido: os outros ficam como estão, e um campo ' +
  'enviado como null é apagado (fica null). Os campos obrigatórios valem só ao criar o registro.';
const COVERAGE_TEXT =
  'km registrados pelo app ÷ km de referência nesses intervalos. A referência é o hodômetro informado nos tanques ' +
  'cheios ou, sem ele, o contador do próprio carro gravado nas viagens (só entre a primeira e a última viagem do ' +
  'intervalo). Abaixo de 0,9 houve trajetos sem o app. null sem referência.';

/**
 * Builds the OpenAPI 3.1 document of the whole API (a fresh object on every call).
 * @param {{ version?: string, serverUrl?: string }} [options] `serverUrl` is the API base URL
 *   advertised in `servers` (absolute, e.g. 'http://192.168.0.10:8642/api/v1', or the relative
 *   default '/api/v1', resolved against the document's own address).
 * @returns {object} plain JSON-serializable object
 */
export function createOpenApiDocument({ version = API_VERSION, serverUrl = API_BASE_PATH } = {}) {
  const tripFields = {
    id: {
      type: 'string',
      pattern: ID_PATTERN,
      description: 'Identificador da viagem (UUID gerado pelo app). Reenviar o mesmo id atualiza a viagem, sem duplicar.',
      examples: ['2f6c3a1e-8d4b-4c1e-9a7f-0b1c2d3e4f50'],
    },
    startedAt: { ...dateTime('Início da viagem (ISO 8601).'), examples: ['2026-12-05T08:02:11.000Z'] },
    endedAt: {
      ...dateTime('Fim da viagem (ISO 8601), igual ou depois de startedAt. As consultas por período e o consumo real usam este campo.'),
      examples: ['2026-12-05T08:41:57.000Z'],
    },
    distanceKm: { ...amount('Distância percorrida, em km.'), examples: [18.42] },
    fuelUsed: optionalAmount('Combustível gasto, estimado pelo app, na unidade fuelUnit (litros; m³ para GNV).'),
    fuelUnit: {
      type: 'string',
      enum: [...FUEL_UNITS],
      default: 'L',
      description: 'Unidade de fuelUsed e idleFuelUsed. "m3" também é aceito. Sem o campo: "m³" quando fuel é "gnv", senão "L".',
    },
    idleFuelUsed: optionalAmount('Parte de fuelUsed gasta com o carro parado.'),
    durationS: optionalAmount('Duração da viagem, em segundos.'),
    maxSpeedKmh: optionalAmount('Velocidade máxima, em km/h.'),
    avgKmPerUnit: optionalAmount('Consumo médio estimado pelo app (km por litro, ou por m³ no GNV).'),
    cost: optionalAmount('Custo estimado em R$, pelo preço configurado no app.'),
    fuel: { type: ['string', 'null'], enum: [...FUEL_CODES, null], description: 'Combustível configurado no app.' },
    ethanolShare: {
      type: ['number', 'null'],
      minimum: 0,
      maximum: 1,
      description: 'Só para "flex": fração de etanol no tanque (0 a 1). Nos outros combustíveis é gravado como null.',
    },
    method: {
      type: ['string', 'null'],
      enum: [...TRIP_METHODS, null],
      description: 'Como o app estimou o consumo: map (pressão do coletor), maf (fluxo de ar) ou pid5e (taxa de combustível informada pela ECU).',
    },
    correction: {
      type: 'number',
      exclusiveMinimum: 0,
      maximum: MAX_NUMBER,
      default: 1,
      description: 'Fator de correção em uso no app quando a viagem foi medida (fuelUsed já vem multiplicado por ele).',
    },
    carDistanceStartKm: optionalAmount('Contador de km da central do motor no início da viagem (PID 31: km desde a última limpeza dos códigos de falha). Continua contando com o app desconectado; zera quando os códigos são apagados.'),
    carDistanceEndKm: optionalAmount('Contador de km da central do motor no fim da viagem (PID 31).'),
    odometerStartKm: optionalAmount('Hodômetro informado pela central no início da viagem (PID A6), quando o carro informa.'),
    odometerEndKm: optionalAmount('Hodômetro informado pela central no fim da viagem (PID A6), quando o carro informa.'),
    vehicle: nullableRef('Vehicle', 'Veículo da viagem.'),
    appVersion: optionalText('Versão do app que mediu a viagem.', TEXT_LIMITS.appVersion),
  };

  const fillupFields = {
    id: {
      type: 'string',
      pattern: ID_PATTERN,
      description: 'Opcional ao registrar: sem ele, o servidor gera um UUID. Reenviar o mesmo id atualiza o abastecimento.',
    },
    date: {
      type: 'string',
      description:
        'Data e HORA em que abasteceu (ISO 8601, por exemplo 2026-12-05T18:20:00-03:00), não a hora da mensagem: o ' +
        'horário decide quais viagens entram em cada tanque. Só a data (2026-12-05) é recusada. Padrão: agora; ao ' +
        'atualizar sem date, a data gravada é mantida.',
      examples: ['2026-12-05T18:20:00-03:00'],
    },
    liters: {
      type: ['number', 'null'],
      exclusiveMinimum: 0,
      maximum: MAX_NUMBER,
      description:
        'Quantidade abastecida: litros (m³ para GNV). Obrigatório ao registrar. Envie null quando os litros não ' +
        'foram anotados: o abastecimento fica registrado e os intervalos que dependem dele ficam fora do cálculo, com aviso.',
      examples: [38.5],
    },
    total: {
      type: ['number', 'null'],
      exclusiveMinimum: 0,
      maximum: MAX_NUMBER,
      description: 'Valor pago, em R$. Informe total ou pricePerLiter: o outro é calculado. Com os dois, ambos são gravados como vieram.',
      examples: [245.06],
    },
    pricePerLiter: {
      type: ['number', 'null'],
      exclusiveMinimum: 0,
      maximum: MAX_NUMBER,
      description: 'Preço por litro (por m³ no GNV), em R$. Quando calculado a partir de total, tem 3 casas decimais, como na bomba.',
    },
    fuel: {
      type: ['string', 'null'],
      enum: [...FUEL_CODES, null],
      description: 'Combustível abastecido (mesmos códigos das viagens). "gnv" indica quantidade em m³.',
    },
    fullTank: {
      type: 'boolean',
      description:
        'Obrigatório ao registrar: true quando encheu até a bomba desarmar, false quando foi parcial. Só tanques ' +
        'cheios servem de referência para o consumo real. Se o usuário não disse, pergunte.',
    },
    odometerKm: optionalAmount('Hodômetro do painel, em km. Opcional; com ele o servidor confere se o app registrou todas as viagens.'),
    station: optionalText('Posto.', TEXT_LIMITS.station),
    note: optionalText('Observação livre.', TEXT_LIMITS.note),
  };

  // Stored records always carry every field (absent ones as null) and normalized values.
  const tripRecordFields = { ...tripFields, fuelUnit: { type: 'string', enum: [...FUEL_UNITS], description: 'Unidade de fuelUsed e idleFuelUsed.' } };
  const fillupRecordFields = {
    ...fillupFields,
    id: { type: 'string', pattern: ID_PATTERN, description: 'Identificador do abastecimento.' },
    date: dateTime('Data e hora do abastecimento (UTC).'),
  };
  const receivedAt = dateTime('Quando o servidor recebeu esta versão do registro (UTC): uma correção o desloca para o momento dela.');
  const firstReceivedAt = {
    type: ['string', 'null'],
    format: 'date-time',
    description:
      'Quando o registro chegou pela primeira vez (UTC). Gravado uma única vez: uma correção muda o receivedAt e nunca este ' +
      'campo, então ele é a única evidência de que o celular entregou viagem nova (é o que o dataCompleteness do /briefing usa). ' +
      'null só em viagens gravadas antes deste campo existir e sem receivedAt.',
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'OBD Livre API',
      version,
      summary: 'Consumo real, custo por km e calibração a partir das viagens do app OBD Livre e dos abastecimentos.',
      description: [
        'Servidor pequeno que junta as **viagens** medidas pelo app OBD Livre com os **abastecimentos** que você registra',
        '(por exemplo, pelo seu bot) e calcula o consumo real entre tanques cheios, o custo por km e o fator de calibração do app.',
        '',
        '- **O app manda as leituras ao vivo** (`POST /trips/{tripId}/readings`) e o servidor monta as viagens e calcula o',
        '  consumo com o mesmo código do app. `POST /trips` continua aceito (bot e versões antigas do app).',
        '- **Comece por `GET /briefing`:** numa só chamada vêm os km da rota, o consumo, o último abastecimento, a',
        '  calibração e os avisos. `/summary`, `/trips`, `/fillups` e `/calibration` ficam para o detalhe.',
        '- **Autenticação:** cabeçalho `Authorization: Bearer <token>` em todas as rotas, exceto `GET /health`,',
        '  `GET /openapi.json` e a raiz (`GET /` e `GET /api/v1`).',
        '  O token fica no servidor: na variável `OBD_API_TOKEN` (no servidor Linux com Docker, em `/srv/secrets/obd-livre.env`)',
        '  ou em `server/data/config.json`, criado e mostrado no terminal na primeira execução.',
        '- **Formato:** JSON UTF-8, números com ponto decimal, corpo de no máximo 1 MB.',
        '- **Datas:** ISO 8601. As respostas vêm em UTC (sufixo `Z`). Data sem fuso (ou só a data) vale no fuso do servidor.',
        '- **Erros:** `{ "error": { "code": "...", "message": "..." } }` com status 400, 401, 404, 405, 413 ou 500;',
        '  em erros de validação, `error.field` indica o campo.',
        `- **Idempotência:** reenviar o mesmo \`id\` atualiza o registro, sem duplicar. ${MERGE_RULE}`,
        '- **Quantidades de combustível** em litros, ou m³ no GNV (campo `unit` do resumo e da calibração).',
      ].join('\n'),
    },
    servers: [{ url: serverUrl, description: 'Este servidor' }],
    security: [{ bearerAuth: [] }],
    tags: [
      { name: 'abastecimentos', description: 'Abastecimentos registrados por você ou pelo bot.' },
      { name: 'viagens', description: 'Viagens medidas pelo app.' },
      { name: 'consumo', description: 'Resumos, consumo real e calibração.' },
      { name: 'sistema', description: 'Estado do servidor e esta especificação.' },
    ],
    paths: {
      '/health': {
        get: {
          tags: ['sistema'],
          operationId: 'getHealth',
          summary: 'Verifica se o servidor está no ar',
          description: 'Não precisa de token.',
          security: [],
          responses: { 200: jsonResponse('Servidor no ar.', schema('Health')) },
        },
      },
      '/openapi.json': {
        get: {
          tags: ['sistema'],
          operationId: 'getOpenApi',
          summary: 'Esta especificação OpenAPI 3.1',
          description: 'Não precisa de token. Frameworks de bot que importam ferramentas a partir de OpenAPI podem usar este endereço direto.',
          security: [],
          responses: { 200: jsonResponse('Documento OpenAPI 3.1.', { type: 'object' }) },
        },
      },
      '/trips': {
        get: {
          tags: ['viagens'],
          operationId: 'listTrips',
          summary: 'Lista viagens',
          description: 'Viagens com fim (endedAt) dentro de [from, to), mais recentes primeiro.',
          parameters: [parameter('From'), parameter('To'), parameter('Limit')],
          responses: {
            200: jsonResponse('Viagens encontradas.', schema('TripList')),
            400: response('BadRequest'),
            401: response('Unauthorized'),
          },
        },
        post: {
          tags: ['viagens'],
          operationId: 'saveTrip',
          summary: 'Registra ou atualiza uma viagem (usado pelo app)',
          description:
            'Uma viagem vai da conexão com o carro até desligar a ignição ou desconectar. Reenviar o mesmo id ' +
            `atualiza a viagem, sem duplicar. ${MERGE_RULE} Em cada viagem, startedAt, endedAt e distanceKm são ` +
            'obrigatórios ao registrar e não podem ser apagados depois; fuelUnit acompanha o combustível quando não ' +
            'vem no pedido, ethanolShare só existe em tanque flex, e fuelUnit e correction ignoram null (ficam como estão).',
          requestBody: { required: true, content: jsonContent(schema('TripInput')) },
          responses: {
            200: jsonResponse('Viagem atualizada (o id já existia).', schema('Trip')),
            201: jsonResponse('Viagem nova gravada.', schema('Trip')),
            400: response('BadRequest'),
            401: response('Unauthorized'),
            413: response('PayloadTooLarge'),
          },
        },
      },
      '/trips/{id}': {
        get: {
          tags: ['viagens'],
          operationId: 'getTrip',
          summary: 'Lê uma viagem pelo id',
          description: 'Para conferir uma viagem (por exemplo, depois de uma correção) sem listar e filtrar.',
          parameters: [parameter('Id')],
          responses: {
            200: jsonResponse('A viagem gravada.', schema('Trip')),
            401: response('Unauthorized'),
            404: response('NotFound'),
          },
        },
        delete: {
          tags: ['viagens'],
          operationId: 'deleteTrip',
          summary: 'Apaga uma viagem',
          description: 'Apaga também as leituras ao vivo de que ela foi montada. 404 quando não há nem viagem nem leituras com esse id.',
          parameters: [parameter('Id')],
          responses: {
            200: jsonResponse('Viagem apagada.', schema('Deleted')),
            401: response('Unauthorized'),
            404: response('NotFound'),
          },
        },
      },
      '/trips/{tripId}/readings': {
        post: {
          tags: ['viagens'],
          operationId: 'saveTripReadings',
          summary: 'Recebe um lote de leituras ao vivo do app',
          description:
            'O app é só a ponte entre o adaptador OBD e o servidor: manda as leituras de cada ciclo em lotes numerados ' +
            '(seq 0, 1, 2… por viagem). O servidor guarda cada lote no disco antes de responder, monta a viagem em ' +
            '/trips (mesmo id) com o mesmo cálculo do app e a fecha com final: true ou depois de 5 minutos sem lote novo. ' +
            'Reenviar um seq já guardado não duplica nada (duplicate: true); lotes fora de ordem são ordenados por t. ' +
            'Um lote inválido é recusado inteiro.',
          parameters: [parameter('TripId')],
          requestBody: { required: true, content: jsonContent(schema('ReadingsInput')) },
          responses: {
            200: jsonResponse('Lote guardado (ou já estava guardado: duplicate true).', schema('ReadingsAccepted')),
            400: response('BadRequest'),
            401: response('Unauthorized'),
            413: response('PayloadTooLarge'),
          },
        },
        get: {
          tags: ['viagens'],
          operationId: 'getTripReadings',
          summary: 'Lê as leituras guardadas de uma viagem',
          description: 'Todas as leituras recebidas da viagem, ordenadas por t, sem lotes repetidos. from e to (opcionais) filtram pelo instante da leitura.',
          parameters: [parameter('TripId'), parameter('From'), parameter('To')],
          responses: {
            200: jsonResponse('As leituras guardadas.', schema('Readings')),
            400: response('BadRequest'),
            401: response('Unauthorized'),
            404: response('NotFound'),
          },
        },
      },
      '/fillups': {
        get: {
          tags: ['abastecimentos'],
          operationId: 'listFillups',
          summary: 'Lista abastecimentos',
          description: 'Abastecimentos com date dentro de [from, to), mais recentes primeiro.',
          parameters: [parameter('From'), parameter('To'), parameter('Limit')],
          responses: {
            200: jsonResponse('Abastecimentos encontrados.', schema('FillupList')),
            400: response('BadRequest'),
            401: response('Unauthorized'),
          },
        },
        post: {
          tags: ['abastecimentos'],
          operationId: 'saveFillup',
          summary: 'Registra ou atualiza um abastecimento (usado pelo bot)',
          description:
            'Use quando o usuário contar que abasteceu. Exemplo: "abasteci 38,5 L de etanol por R$ 245,06, tanque cheio" → ' +
            '{"liters": 38.5, "total": 245.06, "fuel": "etanol", "fullTank": true}. Números com ponto decimal. ' +
            'A quantidade vai em liters sempre: litros, ou m³ quando fuel é "gnv". Informe total ou pricePerLiter: o ' +
            'outro é calculado. Mande sempre um id seu (ex.: "extra-20261205-1820"): reenviar o mesmo id atualiza o ' +
            `abastecimento em vez de duplicar. ${MERGE_RULE} Corrigir só os litros mantém o total pago e recalcula o ` +
            'preço por litro; liters e fullTank são obrigatórios ao registrar, e fullTank ignora null (fica como está).',
          requestBody: { required: true, content: jsonContent(schema('FillupInput')) },
          responses: {
            200: jsonResponse('Abastecimento atualizado (o id já existia).', schema('Fillup')),
            201: jsonResponse('Abastecimento novo gravado.', schema('Fillup')),
            400: response('BadRequest'),
            401: response('Unauthorized'),
            413: response('PayloadTooLarge'),
          },
        },
      },
      '/fillups/{id}': {
        get: {
          tags: ['abastecimentos'],
          operationId: 'getFillup',
          summary: 'Lê um abastecimento pelo id',
          description:
            'Para conferir um abastecimento que você acabou de registrar ou corrigir, sem listar e filtrar. ' +
            'Use o mesmo id que você mandou no POST.',
          parameters: [parameter('Id')],
          responses: {
            200: jsonResponse('O abastecimento gravado.', schema('Fillup')),
            401: response('Unauthorized'),
            404: response('NotFound'),
          },
        },
        delete: {
          tags: ['abastecimentos'],
          operationId: 'deleteFillup',
          summary: 'Apaga um abastecimento',
          parameters: [parameter('Id')],
          responses: {
            200: jsonResponse('Abastecimento apagado.', schema('Deleted')),
            401: response('Unauthorized'),
            404: response('NotFound'),
          },
        },
      },
      '/summary': {
        get: {
          tags: ['consumo'],
          operationId: 'getSummary',
          summary: 'Resumo de um período (padrão: últimos 30 dias)',
          description:
            'Viagens, abastecimentos, consumo real (km do OBD ÷ litros da bomba, entre tanques cheios), custo por km, ' +
            'fator de calibração e avisos. Use para responder perguntas como "quanto gastei este mês?" ou ' +
            '"qual é meu consumo real?". Sem from e to: últimos 30 dias; só com from: até agora; só com to: os 30 dias antes de to.',
          parameters: [parameter('From'), parameter('To')],
          responses: {
            200: jsonResponse('Resumo do período.', schema('Summary')),
            400: response('BadRequest'),
            401: response('Unauthorized'),
          },
        },
      },
      '/briefing': {
        get: {
          tags: ['consumo'],
          operationId: 'getBriefing',
          summary: 'Tudo o que o bot precisa, numa só chamada (rota fechada e consumo)',
          description:
            'É a chamada preferida do bot: numa resposta vêm os km da janela para lançar na rota, o consumo real e o ' +
            'custo, o último abastecimento, o último tanque fechado, a calibração, se o celular já enviou tudo e os ' +
            'avisos em português. Os números principais já vêm arredondados (km 1 casa, quantidades 2, km/L 1, R$ 2) e ' +
            'cada bloco traz um campo text com a frase pronta. O bloco summary é exatamente o corpo de GET /summary e ' +
            'calibration.suggestion exatamente o de GET /calibration: use as outras rotas só para detalhe. Sem from e ' +
            'to: últimos 30 dias.',
          parameters: [parameter('From'), parameter('To')],
          responses: {
            200: jsonResponse('Contexto completo da janela.', schema('Briefing')),
            400: response('BadRequest'),
            401: response('Unauthorized'),
          },
        },
      },
      '/calibration': {
        get: {
          tags: ['consumo'],
          operationId: 'getCalibration',
          summary: 'Fator de calibração sugerido para o app',
          description:
            'Litros reais ÷ litros estimados (sem a correção que estava em uso), média ponderada pelos km dos até 3 ' +
            'intervalos confiáveis mais recentes entre tanques cheios. Sem dados suficientes: suggestedCorrection null e ' +
            'reason. O app aplica esse fator sozinho (veja GET /vehicle-settings): não peça ao usuário para aplicar nada.',
          responses: {
            200: jsonResponse('Fator sugerido, ou o motivo de ainda não haver um.', {
              oneOf: [schema('Calibration'), schema('CalibrationUnavailable')],
            }),
            401: response('Unauthorized'),
          },
        },
      },
      '/vehicle-settings': {
        get: {
          tags: ['consumo'],
          operationId: 'getVehicleSettings',
          summary: 'Ajustes do veículo que o servidor deduz dos abastecimentos',
          description:
            'O app lê esta rota em cada sincronização e aplica os valores sozinho, sem perguntar nada ao usuário: ' +
            'preço por litro, combustível e proporção de etanol no tanque, e fator de calibração. Tudo sai dos ' +
            'abastecimentos registrados em POST /fillups — então não pede campo novo nenhum, e o bot não deve pedir ao ' +
            'usuário para mexer nesses ajustes no app. A version muda só quando algum desses valores muda; enquanto ela ' +
            'for a mesma, o app não faz nada. Um valor null significa que os abastecimentos não dizem aquilo, e o ' +
            'ajuste do app fica como está.',
          responses: {
            200: jsonResponse('Ajustes deduzidos e a versão deles.', schema('VehicleSettings')),
            401: response('Unauthorized'),
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Token de acesso do servidor: variável OBD_API_TOKEN (no servidor Linux, em /srv/secrets/obd-livre.env) ou server/data/config.json.',
        },
      },
      parameters: {
        From: {
          name: 'from',
          in: 'query',
          required: false,
          description: 'Início do período (inclusive), em ISO 8601: 2026-12-01 ou 2026-12-01T00:00:00-03:00. Só a data = meia-noite no fuso do servidor.',
          schema: { type: 'string' },
          example: '2026-12-01',
        },
        To: {
          name: 'to',
          in: 'query',
          required: false,
          description: 'Fim do período (exclusive), em ISO 8601. Só a data = meia-noite no fuso do servidor.',
          schema: { type: 'string' },
          example: '2027-01-01',
        },
        Limit: {
          name: 'limit',
          in: 'query',
          required: false,
          description: `Quantidade máxima de itens (${LIST_LIMIT.min} a ${LIST_LIMIT.max}).`,
          schema: { type: 'integer', minimum: LIST_LIMIT.min, maximum: LIST_LIMIT.max, default: LIST_LIMIT.default },
        },
        TripId: {
          name: 'tripId',
          in: 'path',
          required: true,
          description: 'Identificador da viagem, gerado pelo app no início de cada viagem; vira o id da viagem em /trips.',
          schema: { type: 'string', pattern: ID_PATTERN },
        },
        Id: {
          name: 'id',
          in: 'path',
          required: true,
          description: 'Identificador do registro.',
          schema: { type: 'string', pattern: ID_PATTERN },
        },
      },
      responses: {
        BadRequest: jsonResponse('Dados inválidos (error.field indica o campo ou parâmetro).', schema('Error')),
        Unauthorized: {
          description: 'Token ausente ou errado.',
          headers: {
            'WWW-Authenticate': { description: 'Sempre Bearer.', schema: { type: 'string' } },
          },
          content: jsonContent(schema('Error')),
        },
        NotFound: jsonResponse('Registro não encontrado.', schema('Error')),
        PayloadTooLarge: jsonResponse('Corpo da requisição maior que 1 MB.', schema('Error')),
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: {
                  type: 'string',
                  description:
                    'Código estável: validation_error, invalid_json, invalid_body, invalid_url, missing_token, invalid_token, ' +
                    'not_found, method_not_allowed, payload_too_large, storage_error ou internal_error.',
                  examples: ['validation_error'],
                },
                message: { type: 'string', description: 'Explicação em português.', examples: ['O campo liters é obrigatório.'] },
                field: { type: 'string', description: 'Campo ou parâmetro com problema (só em validation_error).', examples: ['liters'] },
              },
            },
          },
        },
        Health: {
          type: 'object',
          required: ['ok', 'service', 'version'],
          properties: {
            ok: { type: 'boolean', const: true },
            service: { type: 'string', const: SERVICE_NAME },
            version: { type: 'string', examples: [API_VERSION] },
          },
        },
        Deleted: {
          type: 'object',
          required: ['deleted'],
          properties: { deleted: { type: 'boolean', const: true } },
        },
        Vehicle: {
          type: 'object',
          properties: {
            label: optionalText('Nome do veículo no app.', TEXT_LIMITS.label),
            vin: optionalText('Número do chassi (VIN).', TEXT_LIMITS.vin),
          },
        },
        TripInput: {
          type: 'object',
          required: ['id', 'startedAt', 'endedAt', 'distanceKm'],
          properties: tripFields,
        },
        Trip: {
          type: 'object',
          required: [...Object.keys(tripRecordFields), 'firstReceivedAt', 'receivedAt'],
          properties: { ...tripRecordFields, firstReceivedAt, receivedAt },
        },
        TripList: {
          type: 'object',
          required: ['trips', 'count', 'hasMore'],
          properties: {
            trips: { type: 'array', items: schema('Trip') },
            count: { type: 'integer', minimum: 0, description: 'Quantidade de viagens nesta resposta.' },
            hasMore: { type: 'boolean', description: 'true quando há mais viagens no período além do limit: peça de novo com um limit maior ou um período menor.' },
          },
        },
        ReadingSample: {
          type: 'object',
          required: ['t', 'v'],
          properties: {
            t: { type: 'number', minimum: 0, description: 'Instante do ciclo de leitura, em milissegundos desde 1970 (epoch ms).', examples: [1765000000000] },
            v: {
              type: 'object',
              description:
                'Valores lidos no ciclo: chave = PID em hexadecimal maiúsculo, de 2 a 4 dígitos ("0D" velocidade, "0C" rotação, ' +
                '"1001"…), valor = número ou null se a leitura falhou. PIDs omitidos não foram consultados neste ciclo. Os PIDs calculados pelo app ficam de fora.',
              propertyNames: { pattern: READING_KEY_PATTERN },
              additionalProperties: { type: ['number', 'null'] },
              examples: [{ '0D': 42, '0C': 1800, '0B': 38.5, 1001: 12.6 }],
            },
          },
        },
        ReadingsInput: {
          type: 'object',
          required: ['seq', 'startedAt', 'samples'],
          properties: {
            seq: { type: 'integer', minimum: 0, maximum: MAX_READING_SEQ, description: 'Número do lote na viagem: 0, 1, 2… Reenviar o mesmo seq não duplica nada.' },
            startedAt: { ...dateTime('Início da viagem (vai em todo lote; vale o do primeiro lote guardado).'), examples: ['2026-12-05T08:02:11.000Z'] },
            final: { type: 'boolean', default: false, description: 'true no último lote: a viagem acabou (ignição desligada ou desconectou). Pode vir com samples vazio.' },
            vehicle: nullableRef('Vehicle', 'Veículo; vale o do lote mais recente (maior seq).'),
            config: {
              type: ['object', 'null'],
              description: 'Configuração de consumo do app (TripConfig); vale a do lote mais recente. Campos desconhecidos são ignorados.',
              properties: {
                fuel: { type: 'string', enum: [...FUEL_CODES] },
                ethanolShare: { type: 'number', minimum: 0, maximum: 1 },
                displacementL: { type: 'number', exclusiveMinimum: 0, maximum: 20 },
                ve: { type: 'number', exclusiveMinimum: 0, maximum: 2 },
                correction: { type: 'number', exclusiveMinimum: 0, maximum: 10 },
                pricePerUnit: { type: ['number', 'null'], minimum: 0, maximum: MAX_NUMBER },
                method: { type: 'string', enum: ['auto', ...TRIP_METHODS] },
              },
            },
            appVersion: optionalText('Versão do app.', TEXT_LIMITS.appVersion),
            samples: { type: 'array', maxItems: MAX_READING_SAMPLES, items: schema('ReadingSample'), description: `Ciclos de leitura, em ordem de t (0 a ${MAX_READING_SAMPLES}).` },
          },
        },
        ReadingsAccepted: {
          type: 'object',
          required: ['ok', 'tripId', 'seq', 'duplicate', 'stored'],
          properties: {
            ok: { type: 'boolean', const: true },
            tripId: { type: 'string', pattern: ID_PATTERN },
            seq: { type: 'integer', minimum: 0 },
            duplicate: { type: 'boolean', description: 'true quando esse seq já estava guardado: nada foi gravado de novo.' },
            stored: { type: 'integer', minimum: 0, description: 'Leituras guardadas desse lote.' },
          },
        },
        Readings: {
          type: 'object',
          required: ['tripId', 'startedAt', 'samples'],
          properties: {
            tripId: { type: 'string', pattern: ID_PATTERN },
            startedAt: dateTime('Início da viagem, do primeiro lote guardado.'),
            samples: { type: 'array', items: schema('ReadingSample'), description: 'Leituras ordenadas por t.' },
          },
        },
        FillupInput: {
          type: 'object',
          // Required to register; a correction (same id) may send only the fields that change.
          required: ['liters', 'fullTank'],
          properties: fillupFields,
        },
        Fillup: {
          type: 'object',
          required: [...Object.keys(fillupRecordFields), 'receivedAt'],
          properties: { ...fillupRecordFields, receivedAt },
        },
        FillupList: {
          type: 'object',
          required: ['fillups', 'count', 'hasMore'],
          properties: {
            hasMore: { type: 'boolean', description: 'true quando há mais abastecimentos no período além do limit.' },
            fillups: { type: 'array', items: schema('Fillup') },
            count: { type: 'integer', minimum: 0, description: 'Quantidade de abastecimentos nesta resposta.' },
          },
        },
        Summary: {
          type: 'object',
          required: ['period', 'unit', 'trips', 'fillups', 'real', 'calibration', 'intervals', 'intervalsTotal', 'warnings'],
          properties: {
            period: {
              type: 'object',
              required: ['from', 'to'],
              properties: { from: dateTime('Início do período (inclusive).'), to: dateTime('Fim do período (exclusive).') },
            },
            unit: {
              type: 'string',
              enum: [...FUEL_UNITS],
              description: 'Unidade das quantidades de combustível do resumo: "L", ou "m³" no GNV.',
            },
            trips: {
              type: 'object',
              required: [
                'count',
                'distanceKm',
                'carKm',
                'kmWithoutApp',
                'kmWithoutAppBefore',
                'kmWithoutAppAfter',
                'durationH',
                'estimatedFuel',
                'estimatedKmPerUnit',
                'estimatedCost',
                'idleFuel',
                'maxSpeedKmh',
              ],
              properties: {
                count: { type: 'integer', minimum: 0, description: 'Viagens que terminaram no período.' },
                distanceKm: amount('Soma das distâncias medidas pelo app, em km.'),
                carKm: optionalAmount(
                  'km pelo contador do próprio carro, da primeira à última viagem do período, incluindo o que foi rodado entre ' +
                    'viagens com o app desligado. É o melhor número para o km de uma rota. null quando as viagens não têm o contador.',
                ),
                kmWithoutApp: optionalAmount('km rodados entre as viagens do período com o app desligado (pelo contador do carro); null sem contador.'),
                kmWithoutAppBefore: optionalAmount(
                  'km rodados com o app desligado entre a viagem anterior ao período e a primeira do período (podem ter sido dentro ' +
                    'do período); null quando não há como saber.',
                ),
                kmWithoutAppAfter: optionalAmount(
                  'km rodados com o app desligado entre a última viagem do período e a seguinte (podem ter sido dentro do período); ' +
                    'null quando não há como saber.',
                ),
                durationH: amount('Tempo total, em horas.'),
                estimatedFuel: amount('Combustível estimado pelo app (soma de fuelUsed).'),
                estimatedKmPerUnit: optionalAmount('Consumo estimado pelo app: km ÷ combustível estimado.'),
                estimatedCost: optionalAmount('Custo estimado pelo app, em R$ (soma de cost); null quando há viagens, mas nenhuma tem custo.'),
                idleFuel: amount('Combustível estimado gasto com o carro parado.'),
                maxSpeedKmh: optionalAmount('Maior velocidade máxima entre as viagens.'),
              },
            },
            fillups: {
              type: 'object',
              required: ['count', 'liters', 'total', 'avgPricePerLiter'],
              properties: {
                count: { type: 'integer', minimum: 0, description: 'Abastecimentos do período.' },
                liters: amount('Quantidade abastecida, na unidade do resumo.'),
                total: optionalAmount('Total pago, em R$ (todos os combustíveis); null quando há abastecimentos, mas nenhum tem valor.'),
                avgPricePerLiter: optionalAmount('Preço médio pago por litro (ou m³): total ÷ quantidade dos abastecimentos com valor.'),
              },
            },
            real: nullableRef(
              'RealConsumption',
              'Consumo real; null quando nenhum intervalo tanque cheio → tanque cheio do período serve (menos de dois tanques ' +
                'cheios, menos de 20 km de viagens, cobertura abaixo de 50% ou abastecimento sem litros: os avisos dizem qual).',
            ),
            calibration: nullableRef('SummaryCalibration', 'Fator de calibração com base nos intervalos do período; null quando não há intervalo que sirva.'),
            intervals: {
              type: 'array',
              items: schema('SummaryInterval'),
              description:
                'Os 10 intervalos tanque cheio → tanque cheio mais recentes do período, do mais antigo ao mais recente, ' +
                'inclusive os que não servem (o motivo está em status). Use para responder sobre um tanque específico.',
            },
            intervalsTotal: { type: 'integer', minimum: 0, description: 'Quantos intervalos o período tem (intervals lista só os 10 mais recentes).' },
            warnings: {
              type: 'array',
              items: { type: 'string' },
              description: 'Avisos em português sobre os limites do cálculo (cobertura baixa, intervalos descartados…).',
            },
          },
        },
        SummaryInterval: {
          type: 'object',
          required: ['from', 'to', 'status', 'trips', 'km', 'appKm', 'kmWithoutApp', 'fuel', 'estimatedFuel', 'kmPerUnit', 'total', 'costPerKm', 'coverage', 'reference'],
          properties: {
            from: dateTime('Tanque cheio que abre o intervalo.'),
            to: dateTime('Tanque cheio que fecha o intervalo.'),
            status: {
              type: 'string',
              enum: ['ok', 'unknown_liters', 'short', 'low_coverage'],
              description:
                'ok = entra no consumo real e no fator; unknown_liters = algum abastecimento do intervalo está sem os litros; ' +
                'short = menos de 20 km de viagens do app; low_coverage = o app registrou menos de 50% dos km do carro.',
            },
            trips: { type: 'integer', minimum: 0, description: 'Viagens do intervalo.' },
            km: amount('km do intervalo usados no consumo: os do carro (hodômetro ou contador) quando há, senão os do app.'),
            appKm: amount('km registrados pelo app nas viagens do intervalo.'),
            kmWithoutApp: optionalAmount('km que o carro rodou sem o app no intervalo; null sem hodômetro nem contador.'),
            fuel: optionalAmount('Litros (ou m³) abastecidos depois do primeiro tanque cheio, até o segundo inclusive; null quando falta algum.'),
            estimatedFuel: amount('Combustível estimado pelo app nas viagens do intervalo.'),
            kmPerUnit: optionalAmount('Consumo real do intervalo (km ÷ fuel); null quando o intervalo não serve.'),
            total: optionalAmount('R$ pagos nos abastecimentos do intervalo; null quando algum está sem valor.'),
            costPerKm: optionalAmount('R$ por km do intervalo; null quando ele não serve ou falta valor.'),
            coverage: optionalAmount('km do app ÷ km do carro; null sem referência.'),
            reference: {
              type: ['string', 'null'],
              enum: ['odometer', 'counter', null],
              description: 'De onde vieram os km do carro: odometer (hodômetro dos tanques cheios), counter (contador do carro nas viagens) ou null.',
            },
          },
        },
        RealConsumption: {
          type: 'object',
          required: ['kmPerUnit', 'costPerKm', 'intervals'],
          properties: {
            kmPerUnit: amount(
              'km ÷ litros (ou m³) da bomba, nos intervalos tanque cheio → tanque cheio. Os km são os do próprio carro ' +
                '(hodômetro dos tanques cheios ou contador gravado nas viagens) quando há, senão os medidos pelo app.',
            ),
            costPerKm: optionalAmount('R$ pagos ÷ km, nos intervalos em que todos os abastecimentos têm valor.'),
            intervals: { type: 'integer', minimum: 1, description: 'Intervalos usados (cada um com pelo menos 20 km de viagens).' },
          },
        },
        SummaryCalibration: {
          type: 'object',
          required: ['suggestedCorrection', 'basedOnIntervals', 'coverage'],
          properties: {
            suggestedCorrection: amount('Fator que faria a estimativa do app bater com a bomba.'),
            basedOnIntervals: { type: 'integer', minimum: 1, maximum: 3 },
            coverage: optionalAmount(COVERAGE_TEXT),
          },
        },
        Calibration: {
          type: 'object',
          required: ['suggestedCorrection', 'currentCorrection', 'basedOnIntervals', 'coverage', 'lastInterval', 'unit', 'warnings'],
          properties: {
            suggestedCorrection: amount('Litros reais ÷ Σ(fuelUsed ÷ correction), média ponderada pelos km dos até 3 intervalos mais recentes.'),
            currentCorrection: amount('Fator em uso no app na viagem mais recente.'),
            basedOnIntervals: { type: 'integer', minimum: 1, maximum: 3 },
            coverage: optionalAmount(COVERAGE_TEXT),
            lastInterval: {
              type: 'object',
              required: ['from', 'to', 'distanceKm', 'realFuel', 'estimatedFuel'],
              properties: {
                from: dateTime('Tanque cheio que abre o intervalo.'),
                to: dateTime('Tanque cheio que fecha o intervalo.'),
                distanceKm: amount('km das viagens do intervalo.'),
                realFuel: amount('Litros (ou m³) abastecidos depois do primeiro tanque cheio, até o segundo inclusive.'),
                estimatedFuel: amount('Litros (ou m³) estimados pelo app nas viagens do intervalo.'),
              },
            },
            unit: { type: 'string', enum: [...FUEL_UNITS], description: 'Unidade de realFuel e estimatedFuel.' },
            warnings: { type: 'array', items: { type: 'string' }, description: 'Avisos em português sobre os intervalos usados.' },
          },
        },
        CalibrationUnavailable: {
          type: 'object',
          required: ['suggestedCorrection', 'reason'],
          properties: {
            suggestedCorrection: { type: 'null' },
            reason: { type: 'string', description: 'Por que ainda não há fator sugerido, em português.' },
          },
        },
        Briefing: {
          type: 'object',
          required: [
            'generatedAt',
            'period',
            'unit',
            'unitName',
            'route',
            'consumption',
            'lastFillup',
            'lastClosedTank',
            'calibration',
            'dataCompleteness',
            'warnings',
            'summary',
          ],
          properties: {
            generatedAt: dateTime('Quando o servidor montou esta resposta (UTC).'),
            period: {
              type: 'object',
              required: ['from', 'to', 'text'],
              properties: {
                from: dateTime('Início da janela (inclusive).'),
                to: dateTime('Fim da janela (exclusive).'),
                text: { type: 'string', description: 'A janela em português, no fuso do servidor.' },
              },
            },
            unit: { type: 'string', enum: [...FUEL_UNITS], description: 'Unidade das quantidades: "L", ou "m³" no GNV.' },
            unitName: { type: 'string', description: 'Nome da unidade em português ("litros" ou "m³ (GNV)").' },
            route: schema('BriefingRoute'),
            consumption: schema('BriefingConsumption'),
            lastFillup: nullableRef('BriefingFillup', 'O abastecimento mais recente registrado (de todo o histórico); null quando não há nenhum.'),
            lastClosedTank: nullableRef(
              'BriefingTank',
              'O intervalo tanque cheio → tanque cheio mais recente de todo o histórico; null enquanto não houver dois tanques cheios.',
            ),
            calibration: schema('BriefingCalibration'),
            dataCompleteness: schema('BriefingCompleteness'),
            warnings: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Todos os avisos em português: os do resumo, os da calibração e o de dados incompletos, sem repetir. ' +
                'Repasse ao usuário os que forem relevantes.',
            },
            summary: schema('Summary'),
          },
        },
        BriefingRoute: {
          type: 'object',
          required: ['km', 'kmExact', 'kmSource', 'kmSourceText', 'trips', 'hours', 'kmWithoutApp', 'kmWithoutAppBefore', 'kmWithoutAppAfter', 'text'],
          properties: {
            km: optionalAmount(
              'Os km da janela para lançar na rota, com 1 casa decimal: os do contador do próprio carro quando há, ' +
                'senão os medidos pelo app. null quando nenhuma viagem terminou na janela — nesse caso não lance km, veja dataCompleteness.',
            ),
            kmExact: optionalAmount('Os mesmos km com 2 casas, para contas.'),
            kmSource: {
              type: ['string', 'null'],
              enum: ['car_counter', 'app', null],
              description: 'De onde vêm os km: car_counter (contador do próprio carro, o melhor) ou app (distância medida pelo app).',
            },
            kmSourceText: { type: 'string', description: 'A mesma informação em português.' },
            trips: { type: 'integer', minimum: 0, description: 'Viagens (liga/desliga) que terminaram na janela.' },
            hours: amount('Horas com o carro ligado, em horas decimais (2,63 = 2 h 38 min).'),
            kmWithoutApp: optionalAmount('km rodados entre as viagens com o app desligado (já incluídos em km); null sem contador do carro.'),
            kmWithoutAppBefore: optionalAmount('km rodados com o app desligado logo antes da primeira viagem: podem ou não ser da rota, pergunte ao usuário.'),
            kmWithoutAppAfter: optionalAmount('km rodados com o app desligado logo depois da última viagem: podem ou não ser da rota.'),
            text: { type: 'string', description: 'Frase pronta com os km, o tempo e o que perguntar ao usuário.' },
          },
        },
        BriefingConsumption: {
          type: 'object',
          required: [
            'realKmPerUnit',
            'realKmPerUnitExact',
            'kmPerUnitLabel',
            'costPerKm',
            'costPerKmExact',
            'tanksUsed',
            'estimatedKmPerUnit',
            'fuelBought',
            'spent',
            'avgPricePerUnit',
            'avgPricePerUnitExact',
            'text',
          ],
          properties: {
            realKmPerUnit: optionalAmount('Consumo real com 1 casa: km do carro ÷ quantidade da bomba, entre tanques cheios. null quando nenhum intervalo serve.'),
            realKmPerUnitExact: optionalAmount('O mesmo consumo com 2 casas.'),
            kmPerUnitLabel: { type: 'string', description: 'Como escrever a unidade do consumo: "km/L" ou "km/m³".' },
            costPerKm: optionalAmount('R$ por km com 2 casas, pelo que foi pago na bomba.'),
            costPerKmExact: optionalAmount('O mesmo custo com 3 casas.'),
            tanksUsed: { type: 'integer', minimum: 0, description: 'Intervalos entre tanques cheios usados no consumo real.' },
            estimatedKmPerUnit: optionalAmount('Consumo estimado pelo app na janela, com 1 casa (fica bom depois da calibração).'),
            fuelBought: amount('Quantidade abastecida na janela, na unidade do resumo.'),
            spent: optionalAmount('R$ pagos na janela; null quando há abastecimentos, mas nenhum tem valor.'),
            avgPricePerUnit: optionalAmount('Preço médio pago, com 2 casas.'),
            avgPricePerUnitExact: optionalAmount('O mesmo preço médio com 3 casas, como na bomba.'),
            text: { type: 'string', description: 'Frase pronta sobre consumo, custo e gastos da janela.' },
          },
        },
        BriefingFillup: {
          type: 'object',
          required: ['fillup', 'text'],
          properties: {
            fillup: schema('Fillup'),
            text: { type: 'string', description: 'O abastecimento em uma frase (quantidade, combustível, data, valor, se foi tanque cheio).' },
          },
        },
        BriefingTank: {
          type: 'object',
          required: ['interval', 'text'],
          properties: {
            interval: schema('SummaryInterval'),
            text: { type: 'string', description: 'O último tanque em uma frase, ou por que ele ficou fora do cálculo.' },
          },
        },
        BriefingCalibration: {
          type: 'object',
          required: ['suggestion', 'appliedAutomatically', 'text'],
          properties: {
            suggestion: {
              oneOf: [schema('Calibration'), schema('CalibrationUnavailable')],
              description: 'Exatamente o corpo de GET /calibration (todo o histórico, não só a janela).',
            },
            appliedAutomatically: {
              type: 'boolean',
              const: true,
              description: 'O app aplica a calibração sozinho na próxima sincronização: nunca peça ao usuário para aplicar nada.',
            },
            text: { type: 'string', description: 'A calibração em uma frase.' },
          },
        },
        BriefingCompleteness: {
          type: 'object',
          required: ['tripsInPeriod', 'lastTripEndedAt', 'lastTripReceivedAt', 'minutesSinceLastTripReceived', 'mayBeMissingTrips', 'text'],
          properties: {
            tripsInPeriod: { type: 'integer', minimum: 0, description: 'Viagens que terminaram na janela.' },
            lastTripEndedAt: {
              type: ['string', 'null'],
              format: 'date-time',
              description: 'Fim da viagem mais recente que o servidor tem (de todo o histórico); null quando não há nenhuma.',
            },
            lastTripReceivedAt: {
              type: ['string', 'null'],
              format: 'date-time',
              description:
                'Quando chegou a viagem mais nova que o servidor recebeu (o firstReceivedAt dela): diz se o celular ' +
                'está falando com o servidor. Uma correção de viagem antiga não desloca este campo.',
            },
            minutesSinceLastTripReceived: { type: ['integer', 'null'], minimum: 0, description: 'Minutos desde esse último envio.' },
            mayBeMissingTrips: {
              type: 'boolean',
              description:
                'true quando ainda pode chegar leitura da janela: ela vai até agora (pode haver viagem em andamento) ou ' +
                'terminou há menos de 15 minutos sem nada chegando depois (sem rede, o app segura só os últimos ~10 minutos ' +
                'de leituras e reenvia quando a conexão volta). Peça ao usuário para conferir se o OBD Livre está aberto e ' +
                'alcançando o servidor e consulte de novo em alguns minutos. false depois disso: o que não chegou se perdeu. ' +
                'Nunca invente km.',
            },
            text: { type: 'string', description: 'O que fazer a respeito, em português.' },
          },
        },
        VehicleSettings: {
          type: 'object',
          required: ['version', 'vehicle', 'correctionUnit', 'reasons', 'basedOn', 'warnings'],
          properties: {
            version: {
              type: 'string',
              description:
                'Identificador destes valores. Muda só quando algum valor de vehicle muda; o app guarda a última ' +
                'versão aplicada e não faz nada enquanto ela for a mesma.',
              examples: ['3f2a9c1b7d44'],
            },
            vehicle: {
              type: 'object',
              required: ['fuel', 'ethanolShare', 'pricePerUnit', 'correction'],
              description: 'Os ajustes do app, deduzidos dos abastecimentos. null = os abastecimentos não dizem; o app não mexe nesse ajuste.',
              properties: {
                fuel: {
                  type: ['string', 'null'],
                  enum: [...FUEL_CODES, null],
                  description:
                    'O que há no tanque agora, pelos abastecimentos desde o último tanque cheio. "flex" aparece quando ' +
                    'o tanque tem gasolina e etanol misturados.',
                },
                ethanolShare: {
                  type: ['number', 'null'],
                  minimum: 0,
                  maximum: 1,
                  description: 'Só com fuel "flex": fração de etanol hidratado no tanque, por volume (a gasolina C já é E30).',
                },
                pricePerUnit: optionalAmount('Preço por litro (por m³ no GNV) do abastecimento mais recente que tem valor, em R$.', {
                  exclusiveMinimum: 0,
                }),
                correction: optionalAmount(
                  'Fator de calibração a usar, de GET /calibration; null quando ainda não há um ou quando ele está fora ' +
                    'da faixa que o app aceita (0,5 a 2).',
                  { exclusiveMinimum: 0 },
                ),
              },
            },
            correctionUnit: {
              type: ['string', 'null'],
              enum: [...FUEL_UNITS, null],
              description:
                'Unidade em que o fator foi calculado ("L" ou "m³"); null quando ainda não há cálculo. O app recusa um ' +
                'fator de outra unidade que a do combustível em uso.',
            },
            reasons: {
              type: 'object',
              required: ['fuel', 'ethanolShare', 'pricePerUnit', 'correction'],
              description: 'Por que cada valor é o que é (inclusive os null), em português. É o texto que o app mostra ao usuário.',
              properties: {
                fuel: { type: 'string' },
                ethanolShare: { type: 'string' },
                pricePerUnit: { type: 'string' },
                correction: { type: 'string' },
              },
            },
            basedOn: {
              type: 'object',
              required: ['lastFillupId', 'lastFillupDate', 'tankFromDate', 'fillupsInTank'],
              properties: {
                lastFillupId: { type: ['string', 'null'], description: 'id do abastecimento mais recente.' },
                lastFillupDate: { type: ['string', 'null'], format: 'date-time', description: 'Data e hora dele.' },
                tankFromDate: {
                  type: ['string', 'null'],
                  format: 'date-time',
                  description: 'Tanque cheio que começou o tanque atual: os abastecimentos desde aí dizem o que há no tanque.',
                },
                fillupsInTank: { type: 'integer', minimum: 0, description: 'Quantos abastecimentos entraram nessa conta.' },
              },
            },
            warnings: { type: 'array', items: { type: 'string' }, description: 'O que faltou para deduzir algum ajuste, em português.' },
          },
        },
      },
    },
  };
}
