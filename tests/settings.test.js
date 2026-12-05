import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS, SETTINGS_KEY, loadSettings, saveSettings, updateSettings, resetSettings,
  setSettingsStorage,
} from '../js/data/settings.js';
import { FUELS } from '../js/obd/fuel.js';

/** In-memory storage that records calls and can be told to fail. */
function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    failGet: false,
    failSet: false,
    getItem(key) {
      if (this.failGet) throw new Error('SecurityError');
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (this.failSet) throw new Error('QuotaExceededError');
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

const plain = () => JSON.parse(JSON.stringify(DEFAULT_SETTINGS));

let storage = fakeStorage();
beforeEach(() => {
  storage = fakeStorage();
  setSettingsStorage(storage);
});
after(() => setSettingsStorage(null));

describe('DEFAULT_SETTINGS', () => {
  it('matches the contract', () => {
    assert.equal(SETTINGS_KEY, 'obd-livre:settings');
    assert.deepEqual(DEFAULT_SETTINGS.dashboard.pids,
      [0x0C, 0x0D, 0x05, 0x04, 0x11, 0x0B, 0x10, 0x0F, 0x0E, 0x06, 0x07, 0x42, 0x2F]);
    assert.deepEqual(DEFAULT_SETTINGS.dashboard.slowPids, [0x05, 0x0F, 0x2F, 0x46, 0x33, 0x1001]);
    assert.deepEqual(DEFAULT_SETTINGS.connection, {
      method: 'serial-bt', baudRate: 38400, protocol: '0', lastProtocol: null,
      multiPid: true, responseCount: true, physical: true, headers: true,
    });
    assert.deepEqual(DEFAULT_SETTINGS.vehicle, {
      label: '', fuel: 'flex', ethanolShare: 0.5, displacementL: 1.0, ve: 0.85, correction: 1.0, pricePerUnit: 6.29,
    });
    assert.deepEqual(DEFAULT_SETTINGS.ui, { keepScreenOn: true, chartWindowS: 60 });
    assert.deepEqual(DEFAULT_SETTINGS.sim, { adapter: 'genuine', protocol: '6' });
  });

  it('is deeply frozen', () => {
    assert.ok(Object.isFrozen(DEFAULT_SETTINGS));
    assert.ok(Object.isFrozen(DEFAULT_SETTINGS.vehicle));
    assert.ok(Object.isFrozen(DEFAULT_SETTINGS.dashboard.pids));
  });

  it('accepts every fuel defined in fuel.js', () => {
    for (const fuel of Object.keys(FUELS)) {
      assert.equal(updateSettings({ vehicle: { fuel } }).vehicle.fuel, fuel);
    }
  });
});

describe('loadSettings', () => {
  it('returns a mutable copy of the defaults when nothing is stored', () => {
    const s = loadSettings();
    assert.deepEqual(s, plain());
    s.vehicle.label = 'mudado';
    s.dashboard.pids.push(0x99);
    assert.equal(DEFAULT_SETTINGS.vehicle.label, '');
    assert.equal(loadSettings().vehicle.label, '');
    assert.equal(loadSettings().dashboard.pids.length, 13);
  });

  it('deep-merges stored values over the defaults', () => {
    storage.data.set(SETTINGS_KEY, JSON.stringify({ vehicle: { fuel: 'etanol' }, ui: { chartWindowS: 120 } }));
    const s = loadSettings();
    assert.equal(s.vehicle.fuel, 'etanol');
    assert.equal(s.vehicle.displacementL, 1.0);
    assert.equal(s.ui.chartWindowS, 120);
    assert.equal(s.ui.keepScreenOn, true);
    assert.deepEqual(s.connection, plain().connection);
  });

  it('survives corrupted JSON and non-object JSON', () => {
    for (const raw of ['{"vehicle":', 'not json', '', '[]', '42', 'null', '"text"', 'true']) {
      storage.data.set(SETTINGS_KEY, raw);
      assert.deepEqual(loadSettings(), plain(), `raw = ${raw}`);
    }
  });

  it('ignores values whose type does not match the default', () => {
    storage.data.set(SETTINGS_KEY, JSON.stringify({
      connection: { baudRate: '115200', multiPid: 'yes', protocol: 6, lastProtocol: { code: '6' } },
      dashboard: 'all',
      vehicle: { ethanolShare: 'half', displacementL: null, label: 42 },
      ui: { keepScreenOn: 1 },
      sim: [],
    }));
    assert.deepEqual(loadSettings(), plain());
  });

  it('validates enums and ranges', () => {
    storage.data.set(SETTINGS_KEY, JSON.stringify({
      connection: { method: 'usb', baudRate: 12, protocol: 'a', lastProtocol: 'a6' },
      vehicle: { fuel: 'diesel', ethanolShare: 1.7, displacementL: 0, ve: 9, correction: 0.1, pricePerUnit: -3 },
      ui: { chartWindowS: 30.6 },
      sim: { adapter: 'fake', protocol: '0' },
    }));
    const s = loadSettings();
    assert.equal(s.connection.method, 'serial-bt');
    assert.equal(s.connection.baudRate, 38400);
    assert.equal(s.connection.protocol, 'A');
    assert.equal(s.connection.lastProtocol, 'A6');
    assert.equal(s.vehicle.fuel, 'flex');
    assert.equal(s.vehicle.ethanolShare, 1);
    assert.equal(s.vehicle.displacementL, 1.0); // not positive → default
    assert.equal(s.vehicle.ve, 1.5);
    assert.equal(s.vehicle.correction, 0.5);
    assert.equal(s.vehicle.pricePerUnit, 0);
    assert.equal(s.ui.chartWindowS, 31);
    assert.equal(s.sim.adapter, 'genuine');
    assert.equal(s.sim.protocol, '6');
  });

  it('cleans PID lists (integers only, no duplicates)', () => {
    storage.data.set(SETTINGS_KEY, JSON.stringify({ dashboard: { pids: [12, '13', 12, 5.5, -1, 70000, 13], slowPids: [] } }));
    const s = loadSettings();
    assert.deepEqual(s.dashboard.pids, [12, 13]);
    assert.deepEqual(s.dashboard.slowPids, []);
  });

  it('keeps unknown keys with JSON-safe values', () => {
    storage.data.set(SETTINGS_KEY, JSON.stringify({ ui: { theme: 'claro', gauges: { style: 'arc' } }, extra: [1, 2] }));
    const s = /** @type {any} */ (loadSettings());
    assert.equal(s.ui.theme, 'claro');
    assert.deepEqual(s.ui.gauges, { style: 'arc' });
    assert.deepEqual(s.extra, [1, 2]);
  });

  it('is immune to prototype pollution', () => {
    storage.data.set(SETTINGS_KEY, '{"__proto__":{"polluted":true},"ui":{"__proto__":{"polluted":true}},"constructor":{"x":1}}');
    const s = loadSettings();
    assert.equal(/** @type {any} */ ({}).polluted, undefined);
    assert.equal(/** @type {any} */ (s.ui).polluted, undefined);
    assert.deepEqual(s, plain());
  });

  it('works when the storage throws', () => {
    storage.failGet = true;
    assert.deepEqual(loadSettings(), plain());
  });
});

describe('updateSettings / saveSettings / resetSettings', () => {
  it('deep-merges a patch, persists it and returns a fresh copy', () => {
    const s = updateSettings({ vehicle: { fuel: 'gasolina_c', label: 'Gol' } });
    assert.equal(s.vehicle.fuel, 'gasolina_c');
    assert.equal(s.vehicle.label, 'Gol');
    assert.equal(s.vehicle.pricePerUnit, 6.29);
    const stored = JSON.parse(storage.data.get(SETTINGS_KEY));
    assert.equal(stored.vehicle.fuel, 'gasolina_c');
    assert.deepEqual(loadSettings(), s);
    s.vehicle.fuel = 'gnv';
    assert.equal(loadSettings().vehicle.fuel, 'gasolina_c', 'returned object is detached');
  });

  it('merges successive patches and replaces arrays', () => {
    updateSettings({ connection: { method: 'ble' } });
    updateSettings({ connection: { baudRate: 115200 }, dashboard: { pids: [0x0C, 0x0D] } });
    const s = loadSettings();
    assert.equal(s.connection.method, 'ble');
    assert.equal(s.connection.baudRate, 115200);
    assert.deepEqual(s.dashboard.pids, [0x0C, 0x0D]);
    assert.deepEqual(s.dashboard.slowPids, DEFAULT_SETTINGS.dashboard.slowPids);
  });

  it('ignores type-mismatched patch values and non-object patches', () => {
    updateSettings({ vehicle: { displacementL: 1.6 } });
    const s = updateSettings({ vehicle: { displacementL: '2.0', ve: undefined }, ui: 'dark' });
    assert.equal(s.vehicle.displacementL, 1.6);
    assert.deepEqual(s.ui, plain().ui);
    assert.equal(updateSettings(/** @type {any} */ (null)).vehicle.displacementL, 1.6);
    assert.equal(updateSettings(/** @type {any} */ ('x')).vehicle.displacementL, 1.6);
  });

  it('recovers from corrupted storage on the next update', () => {
    storage.data.set(SETTINGS_KEY, '{oops');
    const s = updateSettings({ ui: { keepScreenOn: false } });
    assert.equal(s.ui.keepScreenOn, false);
    assert.doesNotThrow(() => JSON.parse(storage.data.get(SETTINGS_KEY)));
    assert.equal(loadSettings().ui.keepScreenOn, false);
  });

  it('lastProtocol accepts a protocol code or null', () => {
    assert.equal(updateSettings({ connection: { lastProtocol: '6' } }).connection.lastProtocol, '6');
    assert.equal(updateSettings({ connection: { lastProtocol: null } }).connection.lastProtocol, null);
  });

  it('saveSettings stores a full validated object', () => {
    const s = loadSettings();
    s.vehicle.ve = 0.9;
    s.sim.protocol = '7';
    saveSettings(s);
    const loaded = loadSettings();
    assert.equal(loaded.vehicle.ve, 0.9);
    assert.equal(loaded.sim.protocol, '7');
    saveSettings(/** @type {any} */ ({ ui: { chartWindowS: 90 } })); // partial → rest defaults
    assert.equal(loadSettings().ui.chartWindowS, 90);
    assert.equal(loadSettings().vehicle.ve, 0.85);
  });

  it('resetSettings clears the storage and returns the defaults', () => {
    updateSettings({ vehicle: { fuel: 'gnv' } });
    const s = resetSettings();
    assert.deepEqual(s, plain());
    assert.equal(storage.data.has(SETTINGS_KEY), false);
    assert.deepEqual(loadSettings(), plain());
  });

  it('keeps working in memory when the storage cannot write', () => {
    storage.failSet = true;
    assert.doesNotThrow(() => updateSettings({ vehicle: { label: 'Uno' } }));
    assert.doesNotThrow(() => saveSettings(loadSettings()));
  });
});

describe('without localStorage (Node)', () => {
  it('falls back to memory automatically', () => {
    setSettingsStorage(null);
    assert.equal(typeof globalThis.localStorage, 'undefined');
    resetSettings();
    updateSettings({ vehicle: { label: 'Memória' } });
    assert.equal(loadSettings().vehicle.label, 'Memória');
    resetSettings();
    assert.equal(loadSettings().vehicle.label, '');
  });

  it('uses a working global localStorage and moves to memory when it starts failing', () => {
    const ls = fakeStorage();
    /** @type {any} */ (globalThis).localStorage = ls;
    try {
      setSettingsStorage(null); // re-detect
      updateSettings({ vehicle: { label: 'A' } });
      assert.equal(JSON.parse(ls.data.get(SETTINGS_KEY)).vehicle.label, 'A');
      assert.equal(ls.data.has('__obd-livre-probe__'), false, 'probe key cleaned up');
      ls.failSet = true; // e.g. quota exceeded
      updateSettings({ vehicle: { label: 'B' } });
      assert.equal(loadSettings().vehicle.label, 'B');
    } finally {
      delete /** @type {any} */ (globalThis).localStorage;
      setSettingsStorage(null);
      resetSettings();
    }
  });

  it('treats a localStorage that throws on access as missing', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('SecurityError'); },
    });
    try {
      setSettingsStorage(null);
      updateSettings({ ui: { chartWindowS: 75 } });
      assert.equal(loadSettings().ui.chartWindowS, 75);
    } finally {
      delete /** @type {any} */ (globalThis).localStorage;
      setSettingsStorage(null);
      resetSettings();
    }
  });

  it('setSettingsStorage ignores invalid backends', () => {
    setSettingsStorage(/** @type {any} */ ({ getItem() { return null; } }));
    resetSettings();
    updateSettings({ ui: { chartWindowS: 45 } });
    assert.equal(loadSettings().ui.chartWindowS, 45);
    resetSettings();
  });
});
