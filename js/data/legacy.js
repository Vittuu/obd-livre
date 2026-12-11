// Removes, once, the data older versions of the app kept on the phone: the recordings (IndexedDB
// "obd-livre"), the trip queue and the refused trips, the drive in progress and the snapshot of the
// trip computer. The readings now go live to the OBD Livre API and nothing is kept on the device.
// Settings stay (the car, the dashboard, the API address and token, the settings from the server):
// they are configuration, not data.
//
// Safe: it never throws, only touches the keys listed here, and marks itself done only after the
// database is really gone, so an attempt cut short is simply made again at the next start.

/** localStorage keys of the old data. */
export const LEGACY_KEYS = Object.freeze([
  'obd-livre:sync-queue',
  'obd-livre:sync-rejected',
  'obd-livre:sync-state',
  'obd-livre:drive',
  'obd-livre:trip',
]);
/** IndexedDB database of the old recordings (js/data/store.js, removed). */
export const LEGACY_DB = 'obd-livre';
/** Set once the cleanup went through. */
export const CLEANUP_DONE_KEY = 'obd-livre:legacy-cleanup';
const SYNC_CONFIG_KEY = 'obd-livre:sync-config';

function storageOf(storage) {
  try { return storage ?? globalThis.localStorage ?? null; } catch { return null; }
}

/** Deletes the database; resolves true when it is gone (or never existed), false on failure. */
function deleteDatabase(idb, name, timeoutMs, timers) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      timers.clearTimeout(timer);
      resolve(ok);
    };
    // "blocked" (another page still holds it) is not an answer: the deletion goes through once that
    // page lets go. Past the deadline the next start tries again, so the cleanup always ends.
    const timer = timers.setTimeout(() => finish(false), timeoutMs);
    timer?.unref?.(); // in Node (tests) the deadline alone never holds the process open
    let req;
    try { req = idb.deleteDatabase(name); } catch { finish(false); return; }
    req.onsuccess = () => finish(true);
    req.onerror = () => finish(false);
  });
}

/**
 * Runs the cleanup unless it already ran.
 * @param {{ storage?: Storage, indexedDB?: IDBFactory|null, timeoutMs?: number,
 *   timers?: { setTimeout: Function, clearTimeout: Function } }} [options]
 *   timers: where the deadline is kept (default the global ones; tests pass their own)
 * @returns {Promise<{ skipped: boolean, removedKeys: string[], database: boolean, done: boolean }>}
 *   removedKeys: keys that held something; database: the old database was deleted now
 */
export async function cleanupLegacyData({ storage, indexedDB, timeoutMs = 10000, timers = globalThis } = {}) {
  const out = { skipped: false, removedKeys: [], database: false, done: false };
  const ls = storageOf(storage);
  if (!ls) return { ...out, skipped: true };
  try {
    if (ls.getItem(CLEANUP_DONE_KEY)) return { ...out, skipped: true, done: true };
  } catch {
    return { ...out, skipped: true };
  }
  for (const key of LEGACY_KEYS) {
    try {
      if (ls.getItem(key) != null) {
        ls.removeItem(key);
        out.removedKeys.push(key);
      }
    } catch { /* unavailable: the next start tries again */ }
  }
  // The webhook mode is gone: its address was some bot's, never the API's, so it is not kept as one.
  try {
    const cfg = JSON.parse(ls.getItem(SYNC_CONFIG_KEY) || 'null');
    if (cfg && typeof cfg === 'object' && cfg.mode === 'webhook') {
      ls.setItem(SYNC_CONFIG_KEY, JSON.stringify({ url: '', token: '' }));
      out.removedKeys.push(SYNC_CONFIG_KEY);
    }
  } catch { /* unreadable: loadSyncConfig ignores it the same way */ }
  let idb = null;
  try { idb = indexedDB === undefined ? globalThis.indexedDB ?? null : indexedDB; } catch { idb = null; }
  let ok = true;
  if (idb && typeof idb.deleteDatabase === 'function') {
    ok = await deleteDatabase(idb, LEGACY_DB, timeoutMs, timers);
    out.database = ok;
  }
  if (ok) {
    try {
      ls.setItem(CLEANUP_DONE_KEY, String(Date.now()));
      out.done = true;
    } catch { /* storage full: harmless to run again */ }
  }
  return out;
}
