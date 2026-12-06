var b = document.querySelector('[data-testid="btn-conexao"]');
b.focus();
var s = getComputedStyle(b);
return {
  hasFocus: document.hasFocus(),
  ativo: document.activeElement === b,
  focus: b.matches(':focus'),
  focusVisible: b.matches(':focus-visible'),
  outlineStyle: s.outlineStyle,
  outlineColor: s.outlineColor,
  outlineWidth: s.outlineWidth,
  regras: Array.from(document.styleSheets).flatMap(function (ss) {
    try { return Array.from(ss.cssRules).map(function (r) { return r.cssText; }); } catch (e) { return []; }
  }).filter(function (t) { return t.indexOf('focus') >= 0; }),
};
