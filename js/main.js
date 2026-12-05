// OBD Livre — application controller and shell.
// Owns the connection lifecycle (transport → ELM327 → OBD → LivePoller), the latest values and
// short history used by the views, the trip computer, recording, navigation and the wake lock.

import { el, icon, clear, toast, fmtClock, fmtNum } from './ui/dom.js';
import { loadSettings, updateSettings } from './data/settings.js';
import { ELM327 } from './elm/elm327.js';
import { OBD, LivePoller } from './obd/obd.js';
import { PIDS, PSEUDO } from './obd/pids.js';
import { TripComputer } from './obd/fuel.js';
import { openStore, Recorder } from './data/store.js';
import { requestSerialTransport, getGrantedSerialTransports } from './transport/serial.js';
import { requestBleTransport } from './transport/ble.js';
import { createSimTransport } from './transport/sim.js';
import { isAndroidApp, createAndroidTransport, lastDevice } from './transport/android.js';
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

export const APP_VERSION = '0.1.0';

/** PIDs the trip computer can use (each only polled when the car supports it). */
export const TRIP_PIDS = [0x0D, 0x0C, 0x0B, 0x10, 0x0F, 0x44, 0x5E, 0x52];
const BITMAP_PIDS = new Set([0x00, 0x20, 0x40, 0x60, 0x80, 0xA0, 0xC0, 0xE0]);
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
    this.store = null;
    this.recorder = null;
    this.recColumns = [];
    this.wakeLock = null;
    this.installPrompt = null;
    this.updateReady = false;
    this.views = new Map();
    this.currentView = null;
    this._closing = false;
    /** True while the poller runs but the car stopped answering (e.g. ignition switched off). */
    this.ecuLost = false;
    this._lastPollErrorToast = 0;
    this._opSeq = 0;
    this.trip = new TripComputer(this.tripConfig());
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
    if (this.status === 'connecting') return null;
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
    return this.attach(transport);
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
      this.log('error', [err?.message || String(err), err?.detail].filter(Boolean).join(' — '));
      this._closing = true; // the transport's close event is not a "link lost" here
      try { await this.safeClose(); } finally { this._closing = false; }
      this.cleanupLink();
      this.setStatus('disconnected');
      toast(err?.name === 'TransportError' ? err.message : friendlyError(err, 'open'), { type: 'error', ms: 9000 });
      return null;
    }
    return this.runInit();
  }

  onInitStep(key, info) {
    this.connectSteps.push({ key, info, t: Date.now() });
    this.emit('connect-step', { key, info });
  }

  /** (Re)initialises the adapter on the open link and starts live polling when the car answers. */
  async runInit({ protocol } = {}) {
    if (!this.elm) return null;
    await this.stopPolling();
    this.ecuLost = false;
    const c = this.settings.connection;
    const proto = protocol ?? (c.protocol && c.protocol !== '0' ? c.protocol : (c.lastProtocol || '0'));
    this.connectSteps = [];
    this.emit('connect-steps-reset');
    this.setStatus('connecting', 'Inicializando o adaptador…');
    let res;
    try {
      res = await this.elm.init({
        protocol: proto,
        headers: c.headers !== false,
        onStep: (key, info) => this.onInitStep(key, info),
      });
    } catch (err) {
      this.log('error', err?.message || String(err));
      if (this.transport) {
        this.setStatus('no-ecu', friendlyError(err, 'init'));
        toast(friendlyError(err, 'init'), { type: 'error', ms: 8000 });
      }
      return null;
    }
    if (!this.elm) return null; // link dropped during init
    this.initResult = res;
    this.emit('init', res);
    if (!res.connected) {
      this.setStatus('no-ecu', res.error?.message || 'O adaptador respondeu, mas a central do carro não.');
      return res;
    }

    const o = res.optimizations || {};
    this.elm.setOptimizations({
      multiPid: !!(c.multiPid && o.multiPid),
      responseCount: !!(c.responseCount && o.responseCount),
      physical: !!(c.physical && o.physical),
    });
    if (res.protocol?.code) this.saveSettings({ connection: { lastProtocol: res.protocol.code } });

    this.obd = new OBD(this.elm);
    this.setStatus('connecting', 'Lendo a lista de sensores do carro…');
    let supported = [];
    try { supported = await this.obd.getSupportedPids(1); } catch (err) { this.log('error', `PIDs suportados: ${err?.message || err}`); }
    if (!supported?.length) supported = res.supported01 || [];
    this.supported = new Set(supported.filter((p) => !BITMAP_PIDS.has(p)));
    this.supported.add(PSEUDO.ADAPTER_VOLTAGE);

    this.setStatus('connecting', 'Lendo a identificação do veículo…');
    try { this.vehicleInfo = await this.obd.readVehicleInfo(); } catch { this.vehicleInfo = null; }
    if (!this.obd) return res;
    this.emit('vehicle', this.vehicleInfo);

    this.startPolling();
    this.setStatus('connected', res.protocol?.name || '');
    this.emit('supported', this.supported);
    return res;
  }

  startPolling() {
    if (!this.obd) return;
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
      await this.stopRecording();
      await this.stopPolling();
      await this.safeClose();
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
    const want = new Set(TRIP_PIDS);
    for (const p of this.dashboardPids()) want.add(p);
    for (const set of this.needs.values()) for (const p of set) want.add(p);
    const ok = [...want].filter((p) => p < 0x2000 && PIDS[p] && !BITMAP_PIDS.has(p) && this.isAvailable(p));
    const slowSet = new Set((this.settings.dashboard?.slowPids || []).map(Number));
    const fast = ok.filter((p) => !slowSet.has(p));
    const slow = ok.filter((p) => slowSet.has(p));
    this.pollSet = { fast, slow };
    if (this.poller) this.poller.setPids(fast, slow);
    this.emit('pollset', this.pollSet);
  }

  onSample(t, values) {
    if (this.ecuLost && this.status === 'no-ecu' && [...values.values()].some((v) => v != null)) {
      this.ecuLost = false;
      this.setStatus('connected', this.initResult?.protocol?.name || '');
      toast('O carro voltou a responder.', { type: 'ok' });
    }
    for (const [pid, v] of values) {
      this.latest.set(pid, { value: v, t });
      this.pushHistory(pid, t, v);
    }
    const get = (pid) => {
      const v = values.get(pid);
      if (v != null) return v;
      const l = this.latest.get(pid);
      return l && t - l.t < STALE_MS && l.value != null ? l.value : undefined;
    };
    this.trip.update({
      t,
      speedKmh: get(0x0D),
      mafGs: get(0x10),
      mapKpa: get(0x0B),
      rpm: get(0x0C),
      iatC: get(0x0F),
      lambda: get(0x44),
      fuelRateLph: get(0x5E),
      ethanolPct: this.settings.vehicle?.fuel === 'flex' ? get(0x52) : undefined,
    });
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
    this.emit('vehicle-settings', this.settings.vehicle);
  }

  unitFor(id) {
    const u = this.trip.state?.unit || 'L';
    if (id === PSEUDO.FUEL_RATE_LH) return u === 'm³' ? 'm³/h' : 'L/h';
    if (id === PSEUDO.ECONOMY_KML) return u === 'm³' ? 'km/m³' : 'km/L';
    return PIDS[id]?.unit ?? '';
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
    if (this.recording) return;
    let store;
    try { store = await this.ensureStore(); } catch (err) {
      toast('Não foi possível abrir o armazenamento do navegador: ' + (err?.message || err), { type: 'error' });
      return;
    }
    const ids = [...new Set([...this.pollSet.fast, ...this.pollSet.slow, PSEUDO.FUEL_RATE_LH, PSEUDO.ECONOMY_KML, PSEUDO.TRIP_DISTANCE_KM])];
    this.recColumns = ids.filter((id) => PIDS[id]).map((id) => ({
      id, key: PIDS[id].key, name: PIDS[id].name, unit: this.unitFor(id), decimals: PIDS[id].decimals ?? 1,
    }));
    this.needs.set('recorder', new Set(ids));
    this.updatePollSet();
    this.recorder = new Recorder(store, { vehicle: this.vehicleMeta(), columns: this.recColumns });
    try {
      await this.recorder.start();
    } catch (err) {
      this.recorder = null;
      this.clearNeeds('recorder');
      toast('Não foi possível iniciar a gravação: ' + (err?.message || err), { type: 'error' });
      return;
    }
    this.emit('recording', { recording: true, startedAt: this.recorder.startedAt });
    toast('Gravando. Os dados ficam só neste aparelho.', { type: 'ok' });
  }

  async stopRecording() {
    const rec = this.recorder;
    if (!rec?.recording) return null;
    let meta = null;
    try {
      meta = await rec.stop({ trip: { ...this.trip.state } });
    } catch (err) {
      toast('Erro ao salvar a gravação: ' + (err?.message || err), { type: 'error' });
    }
    this.clearNeeds('recorder');
    this.emit('recording', { recording: false, meta });
    this.emit('sessions-changed');
    toast(`Gravação salva: ${fmtNum(rec.frameCount, 0)} amostras.`, { type: 'ok' });
    return meta;
  }

  vehicleMeta() {
    return {
      label: this.settings.vehicle?.label || '',
      vin: this.vehicleInfo?.vin || null,
      protocol: this.initResult?.protocol?.name || null,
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
  document.addEventListener('visibilitychange', () => app.updateWakeLock());
  addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
    app.log('error', `Erro inesperado: ${e.reason?.message || e.reason}`);
  });
  // Inside the Android app the pages come from the APK itself: no service worker or install prompt.
  if (isAndroidApp()) {
    document.documentElement.classList.add('native-app');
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

boot();
