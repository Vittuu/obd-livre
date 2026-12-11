/**
 * @file Plain-text report of the diagnostic wizard (Início → "Diagnóstico do adaptador"), to copy
 * and paste in a message. Pure: runs in Node.
 */

import { formatNumberBR } from './stats.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

/**
 * @param {unknown} v
 * @returns {v is number}
 */
function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Deep copy keeping JSON-safe values only (undefined for anything else).
 * @param {unknown} v
 * @param {number} [depth]
 * @returns {any}
 */
function jsonSafe(v, depth = 0) {
  if (depth > 20) return undefined;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (Array.isArray(v)) return v.map((x) => jsonSafe(x, depth + 1) ?? null);
  if (isPlainObject(v)) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(v)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const c = jsonSafe(v[key], depth + 1);
      if (c !== undefined) out[key] = c;
    }
    return out;
  }
  return undefined;
}

/** @param {number} n @param {number} [w] */
function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

/**
 * Local date-time in pt-BR order: `DD/MM/AAAA HH:mm:ss`.
 * @param {number} t epoch ms
 * @param {string} [invalid] returned when `t` is not a valid date (default '—')
 */
function localDateTimeBR(t, invalid = '—') {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return invalid;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${pad(d.getFullYear(), 4)} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ---------------------------------------------------------------------------------------------
// Diagnostic report
// ---------------------------------------------------------------------------------------------

const VERDICTS = {
  ok: 'Adaptador OK',
  'clone-ok': 'Clone, funciona normalmente',
  'clone-limited': 'Clone com limitações',
  unknown: 'Indeterminado',
};

const ENV_LABELS = {
  appVersion: 'Versão do app',
  version: 'Versão',
  userAgent: 'Navegador',
  browser: 'Navegador',
  platform: 'Plataforma',
  os: 'Sistema',
  language: 'Idioma',
  online: 'On-line',
  standalone: 'Instalado como app',
  serial: 'Web Serial',
  webSerial: 'Web Serial',
  bluetooth: 'Web Bluetooth',
  webBluetooth: 'Web Bluetooth',
  transport: 'Conexão',
  connection: 'Conexão',
  method: 'Método de conexão',
  screen: 'Tela',
};

const ADAPTER_LABELS = {
  idString: 'Identificação (ATI)',
  claimedVersion: 'Versão declarada',
  description: 'Descrição (AT@1)',
  stn: 'Chip STN/OBDLink',
  estimatedVersion: 'Versão estimada pelos testes',
  verdict: 'Avaliação',
  summary: 'Resumo',
};

const INIT_LABELS = {
  connected: 'Comunicação com a ECU',
  adapterId: 'Adaptador',
  version: 'Versão do firmware',
  protocol: 'Protocolo',
  ecus: 'ECUs que responderam',
  engineEcu: 'ECU do motor',
  supported01: 'PIDs suportados (modo 01)',
  optimizations: 'Otimizações',
  voltage: 'Tensão',
  error: 'Erro',
};

const VEHICLE_LABELS = {
  label: 'Veículo',
  vin: 'VIN (chassi)',
  calibrationIds: 'IDs de calibração',
  cvns: 'CVNs',
  ecuName: 'Nome da ECU',
  protocol: 'Protocolo',
};

const OPTIMIZATION_LABELS = {
  multiPid: 'vários PIDs por pedido',
  responseCount: 'contagem de respostas',
  physical: 'endereçamento físico',
};

/**
 * @param {string} s
 * @param {number} [max]
 */
function oneLine(s, max = 500) {
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** @param {number} v */
function fmtNumber(v) {
  if (Number.isInteger(v)) return String(v);
  return formatNumberBR(v, 3).replace(/(,\d*?)0+$/, '$1').replace(/,$/, '');
}

/**
 * Generic single-line rendering of any value.
 * @param {unknown} v
 * @returns {string}
 */
function fmt(v) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'sim' : 'não';
  if (typeof v === 'number') return Number.isFinite(v) ? fmtNumber(v) : '—';
  if (typeof v === 'string') return oneLine(v) || '—';
  if (v instanceof Date) return localDateTimeBR(v.getTime());
  if (Array.isArray(v)) return v.length ? oneLine(v.map(fmt).join(', '), 1000) : '—';
  if (isPlainObject(v) && (typeof v.message === 'string' || typeof v.code === 'string')) {
    const msg = typeof v.message === 'string' ? oneLine(v.message) : '';
    const code = typeof v.code === 'string' ? oneLine(v.code, 40) : '';
    return msg && code ? `${msg} (${code})` : msg || code;
  }
  if (isPlainObject(v)) {
    const keys = Object.keys(v).filter((k) => !FORBIDDEN_KEYS.has(k) && v[k] !== undefined);
    const flat = keys.every((k) => v[k] === null || ['string', 'number', 'boolean'].includes(typeof v[k]));
    if (flat) return keys.length ? oneLine(keys.map((k) => `${k}: ${fmt(v[k])}`).join(', '), 500) : '—';
  }
  try {
    const json = JSON.stringify(jsonSafe(v));
    return json ? oneLine(json, 500) : '—';
  } catch {
    return '—';
  }
}

/** @param {unknown} when */
function fmtWhen(when) {
  if (when instanceof Date) return localDateTimeBR(when.getTime());
  if (isNum(when)) return localDateTimeBR(when);
  if (typeof when === 'string' && when.trim()) return oneLine(when, 100);
  return '—';
}

/** @param {unknown} v */
function fmtVoltage(v) {
  if (isNum(v)) return `${formatNumberBR(v, 1)} V`;
  if (isPlainObject(v) && isNum(v.value)) return `${formatNumberBR(v.value, 1)} V`;
  if (v === null) return 'não medida';
  return fmt(v);
}

/**
 * @param {string} vin
 * @param {boolean} full
 */
function fmtVin(vin, full) {
  const v = vin.replace(/\s+/g, '').toUpperCase();
  if (full || v.length < 12) return v || '—';
  return `${v.slice(0, 11)}${'*'.repeat(v.length - 11)}`;
}

/** @param {unknown} p */
function fmtProtocol(p) {
  if (isPlainObject(p)) {
    const name = typeof p.name === 'string' ? oneLine(p.name, 100) : '';
    const codeStr = typeof p.code === 'string' ? oneLine(p.code, 8) : '';
    let s = name && codeStr ? `${name} [${codeStr}]` : name || codeStr || '—';
    if (p.auto === true) s += ', detectado automaticamente';
    return s;
  }
  if (p === null) return 'não detectado';
  return fmt(p);
}

/** @param {unknown} list */
function fmtPidList(list) {
  if (!Array.isArray(list)) return fmt(list);
  const pids = list.filter((p) => Number.isInteger(p) && p >= 0);
  if (!pids.length) return 'nenhum';
  return `${pids.length}: ${pids.map((p) => p.toString(16).toUpperCase().padStart(2, '0')).join(' ')}`;
}

/** @param {unknown} o */
function fmtOptimizations(o) {
  if (!isPlainObject(o)) return fmt(o);
  const parts = Object.keys(o).map((k) => `${/** @type {any} */ (OPTIMIZATION_LABELS)[k] ?? k} ${o[k] ? 'sim' : 'não'}`);
  return parts.length ? parts.join('; ') : '—';
}

/**
 * Appends "label: value" lines for an object: known keys first (pt-BR labels, special
 * formatters), then the remaining keys with their raw names.
 * @param {string[]} out
 * @param {Record<string, any>} obj
 * @param {Record<string, string>} labels
 * @param {Record<string, (v: any) => string>} [formatters]
 * @param {string[]} [skip]
 */
function appendFields(out, obj, labels, formatters = {}, skip = []) {
  const done = new Set(skip);
  for (const key of Object.keys(labels)) {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined) continue;
    done.add(key);
    const f = formatters[key] ?? fmt;
    out.push(`  ${labels[key]}: ${f(obj[key])}`);
  }
  for (const key of Object.keys(obj)) {
    if (done.has(key) || FORBIDDEN_KEYS.has(key) || obj[key] === undefined || typeof obj[key] === 'function') continue;
    out.push(`  ${oneLine(key, 60)}: ${fmt(obj[key])}`);
  }
}

/** @param {Record<string, any>} step */
function stepStatus(step) {
  const s = typeof step.status === 'string' ? step.status.trim().toLowerCase() : '';
  if (['ok', 'success', 'sucesso', 'done', 'pass', 'passed'].includes(s)) return 'OK';
  if (['fail', 'failed', 'error', 'erro', 'falha'].includes(s)) return 'FALHA';
  if (['warn', 'warning', 'aviso'].includes(s)) return 'AVISO';
  if (['skip', 'skipped', 'pulado'].includes(s)) return 'PULADO';
  if (['pending', 'running', 'pendente'].includes(s)) return 'PENDENTE';
  if (s) return oneLine(s, 12).toUpperCase();
  if (step.ok === true) return 'OK';
  if (step.ok === false || step.error) return 'FALHA';
  return '--';
}

/**
 * @param {unknown} step
 * @param {number} i
 */
function stepLine(step, i) {
  const n = `  ${i + 1}.`;
  if (!isPlainObject(step)) return `${n} ${fmt(step)}`;
  const nameSrc = [step.label, step.name, step.title, step.key, step.step].find((x) => typeof x === 'string' && x.trim());
  const name = nameSrc ? oneLine(/** @type {string} */ (nameSrc), 120) : `Etapa ${i + 1}`;
  const ms = isNum(step.ms) ? step.ms : isNum(step.durationMs) ? step.durationMs : null;
  const time = ms !== null ? ` (${Math.round(ms)} ms)` : '';
  const detailSrc = [step.detail, step.message, step.info, step.result, step.response, step.error]
    .find((x) => x !== undefined && x !== null && x !== '');
  const detail = detailSrc !== undefined ? ` — ${fmt(detailSrc)}` : '';
  return `${n} [${stepStatus(step)}] ${name}${time}${detail}`;
}

/**
 * Plain-text (pt-BR) report of the diagnostic wizard, suitable for sharing.
 * Every field is optional; unknown shapes are printed generically. The VIN serial number (last
 * 6 characters) is masked unless `report.fullVin === true`.
 * @param {{ when?: Date|number|string, environment?: object|string, adapter?: object|string,
 *   init?: object, voltage?: number|null, vehicle?: object, steps?: Array<object|string>,
 *   notes?: string|string[], fullVin?: boolean }} report
 *   `adapter` follows AdapterReport (js/elm/identify.js), `init` InitResult (js/elm/elm327.js),
 *   `vehicle` the result of OBD.readVehicleInfo(); steps: `{ label|name|key, status|ok, ms, detail|message }`.
 * @returns {string} text ending with a newline
 */
export function diagnosticReportText(report) {
  const r = isPlainObject(report) ? report : {};
  /** @type {string[]} */
  const out = [];
  out.push('OBD Livre — Relatório de diagnóstico');
  out.push(`Data: ${fmtWhen(r.when)}`);

  /**
   * @param {string} title
   * @param {(lines: string[]) => void} body
   */
  const section = (title, body) => {
    /** @type {string[]} */
    const lines = [];
    try {
      body(lines);
    } catch {
      lines.push('  (não foi possível formatar esta seção)');
    }
    out.push('', title, ...(lines.length ? lines : ['  —']));
  };

  if (r.environment !== undefined) {
    section('AMBIENTE', (l) => {
      if (isPlainObject(r.environment)) appendFields(l, r.environment, ENV_LABELS);
      else l.push(`  ${fmt(r.environment)}`);
    });
  }

  if (r.adapter !== undefined) {
    section('ADAPTADOR', (l) => {
      const a = r.adapter;
      if (!isPlainObject(a)) {
        l.push(`  ${fmt(a)}`);
        return;
      }
      appendFields(l, a, ADAPTER_LABELS, {
        verdict: (v) => /** @type {any} */ (VERDICTS)[v] ?? fmt(v),
        stn: (v) => (v === null ? 'não' : fmt(v)),
      }, ['tests']);
      if (Array.isArray(a.tests) && a.tests.length) {
        l.push('  Testes de comandos (indicativos):');
        for (const test of a.tests) {
          if (!isPlainObject(test)) {
            l.push(`    - ${fmt(test)}`);
            continue;
          }
          const tag = test.supported === true ? '[OK]' : test.supported === false ? '[NÃO]' : '[?]';
          const since = test.introducedIn ? ` (desde v${fmt(test.introducedIn)})` : '';
          const resp = test.response !== undefined && test.response !== null && test.response !== ''
            ? ` → ${fmt(test.response)}`
            : '';
          l.push(`    ${tag} ${fmt(test.cmd)}${since}${resp}`);
        }
      }
    });
  }

  if (r.init !== undefined) {
    section('CONEXÃO COM O VEÍCULO', (l) => {
      if (!isPlainObject(r.init)) {
        l.push(`  ${fmt(r.init)}`);
        return;
      }
      appendFields(l, r.init, INIT_LABELS, {
        connected: (v) => (v === true ? 'sim' : v === false ? 'não' : fmt(v)),
        protocol: fmtProtocol,
        supported01: fmtPidList,
        optimizations: fmtOptimizations,
        voltage: fmtVoltage,
        engineEcu: (v) => (v === null ? 'não identificada' : fmt(v)),
        error: (v) => (v === null ? 'nenhum' : fmt(v)),
      });
    });
  }

  if (r.voltage !== undefined) {
    section('TENSÃO DA BATERIA', (l) => l.push(`  ${fmtVoltage(r.voltage)}`));
  }

  if (r.vehicle !== undefined) {
    section('VEÍCULO', (l) => {
      if (!isPlainObject(r.vehicle)) {
        l.push(`  ${fmt(r.vehicle)}`);
        return;
      }
      appendFields(l, r.vehicle, VEHICLE_LABELS, {
        vin: (v) => (typeof v === 'string' ? fmtVin(v, r.fullVin === true) : v === null ? 'não informado' : fmt(v)),
        protocol: fmtProtocol,
        ecuName: (v) => (v === null ? 'não informado' : fmt(v)),
      });
    });
  }

  if (r.steps !== undefined) {
    section('ETAPAS', (l) => {
      if (Array.isArray(r.steps)) r.steps.forEach((s, i) => l.push(stepLine(s, i)));
      else l.push(`  ${fmt(r.steps)}`);
    });
  }

  if (r.notes !== undefined) {
    section('OBSERVAÇÕES', (l) => {
      const notes = Array.isArray(r.notes) ? r.notes : [r.notes];
      for (const note of notes) {
        if (typeof note === 'string') {
          for (const line of note.split(/\r?\n/)) if (line.trim()) l.push(`  - ${oneLine(line, 1000)}`);
        } else if (note !== null && note !== undefined) {
          l.push(`  - ${fmt(note)}`);
        }
      }
    });
  }

  out.push('', 'Gerado pelo OBD Livre (aplicativo livre e sem anúncios).');
  return `${out.join('\n')}\n`;
}
