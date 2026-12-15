import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatNumberBR } from '../js/data/stats.js';

describe('formatNumberBR', () => {
  it('uses dot for thousands and comma for decimals', () => {
    assert.equal(formatNumberBR(1234.5, 1), '1.234,5');
    assert.equal(formatNumberBR(1234567.891, 2), '1.234.567,89');
    assert.equal(formatNumberBR(12, 0), '12');
    assert.equal(formatNumberBR(999.999, 2), '1.000,00');
    assert.equal(formatNumberBR(0.5, 3), '0,500');
    assert.equal(formatNumberBR(-1234.56, 1), '-1.234,6');
    assert.equal(formatNumberBR(1000), '1.000');
    assert.equal(formatNumberBR(14.2, 1), '14,2');
  });

  it('drops the sign of values that round to zero', () => {
    assert.equal(formatNumberBR(-0.04, 1), '0,0');
    assert.equal(formatNumberBR(-0, 0), '0');
  });

  it('returns — for missing values and sanitizes decimals', () => {
    assert.equal(formatNumberBR(null, 1), '—');
    assert.equal(formatNumberBR(undefined, 1), '—');
    assert.equal(formatNumberBR(NaN, 1), '—');
    assert.equal(formatNumberBR(Infinity, 1), '—');
    assert.equal(formatNumberBR(1.26, /** @type {any} */ ('x')), '1');
    assert.equal(formatNumberBR(1.5, -2), '2');
    assert.equal(formatNumberBR(1.123456789012, 20), '1,1234567890');
  });
});
