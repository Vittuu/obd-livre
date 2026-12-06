// OBD Livre — application controller and shell.
// Owns the connection lifecycle (transport → ELM327 → OBD → LivePoller), the latest values and
// short history used by the views, the trip computer, recording, navigation, the wake lock and the
// background recording that keeps the reading going with the screen off.

import { el, icon, clear, toast, fmtClock, fmtNum } from './ui/dom.js';
import { loadSettings, updateSettings } from './data/settings.js';
import { ELM327 } from './elm/elm327.js';
import { OBD, LivePoller } from './obd/obd.js';
import { PIDS, PSEUDO } from './obd/pids.js';
import { TripComputer } from './obd/fuel.js';
import { openStore, Recorder } from './data/store.js';
import { queueTrip, syncNow, loadSyncConfig, isConfigured, pendingTrips } from './data/sync.js';
import { requestSerialTransport, getGrantedSerialTransports } from './transport/serial.js';
import { requestBleTransport } from './transport/ble.js';
import { createSimTransport } from './transport/sim.js';
import {
  isAndroidApp, createAndroidTransport, lastDevice, bluetoothStatus, backgroundStatus,
  startBackgroundRecording, stopBackgroundRecording, confirmBackgroundRecording,
  ensureNotificationPermission, onAppVisibility, onBackgroundState,
} from './transport/android.js';
import { friendlyError } from './transport/util.js';
import { pickPairedDevice } from './ui/device-picker.js';
import { registerServiceWorker, applyUpdate, listenInstallPrompt } from './pwa.js';
import { createConnectView } from './ui/connect-view.js';
import { createDashboardView } from './ui/dashboard-view.js';
import { createTripView } from './ui/trip-view.js';
import { createChartsView } from './ui/charts-view.js';
import { createDtcView } from './ui/dtc-view.js';
import { createTerminalView } from './ui/terminal-view.js';
import { createSettingsView } from './ui/settings-view.js';

export const APP_VERSION = '0.3.0';

/** Random id for drives (UUID when available). */
function newId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* insecure context */ }
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/** PIDs the trip computer can use (each only polled when the car supports it). */
/** 0x03 (fuel system status) + 0x04 (load) detect deceleration fuel cut-off (see onSample). */
export const TRIP_PIDS = [0x0D, 0x0C, 0x0B, 0x10, 0x0F, 0x44, 0x5E, 0x52, 0x03, 0x04];
const TRIP_KEY = 'obd-livre:trip';
/**
 * The drive in progress (App#saveDrive). Android may kill the app before the ignition is switched
 * off: the next start still queues that drive (App#recoverDrive).
 */
const DRIVE_KEY = 'obd-livre:drive';
/** While the app is open, trips waiting in the queue are retried this often (App#startAutoSync). */
const AUTO_SYNC_EVERY_MS = 2 * 60 * 1000;
/**
 * The car's own distance counters, saved at the start and end of every drive so the API can
 * measure km between fill-ups even across drives made without the app: 0x31 = km since the fault
 * codes were last cleared (almost every car), 0xA6 = odometer (newer ECUs only). Polled slowly.
 */
export const COUNTER_PIDS = [0x31, 0xA6];
const BITMAP_PIDS = new Set([0x00, 0x20, 0x40, 0x60, 0x80, 0xA0, 0xC0, 0xE0]);
/**
 * How long the recording with the screen off is held after the car stopped answering, waiting for
 * it to answer again (App#startBackgroundGrace). A transient read error is recovered in seconds;
 * past this, the ignition really was switched off and there is nothing left to collect.
 */
const BG_GRACE_MS = 2 * 60 * 1000;
/** How long the page waits for the service to confirm it reached the foreground. */
const BG_CONFIRM_MS = 4000;
/** The only thing the user can do when the service is not up: the kilometres depend on it. */
const SCREEN_ON_WARNING = 'Não foi possível seguir gravando com a tela apagada. Deixe a tela ligada até o fim da viagem (Ajustes → Manter a tela ligada), senão os quilômetros rodados não entram no cálculo do consumo.';
const HISTORY_MS = 10 * 60 * 1000;
const STALE_MS = 15000;

const TABS = [
  { id: 'inicio', label: 'Início', icon: 'home', create: createConnectView },
  { id: 'painel', label: 'Painel', icon: 'gauge', create: createDashboardView },
  { id: 'consumo', label: 'Consumo', icon: 'fuel', create: createTripView },
  { id: 'graficos', label: 'Gráficos', icon: 'chart', create: createChartsView },
  { id: 'falhas', label: 'Falhas', icon: 'alert', create: createDtcView },
];
const EXTRA_VIEWS = [
  { id: 'terminal', label: 'Terminal', icon: 'terminal', create: createTerminalView },
  { id: 'ajustes', label: 'Ajustes', icon: 'sliders', create: createSettingsView },
];

class Emitter {
  constructor() { this._handlers = new Map(); }
  on(evt, fn) {
    let set = this._handlers.get(evt);
    if (!set) { set = new Set(); this._handlers.set(evt, set); }
    set.add(fn);
    return () => set.delete(fn);
  }
  emit(evt, data) {
    const set = this._handlers.get(evt);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(data); } catch (err) { console.error(`[evento ${evt}]`, err); }
    }
  }
}

/** Lets several listeners observe a transport closing (the ELM327 driver registers its own). */
function multiplexClose(transport) {
  const listeners = new Set();
  let fired = false;
  let lastErr;
  const original = transport.onClose.bind(transport);
  original((err) => {
    if (fired) return;
    fired = true;
    lastErr = err;
    for (const fn of [...listeners]) {
      try { fn(err); } catch (e) { console.error(e); }
    }
  });
  transport.onClose = (fn) => {
    listeners.add(fn);
    if (fired) queueMicrotask(() => fn(lastErr));
  };
}

// ---------------------------------------------------------------------------
// Drives: pure helpers (App#endDrive and App#recoverDrive)

/** Trip computer totals a drive measures (App#tripSnapshot). */
const DRIVE_TOTALS = ['distanceKm', 'fuelUsed', 'durationS', 'idleFuelUsed', 'cost'];
/** Car counters a drive records (see COUNTER_PIDS). */
const COUNTER_KEYS = ['carDistanceStartKm', 'carDistanceEndKm', 'odometerStartKm', 'odometerEndKm'];
/** Ids the API accepts (same rule as the server). */
const DRIVE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const isAmount = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
/** Epoch ms that Date accepts. */
const isTime = (x) => isAmount(x) && x > 0 && x <= 8.64e15;

/**
 * @typedef {{ distanceKm: number, fuelUsed: number, durationS: number, idleFuelUsed: number, cost: number }} DriveTotals
 * @typedef {Object} Drive  a connection to the car until ignition off or disconnect (App#drive)
 * @property {string} id
 * @property {number} startedAt     epoch ms
 * @property {DriveTotals} start    trip computer totals when the drive started (or at "Zerar viagem")
 * @property {DriveTotals} carry    what the drive covered before a "Zerar viagem"
 * @property {number} maxSpeedKmh
 * @property {Record<string, number|null|undefined>} counters  car counters, see COUNTER_KEYS
 */

/**
 * The trip sent to the API (docs/API.md) for a drive that ends at `endedAt`, or null when the drive
 * is too short to matter (under 0.1 km and under 2 min). `totals` are the trip computer totals at
 * the end: the drive covered carry + (totals − start). A clock set back during the drive never makes
 * the trip end before it started (the API rejects that): endedAt is at least startedAt, and the
 * duration comes from the trip computer, which does not follow the wall clock.
 * @param {Drive} drive
 * @param {{ totals: DriveTotals, endedAt: number, unit?: string, method?: string|null,
 *   vehicle?: object, vin?: string|null }} end  `vehicle`: settings.vehicle; `endedAt`: epoch ms
 * @returns {object|null}
 */
export function buildTripRecord(drive, { totals, endedAt, unit, method = null, vehicle, vin = null }) {
  const total = {};
  for (const k of DRIVE_TOTALS) {
    total[k] = (drive.carry?.[k] || 0) + Math.max(0, (totals?.[k] || 0) - (drive.start?.[k] || 0));
  }
  const endMs = Math.max(Number.isFinite(endedAt) ? endedAt : 0, drive.startedAt);
  const elapsedS = (endMs - drive.startedAt) / 1000;
  if (total.distanceKm < 0.1 && Math.max(elapsedS, total.durationS) < 120) return null;
  const v = vehicle || {};
  const c = drive.counters || {};
  const r = (x, n) => Math.round(x * 10 ** n) / 10 ** n;
  return {
    id: drive.id,
    startedAt: new Date(drive.startedAt).toISOString(),
    endedAt: new Date(endMs).toISOString(),
    distanceKm: r(total.distanceKm, 3),
    fuelUsed: r(total.fuelUsed, 3),
    fuelUnit: unit === 'm³' ? 'm³' : 'L',
    idleFuelUsed: r(total.idleFuelUsed, 3),
    durationS: Math.round(total.durationS || elapsedS),
    maxSpeedKmh: Math.round(drive.maxSpeedKmh || 0),
    avgKmPerUnit: total.fuelUsed > 0.01 ? r(total.distanceKm / total.fuelUsed, 2) : null,
    cost: total.cost > 0 ? r(total.cost, 2) : null,
    fuel: v.fuel || null,
    ethanolShare: v.fuel === 'flex' ? v.ethanolShare : null,
    method: method || null,
    correction: Number(v.correction) || 1,
    // Car counters (null when the car does not report them): see COUNTER_PIDS.
    carDistanceStartKm: c.carDistanceStartKm ?? null,
    carDistanceEndKm: c.carDistanceEndKm ?? null,
    odometerStartKm: c.odometerStartKm ?? null,
    odometerEndKm: c.odometerEndKm ?? null,
    vehicle: { label: v.label || '', vin: vin || null },
    appVersion: APP_VERSION,
  };
}

/**
 * Validates a drive saved under DRIVE_KEY (App#saveDrive). Stored data is never trusted: bad JSON
 * or an invalid id, startedAt, lastSeenAt, start or carry gives null; the optional fields
 * (maxSpeedKmh, counters, vin) fall back to "unknown".
 * @param {unknown} raw JSON text (or the parsed value)
 * @returns {(Drive & { vin: string|null, lastSeenAt: number })|null}
 */
export function parseSavedDrive(raw) {
  let d = raw;
  if (typeof raw === 'string') {
    try { d = JSON.parse(raw); } catch { return null; }
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  if (typeof d.id !== 'string' || !DRIVE_ID_RE.test(d.id)) return null;
  if (!isTime(d.startedAt) || !isTime(d.lastSeenAt)) return null;
  const totals = (o) => {
    if (!o || typeof o !== 'object') return null;
    const out = {};
    for (const k of DRIVE_TOTALS) {
      if (!isAmount(o[k])) return null;
      out[k] = o[k];
    }
    return out;
  };
  const start = totals(d.start);
  const carry = totals(d.carry);
  if (!start || !carry) return null;
  const counters = {};
  for (const k of COUNTER_KEYS) counters[k] = isAmount(d.counters?.[k]) ? d.counters[k] : null;
  return {
    id: d.id,
    startedAt: d.startedAt,
    start,
    carry,
    maxSpeedKmh: isAmount(d.maxSpeedKmh) ? d.maxSpeedKmh : 0,
    counters,
    vin: typeof d.vin === 'string' && d.vin ? d.vin : null,
    lastSeenAt: d.lastSeenAt,
  };
}

export class App extends Emitter {
  constructor() {
    super();
    this.version = APP_VERSION;
    this.settings = loadSettings();
    /** 'disconnected' | 'connecting' | 'connected' | 'no-ecu' */
    this.status = 'disconnected';
    this.statusDetail = '';
    this.transport = null;
    this.elm = null;
    this.obd = null;
    this.poller = null;
    this.initResult = null;
    this.vehicleInfo = null;
    this.supported = new Set();
    this.pollSet = { fast: [], slow: [] };
    /** pid → { value, t } */
    this.latest = new Map();
    /** pid → Array<[t, v]> (last HISTORY_MS) */
    this.history = new Map();
    /** consumer → Set<pid> */
    this.needs = new Map();
    this.pauseReasons = new Set();
    this.logLines = [];
    this.stats = null;
    this.connectSteps = [];
    this.store = null;
    this.recorder = null;
    this.recColumns = [];
    this.wakeLock = null;
    /** True while the native background recording is wanted (see updateBackgroundRecording). */
    this._bgWanted = false;
    /** Generation of the background recording: a drive that ends makes an older start give up. */
    this._bgGen = 0;
    /** Subjects already warned about once (warnBackgroundOnce). */
    this._bgWarned = new Set();
    /** True while the service is held waiting for the car to answer again (startBackgroundGrace). */
    this._bgGrace = false;
    this._bgGraceTimer = null;
    /** Grace window and confirmation deadline, in ms (the tests shorten them). */
    this.bgGraceMs = BG_GRACE_MS;
    this.bgConfirmMs = BG_CONFIRM_MS;
    this.installPrompt = null;
    this.updateReady = false;
    this.views = new Map();
    this.currentView = null;
    this._closing = false;
    /** True while the poller runs but the car stopped answering (e.g. ignition switched off). */
    this.ecuLost = false;
    /** Current drive (connection to the car → ignition off/disconnect), sent to the API as a trip. */
    this.drive = null;
    this._lastAutoSync = 0;
    this._autoSyncTimer = null;
    /** Generation of runInit(): a newer init or a disconnect makes older ones give up. */
    this._initGen = 0;
    this._connectBusy = false;
    this._recStarting = false;
    this._lastPollErrorToast = 0;
    this._opSeq = 0;
    this._lastTripSave = 0;
    this.trip = new TripComputer(this.tripConfig());
    this.restoreTrip();
    this.recoverDrive(); // a drive cut short last time (needs the restored totals)
  }

  /** The trip computer survives app restarts (fill-up calibration spans days of driving). */
  restoreTrip() {
    if (typeof this.trip.restore !== 'function') return;
    try {
      const raw = globalThis.localStorage?.getItem(TRIP_KEY);
      if (raw) this.trip.restore(JSON.parse(raw));
    } catch { /* corrupted or unavailable: start fresh */ }
  }

  /** Saves the trip computer totals and, during a drive, the drive (its start values go with them). */
  saveTrip() {
    this._lastTripSave = Date.now();
    if (typeof this.trip.snapshot === 'function') {
      try { globalThis.localStorage?.setItem(TRIP_KEY, JSON.stringify(this.trip.snapshot())); } catch { /* storage full */ }
    }
    this.saveDrive();
  }

  // -------------------------------------------------------------------------
  // Basic state

  get connected() { return this.status === 'connected'; }

  /** True while an adapter link is open (car may or may not be answering). */
  get linkOpen() {
    return !!(this.elm && this.transport && this.transport.isOpen !== false);
  }

  log(dir, text) {
    const line = { t: Date.now(), dir, text: String(text) };
    this.logLines.push(line);
    if (this.logLines.length > 800) this.logLines.splice(0, this.logLines.length - 800);
    this.emit('log', line);
  }

  setStatus(status, detail = '') {
    this.status = status;
    this.statusDetail = detail;
    this.emit('status', { status, detail });
    this.updateWakeLock();
  }

  saveSettings(patch) {
    this.settings = updateSettings(patch);
    this.emit('settings', this.settings);
    return this.settings;
  }

  // -------------------------------------------------------------------------
  // Connection lifecycle

  /** Must be called from a click handler (the browser device choosers need a user gesture). */
  async connect(method = this.settings.connection.method) {
    // A double tap must not open two choosers / permission requests (status is still
    // 'disconnected' while the user picks the device).
    if (this.status === 'connecting' || this._connectBusy) return null;
    this._connectBusy = true;
    try {
      if (this.transport) await this.disconnect({ quiet: true });
      this.saveSettings({ connection: { method } });
      let transport;
      try {
        transport = await this.createTransport(method);
      } catch (err) {
        if (err?.code === 'NO_DEVICE' || err?.code === 'ABORTED' || err?.name === 'NotFoundError' || err?.name === 'AbortError') {
          toast('Nenhum dispositivo escolhido.');
        } else {
          toast(friendlyError(err, 'request'), { type: 'error', ms: 9000 });
          this.log('error', err?.message || String(err));
        }
        return null;
      }
      return await this.attach(transport);
    } finally {
      this._connectBusy = false;
    }
  }

  /** Reconnect without the chooser: last adapter (Android app) or a serial port already granted. */
  async reconnectGranted() {
    if (isAndroidApp()) {
      const device = lastDevice();
      if (!device) return null;
      if (this.transport) await this.disconnect({ quiet: true });
      return this.attach(createAndroidTransport(device));
    }
    try {
      const list = await getGrantedSerialTransports({ baudRate: this.settings.connection.baudRate });
      if (!list?.length) return null;
      if (this.transport) await this.disconnect({ quiet: true });
      return this.attach(list[0]);
    } catch (err) {
      toast(friendlyError(err, 'open'), { type: 'error', ms: 8000 });
      return null;
    }
  }

  async createTransport(method) {
    const baudRate = Number(this.settings.connection.baudRate) || 38400;
    switch (method) {
      case 'serial-bt': {
        if (isAndroidApp()) {
          const device = await pickPairedDevice();
          if (!device) {
            const err = new Error('Nenhum dispositivo escolhido.');
            err.code = 'NO_DEVICE';
            throw err;
          }
          return createAndroidTransport(device);
        }
        return requestSerialTransport({ mode: 'bluetooth', baudRate });
      }
      case 'serial-any': return requestSerialTransport({ mode: 'any', baudRate });
      case 'ble': return requestBleTransport();
      case 'sim':
      default: return createSimTransport(this.simOptions());
    }
  }

  simOptions() {
    const s = this.settings.sim || {};
    return {
      adapter: s.adapter || 'genuine',
      protocol: s.protocol || '6',
      ignition: s.ignition !== false,
      engineRunning: s.engineRunning !== false,
      hasMaf: !!s.hasMaf,
    };
  }

  async attach(transport) {
    this.transport = transport;
    this.initResult = null;
    this.vehicleInfo = null;
    this.latest.clear();
    this.history.clear();
    multiplexClose(transport);
    transport.onClose((err) => this.handleLinkLost(err));
    this.elm = new ELM327(transport, { onLog: (dir, text) => this.log(dir, text) });
    this.setStatus('connecting', 'Abrindo a conexão…');
    this.log('info', `Conectando via ${transport.label || transport.kind}`);
    try {
      await this.elm.open();
    } catch (err) {
      // Cancelled (Desconectar while opening) or superseded by a newer connection: whoever
      // replaced or closed this link already owns the teardown — touching it here would kill it.
      if (this.transport !== transport || err?.code === 'ABORTED') return null;
      this.log('error', [err?.message || String(err), err?.detail].filter(Boolean).join(' — '));
      this._closing = true; // the transport's close event is not a "link lost" here
      try { await this.safeClose(); } finally { this._closing = false; }
      this.cleanupLink();
      this.setStatus('disconnected');
      toast(err?.name === 'TransportError' ? err.message : friendlyError(err, 'open'), { type: 'error', ms: 9000 });
      return null;
    }
    if (this.transport !== transport) return null; // superseded while opening
    return this.runInit();
  }

  onInitStep(key, info) {
    this.connectSteps.push({ key, info, t: Date.now() });
    this.emit('connect-step', { key, info });
  }

  /**
   * (Re)initialises the adapter on the open link and starts live polling when the car answers.
   * Last call wins: a newer call (or a disconnect / link loss) makes an older one return early
   * after any await, so two inits never leave two pollers running.
   */
  async runInit({ protocol } = {}) {
    const elm = this.elm;
    if (!elm) return null;
    const gen = ++this._initGen;
    const stale = () => gen !== this._initGen || this.elm !== elm;
    await this.stopPolling();
    if (stale()) return null;
    this.ecuLost = false;
    this.obd = null;
    const c = this.settings.connection;
    const proto = protocol ?? (c.protocol && c.protocol !== '0' ? c.protocol : (c.lastProtocol || '0'));
    this.connectSteps = [];
    this.emit('connect-steps-reset');
    this.setStatus('connecting', 'Inicializando o adaptador…');
    // What the user wants, before init: the driver reports requested AND verified by this init.
    elm.setOptimizations({
      multiPid: c.multiPid !== false,
      responseCount: c.responseCount !== false,
      physical: c.physical !== false,
    });
    let res;
    try {
      res = await elm.init({
        protocol: proto,
        headers: c.headers !== false,
        onStep: (key, info) => { if (!stale()) this.onInitStep(key, info); },
      });
    } catch (err) {
      if (stale()) return null;
      this.log('error', err?.message || String(err));
      if (this.transport) {
        this.setStatus('no-ecu', friendlyError(err, 'init'));
        toast(friendlyError(err, 'init'), { type: 'error', ms: 8000 });
      }
      return null;
    }
    if (stale()) return null;
    this.initResult = res;
    this.emit('init', res);
    if (!res.connected) {
      this.endDrive();
      if (res.error?.code === 'ADAPTER_NOT_RESPONDING' || !res.adapterId) {
        // Nothing ELM-like answered: wrong device picked, or the adapter is wedged. Not the car.
        await this.closeQuietly();
        this.setStatus('disconnected', 'O dispositivo não respondeu como um adaptador OBD.');
        toast('O dispositivo escolhido não respondeu como um adaptador OBD (ELM327). Confira se escolheu o adaptador certo (ex.: "OBDII") e se ele está na tomada; se estiver, tire e coloque de novo.', { type: 'error', ms: 10000 });
        return res;
      }
      this.setStatus('no-ecu', res.error?.message || 'O adaptador respondeu, mas a central do carro não.');
      return res;
    }
    if (res.protocol?.code) this.saveSettings({ connection: { lastProtocol: res.protocol.code } });

    const obd = new OBD(elm);
    this.obd = obd;
    this.setStatus('connecting', 'Lendo a lista de sensores do carro…');
    let supported = [];
    try { supported = await obd.getSupportedPids(1); } catch (err) { this.log('error', `PIDs suportados: ${err?.message || err}`); }
    if (stale()) return null;
    if (!supported?.length) supported = res.supported01 || [];
    this.supported = new Set(supported.filter((p) => !BITMAP_PIDS.has(p)));
    this.supported.add(PSEUDO.ADAPTER_VOLTAGE);

    this.setStatus('connecting', 'Lendo a identificação do veículo…');
    let info = null;
    try { info = await obd.readVehicleInfo(); } catch { info = null; }
    if (stale() || this.obd !== obd) return null;
    this.vehicleInfo = info;
    this.emit('vehicle', this.vehicleInfo);

    this.startPolling();
    this.setStatus('connected', res.protocol?.name || '');
    this.beginDrive();
    this.emit('supported', this.supported);
    return res;
  }

  /** Closes the link without the "connection lost" handling (used when we decide to give up). */
  async closeQuietly() {
    this._closing = true;
    try {
      await this.stopPolling();
      await this.safeClose();
    } finally {
      this.cleanupLink();
      this._closing = false;
    }
  }

  startPolling() {
    if (!this.obd) return;
    const old = this.poller; // never leave an orphan poller behind
    this.poller = null;
    old?.stop().catch(() => {});
    this.poller = new LivePoller(this.obd, {
      onSample: (t, values) => this.onSample(t, values),
      onStats: (s) => { this.stats = s; this.emit('stats', s); },
      onError: (err) => this.onPollError(err),
    });
    this.updatePollSet();
    this.poller.start();
    if (this.pauseReasons.size) this.poller.pause().catch(() => {});
  }

  async stopPolling() {
    const p = this.poller;
    this.poller = null;
    if (p) {
      try { await p.stop(); } catch { /* ignore */ }
    }
  }

  async pausePolling(reason) {
    this.pauseReasons.add(reason);
    if (this.statusPill) this.renderStatus();
    if (this.poller) {
      try { await this.poller.pause(); } catch { /* ignore */ }
    }
  }

  resumePolling(reason) {
    this.pauseReasons.delete(reason);
    if (this.poller && this.pauseReasons.size === 0) this.poller.resume();
    if (this.statusPill) this.renderStatus();
  }

  /** Runs fn with live polling paused (DTC reads, diagnostics…). */
  async withPollerPaused(fn) {
    const reason = `op${++this._opSeq}`;
    await this.pausePolling(reason);
    try { return await fn(); } finally { this.resumePolling(reason); }
  }

  onPollError(err) {
    if (err?.code === 'DISCONNECTED') {
      this.handleLinkLost(err);
      return;
    }
    this.log('error', `Leitura: ${err?.message || err?.code || err}`);
    // The poller keeps retrying with backoff. Show the real situation (typically the ignition was
    // switched off) and come back to "connected" by itself when samples flow again (onSample).
    if (this.status === 'connected') {
      this.ecuLost = true;
      // Nothing here tells a transient read error from the ignition being switched off for good —
      // only time does. So the drive ends right away (the common case), but the recording with the
      // screen off is held for a while: the poller is still retrying, and if the car answers again
      // the rest of the route is collected instead of being lost (see startBackgroundGrace).
      this.startBackgroundGrace();
      this.endDrive(); // ignition off: the drive is over (a new one starts when the car answers again)
      this.setStatus('no-ecu', `A central do carro parou de responder. O app continua tentando e volta sozinho quando ela responder. (${err?.message || err?.code || 'sem resposta'})`);
      toast('O carro parou de responder. Se a ignição foi desligada, é normal: o app volta sozinho quando ela for ligada.', { type: 'warn', ms: 8000 });
      return;
    }
    const now = Date.now();
    if (!this.ecuLost && now - this._lastPollErrorToast > 15000) {
      this._lastPollErrorToast = now;
      toast(err?.message || 'A leitura está instável.', { type: 'warn', ms: 6000 });
    }
  }

  async handleLinkLost(err) {
    if (this._closing || !this.transport) return;
    this._closing = true;
    try {
      this.log('error', 'Conexão perdida' + (err?.message ? `: ${err.message}` : ''));
      this._initGen++;
      this.endDrive();
      await this.stopRecording();
      await this.stopPolling();
      this.cleanupLink();
      this.setStatus('disconnected', 'A conexão com o adaptador caiu.');
      toast('A conexão com o adaptador caiu. Confira se ele continua na tomada e toque em Conectar.', { type: 'error', ms: 9000 });
    } finally {
      this._closing = false;
    }
  }

  async disconnect({ quiet = false } = {}) {
    if (this._closing) return;
    this._closing = true;
    try {
      this._initGen++; // any init still running gives up
      this.endDrive();
      await this.stopRecording();
      // Do not wait for the request in flight first (an automatic protocol search can take up to
      // 25 s): closing the link makes it fail at once.
      const p = this.poller;
      this.poller = null;
      const stopping = p ? p.stop().catch(() => {}) : null;
      await this.safeClose();
      if (stopping) await stopping;
    } finally {
      this.cleanupLink();
      this._closing = false;
      this.setStatus('disconnected');
      if (!quiet) toast('Desconectado.');
    }
  }

  async safeClose() {
    try {
      if (this.elm) await this.elm.close();
      else if (this.transport) await this.transport.close();
    } catch { /* already closed */ }
  }

  cleanupLink() {
    this.ecuLost = false;
    this.endBackgroundGrace(); // no link left: there is no recovery to wait for
    this.poller = null;
    this.obd = null;
    this.elm = null;
    this.transport = null;
    this.stats = null;
    this.supported = new Set();
    this.pollSet = { fast: [], slow: [] };
    this.pauseReasons.clear();
  }

  // -------------------------------------------------------------------------
  // Polling set and samples

  /** Dashboard PIDs adjusted to the car (0x42 falls back to the adapter voltage). */
  dashboardPids() {
    const list = this.settings.dashboard?.pids || [];
    const known = this.supported.size > 1;
    const out = [];
    for (const p of list) {
      let pid = Number(p);
      if (pid === 0x42 && known && !this.supported.has(0x42)) pid = PSEUDO.ADAPTER_VOLTAGE;
      if (!PIDS[pid]) continue;
      if (known && pid < 0x1000 && !this.supported.has(pid)) continue;
      if (!out.includes(pid)) out.push(pid);
    }
    return out;
  }

  isAvailable(pid) {
    if (pid >= 0x2000) return true; // derived trip channels
    if (pid === PSEUDO.ADAPTER_VOLTAGE) return this.linkOpen;
    return this.supported.has(pid);
  }

  /** A view (or the recorder) declares which PIDs it needs polled. */
  setNeeds(consumer, pids) {
    this.needs.set(consumer, new Set(pids));
    this.updatePollSet();
  }

  clearNeeds(consumer) {
    if (this.needs.delete(consumer)) this.updatePollSet();
  }

  updatePollSet() {
    const want = new Set([...TRIP_PIDS, ...COUNTER_PIDS]);
    for (const p of this.dashboardPids()) want.add(p);
    for (const set of this.needs.values()) for (const p of set) want.add(p);
    const ok = [...want].filter((p) => p < 0x2000 && PIDS[p] && !BITMAP_PIDS.has(p) && this.isAvailable(p));
    const slowSet = new Set([...(this.settings.dashboard?.slowPids || []).map(Number), ...COUNTER_PIDS]);
    const fast = ok.filter((p) => !slowSet.has(p));
    const slow = ok.filter((p) => slowSet.has(p));
    this.pollSet = { fast, slow };
    if (this.poller) this.poller.setPids(fast, slow);
    this.emit('pollset', this.pollSet);
  }

  onSample(t, values) {
    // Only a reply from the car itself counts: the adapter answers the battery voltage (0x1001)
    // even with the ignition off.
    if (this.ecuLost && this.status === 'no-ecu' && [...values].some(([pid, v]) => pid < 0x1000 && v != null)) {
      this.ecuLost = false;
      this.setStatus('connected', this.initResult?.protocol?.name || '');
      this.beginDrive();
      // After beginDrive: the new drive already holds the service, which never came down (so there
      // is no start from the background for Android to refuse).
      this.endBackgroundGrace();
      toast('O carro voltou a responder.', { type: 'ok' });
    }
    for (const [pid, v] of values) {
      this.latest.set(pid, { value: v, t });
      this.pushHistory(pid, t, v);
    }
    if (this.drive) {
      const speed = values.get(0x0D);
      if (typeof speed === 'number' && speed > this.drive.maxSpeedKmh) this.drive.maxSpeedKmh = speed;
      // This cycle's readings (already in `latest`), end values included: a drive cut short by
      // the system keeps the last ones it saw (see saveDrive).
      if (values.has(0x31) || values.has(0xA6)) this.captureCounters(this.drive);
    }
    const get = (pid) => {
      const v = values.get(pid);
      if (v != null) return v;
      const l = this.latest.get(pid);
      return l && t - l.t < STALE_MS && l.value != null ? l.value : undefined;
    };
    // Deceleration fuel cut-off: with the MAP method the air flow stays positive while coasting
    // in gear, but the injectors are off. Fuel system status 4 (open loop: high load OR fuel cut)
    // only means fuel cut at low load while moving. Use this cycle's reading only — a stale 4 would
    // zero the fuel after coasting ends. A commanded lambda near the 2.0 ceiling also means cut-off.
    const sys = values.get(0x03);
    const load = get(0x04);
    const speedNow = get(0x0D);
    const lambdaNow = get(0x44);
    const fuelCut = (sys === 4 && load != null && load < 30 && speedNow != null && speedNow > 10)
      || (lambdaNow != null && lambdaNow >= 1.9);
    this.trip.update({
      t,
      speedKmh: get(0x0D),
      mafGs: get(0x10),
      mapKpa: get(0x0B),
      rpm: get(0x0C),
      iatC: get(0x0F),
      lambda: fuelCut ? undefined : lambdaNow,
      fuelRateLph: get(0x5E),
      ethanolPct: this.settings.vehicle?.fuel === 'flex' ? get(0x52) : undefined,
      fuelCut,
    });
    // Every 15 s while samples arrive (this also moves the saved drive's lastSeenAt). Also when the
    // clock was set back: otherwise nothing would be saved until it caught up.
    if (Math.abs(t - (this._lastTripSave || 0)) > 15000) this.saveTrip();
    const st = this.trip.state || {};
    const derived = new Map([
      [PSEUDO.FUEL_RATE_LH, st.instRatePerHour ?? null],
      [PSEUDO.ECONOMY_KML, st.instKmPerUnit ?? null],
      [PSEUDO.TRIP_DISTANCE_KM, st.distanceKm ?? null],
    ]);
    for (const [pid, v] of derived) {
      this.latest.set(pid, { value: v, t });
      this.pushHistory(pid, t, v);
    }
    if (this.recorder?.recording) {
      this.recorder.push(t, this.recColumns.map((c) => {
        const l = this.latest.get(c.id);
        return l && t - l.t < STALE_MS ? l.value ?? null : null;
      }));
    }
    this.emit('sample', { t, values, derived });
  }

  pushHistory(pid, t, v) {
    let arr = this.history.get(pid);
    if (!arr) { arr = []; this.history.set(pid, arr); }
    arr.push([t, v]);
    if (t - arr[0][0] > HISTORY_MS + 30000) {
      let cut = 0;
      while (cut < arr.length && t - arr[cut][0] > HISTORY_MS) cut++;
      arr.splice(0, cut);
    }
  }

  /** Latest value if fresh, else null. */
  value(pid) {
    const l = this.latest.get(pid);
    if (!l || Date.now() - l.t > STALE_MS) return null;
    return l.value ?? null;
  }

  // -------------------------------------------------------------------------
  // Trip computer

  tripConfig() {
    const v = this.settings.vehicle || {};
    return {
      fuel: v.fuel, ethanolShare: v.ethanolShare, displacementL: v.displacementL,
      ve: v.ve, correction: v.correction, pricePerUnit: v.pricePerUnit,
    };
  }

  updateVehicle(patch) {
    this.saveSettings({ vehicle: patch });
    this.trip.setConfig(this.tripConfig());
    this.saveTrip(); // a change of fuel unit (L ↔ m³) zeroes the fuel totals
    this.emit('vehicle-settings', this.settings.vehicle);
  }

  unitFor(id) {
    const u = this.trip.state?.unit || 'L';
    if (id === PSEUDO.FUEL_RATE_LH) return u === 'm³' ? 'm³/h' : 'L/h';
    if (id === PSEUDO.ECONOMY_KML) return u === 'm³' ? 'km/m³' : 'km/L';
    return PIDS[id]?.unit ?? '';
  }

  // -------------------------------------------------------------------------
  // Drives (trips sent to the OBD Livre API, docs/API.md)

  tripSnapshot() {
    const st = this.trip.state || {};
    return {
      distanceKm: st.distanceKm || 0,
      fuelUsed: st.fuelUsed || 0,
      durationS: st.durationS || 0,
      idleFuelUsed: st.idleFuelUsed || 0,
      cost: Number.isFinite(st.cost) ? st.cost : 0,
    };
  }

  beginDrive() {
    if (this.drive || this.transport?.kind === 'sim') return; // simulated drives never reach the API
    this.drive = {
      id: newId(),
      startedAt: Date.now(),
      start: this.tripSnapshot(),
      carry: { distanceKm: 0, fuelUsed: 0, durationS: 0, idleFuelUsed: 0, cost: 0 },
      maxSpeedKmh: 0,
      // Car counters: start = first reading of this drive, end = last one (see onSample).
      counters: { carDistanceStartKm: null, odometerStartKm: null },
    };
    this.captureCounters(this.drive, true);
    this.saveTrip(); // saves the drive too: from now on it survives the app being killed
    this.updateBackgroundRecording(); // from now on the screen may be turned off
  }

  /**
   * Saves the drive in progress with the time it was last known to be going (lastSeenAt), so a
   * drive cut short by the system (app killed before ignition off) still reaches the API: see
   * recoverDrive. Called by saveTrip, i.e. every 15 s while samples arrive and when the app is
   * hidden or closed.
   */
  saveDrive() {
    const d = this.drive;
    if (!d) return;
    const saved = { ...d, vin: this.vehicleInfo?.vin || null, lastSeenAt: Date.now() };
    try { globalThis.localStorage?.setItem(DRIVE_KEY, JSON.stringify(saved)); } catch { /* storage full */ }
  }

  clearSavedDrive() {
    try { globalThis.localStorage?.removeItem(DRIVE_KEY); } catch { /* unavailable */ }
  }

  /**
   * At startup (after restoreTrip): a drive saved by saveDrive that never ended is finished the way
   * endDrive does it, ending when it was last seen, and queued. The saved drive is removed in any
   * case (also when invalid or too short), so it is never queued twice.
   * @returns {object|null} the queued trip
   */
  recoverDrive() {
    let raw = null;
    try { raw = globalThis.localStorage?.getItem(DRIVE_KEY) ?? null; } catch { return null; }
    if (raw == null) return null;
    try {
      const d = parseSavedDrive(raw);
      const trip = d && buildTripRecord(d, {
        totals: this.tripSnapshot(),
        endedAt: d.lastSeenAt,
        unit: this.trip.state?.unit,
        // A restored trip computer has no live rate (state.method is null) but keeps the last method.
        method: this.trip.state?.method || this.trip.snapshot?.()?.method,
        vehicle: this.settings.vehicle,
        vin: d.vin,
      });
      if (!trip) return null;
      queueTrip(trip);
      this.log('info', `Viagem interrompida recuperada: ${fmtNum(trip.distanceKm, 1)} km (o app foi fechado antes do fim da viagem).`);
      return trip;
    } catch (err) {
      console.error(err); // never block the app from starting
      return null;
    } finally {
      this.clearSavedDrive();
    }
  }

  /** Copies fresh 0x31/0xA6 readings into the drive (start values only once). */
  captureCounters(drive, startOnly = false) {
    if (!drive) return;
    const dist = this.value(0x31);
    const odo = this.value(0xA6);
    if (drive.counters.carDistanceStartKm == null && dist != null) drive.counters.carDistanceStartKm = dist;
    if (drive.counters.odometerStartKm == null && odo != null) drive.counters.odometerStartKm = odo;
    if (startOnly) return;
    if (dist != null) drive.counters.carDistanceEndKm = dist;
    if (odo != null) drive.counters.odometerEndKm = odo;
  }

  /** Ends the current drive; queues it (and sends it when configured) unless it is trivially short. */
  endDrive() {
    const d = this.drive;
    if (!d) return null;
    this.captureCounters(d);
    this.drive = null;
    this.updateBackgroundRecording();
    const trip = buildTripRecord(d, {
      totals: this.tripSnapshot(),
      endedAt: Date.now(),
      unit: this.trip.state?.unit,
      method: this.trip.state?.method,
      vehicle: this.settings.vehicle,
      vin: this.vehicleInfo?.vin,
    });
    if (trip) queueTrip(trip);
    // After queueing: if the app dies in between, the next start queues the same id again, and
    // the queue (and the API) replace a trip by id.
    this.clearSavedDrive();
    if (!trip) return null;
    this.saveTrip();
    this.emit('drive-ended', trip);
    if (loadSyncConfig().auto && isConfigured()) this.sync();
    return trip;
  }

  /** "Zerar viagem": keeps what the current drive already covered before resetting the trip computer. */
  resetTrip() {
    const d = this.drive;
    if (d) {
      const now = this.tripSnapshot();
      for (const k of Object.keys(d.carry)) d.carry[k] += Math.max(0, now[k] - d.start[k]);
    }
    this.trip.reset();
    if (d) d.start = this.tripSnapshot();
    this.saveTrip();
  }

  /** Sends queued trips to the API (no-op when not configured). */
  async sync() {
    let r;
    try {
      r = await syncNow();
    } catch (err) {
      r = { sent: 0, dropped: 0, pending: pendingTrips().length, error: err?.message || String(err) };
    }
    // syncNow wrote the settings the server derives into the stored settings; this.settings and the
    // trip computer only see them here. This belongs on this path and not in the Integração card:
    // showView creates each view on demand, so with the app on Início that card does not exist yet,
    // and the version is already recorded as applied — no later sync would offer the values again.
    if (r.vehicle?.applied && Object.keys(r.vehicle.patch ?? {}).length) this.updateVehicle(r.vehicle.patch);
    this.emit('sync', r);
    if (r.sent) this.log('info', `Integração: ${r.sent} viagem(ns) enviada(s).`);
    // dropped: trips the server refused, moved to the rejected list so they never block the queue.
    const refused = r.dropped > 0;
    if (refused) {
      const n = r.dropped;
      this.log('error', `Integração: ${n} ${n === 1 ? 'viagem recusada' : 'viagens recusadas'} pelo servidor (veja Ajustes → Integração).`);
    }
    // A failure keeps its trip queued: with trips refused and nothing left in the queue, the error
    // is only the report of those refusals (already logged).
    if (r.error && !(refused && !r.pending)) this.log('error', `Integração: ${r.error}`);
    return r;
  }

  /**
   * Background sync (app opened, back to foreground, the timer of startAutoSync, network back): the
   * queue goes out and the settings the server derives from the fill-ups come in, so a new price or
   * fuel reaches the app with no trip to send. No request without automatic sending set up, and at
   * most one try a minute.
   */
  autoSync() {
    const cfg = loadSyncConfig();
    if (!cfg.auto || !isConfigured(cfg)) return;
    const now = Date.now();
    // (Math.abs: a clock set back must not hold the queue until it catches up.)
    if (Math.abs(now - this._lastAutoSync) < 60000) return;
    this._lastAutoSync = now;
    this.sync();
  }

  /** While the app is open, retries the queue every 2 min and as soon as the network is back. */
  startAutoSync() {
    if (this._autoSyncTimer) return;
    this._autoSyncTimer = setInterval(() => this.autoSync(), AUTO_SYNC_EVERY_MS);
    globalThis.addEventListener?.('online', () => this.autoSync());
  }

  // -------------------------------------------------------------------------
  // Recording

  async ensureStore() {
    if (!this.store) this.store = await openStore();
    return this.store;
  }

  get recording() { return !!this.recorder?.recording; }

  async startRecording() {
    if (!this.connected) { toast('Conecte ao carro para gravar.'); return; }
    if (this.recording || this._recStarting) return; // double tap while starting
    this._recStarting = true;
    try {
      await this._startRecording();
    } finally {
      this._recStarting = false;
    }
  }

  async _startRecording() {
    let store;
    try { store = await this.ensureStore(); } catch (err) {
      toast('Não foi possível abrir o armazenamento do navegador: ' + (err?.message || err), { type: 'error' });
      return;
    }
    if (!this.connected) return; // the link dropped meanwhile
    const ids = [...new Set([...this.pollSet.fast, ...this.pollSet.slow, PSEUDO.FUEL_RATE_LH, PSEUDO.ECONOMY_KML, PSEUDO.TRIP_DISTANCE_KM])];
    this.recColumns = ids.filter((id) => PIDS[id]).map((id) => ({
      id, key: PIDS[id].key, name: PIDS[id].name, unit: this.unitFor(id), decimals: PIDS[id].decimals ?? 1,
    }));
    this.needs.set('recorder', new Set(ids));
    this.updatePollSet();
    let warned = false;
    this.recorder = new Recorder(store, {
      vehicle: this.vehicleMeta(),
      columns: this.recColumns,
      onError: (err) => {
        this.log('error', `Gravação: ${err?.message || err}`);
        if (warned) return;
        warned = true; // one toast per recording; the REC pill keeps running and later flushes retry
        toast(`A gravação não está conseguindo salvar: ${err?.message || err}. Libere espaço no aparelho.`, { type: 'error', ms: 9000 });
      },
    });
    const rec = this.recorder;
    try {
      await rec.start();
    } catch (err) {
      if (this.recorder === rec) this.recorder = null;
      this.clearNeeds('recorder');
      toast('Não foi possível iniciar a gravação: ' + (err?.message || err), { type: 'error' });
      return;
    }
    if (!this.connected) {
      // Disconnected while the session was being created: close it right away.
      try { await rec.stop(); } catch { /* nothing recorded */ }
      this.clearNeeds('recorder');
      this.emit('recording', { recording: false });
      return;
    }
    this.emit('recording', { recording: true, startedAt: rec.startedAt });
    this.updateBackgroundRecording();
    toast('Gravando. Os dados ficam só neste aparelho.', { type: 'ok' });
  }

  async stopRecording() {
    const rec = this.recorder;
    if (!rec?.recording) return null;
    let meta = null;
    let failed = false;
    try {
      meta = await rec.stop({ trip: { ...this.trip.state } });
    } catch (err) {
      failed = true;
      toast('Erro ao salvar o final da gravação: ' + (err?.message || err), { type: 'error', ms: 9000 });
    }
    this.clearNeeds('recorder');
    this.emit('recording', { recording: false, meta });
    this.updateBackgroundRecording();
    this.emit('sessions-changed');
    const dropped = rec.droppedFrames || 0;
    if (!failed && !dropped) toast(`Gravação salva: ${fmtNum(rec.frameCount, 0)} amostras.`, { type: 'ok' });
    else if (!failed) toast(`Gravação salva com falhas: ${fmtNum(dropped, 0)} amostras não puderam ser gravadas.`, { type: 'warn', ms: 8000 });
    return meta;
  }

  vehicleMeta() {
    return {
      label: this.settings.vehicle?.label || '',
      vin: this.vehicleInfo?.vin || null,
      protocol: this.initResult?.protocol?.name || null,
      protocolCode: this.initResult?.protocol?.code || null,
    };
  }

  // -------------------------------------------------------------------------
  // Wake lock

  async updateWakeLock() {
    const want = !!this.settings.ui?.keepScreenOn
      && (this.status === 'connected' || this.status === 'connecting')
      && document.visibilityState === 'visible';
    if (window.AndroidApp?.setKeepScreenOn) {
      try { window.AndroidApp.setKeepScreenOn(want || (this.status === 'no-ecu' && !!this.settings.ui?.keepScreenOn)); } catch { /* ignore */ }
      return;
    }
    try {
      if (want && !this.wakeLock && 'wakeLock' in navigator) {
        const lock = await navigator.wakeLock.request('screen');
        this.wakeLock = lock;
        lock.addEventListener('release', () => { if (this.wakeLock === lock) this.wakeLock = null; });
      } else if (!want && this.wakeLock) {
        const lock = this.wakeLock;
        this.wakeLock = null;
        await lock.release();
      }
    } catch { /* not allowed now; try again on the next change */ }
  }

  // -------------------------------------------------------------------------
  // Recording with the screen off (Android app)

  /**
   * Keeps the native background recording up exactly while there is something to collect: a drive
   * or a recording in progress. Inside the Android app that is a foreground service with a partial
   * wake lock plus a page that goes on counting as visible to the WebView engine; without it the
   * engine throttles the reading loop to one cycle a minute as soon as the screen goes off, the
   * trip computer stops adding distance (it never integrates across gaps over 5 s) and the
   * kilometres of the rest of the route come back from the API as kmWithoutApp. Outside the app
   * (browser, tests) there is no bridge and this does nothing.
   */
  updateBackgroundRecording() {
    // `_bgGrace`: the car stopped answering and may come back in seconds, so the service is held
    // instead of being dropped and started again from the background, which Android 12+ refuses
    // (see startBackgroundGrace). Tied to `ecuLost`, it can only hold a service that is already
    // up — never put one up, as there would be nothing to collect.
    const want = !!(this.drive || this.recording || (this._bgGrace && this.ecuLost));
    if (want === this._bgWanted) return;
    this._bgWanted = want;
    const gen = ++this._bgGen;
    if (!want) {
      stopBackgroundRecording();
      return;
    }
    this.enableBackgroundRecording(gen);
  }

  /**
   * Asks for the notification permission at the moment it is needed (the first drive, never when
   * the app opens) and puts the service up. Nothing here can stop the drive: refused, the app goes
   * on exactly as before (screen on) and says so once.
   *
   * The start being accepted is not the service being up: the promotion to the foreground happens
   * later and can still fail. So the user is only told the phone can be put away once the Java
   * side reports the service really is holding the process (confirmBackgroundRecording).
   * @param {number} gen generation of updateBackgroundRecording that asked for it
   */
  async enableBackgroundRecording(gen) {
    if (!backgroundStatus().supported) return;
    const notifications = await ensureNotificationPermission();
    if (gen !== this._bgGen) return; // the drive ended while the request was on screen
    const r = startBackgroundRecording();
    if (!r.ok) {
      this.log('error', `Gravação com a tela apagada: ${r.message}`);
      this.warnBackgroundOnce(SCREEN_ON_WARNING, 'service');
      return;
    }
    const running = await confirmBackgroundRecording({ timeoutMs: this.bgConfirmMs });
    if (gen !== this._bgGen) return; // the drive ended while the service was coming up
    if (!running) {
      this.log('error', 'Gravação com a tela apagada: o serviço não chegou ao primeiro plano.');
      this.warnBackgroundOnce(SCREEN_ON_WARNING, 'service');
      return;
    }
    this.log('info', 'Gravando com a tela apagada: pode guardar o celular.');
    if (!notifications) {
      this.log('error', 'Gravação com a tela apagada: sem permissão para mostrar a notificação.');
      this.warnBackgroundOnce('O app vai gravar com a tela apagada, mas sem o aviso na barra de notificações: a permissão foi negada. Para ver o aviso, libere as notificações nas configurações do app.', 'notifications');
    }
  }

  /**
   * The service really went up or came down, as the Java side reports it ("background-state").
   * Android can also stop it in the middle of the drive, and the page is the only one that can
   * tell the user what to do about it: what the page asked for would go on saying all is well.
   * @param {boolean} running
   */
  onBackgroundState(running) {
    // Not wanted: this is the stop the page itself asked for. Up all the same: an event left over
    // from the stop of the previous drive, which the state asked for right now settles.
    if (running || !this._bgWanted || backgroundStatus().running) return;
    this.log('error', 'Gravação com a tela apagada: o Android derrubou o serviço.');
    this.warnBackgroundOnce('O app parou de gravar com a tela apagada. Deixe a tela ligada até o fim da viagem (Ajustes → Manter a tela ligada), senão os quilômetros rodados não entram no cálculo do consumo.', 'service');
  }

  /**
   * Back in the foreground: a service that should be up and is not can be started now, which is
   * the only moment Android 12+ allows it. Nothing to do when the state already agrees.
   */
  retryBackgroundRecording() {
    if (!this._bgWanted) return;
    const st = backgroundStatus();
    if (!st.supported || st.running) return;
    this.enableBackgroundRecording(++this._bgGen);
  }

  /**
   * Holds the recording with the screen off while the car may answer again. onPollError cannot
   * tell a transient read error from the ignition being switched off, and ends the drive either
   * way; the poller keeps retrying, so the service (and with it the page's reading loop) is kept
   * up for `bgGraceMs`. A recovery inside the window costs nothing: the service never came down,
   * so there is no start from the background for Android to refuse, and the rest of the route is
   * measured. Past the window the ignition really was switched off: the wake lock is let go.
   */
  startBackgroundGrace() {
    if (!this._bgWanted) return; // nothing up to hold (and this must never put one up)
    this._bgGrace = true;
    if (this._bgGraceTimer != null) clearTimeout(this._bgGraceTimer);
    const t = setTimeout(() => {
      if (this._bgGrace && !this.drive && !this.recording) {
        this.log('info', 'A central do carro não voltou a responder: nada mais a gravar com a tela apagada.');
      }
      this.endBackgroundGrace();
    }, this.bgGraceMs);
    t?.unref?.(); // an open window must not keep the process alive on its own
    this._bgGraceTimer = t;
  }

  /** Ends the grace window (the car answered, the link dropped, or the time ran out). */
  endBackgroundGrace() {
    if (this._bgGraceTimer != null) {
      clearTimeout(this._bgGraceTimer);
      this._bgGraceTimer = null;
    }
    if (!this._bgGrace) return;
    this._bgGrace = false;
    this.updateBackgroundRecording();
  }

  /**
   * One warning per app run and per subject: being told the same thing again gives the user
   * nothing new to do, but these are different things to do — "keep the screen on" means the
   * kilometres are being lost, while "there is no line in the notification shade" means the
   * recording is working — so one must never swallow the other.
   * @param {string} message
   * @param {string} [subject] what the warning is about
   */
  warnBackgroundOnce(message, subject = 'service') {
    if (this._bgWarned.has(subject)) return;
    this._bgWarned.add(subject);
    toast(message, { type: 'warn', ms: 10000 });
  }

  // -------------------------------------------------------------------------
  // Shell and navigation

  buildShell() {
    const root = document.getElementById('app');
    this.statusPill = el('button', { class: 'status-pill off', type: 'button', on: { click: () => this.navigate('inicio') } });
    this.recPill = el('button', { class: 'rec-pill', type: 'button', hidden: true, title: 'Gravando — toque para ver o painel', on: { click: () => this.navigate('painel') } });
    const topbar = el('header', { class: 'topbar' },
      el('a', { class: 'brand', href: '#inicio' },
        el('img', { src: 'icons/icon.svg', alt: '', width: 26, height: 26 }),
        el('span', { text: 'OBD Livre' })),
      el('div', { class: 'topbar-right' },
        this.recPill, this.statusPill,
        el('a', { class: 'icon-btn', href: '#terminal', 'aria-label': 'Terminal', title: 'Terminal' }, icon('terminal')),
        el('a', { class: 'icon-btn', href: '#ajustes', 'aria-label': 'Ajustes', title: 'Ajustes' }, icon('sliders'))));
    this.viewHost = el('main', { class: 'views', id: 'views' });
    this.tabbar = el('nav', { class: 'tabbar', 'aria-label': 'Navegação principal' },
      TABS.map((t) => el('a', { href: '#' + t.id, class: 'tab', dataset: { tab: t.id } }, icon(t.icon, { size: 22 }), el('span', { text: t.label }))));
    clear(root).append(topbar, this.viewHost, this.tabbar);

    this.on('status', () => this.renderStatus());
    this.on('stats', () => this.renderStatus());
    this.on('recording', () => this.renderRec());
    setInterval(() => this.renderRec(), 1000);
    this.renderStatus();
  }

  renderStatus() {
    const map = {
      disconnected: ['Desconectado', 'off'],
      connecting: ['Conectando…', 'busy'],
      connected: ['Conectado', 'on'],
      'no-ecu': ['Carro sem resposta', 'warn'],
    };
    const [text, cls] = map[this.status] || map.disconnected;
    let rate = '';
    if (this.status === 'connected') {
      if (this.pauseReasons.size) rate = ' · pausado';
      else if (this.stats?.cyclesPerSec) rate = ` · ${fmtNum(this.stats.cyclesPerSec, 1)}/s`;
    }
    this.statusPill.className = `status-pill ${cls}`;
    this.statusPill.title = this.statusDetail || text;
    clear(this.statusPill).append(el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { class: 'status-text', text: text + rate }));
  }

  renderRec() {
    if (!this.recPill) return;
    const on = this.recording;
    this.recPill.hidden = !on;
    if (on) {
      clear(this.recPill).append(el('span', { class: 'rec-dot', 'aria-hidden': 'true' }), `REC ${fmtClock(Date.now() - (this.recorder.startedAt || Date.now()))}`);
    }
  }

  navigate(id) {
    if (location.hash !== '#' + id) location.hash = id;
    else this.showView(id);
  }

  showView(id) {
    const all = [...TABS, ...EXTRA_VIEWS];
    const def = all.find((v) => v.id === id) || TABS[0];
    if (this.currentView?.id === def.id) return;
    if (this.currentView) {
      try { this.currentView.instance.onHide?.(); } catch (err) { console.error(err); }
      this.currentView.instance.element.hidden = true;
    }
    let inst = this.views.get(def.id);
    if (!inst) {
      inst = def.create(this);
      this.views.set(def.id, inst);
      this.viewHost.append(inst.element);
    }
    inst.element.hidden = false;
    this.currentView = { id: def.id, instance: inst };
    try { inst.onShow?.(); } catch (err) { console.error(err); }
    for (const a of this.tabbar.querySelectorAll('.tab')) {
      const active = a.dataset.tab === def.id;
      a.classList.toggle('active', active);
      if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    document.title = `${def.label} · OBD Livre`;
    window.scrollTo(0, 0);
  }

  applyUpdate() { applyUpdate(); }
}

// ---------------------------------------------------------------------------
// Boot

function boot() {
  const app = new App();
  window.obdLivre = app; // handy for debugging from the console
  app.buildShell();
  addEventListener('hashchange', () => app.showView(location.hash.slice(1)));
  app.showView(location.hash.slice(1) || 'inicio');
  document.addEventListener('visibilitychange', () => {
    app.updateWakeLock();
    if (document.visibilityState === 'visible') app.autoSync();
    else app.saveTrip(); // the system may kill the app while it is in the background
  });
  addEventListener('pagehide', () => app.saveTrip());
  setTimeout(() => app.autoSync(), 3000); // trips left in the queue last time (or recovered now)
  app.startAutoSync(); // then every 2 min while open, and when the network comes back
  addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
    app.log('error', `Erro inesperado: ${e.reason?.message || e.reason}`);
  });
  // Inside the Android app the pages come from the APK itself: no service worker or install prompt.
  if (isAndroidApp()) {
    document.documentElement.classList.add('native-app');
    // A reload of the page leaves the native Bluetooth link of the previous page open, with nobody
    // reading it: close it so the next connection starts clean. Same for the background recording
    // of the page that is gone (its service would be holding a wake lock for nothing).
    try {
      if (bluetoothStatus().connected) window.AndroidBluetooth.disconnect();
      stopBackgroundRecording();
    } catch (err) {
      console.error(err);
    }
    // While a drive is recorded with the screen off the page keeps counting as visible, so
    // visibilitychange above never fires: this is the only cue that the app went to the background.
    onAppVisibility((visible) => {
      app.updateWakeLock();
      if (visible) {
        app.autoSync();
        // Coming back to the front is the only moment Android 12+ allows the service to be
        // started: a drive left without it (the ignition switched on again away from the app)
        // gets it back now.
        app.retryBackgroundRecording();
      } else app.saveTrip(); // the system may kill the app while it is in the background
    });
    // The real state of the service, which can fail to come up or be stopped by the system later.
    onBackgroundState((running) => app.onBackgroundState(running));
    return;
  }
  try {
    registerServiceWorker({
      onUpdateReady: () => {
        app.updateReady = true;
        app.emit('update-ready');
        toast('Nova versão disponível. Abra Ajustes para atualizar.', { ms: 7000 });
      },
    });
  } catch (err) { console.warn('Service worker indisponível', err); }
  try {
    listenInstallPrompt((promptFn) => {
      if (typeof promptFn === 'function') app.installPrompt = promptFn;
      app.emit('install-available');
    }, {
      onInstalled: () => {
        app.installPrompt = null;
        app.emit('install-available');
        toast('App instalado. Abra pelo ícone na tela inicial.', { type: 'ok' });
      },
    });
  } catch { /* install prompt not supported */ }
}

// Only in a page: the tests import App and the drive helpers without a DOM.
if (typeof document !== 'undefined') boot();
