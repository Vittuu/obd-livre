import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FUELS, FUEL_CONSTANTS, blendGasEthanol, fuelFromEthanolPercent, airMassFromMap, fuelRateLph,
  fuelProperties, TripComputer, correctionFromFillUp, suggestCorrection, CORRECTION_MIN, CORRECTION_MAX,
  TRIP_SNAPSHOT_VERSION,
} from '../js/obd/fuel.js';

/** @param {number} actual @param {number} expected @param {number} [tol] */
function near(actual, expected, tol = 1e-9) {
  assert.ok(Number.isFinite(actual), `expected a finite number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tol, `expected ${expected} ± ${tol}, got ${actual}`);
}

/** Feeds samples every `stepMs` from t0 (inclusive) to t1 (inclusive). */
function drive(trip, { t0 = 0, t1, stepMs = 1000, ...fields }) {
  for (let t = t0; t <= t1; t += stepMs) trip.update({ t, ...fields });
}

describe('FUELS', () => {
  it('defines the five fuels with label, afr, density, unit and note', () => {
    assert.deepEqual(Object.keys(FUELS).sort(), ['etanol', 'flex', 'gasolina_c', 'gasolina_premium', 'gnv']);
    for (const [key, f] of Object.entries(FUELS)) {
      assert.equal(typeof f.label, 'string', key);
      assert.ok(f.label.length > 0, key);
      assert.equal(typeof f.note, 'string', key);
      assert.ok(Number.isFinite(f.afr) && f.afr > 0, key);
      assert.ok(Number.isFinite(f.densityKgL) && f.densityKgL > 0, key);
      assert.ok(f.unit === 'L' || f.unit === 'm³', key);
    }
    assert.ok(Object.isFrozen(FUELS));
    assert.ok(Object.isFrozen(FUELS.gasolina_c));
  });

  it('gasolina C (E30) has AFR 12.8–13.2 and a density of 0.74–0.77 kg/L', () => {
    assert.ok(FUELS.gasolina_c.afr >= 12.8 && FUELS.gasolina_c.afr <= 13.2, String(FUELS.gasolina_c.afr));
    assert.ok(FUELS.gasolina_c.densityKgL >= 0.74 && FUELS.gasolina_c.densityKgL <= 0.77);
    assert.match(FUELS.gasolina_c.label, /E30/);
    assert.equal(FUELS.gasolina_c.unit, 'L');
  });

  it('gasolina C is 70 % gasoline A + 30 % anhydrous ethanol by volume, computed by mass', () => {
    const c = FUEL_CONSTANTS;
    const mA = 0.7 * c.densityGasolineAKgL;
    const mE = 0.3 * c.densityAnhydrousEthanolKgL;
    near(FUELS.gasolina_c.densityKgL, mA + mE);
    const afrEac = c.ethanolMassFractionAnhydrous * c.afrEthanol; // water needs no air
    near(FUELS.gasolina_c.afr, (mA * c.afrGasolineA + mE * afrEac) / (mA + mE));
  });

  it('premium is E25: leaner stoichiometry than E30, density ≈ 0.754 kg/L', () => {
    assert.ok(FUELS.gasolina_premium.afr > FUELS.gasolina_c.afr);
    assert.ok(FUELS.gasolina_premium.afr >= 13 && FUELS.gasolina_premium.afr <= 13.4);
    near(FUELS.gasolina_premium.densityKgL, 0.75425, 1e-9);
    assert.match(FUELS.gasolina_premium.label, /E25/);
  });

  it('hydrated ethanol has AFR 8.2–8.7 and a density within the ANP limits (805.2–811.2 kg/m³)', () => {
    assert.ok(FUELS.etanol.afr >= 8.2 && FUELS.etanol.afr <= 8.7, String(FUELS.etanol.afr));
    assert.ok(FUELS.etanol.densityKgL >= 0.8052 && FUELS.etanol.densityKgL <= 0.8112);
    const w = FUEL_CONSTANTS.ethanolMassFractionHydrated;
    assert.ok(w >= 0.925 && w <= 0.946, 'ethanol mass fraction within ANP 92.5–94.6 % m/m');
    near(FUELS.etanol.afr, w * FUEL_CONSTANTS.afrEthanol);
  });

  it('pure-component assumptions are physically sensible', () => {
    const c = FUEL_CONSTANTS;
    assert.ok(c.afrGasolineA >= 14.6 && c.afrGasolineA <= 14.7);
    assert.ok(c.afrEthanol >= 8.95 && c.afrEthanol <= 9.05);
    assert.ok(c.densityGasolineAKgL >= 0.72 && c.densityGasolineAKgL <= 0.76);
    assert.ok(c.densityAnhydrousEthanolKgL >= 0.789 && c.densityAnhydrousEthanolKgL <= 0.7915);
    assert.equal(c.gasolinaCEthanolVol, 0.30);
    assert.equal(c.gasolinaPremiumEthanolVol, 0.25);
  });

  it('GNV is measured in m³ at 20 °C / 1 atm with ≈ 0.74 kg/m³', () => {
    assert.equal(FUELS.gnv.unit, 'm³');
    near(FUELS.gnv.kgPerUnit, 0.74, 1e-12);
    near(FUELS.gnv.densityKgL, 0.00074, 1e-12);
    assert.ok(FUELS.gnv.afr >= 15.5 && FUELS.gnv.afr <= 17.3);
    assert.match(FUEL_CONSTANTS.gnvReference, /20 °C/);
  });

  it('flex default is the 50/50 tank mix', () => {
    const mix = blendGasEthanol(0.5);
    near(FUELS.flex.afr, mix.afr);
    near(FUELS.flex.densityKgL, mix.densityKgL);
  });
});

describe('blendGasEthanol', () => {
  it('0 → gasolina C, 1 → hydrated ethanol', () => {
    near(blendGasEthanol(0).afr, FUELS.gasolina_c.afr);
    near(blendGasEthanol(0).densityKgL, FUELS.gasolina_c.densityKgL);
    near(blendGasEthanol(1).afr, FUELS.etanol.afr);
    near(blendGasEthanol(1).densityKgL, FUELS.etanol.densityKgL);
  });

  it('mixes by mass from volume fractions (no contraction)', () => {
    const s = 0.4;
    const mC = (1 - s) * FUELS.gasolina_c.densityKgL;
    const mE = s * FUELS.etanol.densityKgL;
    const r = blendGasEthanol(s);
    near(r.densityKgL, mC + mE);
    near(r.afr, (mC * FUELS.gasolina_c.afr + mE * FUELS.etanol.afr) / (mC + mE));
  });

  it('is monotonic: more ethanol → lower AFR, higher density', () => {
    let prev = blendGasEthanol(0);
    for (let s = 0.1; s <= 1.0001; s += 0.1) {
      const cur = blendGasEthanol(s);
      assert.ok(cur.afr < prev.afr);
      assert.ok(cur.densityKgL > prev.densityKgL);
      prev = cur;
    }
  });

  it('clamps out-of-range shares and defaults invalid input to 0.5', () => {
    assert.deepEqual(blendGasEthanol(-3), blendGasEthanol(0));
    assert.deepEqual(blendGasEthanol(7), blendGasEthanol(1));
    assert.deepEqual(blendGasEthanol(NaN), blendGasEthanol(0.5));
    assert.deepEqual(blendGasEthanol(/** @type {any} */ ('0.3')), blendGasEthanol(0.5));
    assert.deepEqual(blendGasEthanol(/** @type {any} */ (undefined)), blendGasEthanol(0.5));
  });
});

describe('fuelFromEthanolPercent (PID 0x52)', () => {
  it('maps the Brazilian pump fuels', () => {
    near(fuelFromEthanolPercent(30).afr, FUELS.gasolina_c.afr);
    near(fuelFromEthanolPercent(30).densityKgL, FUELS.gasolina_c.densityKgL);
    near(fuelFromEthanolPercent(25).afr, FUELS.gasolina_premium.afr);
    near(fuelFromEthanolPercent(100).afr, FUELS.etanol.afr);
    near(fuelFromEthanolPercent(100).densityKgL, FUELS.etanol.densityKgL);
    near(fuelFromEthanolPercent(0).afr, FUEL_CONSTANTS.afrGasolineA);
    near(fuelFromEthanolPercent(0).densityKgL, FUEL_CONSTANTS.densityGasolineAKgL);
  });

  it('above 30 % it is the gasolina C + hydrated ethanol tank mix', () => {
    const r = fuelFromEthanolPercent(65);
    const b = blendGasEthanol(0.5);
    near(r.afr, b.afr);
    near(r.densityKgL, b.densityKgL);
  });

  it('is continuous around 30 % and monotonic', () => {
    assert.ok(Math.abs(fuelFromEthanolPercent(29.99).afr - fuelFromEthanolPercent(30.01).afr) < 0.01);
    let prev = fuelFromEthanolPercent(0).afr;
    for (let p = 5; p <= 100; p += 5) {
      const cur = fuelFromEthanolPercent(p).afr;
      assert.ok(cur < prev, `AFR should drop at ${p} %`);
      prev = cur;
    }
  });

  it('clamps and tolerates garbage', () => {
    assert.deepEqual(fuelFromEthanolPercent(-10), fuelFromEthanolPercent(0));
    assert.deepEqual(fuelFromEthanolPercent(140), fuelFromEthanolPercent(100));
    const fallback = fuelFromEthanolPercent(/** @type {any} */ (null));
    near(fallback.afr, FUELS.gasolina_c.afr);
    near(fuelFromEthanolPercent(NaN).densityKgL, FUELS.gasolina_c.densityKgL);
  });
});

describe('airMassFromMap (speed-density)', () => {
  it('matches the formula for 1.0 L / 3000 rpm / 60 kPa / 30 °C / VE 0.85', () => {
    const expected = 0.85 * (3000 / 120) * (60 * 1.0) / (8.314 * (30 + 273.15)) * 28.97;
    const actual = airMassFromMap({ rpm: 3000, mapKpa: 60, iatC: 30, displacementL: 1.0, ve: 0.85 });
    near(actual, expected, 1e-12);
    near(actual, 14.6552, 1e-4); // sanity: ≈ 14.66 g/s
  });

  it('uses VE 0.85 by default and scales linearly', () => {
    const base = { rpm: 2000, mapKpa: 50, iatC: 25, displacementL: 1.6 };
    near(airMassFromMap(base), airMassFromMap({ ...base, ve: 0.85 }));
    near(airMassFromMap({ ...base, ve: null }), airMassFromMap({ ...base, ve: 0.85 }));
    near(airMassFromMap({ ...base, rpm: 4000 }), 2 * airMassFromMap(base));
    near(airMassFromMap({ ...base, mapKpa: 100 }), 2 * airMassFromMap(base));
    near(airMassFromMap({ ...base, displacementL: 3.2 }), 2 * airMassFromMap(base));
  });

  it('returns 0 with the engine stopped and NaN for missing/invalid input (never throws)', () => {
    assert.equal(airMassFromMap({ rpm: 0, mapKpa: 95, iatC: 25, displacementL: 1 }), 0);
    assert.ok(Number.isNaN(airMassFromMap({ rpm: 800, mapKpa: 30, displacementL: 1 })));
    assert.ok(Number.isNaN(airMassFromMap({ rpm: 800, mapKpa: 30, iatC: 25, displacementL: 0 })));
    assert.ok(Number.isNaN(airMassFromMap({ rpm: -1, mapKpa: 30, iatC: 25, displacementL: 1 })));
    assert.ok(Number.isNaN(airMassFromMap({ rpm: 800, mapKpa: 30, iatC: -300, displacementL: 1 })));
    assert.ok(Number.isNaN(airMassFromMap(/** @type {any} */ (null))));
    assert.ok(Number.isNaN(airMassFromMap(/** @type {any} */ (undefined))));
    assert.ok(Number.isNaN(airMassFromMap(/** @type {any} */ ({ rpm: '800', mapKpa: 30, iatC: 25, displacementL: 1 }))));
  });
});

describe('fuelRateLph', () => {
  it('converts air mass flow to liters per hour', () => {
    const r = fuelRateLph({ mafGs: 10, afr: 14.7, densityKgL: 0.75 });
    near(r, 10 / 14.7 * 3600 / 750);
  });

  it('applies lambda and the correction factor', () => {
    const base = { mafGs: 12, afr: FUELS.gasolina_c.afr, densityKgL: FUELS.gasolina_c.densityKgL };
    const r1 = fuelRateLph(base);
    near(fuelRateLph({ ...base, lambda: 0.8 }), r1 / 0.8);
    near(fuelRateLph({ ...base, correction: 1.1 }), r1 * 1.1);
    near(fuelRateLph({ ...base, lambda: 0, correction: -2 }), r1); // invalid → 1
  });

  it('returns NaN for invalid input', () => {
    assert.ok(Number.isNaN(fuelRateLph({ mafGs: -1, afr: 14.7, densityKgL: 0.75 })));
    assert.ok(Number.isNaN(fuelRateLph({ mafGs: 5, afr: 0, densityKgL: 0.75 })));
    assert.ok(Number.isNaN(fuelRateLph({ mafGs: 5, afr: 14.7 })));
    assert.ok(Number.isNaN(fuelRateLph(/** @type {any} */ (null))));
  });
});

describe('fuelProperties', () => {
  it('resolves fixed fuels and the flex mix', () => {
    assert.equal(fuelProperties({ fuel: 'etanol' }).afr, FUELS.etanol.afr);
    assert.equal(fuelProperties({ fuel: 'gnv' }).unit, 'm³');
    near(fuelProperties({ fuel: 'flex', ethanolShare: 0.2 }).afr, blendGasEthanol(0.2).afr);
    assert.equal(fuelProperties({ fuel: 'diesel' }).key, 'flex');
    assert.equal(fuelProperties(undefined).key, 'flex');
  });
});

describe('TripComputer', () => {
  const baseConfig = { fuel: 'gasolina_c', displacementL: 1.0, ve: 0.85, correction: 1, pricePerUnit: 6.5 };

  it('integrates 60 s at 60 km/h into 1.0 km', () => {
    const trip = new TripComputer(baseConfig);
    drive(trip, { t1: 60000, speedKmh: 60 });
    const s = trip.state;
    near(s.distanceKm, 1.0, 1e-9);
    near(s.durationS, 60, 1e-9);
    assert.equal(s.gaps, 0);
  });

  it('integrates with trapezoids (linear acceleration)', () => {
    const trip = new TripComputer(baseConfig);
    for (let i = 0; i <= 10; i++) trip.update({ t: i * 1000, speedKmh: i * 10 }); // 0 → 100 km/h
    near(trip.state.distanceKm, (50 * 10) / 3600, 1e-12); // mean 50 km/h for 10 s
  });

  it('skips gaps longer than 5 s', () => {
    const trip = new TripComputer(baseConfig);
    drive(trip, { t0: 0, t1: 10000, speedKmh: 36 });
    drive(trip, { t0: 20000, t1: 30000, speedKmh: 36 }); // 10 s without data in between
    const s = trip.state;
    near(s.durationS, 20, 1e-9);
    near(s.distanceKm, 0.2, 1e-9); // 20 s at 36 km/h
    assert.equal(s.gaps, 1);
  });

  it('ignores duplicate and out-of-order timestamps', () => {
    const trip = new TripComputer(baseConfig);
    trip.update({ t: 0, speedKmh: 60 });
    trip.update({ t: 1000, speedKmh: 60 });
    trip.update({ t: 1000, speedKmh: 200 }); // duplicate
    trip.update({ t: 500, speedKmh: 200 }); // late sample
    trip.update({ t: 2000, speedKmh: 60 });
    near(trip.state.distanceKm, 60 * 2 / 3600, 1e-12);
    near(trip.state.durationS, 2, 1e-12);
  });

  it('starts a new segment when the clock jumps backwards', () => {
    const trip = new TripComputer(baseConfig);
    drive(trip, { t0: 100000, t1: 110000, speedKmh: 36 });
    drive(trip, { t0: 0, t1: 10000, speedKmh: 36 }); // clock reset
    near(trip.state.distanceKm, 0.2, 1e-9);
    assert.equal(trip.state.gaps, 1);
  });

  it('uses PID 5E when present (method pid5e) and integrates fuel', () => {
    const trip = new TripComputer({ ...baseConfig, correction: 1.1 });
    drive(trip, { t1: 3600 * 1000, stepMs: 1000, speedKmh: 50, fuelRateLph: 4, mafGs: 99, rpm: 2000 });
    const s = trip.state;
    assert.equal(s.method, 'pid5e');
    near(s.fuelUsed, 4 * 1.1, 1e-6); // correction applies to every method
    near(s.instRatePerHour, 4.4, 1e-9);
    near(s.distanceKm, 50, 1e-6);
    near(s.avgKmPerUnit, 50 / 4.4, 1e-6);
    near(s.cost, 4.4 * 6.5, 1e-6);
    assert.equal(s.unit, 'L');
  });

  it('falls back to MAF and computes the expected rate', () => {
    const trip = new TripComputer(baseConfig);
    drive(trip, { t1: 60000, speedKmh: 72, mafGs: 8, rpm: 2200 });
    const lph = fuelRateLph({ mafGs: 8, afr: FUELS.gasolina_c.afr, densityKgL: FUELS.gasolina_c.densityKgL });
    const s = trip.state;
    assert.equal(s.method, 'maf');
    near(s.instRatePerHour, lph, 1e-9);
    near(s.fuelUsed, lph / 60, 1e-9);
    near(s.instKmPerUnit, 72 / lph, 1e-9);
    near(s.avgKmPerUnit, (72 / 60) / (lph / 60), 1e-9);
  });

  it('falls back to MAP + RPM + IAT (speed-density) with the configured displacement', () => {
    const trip = new TripComputer({ ...baseConfig, displacementL: 1.6, ve: 0.8 });
    drive(trip, { t1: 10000, speedKmh: 40, mapKpa: 45, rpm: 1800, iatC: 35 });
    const air = airMassFromMap({ rpm: 1800, mapKpa: 45, iatC: 35, displacementL: 1.6, ve: 0.8 });
    const lph = fuelRateLph({ mafGs: air, afr: FUELS.gasolina_c.afr, densityKgL: FUELS.gasolina_c.densityKgL });
    assert.equal(trip.state.method, 'map');
    near(trip.state.instRatePerHour, lph, 1e-9);
    near(trip.state.fuelUsed, lph * 10 / 3600, 1e-9);
  });

  it('has no method without MAF, PID 5E or the full MAP set', () => {
    const trip = new TripComputer(baseConfig);
    drive(trip, { t1: 10000, speedKmh: 40, mapKpa: 45, rpm: 1800 }); // no IAT
    const s = trip.state;
    assert.equal(s.method, null);
    assert.equal(s.instRatePerHour, null);
    assert.equal(s.instKmPerUnit, null);
    assert.equal(s.fuelUsed, 0);
    assert.equal(s.avgKmPerUnit, null);
    near(s.distanceKm, 40 * 10 / 3600, 1e-12);
  });

  it('holds slow PIDs (IAT) between polls', () => {
    const trip = new TripComputer(baseConfig);
    for (let t = 0; t <= 20000; t += 1000) {
      const sample = { t, speedKmh: 30, mapKpa: 40, rpm: 1500 };
      if (t % 10000 === 0) sample.iatC = 30; // IAT only every 10 s
      trip.update(sample);
    }
    assert.equal(trip.state.method, 'map');
    near(trip.state.durationS, 20, 1e-9);
    assert.ok(trip.state.fuelUsed > 0);
  });

  it('respects a forced method', () => {
    const trip = new TripComputer({ ...baseConfig, method: 'maf' });
    drive(trip, { t1: 5000, speedKmh: 30, fuelRateLph: 3, mafGs: 5, rpm: 1500 });
    assert.equal(trip.state.method, 'maf');
  });

  it('counts idle fuel and reports null economy below 3 km/h', () => {
    const trip = new TripComputer(baseConfig);
    drive(trip, { t1: 60000, speedKmh: 0, fuelRateLph: 0.8, rpm: 800 });
    const s = trip.state;
    near(s.fuelUsed, 0.8 / 60, 1e-9);
    near(s.idleFuelUsed, s.fuelUsed, 1e-12);
    near(s.idleTimeS, 60, 1e-9);
    assert.equal(s.instKmPerUnit, null);
    near(s.instRatePerHour, 0.8, 1e-9);
    assert.equal(s.avgKmPerUnit, null); // no distance yet
  });

  it('treats RPM 0 as engine off and fuel cut-off as zero flow', () => {
    const off = new TripComputer(baseConfig);
    drive(off, { t1: 10000, speedKmh: 0, mafGs: 0.6, rpm: 0 });
    assert.equal(off.state.fuelUsed, 0);
    assert.equal(off.state.idleTimeS, 0);

    const coast = new TripComputer(baseConfig);
    drive(coast, { t1: 10000, speedKmh: 60, mafGs: 4, rpm: 1800, fuelCut: true });
    assert.equal(coast.state.fuelUsed, 0);
    assert.equal(coast.state.instKmPerUnit, 99.9); // capped "infinite" economy
  });

  it('smooths the instantaneous rate with an EMA (≈ 2 s)', () => {
    const trip = new TripComputer(baseConfig);
    drive(trip, { t1: 10000, speedKmh: 50, fuelRateLph: 2 });
    trip.update({ t: 11000, speedKmh: 50, fuelRateLph: 12 });
    const r = trip.state.instRatePerHour;
    near(r, 2 + (1 - Math.exp(-0.5)) * 10, 1e-9);
    assert.ok(r > 2 && r < 12);
  });

  it('uses the ECU ethanol % for flex and GNV units in m³', () => {
    const flex = new TripComputer({ ...baseConfig, fuel: 'flex', ethanolShare: 0.5 });
    drive(flex, { t1: 3600000, stepMs: 2000, speedKmh: 60, mafGs: 10, rpm: 2000, ethanolPct: 100 });
    const pure = fuelRateLph({ mafGs: 10, afr: FUELS.etanol.afr, densityKgL: FUELS.etanol.densityKgL });
    near(flex.state.fuelUsed, pure, 1e-6);

    const gnv = new TripComputer({ ...baseConfig, fuel: 'gnv', pricePerUnit: 4.99 });
    drive(gnv, { t1: 3600000, stepMs: 2000, speedKmh: 60, mafGs: 10, rpm: 2000, fuelRateLph: 50 });
    const s = gnv.state;
    assert.equal(s.unit, 'm³');
    assert.equal(s.method, 'maf'); // PID 5E is ignored on GNV
    const m3h = 10 / FUELS.gnv.afr * 3600 / 1000 / FUELS.gnv.kgPerUnit;
    near(s.fuelUsed, m3h, 1e-6);
    near(s.avgKmPerUnit, 60 / m3h, 1e-6);
    near(s.cost, m3h * 4.99, 1e-6);
  });

  it('reset() clears totals; setConfig() resets fuel totals only when the unit changes', () => {
    const trip = new TripComputer(baseConfig);
    drive(trip, { t1: 10000, speedKmh: 36, fuelRateLph: 3 });
    assert.ok(trip.state.fuelUsed > 0);
    trip.setConfig({ fuel: 'etanol', pricePerUnit: 4.2 });
    assert.ok(trip.state.fuelUsed > 0, 'same unit keeps the totals');
    assert.equal(trip.config.fuel, 'etanol');
    near(trip.state.cost, trip.state.fuelUsed * 4.2, 1e-12);
    trip.setConfig({ fuel: 'gnv' });
    assert.equal(trip.state.fuelUsed, 0);
    assert.equal(trip.state.unit, 'm³');
    near(trip.state.distanceKm, 0.1, 1e-9, 'distance survives the unit change');
    trip.reset();
    assert.equal(trip.state.distanceKm, 0);
    assert.equal(trip.state.durationS, 0);
    assert.equal(trip.state.method, null);
  });

  it('ignores invalid config values', () => {
    const trip = new TripComputer({ fuel: 'diesel', displacementL: -1, ve: 'x', correction: 0, pricePerUnit: -5 });
    const c = trip.config;
    assert.equal(c.fuel, 'flex');
    assert.equal(c.displacementL, 1);
    assert.equal(c.ve, 0.85);
    assert.equal(c.correction, 1);
    assert.equal(c.pricePerUnit, null);
    assert.equal(trip.state.cost, null);
    trip.setConfig(/** @type {any} */ (null));
    assert.equal(trip.config.fuel, 'flex');
  });

  it('never throws or produces NaN with garbage samples', () => {
    const trip = new TripComputer(baseConfig);
    const garbage = [null, undefined, 42, 'x', {}, { t: NaN }, { t: '1000' }, { t: Infinity },
      { t: 1000, speedKmh: -5, mafGs: 'a', rpm: 1e9, lambda: 0 },
      { t: 2000, speedKmh: NaN, mafGs: -3, mapKpa: 9999, iatC: 500, fuelRateLph: -1, ethanolPct: 300 },
      { t: 3000, speedKmh: 10, mafGs: 2, rpm: 900, lambda: 7 }];
    for (const g of garbage) trip.update(/** @type {any} */ (g));
    for (const [key, v] of Object.entries(trip.state)) {
      if (typeof v === 'number') assert.ok(Number.isFinite(v), `${key} = ${v}`);
    }
  });
});

describe('correctionFromFillUp', () => {
  it('computes the new multiplier from estimated vs actual fuel', () => {
    assert.equal(correctionFromFillUp({ estimated: 40, actual: 44 }), 1.1);
    assert.equal(correctionFromFillUp({ estimated: 40, actual: 44, current: 1.1 }), 1.21);
    assert.equal(correctionFromFillUp({ estimated: 50, actual: 45 }), 0.9);
  });

  it('clamps to 0.5–2 and returns the current value for invalid input', () => {
    assert.equal(correctionFromFillUp({ estimated: 10, actual: 400 }), 2);
    assert.equal(correctionFromFillUp({ estimated: 400, actual: 10 }), 0.5);
    assert.equal(correctionFromFillUp({ estimated: 0, actual: 10 }), 1);
    assert.equal(correctionFromFillUp({ estimated: 30, actual: -1, current: 1.05 }), 1.05);
    assert.equal(correctionFromFillUp(/** @type {any} */ (null)), 1);
  });
});

describe('correction bounds and suggestCorrection', () => {
  it('exports the bounds the trip computer and the fill-up helpers clamp to (0.5–2)', () => {
    assert.equal(CORRECTION_MIN, 0.5);
    assert.equal(CORRECTION_MAX, 2);
    assert.equal(new TripComputer({ correction: 0.1 }).config.correction, CORRECTION_MIN);
    assert.equal(new TripComputer({ correction: 9 }).config.correction, CORRECTION_MAX);
    assert.equal(correctionFromFillUp({ estimated: 1, actual: 1000 }), CORRECTION_MAX);
    assert.equal(correctionFromFillUp({ estimated: 1000, actual: 1 }), CORRECTION_MIN);
  });

  it('returns the raw factor, the clamped value and whether the raw factor is in range', () => {
    assert.deepEqual(suggestCorrection({ estimated: 40, actual: 44 }), { raw: 44 / 40, value: 1.1, inRange: true });
    assert.deepEqual(suggestCorrection({ estimated: 10, actual: 35 }), { raw: 3.5, value: CORRECTION_MAX, inRange: false });
    const low = suggestCorrection({ estimated: 50, actual: 12, current: 1.2 });
    near(low.raw, 1.2 * 12 / 50, 1e-12);
    assert.equal(low.value, CORRECTION_MIN);
    assert.equal(low.inRange, false);
    // Factors the UI used to accept (0.3–3) but the trip computer would clamp are flagged.
    assert.equal(suggestCorrection({ estimated: 40, actual: 100 }).inRange, false); // 2.5
    assert.equal(suggestCorrection({ estimated: 40, actual: 16 }).inRange, false); // 0.4
    // The bounds themselves are in range.
    assert.deepEqual(suggestCorrection({ estimated: 20, actual: 40 }), { raw: 2, value: 2, inRange: true });
    assert.deepEqual(suggestCorrection({ estimated: 40, actual: 20 }), { raw: 0.5, value: 0.5, inRange: true });
  });

  it('multiplies by the current factor (clamped like the applied one); value has 4 decimals, raw is exact', () => {
    const r = suggestCorrection({ estimated: 40, actual: 44, current: 1.1 });
    near(r.raw, 1.21, 1e-12);
    assert.equal(r.value, 1.21);
    assert.equal(r.inRange, true);
    // A stored factor above the bounds (older versions accepted up to 3) acts as the clamped one.
    assert.equal(suggestCorrection({ estimated: 40, actual: 40, current: 3 }).raw, CORRECTION_MAX);
    assert.equal(suggestCorrection({ estimated: 30, actual: 31 }).value, 1.0333);
    assert.equal(suggestCorrection({ estimated: 30, actual: 31 }).raw, 31 / 30);
    assert.deepEqual(suggestCorrection({ estimated: 40, actual: 44, current: -1 }), { raw: 44 / 40, value: 1.1, inRange: true },
      'invalid current → 1');
  });

  it('invalid amounts give raw null, keep the current factor and are not in range', () => {
    const cases = [{ estimated: 0, actual: 10 }, { estimated: 10, actual: 0 }, { estimated: -5, actual: 10 },
      { estimated: NaN, actual: 10 }, { estimated: 10, actual: Infinity }, { estimated: '40', actual: 44 }, {}];
    for (const p of cases) {
      assert.deepEqual(suggestCorrection(/** @type {any} */ (p)), { raw: null, value: 1, inRange: false }, JSON.stringify(p));
    }
    assert.deepEqual(suggestCorrection({ estimated: 0, actual: 10, current: 1.05 }), { raw: null, value: 1.05, inRange: false });
    assert.deepEqual(suggestCorrection(/** @type {any} */ (null)), { raw: null, value: 1, inRange: false });
  });

  it('agrees with correctionFromFillUp', () => {
    const cases = [{ estimated: 40, actual: 44 }, { estimated: 40, actual: 44, current: 1.1 }, { estimated: 10, actual: 400 },
      { estimated: 400, actual: 10 }, { estimated: 0, actual: 10 }, { estimated: 30, actual: -1, current: 1.05 },
      { estimated: 33.3, actual: 35.17, current: 0.97 }];
    for (const p of cases) assert.equal(correctionFromFillUp(p), suggestCorrection(p).value, JSON.stringify(p));
  });
});

describe('TripComputer snapshot / restore (trip across app restarts)', () => {
  const cfg = { fuel: 'gasolina_c', displacementL: 1.0, ve: 0.85, correction: 1, pricePerUnit: 6.5 };
  const day1 = new Date(2026, 11, 1, 8, 0, 0).getTime();
  const DAY_MS = 24 * 3600 * 1000;

  /** 10 min at 60 km/h, then 1 min idling, from sample time `t0` (MAF method). */
  function driveDay(trip, t0) {
    drive(trip, { t0, t1: t0 + 600000, speedKmh: 60, mafGs: 8, rpm: 2200 });
    drive(trip, { t0: t0 + 601000, t1: t0 + 660000, speedKmh: 0, mafGs: 2, rpm: 800 });
  }

  it('snapshot() is a JSON-serializable copy of the totals with a version and startedAt', () => {
    const trip = new TripComputer(cfg, { now: () => day1 });
    assert.equal(trip.state.startedAt, day1);
    driveDay(trip, 0);
    const snap = trip.snapshot();
    assert.deepEqual(Object.keys(snap).sort(), ['distanceKm', 'distanceWithFuelKm', 'durationS', 'fuelUsed', 'gaps',
      'idleFuelUsed', 'idleTimeS', 'method', 'startedAt', 'unit', 'version']);
    assert.equal(snap.version, TRIP_SNAPSHOT_VERSION);
    assert.equal(snap.version, 1);
    assert.equal(snap.startedAt, day1);
    assert.equal(snap.unit, 'L');
    assert.equal(snap.method, 'maf');
    const st = trip.state;
    for (const k of ['durationS', 'distanceKm', 'fuelUsed', 'idleFuelUsed', 'idleTimeS', 'gaps']) assert.equal(snap[k], st[k], k);
    near(snap.distanceWithFuelKm, snap.distanceKm, 1e-12);
    assert.ok(snap.idleFuelUsed > 0 && snap.idleTimeS > 0);
    assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
    assert.notEqual(trip.snapshot(), snap, 'a new object every time');
  });

  it('restore() continues the trip in a new instance: a tank can span several app sessions', () => {
    const first = new TripComputer(cfg, { now: () => day1 });
    driveDay(first, 0);
    const saved = JSON.stringify(first.snapshot()); // e.g. kept in localStorage

    // Next day the app starts again (new instance, sample clock restarted from another origin).
    const second = new TripComputer(cfg, { now: () => day1 + DAY_MS });
    assert.equal(second.restore(JSON.parse(saved)), true);
    const restored = second.state;
    const one = first.state;
    assert.equal(restored.startedAt, day1, 'startedAt is the original trip start');
    for (const k of ['durationS', 'distanceKm', 'fuelUsed', 'avgKmPerUnit', 'idleFuelUsed', 'idleTimeS', 'gaps', 'cost']) {
      assert.equal(restored[k], one[k], k);
    }
    assert.equal(restored.instRatePerHour, null, 'no instantaneous figures come from a snapshot');
    assert.equal(restored.instKmPerUnit, null);
    assert.equal(restored.method, null, 'the method is reported only with a fresh rate');
    assert.deepEqual(second.snapshot(), JSON.parse(saved), 'snapshot() right after restore() round-trips');

    driveDay(second, 5000000);
    const two = second.state;
    near(two.durationS, 2 * one.durationS, 1e-9);
    near(two.distanceKm, 2 * one.distanceKm, 1e-9);
    near(two.fuelUsed, 2 * one.fuelUsed, 1e-9);
    near(two.idleFuelUsed, 2 * one.idleFuelUsed, 1e-9);
    near(two.idleTimeS, 2 * one.idleTimeS, 1e-9);
    near(two.avgKmPerUnit, one.avgKmPerUnit, 1e-9);
    assert.equal(two.method, 'maf');
    assert.equal(two.gaps, 0, 'the time the app was closed is not a data gap');
    assert.equal(two.startedAt, day1);
    // Fill-up calibration: the pumped liters are compared with the fuel of the whole tank.
    assert.equal(suggestCorrection({ estimated: two.fuelUsed, actual: two.fuelUsed * 1.1 }).value, 1.1);
  });

  it('the first sample after restore() does not integrate the time the app was closed', () => {
    const trip = new TripComputer(cfg);
    drive(trip, { t1: 10000, speedKmh: 36, mafGs: 5, rpm: 1500 });
    const snap = trip.snapshot();
    const next = new TripComputer(cfg);
    assert.equal(next.restore(snap), true);
    const later = 10000 + 3 * 3600 * 1000; // same sample clock, 3 h later
    next.update({ t: later, speedKmh: 36, mafGs: 5, rpm: 1500 });
    assert.deepEqual(next.snapshot(), snap, 'nothing integrated and no gap counted');
    next.update({ t: later + 1000, speedKmh: 36, mafGs: 5, rpm: 1500 });
    near(next.state.durationS, snap.durationS + 1, 1e-9);
    near(next.state.distanceKm, snap.distanceKm + 0.01, 1e-12);
    assert.ok(next.state.fuelUsed > snap.fuelUsed);
  });

  it('restore() on a running trip replaces the totals and drops the previous sample', () => {
    const a = new TripComputer(cfg, { now: () => day1 });
    drive(a, { t1: 60000, speedKmh: 60, mafGs: 8, rpm: 2200 });
    const b = new TripComputer(cfg);
    drive(b, { t1: 5000, speedKmh: 36, mafGs: 5, rpm: 1500 });
    assert.equal(b.restore(a.snapshot()), true);
    assert.deepEqual(b.snapshot(), a.snapshot());
    assert.equal(b.state.instRatePerHour, null);
    b.update({ t: 6000, speedKmh: 36, mafGs: 5, rpm: 1500 }); // 1 s after b's last sample: not integrated
    assert.deepEqual(b.snapshot(), a.snapshot());
    b.update({ t: 7000, speedKmh: 36, mafGs: 5, rpm: 1500 });
    near(b.state.durationS, 61, 1e-9);
  });

  it('keeps the current configuration (price, correction) when restoring', () => {
    const trip = new TripComputer(cfg);
    drive(trip, { t1: 60000, speedKmh: 60, mafGs: 8, rpm: 2200 });
    const snap = trip.snapshot();
    const pricier = new TripComputer({ ...cfg, pricePerUnit: 7, correction: 1.2 });
    assert.equal(pricier.restore(snap), true);
    near(pricier.state.cost, snap.fuelUsed * 7, 1e-12);
    assert.equal(pricier.config.pricePerUnit, 7);
    assert.equal(pricier.config.correction, 1.2);
  });

  it('a snapshot taken with another fuel unit restores time and distance but not the fuel totals', () => {
    const gas = new TripComputer(cfg, { now: () => day1 });
    driveDay(gas, 0);
    const snap = gas.snapshot();
    const gnv = new TripComputer({ ...cfg, fuel: 'gnv' });
    assert.equal(gnv.restore(snap), true);
    const s = gnv.state;
    assert.equal(s.unit, 'm³');
    assert.equal(s.distanceKm, snap.distanceKm);
    assert.equal(s.durationS, snap.durationS);
    assert.equal(s.startedAt, day1);
    assert.equal(s.fuelUsed, 0);
    assert.equal(s.idleFuelUsed, 0);
    assert.equal(s.idleTimeS, 0);
    assert.equal(s.avgKmPerUnit, null);
    const back = gnv.snapshot();
    assert.equal(back.unit, 'm³');
    assert.equal(back.distanceWithFuelKm, 0);
    assert.equal(back.method, null);
    // Same unit (gasolina → etanol, both in liters): the fuel totals are kept, as setConfig() does.
    const eth = new TripComputer({ ...cfg, fuel: 'etanol' });
    assert.equal(eth.restore(snap), true);
    assert.equal(eth.state.fuelUsed, snap.fuelUsed);
  });

  it('rejects invalid snapshots and changes nothing', () => {
    const trip = new TripComputer(cfg, { now: () => day1 });
    drive(trip, { t1: 10000, speedKmh: 36, mafGs: 5, rpm: 1500 });
    const good = trip.snapshot();
    const { version: _v, ...noVersion } = good;
    const { distanceWithFuelKm: _d, ...noDistanceWithFuel } = good;
    const bad = [
      null, undefined, 42, 'x', [], [good], {}, noVersion, noDistanceWithFuel,
      { ...good, version: 0 }, { ...good, version: 2 }, { ...good, version: '1' }, { ...good, version: 1.5 },
      { ...good, unit: 'gal' }, { ...good, unit: undefined },
      { ...good, fuelUsed: -0.1 }, { ...good, distanceKm: NaN }, { ...good, durationS: Infinity },
      { ...good, startedAt: '2026-12-01' }, { ...good, startedAt: -1 }, { ...good, startedAt: null },
      { ...good, gaps: 1.5 }, { ...good, gaps: -1 }, { ...good, idleTimeS: null }, { ...good, fuelUsed: '0.1' },
      { ...good, idleFuelUsed: good.fuelUsed + 1 }, { ...good, idleTimeS: good.durationS + 1 },
      { ...good, distanceWithFuelKm: good.distanceKm + 1 },
      JSON.parse(JSON.stringify({ ...good, fuelUsed: NaN })), // NaN is saved as null in JSON
    ];
    for (const b of bad) {
      assert.equal(trip.restore(/** @type {any} */ (b)), false, JSON.stringify(b));
      assert.deepEqual(trip.snapshot(), good);
    }
    trip.update({ t: 11000, speedKmh: 36, mafGs: 5, rpm: 1500 }); // the previous sample was kept
    near(trip.state.durationS, 11, 1e-9);
  });

  it('accepts an empty trip and an unknown method (stored as null)', () => {
    const empty = new TripComputer(cfg, { now: () => day1 }).snapshot();
    const trip = new TripComputer(cfg);
    drive(trip, { t1: 10000, speedKmh: 36, mafGs: 5, rpm: 1500 });
    assert.equal(trip.restore(empty), true);
    assert.deepEqual(trip.snapshot(), empty);
    assert.equal(trip.state.distanceKm, 0);
    assert.equal(trip.restore({ ...empty, method: 'magic' }), true);
    assert.equal(trip.snapshot().method, null);
    assert.equal(trip.restore({ ...empty, method: 'pid5e' }), true);
    assert.equal(trip.snapshot().method, 'pid5e');
  });

  it('reset() starts a new trip with a new startedAt; the default clock is Date.now', () => {
    let clock = day1;
    const trip = new TripComputer(cfg, { now: () => clock });
    drive(trip, { t1: 10000, speedKmh: 36 });
    clock = day1 + 3 * DAY_MS;
    trip.reset();
    assert.equal(trip.state.startedAt, day1 + 3 * DAY_MS);
    assert.equal(trip.snapshot().startedAt, day1 + 3 * DAY_MS);
    assert.equal(trip.state.distanceKm, 0);

    const before = Date.now();
    const real = new TripComputer(cfg);
    const after = Date.now();
    assert.ok(real.state.startedAt >= before && real.state.startedAt <= after);
    const broken = new TripComputer(cfg, { now: () => NaN });
    assert.ok(Number.isFinite(broken.state.startedAt) && broken.state.startedAt >= before);
  });
});
