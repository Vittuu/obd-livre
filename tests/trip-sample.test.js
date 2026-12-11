import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TripSampleBuilder, STALE_MS, pidKey, pidFromKey } from '../js/obd/trip-sample.js';

const cycle = (entries) => new Map(entries);

describe('TripSampleBuilder', () => {
  it('maps the PIDs of one cycle to the trip computer fields', () => {
    const b = new TripSampleBuilder();
    const s = b.push(1000, cycle([[0x0D, 50], [0x0C, 2000], [0x0B, 40], [0x0F, 25], [0x10, 8], [0x5E, 3], [0x52, 60]]), { flex: true });
    assert.deepEqual(s, {
      t: 1000, speedKmh: 50, mafGs: 8, mapKpa: 40, rpm: 2000, iatC: 25,
      lambda: undefined, fuelRateLph: 3, ethanolPct: 60, fuelCut: false,
    });
  });

  it('fills slow PIDs from earlier cycles while they are fresh', () => {
    const b = new TripSampleBuilder();
    b.push(0, cycle([[0x0F, 30]]));
    assert.equal(b.push(STALE_MS - 1, cycle([[0x0D, 10]])).iatC, 30);
    assert.equal(b.push(STALE_MS, cycle([[0x0D, 10]])).iatC, undefined);
  });

  it('ignores the ethanol % unless the fuel is flex, and non-numeric values', () => {
    const b = new TripSampleBuilder();
    assert.equal(b.push(0, cycle([[0x52, 60]])).ethanolPct, undefined);
    assert.equal(b.push(1, cycle([[0x0D, null]]), { flex: true }).speedKmh, undefined);
  });

  it('detects deceleration fuel cut-off from this cycle only', () => {
    const b = new TripSampleBuilder();
    const cut = b.push(0, cycle([[0x03, 4], [0x04, 10], [0x0D, 60], [0x44, 1.0]]));
    assert.equal(cut.fuelCut, true);
    assert.equal(cut.lambda, undefined);
    assert.equal(b.push(500, cycle([[0x04, 10], [0x0D, 60]])).fuelCut, false);
    assert.equal(b.push(1000, cycle([[0x44, 1.95]])).fuelCut, true);
  });
});

describe('pid keys', () => {
  it('round-trips PIDs and pseudo PIDs', () => {
    assert.equal(pidKey(0x0D), '0D');
    assert.equal(pidKey(0x1001), '1001');
    assert.equal(pidFromKey('0D'), 0x0D);
    assert.equal(pidFromKey('1001'), 0x1001);
    assert.equal(pidFromKey('0d'), null);
    assert.equal(pidFromKey('speed'), null);
  });
});
