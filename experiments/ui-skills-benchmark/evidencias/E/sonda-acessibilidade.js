/**
 * Sonda de acessibilidade da variante E, rodada dentro da página pelo browser do Orca.
 *
 * Não faz parte do contrato comum do experimento e não substitui
 * `scripts/verificacoes.js`: mede só o que o relatório desta variante afirma
 * (ordem de tabulação, tamanho de alvo, foco do detalhe, Esc, rolagem horizontal).
 *
 * Uso:
 *   orca eval --page <id> --expression "import('/evidencias/E/sonda-acessibilidade.js').then(m => JSON.stringify(m.sondar()))"
 */

const FOCAVEIS = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

function nome(elemento) {
  return String(elemento.dataset.testid || elemento.className || elemento.tagName).slice(0, 32);
}

export function sondar() {
  const resultado = { largura: document.documentElement.clientWidth };

  const focaveis = Array.from(document.querySelectorAll(FOCAVEIS)).filter(
    (elemento) => !elemento.disabled && elemento.getClientRects().length,
  );

  resultado.ordemDeTabulacao = focaveis.map(nome);

  const alvos = focaveis.map((elemento) => {
    const caixa = elemento.getBoundingClientRect();
    return { id: nome(elemento), largura: Math.round(caixa.width), altura: Math.round(caixa.height) };
  });
  resultado.abaixoDe24px = alvos.filter((a) => a.largura < 24 || a.altura < 24);
  resultado.alturaAbaixoDe44px = alvos.filter((a) => a.altura < 44);

  const semNomeAcessivel = focaveis.filter((elemento) => {
    const rotulo =
      elemento.getAttribute('aria-label') ||
      elemento.textContent ||
      (elemento.labels && elemento.labels[0] ? elemento.labels[0].textContent : '') ||
      '';
    return rotulo.trim().length === 0;
  });
  resultado.semNomeAcessivel = semNomeAcessivel.map(nome);

  const detalhe = document.querySelector('[data-testid="detalhe-falha"]');
  const primeira = document.querySelector('[data-testid="falha-P0171"]');
  primeira.click();
  resultado.detalheAbreNoClique = !detalhe.hidden;
  resultado.focoAposAbrir = document.activeElement ? document.activeElement.id || document.activeElement.tagName : 'nenhum';
  resultado.ariaExpandedDaFalha = primeira.getAttribute('aria-expanded');

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  resultado.detalheFechaComEsc = detalhe.hidden;
  resultado.focoAposEsc = document.activeElement ? document.activeElement.dataset.testid || document.activeElement.tagName : 'nenhum';

  const regiao = document.querySelector('[data-regiao="leituras"]');
  resultado.ariaBusyNoCenarioDados = regiao ? regiao.getAttribute('aria-busy') : 'ausente';

  resultado.excedenteHorizontal =
    document.documentElement.scrollWidth - document.documentElement.clientWidth;

  const tabela = document.querySelector('.tabela-rolagem');
  resultado.tabelaRolaSozinha = tabela ? tabela.scrollWidth > tabela.clientWidth : null;
  resultado.tabelaTemNomeAcessivel = tabela ? Boolean(tabela.getAttribute('aria-label')) : null;

  return resultado;
}

export default sondar;
