var out = { paradas: [], anel: null, tabela: null };
// 1) O scroller horizontal do histórico é alcançável pelo teclado?
var tab = document.querySelector('[data-testid="historico"] table') || document.querySelector('[data-testid="historico"]');
if (tab) {
  var s = getComputedStyle(tab);
  out.tabela = {
    tag: tab.tagName.toLowerCase(),
    display: s.display,
    overflowX: s.overflowX,
    tabindex: tab.getAttribute('tabindex'),
    scrollWidth: tab.scrollWidth,
    clientWidth: tab.clientWidth,
    rolaMais: tab.scrollWidth - tab.clientWidth,
  };
  tab.focus && tab.focus();
  out.tabela.recebeFoco = document.activeElement === tab;
  tab.blur && tab.blur();
}
// 2) Anel de foco calculado em cada controle
document.querySelectorAll('button, select, a[href], [tabindex]:not([tabindex="-1"])').forEach(function (el) {
  if (el.disabled || !el.getClientRects().length) return;
  el.focus();
  var s = getComputedStyle(el);
  var fundo = getComputedStyle(el).backgroundColor;
  out.paradas.push({
    q: el.dataset.testid || el.tagName.toLowerCase(),
    focado: document.activeElement === el,
    outlineStyle: s.outlineStyle,
    outlineWidth: s.outlineWidth,
    outlineColor: s.outlineColor,
    outlineOffset: s.outlineOffset,
    boxShadow: s.boxShadow,
    fundoControle: fundo,
  });
  el.blur();
});
return out;
