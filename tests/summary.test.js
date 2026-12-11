// Tests for server/summary.js: real consumption between full tanks, cost per km, coverage and the
// suggested correction (docs/API.md, "Como o consumo real é calculado"). Expected values are computed
// by hand in the comments.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSummary,
  computeCalibration,
  computeBriefing,
  computeVehicleSettings,
  findIntervals,
  FUEL_ETHANOL_SHARE,
  round,
  tripUnit,
  fillupUnit,
  MIN_INTERVAL_KM,
  MIN_COVERAGE,
  LOW_COVERAGE,
  MAX_CALIBRATION_INTERVALS,
  MAX_LISTED_INTERVALS,
  DEFAULT_PERIOD_DAYS,
  LIVE_ARRIVAL_MS,
} from '../server/summary.js';
import { FUEL_CONSTANTS, blendGasEthanol, fuelFromEthanolPercent } from '../js/obd/fuel.js';

// The ready-made sentences carry dates in the server's time zone, so the expected strings only
// hold if the test declares the same zone the server runs in (TZ in docker-compose.yml, which
// defaults to America/Sao_Paulo); without it the suite passes in Brazil and fails in UTC. It sits
// after the imports because that is where it runs: in a module the imports are evaluated first.
process.env.TZ = 'America/Sao_Paulo';

let sequence = 0;

/** A trip as stored by the API, ending at `endedAt` and lasting 30 minutes. */
function trip(endedAt, distanceKm, fuelUsed, extra = {}) {
  const end = Date.parse(endedAt);
  return {
    id: `t${++sequence}`,
    startedAt: new Date(end - 30 * 60_000).toISOString(),
    endedAt: new Date(end).toISOString(),
    distanceKm,
    fuelUsed,
    fuelUnit: 'L',
    idleFuelUsed: null,
    durationS: 1800,
    maxSpeedKmh: null,
    avgKmPerUnit: null,
    cost: null,
    fuel: 'flex',
    ethanolShare: 0.5,
    method: 'map',
    correction: 1,
    vehicle: null,
    appVersion: '0.2.5',
    firstReceivedAt: new Date(end).toISOString(),
    receivedAt: new Date(end).toISOString(),
    ...extra,
  };
}

/** A fill-up as stored by the API (full tank unless told otherwise). */
function fill(date, liters, extra = {}) {
  const iso = new Date(Date.parse(date)).toISOString();
  return {
    id: `f${++sequence}`,
    date: iso,
    liters,
    total: null,
    pricePerLiter: null,
    fuel: null,
    fullTank: true,
    odometerKm: null,
    station: null,
    note: null,
    receivedAt: iso,
    ...extra,
  };
}

/** Noon (UTC) of a day in November 2026, so local dates in warnings never shift. */
const nov = (day, hour = 12) => `2026-11-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const NOVEMBER = { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' };

// Two full tanks (Nov 1 and Nov 8) with a partial fill-up in between:
//   real fuel  = 15 (partial) + 25 (closing full tank) = 40 L
//   km         = 120 + 130 + 150 = 400       → real 400 / 40 = 10 km/L
//   estimated  = 10.5 + 11.5 + 13 = 35 L     → factor 40 / 35 = 1.142857… → 1.143
//   paid       = 93 + 157 = R$ 250           → R$ 250 / 400 km = 0.625 R$/km
//   odometer   = 10400 − 10000 = 400 km      → coverage 400 / 400 = 1
function scenarioTwoFullTanks() {
  return {
    fillups: [
      fill(nov(1), 35, { total: 210, odometerKm: 10000 }),
      fill(nov(5), 15, { total: 93, fullTank: false }),
      fill(nov(8), 25, { total: 157, odometerKm: 10400 }),
    ],
    trips: [
      trip(nov(2), 120, 10.5, { maxSpeedKmh: 96, idleFuelUsed: 0.2, cost: 66.15 }),
      trip(nov(4), 130, 11.5, { maxSpeedKmh: 118, idleFuelUsed: 0.3, cost: 72.45 }),
      trip(nov(7), 150, 13, { maxSpeedKmh: 104, idleFuelUsed: 0.1, cost: 81.9 }),
    ],
  };
}

test('two full tanks with a partial fill-up in between: real consumption, cost per km and correction', () => {
  const { trips, fillups } = scenarioTwoFullTanks();
  const summary = computeSummary({ trips, fillups, from: '2026-11-01T00:00:00Z', to: '2026-11-10T00:00:00Z' });
  assert.deepEqual(summary, {
    period: { from: '2026-11-01T00:00:00.000Z', to: '2026-11-10T00:00:00.000Z' },
    unit: 'L',
    trips: {
      count: 3,
      distanceKm: 400,
      carKm: null, // these trips carry no counter readings
      kmWithoutApp: null,
      kmWithoutAppBefore: null,
      kmWithoutAppAfter: null,
      durationH: 1.5, // 3 × 1800 s
      estimatedFuel: 35,
      estimatedKmPerUnit: 11.43, // 400 / 35
      estimatedCost: 220.5, // 66.15 + 72.45 + 81.9
      idleFuel: 0.6,
      maxSpeedKmh: 118,
    },
    fillups: { count: 3, liters: 75, total: 460, avgPricePerLiter: 6.133 }, // 460 / 75
    real: { kmPerUnit: 10, costPerKm: 0.625, intervals: 1 },
    calibration: { suggestedCorrection: 1.143, basedOnIntervals: 1, coverage: 1 },
    intervals: [
      {
        from: nov(1),
        to: nov(8),
        status: 'ok',
        trips: 3,
        km: 400, // odometer 10400 − 10000
        appKm: 400,
        kmWithoutApp: 0,
        fuel: 40,
        estimatedFuel: 35,
        kmPerUnit: 10,
        total: 250,
        costPerKm: 0.625,
        coverage: 1,
        reference: 'odometer',
      },
    ],
    intervalsTotal: 1,
    warnings: [],
  });

  assert.deepEqual(computeCalibration({ trips, fillups }), {
    suggestedCorrection: 1.143,
    currentCorrection: 1,
    basedOnIntervals: 1,
    coverage: 1,
    lastInterval: { from: nov(1), to: nov(8), distanceKm: 400, realFuel: 40, estimatedFuel: 35 },
    unit: 'L',
    warnings: [],
  });

  const { anchors, intervals } = findIntervals(trips, fillups);
  assert.equal(anchors, 2);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].status, 'ok');
  assert.equal(intervals[0].tripCount, 3);
  assert.equal(intervals[0].total, 250);
  assert.equal(intervals[0].odometerKm, 400);
});

test('trips count in (A, B] by endedAt, and the period needs both full tanks inside it', () => {
  // Without odometer readings, so the km of the consumption are the trips' own.
  const fillups = scenarioTwoFullTanks().fillups.map((fillup) => ({ ...fillup, odometerKm: null }));
  const trips = [
    trip(nov(1), 70, 6), // ends exactly at A: belongs to the interval before A
    trip(nov(2), 120, 10.5),
    trip(nov(4), 130, 11.5),
    trip(nov(7), 150, 13),
    trip(nov(8), 40, 4), // ends exactly at B: included
    trip('2026-11-08T12:00:00.001Z', 90, 8), // 1 ms after B: next interval
    trip(nov(20), 300, 25), // outside everything
  ];
  // km = 120 + 130 + 150 + 40 = 440; estimated = 39 L; real 440 / 40 = 11 km/L; factor 40 / 39 = 1.0256 → 1.026
  const [interval] = findIntervals(trips, fillups).intervals;
  assert.equal(interval.tripCount, 4);
  assert.equal(interval.distanceKm, 440);
  assert.equal(interval.estimatedFuel, 39);

  const summary = computeSummary({ trips, fillups, from: '2026-11-01T00:00:00Z', to: '2026-11-10T00:00:00Z' });
  assert.deepEqual(summary.real, { kmPerUnit: 11, costPerKm: 0.568, intervals: 1 }); // 250 / 440 = 0.5682
  assert.equal(summary.calibration.suggestedCorrection, 1.026);
  assert.equal(summary.trips.count, 6, 'the Nov 20 trip is outside the period');
  assert.equal(summary.trips.distanceKm, 600);

  const calibration = computeCalibration({ trips, fillups });
  assert.equal(calibration.suggestedCorrection, 1.026);
  assert.equal(calibration.lastInterval.distanceKm, 440);

  // From Nov 2 on, the full tank of Nov 1 is outside the period: only one full tank remains.
  const later = computeSummary({ trips, fillups, from: '2026-11-02T00:00:00Z', to: '2026-11-30T00:00:00Z' });
  assert.equal(later.real, null);
  assert.equal(later.calibration, null);
  assert.ok(later.warnings.some((w) => w.startsWith('Só há um abastecimento com tanque cheio no período')), later.warnings.join('\n'));
  assert.equal(later.fillups.count, 2);
});

test(`intervals with less than ${MIN_INTERVAL_KM} km of trips are ignored, with a warning`, () => {
  const fillups = [fill(nov(1), 30), fill(nov(3), 2), fill(nov(9), 30)];
  const trips = [
    trip(nov(2), 8, 0.8),
    trip(nov(2, 18), 7.5, 0.7), // Nov 1 → Nov 3: 15.5 km only
    trip(nov(5), 150, 12),
    trip(nov(8), 150, 13), // Nov 3 → Nov 9: 300 km, 30 L real, 25 L estimated
  ];
  const summary = computeSummary({ trips, fillups, ...NOVEMBER });
  assert.deepEqual(summary.real, { kmPerUnit: 10, costPerKm: null, intervals: 1 });
  assert.deepEqual(summary.calibration, { suggestedCorrection: 1.2, basedOnIntervals: 1, coverage: null });
  assert.ok(
    summary.warnings.some((w) => w.includes('15,5 km') && w.includes(`mínimo de ${MIN_INTERVAL_KM} km`) && w.includes('ficou fora do cálculo')),
    summary.warnings.join('\n'),
  );

  // Only the short interval: nothing to report, and the reason says so.
  const shortOnly = { trips: trips.slice(0, 2), fillups: fillups.slice(0, 2) };
  const empty = computeSummary({ ...shortOnly, ...NOVEMBER });
  assert.equal(empty.real, null);
  assert.equal(empty.calibration, null);
  assert.ok(empty.warnings.includes('Nenhum intervalo entre tanques cheios do período serve para calcular o consumo real.'));
  assert.deepEqual(computeCalibration(shortOnly), {
    suggestedCorrection: null,
    reason: `O intervalo entre os dois tanques cheios não serve para calibrar: tem menos de ${MIN_INTERVAL_KM} km de viagens registradas pelo app.`,
  });

  // An interval without any trip gets its own message.
  const noTrips = computeSummary({ trips: [], fillups: fillups.slice(0, 2), ...NOVEMBER });
  assert.ok(noTrips.warnings.some((w) => w.includes('não teve viagens registradas pelo app')), noTrips.warnings.join('\n'));
});

test(`km driven without the app by the odometer: the consumption uses the odometer km, the factor discounts them, under ${MIN_COVERAGE * 100}% the interval is discarded`, () => {
  const fillups = [
    fill(nov(1), 30, { odometerKm: 20000 }),
    fill(nov(8), 40, { odometerKm: 20400 }), // 340 km of trips over 400 km of odometer: 85 %, 60 km without the app
    fill(nov(15), 80, { odometerKm: 21400 }), // 400 km of trips over 1000 km of odometer: 40 %
  ];
  const trips = [trip(nov(3), 200, 17), trip(nov(6), 140, 13), trip(nov(10), 250, 21), trip(nov(13), 150, 14)];
  const summary = computeSummary({ trips, fillups, ...NOVEMBER });
  // Only Nov 1 → Nov 8 counts. The car drove 400 km on 40 L: 10 km/L. The app estimated 30 L for the
  // 340 km it saw, which took about 40 × 340/400 = 34 L of the pump: factor 34 / 30 = 1.133.
  assert.deepEqual(summary.real, { kmPerUnit: 10, costPerKm: null, intervals: 1 });
  assert.deepEqual(summary.calibration, { suggestedCorrection: 1.133, basedOnIntervals: 1, coverage: 0.85 });
  assert.deepEqual(
    summary.intervals.map(({ status, km, appKm, kmWithoutApp, kmPerUnit, coverage, reference }) => ({ status, km, appKm, kmWithoutApp, kmPerUnit, coverage, reference })),
    [
      { status: 'ok', km: 400, appKm: 340, kmWithoutApp: 60, kmPerUnit: 10, coverage: 0.85, reference: 'odometer' },
      { status: 'low_coverage', km: 1000, appKm: 400, kmWithoutApp: 600, kmPerUnit: null, coverage: 0.4, reference: 'odometer' },
    ],
  );
  const low = summary.warnings.find((w) => w.includes('85%'));
  assert.ok(low, summary.warnings.join('\n'));
  assert.match(low, /cerca de 60 km sem o app \(pelo hodômetro; o app registrou 85% dos km do hodômetro\)/);
  assert.match(low, /O consumo real já usa os km do carro, e o fator sugerido desconta esses trechos, mas fica menos confiável\./);
  const discarded = summary.warnings.find((w) => w.includes('40%'));
  assert.ok(discarded, summary.warnings.join('\n'));
  assert.match(discarded, /ficou fora do cálculo/);
  assert.match(discarded, /mínimo de 50%/);

  const calibration = computeCalibration({ trips, fillups });
  assert.equal(calibration.suggestedCorrection, 1.133);
  assert.equal(calibration.coverage, 0.85);
  assert.deepEqual(
    calibration.warnings.map((w) => w.includes('85%')),
    [true],
    'only the interval that was used is commented',
  );

  // A single interval below 50 %: no suggestion.
  const lowOnly = { trips: trips.slice(0, 2), fillups: [fill(nov(1), 30, { odometerKm: 20000 }), fill(nov(8), 40, { odometerKm: 21000 })] };
  assert.deepEqual(computeCalibration(lowOnly), {
    suggestedCorrection: null,
    reason: 'O intervalo entre os dois tanques cheios não serve para calibrar: o app registrou menos de 50% dos km do hodômetro.',
  });

  // Odometer readings that make no sense are reported and not used: the app's km are.
  const backwards = computeSummary({
    trips: trips.slice(0, 2),
    fillups: [fill(nov(1), 30, { odometerKm: 20500 }), fill(nov(8), 40, { odometerKm: 20400 })],
    ...NOVEMBER,
  });
  assert.equal(backwards.calibration.coverage, null);
  assert.deepEqual(backwards.real, { kmPerUnit: 8.5, costPerKm: null, intervals: 1 }); // 340 km / 40 L
  assert.ok(backwards.warnings.some((w) => w.includes('não é maior que o do tanque cheio anterior')), backwards.warnings.join('\n'));
  // Fewer odometer km than the app recorded (340 / 300 = 113 %): a typo, so the odometer is ignored.
  const tooHigh = computeSummary({
    trips: trips.slice(0, 2),
    fillups: [fill(nov(1), 30, { odometerKm: 20000 }), fill(nov(8), 40, { odometerKm: 20300 })],
    ...NOVEMBER,
  });
  assert.equal(tooHigh.calibration.coverage, null);
  assert.deepEqual(tooHigh.real, { kmPerUnit: 8.5, costPerKm: null, intervals: 1 });
  assert.ok(
    tooHigh.warnings.some((w) => w.includes('(300 km) é menor que os 340 km registrados pelo app: confira as leituras')),
    tooHigh.warnings.join('\n'),
  );
  // With the car's counter on the trips, the typo falls back to the counter.
  const counted = [
    { ...trips[0], carDistanceStartKm: 7000, carDistanceEndKm: 7200 },
    { ...trips[1], carDistanceStartKm: 7200, carDistanceEndKm: 7340 },
  ];
  const fallback = computeSummary({
    trips: counted,
    fillups: [fill(nov(1), 30, { odometerKm: 20000 }), fill(nov(8), 40, { odometerKm: 20300 })],
    ...NOVEMBER,
  });
  assert.equal(fallback.calibration.coverage, 1); // 340 / 340
  assert.ok(fallback.warnings.some((w) => w.endsWith('O cálculo usou o contador do próprio carro.')), fallback.warnings.join('\n'));
});

test('without odometer readings on the fill-ups, the car counter the app records on each trip measures the coverage', () => {
  const fillups = [fill(nov(1), 30), fill(nov(8), 40)];
  // PID 31 counter: 5000 → 5100 on the first trip, 5200 → 5350 on the second, so 100 km were driven
  // without the app in between. The third trip has no reading and comes after the last one: it is
  // left out of the counter span. Coverage = (100 + 150) / (5350 − 5000) = 250 / 350 = 71 %.
  const trips = [
    trip(nov(2), 100, 8, { carDistanceStartKm: 5000, carDistanceEndKm: 5100 }),
    trip(nov(4), 150, 12, { carDistanceStartKm: 5200, carDistanceEndKm: 5350 }),
    trip(nov(6), 50, 4),
  ];
  const summary = computeSummary({ trips, fillups, ...NOVEMBER });
  // The car drove 350 km in the span plus the 50 km trip after it: 400 km / 40 L = 10 km/L. The app
  // estimated 24 L for its 300 km, which took about 40 × 300/400 = 30 L: factor 30 / 24 = 1.25.
  assert.deepEqual(summary.real, { kmPerUnit: 10, costPerKm: null, intervals: 1 });
  assert.deepEqual(summary.calibration, { suggestedCorrection: 1.25, basedOnIntervals: 1, coverage: 0.71 });
  const low = summary.warnings.find((w) => w.includes('71%'));
  assert.ok(low, summary.warnings.join('\n'));
  assert.match(low, /cerca de 100 km sem o app \(pelo contador do próprio carro; o app registrou 71% dos km contados pelo próprio carro\)/);
  const [interval] = findIntervals(trips, fillups).intervals;
  assert.equal(interval.coverageSource, 'counter');
  assert.equal(interval.odometerKm, 350);
  assert.equal(interval.coverageKm, 250);
  assert.equal(interval.km, 400);
  assert.equal(interval.missingKm, 100);
  // The same counter, over the trips of the period, gives the km of a route.
  assert.equal(summary.trips.carKm, 400);
  assert.equal(summary.trips.kmWithoutApp, 100);
  assert.ok(summary.warnings.some((w) => w.startsWith('Entre as viagens do período, o carro rodou cerca de 100 km sem o app')), summary.warnings.join('\n'));

  // The odometer (PID A6) is preferred to the PID 31 counter when the car reports it.
  const withOdometer = [
    { ...trips[0], odometerStartKm: 42000, odometerEndKm: 42100 },
    { ...trips[1], odometerStartKm: 42100, odometerEndKm: 42250 },
    trips[2],
  ];
  assert.equal(computeSummary({ trips: withOdometer, fillups, ...NOVEMBER }).calibration.coverage, 1); // 250 / 250

  // Odometer readings on the fill-ups win over the car counter.
  const dashboard = [fill(nov(1), 30, { odometerKm: 20000 }), fill(nov(8), 40, { odometerKm: 20300 })];
  assert.equal(computeSummary({ trips, fillups: dashboard, ...NOVEMBER }).calibration.coverage, 1); // 300 / 300
  assert.equal(findIntervals(trips, dashboard).intervals[0].coverageSource, 'odometer');

  // A counter that went backwards (fault codes cleared) is not used.
  const cleared = [trips[0], { ...trips[1], carDistanceStartKm: 3, carDistanceEndKm: 153 }, trips[2]];
  const clearedSummary = computeSummary({ trips: cleared, fillups, ...NOVEMBER });
  assert.equal(clearedSummary.calibration.coverage, null);
  assert.equal(findIntervals(cleared, fillups).intervals[0].coverageSource, null);
  assert.ok(!clearedSummary.warnings.some((w) => w.includes('contados pelo próprio carro')), clearedSummary.warnings.join('\n'));

  // More km in the app than in the counter: the warning does not blame the fill-up odometers.
  const high = computeSummary({
    trips: [trip(nov(2), 100, 8, { carDistanceStartKm: 5000, carDistanceEndKm: 5080 })], // 100 / 80 = 125 %
    fillups,
    ...NOVEMBER,
  });
  const highWarning = high.warnings.find((w) => w.includes('superam em 25%'));
  assert.ok(highWarning, high.warnings.join('\n'));
  assert.match(highWarning, /contados pelo próprio carro: a distância medida pelo app pode estar acima da real/);

  // Below 50 % of the counter: no suggestion, and the reason names the counter.
  const lowOnly = [
    trip(nov(2), 100, 8, { carDistanceStartKm: 5000, carDistanceEndKm: 5100 }),
    trip(nov(4), 50, 4, { carDistanceStartKm: 5300, carDistanceEndKm: 5350 }), // 150 / 350 = 43 %
  ];
  assert.deepEqual(computeCalibration({ trips: lowOnly, fillups }), {
    suggestedCorrection: null,
    reason: 'O intervalo entre os dois tanques cheios não serve para calibrar: o app registrou menos de 50% dos km contados pelo próprio carro.',
  });
});

test('a full tank without liters (not noted) still separates the tanks, and the intervals that need its liters stay out', () => {
  // Nov 1 full 40 L → Nov 4 full, liters unknown → Nov 8 full 30 L. Without registering Nov 4, the
  // two intervals would merge into 600 km / 30 L = 20 km/L, twice the truth.
  const fillups = [fill(nov(1), 40, { total: 252 }), fill(nov(4), null, { total: 200 }), fill(nov(8), 30, { total: 189 })];
  const trips = [trip(nov(2), 150, 15), trip(nov(3), 150, 15), trip(nov(6), 150, 15), trip(nov(7), 150, 15)];
  const summary = computeSummary({ trips, fillups, ...NOVEMBER });
  // Nov 1 → Nov 4 needs the Nov 4 liters: out. Nov 4 → Nov 8: 300 km / 30 L = 10 km/L, R$ 189 / 300 km.
  assert.deepEqual(summary.real, { kmPerUnit: 10, costPerKm: 0.63, intervals: 1 });
  assert.deepEqual(summary.intervals.map(({ status, fuel, kmPerUnit }) => ({ status, fuel, kmPerUnit })), [
    { status: 'unknown_liters', fuel: null, kmPerUnit: null },
    { status: 'ok', fuel: 30, kmPerUnit: 10 },
  ]);
  assert.ok(summary.warnings.some((w) => /ficou fora do cálculo: o abastecimento de 04\/11\/2026 \d\d:\d\d está sem os litros\./.test(w)), summary.warnings.join('\n'));
  // Totals: the money of the fill-up without liters counts, its liters (unknown) and price do not.
  assert.deepEqual(summary.fillups, { count: 3, liters: 70, total: 641, avgPricePerLiter: 6.3 }); // (252 + 189) / 70
  assert.ok(summary.warnings.some((w) => w.startsWith('1 abastecimento do período sem os litros')), summary.warnings.join('\n'));

  // Only that interval: no suggestion, and the reason says why.
  assert.deepEqual(computeCalibration({ trips: trips.slice(0, 2), fillups: fillups.slice(0, 2) }), {
    suggestedCorrection: null,
    reason: 'O intervalo entre os dois tanques cheios não serve para calibrar: há abastecimento sem os litros.',
  });
  // A partial fill-up without liters spoils its interval too.
  const partial = [fill(nov(1), 40), fill(nov(3), null, { fullTank: false }), fill(nov(8), 30)];
  assert.equal(findIntervals(trips, partial).intervals[0].status, 'unknown_liters');
});

test('closing a route: the car counter gives the km, including the driving with the app off, and the edges are reported', () => {
  const day = (hour, minute = 0) => `2026-11-10T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
  const leg = (startH, endH, km, counterStart, counterEnd) =>
    trip(day(endH), km, km / 10, { startedAt: day(startH), durationS: (endH - startH) * 3600, carDistanceStartKm: counterStart, carDistanceEndKm: counterEnd });
  const trips = [
    leg(7, 8, 20, 1000, 1020), // before the route
    // 15 km driven with the app off (1020 → 1035) between 08:00 and 09:00
    leg(9, 10, 30, 1035, 1065), // route starts
    leg(11, 12, 25, 1065, 1090),
    // 12 km with the app off (1090 → 1102)
    leg(13, 14, 18, 1102, 1120), // route ends at 15:00
    // 9 km with the app off after the route (1120 → 1129)
    leg(16, 17, 10, 1129, 1139),
  ];
  const route = computeSummary({ trips, fillups: [], from: day(8, 30), to: day(15) });
  assert.equal(route.trips.count, 3);
  assert.equal(route.trips.distanceKm, 73); // what the app recorded
  assert.equal(route.trips.carKm, 85); // 1120 − 1035: includes the 12 km between trips
  assert.equal(route.trips.kmWithoutApp, 12);
  assert.equal(route.trips.kmWithoutAppBefore, 15); // 1035 − 1020, may be partly inside the route
  assert.equal(route.trips.kmWithoutAppAfter, 9); // 1129 − 1120
  assert.ok(route.warnings.some((w) => w.startsWith('Entre as viagens do período, o carro rodou cerca de 12 km sem o app')), route.warnings.join('\n'));
  assert.ok(route.warnings.some((w) => w.startsWith('Antes da primeira viagem do período') && w.includes('cerca de 15 km')), route.warnings.join('\n'));
  assert.ok(route.warnings.some((w) => w.startsWith('Depois da última viagem do período') && w.includes('cerca de 9 km')), route.warnings.join('\n'));

  // A window that starts with its first trip cannot contain driving before it. `to` is exclusive: the
  // 13:00–14:00 trip ends at `to` and belongs to the next window, so the 12 km before it are an edge.
  const tight = computeSummary({ trips, fillups: [], from: day(9), to: day(14) });
  assert.equal(tight.trips.count, 2);
  assert.equal(tight.trips.kmWithoutAppBefore, null);
  assert.equal(tight.trips.kmWithoutAppAfter, 12);
  // Without counters on the trips there is nothing to compare.
  const plain = trips.map(({ carDistanceStartKm, carDistanceEndKm, ...rest }) => rest);
  const noCounter = computeSummary({ trips: plain, fillups: [], from: day(8, 30), to: day(15) });
  assert.deepEqual(
    [noCounter.trips.carKm, noCounter.trips.kmWithoutApp, noCounter.trips.kmWithoutAppBefore, noCounter.trips.kmWithoutAppAfter],
    [null, null, null, null],
  );
});

test(`the suggestion divides each trip by its own correction and km-weights the ${MAX_CALIBRATION_INTERVALS} most recent intervals`, () => {
  const fillups = [
    fill('2026-10-01T12:00:00Z', 40),
    fill('2026-10-10T12:00:00Z', 20), // I1: 20 L real
    fill('2026-10-20T12:00:00Z', 36), // I2: 36 L real
    fill('2026-10-30T12:00:00Z', 9.9), // I3: 9.9 L real
    fill('2026-11-09T12:00:00Z', 8), // I4: 8 L real
  ];
  const trips = [
    trip('2026-10-05T12:00:00Z', 100, 10), // I1: factor 20 / 10 = 2 (oldest: left out)
    trip('2026-10-12T12:00:00Z', 200, 22, { correction: 1.1 }), // I2: 22 / 1.1 = 20 uncorrected
    trip('2026-10-15T12:00:00Z', 100, 10), // I2: 10 → factor 36 / 30 = 1.2 (36 / 32 = 1.125 would be wrong)
    trip('2026-10-25T12:00:00Z', 100, 9), // I3: factor 9.9 / 9 = 1.1
    trip('2026-11-05T12:00:00Z', 100, 10, { correction: 1.25 }), // I4: 10 / 1.25 = 8 → factor 1
  ];
  // (300 × 1.2 + 100 × 1.1 + 100 × 1) / 500 = 570 / 500 = 1.14
  assert.deepEqual(computeCalibration({ trips, fillups }), {
    suggestedCorrection: 1.14,
    currentCorrection: 1.25, // from the most recent trip
    basedOnIntervals: 3,
    coverage: null,
    lastInterval: { from: '2026-10-30T12:00:00.000Z', to: '2026-11-09T12:00:00.000Z', distanceKm: 100, realFuel: 8, estimatedFuel: 10 },
    unit: 'L',
    warnings: [],
  });

  // Only I2 in the period: 300 km / 36 L = 8.33 km/L, factor 1.2.
  const summary = computeSummary({ trips, fillups, from: '2026-10-10T00:00:00Z', to: '2026-10-21T00:00:00Z' });
  assert.deepEqual(summary.real, { kmPerUnit: 8.33, costPerKm: null, intervals: 1 });
  assert.deepEqual(summary.calibration, { suggestedCorrection: 1.2, basedOnIntervals: 1, coverage: null });

  // All of October and November: real uses every interval, the suggestion only the 3 most recent.
  const all = computeSummary({ trips, fillups, from: '2026-10-01T00:00:00Z', to: '2026-12-01T00:00:00Z' });
  assert.equal(all.real.intervals, 4);
  assert.equal(all.real.kmPerUnit, round(600 / 73.9, 2)); // 600 km over 20 + 36 + 9.9 + 8 L
  assert.equal(all.calibration.suggestedCorrection, 1.14);
  assert.equal(all.calibration.basedOnIntervals, 3);
});

test('a suggestion outside the range the app accepts comes with a warning', () => {
  const fillups = [fill(nov(1), 30), fill(nov(8), 50)];
  const trips = [trip(nov(4), 300, 20)]; // 50 / 20 = 2.5
  const calibration = computeCalibration({ trips, fillups });
  assert.equal(calibration.suggestedCorrection, 2.5);
  assert.deepEqual(calibration.warnings, [
    'O fator sugerido (2,5) está fora da faixa que o app aceita (0,5 a 2): confira se faltam viagens ou abastecimentos.',
  ]);
  const summary = computeSummary({ trips, fillups, ...NOVEMBER });
  assert.ok(summary.warnings.includes(calibration.warnings[0]));
});

test('GNV: amounts in m³, and records in liters are left out of the fuel figures', () => {
  const gnv = { fuel: 'gnv', fuelUnit: 'm³', ethanolShare: null };
  const fillups = [
    fill(nov(1), 12, { fuel: 'gnv', total: 60 }),
    fill(nov(3), 10, { fuel: 'gasolina_c', total: 63 }), // the gasoline tank of a bi-fuel car: not an anchor here
    fill(nov(6), 16, { fuel: 'gnv', total: 80 }),
  ];
  const trips = [trip(nov(2), 150, 11, gnv), trip(nov(5), 130, 9, gnv)];
  // Interval Nov 1 → Nov 6: 16 m³ real; 280 km → 17.5 km/m³; estimated 20 m³ → factor 0.8; R$ 80 / 280 km = 0.286
  assert.deepEqual(computeSummary({ trips, fillups, from: '2026-11-01T00:00:00Z', to: '2026-11-10T00:00:00Z' }), {
    period: { from: '2026-11-01T00:00:00.000Z', to: '2026-11-10T00:00:00.000Z' },
    unit: 'm³',
    trips: {
      count: 2,
      distanceKm: 280,
      carKm: null,
      kmWithoutApp: null,
      kmWithoutAppBefore: null,
      kmWithoutAppAfter: null,
      durationH: 1,
      estimatedFuel: 20,
      estimatedKmPerUnit: 14,
      estimatedCost: null,
      idleFuel: 0,
      maxSpeedKmh: null,
    },
    fillups: { count: 3, liters: 28, total: 203, avgPricePerLiter: 5 }, // money counts every fuel; m³ only GNV
    real: { kmPerUnit: 17.5, costPerKm: 0.286, intervals: 1 },
    calibration: { suggestedCorrection: 0.8, basedOnIntervals: 1, coverage: null },
    intervals: [
      {
        from: nov(1),
        to: nov(6),
        status: 'ok',
        trips: 2,
        km: 280, // no odometer and no counter: the app's km
        appKm: 280,
        kmWithoutApp: null,
        fuel: 16,
        estimatedFuel: 20,
        kmPerUnit: 17.5,
        total: 80,
        costPerKm: 0.286,
        coverage: null,
        reference: null,
      },
    ],
    intervalsTotal: 1,
    warnings: [
      'Há 1 abastecimento em litros no período: as quantidades de combustível, o consumo e o fator consideram só m³ (GNV).',
    ],
  });
  const calibration = computeCalibration({ trips, fillups });
  assert.equal(calibration.unit, 'm³');
  assert.equal(calibration.suggestedCorrection, 0.8);
  assert.deepEqual(calibration.lastInterval, { from: nov(1), to: nov(6), distanceKm: 280, realFuel: 16, estimatedFuel: 20 });

  // A fill-up without fuel fits any unit (the bot may not say which fuel it was).
  const unknownFuel = [fill(nov(1), 12, { fuel: 'gnv' }), fill(nov(3), 4, { fullTank: false }), fill(nov(6), 16, { fuel: 'gnv' })];
  assert.equal(findIntervals(trips, unknownFuel, 'm³').intervals[0].realFuel, 20);

  assert.equal(tripUnit({ fuelUnit: 'm³' }), 'm³');
  assert.equal(tripUnit({ fuelUnit: 'L' }), 'L');
  assert.equal(tripUnit({}), 'L');
  assert.equal(fillupUnit({ fuel: 'gnv' }), 'm³');
  assert.equal(fillupUnit({ fuel: 'etanol' }), 'L');
  assert.equal(fillupUnit({ fuel: null }), null);
});

test('null cases come with reasons in Portuguese', () => {
  assert.deepEqual(computeCalibration({ trips: [], fillups: [] }), {
    suggestedCorrection: null,
    reason:
      'Ainda não há abastecimentos registrados. Registre dois abastecimentos com tanque cheio (até a bomba desarmar) para calcular o fator.',
  });
  assert.deepEqual(computeCalibration(), computeCalibration({ trips: [], fillups: [] }));

  const trips = [trip(nov(2), 100, 8), trip(nov(4), 120, 9)];
  assert.match(
    computeCalibration({ trips, fillups: [fill(nov(1), 10, { fullTank: false }), fill(nov(5), 12, { fullTank: false })] }).reason,
    /^Nenhum abastecimento foi registrado como tanque cheio \(fullTank\)/,
  );
  assert.equal(
    computeCalibration({ trips, fillups: [fill(nov(1), 40)] }).reason,
    'Só há um abastecimento com tanque cheio. O fator aparece depois do próximo tanque cheio.',
  );

  // Trips without the app's estimate: real consumption works, the factor does not.
  const noEstimate = { trips: [trip(nov(2), 100, null), trip(nov(4), 120, 9)], fillups: [fill(nov(1), 40), fill(nov(5), 20)] };
  assert.equal(
    computeCalibration(noEstimate).reason,
    'O intervalo entre os dois tanques cheios não serve para calibrar: há viagens sem consumo estimado pelo app.',
  );
  const summary = computeSummary({ ...noEstimate, ...NOVEMBER });
  assert.deepEqual(summary.real, { kmPerUnit: 11, costPerKm: null, intervals: 1 }); // 220 km / 20 L
  assert.equal(summary.calibration, null);
  assert.ok(summary.warnings.some((w) => w.includes('sem consumo estimado (fuelUsed)')), summary.warnings.join('\n'));

  // Several unusable intervals are counted by reason.
  const several = {
    trips: [trip(nov(2), 5, 0.5), trip(nov(6), 100, 9)],
    fillups: [fill(nov(1), 30, { odometerKm: 1000 }), fill(nov(3), 5, { odometerKm: 1010 }), fill(nov(9), 30, { odometerKm: 2000 })],
  };
  assert.equal(
    computeCalibration(several).reason,
    'Nenhum dos 2 intervalos entre tanques cheios serve para calibrar: 1 com menos de 20 km de viagens registradas pelo app; ' +
      '1 com menos de 50% dos km do hodômetro registrados pelo app.',
  );

  // No data at all.
  assert.deepEqual(computeSummary({ trips: [], fillups: [], ...NOVEMBER }), {
    period: { from: NOVEMBER.from, to: NOVEMBER.to },
    unit: 'L',
    trips: {
      count: 0,
      distanceKm: 0,
      carKm: null,
      kmWithoutApp: null,
      kmWithoutAppBefore: null,
      kmWithoutAppAfter: null,
      durationH: 0,
      estimatedFuel: 0,
      estimatedKmPerUnit: null,
      estimatedCost: 0,
      idleFuel: 0,
      maxSpeedKmh: null,
    },
    fillups: { count: 0, liters: 0, total: 0, avgPricePerLiter: null },
    real: null,
    calibration: null,
    intervals: [],
    intervalsTotal: 0,
    warnings: [
      'Não há abastecimentos com tanque cheio no período. O consumo real precisa de dois abastecimentos completando o tanque (até a bomba desarmar).',
    ],
  });
});

test('period totals: [from, to) bounds, missing values and fill-ups without a price', () => {
  const from = '2026-11-01T00:00:00.000Z';
  const to = '2026-11-02T00:00:00.000Z';
  const trips = [
    trip(from, 10, 1, { durationS: 600, cost: 6, maxSpeedKmh: 50 }), // ends exactly at `from`: included
    trip('2026-11-01T10:00:00Z', 30, 2.5, { durationS: null, startedAt: '2026-11-01T09:15:00.000Z', maxSpeedKmh: 80.25 }),
    trip('2026-11-01T20:00:00Z', 20, null, { durationS: 1200, cost: 4.5, idleFuelUsed: 0.05 }), // no estimate
    trip(to, 99, 9, { cost: 50 }), // ends exactly at `to`: excluded
    { id: 'lixo', endedAt: 'não é data', distanceKm: 1000 }, // malformed records never count
  ];
  const fillups = [
    fill('2026-11-01T08:00:00Z', 10, { total: 63, fullTank: false }),
    fill('2026-11-01T18:00:00Z', 20, { fullTank: false }), // no price informed
  ];
  const summary = computeSummary({ trips, fillups, from, to });
  assert.deepEqual(summary.trips, {
    count: 3,
    distanceKm: 60,
    carKm: null,
    kmWithoutApp: null,
    kmWithoutAppBefore: null,
    kmWithoutAppAfter: null,
    durationH: 1.25, // 600 s + 45 min (from the timestamps) + 1200 s
    estimatedFuel: 3.5,
    estimatedKmPerUnit: 11.43, // (10 + 30) km / 3.5 L: the trip without an estimate stays out of both sides
    estimatedCost: 10.5,
    idleFuel: 0.05,
    maxSpeedKmh: 80.3,
  });
  assert.deepEqual(summary.fillups, { count: 2, liters: 30, total: 63, avgPricePerLiter: 6.3 });
  assert.ok(summary.warnings.some((w) => w.startsWith('1 abastecimento do período sem valor pago')), summary.warnings.join('\n'));

  // Dates may be Date objects or epoch ms too; invalid periods are refused.
  assert.deepEqual(computeSummary({ trips, fillups, from: new Date(from), to: Date.parse(to) }), summary);
  assert.throws(() => computeSummary({ from: to, to: from }), RangeError);
  assert.throws(() => computeSummary({ from, to: from }), RangeError);
  assert.throws(() => computeSummary({ from: 'ontem', to }), RangeError);
  assert.throws(() => computeSummary(), RangeError);
  assert.equal(DEFAULT_PERIOD_DAYS, 30);
});

test('each interval gets exactly the trips with endedAt in (A, B], in input order, also with ties and shuffled input', () => {
  // A small deterministic generator (no Math.random), so a failure is reproducible.
  let seed = 12345;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const base = Date.parse('2026-01-01T00:00:00Z');
  const fillups = Array.from({ length: 40 }, (_, i) =>
    fill(new Date(base + i * 36e5 * 7 + Math.floor(next() * 3) * 36e5).toISOString(), 10 + Math.round(next() * 30), { fullTank: next() > 0.3 }),
  );
  const trips = Array.from({ length: 600 }, () => {
    // Many trips end exactly at a fill-up time, the boundary case.
    const end = next() < 0.2 ? Date.parse(fillups[Math.floor(next() * fillups.length)].date) : base + Math.floor(next() * 40 * 7 * 36e5);
    return trip(new Date(end).toISOString(), Math.round(next() * 300) / 10, Math.round(next() * 30) / 10);
  });
  const { intervals } = findIntervals(trips, fillups);
  assert.ok(intervals.length > 10);
  for (const interval of intervals) {
    const expected = trips.filter((t) => Date.parse(t.endedAt) > interval.fromMs && Date.parse(t.endedAt) <= interval.toMs);
    assert.equal(interval.tripCount, expected.length);
    assert.equal(interval.distanceKm, expected.reduce((total, t) => total + t.distanceKm, 0), 'same sum, same order');
  }
  // GET /summary lists the 10 most recent intervals and says how many there are.
  const summary = computeSummary({ trips, fillups, from: '2025-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z' });
  assert.equal(summary.intervalsTotal, intervals.length);
  assert.equal(summary.intervals.length, MAX_LISTED_INTERVALS);
  assert.equal(summary.intervals.at(-1).to, new Date(intervals.at(-1).toMs).toISOString());
});

test('round() rounds half away from zero despite binary noise', () => {
  assert.equal(round(1.005, 2), 1.01);
  assert.equal(round(2.675, 2), 2.68);
  assert.equal(round(0.1 + 0.2, 2), 0.3);
  assert.equal(round(1234.5678, 3), 1234.568);
  assert.equal(round(-1.005, 2), -1.01);
  assert.equal(round(10, 0), 10);
  assert.ok(Object.is(round(-0.0001, 2), 0), 'no negative zero');
  assert.equal(round(NaN, 2), null);
  assert.equal(round(Infinity, 1), null);
  assert.equal(round('1.5', 1), null);
});

// ---------------------------------------------------------------------------------------------
// GET /briefing

test('computeBriefing packs the window in one answer, with the numbers already rounded and sentences ready', () => {
  const { trips, fillups } = scenarioTwoFullTanks();
  const now = Date.parse(nov(9));
  const b = computeBriefing({ trips, fillups, ...NOVEMBER, now });

  // No calculation of its own: the blocks of /summary and /calibration come through untouched.
  assert.deepEqual(b.summary, computeSummary({ trips, fillups, ...NOVEMBER }));
  assert.deepEqual(b.calibration.suggestion, computeCalibration({ trips, fillups }));
  assert.equal(b.calibration.appliedAutomatically, true);
  assert.equal(b.generatedAt, new Date(now).toISOString());
  assert.deepEqual([b.unit, b.unitName], ['L', 'litros']);
  assert.equal(b.period.text, 'Janela de 31/10/2026 21:00 a 30/11/2026 21:00 (o fim não entra; horário do servidor).');

  // The km of the route, 1 decimal, from the app (these trips have no car counter).
  assert.deepEqual(
    { ...b.route, text: undefined },
    {
      km: 400,
      kmExact: 400,
      kmSource: 'app',
      kmSourceText: 'Distância medida pelo app nas viagens: o carro não informou nenhum contador de km nessa janela.',
      trips: 3,
      hours: 1.5,
      kmWithoutApp: null,
      kmWithoutAppBefore: null,
      kmWithoutAppAfter: null,
      text: undefined,
    },
  );
  assert.equal(b.route.text, '3 viagens entre 31/10/2026 21:00 e 30/11/2026 21:00: 400,0 km medidos pelo app e 1,5 h com o carro ligado.');

  // Consumption: the rounded number to say out loud and the raw one to compute with.
  assert.deepEqual(
    { ...b.consumption, text: undefined },
    {
      realKmPerUnit: 10,
      realKmPerUnitExact: 10,
      kmPerUnitLabel: 'km/L',
      costPerKm: 0.63,
      costPerKmExact: 0.625,
      tanksUsed: 1,
      estimatedKmPerUnit: 11.4,
      fuelBought: 75,
      spent: 460,
      avgPricePerUnit: 6.13,
      avgPricePerUnitExact: 6.133,
      text: undefined,
    },
  );
  assert.equal(
    b.consumption.text,
    'Consumo real: 10,0 km/L (km do carro ÷ litros da bomba, em 1 intervalo de tanque cheio a tanque cheio). ' +
      'É o número mais confiável. Custo real: R$ 0,63 por km. Estimativa do app no período: 11,4 km/L. ' +
      '3 abastecimentos na janela, 75,00 litros, R$ 460,00.',
  );

  // The last fill-up and the last closed tank, as the lists and the summary show them.
  assert.deepEqual(b.lastFillup.fillup, fillups.at(-1));
  assert.equal(b.lastFillup.text, 'Último abastecimento registrado: 25,00 L em 08/11/2026 09:00 (há 1 dia), R$ 157,00, tanque cheio.');
  assert.deepEqual(b.lastClosedTank.interval, b.summary.intervals.at(-1));
  assert.equal(b.lastClosedTank.text, 'Último tanque fechado, de 01/11/2026 09:00 a 08/11/2026 09:00: 400,0 km com 40,00 L = 10,0 km/L, R$ 0,63 por km.');

  // The warnings of the summary and of the calibration, in one list and without repeating, plus the
  // one about data that may still be on the phone (the window goes past the last trip).
  assert.deepEqual(b.warnings, [...b.summary.warnings, b.dataCompleteness.text]);
  assert.equal(b.dataCompleteness.mayBeMissingTrips, true);
});

test('computeBriefing says whether the phone already sent everything, instead of leaving it to the bot', () => {
  const { trips, fillups } = scenarioTwoFullTanks();
  const window = { from: nov(6), to: nov(8) };

  // The newest trip ended before the window closed, nothing arrived after it, and the window closed
  // a few minutes ago: the readings the phone holds without network may still arrive.
  const soon = Date.parse(window.to) + LIVE_ARRIVAL_MS - 60_000;
  const open = computeBriefing({ trips: trips.slice(0, 2), fillups, ...window, now: soon });
  assert.equal(open.dataCompleteness.mayBeMissingTrips, true);
  assert.equal(open.dataCompleteness.tripsInPeriod, 0);
  assert.equal(open.dataCompleteness.lastTripEndedAt, nov(4));
  assert.match(open.dataCompleteness.text, /^Nenhuma viagem terminou nessa janela; a mais recente que o servidor tem terminou em 04\/11\/2026 09:00\./);
  assert.match(open.dataCompleteness.text, /OBD Livre está aberto no celular e alcançando o servidor \(Tailscale conectado\)/);
  assert.match(open.dataCompleteness.text, /as leituras desse trecho se perderam/);
  assert.doesNotMatch(open.dataCompleteness.text, /Enviar agora/);
  assert.match(open.dataCompleteness.text, /Nunca invente km\.$/);
  assert.ok(open.warnings.includes(open.dataCompleteness.text), 'it goes in the warnings the bot repeats');

  // Past that margin nothing waits on the phone any longer: no warning, but the text still says that
  // readings of a stretch without network were lost and never to invent km.
  const later = computeBriefing({ trips: trips.slice(0, 2), fillups, ...window, now: soon + 60_000 });
  assert.equal(later.dataCompleteness.mayBeMissingTrips, false);
  assert.match(later.dataCompleteness.text, /nada mais dessa janela vai chegar/);
  assert.match(later.dataCompleteness.text, /Nunca invente km\./);
  assert.ok(!later.warnings.includes(later.dataCompleteness.text));

  // A trip that ended after the window: nothing of it can still be on the phone.
  const closed = computeBriefing({ trips, fillups, from: nov(3), to: nov(5), now: Date.parse(nov(9)) });
  assert.equal(closed.dataCompleteness.mayBeMissingTrips, false);
  assert.equal(closed.dataCompleteness.tripsInPeriod, 1);
  assert.match(closed.dataCompleteness.text, /O servidor já tem leituras de depois do fim da janela/);
  assert.deepEqual(closed.warnings, closed.summary.warnings);

  // No trip after the window, but the phone delivered later: a sync sends the whole queue, oldest
  // first, so everything that had ended was already in.
  const late = trips.slice(0, 2).map((t) => ({ ...t, firstReceivedAt: nov(9), receivedAt: nov(9) }));
  const synced = computeBriefing({ trips: late, fillups, ...window, now: Date.parse(nov(10)) });
  assert.equal(synced.dataCompleteness.mayBeMissingTrips, false);
  assert.equal(synced.dataCompleteness.lastTripReceivedAt, nov(9));
  assert.equal(synced.dataCompleteness.minutesSinceLastTripReceived, 24 * 60);
  assert.match(synced.dataCompleteness.text, /O celular já mandou viagem nova depois do fim da janela/);

  // A window that goes up to now is still open: there may be a drive in progress.
  const live = computeBriefing({ trips, fillups, from: nov(1), to: nov(20), now: Date.parse(nov(20)) });
  assert.equal(live.dataCompleteness.mayBeMissingTrips, true);
  assert.match(live.dataCompleteness.text, /A janela vai até agora, então pode haver viagem em andamento: ela já aparece aqui/);
  assert.match(live.dataCompleteness.text, /O celular enviou leituras pela última vez/);

  // An empty server: it says so, and the route has no km (never a 0 to launch).
  const empty = computeBriefing({ trips: [], fillups: [], ...NOVEMBER, now: Date.parse(nov(9)) });
  assert.equal(empty.route.km, null);
  assert.equal(empty.route.kmSource, null);
  assert.deepEqual([empty.lastFillup, empty.lastClosedTank], [null, null]);
  assert.match(empty.dataCompleteness.text, /^O servidor ainda não recebeu nenhuma viagem do celular\./);
  assert.equal(empty.dataCompleteness.lastTripReceivedAt, null);
  assert.equal(empty.dataCompleteness.minutesSinceLastTripReceived, null);
  assert.match(empty.calibration.text, /^Ainda não há fator de calibração: ainda não há abastecimentos registrados/);
});

// Issue #7: the phone was offline for the whole window and, after it closed, the bot corrected an old
// trip (resending one field, as docs/BOT.md teaches). The correction rewrites that trip's receivedAt,
// and must not pass for a delivery from the phone — otherwise the one warning that exists for this
// case is exactly the one that disappears.
test('computeBriefing: a correction of an old trip is not a delivery from the phone', () => {
  const { trips, fillups } = scenarioTwoFullTanks();
  const window = { from: nov(6), to: nov(8) }; // the two trips of this scenario ended on Nov 2 and Nov 4
  const now = Date.parse(window.to) + 10 * 60_000; // still within the margin in which readings arrive
  const fixedAt = new Date(Date.parse(window.to) + 5 * 60_000).toISOString();

  // The bot corrects both old trips right after the window: receivedAt moves, firstReceivedAt does not.
  const corrected = trips.slice(0, 2).map((t) => ({ ...t, receivedAt: fixedAt }));
  const b = computeBriefing({ trips: corrected, fillups, ...window, now });
  assert.equal(b.dataCompleteness.mayBeMissingTrips, true, 'readings of the window may still be on their way');
  assert.equal(b.dataCompleteness.lastTripReceivedAt, nov(4), 'the last delivery, not the last write');
  assert.equal(b.dataCompleteness.minutesSinceLastTripReceived, 4 * 24 * 60 + 10);
  assert.match(b.dataCompleteness.text, /consulte de novo em alguns minutos/);
  assert.ok(b.warnings.includes(b.dataCompleteness.text), 'the bot still repeats the warning');

  // A trip that arrived for the first time after the window still closes it: the queue goes out
  // oldest first, so everything that had ended was already in.
  const delivered = [...corrected, trip(nov(3), 40, 3.5, { firstReceivedAt: fixedAt, receivedAt: fixedAt })];
  const synced = computeBriefing({ trips: delivered, fillups, ...window, now });
  assert.equal(synced.dataCompleteness.mayBeMissingTrips, false);
  assert.equal(synced.dataCompleteness.lastTripReceivedAt, fixedAt);

  // A trip stored before firstReceivedAt existed falls back to its receivedAt: the only arrival that
  // record ever kept (the server fills the field on load, so this is what reaches here).
  const legacy = corrected.map(({ firstReceivedAt, ...t }) => t);
  const old = computeBriefing({ trips: legacy, fillups, ...window, now });
  assert.equal(old.dataCompleteness.lastTripReceivedAt, fixedAt);
});

test('computeBriefing closing a route: the car km, what was driven without the app and what to ask', () => {
  const trips = [
    trip(nov(10, 9), 60, 5, { carDistanceStartKm: 1000, carDistanceEndKm: 1060 }),
    trip(nov(10, 15), 80, 6.5, { carDistanceStartKm: 1072, carDistanceEndKm: 1152 }),
  ];
  const earlier = trip(nov(9, 20), 10, 1, { carDistanceStartKm: 980, carDistanceEndKm: 990 });
  const b = computeBriefing({ trips: [earlier, ...trips], fillups: [], from: nov(10, 0), to: nov(10, 23), now: Date.parse(nov(11)) });
  assert.equal(b.route.kmSource, 'car_counter');
  assert.equal(b.route.km, 152);
  assert.equal(b.route.kmWithoutApp, 12);
  assert.equal(b.route.kmWithoutAppBefore, 10);
  assert.match(b.route.text, /^2 viagens entre .+: 152,0 km contados pelo próprio carro e 1 h com o carro ligado\./);
  assert.match(b.route.text, /rodou cerca de 12 km sem o app entre as viagens, já incluídos nesses 152,0 km/);
  assert.match(b.route.text, /rodou cerca de 10 km sem o app antes da primeira viagem da janela, que podem ou não ser da rota: pergunte ao usuário/);
  assert.match(b.route.kmSourceText, /^Contador de km do próprio carro/);
});

test('computeBriefing with GNV: m³, km/m³ and the last tank in the right unit', () => {
  const trips = [trip(nov(3), 150, 12, { fuelUnit: 'm³', fuel: 'gnv', ethanolShare: null })];
  const fillups = [fill(nov(1), 14, { fuel: 'gnv', total: 69.86 }), fill(nov(5), 15, { fuel: 'gnv', total: 74.85 })];
  const b = computeBriefing({ trips, fillups, ...NOVEMBER, now: Date.parse(nov(6)) });
  assert.deepEqual([b.unit, b.unitName, b.consumption.kmPerUnitLabel], ['m³', 'm³ (GNV)', 'km/m³']);
  assert.equal(b.consumption.realKmPerUnit, 10);
  assert.match(b.consumption.text, /^Consumo real: 10,0 km\/m³ \(km do carro ÷ m³ da bomba/);
  assert.match(b.lastFillup.text, /^Último abastecimento registrado: 15,00 m³ de GNV em 05\/11\/2026 09:00/);
  assert.match(b.lastClosedTank.text, /: 150,0 km com 15,00 m³ = 10,0 km\/m³, R\$ 0,50 por km\.$/);
});

test('computeBriefing: a last tank that does not count says why, and a factor out of range warns the bot', () => {
  // 10 km of trips: under the 20 km minimum, so the tank stays out of the calculation.
  const short = computeBriefing({
    trips: [trip(nov(3), 10, 1)],
    fillups: [fill(nov(1), 20), fill(nov(5), 2)],
    ...NOVEMBER,
    now: Date.parse(nov(6)),
  });
  assert.equal(short.lastClosedTank.interval.status, 'short');
  assert.equal(
    short.lastClosedTank.text,
    'O último intervalo entre tanques cheios (de 01/11/2026 09:00 a 05/11/2026 09:00) ficou fora do cálculo: ' +
      'menos de 20 km de viagens registradas pelo app.',
  );
  assert.equal(short.consumption.realKmPerUnit, null);

  // 40 L of pump against 10 L estimated: a factor of 4, which the app would never accept.
  const wild = computeBriefing({
    trips: [trip(nov(3), 300, 10)],
    fillups: [fill(nov(1), 30), fill(nov(5), 40)],
    ...NOVEMBER,
    now: Date.parse(nov(6)),
  });
  assert.match(wild.calibration.text, /^Fator de calibração sugerido 4,000 \(o app usava 1,000\), de 1 intervalo entre tanques cheios\./);
  assert.match(wild.calibration.text, /Está fora da faixa que o app aceita \(0,5 a 2\), então o app não vai aplicar/);
});

// ---------------------------------------------------------------------------------------------
// GET /vehicle-settings

test('the ethanol in each pump fuel is the same the app uses (js/obd/fuel.js)', () => {
  assert.equal(FUEL_ETHANOL_SHARE.gasolina_c, FUEL_CONSTANTS.gasolinaCEthanolVol);
  assert.equal(FUEL_ETHANOL_SHARE.gasolina_premium, FUEL_CONSTANTS.gasolinaPremiumEthanolVol);
  assert.equal(FUEL_ETHANOL_SHARE.etanol, 1, 'the pump ethanol is the 100% of the app scale');
  // The app's flex share counts hydrated ethanol on top of a gasolina C that is already E30: the
  // server's share and fuelFromEthanolPercent have to mean the same thing.
  const share = 0.6;
  const total = FUEL_ETHANOL_SHARE.gasolina_c + share * (1 - FUEL_ETHANOL_SHARE.gasolina_c);
  assert.deepEqual(fuelFromEthanolPercent(total * 100), blendGasEthanol(share));
});

test('computeVehicleSettings: the price, the fuel and the ethanol share come out of the fill-ups themselves', () => {
  // Nothing registered: no opinion at all, so the app keeps its own settings.
  const empty = computeVehicleSettings({});
  assert.deepEqual(empty.vehicle, { fuel: null, ethanolShare: null, pricePerUnit: null, correction: null });
  assert.deepEqual(empty.basedOn, { lastFillupId: null, lastFillupDate: null, tankFromDate: null, fillupsInTank: 0 });
  assert.deepEqual(empty.warnings, []);
  assert.match(empty.reasons.pricePerUnit, /^Ainda não há abastecimentos registrados/);

  // One full tank of ethanol: fuel and price, with no extra field for anybody to fill in.
  const one = fill(nov(1), 35, { fuel: 'etanol', total: 146.97, pricePerLiter: 4.199, id: 'f-um' });
  const ethanol = computeVehicleSettings({ fillups: [one] });
  assert.deepEqual(ethanol.vehicle, { fuel: 'etanol', ethanolShare: null, pricePerUnit: 4.199, correction: null });
  assert.equal(ethanol.correctionUnit, null);
  assert.deepEqual(ethanol.basedOn, { lastFillupId: 'f-um', lastFillupDate: nov(1), tankFromDate: nov(1), fillupsInTank: 1 });
  assert.equal(ethanol.reasons.fuel, 'Etanol: é o único combustível abastecido desde o último tanque cheio (1 abastecimento).');
  assert.equal(ethanol.reasons.pricePerUnit, 'R$ 4,199 por litro, do abastecimento de 01/11/2026 09:00.');
  assert.deepEqual(ethanol.warnings, []);

  // Gasoline on top of it: a flex tank, with the share of hydrated ethanol by volume (35 of 50 L).
  const gasoline = fill(nov(4), 15, { fuel: 'gasolina_c', pricePerLiter: 6.29, fullTank: false });
  const mix = computeVehicleSettings({ fillups: [one, gasoline] });
  assert.deepEqual(mix.vehicle, { fuel: 'flex', ethanolShare: 0.7, pricePerUnit: 6.29, correction: null });
  assert.equal(mix.basedOn.fillupsInTank, 2);
  assert.equal(mix.reasons.fuel, 'Mistura no tanque (flex): 35,00 L de etanol + 15,00 L de gasolina comum/aditivada desde o último tanque cheio (2 abastecimentos).');
  assert.match(mix.reasons.ethanolShare, /^70% de etanol hidratado no tanque, por volume \(35,00 L de etanol \+ 15,00 L de gasolina comum\/aditivada\); com a gasolina C já sendo E30, isso dá 79% de etanol no total\.$/);

  // A new full tank starts a new tank: what came before does not count any more.
  const again = fill(nov(8), 40, { fuel: 'gasolina_c', pricePerLiter: 6.39 });
  const after = computeVehicleSettings({ fillups: [one, gasoline, again] });
  assert.deepEqual(after.vehicle, { fuel: 'gasolina_c', ethanolShare: null, pricePerUnit: 6.39, correction: null });
  assert.equal(after.basedOn.fillupsInTank, 1);

  // GNV is another tank and another unit: the most recent fill-up decides.
  const gnv = computeVehicleSettings({ fillups: [one, fill(nov(9), 12, { fuel: 'gnv', pricePerLiter: 4.99, fullTank: false })] });
  assert.deepEqual(gnv.vehicle, { fuel: 'gnv', ethanolShare: null, pricePerUnit: 4.99, correction: null });
  assert.match(gnv.reasons.pricePerUnit, /^R\$ 4,990 por m³/);
  assert.ok(gnv.warnings.some((w) => /GNV e de combustível líquido/.test(w)));
});

test('computeVehicleSettings: what it cannot know it says, instead of guessing', () => {
  // No full tank anywhere: the mix cannot be known, so only the most recent fill-up counts.
  const partial = computeVehicleSettings({
    fillups: [fill(nov(1), 20, { fuel: 'etanol', pricePerLiter: 4.1, fullTank: false }), fill(nov(4), 10, { fuel: 'gasolina_c', pricePerLiter: 6.29, fullTank: false })],
  });
  assert.equal(partial.vehicle.fuel, 'gasolina_c');
  assert.equal(partial.basedOn.fillupsInTank, 1);
  assert.ok(partial.warnings.some((w) => /^Nenhum abastecimento foi registrado como tanque cheio/.test(w)));

  // Fill-ups without the fuel: the app's fuel is left alone.
  const noFuel = computeVehicleSettings({ fillups: [fill(nov(1), 30, { pricePerLiter: 5.5 })] });
  assert.equal(noFuel.vehicle.fuel, null);
  assert.equal(noFuel.vehicle.pricePerUnit, 5.5);
  assert.match(noFuel.reasons.fuel, /não dizem o que saiu da bomba \(campo fuel\)/);

  // "flex" is the mix in the tank, not what the pump sold: it is left out, with a warning.
  const flex = computeVehicleSettings({ fillups: [fill(nov(1), 30, { fuel: 'flex', pricePerLiter: 5.5 })] });
  assert.equal(flex.vehicle.fuel, null);
  assert.ok(flex.warnings.some((w) => /"flex" é a mistura no tanque, não o que sai da bomba/.test(w)));

  // A mix whose litres are not all known: it is a flex tank, but the share stays as it is.
  const unknown = computeVehicleSettings({
    fillups: [fill(nov(1), 30, { fuel: 'etanol', pricePerLiter: 4.1 }), fill(nov(4), null, { fuel: 'gasolina_c', total: 100, fullTank: false })],
  });
  assert.deepEqual([unknown.vehicle.fuel, unknown.vehicle.ethanolShare], ['flex', null]);
  assert.match(unknown.reasons.ethanolShare, /^Algum abastecimento do tanque atual está sem os litros/);
  assert.ok(unknown.warnings.some((w) => /dá para saber que há mistura no tanque, mas não em que proporção/.test(w)));

  // Only gasolines in the tank: the app has one kind at a time, so the nearest one wins.
  const gasolines = computeVehicleSettings({
    fillups: [fill(nov(1), 10, { fuel: 'gasolina_premium', pricePerLiter: 7.5 }), fill(nov(4), 30, { fuel: 'gasolina_c', pricePerLiter: 6.29, fullTank: false })],
  });
  assert.deepEqual([gasolines.vehicle.fuel, gasolines.vehicle.ethanolShare], ['gasolina_c', null]);
  assert.ok(gasolines.warnings.some((w) => /mistura gasolina comum e premium \(29% de etanol por volume\)/.test(w)));

  // The most recent fill-up has no price: the last one that has it, and the bot is told why.
  const noPrice = computeVehicleSettings({
    fillups: [fill(nov(1), 30, { fuel: 'etanol', pricePerLiter: 4.1 }), fill(nov(4), 10, { fuel: 'etanol', fullTank: false })],
  });
  assert.equal(noPrice.vehicle.pricePerUnit, 4.1);
  assert.match(noPrice.reasons.pricePerUnit, /\(o mais recente não tem preço\)\.$/);
  assert.ok(noPrice.warnings.some((w) => /^O abastecimento mais recente não tem o preço/.test(w)));

  // No price anywhere.
  const never = computeVehicleSettings({ fillups: [fill(nov(1), 30, { fuel: 'etanol' })] });
  assert.equal(never.vehicle.pricePerUnit, null);
  assert.match(never.reasons.pricePerUnit, /^Nenhum abastecimento registrado tem o preço por litro/);
});

test('computeVehicleSettings: the calibration factor only goes out when the app would accept it', () => {
  const { trips, fillups } = scenarioTwoFullTanks();
  const ok = computeVehicleSettings({ trips, fillups });
  const calibration = computeCalibration({ trips, fillups });
  assert.equal(ok.vehicle.correction, calibration.suggestedCorrection);
  assert.equal(ok.correctionUnit, 'L');
  assert.equal(ok.reasons.correction, 'Fator 1,143: litros da bomba ÷ o que o app estimou, em 1 intervalo entre tanques cheios (o app vinha usando 1,000).');

  // Out of the range the app accepts (0.5 to 2): nothing is published, and it says why.
  const wild = computeVehicleSettings({ trips: [trip(nov(3), 300, 10)], fillups: [fill(nov(1), 30), fill(nov(5), 40)] });
  assert.equal(wild.vehicle.correction, null);
  assert.equal(wild.correctionUnit, 'L');
  assert.match(wild.reasons.correction, /^O fator calculado \(4,000\) está fora da faixa aceita pelo app \(0,5 a 2\)/);
  assert.ok(wild.warnings.some((w) => /^O fator de calibração calculado \(4,000\) está fora da faixa que o app aceita/.test(w)));

  // Not enough data: the reason of /calibration, in the same sentence.
  const soon = computeVehicleSettings({ fillups: [fill(nov(1), 30)] });
  assert.equal(soon.vehicle.correction, null);
  assert.match(soon.reasons.correction, /^Ainda não há fator de calibração: só há um abastecimento com tanque cheio\./);
});
