/**
 * @file Number formatting the Brazilian way ('.' thousands, ',' decimals). Pure module (Node and browser).
 */

/**
 * @param {unknown} v
 * @returns {v is number}
 */
function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Formats a number the Brazilian way: `formatNumberBR(1234.5, 1)` → `'1.234,5'`.
 * Deterministic (does not depend on the runtime's Intl data). Negative zero after rounding is
 * printed without the sign.
 * @param {number|null|undefined} v
 * @param {number} [decimals] 0..10 (default 0)
 * @returns {string} '—' for null/undefined/NaN/±Infinity
 */
export function formatNumberBR(v, decimals = 0) {
  if (!isNum(v)) return '—';
  const d = Number.isInteger(decimals) ? Math.min(10, Math.max(0, decimals)) : 0;
  let s = v.toFixed(d);
  if (/e/i.test(s)) return s; // |v| >= 1e21: keep the exponent form
  let negative = s.startsWith('-');
  if (negative) s = s.slice(1);
  if (/^[0.]+$/.test(s)) negative = false; // rounded to zero
  const [intPart, frac] = s.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (negative ? '-' : '') + grouped + (frac !== undefined ? `,${frac}` : '');
}
