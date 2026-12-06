/*
 * Lê os valores semânticos do :root "pelado" do próprio estilo.css (a aparência
 * clara), reaplica-os como estilo em linha — que ganha do bloco
 * @media (prefers-color-scheme: dark) — e mede os pares renderizados.
 */
var regras = [];
for (var i = 0; i < document.styleSheets.length; i += 1) {
  try {
    var rs = document.styleSheets[i].cssRules;
    for (var j = 0; j < rs.length; j += 1) regras.push(rs[j]);
  } catch (e) { /* folha de outra origem */ }
}
var claro = {};
var primitivas = {};
regras.forEach(function (r) {
  if (r.type !== 1 || r.selectorText !== ':root') return;
  for (var k = 0; k < r.style.length; k += 1) {
    var nome = r.style[k];
    var valor = r.style.getPropertyValue(nome).trim();
    if (nome.indexOf('--color-') === 0) claro[nome] = valor;
    else primitivas[nome] = valor;
  }
});
// Resolve cada var(--primitiva) para o hex dela antes de aplicar em linha, para
// nao depender da ordem de resolucao das proprias custom properties.
var raiz = getComputedStyle(document.documentElement);
function resolver(valor) {
  var m = valor.match(/^var\(\s*(--[A-Za-z0-9-]+)\s*\)$/);
  if (!m) return valor;
  var v = raiz.getPropertyValue(m[1]).trim();
  return v || valor;
}
// A aba do Orca nao pinta (document.hasFocus() === false), entao uma transicao
// de cor fica congelada no valor antigo e getComputedStyle devolve esse valor.
// Para medir, as transicoes sao desligadas antes de trocar os tokens.
var bloqueio = document.createElement('style');
bloqueio.append(document.createTextNode('*,*::before,*::after{transition:none !important;animation:none !important}'));
document.head.append(bloqueio);
void document.body.offsetHeight;

var aplicados = {};
Object.keys(claro).forEach(function (n) {
  var v = resolver(claro[n]);
  aplicados[n] = v;
  document.documentElement.style.setProperty(n, v);
});


return aplicados;
