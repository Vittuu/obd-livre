function vis(t) {
  var el = document.querySelector('[data-testid="' + t + '"]');
  if (!el || el.hidden || !el.getClientRects().length) return false;
  var s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
}
function txt(t) {
  var el = document.querySelector('[data-testid="' + t + '"]');
  return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : null;
}
var q = document.querySelector('[data-testid="historico-rolagem"]');
var doc = document.documentElement;
var estoura = [];
document.querySelectorAll('body *').forEach(function (el) {
  if (!el.getClientRects().length) return;
  var r = el.getBoundingClientRect();
  if (r.right > doc.clientWidth + 1 || r.left < -1) {
    var dentro = false;
    for (var p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      var o = getComputedStyle(p).overflowX;
      if (o === 'auto' || o === 'scroll') { dentro = true; break; }
    }
    estoura.push({ q: el.dataset.testid || el.tagName.toLowerCase(), right: Math.round(r.right), dentroDeScroller: dentro });
  }
});
var colunaNome = document.querySelector('.coluna__nome');
return {
  largura: doc.clientWidth,
  scrollWidth: doc.scrollWidth,
  rolagem: q ? { scrollWidth: q.scrollWidth, clientWidth: q.clientWidth, excesso: q.scrollWidth - q.clientWidth } : null,
  dataRola: document.querySelector('[data-testid="historico"]').dataset.rola,
  dicaVisivel: vis('historico-dica'),
  nomeColunaEscondido: colunaNome ? getComputedStyle(colunaNome).position === 'absolute' : null,
  nomeColunaTexto: colunaNome ? colunaNome.textContent : null,
  estouraForaDeScroller: estoura.filter(function (x) { return !x.dentroDeScroller; }),
  estouraDentroDeScroller: estoura.filter(function (x) { return x.dentroDeScroller; }).length,
  textos: {
    vazio: txt('estado-vazio'),
    falhasVazio: txt('falhas-vazio'),
    dicaLeitura: txt('dica-leitura'),
    anuncioSituacao: txt('anuncio-situacao'),
    anuncioErro: txt('anuncio-erro'),
  },
  visiveis: {
    carregando: vis('estado-carregando'), vazio: vis('estado-vazio'), erro: vis('estado-erro'),
    leituras: vis('regiao-leituras'), historico: vis('historico'), listaFalhas: vis('lista-falhas'),
    falhasVazio: vis('falhas-vazio'), detalhe: vis('detalhe-falha'), dicaLeitura: vis('dica-leitura'),
    btnRecuperar: vis('btn-recuperar'),
  },
};
