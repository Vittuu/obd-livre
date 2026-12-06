/** Medições da variante, feitas na página real. Temporário, não faz parte do experimento. */
import { orca, avaliar, argumento, esperar } from '../../scripts/orca.mjs';

const base = argumento('base', 'http://127.0.0.1:8192');
const caminho = argumento('caminho', '/resultado/index.html');
const pagina = argumento('page', '');

const EXPRESSAO = `JSON.stringify((function () {
  function cor(c) {
    var m = c.match(/[\\d.]+/g).map(Number);
    return m.slice(0, 3);
  }
  function lum(rgb) {
    var s = rgb.map(function (v) {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2];
  }
  function razao(a, b) {
    var x = lum(a), y = lum(b);
    var hi = Math.max(x, y), lo = Math.min(x, y);
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  }
  function fundoDe(el) {
    for (var n = el; n; n = n.parentElement) {
      var bg = getComputedStyle(n).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return cor(bg);
    }
    return [255, 255, 255];
  }
  function medir(rotulo, seletor) {
    var el = document.querySelector(seletor);
    if (!el) return { rotulo: rotulo, erro: 'não encontrado' };
    var s = getComputedStyle(el);
    return {
      rotulo: rotulo,
      seletor: seletor,
      tamanhoFonte: s.fontSize,
      peso: s.fontWeight,
      cor: s.color,
      contraste: razao(cor(s.color), fundoDe(el)),
    };
  }

  var alvos = [
    ['corpo', 'body'],
    ['h1', 'h1'],
    ['aviso de demonstração', '[data-testid="aviso-demo"] .aviso-texto'],
    ['rótulo de medida', '.medida-rotulo'],
    ['número da medida', '[data-testid="valor-rpm"]'],
    ['unidade da medida', '.medida-unidade'],
    ['rótulo de situação', '.selo-rotulo'],
    ['valor de situação', '[data-testid="status-conexao"]'],
    ['cabeçalho da tabela', 'thead th'],
    ['célula da tabela', 'tbody td'],
    ['hora da tabela', 'tbody th'],
    ['legenda do histórico', '.historico-legenda'],
    ['título da falha', '.falha-titulo'],
    ['código da falha', '.falha-codigo'],
    ['situação confirmada', '.falha-situacao--confirmada'],
    ['situação pendente', '.falha-situacao--pendente'],
    ['nota do cenário', '.nota'],
    ['rodapé', '.rodape p'],
  ];

  var botaoLeitura = document.querySelector('[data-testid="btn-leitura"]');
  var foco = (function () {
    var b = document.querySelector('[data-testid="btn-conexao"]');
    b.focus();
    var s = getComputedStyle(b);
    return { outlineWidth: s.outlineWidth, outlineStyle: s.outlineStyle, outlineColor: s.outlineColor, outlineOffset: s.outlineOffset };
  })();

  var focaveis = Array.prototype.slice.call(
    document.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
  ).filter(function (el) { return !el.disabled && el.getClientRects().length; });

  var rolagem = document.querySelector('.historico-rolagem');

  return {
    largura: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    rolaHorizontal: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    historicoRolaDentro: rolagem ? rolagem.scrollWidth > rolagem.clientWidth + 1 : null,
    historicoTemRotulo: rolagem ? rolagem.getAttribute('aria-label') : null,
    focaveis: focaveis.length,
    focaveisSemNome: focaveis.filter(function (el) {
      var n = (el.getAttribute('aria-label') || el.textContent || (el.labels && el.labels[0] ? el.labels[0].textContent : '') || '').trim();
      return n.length === 0;
    }).length,
    alvosMenoresQue44: focaveis.filter(function (el) {
      var r = el.getBoundingClientRect();
      return Math.min(r.width, r.height) < 44;
    }).map(function (el) { return (el.dataset.testid || el.tagName.toLowerCase()) + ' ' + Math.round(el.getBoundingClientRect().height) + 'px'; }),
    anelDeFoco: foco,
    textos: alvos.map(function (a) { return medir(a[0], a[1]); }),
  };
})())`;

const p = pagina || orca(['tab', 'create', '--url', `${base}${caminho}?cenario=dados`]).browserPageId;

for (const t of [
  { nome: 'desktop', largura: 1440, altura: 1000, escala: 1, mobile: false },
  { nome: 'mobile', largura: 390, altura: 844, escala: 3, mobile: true },
]) {
  orca(['goto', '--page', p, '--url', `${base}${caminho}?cenario=dados`]);
  const args = ['viewport', '--page', p, '--width', String(t.largura), '--height', String(t.altura), '--scale', String(t.escala)];
  if (t.mobile) args.push('--mobile');
  orca(args);
  esperar(500);
  const r = avaliar(p, EXPRESSAO);
  process.stdout.write(`\n===== ${t.nome} ${t.largura}x${t.altura} =====\n`);
  process.stdout.write(JSON.stringify(r, null, 2) + '\n');
}
