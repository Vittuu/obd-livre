function el(t) { return document.querySelector('[data-testid="' + t + '"]'); }
function vis(t) {
  var e = el(t);
  if (!e || e.hidden || !e.getClientRects().length) return false;
  var s = getComputedStyle(e);
  return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
}
function txt(t) { var e = el(t); return e ? (e.textContent || '').replace(/\s+/g, ' ').trim() : null; }

var out = {};

// --- desconectar ---
el('btn-conexao').click();
out.desconectado = {
  statusConexao: txt('status-conexao'),
  statusLeitura: txt('status-leitura'),
  rotuloBotao: txt('btn-conexao'),
  leituraDesabilitada: el('btn-leitura').disabled,
  dicaVisivel: vis('dica-leitura'),
  dicaTexto: txt('dica-leitura'),
  vazioVisivel: vis('estado-vazio'),
  vazioTexto: txt('estado-vazio'),
  falhasVazioTexto: txt('falhas-vazio'),
  anuncioSituacao: txt('anuncio-situacao'),
  anuncioErro: txt('anuncio-erro'),
  ariaPressedConexao: el('btn-conexao').getAttribute('aria-pressed'),
  ariaPressedLeitura: el('btn-leitura').getAttribute('aria-pressed'),
};
el('btn-conexao').click();

// --- pausar ---
el('btn-leitura').click();
out.pausado = {
  statusLeitura: txt('status-leitura'),
  rotuloBotao: txt('btn-leitura'),
  leiturasVisiveis: vis('regiao-leituras'),
  anuncio: txt('anuncio-situacao'),
};
el('btn-leitura').click();

// --- detalhe ---
el('falha-P0171').click();
var h = document.getElementById('titulo-detalhe');
out.detalhe = {
  visivel: vis('detalhe-falha'),
  focoNoTitulo: document.activeElement === h,
  tabindexTitulo: h.getAttribute('tabindex'),
  ariaExpanded171: el('falha-P0171').getAttribute('aria-expanded'),
  ariaExpanded300: el('falha-P0300').getAttribute('aria-expanded'),
  codigo: txt('detalhe-falha-codigo'),
  aviso: txt('detalhe-falha-aviso'),
};
el('btn-fechar-detalhe').click();
out.detalheFechado = { visivel: vis('detalhe-falha'), focoVoltou: document.activeElement === el('falha-P0171') };

// --- animacoes declaradas ---
el('seletor-cenario').value = 'carregando';
el('seletor-cenario').dispatchEvent(new Event('change', { bubbles: true }));
out.animacoes = document.getAnimations().map(function (a) {
  return {
    nome: a.animationName || (a.effect && a.effect.getKeyframes ? 'transicao' : '?'),
    alvo: a.effect && a.effect.target ? (a.effect.target.className || a.effect.target.tagName) : null,
    duracao: a.effect ? a.effect.getTiming().duration : null,
    easing: a.effect ? a.effect.getTiming().easing : null,
    propriedades: a.effect && a.effect.getKeyframes ? a.effect.getKeyframes().map(function (k) { return Object.keys(k).filter(function (x) { return ['offset', 'computedOffset', 'easing', 'composite'].indexOf(x) < 0; }); }) : null,
  };
});
el('seletor-cenario').value = 'dados';
el('seletor-cenario').dispatchEvent(new Event('change', { bubbles: true }));

out.aparenciaAtual = matchMedia('(prefers-color-scheme: dark)').matches ? 'escura' : 'clara';
return out;
