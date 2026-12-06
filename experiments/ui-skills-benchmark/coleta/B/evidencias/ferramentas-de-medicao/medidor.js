function cssCor(s) {
  var m = s.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  var p = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number);
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
}
function fundoEfetivo(el) {
  for (var n = el; n && n !== document.documentElement; n = n.parentElement) {
    var c = cssCor(getComputedStyle(n).backgroundColor);
    if (c && c.a === 1) return { cor: c, de: n.tagName.toLowerCase() + (n.dataset.testid ? '[' + n.dataset.testid + ']' : (n.className ? '.' + String(n.className).split(' ')[0] : '')) };
  }
  var c2 = cssCor(getComputedStyle(document.documentElement).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  return { cor: c2, de: 'html' };
}
function visivel(el) {
  if (!el || el.hidden || !el.getClientRects().length) return false;
  var s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
}
function texto(el) { return (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60); }

var itens = [];
var sel = 'h1,h2,h3,h4,p,dt,dd,li,th,td,caption,code,button,select,label,strong,span,footer,small,time,abbr,div';
document.querySelectorAll(sel).forEach(function (el) {
  if (!visivel(el)) return;
  var temTextoProprio = Array.from(el.childNodes).some(function (n) { return n.nodeType === 3 && n.textContent.trim(); });
  if (!temTextoProprio) return;
  var s = getComputedStyle(el);
  var r = el.getBoundingClientRect();
  var f = fundoEfetivo(el);
  var pai = el.parentElement ? fundoEfetivo(el.parentElement) : f;
  itens.push({
    fundoDoPai: pai.cor,
    fundoDoPaiDe: pai.de,
    tag: el.tagName.toLowerCase(),
    testid: el.dataset.testid || null,
    classe: el.className ? String(el.className) : null,
    texto: texto(el),
    cor: cssCor(s.color),
    fundo: f.cor,
    fundoDe: f.de,
    fontePx: parseFloat(s.fontSize),
    peso: s.fontWeight,
    alturaLinha: s.lineHeight,
    letra: s.letterSpacing,
    numeros: s.fontVariantNumeric,
    w: Math.round(r.width * 10) / 10,
    h: Math.round(r.height * 10) / 10,
    corBorda: s.borderTopWidth !== '0px' ? cssCor(s.borderTopColor) : null,
    larguraBorda: s.borderTopWidth,
    raio: s.borderTopLeftRadius,
  });
});

var focaveis = [];
document.querySelectorAll('button, select, a[href], input, [tabindex]:not([tabindex="-1"])').forEach(function (el) {
  var r = el.getBoundingClientRect();
  var s = getComputedStyle(el);
  focaveis.push({
    tag: el.tagName.toLowerCase(),
    testid: el.dataset.testid || null,
    nome: (el.getAttribute('aria-label') || texto(el) || (el.labels && el.labels[0] ? texto(el.labels[0]) : '')).slice(0, 60),
    w: Math.round(r.width), h: Math.round(r.height),
    desabilitado: !!el.disabled,
    visivel: visivel(el),
    outline: s.outlineStyle + ' ' + s.outlineWidth + ' ' + s.outlineColor + ' off:' + s.outlineOffset,
  });
});

var doc = document.documentElement;
var estourando = [];
document.querySelectorAll('body *').forEach(function (el) {
  if (!el.getClientRects().length) return;
  var r = el.getBoundingClientRect();
  if (r.right > doc.clientWidth + 1 || r.left < -1) {
    estourando.push((el.dataset.testid || el.tagName.toLowerCase()) + ' L=' + Math.round(r.left) + ' R=' + Math.round(r.right));
  }
});

var medidas = [];
document.querySelectorAll('p, li, dd, td, div').forEach(function (el) {
  if (!visivel(el)) return;
  var temTextoProprio = Array.from(el.childNodes).some(function (n) { return n.nodeType === 3 && n.textContent.trim(); });
  if (!temTextoProprio) return;
  var t = (el.textContent || '').trim();
  if (t.length < 40) return;
  var s = getComputedStyle(el);
  var cw = el.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
  medidas.push({ testid: el.dataset.testid || el.tagName.toLowerCase(), chars: t.length, larguraPx: Math.round(cw), fontePx: parseFloat(s.fontSize), aprox_ch: Math.round(cw / (parseFloat(s.fontSize) * 0.5)) });
});

var alvos = [];
document.querySelectorAll('button, select, a[href], input').forEach(function (el) {
  if (!visivel(el)) return;
  var r = el.getBoundingClientRect();
  alvos.push({ q: (el.dataset.testid || el.tagName.toLowerCase()), w: Math.round(r.width), h: Math.round(r.height), menorQue24: Math.min(r.width, r.height) < 24 });
});

return {
  url: location.href,
  clientWidth: doc.clientWidth,
  scrollWidth: doc.scrollWidth,
  scrollHeight: doc.scrollHeight,
  temaEscuro: matchMedia('(prefers-color-scheme: dark)').matches,
  movimentoReduzido: matchMedia('(prefers-reduced-motion: reduce)').matches,
  contrasteMais: matchMedia('(prefers-contrast: more)').matches,
  ponteiro: matchMedia('(hover: hover)').matches ? 'fino' : 'grosso',
  fundoBody: cssCor(getComputedStyle(document.body).backgroundColor),
  fundoHtml: cssCor(getComputedStyle(document.documentElement).backgroundColor),
  itens: itens, focaveis: focaveis, estourando: estourando.slice(0, 25), medidas: medidas, alvos: alvos,
};
