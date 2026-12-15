// js/data/legacy.js: the data older versions kept on the phone is removed once, settings stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupLegacyData, LEGACY_KEYS, LEGACY_DB, CLEANUP_DONE_KEY } from '../js/data/legacy.js';

function memoryStorage(entries = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

/** indexedDB.deleteDatabase like the browser: answers success (or `outcome`) in a later turn. */
function fakeIdb(outcome = 'success') {
  const deleted = [];
  return {
    deleted,
    deleteDatabase(name) {
      deleted.push(name);
      const req = {};
      if (outcome !== 'never') setImmediate(() => req[`on${outcome}`]?.());
      return req;
    },
  };
}

const SETTINGS = {
  'obd-livre:settings': '{"vehicle":{"fuel":"flex"}}',
  'obd-livre:sync-config': '{"url":"http://srv:8642","token":"T","auto":true,"mode":"api"}',
  'obd-livre:server-settings': '{"version":"v1"}',
  'obd-livre:last-device': '{"address":"00:11"}',
  'obd-livre:chart-series': '[12,13]',
};

test('removes the queue, the refused trips, the saved drive, the trip snapshot and the recordings; keeps the settings', async () => {
  const storage = memoryStorage({
    ...SETTINGS,
    'obd-livre:sync-queue': '[{"id":"a"}]',
    'obd-livre:sync-rejected': '[]',
    'obd-livre:sync-state': '{}',
    'obd-livre:drive': '{"id":"d"}',
    'obd-livre:trip': '{"distanceKm":12}',
    'outro-app:coisa': 'x',
  });
  const idb = fakeIdb();
  const r = await cleanupLegacyData({ storage, indexedDB: idb });
  assert.deepEqual(r, { skipped: false, removedKeys: [...LEGACY_KEYS], database: true, done: true });
  assert.deepEqual(idb.deleted, [LEGACY_DB]);
  for (const key of LEGACY_KEYS) assert.equal(storage.map.has(key), false, key);
  for (const [key, value] of Object.entries(SETTINGS)) assert.equal(storage.getItem(key), value, `${key} continua`);
  assert.equal(storage.getItem('outro-app:coisa'), 'x', 'só mexe no que é do app');
  assert.ok(storage.getItem(CLEANUP_DONE_KEY));

  // Once: the next start does nothing, even if something with an old name shows up.
  storage.setItem('obd-livre:trip', '{}');
  const again = await cleanupLegacyData({ storage, indexedDB: idb });
  assert.equal(again.skipped, true);
  assert.deepEqual(idb.deleted, [LEGACY_DB]);
});

test('a fresh install: nothing to remove, marked done all the same', async () => {
  const storage = memoryStorage();
  const r = await cleanupLegacyData({ storage, indexedDB: fakeIdb() });
  assert.deepEqual(r.removedKeys, []);
  assert.equal(r.done, true);
});

test('the webhook address of the old mode is not taken for the API', async () => {
  const storage = memoryStorage({ 'obd-livre:sync-config': '{"url":"https://bot.test/hook/","token":"","auto":true,"mode":"webhook"}' });
  const r = await cleanupLegacyData({ storage, indexedDB: null });
  assert.deepEqual(r.removedKeys, ['obd-livre:sync-config']);
  assert.deepEqual(JSON.parse(storage.getItem('obd-livre:sync-config')), { url: '', token: '' });
});

test('safe: the database not deleted (error, blocked forever) means trying again next time; nothing throws', async () => {
  const storage = memoryStorage({ 'obd-livre:drive': '{}' });
  const failed = await cleanupLegacyData({ storage, indexedDB: fakeIdb('error') });
  assert.equal(failed.done, false);
  assert.equal(storage.getItem(CLEANUP_DONE_KEY), null);
  assert.equal(storage.map.has('obd-livre:drive'), false, 'as chaves já saíram');

  // Blocked forever (another tab holds the database and never lets go): the deadline ends the
  // cleanup, so the app is never stuck on it. The test keeps the deadline and fires it itself: no
  // real wait, and nothing left pending that never settles.
  const deadlines = [];
  const timers = {
    setTimeout: (fn, ms) => { const d = { fn, ms }; deadlines.push(d); return d; },
    clearTimeout: (d) => { d.cleared = true; },
  };
  const blockedIdb = fakeIdb('never');
  const pending = cleanupLegacyData({ storage, indexedDB: blockedIdb, timers });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(blockedIdb.deleted, [LEGACY_DB], 'tentou apagar');
  assert.deepEqual(deadlines.map((d) => d.ms), [10000], 'com prazo de 10 s');
  deadlines[0].fn();
  const blocked = await pending;
  assert.equal(blocked.done, false);
  assert.equal(storage.getItem(CLEANUP_DONE_KEY), null, 'tenta de novo na próxima abertura');

  const throwing = { deleteDatabase() { throw new Error('SecurityError'); } };
  assert.equal((await cleanupLegacyData({ storage, indexedDB: throwing })).done, false);

  const ok = await cleanupLegacyData({ storage, indexedDB: fakeIdb() });
  assert.equal(ok.done, true);

  // No storage at all (private mode): nothing to do, nothing thrown.
  const broken = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('x'); }, removeItem() {} };
  assert.equal((await cleanupLegacyData({ storage: broken, indexedDB: fakeIdb() })).skipped, true);
});
