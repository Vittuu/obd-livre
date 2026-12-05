// Small DOM helpers shared by every view. No framework: views build their DOM with el()
// and update it in place.

const PROP_KEYS = new Set(['value', 'checked', 'selected', 'indeterminate', 'disabled', 'hidden', 'readOnly', 'multiple']);
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Create an element. props: class, text, style (object), dataset, on {event: fn}, any attribute. */
export function el(tag, props, ...children) {
  const node = document.createElement(tag);
  applyProps(node, props);
  appendChildren(node, children);
  return node;
}

/** Create an SVG element with attributes. */
export function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v != null && v !== false) node.setAttribute(k, String(v));
  }
  appendChildren(node, children);
  return node;
}

function applyProps(node, props) {
  if (!props) return;
  for (const [k, v] of Object.entries(props)) {
    if (v == null || (v === false && !PROP_KEYS.has(k))) continue;
    if (k === 'class') node.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'on') { for (const [evt, fn] of Object.entries(v)) node.addEventListener(evt, fn); }
    else if (PROP_KEYS.has(k)) node[k] = v;
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
}

function appendChildren(node, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === true) continue;
    node.append(c instanceof Node ? c : String(c));
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function replaceChildren(node, ...children) {
  clear(node);
  appendChildren(node, children);
  return node;
}

// ---------------------------------------------------------------------------
// Icons (24×24 stroke icons, drawn for this app)

const ICONS = {
  home: ['M3 11.5 12 4l9 7.5', 'M5.5 10v10h5v-6h3v6h5V10'],
  gauge: ['M4.2 17.5a9 9 0 1 1 15.6 0', 'M12 13.5l4.5-4.5', 'M12 13.5h.01'],
  chart: ['M3 3v18h18', 'M7 15l4-4 3 3 6-7'],
  alert: ['M12 3.5 21.5 20h-19z', 'M12 10v4.5', 'M12 17.5h.01'],
  fuel: ['M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16', 'M3 21h12', 'M14 9h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V8l-3-3', 'M7 7h4'],
  sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'],
  terminal: ['M4 17l6-5-6-5', 'M12 19h8'],
  bluetooth: ['M7 7l10 10-5 5V2l5 5L7 17'],
  plug: ['M9 2v6', 'M15 2v6', 'M7 8h10v4a5 5 0 0 1-10 0z', 'M12 17v5'],
  download: ['M12 3v12', 'M7 10l5 5 5-5', 'M4 21h16'],
  upload: ['M12 21V9', 'M7 14l5-5 5 5', 'M4 3h16'],
  share: ['M4 12v8h16v-8', 'M12 3v13', 'M7 8l5-5 5 5'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M6 6l1 15h10l1-15', 'M10 11v6', 'M14 11v6'],
  edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
  x: ['M6 6l12 12', 'M18 6 6 18'],
  check: ['M5 13l4 4L19 7'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  refresh: ['M20 11a8 8 0 1 0-2.3 5.7', 'M20 4v7h-7'],
  info: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 11v6', 'M12 7.5h.01'],
  search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M20 20l-4-4'],
  car: ['M5 16h14', 'M3 16v-4l2.5-5h13L21 12v4', 'M6.5 16v2.5', 'M17.5 16v2.5', 'M3 12h18', 'M7 14h.01', 'M17 14h.01'],
  battery: ['M3 8h16v8H3z', 'M21 11v2', 'M7 11v2', 'M11 11v2'],
  chevron: ['M9 6l6 6-6 6'],
  back: ['M15 6l-6 6 6 6'],
  up: ['M6 15l6-6 6 6'],
  down: ['M6 9l6 6 6-6'],
  plus: ['M12 5v14', 'M5 12h14'],
  pause: ['M8 5v14', 'M16 5v14'],
  play: ['M7 4l13 8-13 8z'],
  rec: ['M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12z'],
  stop: ['M6 6h12v12H6z'],
  wrench: ['M14.7 6.3a4 4 0 0 0 5 5L22 14l-8 8-2.3-2.3a4 4 0 0 0-5-5L4 12l-2-2 6-6 2 2a4 4 0 0 0 4.7.3z'],
  install: ['M12 3v12', 'M7 10l5 5 5-5', 'M5 21h14'],
};
const FILLED = new Set(['rec', 'stop', 'play']);

/** Inline SVG icon element. */
export function icon(name, { size = 20, cls = '' } = {}) {
  const filled = FILLED.has(name);
  const s = svgEl('svg', {
    viewBox: '0 0 24 24', width: size, height: size,
    fill: filled ? 'currentColor' : 'none', stroke: 'currentColor',
    'stroke-width': filled ? 0 : 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': 'true', focusable: 'false', class: ('icon ' + cls).trim(),
  });
  for (const d of ICONS[name] || ICONS.info) s.append(svgEl('path', { d }));
  return s;
}

// ---------------------------------------------------------------------------
// Toasts and dialogs

let toastRoot = null;

/** Non-blocking notification. type: info | ok | warn | error */
export function toast(message, { type = 'info', ms = 4000 } = {}) {
  if (!toastRoot) {
    toastRoot = el('div', { class: 'toasts', 'aria-live': 'polite' });
    document.body.append(toastRoot);
  }
  const t = el('div', { class: `toast toast-${type}`, role: type === 'error' ? 'alert' : 'status' }, message);
  toastRoot.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  const remove = () => { t.classList.remove('show'); setTimeout(() => t.remove(), 250); };
  const timer = setTimeout(remove, ms);
  t.addEventListener('click', () => { clearTimeout(timer); remove(); });
}

/**
 * Modal dialog built on <dialog>. actions: [{ text, kind, value, onClick }]; onClick returning
 * false keeps the dialog open. Returns { dialog, close }.
 */
export function openModal({ title, body, actions = [], wide = false, onClose } = {}) {
  const dlg = el('dialog', { class: 'modal' + (wide ? ' modal-wide' : ''), 'aria-label': title });
  const close = (value = '') => { if (dlg.open) dlg.close(value); };
  const head = el('div', { class: 'modal-head' },
    el('h2', { text: title }),
    el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fechar', on: { click: () => close('') } }, icon('x')));
  const content = el('div', { class: 'modal-body' }, body);
  const foot = actions.length ? el('div', { class: 'modal-foot' }, actions.map((a) => el('button', {
    class: 'btn ' + (a.kind || ''), type: 'button',
    on: {
      click: async () => {
        const r = a.onClick ? await a.onClick() : undefined;
        if (r !== false) close(a.value ?? a.text);
      },
    },
  }, a.text))) : null;
  dlg.append(head, content, foot || '');
  document.body.append(dlg);
  dlg.addEventListener('close', () => { try { onClose?.(dlg.returnValue); } finally { dlg.remove(); } });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(''); });
  dlg.showModal();
  return { dialog: dlg, close };
}

/** Promise<boolean> confirmation dialog. */
export function confirmDialog({ title, message, confirmText = 'Confirmar', cancelText = 'Cancelar', danger = false }) {
  return new Promise((resolve) => {
    let result = false;
    openModal({
      title,
      body: typeof message === 'string' ? el('p', { text: message }) : message,
      actions: [
        { text: cancelText, kind: 'ghost' },
        { text: confirmText, kind: danger ? 'danger' : 'primary', onClick: () => { result = true; } },
      ],
      onClose: () => resolve(result),
    });
  });
}

/** Promise<string|null> text input dialog. */
export function promptDialog({ title, label, value = '', placeholder = '', inputmode, confirmText = 'OK' }) {
  return new Promise((resolve) => {
    const input = el('input', { class: 'input', value, placeholder, inputmode });
    let result = null;
    const m = openModal({
      title,
      body: el('label', { class: 'field' }, el('span', { class: 'field-label', text: label }), input),
      actions: [
        { text: 'Cancelar', kind: 'ghost' },
        { text: confirmText, kind: 'primary', onClick: () => { result = input.value; } },
      ],
      onClose: () => resolve(result),
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { result = input.value; m.close(); }
    });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

// ---------------------------------------------------------------------------
// Formatting

const nfCache = new Map();

/** pt-BR number with fixed decimals; '—' for null/NaN. */
export function fmtNum(v, decimals = 0) {
  if (v == null || typeof v !== 'number' || !Number.isFinite(v)) return '—';
  let nf = nfCache.get(decimals);
  if (!nf) {
    nf = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    nfCache.set(decimals, nf);
  }
  return nf.format(v);
}

export function fmtDateTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function fmtClock(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function fmtMoney(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/** Parse a number typed by a Brazilian user ("1,6" or "1.6"). */
export function parseNum(text) {
  if (typeof text === 'number') return text;
  const t = String(text ?? '').trim().replace(/\s/g, '');
  if (!t) return NaN;
  const normalized = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  return Number(normalized);
}

// ---------------------------------------------------------------------------
// Clipboard

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = el('textarea', { style: { position: 'fixed', top: '-1000px', opacity: '0' }, readOnly: true });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

// ---------------------------------------------------------------------------
// Building blocks

/** Card section with optional title and actions in the header. */
export function card({ title, subtitle, actions, cls = '' } = {}, ...children) {
  const head = title || actions ? el('div', { class: 'card-head' },
    el('div', { class: 'card-titles' },
      title ? el('h2', { class: 'card-title', text: title }) : null,
      subtitle ? el('p', { class: 'card-sub', text: subtitle }) : null),
    actions ? el('div', { class: 'card-actions' }, actions) : null) : null;
  return el('section', { class: ('card ' + cls).trim() }, head, children);
}

/** Label/value row; value can be a node or text. Returns { element, set(valueOrNode) }. */
export function kvRow(label, value = '—') {
  const v = el('span', { class: 'kv-value' });
  const element = el('div', { class: 'kv' }, el('span', { class: 'kv-label', text: label }), v);
  const set = (val) => {
    if (val instanceof Node) replaceChildren(v, val);
    else v.textContent = val == null || val === '' ? '—' : String(val);
  };
  set(value);
  return { element, set };
}

/** Segmented control. options: [{ id, label, disabled, title }] */
export function segmented(options, value, onChange, { label = '' } = {}) {
  const root = el('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
  const buttons = options.map((o) => el('button', {
    type: 'button', role: 'radio', class: 'seg', title: o.title || '',
    disabled: !!o.disabled, dataset: { id: o.id },
    on: { click: () => { set(o.id); onChange?.(o.id); } },
  }, o.label));
  root.append(...buttons);
  function set(id) {
    for (const b of buttons) {
      const on = b.dataset.id === id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }
  set(value);
  return { element: root, set };
}

/** On/off switch with label and optional hint. */
export function toggle(label, checked, onChange, hint) {
  const input = el('input', { type: 'checkbox', class: 'switch-input', checked: !!checked });
  input.addEventListener('change', () => onChange?.(input.checked));
  const element = el('label', { class: 'switch' },
    el('span', { class: 'switch-text' }, el('span', { class: 'switch-label', text: label }), hint ? el('span', { class: 'switch-hint', text: hint }) : null),
    input, el('span', { class: 'switch-track', 'aria-hidden': 'true' }));
  return { element, input, set: (v) => { input.checked = !!v; } };
}

/** <select> with options [{ value, label }] */
export function select(options, value, onChange, attrs = {}) {
  const s = el('select', { class: 'input', ...attrs }, options.map((o) => el('option', { value: o.value, text: o.label })));
  s.value = value;
  s.addEventListener('change', () => onChange?.(s.value));
  return s;
}

/** Labelled field wrapper. */
export function field(label, control, hint) {
  return el('label', { class: 'field' },
    el('span', { class: 'field-label', text: label }), control,
    hint ? el('span', { class: 'field-hint', text: hint }) : null);
}

/** Status badge: kind ok | warn | bad | info | off */
export function badge(text, kind = 'info') {
  return el('span', { class: `badge badge-${kind}`, text });
}

/** Throttle a function to at most once per animation frame. */
export function rafThrottle(fn) {
  let scheduled = false;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; fn(...lastArgs); });
  };
}

/** Read a JSON value from localStorage with a fallback (never throws). */
export function readLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch { return fallback; }
}

export function writeLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

export const PALETTE = ['#22d3ee', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#60a5fa', '#f87171', '#4ade80', '#fb923c', '#c084fc', '#2dd4bf', '#facc15'];

/** Stable color for a PID/channel id. */
export function colorFor(id, index) {
  const fixed = { 0x0C: '#22d3ee', 0x0D: '#34d399', 0x05: '#f87171', 0x0B: '#a78bfa', 0x10: '#a78bfa', 0x11: '#fbbf24', 0x04: '#60a5fa', 0x0F: '#fb923c', 0x2002: '#4ade80', 0x2001: '#facc15' };
  if (fixed[id]) return fixed[id];
  return PALETTE[(index ?? id) % PALETTE.length];
}
