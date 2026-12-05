/**
 * @file Fuel properties of Brazilian fuels and an on-board trip computer
 * (fuel consumption estimated from OBD-II data).
 *
 * Pure module: no DOM, no `navigator`, no `window` — runs in Node 24 and in the browser.
 *
 * ---------------------------------------------------------------------------------------------
 * Research notes (checked December 2026). All densities are at 20 °C.
 * ---------------------------------------------------------------------------------------------
 * Blend mandates
 *   - Gasolina C (comum/aditivada) = gasoline A + 30 % (v/v) anhydrous ethanol (EAC) since
 *     2025-08-01 (CNPE Resolution nº 9 of 2025-06-25, under Law 14.993/2024 "Combustível do
 *     Futuro"; previously E27). Premium gasoline kept 25 % (E25).
 *     Source: Agência Gov, "E30 e B15 entram em vigor em todo o Brasil" (2025-08-01).
 *
 * Ethanol specification — ANP Resolution nº 907/2022, Annex, Table 1 (producer limits):
 *   - EAC (anhydrous, blended into gasoline): density <= 791.5 kg/m³, alcohol content
 *     >= 99.3 % m/m, water <= 0.7 % m/m.
 *   - EHC (hydrated, sold at the pump as "etanol"): density 805.2–811.2 kg/m³, alcohol content
 *     92.5–94.6 % m/m (°INPM), ethanol >= 94.5 % v/v, water <= 7.5 % m/m.
 *   - EHCP (premium hydrated): 799.7–802.8 kg/m³, 95.5–96.5 % m/m.
 *   (The older ANP 7/2011 spec was 92.6–93.8 % m/m — the "~93.8 %" sometimes quoted.)
 *
 * Average densities — ANP Anuário Estatístico 2026, "Fatores de conversão, densidades e poderes
 * caloríficos inferiores" (source EPE/Balanço Energético Nacional, 2025 averages, 20 °C and 1 atm):
 *   gasoline A 0.742 t/m³, gasoline C 0.754 t/m³, anhydrous ethanol 0.791 t/m³,
 *   hydrated ethanol 0.809 t/m³, dry natural gas 0.74 kg/m³.
 *
 * Values used here
 *   - Gasoline A: density 0.742 kg/L (EPE/BEN); stoichiometric AFR 14.7 (literature range
 *     14.6–14.7 for hydrocarbon gasoline, depends on the H/C ratio: CH1.87 → 14.6).
 *   - Pure ethanol: AFR 9.0 (C2H5OH + 3 O2 → 2 CO2 + 3 H2O with 23.1–23.2 % O2 by mass in air
 *     gives 8.98–9.01).
 *   - EAC: density 0.791 kg/L (EPE/BEN), 99.5 % m/m ethanol (the ANP density↔alcohol relation
 *     gives ~99.45 % for 791.0 kg/m³) → AFR 0.995 × 9.0 = 8.955.
 *   - EHC: density 0.809 kg/L (EPE/BEN), 93.3 % m/m ethanol (consistent with 809 kg/m³ by
 *     interpolating the ANP limits 811.2 ↔ 92.5 % and 805.2 ↔ 94.6 %) → AFR 0.933 × 9.0 = 8.40.
 *   - Water contributes mass but needs no air (AFR 0).
 *   - Blends are computed BY MASS from volume fractions, ignoring the small volume change on
 *     mixing:  m_i = V_i · ρ_i,  ρ_mix = Σ m_i / Σ V_i,  AFR_mix = Σ (m_i · AFR_i) / Σ m_i.
 *     Gasoline C (E30): ρ = 0.7567 kg/L, AFR ≈ 12.90. Premium (E25): ρ = 0.75425 kg/L (exactly
 *     the value ANP published for E25 gasoline C in 2017), AFR ≈ 13.19.
 *   - GNV (natural gas): sold per m³ at the reference conditions used by ANP, 20 °C and
 *     101.325 kPa (1 atm); density 0.74 kg/m³ (EPE/BEN). Pure methane has AFR 17.2, but the gas
 *     distributed in Brazil (methane >= 85 % mol per ANP Res. 16/2008, typically ~89–90 % CH4,
 *     ~6–7 % C2H6, ~1 % C3H8, ~3 % N2+CO2; molar mass ≈ 17.8 g/mol, which is exactly what a density
 *     of 0.74 kg/m³ at 20 °C/1 atm implies) needs ≈ 16.0–16.6 kg of air per kg. We use 16.2,
 *     consistent with the 0.74 kg/m³ density. Using 17.2 together with 0.74 kg/m³ would
 *     underestimate the gas volume by about 6 %.
 *
 * Air mass by speed-density (no MAF sensor), 4-stroke engine:
 *   m_air [g/s] = VE · (rpm / 120) · (MAP[kPa] · Vd[L]) / (8.314 · T[K]) · 28.97
 *   (kPa·L = J, so MAP·Vd / (R·T) is mol of air per intake cycle; rpm/120 = cycles per second.)
 * Fuel volume rate:
 *   L/h = m_air / (AFR · λ) · 3600 / (ρ[kg/L] · 1000) · correction
 * ---------------------------------------------------------------------------------------------
 */

/** Stoichiometric AFR of hydrocarbon gasoline A (kg air / kg fuel). */
const AFR_GASOLINE_A = 14.7;
/** Stoichiometric AFR of pure ethanol (kg air / kg ethanol). */
const AFR_ETHANOL = 9.0;
/** Gasoline A density at 20 °C, kg/L (EPE/BEN). */
const DENSITY_GASOLINE_A_KGL = 0.742;
/** Anhydrous ethanol (EAC) density at 20 °C, kg/L (EPE/BEN). */
const DENSITY_EAC_KGL = 0.791;
/** Hydrated ethanol (EHC) density at 20 °C, kg/L (EPE/BEN). */
const DENSITY_EHC_KGL = 0.809;
/** Ethanol mass fraction of EAC (rest is water). */
const ETHANOL_MASS_FRACTION_EAC = 0.995;
/** Ethanol mass fraction of EHC (rest is water). */
const ETHANOL_MASS_FRACTION_EHC = 0.933;
/** Anhydrous ethanol share (v/v) of gasolina C since 2025-08-01 (E30). */
const GASOLINA_C_ETHANOL_VOL = 0.30;
/** Anhydrous ethanol share (v/v) of premium gasoline (E25). */
const GASOLINA_PREMIUM_ETHANOL_VOL = 0.25;
/** Natural gas density at 20 °C and 101.325 kPa, kg/m³ (EPE/BEN). */
const GNV_DENSITY_KG_M3 = 0.74;
/** Stoichiometric AFR of the natural gas distributed in Brazil (see notes above). */
const AFR_GNV = 16.2;
/** Universal gas constant, J/(mol·K) — value used by the speed-density formula. */
const R_GAS = 8.314;
/** Molar mass of dry air, g/mol — value used by the speed-density formula. */
const M_AIR = 28.97;
/** Default volumetric efficiency for speed-density. */
const DEFAULT_VE = 0.85;
/** Default share of hydrated ethanol in a flex tank (matches the settings default). */
const DEFAULT_ETHANOL_SHARE = 0.5;

// Trip computer tuning.
/** Intervals longer than this are gaps and are not integrated (ms). */
const GAP_MS = 5000;
/** EMA time constant of the instantaneous figures (s). */
const EMA_TAU_S = 2;
/** Below this speed the instantaneous economy is null (show the hourly rate instead). */
const MIN_SPEED_ECONOMY_KMH = 3;
/** Both ends of an interval below this speed (with fuel flowing) count as idling. */
const IDLE_SPEED_KMH = 1;
/** RPM below this means the engine is off: no fuel. */
const ENGINE_OFF_RPM = 50;
/** Upper bound of the instantaneous economy (coasting with fuel cut-off reads as this). */
const MAX_INST_ECONOMY = 99.9;

/**
 * Lowest accepted fuel-estimate correction factor (fill-up calibration). The trip computer, the
 * calibration helpers and the settings clamp the factor to CORRECTION_MIN..CORRECTION_MAX; the UI
 * should validate user input against the same bounds.
 */
export const CORRECTION_MIN = 0.5;
/** Highest accepted fuel-estimate correction factor (see {@link CORRECTION_MIN}). */
export const CORRECTION_MAX = 2;

/** Current version of the {@link TripComputer#snapshot} format. */
export const TRIP_SNAPSHOT_VERSION = 1;

/**
 * How long a sample field stays valid when later samples omit it (ms). Slow PIDs (IAT,
 * ethanol %) are polled rarely, so they are held much longer than the fast ones.
 * @type {Readonly<Record<string, number>>}
 */
const HOLD_MS = Object.freeze({
  speedKmh: 5000,
  mafGs: 5000,
  mapKpa: 5000,
  rpm: 5000,
  fuelRateLph: 5000,
  lambda: 5000,
  iatC: 120000,
  ethanolPct: 600000,
});

/**
 * Plausible ranges; values outside are treated as garbage from the adapter and ignored.
 * @type {Readonly<Record<string, [number, number]>>}
 */
const SAMPLE_LIMITS = Object.freeze({
  speedKmh: [0, 400],
  mafGs: [0, 3000],
  mapKpa: [0, 800],
  rpm: [0, 20000],
  fuelRateLph: [0, 3300],
  lambda: [0.5, 2],
  iatC: [-60, 200],
  ethanolPct: [0, 100],
});

const SAMPLE_FIELDS = Object.freeze(Object.keys(SAMPLE_LIMITS));
const TRIP_METHODS = Object.freeze(['auto', 'pid5e', 'maf', 'map']);

/**
 * @param {unknown} v
 * @returns {v is number}
 */
function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 */
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Mixes components given by volume; properties computed by mass (volume contraction ignored).
 * @param {Array<{ vol: number, afr: number, densityKgL: number }>} parts
 * @returns {{ afr: number, densityKgL: number }}
 */
function mixByVolume(parts) {
  let mass = 0;
  let volume = 0;
  let air = 0;
  for (const p of parts) {
    if (!(p.vol > 0)) continue;
    const m = p.vol * p.densityKgL;
    mass += m;
    volume += p.vol;
    air += m * p.afr;
  }
  return { afr: air / mass, densityKgL: mass / volume };
}

const GASOLINE_A = Object.freeze({ afr: AFR_GASOLINE_A, densityKgL: DENSITY_GASOLINE_A_KGL });
const ANHYDROUS_ETHANOL = Object.freeze({
  afr: ETHANOL_MASS_FRACTION_EAC * AFR_ETHANOL,
  densityKgL: DENSITY_EAC_KGL,
});
const HYDRATED_ETHANOL = Object.freeze({
  afr: ETHANOL_MASS_FRACTION_EHC * AFR_ETHANOL,
  densityKgL: DENSITY_EHC_KGL,
});
const GASOLINA_C = Object.freeze(mixByVolume([
  { vol: 1 - GASOLINA_C_ETHANOL_VOL, ...GASOLINE_A },
  { vol: GASOLINA_C_ETHANOL_VOL, ...ANHYDROUS_ETHANOL },
]));
const GASOLINA_PREMIUM = Object.freeze(mixByVolume([
  { vol: 1 - GASOLINA_PREMIUM_ETHANOL_VOL, ...GASOLINE_A },
  { vol: GASOLINA_PREMIUM_ETHANOL_VOL, ...ANHYDROUS_ETHANOL },
]));

/**
 * Raw data behind {@link FUELS}, exposed for "about"/help screens and tests.
 * Densities in kg/L at 20 °C (GNV in kg/m³ at 20 °C and 101.325 kPa), AFR by mass.
 */
export const FUEL_CONSTANTS = Object.freeze({
  afrGasolineA: AFR_GASOLINE_A,
  afrEthanol: AFR_ETHANOL,
  afrGnv: AFR_GNV,
  densityGasolineAKgL: DENSITY_GASOLINE_A_KGL,
  densityAnhydrousEthanolKgL: DENSITY_EAC_KGL,
  densityHydratedEthanolKgL: DENSITY_EHC_KGL,
  ethanolMassFractionAnhydrous: ETHANOL_MASS_FRACTION_EAC,
  ethanolMassFractionHydrated: ETHANOL_MASS_FRACTION_EHC,
  gasolinaCEthanolVol: GASOLINA_C_ETHANOL_VOL,
  gasolinaPremiumEthanolVol: GASOLINA_PREMIUM_ETHANOL_VOL,
  gnvDensityKgM3: GNV_DENSITY_KG_M3,
  gnvReference: '20 °C e 101,325 kPa (1 atm)',
  defaultVe: DEFAULT_VE,
  defaultEthanolShare: DEFAULT_ETHANOL_SHARE,
});

/**
 * @typedef {Object} FuelDef
 * @property {string} label        pt-BR name for the UI
 * @property {number} afr          stoichiometric air-fuel ratio by mass (kg air / kg fuel)
 * @property {number} densityKgL   density in kg/L at 20 °C (GNV: kg per liter of gas at 20 °C, 1 atm)
 * @property {'L'|'m³'} unit       unit the fuel is sold in
 * @property {number} kgPerUnit    mass of one sale unit (kg/L for liquids, kg/m³ for GNV)
 * @property {string} note         pt-BR explanation of the assumptions
 */

/**
 * Fuels selectable in the trip computer. `flex` holds the 50/50 mix used when nothing better is
 * known; the actual flex mix comes from {@link blendGasEthanol} or {@link fuelFromEthanolPercent}.
 * @type {Readonly<Record<'gasolina_c'|'gasolina_premium'|'etanol'|'flex'|'gnv', Readonly<FuelDef>>>}
 */
export const FUELS = Object.freeze({
  gasolina_c: Object.freeze({
    label: 'Gasolina comum/aditivada (E30)',
    afr: GASOLINA_C.afr,
    densityKgL: GASOLINA_C.densityKgL,
    unit: 'L',
    kgPerUnit: GASOLINA_C.densityKgL,
    note: 'Gasolina C: 70% de gasolina A + 30% de etanol anidro (mistura obrigatória desde 01/08/2025).',
  }),
  gasolina_premium: Object.freeze({
    label: 'Gasolina premium (E25)',
    afr: GASOLINA_PREMIUM.afr,
    densityKgL: GASOLINA_PREMIUM.densityKgL,
    unit: 'L',
    kgPerUnit: GASOLINA_PREMIUM.densityKgL,
    note: 'Gasolina premium: 75% de gasolina A + 25% de etanol anidro (a premium continuou com 25%).',
  }),
  etanol: Object.freeze({
    label: 'Etanol hidratado',
    afr: HYDRATED_ETHANOL.afr,
    densityKgL: HYDRATED_ETHANOL.densityKgL,
    unit: 'L',
    kgPerUnit: HYDRATED_ETHANOL.densityKgL,
    note: 'Etanol hidratado combustível (EHC): cerca de 93% de etanol e 7% de água em massa (ANP 907/2022).',
  }),
  flex: Object.freeze({
    label: 'Flex (mistura de gasolina e etanol)',
    ...blendGasEthanol(DEFAULT_ETHANOL_SHARE),
    unit: 'L',
    kgPerUnit: blendGasEthanol(DEFAULT_ETHANOL_SHARE).densityKgL,
    note: 'Mistura no tanque de gasolina C (E30) com etanol hidratado. Informe a proporção de etanol; ' +
      'se a ECU informar o teor de etanol (PID 52), ele é usado.',
  }),
  gnv: Object.freeze({
    label: 'GNV (gás natural veicular)',
    afr: AFR_GNV,
    densityKgL: GNV_DENSITY_KG_M3 / 1000,
    unit: 'm³',
    kgPerUnit: GNV_DENSITY_KG_M3,
    note: 'Gás natural: consumo em m³ medido a 20 °C e 1 atm (densidade ≈ 0,74 kg/m³).',
  }),
});

/**
 * Properties of a tank mix of hydrated ethanol (EHC) and gasolina C (E30), by volume.
 * Computed by mass from the volume fractions (volume contraction ignored).
 * @param {number} ethanolShare Share 0..1 (by volume) of hydrated ethanol in the tank; the rest
 *   is gasolina C. Clamped to 0..1; a non-numeric value falls back to 0.5.
 * @returns {{ afr: number, densityKgL: number }}
 */
export function blendGasEthanol(ethanolShare) {
  const s = isNum(ethanolShare) ? clamp(ethanolShare, 0, 1) : DEFAULT_ETHANOL_SHARE;
  return mixByVolume([
    { vol: 1 - s, ...GASOLINA_C },
    { vol: s, ...HYDRATED_ETHANOL },
  ]);
}

/**
 * Fuel properties from the ethanol percentage reported by the ECU (PID 0x52, 0–100 %).
 *
 * Interpretation (Brazilian pump fuels): the reading counts the ethanol already present in
 * gasolina C, and 100 % means hydrated ethanol (what flex ECUs are calibrated with). So:
 * - pct <= 30: gasoline A + anhydrous ethanol, `pct` % by volume (E25 → premium, E30 → gasolina C);
 * - pct  > 30: tank mix of gasolina C and hydrated ethanol with share (pct − 30) / 70.
 * The two branches meet at 30 %, so the mapping is continuous.
 * @param {number} pct Ethanol percentage 0..100 (clamped). Non-numeric → gasolina C.
 * @returns {{ afr: number, densityKgL: number }}
 */
export function fuelFromEthanolPercent(pct) {
  if (!isNum(pct)) return { afr: GASOLINA_C.afr, densityKgL: GASOLINA_C.densityKgL };
  const p = clamp(pct, 0, 100) / 100;
  if (p <= GASOLINA_C_ETHANOL_VOL) {
    return mixByVolume([
      { vol: 1 - p, ...GASOLINE_A },
      { vol: p, ...ANHYDROUS_ETHANOL },
    ]);
  }
  return blendGasEthanol((p - GASOLINA_C_ETHANOL_VOL) / (1 - GASOLINA_C_ETHANOL_VOL));
}

/**
 * Intake air mass flow by speed-density (4-stroke engine without a MAF sensor):
 * `m_air = ve · (rpm / 120) · (mapKpa · displacementL) / (8.314 · (iatC + 273.15)) · 28.97`.
 * @param {{ rpm: number, mapKpa: number, iatC: number, displacementL: number, ve?: number }} params
 *   `ve` defaults to 0.85 (also when not a positive number).
 * @returns {number} Air mass flow in g/s, or NaN when an input is missing or invalid (never throws).
 */
export function airMassFromMap(params) {
  const { rpm, mapKpa, iatC, displacementL, ve } = params ?? {};
  if (!isNum(rpm) || !isNum(mapKpa) || !isNum(iatC) || !isNum(displacementL)) return NaN;
  if (rpm < 0 || mapKpa < 0 || displacementL <= 0) return NaN;
  const tK = iatC + 273.15;
  if (!(tK > 0)) return NaN;
  const eff = isNum(ve) && ve > 0 ? ve : DEFAULT_VE;
  return eff * (rpm / 120) * (mapKpa * displacementL) / (R_GAS * tK) * M_AIR;
}

/**
 * Fuel volume flow from the air mass flow:
 * `L/h = mafGs / (afr · lambda) · 3600 / (densityKgL · 1000) · correction`.
 * For GNV pass its `densityKgL` (kg per liter of gas) and divide the result by 1000 to get m³/h.
 * @param {{ mafGs: number, afr: number, densityKgL: number, lambda?: number, correction?: number }} params
 *   `lambda` (λ, actual AFR / stoichiometric AFR — PID 0x44 commanded equivalence ratio) and
 *   `correction` default to 1 (also when not positive numbers).
 * @returns {number} Liters per hour, or NaN when an input is missing or invalid (never throws).
 */
export function fuelRateLph(params) {
  const { mafGs, afr, densityKgL, lambda, correction } = params ?? {};
  if (!isNum(mafGs) || mafGs < 0) return NaN;
  if (!isNum(afr) || afr <= 0 || !isNum(densityKgL) || densityKgL <= 0) return NaN;
  const lam = isNum(lambda) && lambda > 0 ? lambda : 1;
  const corr = isNum(correction) && correction > 0 ? correction : 1;
  return mafGs / (afr * lam) * 3600 / (densityKgL * 1000) * corr;
}

/**
 * Resolved physical properties of a configured fuel.
 * @param {{ fuel?: string, ethanolShare?: number }} [config] Unknown fuel → 'flex'.
 * @returns {{ key: string, label: string, afr: number, densityKgL: number, unit: 'L'|'m³', kgPerUnit: number }}
 */
export function fuelProperties(config) {
  const fuel = typeof config?.fuel === 'string' && Object.hasOwn(FUELS, config.fuel) ? config.fuel : 'flex';
  const def = FUELS[fuel];
  if (fuel === 'flex') {
    const mix = blendGasEthanol(config?.ethanolShare);
    return { key: fuel, label: def.label, afr: mix.afr, densityKgL: mix.densityKgL, unit: 'L', kgPerUnit: mix.densityKgL };
  }
  return { key: fuel, label: def.label, afr: def.afr, densityKgL: def.densityKgL, unit: def.unit, kgPerUnit: def.kgPerUnit };
}

/**
 * Fill-up calibration ("tanque cheio a tanque cheio") with range information for the UI.
 * `estimated` must be the amount the app estimated WITH the `current` correction applied (the
 * trip's `fuelUsed` since the previous fill-up).
 * @param {{ estimated: number, actual: number, current?: number }} params Amounts in the fuel's
 *   unit (L or m³). `current` defaults to 1 (also when it is not a positive number) and is clamped
 *   to {@link CORRECTION_MIN}..{@link CORRECTION_MAX}, like the factor the trip computer applies.
 * @returns {{ raw: number|null, value: number, inRange: boolean }}
 *   - `raw`: `current · actual / estimated`, neither clamped nor rounded; null when an amount is
 *     missing, not finite, zero or negative;
 *   - `value`: `raw` clamped to CORRECTION_MIN..CORRECTION_MAX and rounded to 4 decimals (what
 *     {@link correctionFromFillUp} returns); `current` unchanged when `raw` is null;
 *   - `inRange`: true when CORRECTION_MIN <= `raw` <= CORRECTION_MAX. When false, ask the user to
 *     check the numbers instead of silently applying the clamped `value`.
 */
export function suggestCorrection(params) {
  const { estimated, actual, current } = params ?? {};
  const cur = isNum(current) && current > 0 ? clamp(current, CORRECTION_MIN, CORRECTION_MAX) : 1;
  if (!isNum(estimated) || !isNum(actual) || estimated <= 0 || actual <= 0) {
    return { raw: null, value: cur, inRange: false };
  }
  const raw = cur * (actual / estimated);
  const value = Math.round(clamp(raw, CORRECTION_MIN, CORRECTION_MAX) * 1e4) / 1e4;
  return { raw, value, inRange: raw >= CORRECTION_MIN && raw <= CORRECTION_MAX };
}

/**
 * New fuel-estimate correction multiplier after a fill-up ("tanque cheio a tanque cheio").
 * `estimated` must be the amount the app estimated WITH the `current` correction applied.
 * Same as `suggestCorrection(params).value` (see {@link suggestCorrection}, which also tells
 * whether the result had to be clamped).
 * @param {{ estimated: number, actual: number, current?: number }} params Amounts in the fuel's
 *   unit (L or m³); `current` defaults to 1.
 * @returns {number} `current · actual / estimated`, clamped to CORRECTION_MIN..CORRECTION_MAX
 *   (0.5..2) and rounded to 4 decimals. Invalid input (missing, zero or negative amounts) returns
 *   `current` unchanged.
 */
export function correctionFromFillUp(params) {
  return suggestCorrection(params).value;
}

/**
 * @typedef {Object} TripConfig
 * @property {string} fuel            key of {@link FUELS} (unknown → 'flex')
 * @property {number} [ethanolShare]  hydrated ethanol share 0..1 for 'flex' (default 0.5)
 * @property {number} displacementL   engine displacement in liters (default 1.0)
 * @property {number} ve              volumetric efficiency for speed-density (default 0.85)
 * @property {number} correction      multiplier from fill-up calibration (default 1), clamped to
 *   {@link CORRECTION_MIN}..{@link CORRECTION_MAX}
 * @property {number|null} pricePerUnit price per L or m³ (null → cost is null)
 * @property {'auto'|'pid5e'|'maf'|'map'} [method] force a method (default 'auto')
 */

/**
 * @typedef {Object} TripSample
 * @property {number} t                 timestamp in ms (epoch or any monotonic ms clock)
 * @property {number|null} [speedKmh]   PID 0D
 * @property {number|null} [mafGs]      PID 10
 * @property {number|null} [mapKpa]     PID 0B
 * @property {number|null} [rpm]        PID 0C
 * @property {number|null} [iatC]       PID 0F
 * @property {number|null} [lambda]     λ, e.g. PID 44 commanded equivalence ratio (default 1)
 * @property {number|null} [fuelRateLph] PID 5E engine fuel rate, L/h
 * @property {number|null} [ethanolPct] PID 52, used only when the fuel is 'flex'
 * @property {boolean} [fuelCut]        optional: true while the ECU is in deceleration fuel
 *   cut-off (PID 03 status); forces a zero fuel rate for this sample
 */

/**
 * @typedef {Object} TripState
 * @property {number} durationS          integrated time (gaps excluded)
 * @property {number} distanceKm
 * @property {number} fuelUsed           in `unit`
 * @property {number|null} avgKmPerUnit  km/L (km/m³ for GNV); null until fuel was used
 * @property {number|null} instKmPerUnit smoothed instantaneous economy; null below 3 km/h or unknown
 * @property {number|null} instRatePerHour smoothed fuel rate in `unit`/h; null when unknown
 * @property {number|null} cost          fuelUsed × pricePerUnit; null without a valid price
 * @property {number} idleFuelUsed       fuel used while stopped (speed < 1 km/h)
 * @property {number} idleTimeS          time stopped with fuel flowing
 * @property {'maf'|'map'|'pid5e'|null} method method of the current fuel-rate figure
 * @property {'L'|'m³'} unit
 * @property {number} gaps               number of data gaps (> 5 s) skipped
 * @property {number} startedAt          epoch ms when the trip was created or last reset (kept
 *   by {@link TripComputer#restore}, so it can be days ago)
 */

/**
 * Accumulated totals of a trip, saved between app sessions (e.g. as JSON in localStorage) so the
 * trip — and the fill-up calibration that divides the liters pumped by the trip's `fuelUsed` —
 * can cover a whole tank driven over several days. Produced by {@link TripComputer#snapshot},
 * consumed by {@link TripComputer#restore}. Plain JSON-serializable object.
 * @typedef {Object} TripSnapshot
 * @property {number} version            format version ({@link TRIP_SNAPSHOT_VERSION})
 * @property {number} startedAt          epoch ms when the trip was created or last reset
 * @property {'L'|'m³'} unit             unit of the fuel totals
 * @property {number} durationS          integrated time (gaps excluded)
 * @property {number} distanceKm
 * @property {number} fuelUsed           in `unit`
 * @property {number} distanceWithFuelKm distance covered while the fuel rate was known (the
 *   numerator of `avgKmPerUnit`)
 * @property {number} idleFuelUsed
 * @property {number} idleTimeS
 * @property {number} gaps
 * @property {'maf'|'map'|'pid5e'|null} method last fuel-rate method used
 */

/** Numeric fields of a {@link TripSnapshot}; all must be finite and >= 0. */
const SNAPSHOT_NUMBERS = Object.freeze([
  'startedAt', 'durationS', 'distanceKm', 'fuelUsed', 'distanceWithFuelKm', 'idleFuelUsed', 'idleTimeS', 'gaps',
]);
const RATE_METHODS = Object.freeze(['maf', 'map', 'pid5e']);

/**
 * Validates a trip snapshot (see {@link TripComputer#restore} for the rules).
 * @param {unknown} snap
 * @returns {TripSnapshot|null} a clean copy, or null when invalid
 */
function parseTripSnapshot(snap) {
  if (snap === null || typeof snap !== 'object' || Array.isArray(snap)) return null;
  const s = /** @type {Record<string, unknown>} */ (snap);
  const version = s.version;
  if (!Number.isInteger(version) || /** @type {number} */ (version) < 1 ||
      /** @type {number} */ (version) > TRIP_SNAPSHOT_VERSION) return null;
  if (s.unit !== 'L' && s.unit !== 'm³') return null;
  /** @type {Record<string, number>} */
  const n = {};
  for (const key of SNAPSHOT_NUMBERS) {
    const v = s[key];
    if (!isNum(v) || v < 0) return null;
    n[key] = v;
  }
  if (!Number.isInteger(n.gaps)) return null;
  // Partial totals are sums of a subset of the same terms as their totals (tolerance for float
  // rounding): anything else is corrupted data.
  /** @param {number} part @param {number} whole */
  const within = (part, whole) => part <= whole + whole * 1e-6 + 1e-9;
  if (!within(n.idleFuelUsed, n.fuelUsed) || !within(n.idleTimeS, n.durationS) ||
      !within(n.distanceWithFuelKm, n.distanceKm)) return null;
  return {
    version: /** @type {number} */ (version),
    startedAt: n.startedAt,
    unit: /** @type {'L'|'m³'} */ (s.unit),
    durationS: n.durationS,
    distanceKm: n.distanceKm,
    fuelUsed: n.fuelUsed,
    distanceWithFuelKm: n.distanceWithFuelKm,
    idleFuelUsed: n.idleFuelUsed,
    idleTimeS: n.idleTimeS,
    gaps: n.gaps,
    method: RATE_METHODS.includes(/** @type {any} */ (s.method)) ? /** @type {any} */ (s.method) : null,
  };
}

const TRIP_DEFAULTS = Object.freeze({
  fuel: 'flex',
  ethanolShare: DEFAULT_ETHANOL_SHARE,
  displacementL: 1.0,
  ve: DEFAULT_VE,
  correction: 1,
  pricePerUnit: null,
  method: 'auto',
});

/**
 * Applies a partial config over a full one, ignoring invalid values.
 * @param {TripConfig} base
 * @param {unknown} patch
 * @returns {TripConfig}
 */
function mergeTripConfig(base, patch) {
  const out = { ...base };
  if (patch === null || typeof patch !== 'object') return out;
  const p = /** @type {Record<string, unknown>} */ (patch);
  if (typeof p.fuel === 'string' && Object.hasOwn(FUELS, p.fuel)) out.fuel = p.fuel;
  if (isNum(p.ethanolShare)) out.ethanolShare = clamp(p.ethanolShare, 0, 1);
  if (isNum(p.displacementL) && p.displacementL > 0) out.displacementL = clamp(p.displacementL, 0.05, 10);
  if (isNum(p.ve) && p.ve > 0) out.ve = clamp(p.ve, 0.3, 1.5);
  if (isNum(p.correction) && p.correction > 0) out.correction = clamp(p.correction, CORRECTION_MIN, CORRECTION_MAX);
  if (p.pricePerUnit === null) out.pricePerUnit = null;
  else if (isNum(p.pricePerUnit) && p.pricePerUnit >= 0) out.pricePerUnit = p.pricePerUnit;
  if (typeof p.method === 'string' && TRIP_METHODS.includes(p.method)) out.method = /** @type {any} */ (p.method);
  return out;
}

/**
 * Trip computer: integrates distance and fuel from live OBD samples.
 *
 * - Fuel-rate method ('auto'): PID 5E if present, else MAF, else MAP + RPM + IAT (speed-density
 *   with the configured displacement), else unknown. PID 5E is ignored for GNV (aftermarket gas
 *   kits leave the gasoline ECU unaware of the gas).
 * - Trapezoidal integration; intervals longer than 5 s are gaps and are skipped.
 * - Out-of-order or duplicate timestamps are ignored; a backwards clock jump (> 5 s) starts a new
 *   segment. Fields missing from a sample are held from earlier samples for a while (5 s for fast
 *   PIDs, 2 min for IAT, 10 min for the ethanol %), since slow PIDs are not read every cycle.
 * - Instantaneous figures use EMA smoothing (τ = 2 s); below 3 km/h the instantaneous economy is
 *   null (show `instRatePerHour` instead).
 * - Changing to a fuel with a different unit (L ↔ m³) resets the fuel totals.
 * - Persistence: the totals live in memory only. To keep a trip across app restarts (needed by
 *   the tank-to-tank fill-up calibration, which spans days), save {@link TripComputer#snapshot}
 *   (e.g. periodically and when the page is hidden) and call {@link TripComputer#restore} with it
 *   right after creating the trip computer on the next start, before feeding samples.
 */
export class TripComputer {
  /**
   * @param {Partial<TripConfig>} [config]
   * @param {{ now?: () => number }} [options] `now` gives the wall-clock time (epoch ms) recorded as
   *   `startedAt` by the constructor and {@link TripComputer#reset}; default `Date.now`.
   */
  constructor(config, options) {
    /** @type {() => number} */
    this._now = typeof options?.now === 'function' ? options.now : () => Date.now();
    /** @type {TripConfig} */
    this._config = mergeTripConfig(TRIP_DEFAULTS, config);
    this._fuel = this._resolveFuel();
    this.reset();
  }

  /** Clears all totals and history and starts a new trip now (`startedAt`); keeps the configuration. */
  reset() {
    const now = this._now();
    /** Epoch ms when this trip was created or last reset. */
    this._startedAt = isNum(now) && now >= 0 ? now : Date.now();
    /** @type {{ t: number, speed: number|null, rate: number|null } | null} */
    this._prev = null;
    /** @type {Record<string, { v: number, t: number }>} */
    this._held = Object.create(null);
    this._durationS = 0;
    this._distanceKm = 0;
    this._distanceWithFuelKm = 0;
    this._fuelUsed = 0;
    this._idleFuelUsed = 0;
    this._idleTimeS = 0;
    this._gaps = 0;
    this._lastT = null;
    this._lastSpeed = null;
    /** @type {'maf'|'map'|'pid5e'|null} */
    this._method = null;
    this._resetSmoothing();
  }

  /**
   * Changes part of the configuration (invalid values are ignored). Totals are kept, except that
   * the fuel totals restart when the fuel unit changes (L ↔ m³).
   * @param {Partial<TripConfig>} partialConfig
   */
  setConfig(partialConfig) {
    const prevUnit = this._fuel.unit;
    this._config = mergeTripConfig(this._config, partialConfig);
    this._fuel = this._resolveFuel();
    if (this._fuel.unit !== prevUnit) {
      this._fuelUsed = 0;
      this._idleFuelUsed = 0;
      this._idleTimeS = 0;
      this._distanceWithFuelKm = 0;
      this._emaRate = null;
      this._emaRateT = null;
      this._method = null;
      if (this._prev) this._prev = { ...this._prev, rate: null };
    }
  }

  /** @returns {TripConfig} copy of the current configuration */
  get config() {
    return { ...this._config };
  }

  /**
   * Accumulated totals as a plain JSON-serializable object, to be saved (e.g. in localStorage)
   * and given back to {@link TripComputer#restore} after the app restarts. Holds only totals,
   * `startedAt`, the fuel unit and the last method: no configuration, no instantaneous figures and
   * no sample history.
   * @returns {TripSnapshot}
   */
  snapshot() {
    return {
      version: TRIP_SNAPSHOT_VERSION,
      startedAt: this._startedAt,
      unit: this._fuel.unit,
      durationS: this._durationS,
      distanceKm: this._distanceKm,
      fuelUsed: this._fuelUsed,
      distanceWithFuelKm: this._distanceWithFuelKm,
      idleFuelUsed: this._idleFuelUsed,
      idleTimeS: this._idleTimeS,
      gaps: this._gaps,
      method: this._method,
    };
  }

  /**
   * Restores the totals saved by {@link TripComputer#snapshot}, so a trip (and the fill-up
   * calibration based on it) continues across app restarts. Call it right after the constructor,
   * before feeding samples; the totals accumulated so far are replaced.
   *
   * - Only the accumulators, `startedAt` and the last method are restored. The instantaneous
   *   state (EMAs) and the previous sample are cleared, never restored: the first sample after a
   *   restore starts a new segment instead of integrating the time the app was closed.
   * - The configuration is not part of the snapshot and stays as it is. When the snapshot's fuel
   *   unit differs from the configured fuel's (L ↔ m³), the fuel totals start from zero and only
   *   time, distance, gaps and `startedAt` are restored — as {@link TripComputer#setConfig} does.
   * - Validation: `version` must be an integer 1..{@link TRIP_SNAPSHOT_VERSION}; `unit` 'L' or
   *   'm³'; `startedAt` and every total a finite number >= 0 (`gaps` an integer); idle fuel, idle
   *   time and distance with fuel cannot exceed fuel, duration and distance. An unknown `method`
   *   becomes null. Invalid input changes nothing.
   * @param {unknown} snapshot
   * @returns {boolean} true when restored; false (nothing changed) when the input is invalid
   */
  restore(snapshot) {
    const s = parseTripSnapshot(snapshot);
    if (!s) return false;
    this._prev = null;
    this._lastT = null;
    this._lastSpeed = null;
    this._resetSmoothing();
    this._startedAt = s.startedAt;
    this._durationS = s.durationS;
    this._distanceKm = s.distanceKm;
    this._gaps = s.gaps;
    const sameUnit = s.unit === this._fuel.unit;
    this._fuelUsed = sameUnit ? s.fuelUsed : 0;
    this._distanceWithFuelKm = sameUnit ? s.distanceWithFuelKm : 0;
    this._idleFuelUsed = sameUnit ? s.idleFuelUsed : 0;
    this._idleTimeS = sameUnit ? s.idleTimeS : 0;
    this._method = sameUnit ? s.method : null;
    return true;
  }

  /**
   * Feeds one sample. Never throws; malformed samples are ignored.
   * @param {TripSample} sample
   */
  update(sample) {
    if (sample === null || typeof sample !== 'object') return;
    const t = sample.t;
    if (!isNum(t)) return;
    if (this._prev) {
      const dtMs = t - this._prev.t;
      if (dtMs <= 0) {
        if (dtMs >= -GAP_MS) return; // duplicate or slightly out of order: ignore
        this._startNewSegment(); // clock went backwards: do not integrate across it
      }
    }

    for (const field of SAMPLE_FIELDS) {
      const v = /** @type {any} */ (sample)[field];
      const [lo, hi] = SAMPLE_LIMITS[field];
      if (isNum(v) && v >= lo && v <= hi) this._held[field] = { v, t };
    }

    const speed = this._value('speedKmh', t);
    const { rate, method } = this._computeRate(t, sample.fuelCut === true);

    const prev = this._prev;
    if (prev) {
      const dtMs = t - prev.t;
      if (dtMs > GAP_MS) {
        this._gaps += 1;
        this._resetSmoothing();
      } else {
        const dt = dtMs / 1000;
        this._durationS += dt;
        let dKm = null;
        if (speed !== null && prev.speed !== null) {
          dKm = ((speed + prev.speed) / 2) * dt / 3600;
          this._distanceKm += dKm;
        }
        if (rate !== null && prev.rate !== null) {
          const dFuel = ((rate + prev.rate) / 2) * dt / 3600;
          this._fuelUsed += dFuel;
          if (dKm !== null) this._distanceWithFuelKm += dKm;
          const stopped = speed !== null && prev.speed !== null &&
            speed < IDLE_SPEED_KMH && prev.speed < IDLE_SPEED_KMH;
          if (stopped && (rate > 0 || prev.rate > 0)) {
            this._idleFuelUsed += dFuel;
            this._idleTimeS += dt;
          }
        }
      }
    }

    this._smooth(t, speed, rate);
    if (rate !== null) this._method = method;
    this._prev = { t, speed, rate };
    this._lastT = t;
    this._lastSpeed = speed;
  }

  /** @returns {TripState} snapshot of the trip figures */
  get state() {
    const t = this._lastT;
    const rateFresh = this._emaRate !== null && this._emaRateT !== null && t !== null &&
      t - this._emaRateT <= GAP_MS;
    const instRate = rateFresh ? this._emaRate : null;
    let instEconomy = null;
    if (instRate !== null && this._lastSpeed !== null && this._lastSpeed >= MIN_SPEED_ECONOMY_KMH &&
        this._emaSpeed !== null) {
      instEconomy = instRate > 0 ? Math.min(this._emaSpeed / instRate, MAX_INST_ECONOMY) : MAX_INST_ECONOMY;
    }
    const price = this._config.pricePerUnit;
    return {
      durationS: this._durationS,
      distanceKm: this._distanceKm,
      fuelUsed: this._fuelUsed,
      avgKmPerUnit: this._fuelUsed > 0 && this._distanceWithFuelKm > 0
        ? this._distanceWithFuelKm / this._fuelUsed
        : null,
      instKmPerUnit: instEconomy,
      instRatePerHour: instRate,
      cost: isNum(price) ? this._fuelUsed * price : null,
      idleFuelUsed: this._idleFuelUsed,
      idleTimeS: this._idleTimeS,
      method: rateFresh ? this._method : null,
      unit: this._fuel.unit,
      gaps: this._gaps,
      startedAt: this._startedAt,
    };
  }

  // -- internals -------------------------------------------------------------------------------

  _resolveFuel() {
    const props = fuelProperties(this._config);
    return { ...props, unitPerLiter: props.unit === 'm³' ? 0.001 : 1 };
  }

  _resetSmoothing() {
    /** @type {number|null} */ this._emaRate = null;
    /** @type {number|null} */ this._emaRateT = null;
    /** @type {number|null} */ this._emaSpeed = null;
    /** @type {number|null} */ this._emaSpeedT = null;
  }

  _startNewSegment() {
    this._prev = null;
    this._held = Object.create(null);
    this._gaps += 1;
    this._resetSmoothing();
  }

  /**
   * Latest valid value of a field if it is recent enough.
   * @param {string} field
   * @param {number} t
   * @returns {number|null}
   */
  _value(field, t) {
    const h = this._held[field];
    if (!h || t < h.t || t - h.t > HOLD_MS[field]) return null;
    return h.v;
  }

  /**
   * Fuel rate in the fuel's unit per hour, with the method used.
   * @param {number} t
   * @param {boolean} fuelCut
   * @returns {{ rate: number|null, method: 'maf'|'map'|'pid5e'|null }}
   */
  _computeRate(t, fuelCut) {
    const cfg = this._config;
    const fuel = this._fuel;
    let afr = fuel.afr;
    let densityKgL = fuel.densityKgL;
    if (cfg.fuel === 'flex') {
      const pct = this._value('ethanolPct', t);
      if (pct !== null) ({ afr, densityKgL } = fuelFromEthanolPercent(pct));
    }
    const lambda = this._value('lambda', t) ?? 1;
    const rpm = this._value('rpm', t);
    const order = cfg.method === 'auto' ? ['pid5e', 'maf', 'map'] : [cfg.method];

    for (const m of order) {
      let lph = NaN;
      if (m === 'pid5e') {
        if (fuel.unit !== 'L') continue;
        const r = this._value('fuelRateLph', t);
        if (r !== null) lph = r * cfg.correction;
      } else if (m === 'maf') {
        const maf = this._value('mafGs', t);
        if (maf !== null) lph = fuelRateLph({ mafGs: maf, afr, densityKgL, lambda, correction: cfg.correction });
      } else if (m === 'map') {
        const mapKpa = this._value('mapKpa', t);
        const iatC = this._value('iatC', t);
        if (rpm !== null && mapKpa !== null && iatC !== null) {
          const air = airMassFromMap({ rpm, mapKpa, iatC, displacementL: cfg.displacementL, ve: cfg.ve });
          lph = fuelRateLph({ mafGs: air, afr, densityKgL, lambda, correction: cfg.correction });
        }
      }
      if (isNum(lph)) {
        const engineOff = rpm !== null && rpm < ENGINE_OFF_RPM;
        const perHour = fuelCut || engineOff ? 0 : lph * fuel.unitPerLiter;
        return { rate: perHour, method: /** @type {'maf'|'map'|'pid5e'} */ (m) };
      }
    }
    return { rate: null, method: null };
  }

  /**
   * Updates the EMAs of speed and fuel rate.
   * @param {number} t
   * @param {number|null} speed
   * @param {number|null} rate
   */
  _smooth(t, speed, rate) {
    if (rate !== null) {
      const dt = this._emaRateT === null ? Infinity : (t - this._emaRateT) / 1000;
      this._emaRate = this._emaRate === null || !(dt > 0) || dt * 1000 > GAP_MS
        ? rate
        : this._emaRate + (1 - Math.exp(-dt / EMA_TAU_S)) * (rate - this._emaRate);
      this._emaRateT = t;
    }
    if (speed !== null) {
      const dt = this._emaSpeedT === null ? Infinity : (t - this._emaSpeedT) / 1000;
      this._emaSpeed = this._emaSpeed === null || !(dt > 0) || dt * 1000 > GAP_MS
        ? speed
        : this._emaSpeed + (1 - Math.exp(-dt / EMA_TAU_S)) * (speed - this._emaSpeed);
      this._emaSpeedT = t;
    }
  }
}
