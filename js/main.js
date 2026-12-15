// OBD Livre — application controller and shell.
// Owns the connection lifecycle (transport → ELM327 → OBD → LivePoller), the latest values and
// short history used by the views, the trip computer of the current connection (in memory), the
// live sending of the readings to the OBD Livre API (js/data/streamer.js), navigation, the wake lock
// and the background service that keeps the reading and the sending going with the screen off.
// Nothing is kept on the phone: the server stores the readings and builds the trips.

import { el, icon, clear, toast, fmtNum } from './ui/dom.js';
import { loadSettings, updateSettings } from './data/settings.js';
import { ELM327 } from './elm/elm327.js';
import { OBD, LivePoller } from './obd/obd.js';
import { PIDS, PSEUDO } from './obd/pids.js';
import { TripComputer } from './obd/fuel.js';
import { TripSampleBuilder } from './obd/trip-sample.js';
import { isConfigured, pullServerSettings } from './data/sync.js';
import { ReadingStreamer, describeStreamStatus } from './data/streamer.js';
import { cleanupLegacyData } from './data/legacy.js';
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

export const APP_VERSION = '0.4.0';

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
/** While the app is open, the settings the server derives are read this often (App#startAutoSync). */
const AUTO_SYNC_EVERY_MS = 2 * 60 * 1000;
/**
 * The car's own distance counters, always polled (slowly) so they go with the readings: the API
 * measures km between fill-ups with them even across drives made without the app. 0x31 = km since
 * the fault codes were last cleared (almost every car), 0xA6 = odometer (newer ECUs only).
 */
export const COUNTER_PIDS = [0x31, 0xA6];
const BITMAP_PIDS = new Set([0x00, 0x20, 0x40, 0x60, 0x80, 0xA0, 0xC0, 0xE0]);
/**
 * How long the service of the screen off is held after the car stopped answering, waiting for it
 * to answer again (App#startBackgroundGrace). A transient read error is recovered in seconds; past
 * this, the ignition really was switched off and there is nothing left to collect.
 */
const BG_GRACE_MS = 2 * 60 * 1000;
/** How long the page waits for the service to confirm it reached the foreground. */
const BG_CONFIRM_MS = 4000;
/** The only thing the user can do when the service is not up: the kilometres depend on it. */
const SCREEN_ON_WARNING = 'Não foi possível seguir lendo o carro com a tela apagada. Deixe a tela ligada até o fim da viagem (Ajustes → Manter a tela ligada), senão as leituras param de ir para o servidor e os quilômetros rodados não entram no cálculo do consumo.';
/** Said once per app run when a drive starts with no server set up. */
const NO_SERVER_WARNING = 'Servidor não configurado: as leituras do carro não estão indo para lugar nenhum (o app não guarda nada no celular). Informe o endereço e o token em Ajustes → Integração.';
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
    this.wakeLock = null;
    /** True while the native background service is wanted (see updateBackgroundRecording). */
    this._bgWanted = false;
    /** Generation of the background service: a drive that ends makes an older start give up. */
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
    /**
     * Current drive (the car answering → ignition off/disconnect): its readings go live to the API,
     * which builds the trip with the same id. { id, startedAt }.
     */
    this.drive = null;
    this._lastAutoSync = 0;
    this._autoSyncTimer = null;
    /** Generation of runInit(): a newer init or a disconnect makes older ones give up. */
    this._initGen = 0;
    this._connectBusy = false;
    this._lastPollErrorToast = 0;
    this._opSeq = 0;
    this._warnedNoServer = false;
    /** The trip computer of the current connection (Consumo), in memory only. */
    this.trip = new TripComputer(this.tripConfig());
    this.tripSamples = new TripSampleBuilder();
    /** Live readings → OBD Livre API, with the memory buffer for when the server is out of reach. */
    this.streamer = new ReadingStreamer({
      context: () => this.streamContext(),
      onStatus: (st) => this.emit('stream', st),
      onLog: (dir, text) => this.log(dir, text),
    });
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
    // Consumo shows the trip of this connection: a new connection starts it from zero.
    this.trip.reset();
    this.tripSamples = new TripSampleBuilder();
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
      // only time does. So the drive ends right away (the common case), but the service of the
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

  /** A view declares which PIDs it needs polled. */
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
    // The real readings of the cycle (numbers only; the derived ones below stay on the phone).
    if (this.drive) this.streamer.push(t, values);
    this.trip.update(this.tripSamples.push(t, values, { flex: this.settings.vehicle?.fuel === 'flex' }));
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
    this.trip.setConfig(this.tripConfig()); // a change of fuel unit (L ↔ m³) zeroes the fuel totals
    this.emit('vehicle-settings', this.settings.vehicle);
  }

  unitFor(id) {
    const u = this.trip.state?.unit || 'L';
    if (id === PSEUDO.FUEL_RATE_LH) return u === 'm³' ? 'm³/h' : 'L/h';
    if (id === PSEUDO.ECONOMY_KML) return u === 'm³' ? 'km/m³' : 'km/L';
    return PIDS[id]?.unit ?? '';
  }

  // -------------------------------------------------------------------------
  // Drives (readings sent live to the OBD Livre API, docs/API.md)

  /** Vehicle, trip computer configuration and app version that go with every batch of readings. */
  streamContext() {
    return {
      vehicle: { label: this.settings.vehicle?.label || '', vin: this.vehicleInfo?.vin || null },
      config: this.trip.config,
      appVersion: APP_VERSION,
    };
  }

  /** True while the readings of the drive in progress are going to a server (configured). */
  get streaming() { return !!this.drive && isConfigured(); }

  /** The car answers: a new drive, whose readings go to the API from now on (never the simulator's). */
  beginDrive() {
    if (this.drive || this.transport?.kind === 'sim') return; // simulated drives never reach the API
    this.drive = { id: newId(), startedAt: Date.now() };
    this.streamer.startTrip(this.drive.id, this.drive.startedAt);
    if (!isConfigured()) this.warnNoServer();
    this.updateBackgroundRecording(); // from now on the screen may be turned off
  }

  /**
   * Ignition off or disconnect: the drive is over. Its last batch goes out marked final (the server
   * closes the trip), then the settings the server derives are read.
   * @returns {{ id: string, startedAt: number }|null} the drive that ended
   */
  endDrive() {
    const d = this.drive;
    if (!d) return null;
    this.drive = null;
    this.streamer.endTrip();
    this.updateBackgroundRecording();
    this.emit('drive-ended', d);
    if (isConfigured()) this.sync();
    return d;
  }

  /** "Zerar viagem": the trip computer on screen starts over (the server has every reading anyway). */
  resetTrip() {
    this.trip.reset();
  }

  /** Once per app run: a drive is going on and its readings are going nowhere. */
  warnNoServer() {
    this.log('error', 'Servidor não configurado: as leituras desta viagem não estão sendo enviadas.');
    if (this._warnedNoServer) return;
    this._warnedNoServer = true;
    this.emit('no-server');
    if (typeof document !== 'undefined' && document.body) toast(NO_SERVER_WARNING, { type: 'warn', ms: 12000 });
  }

  /** The API address or token changed (Integração card): the sending and the service follow. */
  onSyncConfigChanged() {
    this.updateBackgroundRecording();
    this.streamer.retryNow();
  }

  /**
   * Reads the settings the server derives from the fill-ups (GET /vehicle-settings) and applies
   * them (no-op when not configured).
   * @returns {Promise<{ vehicle: object|null, error: string|null, skipped?: boolean }>}
   */
  async sync() {
    if (!isConfigured()) return { vehicle: null, error: null, skipped: true };
    let vehicle = null;
    let error = null;
    try {
      vehicle = await pullServerSettings();
    } catch (err) {
      error = err?.message || String(err);
    }
    // pullServerSettings wrote the settings the server derives into the stored settings;
    // this.settings and the trip computer only see them here. This belongs on this path and not in
    // the Integração card: showView creates each view on demand, so with the app on Início that card
    // does not exist yet, and the version is already recorded as applied — no later read would
    // offer the values again.
    if (vehicle?.applied && Object.keys(vehicle.patch ?? {}).length) this.updateVehicle(vehicle.patch);
    const r = { vehicle, error };
    this.emit('sync', r);
    if (error) this.log('error', `Integração: ${error}`);
    return r;
  }

  /**
   * Background check (app opened, back to the front, the timer of startAutoSync, network back): the
   * readings waiting in memory are tried again at once, and the settings the server derives from the
   * fill-ups come in (at most one read a minute).
   */
  autoSync() {
    if (!isConfigured()) return;
    this.streamer.retryNow();
    const now = Date.now();
    // (Math.abs: a clock set back must not hold the reading until it catches up.)
    if (Math.abs(now - this._lastAutoSync) < 60000) return;
    this._lastAutoSync = now;
    this.sync();
  }

  /** While the app is open, every 2 min and as soon as the network is back. */
  startAutoSync() {
    if (this._autoSyncTimer) return;
    this._autoSyncTimer = setInterval(() => this.autoSync(), AUTO_SYNC_EVERY_MS);
    globalThis.addEventListener?.('online', () => this.autoSync());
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
  // Reading and sending with the screen off (Android app)

  /**
   * Keeps the native background service up exactly while there is something to collect and send: a
   * drive whose readings go to the server. Inside the Android app that is a foreground service with
   * a partial wake lock plus a page that goes on counting as visible to the WebView engine; without
   * it the engine throttles the reading loop to one cycle a minute as soon as the screen goes off,
   * the server's trip computer stops adding distance (it never integrates across gaps over 5 s) and
   * the kilometres of the rest of the route come back from the API as kmWithoutApp. With no server
   * set up there is nowhere for the readings to go, so the phone is not held awake for nothing.
   * Outside the app (browser, tests) there is no bridge and this does nothing.
   */
  updateBackgroundRecording() {
    // `_bgGrace`: the car stopped answering and may come back in seconds, so the service is held
    // instead of being dropped and started again from the background, which Android 12+ refuses
    // (see startBackgroundGrace). Tied to `ecuLost`, it can only hold a service that is already
    // up — never put one up, as there would be nothing to collect.
    const want = !!(this.streaming || (this._bgGrace && this.ecuLost));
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
      this.log('error', `Envio com a tela apagada: ${r.message}`);
      this.warnBackgroundOnce(SCREEN_ON_WARNING, 'service');
      return;
    }
    const running = await confirmBackgroundRecording({ timeoutMs: this.bgConfirmMs });
    if (gen !== this._bgGen) return; // the drive ended while the service was coming up
    if (!running) {
      this.log('error', 'Envio com a tela apagada: o serviço não chegou ao primeiro plano.');
      this.warnBackgroundOnce(SCREEN_ON_WARNING, 'service');
      return;
    }
    this.log('info', 'Enviando para o servidor com a tela apagada: pode guardar o celular.');
    if (!notifications) {
      this.log('error', 'Envio com a tela apagada: sem permissão para mostrar a notificação.');
      this.warnBackgroundOnce('O app vai seguir enviando as leituras com a tela apagada, mas sem o aviso na barra de notificações: a permissão foi negada. Para ver o aviso, libere as notificações nas configurações do app.', 'notifications');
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
    this.log('error', 'Envio com a tela apagada: o Android derrubou o serviço.');
    this.warnBackgroundOnce('O app parou de ler o carro com a tela apagada. Deixe a tela ligada até o fim da viagem (Ajustes → Manter a tela ligada), senão as leituras param de ir para o servidor e os quilômetros rodados não entram no cálculo do consumo.', 'service');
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
   * Holds the service of the screen off while the car may answer again. onPollError cannot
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
      if (this._bgGrace && !this.drive) {
        this.log('info', 'A central do carro não voltou a responder: nada mais a enviar com a tela apagada.');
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
   * sending is working — so one must never swallow the other.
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
    this.streamPill = el('button', { class: 'stream-pill', type: 'button', hidden: true, on: { click: () => this.navigate('ajustes') } });
    const topbar = el('header', { class: 'topbar' },
      el('a', { class: 'brand', href: '#inicio' },
        el('img', { src: 'icons/icon.svg', alt: '', width: 26, height: 26 }),
        el('span', { text: 'OBD Livre' })),
      el('div', { class: 'topbar-right' },
        this.streamPill, this.statusPill,
        el('a', { class: 'icon-btn', href: '#terminal', 'aria-label': 'Terminal', title: 'Terminal' }, icon('terminal')),
        el('a', { class: 'icon-btn', href: '#ajustes', 'aria-label': 'Ajustes', title: 'Ajustes' }, icon('sliders'))));
    this.viewHost = el('main', { class: 'views', id: 'views' });
    this.tabbar = el('nav', { class: 'tabbar', 'aria-label': 'Navegação principal' },
      TABS.map((t) => el('a', { href: '#' + t.id, class: 'tab', dataset: { tab: t.id } }, icon(t.icon, { size: 22 }), el('span', { text: t.label }))));
    clear(root).append(topbar, this.viewHost, this.tabbar);

    this.on('status', () => this.renderStatus());
    this.on('stats', () => this.renderStatus());
    this.on('stream', () => this.renderStream());
    this.on('status', () => this.renderStream());
    this.renderStatus();
    this.renderStream();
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

  /** Top bar: whether the readings of the drive in progress are reaching the server. */
  renderStream() {
    if (!this.streamPill) return;
    const st = this.streamer.status();
    const show = !!this.drive;
    this.streamPill.hidden = !show;
    if (!show) return;
    const d = describeStreamStatus(st);
    const warn = st.state === 'not-configured' || st.state === 'error';
    this.streamPill.className = `stream-pill${warn ? ' warn' : ''}`;
    this.streamPill.title = d.line;
    clear(this.streamPill).append(el('span', { class: 'stream-dot', 'aria-hidden': 'true' }),
      st.state === 'error' && st.bufferedSeconds ? `${d.short} · ${st.bufferedSeconds} s` : d.short);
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
  });
  // Older versions kept recordings, a trip queue and the drive in progress on the phone: removed
  // once (settings stay). Nothing here is needed to start.
  cleanupLegacyData().then((r) => {
    if (r.removedKeys.length) app.log('info', 'Dados antigos guardados no aparelho (gravações e fila de viagens) apagados: agora as leituras vão direto para o servidor.');
  }).catch((err) => console.error(err));
  setTimeout(() => app.autoSync(), 3000); // the settings the server derives
  app.startAutoSync(); // then every 2 min while open, and when the network comes back
  addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
    app.log('error', `Erro inesperado: ${e.reason?.message || e.reason}`);
  });
  // Inside the Android app the pages come from the APK itself: no service worker or install prompt.
  if (isAndroidApp()) {
    document.documentElement.classList.add('native-app');
    // A reload of the page leaves the native Bluetooth link of the previous page open, with nobody
    // reading it: close it so the next connection starts clean. Same for the background service
    // of the page that is gone (its service would be holding a wake lock for nothing).
    try {
      if (bluetoothStatus().connected) window.AndroidBluetooth.disconnect();
      stopBackgroundRecording();
    } catch (err) {
      console.error(err);
    }
    // While a drive is sent with the screen off the page keeps counting as visible, so
    // visibilitychange above never fires: this is the only cue that the app went to the background.
    onAppVisibility((visible) => {
      app.updateWakeLock();
      if (visible) {
        app.autoSync();
        // Coming back to the front is the only moment Android 12+ allows the service to be
        // started: a drive left without it (the ignition switched on again away from the app)
        // gets it back now.
        app.retryBackgroundRecording();
      }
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
