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
  return { cor: { r: 255, g: 255, b: 255, a: 1 }, de: 'html' };
}
function visivel(el) {
  if (!el || el.hidden || !el.getClientRects().length) return false;
  var s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
}
function texto(el) { return (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 55); }

var itens = [];
document.querySelectorAll('h1,h2,h3,p,dt,dd,li,th,td,caption,code,button,select,label,strong,span,footer').forEach(function (el) {
  if (!visivel(el)) return;
  if (!Array.from(el.childNodes).some(function (n) { return n.nodeType === 3 && n.textContent.trim(); })) return;
  var s = getComputedStyle(el);
  var f = fundoEfetivo(el);
  var pai = el.parentElement ? fundoEfetivo(el.parentElement) : f;
  itens.push({
    tag: el.tagName.toLowerCase(), testid: el.dataset.testid || null, classe: el.className || null,
    texto: texto(el), cor: cssCor(s.color), fundo: f.cor, fundoDe: f.de,
    fontePx: parseFloat(s.fontSize), peso: s.fontWeight, alturaLinha: s.lineHeight,
    corBorda: s.borderTopWidth !== '0px' && s.borderTopStyle !== 'none' ? cssCor(s.borderTopColor) : null,
    larguraBorda: s.borderTopWidth,
    fundoDoPai: pai.cor, fundoDoPaiDe: pai.de,
  });
});
return { aparencia: 'clara (reaplicada)', tokensClaros: null, itens: itens, focaveis: [], estourando: [], medidas: [], clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, temaEscuro: false, movimentoReduzido: false, ponteiro: 'fino' };
