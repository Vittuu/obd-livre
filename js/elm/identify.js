// OBD Livre — adapter identification: genuine ELM327, STN chip or clone?
//
// Only harmless, read-only commands are sent. Never: BRD/BRT (baud rate), LP (low power), PP xx
// (programmable parameters), SD and @3 (EEPROM writes), CV (calibration), MA/MR/MT (monitors).
//
// Version in which each tested command first appeared, as verified in Elm Electronics documents:
//  - "ELM327 AT Commands" table, "Version in which the command first appeared" (Oct 2010 and 2013
//    editions), and the "Version History" chapter of datasheet ELM327DSJ (v2.x):
//      @1 1.0 · CS 1.0 · PPS 1.1 · @2 1.3 · KW 1.3 · IGN 1.4 · RD 1.4 · AMC 2.0
//  - Datasheet notes that shape the tests: @2 answers '?' when no identifier was ever stored (so '?'
//    proves nothing); KW shows the key words of the last ISO 9141/14230 initialization (only
//    meaningful on K-line protocols); IGN answers ON/OFF; RD returns the stored byte.
//  - STI is not an ELM command: it prints the firmware id of STN chips (OBD Solutions), e.g.
//    "STN1110 v4.2.0"; an ELM327 answers '?'.
//  - Released versions: 1.0, 1.0a, 1.1, 1.2, 1.2a, 1.3, 1.3a, 1.4, 1.4b, 2.0, 2.1, 2.2, 2.3
//    (Elm Electronics never made a v1.4a nor a v1.5).
// The result is indicative: a clone can imitate answers, and a missing answer can be a glitch.

import { parseVersion, normalizeProtocolCode, isCanProtocol } from './parse.js';

/**
 * ELM327 firmware versions actually released by Elm Electronics.
 * @type {ReadonlyArray<string>}
 */
export const OFFICIAL_VERSIONS = Object.freeze(['1.0', '1.0a', '1.1', '1.2', '1.2a', '1.3', '1.3a', '1.4', '1.4b', '2.0', '2.1', '2.2', '2.3']);

const isText = (lines) => lines.some((l) => /[A-Z]/i.test(l) && !/^OK$/i.test(l.trim()) && l.trim() !== '?');

/**
 * Read-only probes: command, version that introduced it, what it shows (pt-BR) and how to validate
 * a genuine answer (a "yes-man" clone that answers OK to everything does not pass).
 * @type {ReadonlyArray<{ cmd: string, introducedIn: string, what: string, canOnly?: boolean,
 *   kLineOnly?: boolean, questionIsInconclusive?: boolean, valid: (lines: string[]) => boolean }>}
 */
export const ADAPTER_TESTS = Object.freeze([
  { cmd: 'AT@1', introducedIn: '1.0', what: 'descrição do dispositivo', valid: isText },
  {
    // Datasheet: Tx and Rx error counts in hex, 'OFF' when the transmitter is off.
    cmd: 'ATCS', introducedIn: '1.0', what: 'contadores de erros CAN', canOnly: true,
    valid: (lines) => lines.some((l) => !/ELM|OBD|STN|^\s*OK\s*$/i.test(l)
      && (/[TR]\s*:/i.test(l) || /\bOFF\b/i.test(l) || /^([0-9A-F]{2}\s*)+$/i.test(l.trim()))),
  },
  { cmd: 'ATPPS', introducedIn: '1.1', what: 'resumo dos parâmetros programáveis', valid: (lines) => lines.some((l) => /[0-9A-F]{2}\s*:\s*[0-9A-F]{2}/i.test(l)) },
  {
    cmd: 'AT@2', introducedIn: '1.3', what: 'identificador gravado no dispositivo', questionIsInconclusive: true,
    valid: (lines) => lines.some((l) => /^[\x21-\x7E][\x20-\x7E]{0,15}$/.test(l.trim()) && !/^OK$/i.test(l.trim()) && l.trim() !== '?'),
  },
  {
    cmd: 'ATKW', introducedIn: '1.3', what: 'palavras-chave da linha K', kLineOnly: true,
    valid: (lines) => lines.some((l) => /[0-9A-F]{2}/i.test(l) && !/^OK$/i.test(l.trim())),
  },
  { cmd: 'ATIGN', introducedIn: '1.4', what: 'nível da entrada de ignição', valid: (lines) => lines.some((l) => /^(ON|OFF)$/i.test(l.trim())) },
  { cmd: 'ATRD', introducedIn: '1.4', what: 'byte gravado pelo usuário', valid: (lines) => lines.some((l) => /^[0-9A-F]{2}$/i.test(l.replace(/\s+/g, ''))) },
  { cmd: 'ATAMC', introducedIn: '2.0', what: 'contador do monitor de atividade', valid: (lines) => lines.some((l) => /^[0-9A-F]{1,4}$/i.test(l.replace(/\s+/g, ''))) },
]);

// Answers the driver already saw during init(): same version table (ATH1 1.0, AT1 1.2, S0 1.3,
// "number of responses" digit 1.3 per the ELM327DSJ version history).
const INIT_EVIDENCE = Object.freeze([
  { key: 'ATH1', cmd: 'ATH1', introducedIn: '1.0' },
  { key: 'ATAT1', cmd: 'ATAT1', introducedIn: '1.2' },
  { key: 'ATS0', cmd: 'ATS0', introducedIn: '1.3' },
  { key: 'countDigit', cmd: 'dígito de quantidade de respostas (01001)', introducedIn: '1.3' },
]);

/**
 * Compares ELM-style versions ('1.4b' > '1.4' > '1.3a'). Returns NaN when either is not a version.
 * @param {string} a
 * @param {string} b
 * @returns {number} -1, 0, 1 or NaN
 */
export function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  if (!pa || !pb) return NaN;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

function versionParts(v) {
  const m = /^(\d+)\.(\d+)(?:\.\d+)?([a-z])?$/i.exec(String(v === null || v === undefined ? '' : v).trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), m[3] ? m[3].toLowerCase().charCodeAt(0) - 96 : 0];
}

/**
 * @typedef {Object} AdapterTest
 * @property {string} cmd
 * @property {string} introducedIn
 * @property {boolean|null} supported  null = inconclusive (e.g. AT@2 '?' without stored identifier)
 * @property {string} response         reply text (lines joined with ' / ') or '' on timeout
 * @property {string} note             pt-BR explanation
 */

/**
 * @typedef {Object} AdapterReport
 * @property {string|null} idString
 * @property {string|null} claimedVersion
 * @property {string|null} description     AT@1
 * @property {string|null} stn             STI answer on STN chips
 * @property {AdapterTest[]} tests
 * @property {string|null} estimatedVersion highest tested level whose commands all worked
 * @property {'ok'|'clone-ok'|'clone-limited'|'unknown'} verdict
 * @property {string} summary               pt-BR
 */

/**
 * Identifies the adapter with read-only commands and estimates its real firmware level.
 * Verdict: 'ok' (consistent with an official version, or STN chip), 'clone-ok' (clone, basic
 * commands work), 'clone-limited' (clone failing even v1.0 commands), 'unknown' (no answers).
 * Rejects only when the link drops (code DISCONNECTED).
 * @param {import('./elm327.js').ELM327} elm  an open driver (ideally after init())
 * @param {{ onStep?: (stepKey: 'id'|'test'|'stn'|'done', info: Object) => void, timeoutMs?: number }} [options]
 * @returns {Promise<AdapterReport>}
 */
export async function identifyAdapter(elm, { onStep, timeoutMs = 1500 } = {}) {
  const step = (key, info) => {
    if (typeof onStep !== 'function') return;
    try {
      onStep(key, info);
    } catch {
      // UI callback errors must not break identification
    }
  };
  /** @type {AdapterReport} */
  const report = {
    idString: null,
    claimedVersion: null,
    description: null,
    stn: null,
    tests: [],
    estimatedVersion: null,
    verdict: 'unknown',
    summary: '',
  };
  if (!elm || typeof elm.send !== 'function') {
    report.summary = 'Não foi possível identificar o adaptador: não há conexão aberta.';
    return report;
  }

  // 1. Identity.
  step('id', { status: 'running', cmd: 'ATI', message: 'Perguntando a identificação (ATI)…' });
  const ati = await probe(elm, 'ATI', timeoutMs);
  const idLine = ati.lines.find((l) => /ELM327|STN|OBD/i.test(l)) || (ati.ok ? ati.lines.find((l) => /[A-Z]/i.test(l)) : null);
  report.idString = (idLine && idLine.trim()) || (typeof elm.adapterId === 'string' ? elm.adapterId : null);
  report.claimedVersion = report.idString ? parseVersion(report.idString) : null;

  // 2. Read-only probes.
  const proto = normalizeProtocolCode(elm.protocol);
  const tests = ADAPTER_TESTS.filter((t) => {
    if (t.canOnly) return proto === null || isCanProtocol(proto);
    if (t.kLineOnly) return proto === '3' || proto === '4' || proto === '5';
    return true;
  });
  for (let i = 0; i < tests.length; i++) {
    const t = tests[i];
    step('test', { status: 'running', cmd: t.cmd, introducedIn: t.introducedIn, index: i, total: tests.length, message: `${t.cmd}: ${t.what}…` });
    const res = await probe(elm, t.cmd, timeoutMs);
    const entry = classify(t, res);
    report.tests.push(entry);
    if (t.cmd === 'AT@1' && entry.supported) report.description = res.lines.join(' ').trim() || null;
  }

  // 3. STN chips (OBD Solutions) identify themselves with STI.
  step('stn', { status: 'running', cmd: 'STI', message: 'Verificando se é um chip STN (STI)…' });
  const sti = await probe(elm, 'STI', timeoutMs);
  const stnLine = sti.ok ? sti.lines.find((l) => /STN/i.test(l)) : null;
  report.stn = stnLine ? stnLine.trim() : null;

  // 4. Evidence already observed by init() (nothing is resent).
  const checks = elm.initChecks && typeof elm.initChecks === 'object' ? elm.initChecks : {};
  for (const ev of INIT_EVIDENCE) {
    if (typeof checks[ev.key] !== 'boolean') continue;
    report.tests.push({
      cmd: ev.cmd,
      introducedIn: ev.introducedIn,
      supported: checks[ev.key],
      response: '',
      note: checks[ev.key] ? 'aceito durante a conexão (não reenviado)' : 'recusado durante a conexão (não reenviado)',
    });
  }

  // 5. Estimate and verdict.
  const conclusive = report.tests.filter((t) => t.supported !== null);
  report.estimatedVersion = estimateVersion(conclusive);
  report.verdict = decideVerdict(report, conclusive, ati);
  report.summary = buildSummary(report, conclusive);
  step('done', { status: report.verdict === 'ok' || report.verdict === 'clone-ok' ? 'ok' : 'warn', message: report.summary, report });
  return report;
}

async function probe(elm, cmd, timeoutMs) {
  try {
    const r = await elm.send(cmd, { timeoutMs });
    return {
      ok: !!(r && r.ok),
      lines: r && Array.isArray(r.lines) ? r.lines : [],
      error: r ? r.error : null,
    };
  } catch (err) {
    if (err && err.code === 'DISCONNECTED') throw err;
    return { ok: false, lines: [], error: { code: 'ERROR', message: String(err && err.message ? err.message : err) } };
  }
}

function classify(test, res) {
  const response = res.lines.join(' / ');
  const base = { cmd: test.cmd, introducedIn: test.introducedIn, response };
  const code = res.error ? res.error.code : null;
  if (code === 'TIMEOUT') return { ...base, supported: false, note: 'sem resposta' };
  if (code === 'UNKNOWN_COMMAND') {
    if (test.questionIsInconclusive) {
      return { ...base, supported: null, note: 'respondeu "?": normal quando nenhum identificador foi gravado (inconclusivo)' };
    }
    return { ...base, supported: false, note: 'comando não reconhecido (?)' };
  }
  if (!res.ok) return { ...base, supported: false, note: res.error && res.error.message ? res.error.message : 'falhou' };
  if (test.valid(res.lines)) return { ...base, supported: true, note: 'aceito' };
  return { ...base, supported: false, note: 'resposta sem o formato esperado' };
}

/**
 * Highest tested level L such that every command introduced at L worked and at least 75 % of the
 * commands introduced up to L worked (one missing optional command, e.g. PPS on many clones, does
 * not hide that v1.3 features work). null when a v1.0 command failed or nothing worked.
 */
function estimateVersion(conclusive) {
  const levels = [...new Set(conclusive.map((t) => t.introducedIn))].sort(compareVersions);
  if (!levels.length) return null;
  const baseline = conclusive.filter((t) => compareVersions(t.introducedIn, '1.0') <= 0);
  if (baseline.some((t) => !t.supported)) return null;
  let estimated = null;
  for (const level of levels) {
    const atLevel = conclusive.filter((t) => compareVersions(t.introducedIn, level) === 0);
    const upTo = conclusive.filter((t) => compareVersions(t.introducedIn, level) <= 0);
    const passed = upTo.filter((t) => t.supported).length;
    if (atLevel.every((t) => t.supported) && passed / upTo.length >= 0.75) estimated = level;
  }
  return estimated;
}

function decideVerdict(report, conclusive, ati) {
  if (report.stn) return 'ok';
  if (!report.idString && !conclusive.some((t) => t.supported) && !ati.ok) return 'unknown';
  if (!conclusive.length) return 'unknown';
  const claimed = report.claimedVersion;
  const official = !!claimed && OFFICIAL_VERSIONS.includes(claimed);
  const failedWithinClaim = claimed
    ? conclusive.filter((t) => !t.supported && compareVersions(t.introducedIn, claimed) <= 0)
    : conclusive.filter((t) => !t.supported);
  if (official && failedWithinClaim.length === 0) return 'ok';
  const basicFailed = conclusive.some((t) => !t.supported && compareVersions(t.introducedIn, '1.0') <= 0);
  return basicFailed || report.estimatedVersion === null ? 'clone-limited' : 'clone-ok';
}

function buildSummary(report, conclusive) {
  const parts = [];
  const claimed = report.claimedVersion;
  if (report.idString) parts.push(`O adaptador se identifica como "${report.idString}".`);
  else parts.push('O adaptador não informou a identificação (ATI).');

  if (report.stn) {
    parts.push(`Tem chip STN (${report.stn}), compatível com ELM327 e geralmente mais rápido e estável.`);
  } else {
    if (claimed && !OFFICIAL_VERSIONS.includes(claimed)) {
      parts.push(`A Elm Electronics nunca lançou a versão ${claimed}: é um clone.`);
    }
    const failed = conclusive.filter((t) => !t.supported);
    const failedWithinClaim = claimed ? failed.filter((t) => compareVersions(t.introducedIn, claimed) <= 0) : [];
    if (failedWithinClaim.length) {
      const list = failedWithinClaim.map((t) => `${t.cmd} (v${t.introducedIn})`).join(', ');
      parts.push(`Não aceitou ${list}, que já existiam na versão anunciada.`);
    }
    if (report.estimatedVersion) {
      const higherFailed = failed.some((t) => compareVersions(t.introducedIn, report.estimatedVersion) > 0);
      parts.push(`Pelos testes, comporta-se como um ELM327 v${report.estimatedVersion}${higherFailed ? '' : ' ou superior'}.`);
    }
    if (report.verdict === 'ok') parts.push('Parece um ELM327 genuíno ou um clone de boa qualidade.');
    else if (report.verdict === 'clone-ok') parts.push('É um clone, mas os comandos básicos funcionam: para ler sensores e códigos de falha ele costuma ir bem.');
    else if (report.verdict === 'clone-limited') parts.push('É um clone com recursos limitados: algumas funções podem ficar lentas ou falhar. Se tiver problemas frequentes, considere outro adaptador.');
    else parts.push('Não foi possível identificar o adaptador com segurança.');
  }
  parts.push(`Resultado indicativo: baseado em ${conclusive.length} comando(s) só de leitura e na tabela de versões da Elm Electronics; um clone pode imitar respostas.`);
  return parts.join(' ');
}
