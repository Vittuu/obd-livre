/**
 * OBD Livre API — pure calculations behind GET /summary and GET /calibration
 * (docs/API.md, "Como o consumo real é calculado").
 *
 * Full-tank fill-ups are the anchors. For two consecutive anchors A → B:
 * - real fuel      = liters of every fill-up after A, up to B inclusive (partial fill-ups count);
 * - km             = Σ distanceKm of the trips whose endedAt is in (A, B];
 * - estimated fuel = Σ fuelUsed of those trips.
 * Real km per unit = km ÷ real fuel, only for intervals with at least 20 km. Suggested correction =
 * real fuel ÷ Σ(fuelUsed / correction): the factor that would have made the app's uncorrected estimate
 * match the pump, km-weighted over the up to 3 most recent intervals. When both anchors have
 * odometerKm, coverage = km ÷ odometer distance: below 90 % some driving happened without the app
 * (warning), below 50 % the interval is discarded. Without those readings, the car's own counter
 * recorded by the app on each trip (odometer PID A6, else km since codes cleared PID 31) gives the
 * distance from the first to the last trip of the interval instead: it only sees driving without the
 * app between two trips, not before the first or after the last one.
 *
 * Amounts are in the fuel's unit: liters, or m³ for natural gas (GNV). Records in another unit than
 * the one being analysed (e.g. a gasoline fill-up of a GNV car) are left out of fuel figures, with a
 * warning. Inputs are records as stored by the API; malformed values count as missing, never throw.
 */

/** Period of GET /summary when `from` is not given. */
export const DEFAULT_PERIOD_DAYS = 30;
/** Intervals with fewer trip km than this are ignored. */
export const MIN_INTERVAL_KM = 20;
/** Coverage below this means driving without the app (warning). */
export const LOW_COVERAGE = 0.9;
/** Coverage below this discards the interval. */
export const MIN_COVERAGE = 0.5;
/** Coverage above this means the odometer readings are probably wrong (warning). */
export const HIGH_COVERAGE = 1.1;
/** The suggestion uses at most this many of the most recent intervals. */
export const MAX_CALIBRATION_INTERVALS = 3;
/** Correction range the app accepts (js/obd/fuel.js). */
export const CORRECTION_RANGE = Object.freeze({ min: 0.5, max: 2 });
/** One day in milliseconds. */
export const DAY_MS = 24 * 60 * 60 * 1000;

const UNIT_NAMES = Object.freeze({ L: 'litros', 'm³': 'm³ (GNV)' });

/**
 * Rounds half away from zero, tolerating binary noise (1.005 → 1.01).
 * @param {number} value
 * @param {number} decimals
 * @returns {number|null} null when `value` is not a finite number
 */
export function round(value, decimals) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** decimals;
  const scaled = Math.abs(value) * factor;
  const rounded = (Math.sign(value) * Math.round(scaled + scaled * 4 * Number.EPSILON)) / factor;
  return rounded === 0 ? 0 : rounded; // no -0
}

/**
 * Fuel unit of a trip ('m³' for natural gas, otherwise 'L').
 * @param {{ fuelUnit?: string }} trip
 * @returns {'L'|'m³'}
 */
export function tripUnit(trip) {
  return trip?.fuelUnit === 'm³' ? 'm³' : 'L';
}

/**
 * Fuel unit of a fill-up, from its fuel code.
 * @param {{ fuel?: string|null }} fillup
 * @returns {'L'|'m³'|null} null when the fuel was not informed (fits any unit)
 */
export function fillupUnit(fillup) {
  if (fillup?.fuel === 'gnv') return 'm³';
  return typeof fillup?.fuel === 'string' ? 'L' : null;
}

/**
 * @typedef {Object} Interval
 * @property {string} from            date of the full tank that opens the interval (A)
 * @property {string} to              date of the full tank that closes it (B)
 * @property {number} fromMs
 * @property {number} toMs
 * @property {number} tripCount
 * @property {number} distanceKm      Σ distanceKm of the trips with endedAt in (A, B]
 * @property {number} realFuel        Σ liters of the fill-ups after A up to B inclusive
 * @property {number} estimatedFuel   Σ fuelUsed of the trips
 * @property {number|null} total      R$ of those fill-ups; null when any of them has no total
 * @property {number|null} odometerKm B.odometerKm − A.odometerKm; without both readings, the km the
 *   car's own counter advanced from the first to the last trip (null when neither is known)
 * @property {'odometer'|'counter'|null} coverageSource where odometerKm came from
 * @property {number|null} coverageKm app km measured against odometerKm: distanceKm with the
 *   odometer; with the counter, only the trips inside the span the counter readings cover
 * @property {number|null} coverage   coverageKm ÷ odometerKm (null without a positive odometerKm)
 * @property {number|null} factor     realFuel ÷ Σ(fuelUsed / correction); null when a trip has no fuelUsed
 * @property {boolean} missingEstimate some trip has no fuelUsed
 * @property {'ok'|'short'|'low_coverage'} status 'short' = under 20 km; 'low_coverage' = coverage under 50 %
 */

/**
 * Splits the history into intervals between consecutive full-tank fill-ups of one fuel unit.
 * @param {object[]} trips stored trips
 * @param {object[]} fillups stored fill-ups
 * @param {'L'|'m³'} [unit='L'] fill-ups of another unit and trips of another unit are ignored
 * @returns {{ anchors: number, intervals: Interval[] }} anchors = number of full tanks; intervals in
 *   chronological order
 */
export function findIntervals(trips, fillups, unit = 'L') {
  const fills = fillups
    .map((fillup) => ({ fillup, time: timeOf(fillup?.date) }))
    .filter(({ fillup, time }) => time !== null && num(fillup.liters) > 0 && (fillupUnit(fillup) ?? unit) === unit)
    .sort((a, b) => a.time - b.time); // stable: same-time fill-ups keep their insertion order
  const timedTrips = trips
    .map((trip) => ({ trip, time: timeOf(trip?.endedAt) }))
    .filter(({ trip, time }) => time !== null && tripUnit(trip) === unit);

  const intervals = [];
  let anchors = 0;
  let previous = -1;
  fills.forEach(({ fillup }, index) => {
    if (fillup.fullTank === false) return;
    anchors++;
    if (previous >= 0) intervals.push(buildInterval(fills, previous, index, timedTrips));
    previous = index;
  });
  return { anchors, intervals };
}

/**
 * Body of GET /summary for the period [from, to).
 * @param {{ trips?: object[], fillups?: object[], from: number|string|Date, to: number|string|Date }} params
 * @returns {object} { period, unit, trips, fillups, real, calibration, warnings } (see docs/API.md)
 * @throws {RangeError} when the period is invalid (from ≥ to or not a date)
 */
export function computeSummary({ trips = [], fillups = [], from, to } = {}) {
  const fromMs = toMs(from);
  const toMsValue = toMs(to);
  if (fromMs === null || toMsValue === null || fromMs >= toMsValue) {
    throw new RangeError('computeSummary: período inválido (from precisa ser anterior a to).');
  }
  const inPeriod = (time) => time !== null && time >= fromMs && time < toMsValue;
  const periodTrips = trips.filter((trip) => inPeriod(timeOf(trip?.endedAt)));
  const periodFills = fillups.filter((fillup) => inPeriod(timeOf(fillup?.date)));
  const unit = pickUnit(periodTrips, periodFills);
  const unitTrips = periodTrips.filter((trip) => tripUnit(trip) === unit);
  const unitFills = periodFills.filter((fillup) => (fillupUnit(fillup) ?? unit) === unit);
  // Only fill-ups of the period: an interval counts when both of its full tanks are in the period.
  const { anchors, intervals } = findIntervals(periodTrips, periodFills, unit);

  const warnings = [];
  const otherTrips = periodTrips.length - unitTrips.length;
  const otherFills = periodFills.length - unitFills.length;
  if (otherTrips > 0 || otherFills > 0) {
    const parts = [];
    if (otherTrips > 0) parts.push(plural(otherTrips, 'viagem', 'viagens'));
    if (otherFills > 0) parts.push(plural(otherFills, 'abastecimento', 'abastecimentos'));
    warnings.push(
      `Há ${parts.join(' e ')} em ${UNIT_NAMES[unit === 'L' ? 'm³' : 'L']} no período: as quantidades de combustível, ` +
        `o consumo e o fator consideram só ${UNIT_NAMES[unit]}.`,
    );
  }
  warnings.push(...intervalWarnings(intervals));

  const real = realConsumption(intervals);
  if (real === null) warnings.push(realUnavailableReason(anchors));
  const unpriced = periodFills.filter((fillup) => num(fillup.total) === null).length;
  if (unpriced > 0) {
    warnings.push(
      `${unpriced === 1 ? '1 abastecimento' : `${unpriced} abastecimentos`} do período sem valor pago: ` +
        'o total gasto, o preço médio e o custo por km consideram só os abastecimentos com valor.',
    );
  }
  const suggestion = suggestCorrection(intervals);
  if (suggestion) warnings.push(...rangeWarnings(suggestion.suggestedCorrection));

  const estimated = unitTrips.filter((trip) => num(trip.fuelUsed) !== null);
  const estimatedFuel = sum(estimated, (trip) => num(trip.fuelUsed));
  const costs = periodTrips.map((trip) => num(trip.cost)).filter((value) => value !== null);
  const speeds = periodTrips.map((trip) => num(trip.maxSpeedKmh)).filter((value) => value !== null);
  const pricedFills = periodFills.filter((fillup) => num(fillup.total) !== null);
  const pricedUnitFills = unitFills.filter((fillup) => num(fillup.total) !== null);
  const pricedLiters = sum(pricedUnitFills, (fillup) => num(fillup.liters));

  return {
    period: { from: new Date(fromMs).toISOString(), to: new Date(toMsValue).toISOString() },
    unit,
    trips: {
      count: periodTrips.length,
      distanceKm: round(sum(periodTrips, (trip) => num(trip.distanceKm)), 2),
      durationH: round(sum(periodTrips, durationSeconds) / 3600, 2),
      estimatedFuel: round(estimatedFuel, 2),
      estimatedKmPerUnit: estimatedFuel > 0 ? round(sum(estimated, (trip) => num(trip.distanceKm)) / estimatedFuel, 2) : null,
      estimatedCost: periodTrips.length === 0 ? 0 : costs.length > 0 ? round(sum(costs, (value) => value), 2) : null,
      idleFuel: round(sum(unitTrips, (trip) => num(trip.idleFuelUsed)), 2),
      maxSpeedKmh: speeds.length > 0 ? round(speeds.reduce((a, b) => Math.max(a, b)), 1) : null,
    },
    fillups: {
      count: periodFills.length,
      liters: round(sum(unitFills, (fillup) => num(fillup.liters)), 2),
      total: periodFills.length === 0 ? 0 : pricedFills.length > 0 ? round(sum(pricedFills, (fillup) => num(fillup.total)), 2) : null,
      avgPricePerLiter: pricedLiters > 0 ? round(sum(pricedUnitFills, (fillup) => num(fillup.total)) / pricedLiters, 3) : null,
    },
    real,
    calibration: suggestion
      ? { suggestedCorrection: suggestion.suggestedCorrection, basedOnIntervals: suggestion.basedOnIntervals, coverage: suggestion.coverage }
      : null,
    warnings,
  };
}

/**
 * Body of GET /calibration, from the whole history.
 * @param {{ trips?: object[], fillups?: object[] }} params
 * @returns {{ suggestedCorrection: number, currentCorrection: number, basedOnIntervals: number,
 *   coverage: number|null, lastInterval: { from: string, to: string, distanceKm: number, realFuel: number,
 *   estimatedFuel: number }, unit: 'L'|'m³', warnings: string[] }
 *   | { suggestedCorrection: null, reason: string }}
 */
export function computeCalibration({ trips = [], fillups = [] } = {}) {
  const unit = pickUnit(trips, fillups);
  const { anchors, intervals } = findIntervals(trips, fillups, unit);
  const suggestion = suggestCorrection(intervals);
  if (!suggestion) return { suggestedCorrection: null, reason: calibrationUnavailableReason(anchors, intervals, fillups) };

  const last = suggestion.used.at(-1);
  const latestTrip = latest(trips, 'endedAt');
  return {
    suggestedCorrection: suggestion.suggestedCorrection,
    currentCorrection: round(latestTrip ? correctionOf(latestTrip) : 1, 3),
    basedOnIntervals: suggestion.basedOnIntervals,
    coverage: suggestion.coverage,
    lastInterval: {
      from: last.from,
      to: last.to,
      distanceKm: round(last.distanceKm, 2),
      realFuel: round(last.realFuel, 2),
      estimatedFuel: round(last.estimatedFuel, 2),
    },
    unit,
    warnings: [...intervalWarnings(suggestion.used), ...rangeWarnings(suggestion.suggestedCorrection)],
  };
}

/**
 * How far the car's own counter advanced over an interval's trips, and the km the app recorded in
 * that same span: the odometer (PID A6) when the car reports it, else the "km since fault codes were
 * cleared" counter (PID 31). Trips before the first reading or after the last one are left out of
 * both figures. null when there are not two readings, or when the counter went backwards (fault codes
 * cleared in between).
 * @param {object[]} trips
 * @returns {{ km: number, appKm: number }|null}
 */
function carCounterSpan(trips) {
  const sorted = trips
    .map((trip) => ({ trip, time: timeOf(trip.startedAt) ?? timeOf(trip.endedAt) ?? 0 }))
    .sort((a, b) => a.time - b.time)
    .map(({ trip }) => trip);
  for (const [startKey, endKey] of [
    ['odometerStartKm', 'odometerEndKm'],
    ['carDistanceStartKm', 'carDistanceEndKm'],
  ]) {
    // Readings in driving order. `at` is a boundary between trips: a start reading comes before its
    // trip's km (boundary i), an end reading after them (boundary i + 1).
    const readings = [];
    sorted.forEach((trip, index) => {
      const start = num(trip[startKey]);
      const end = num(trip[endKey]);
      if (start !== null) readings.push({ value: start, at: index });
      if (end !== null) readings.push({ value: end, at: index + 1 });
    });
    if (readings.length < 2) continue;
    if (readings.some((reading, i) => i > 0 && reading.value < readings[i - 1].value)) continue;
    const first = readings[0];
    const last = readings[readings.length - 1];
    const km = last.value - first.value;
    if (km <= 0) continue;
    return { km, appKm: sum(sorted.slice(first.at, last.at), (trip) => num(trip.distanceKm)) };
  }
  return null;
}

function buildInterval(fills, startIndex, endIndex, timedTrips) {
  const start = fills[startIndex];
  const end = fills[endIndex];
  const paid = fills.slice(startIndex + 1, endIndex + 1).map(({ fillup }) => fillup);
  const trips = timedTrips.filter(({ time }) => time > start.time && time <= end.time).map(({ trip }) => trip);

  const distanceKm = sum(trips, (trip) => num(trip.distanceKm));
  const realFuel = sum(paid, (fillup) => num(fillup.liters));
  const missingEstimate = trips.some((trip) => num(trip.fuelUsed) === null);
  const baseFuel = sum(trips, (trip) => (num(trip.fuelUsed) ?? 0) / correctionOf(trip));
  const odometerStart = num(start.fillup.odometerKm);
  const odometerEnd = num(end.fillup.odometerKm);
  const odometerKm = odometerStart !== null && odometerEnd !== null ? odometerEnd - odometerStart : null;
  // Without dashboard odometer readings on the fill-ups, the car's own counter (recorded by the app
  // at the start and end of each trip) still shows driving done while the app was not connected.
  const counter = odometerKm === null ? carCounterSpan(trips) : null;
  const referenceKm = odometerKm !== null ? odometerKm : (counter?.km ?? null);
  const coverageKm = odometerKm !== null ? distanceKm : (counter?.appKm ?? null);
  const coverage = referenceKm !== null && referenceKm > 0 ? coverageKm / referenceKm : null;

  let status = 'ok';
  if (distanceKm < MIN_INTERVAL_KM) status = 'short';
  else if (coverage !== null && coverage < MIN_COVERAGE) status = 'low_coverage';

  return {
    from: start.fillup.date,
    to: end.fillup.date,
    fromMs: start.time,
    toMs: end.time,
    tripCount: trips.length,
    distanceKm,
    realFuel,
    estimatedFuel: sum(trips, (trip) => num(trip.fuelUsed)),
    total: paid.every((fillup) => num(fillup.total) !== null) ? sum(paid, (fillup) => num(fillup.total)) : null,
    odometerKm: referenceKm,
    coverageSource: odometerKm !== null ? 'odometer' : counter ? 'counter' : null,
    coverageKm,
    coverage,
    factor: !missingEstimate && baseFuel > 0 ? realFuel / baseFuel : null,
    missingEstimate,
    status,
  };
}

/** Real consumption over the valid intervals (null when there is none). */
function realConsumption(intervals) {
  const valid = intervals.filter((interval) => interval.status === 'ok');
  if (valid.length === 0) return null;
  const priced = valid.filter((interval) => interval.total !== null);
  const pricedKm = sum(priced, (interval) => interval.distanceKm);
  return {
    kmPerUnit: round(sum(valid, (interval) => interval.distanceKm) / sum(valid, (interval) => interval.realFuel), 2),
    costPerKm: pricedKm > 0 ? round(sum(priced, (interval) => interval.total) / pricedKm, 3) : null,
    intervals: valid.length,
  };
}

/** km-weighted factor of the up to 3 most recent usable intervals (null when there is none). */
function suggestCorrection(intervals) {
  const used = intervals
    .filter((interval) => interval.status === 'ok' && interval.factor !== null)
    .slice(-MAX_CALIBRATION_INTERVALS);
  if (used.length === 0) return null;
  const km = sum(used, (interval) => interval.distanceKm);
  const measured = used.filter((interval) => interval.coverage !== null);
  return {
    suggestedCorrection: round(sum(used, (interval) => interval.distanceKm * interval.factor) / km, 3),
    basedOnIntervals: used.length,
    coverage:
      measured.length > 0
        ? round(sum(measured, (interval) => interval.coverageKm) / sum(measured, (interval) => interval.odometerKm), 2)
        : null,
    used,
  };
}

/** How the warnings name what an interval's coverage was measured against. */
function referenceName(source) {
  return source === 'counter' ? 'contados pelo próprio carro' : 'do hodômetro';
}

function intervalWarnings(intervals) {
  const warnings = [];
  for (const interval of intervals) {
    const span = `de ${formatDate(interval.fromMs)} a ${formatDate(interval.toMs)}`;
    const reference = referenceName(interval.coverageSource);
    if (interval.status === 'short') {
      warnings.push(
        interval.tripCount > 0
          ? `O intervalo entre tanques cheios ${span} teve só ${formatNumber(interval.distanceKm, 1)} km de viagens ` +
              `registradas pelo app (mínimo de ${MIN_INTERVAL_KM} km) e ficou fora do cálculo.`
          : `O intervalo entre tanques cheios ${span} não teve viagens registradas pelo app e ficou fora do cálculo.`,
      );
    } else if (interval.status === 'low_coverage') {
      warnings.push(
        `O intervalo entre tanques cheios ${span} ficou fora do cálculo: o app registrou só ${percent(interval.coverage)} ` +
          `dos km ${reference} (mínimo de ${percent(MIN_COVERAGE)}).`,
      );
    } else {
      if (interval.coverage !== null && interval.coverage < LOW_COVERAGE) {
        warnings.push(
          `No intervalo ${span}, o app registrou ${percent(interval.coverage)} dos km ${reference}: houve trajetos sem o app ` +
            'conectado. O consumo real calculado fica pior que o verdadeiro, e o fator sugerido, maior que o necessário.',
        );
      }
      if (interval.coverage !== null && interval.coverage > HIGH_COVERAGE) {
        warnings.push(
          interval.coverageSource === 'counter'
            ? `No intervalo ${span}, os km registrados pelo app superam em ${percent(interval.coverage - 1)} os contados ` +
                'pelo próprio carro: a distância medida pelo app pode estar acima da real.'
            : `No intervalo ${span}, os km registrados pelo app superam em ${percent(interval.coverage - 1)} os do hodômetro: ` +
                'confira as leituras do hodômetro nos abastecimentos.',
        );
      }
      if (interval.missingEstimate) {
        warnings.push(`No intervalo ${span}, há viagens sem consumo estimado (fuelUsed): ele não entra no fator sugerido.`);
      }
    }
    if (interval.coverageSource === 'odometer' && interval.odometerKm <= 0) {
      warnings.push(
        `O hodômetro do abastecimento de ${formatDate(interval.toMs)} não é maior que o do tanque cheio anterior: ` +
          'a cobertura desse intervalo não foi calculada.',
      );
    }
  }
  return warnings;
}

function rangeWarnings(correction) {
  if (correction >= CORRECTION_RANGE.min && correction <= CORRECTION_RANGE.max) return [];
  return [
    `O fator sugerido (${formatNumber(correction, 3)}) está fora da faixa que o app aceita ` +
      `(${formatNumber(CORRECTION_RANGE.min, 1)} a ${CORRECTION_RANGE.max}): confira se faltam viagens ou abastecimentos.`,
  ];
}

function realUnavailableReason(anchors) {
  if (anchors === 0) {
    return 'Não há abastecimentos com tanque cheio no período. O consumo real precisa de dois abastecimentos completando o tanque (até a bomba desarmar).';
  }
  if (anchors === 1) {
    return 'Só há um abastecimento com tanque cheio no período. O consumo real aparece a partir do próximo tanque cheio.';
  }
  return 'Nenhum intervalo entre tanques cheios do período serve para calcular o consumo real.';
}

function calibrationUnavailableReason(anchors, intervals, fillups) {
  if (anchors === 0) {
    return fillups.length === 0
      ? 'Ainda não há abastecimentos registrados. Registre dois abastecimentos com tanque cheio (até a bomba desarmar) para calcular o fator.'
      : 'Nenhum abastecimento foi registrado como tanque cheio (fullTank). O fator precisa de dois abastecimentos completando o tanque.';
  }
  if (anchors === 1) return 'Só há um abastecimento com tanque cheio. O fator aparece depois do próximo tanque cheio.';

  const short = intervals.filter((interval) => interval.status === 'short').length;
  const lowIntervals = intervals.filter((interval) => interval.status === 'low_coverage');
  const low = lowIntervals.length;
  const noEstimate = intervals.length - short - low;
  const sources = new Set(lowIntervals.map((interval) => interval.coverageSource));
  const lowReference = sources.size === 1 ? referenceName([...sources][0]) : 'rodados';
  if (intervals.length === 1) {
    const why =
      short > 0
        ? `tem menos de ${MIN_INTERVAL_KM} km de viagens registradas pelo app`
        : low > 0
          ? `o app registrou menos de ${percent(MIN_COVERAGE)} dos km ${lowReference}`
          : 'há viagens sem consumo estimado pelo app';
    return `O intervalo entre os dois tanques cheios não serve para calibrar: ${why}.`;
  }
  const parts = [];
  if (short > 0) parts.push(`${short} com menos de ${MIN_INTERVAL_KM} km de viagens registradas pelo app`);
  if (low > 0) parts.push(`${low} com menos de ${percent(MIN_COVERAGE)} dos km ${lowReference} registrados pelo app`);
  if (noEstimate > 0) parts.push(`${noEstimate} com viagens sem consumo estimado pelo app`);
  return `Nenhum dos ${intervals.length} intervalos entre tanques cheios serve para calibrar: ${parts.join('; ')}.`;
}

/** Unit of the analysis: the most recent trip's, else the most recent fill-up's with a known fuel, else liters. */
function pickUnit(trips, fillups) {
  const lastTrip = latest(trips, 'endedAt');
  if (lastTrip) return tripUnit(lastTrip);
  const lastFill = latest(
    fillups.filter((fillup) => fillupUnit(fillup) !== null),
    'date',
  );
  return lastFill ? fillupUnit(lastFill) : 'L';
}

function latest(records, field) {
  let best = null;
  let bestTime = -Infinity;
  for (const record of records) {
    const time = timeOf(record?.[field]);
    if (time !== null && time >= bestTime) {
      best = record;
      bestTime = time;
    }
  }
  return best;
}

function correctionOf(trip) {
  const correction = num(trip.correction);
  return correction !== null && correction > 0 ? correction : 1;
}

function durationSeconds(trip) {
  const seconds = num(trip.durationS);
  if (seconds !== null) return seconds;
  const start = timeOf(trip.startedAt);
  const end = timeOf(trip.endedAt);
  return start !== null && end !== null && end > start ? (end - start) / 1000 : 0;
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function timeOf(value) {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function toMs(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return timeOf(value);
}

function sum(items, pick) {
  let total = 0;
  for (const item of items) total += pick(item) ?? 0;
  return total;
}

function plural(count, singular, pluralForm) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function formatNumber(value, decimals) {
  return String(round(value, decimals)).replace('.', ',');
}

function percent(ratio) {
  return `${Math.round(ratio * 100)}%`;
}

/** dd/mm/aaaa in the server's time zone. */
function formatDate(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}
