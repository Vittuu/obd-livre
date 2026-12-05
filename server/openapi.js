/**
 * OBD Livre API — the contract: constants shared with the validators in api.js and the OpenAPI 3.1
 * document served at GET /api/v1/openapi.json (docs/API.md describes the same API in prose).
 *
 * Validation limits, enums and the document come from the same constants, so the published spec and
 * the handlers cannot drift apart; tests/server.test.js also checks that every route has exactly one
 * operation here (same path, method, operationId and authentication).
 */

/** Version reported by GET /health and in the OpenAPI document. */
export const API_VERSION = '1.1.0';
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
  const receivedAt = dateTime('Quando o servidor recebeu esta versão do registro (UTC).');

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
        '- **Autenticação:** cabeçalho `Authorization: Bearer <token>` em todas as rotas, exceto `GET /health` e `GET /openapi.json`.',
        '  O token fica no servidor: na variável `OBD_API_TOKEN` (no servidor Linux com Docker, em `/srv/secrets/obd-livre.env`)',
        '  ou em `server/data/config.json`, criado e mostrado no terminal na primeira execução.',
        '- **Formato:** JSON UTF-8, números com ponto decimal, corpo de no máximo 1 MB.',
        '- **Datas:** ISO 8601. As respostas vêm em UTC (sufixo `Z`). Data sem fuso (ou só a data) vale no fuso do servidor.',
        '- **Erros:** `{ "error": { "code": "...", "message": "..." } }` com status 400, 401, 404, 405, 413 ou 500;',
        '  em erros de validação, `error.field` indica o campo.',
        '- **Idempotência:** reenviar o mesmo `id` atualiza o registro, sem duplicar.',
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
          description: 'Uma viagem vai da conexão com o carro até desligar a ignição ou desconectar. Reenviar o mesmo id atualiza a viagem.',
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
        delete: {
          tags: ['viagens'],
          operationId: 'deleteTrip',
          summary: 'Apaga uma viagem',
          parameters: [parameter('Id')],
          responses: {
            200: jsonResponse('Viagem apagada.', schema('Deleted')),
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
            'Informe total ou pricePerLiter: o outro é calculado. Mande sempre um id seu (ex.: "extra-20261205-1820"): ' +
            'reenviar o mesmo id atualiza o abastecimento em vez de duplicar. Numa atualização, só os campos enviados ' +
            'mudam (null apaga um campo); corrigir só os litros mantém o total pago e recalcula o preço por litro.',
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
      '/calibration': {
        get: {
          tags: ['consumo'],
          operationId: 'getCalibration',
          summary: 'Fator de calibração sugerido para o app',
          description:
            'Litros reais ÷ litros estimados (sem a correção que estava em uso), média ponderada pelos km dos até 3 ' +
            'intervalos confiáveis mais recentes entre tanques cheios. Sem dados suficientes: suggestedCorrection null e reason.',
          responses: {
            200: jsonResponse('Fator sugerido, ou o motivo de ainda não haver um.', {
              oneOf: [schema('Calibration'), schema('CalibrationUnavailable')],
            }),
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
          required: [...Object.keys(tripRecordFields), 'receivedAt'],
          properties: { ...tripRecordFields, receivedAt },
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
      },
    },
  };
}
