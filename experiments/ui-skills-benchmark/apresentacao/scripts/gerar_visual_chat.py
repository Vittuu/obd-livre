#!/usr/bin/env python3
"""Gera o visual inline do chat: galeria A-H autocontida, com imagens em data: URL.

    python apresentacao/scripts/gerar_visual_chat.py --destino <pasta-do-chat-scratch>

Regras que o visual precisa respeitar e que este script garante:
  - um unico arquivo HTML, sem nenhuma requisicao de rede (imagens embutidas);
  - abaixo de 512 KB (a qualidade das miniaturas cai ate caber);
  - nada revela qual ferramenta fez qual letra ate alguem clicar em revelar;
  - o titulo e os nomes de imagem nao carregam identidade (as imagens nem tem nome);
  - tokens de tema do Orca com valor de reserva, sem 100vh e sem cartao externo envolvendo tudo.

As capturas originais nao sao tocadas: o script so le e gera copias reduzidas em memoria.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import re
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image

EXPERIMENTO = Path(__file__).resolve().parents[2]
LIMITE_BYTES = 512 * 1024
MARGEM = 12 * 1024  # folga para nao encostar no limite

LARGURA_DESKTOP = 540
LARGURA_MOBILE = 210
CENARIO = "dados"

# Resultado do parecer cego (commit 893ffc4), revelado so depois que a pessoa pede.
# Posicao e uma frase curta por letra; o texto longo fica em PARECER-CONSOLIDADO.md.
RANKING = {
    "G": (1, "entrega a tarefa inteira no desktop e os quatro valores acima da dobra no celular"),
    "H": (2, "melhor diferenciação de estados e a página mais curta em celular; abre com o seletor de teste"),
    "D": (3, "única com as seis linhas do histórico e as duas falhas juntas no desktop; mobile mais longo"),
    "E": (4, "melhor uso da largura no desktop; no celular o seletor empurra os dados para baixo"),
    "C": (4, "melhor escrita para o público; mobile longo e espaço lateral ocioso"),
    "B": (4, "único histórico completo em celular sem gesto horizontal; valores em coluna única"),
    "F": (7, "tipografia mais distinta; muito espaço vazio no desktop e dependência de fontes do Windows"),
    "A": (8, "menos adequada a este painel; o próprio gate cobrou estrutura de site"),
}

SINTESE = (
    "Para este painel, o coordenador manteria o resultado do controle. Entre as skills, "
    "escolheria Impeccable para polimento pontual. Não há prova de superioridade universal: "
    "a densidade do controle deixa mais dados e tarefas visíveis, e a segunda colocada "
    "diferencia melhor os estados, mas abre a tela com o instrumento do experimento."
)

LIMITES = (
    "As oito passaram 214/214 na suíte funcional: as diferenças são visuais e operacionais. "
    "Uma execução por letra, mesma tela e mesmo briefing. Modelo igual nas oito, esforço "
    "confirmado só em três ensaios, passadas de edição não niveladas (de 4 a 8) e temas "
    "nativos distintos. Não é um benchmark científico."
)


def miniatura(caminho: Path, largura: int, qualidade: int) -> str:
    """Devolve a imagem como data: URL JPEG, reduzida para `largura`."""
    with Image.open(caminho) as imagem:
        imagem = imagem.convert("RGB")
        altura = max(1, round(imagem.height * largura / imagem.width))
        imagem = imagem.resize((largura, altura), Image.LANCZOS)
        buffer = io.BytesIO()
        imagem.save(buffer, format="JPEG", quality=qualidade, optimize=True, progressive=True)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def coletar_fontes(dados: dict) -> list[dict]:
    """Monta a lista de cartoes: a base como referencia, depois A-H."""
    cartoes = [
        {
            "letra": "Base",
            "estado": "referencia",
            "pasta": EXPERIMENTO / "evidencias" / "base",
            "nota": "tela de partida, igual para todas",
        }
    ]
    for variante in dados["variantes"]:
        if variante["estado"] != "coletado":
            cartoes.append({"letra": variante["letra"], "estado": "pendente", "pasta": None, "nota": ""})
            continue
        checagens = variante.get("checagens") or {}
        cartoes.append(
            {
                "letra": variante["letra"],
                "estado": "coletado",
                "pasta": EXPERIMENTO / "coleta" / variante["letra"] / "evidencias",
                "checagens": f"{checagens.get('passaram')}/{checagens.get('total')}",
                "tema": variante.get("tema", ""),
                "nota": "",
            }
        )
    return cartoes


def montar_imagens(cartoes: list[dict], qualidade: int) -> None:
    for cartao in cartoes:
        if not cartao["pasta"]:
            cartao["desktop"] = ""
            cartao["mobile"] = ""
            continue
        desktop = cartao["pasta"] / f"desktop-1440x1000-{CENARIO}.png"
        mobile = cartao["pasta"] / f"mobile-390x844-{CENARIO}.png"
        cartao["desktop"] = miniatura(desktop, LARGURA_DESKTOP, qualidade) if desktop.exists() else ""
        cartao["mobile"] = miniatura(mobile, LARGURA_MOBILE, qualidade) if mobile.exists() else ""


def html(cartoes: list[dict], dados: dict, mapa_codificado: str, completo: bool, resultado_codificado: str = "") -> str:
    coletadas = [c for c in cartoes if c["estado"] == "coletado"]
    pendentes = [c["letra"] for c in cartoes if c["estado"] == "pendente"]

    aviso = (
        """<p class="cv-aviso">
      <strong>Oito de oito.</strong> Sete ferramentas e um controle sem ferramenta, na mesma tela,
      com o mesmo briefing. Nenhuma avaliação, nota ou vencedor aqui: a revisão vem depois.
    </p>"""
        if completo
        else f"""<p class="cv-aviso">
      <strong>Prévia incompleta.</strong> {len(coletadas)} de 8 variantes coletadas.
      Faltam {", ".join(pendentes)}, ainda em execução. Nenhuma avaliação, nota ou vencedor aqui.
    </p>"""
    )

    blocos = []
    for cartao in cartoes:
        letra = cartao["letra"]
        if cartao["estado"] == "pendente":
            blocos.append(
                f"""<article class="cv-cartao">
        <header><span class="cv-letra">{letra}</span>
          <span class="cv-nome" data-nome="{letra}"></span>
          <span class="cv-selo cv-pendente">pendente</span></header>
        <div class="cv-tela cv-vazio">ensaio ainda em execução</div>
      </article>"""
            )
            continue

        if cartao["estado"] == "referencia":
            meta = f'<p class="cv-meta">{cartao["nota"]}</p>'
            selo = '<span class="cv-selo cv-ref">referência</span>'
            nome = ""
        else:
            meta = (
                f'<p class="cv-meta">{cartao["checagens"]} checagens · {cartao["tema"]}</p>'
            )
            selo = '<span class="cv-selo cv-ok">coletado</span>'
            nome = (
                f'<span class="cv-nome" data-nome="{letra}"></span>'
                f'<span class="cv-posicao" data-posicao="{letra}"></span>'
            )

        blocos.append(
            f"""<article class="cv-cartao">
        <header><span class="cv-letra">{letra}</span>{nome}{selo}</header>
        <div class="cv-tela">
          <button type="button" class="cv-zoom" title="Ampliar ou reduzir">
            <img class="cv-desktop" src="{cartao["desktop"]}" alt="Variante {letra}, desktop">
            <img class="cv-mobile" src="{cartao["mobile"]}" alt="Variante {letra}, mobile" hidden>
          </button>
        </div>
        {meta}
        <p class="cv-razao" data-razao="{letra}"></p>
      </article>"""
        )

    gerado = datetime.now(timezone.utc).astimezone().strftime("%d/%m/%Y %H:%M")

    return f"""<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>Comparação A–H da tela de diagnóstico</title>
<style>
  .cv-raiz {{
    font-family: var(--font-sans, system-ui, sans-serif);
    color: var(--foreground, #171717);
    font-size: 14px; line-height: 1.5;
  }}
  .cv-raiz h2 {{ margin: 0 0 4px; font-size: 1.125rem; }}
  .cv-sub {{ margin: 0 0 12px; color: var(--muted-foreground, #6b7280); }}
  .cv-aviso {{
    margin: 0 0 14px; padding: 10px 12px;
    background: var(--muted, #f3f4f6); color: var(--muted-foreground, #4b5563);
    border-radius: var(--radius, 8px); font-size: .8125rem;
  }}
  .cv-aviso strong {{ color: var(--foreground, #171717); }}
  .cv-barra {{ display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 14px; }}
  .cv-barra button {{
    font: inherit; font-size: .8125rem; padding: 6px 12px; cursor: pointer;
    color: var(--foreground, #171717); background: var(--secondary, #f3f4f6);
    border: 1px solid var(--border, #e5e7eb); border-radius: var(--radius, 8px);
  }}
  .cv-barra button:hover {{ background: var(--accent, #eef2ff); color: var(--accent-foreground, #1e293b); }}
  .cv-barra button[aria-pressed="true"] {{
    background: var(--primary, #171717); color: var(--primary-foreground, #fff);
    border-color: var(--primary, #171717);
  }}
  .cv-grade {{ display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); }}
  .cv-grade[data-modo="mobile"] {{ grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); }}
  .cv-cartao.cv-ampliado {{ grid-column: 1 / -1; }}
  .cv-cartao {{
    padding: 16px; border-radius: var(--radius, 8px);
    background: var(--card, #fff); color: var(--card-foreground, #171717);
    border: 1px solid var(--border, #e5e7eb);
  }}
  .cv-cartao header {{ display: flex; gap: 8px; align-items: baseline; margin-bottom: 8px; }}
  .cv-letra {{ font-size: 1.0625rem; font-weight: 700; }}
  .cv-nome {{ font-size: .75rem; color: var(--primary, #2563eb); }}
  .cv-nome:empty {{ display: none; }}
  .cv-selo {{
    margin-left: auto; font-size: .6875rem; padding: 1px 7px;
    border-radius: 999px; border: 1px solid currentColor;
  }}
  .cv-ok {{ color: var(--chart-2, #15803d); }}
  .cv-pendente {{ color: var(--chart-4, #b45309); }}
  .cv-ref {{ color: var(--muted-foreground, #6b7280); }}
  .cv-tela {{ border-radius: 6px; overflow: hidden; border: 1px solid var(--border, #e5e7eb); }}
  .cv-tela button {{ display: block; width: 100%; padding: 0; border: 0; background: none; cursor: zoom-in; }}
  .cv-ampliado .cv-tela button {{ cursor: zoom-out; }}
  .cv-ampliado .cv-tela img {{ margin: 0 auto; max-width: 980px; }}
  .cv-tela img {{ display: block; width: 100%; height: auto; }}
  .cv-tela img[hidden] {{ display: none; }}
  .cv-vazio {{
    padding: 28px 10px; text-align: center; font-size: .75rem;
    color: var(--muted-foreground, #6b7280); background: var(--muted, #f3f4f6); border: 0;
  }}
  .cv-meta {{ margin: 8px 0 0; font-size: .75rem; color: var(--muted-foreground, #6b7280); }}
  .cv-sintese {{
    margin: 14px 0 0; padding: 12px 14px;
    background: var(--muted, #f3f4f6); color: var(--muted-foreground, #4b5563);
    border-radius: var(--radius, 8px); font-size: .8125rem;
  }}
  .cv-sintese[hidden] {{ display: none; }}
  .cv-sintese p {{ margin: 0 0 8px; }}
  .cv-sintese p:last-child {{ margin: 0; }}
  .cv-sintese strong {{ color: var(--foreground, #171717); }}
  .cv-posicao {{
    font-size: .6875rem; padding: 1px 7px; border-radius: 999px;
    background: var(--secondary, #f3f4f6); color: var(--foreground, #171717);
  }}
  .cv-posicao:empty {{ display: none; }}
  .cv-razao {{ margin: 6px 0 0; font-size: .75rem; color: var(--muted-foreground, #6b7280); }}
  .cv-razao:empty {{ display: none; }}
  .cv-rodape {{ margin: 14px 0 0; font-size: .75rem; color: var(--muted-foreground, #6b7280); }}
  .cv-raiz :focus-visible {{ outline: 2px solid var(--ring, #2563eb); outline-offset: 2px; }}
</style>
</head>
<body>
<div class="cv-raiz">
  <h2>Comparação A–H da tela de diagnóstico</h2>
  <p class="cv-sub">Mesma tela, mesmo briefing, rótulos cegos. Cenário “dados disponíveis”.
    Clique numa miniatura para ampliá-la.</p>
  {aviso}

  <div class="cv-barra">
    <button type="button" id="cv-desktop" aria-pressed="true">Desktop</button>
    <button type="button" id="cv-mobile" aria-pressed="false">Mobile</button>
    <button type="button" id="cv-revelar" aria-pressed="false">Revelar as ferramentas</button>
  </div>

  <div class="cv-grade" id="cv-grade" data-modo="desktop">
    {"".join(blocos)}
  </div>

  <div class="cv-sintese" id="cv-sintese" hidden>
    <p><strong>Resultado do parecer cego.</strong> Ranking: G, H, D, empate E/C/B, F, A.
      O avaliador inspecionou 42 imagens sem nunca abrir o mapa de rótulos, com a rubrica
      congelada antes das imagens.</p>
    <p><strong>Síntese do coordenador, que é julgamento e não medição.</strong> {SINTESE}</p>
    <p><strong>Limites.</strong> {LIMITES}</p>
  </div>

  <p class="cv-rodape">
    Capturas nativas, desktop 1440x1000 e mobile 390x844, no mesmo ambiente. O ambiente estava em
    modo escuro: as variantes que respeitam o tema do sistema aparecem escuras e as que fixam claro
    aparecem claras — decisão de cada resultado, não diferença de ambiente. As passadas de edição
    variaram por fluxo, de 4 a 8, e não foram niveladas: isto não é um benchmark com orçamento
    idêntico. O modelo foi o mesmo nas oito e o agente foi Claude em todas, mas o esforço só foi
    confirmado em três ensaios. Os seis cenários completos, as implementações navegáveis e as
    evidências estão no comparador local. Gerado em {gerado}.
  </p>
</div>
<script>
  // Os nomes ficam codificados para que abrir o fonte nao estrague a leitura cega.
  // atob devolve uma string binaria: os bytes precisam passar por TextDecoder,
  // senao acento e travessao viram mojibake.
  function cvLer(b64) {{
    var bruto = atob(b64);
    var bytes = new Uint8Array(bruto.length);
    for (var i = 0; i < bruto.length; i += 1) bytes[i] = bruto.charCodeAt(i);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  }}
  var cvMapa = cvLer("{mapa_codificado}");
  var cvResultado = cvLer("{resultado_codificado}");
  var cvGrade = document.getElementById('cv-grade');
  var cvRevelado = false;

  function cvTamanho(modo) {{
    cvGrade.dataset.modo = modo;
    document.getElementById('cv-desktop').setAttribute('aria-pressed', String(modo === 'desktop'));
    document.getElementById('cv-mobile').setAttribute('aria-pressed', String(modo === 'mobile'));
    cvGrade.querySelectorAll('.cv-desktop').forEach(function (i) {{ i.hidden = modo !== 'desktop'; }});
    cvGrade.querySelectorAll('.cv-mobile').forEach(function (i) {{ i.hidden = modo !== 'mobile'; }});
  }}

  document.getElementById('cv-desktop').addEventListener('click', function () {{ cvTamanho('desktop'); }});
  document.getElementById('cv-mobile').addEventListener('click', function () {{ cvTamanho('mobile'); }});

  cvGrade.addEventListener('click', function (evento) {{
    var botao = evento.target.closest('.cv-zoom');
    if (!botao) return;
    botao.closest('.cv-cartao').classList.toggle('cv-ampliado');
  }});

  document.getElementById('cv-revelar').addEventListener('click', function () {{
    cvRevelado = !cvRevelado;
    this.setAttribute('aria-pressed', String(cvRevelado));
    this.textContent = cvRevelado ? 'Esconder as ferramentas' : 'Revelar as ferramentas';
    document.querySelectorAll('[data-nome]').forEach(function (alvo) {{
      alvo.textContent = cvRevelado ? (cvMapa[alvo.dataset.nome] || '') : '';
    }});
    document.querySelectorAll('[data-posicao]').forEach(function (alvo) {{
      var r = cvResultado[alvo.dataset.posicao];
      alvo.textContent = cvRevelado && r ? (r[0] + 'º') : '';
    }});
    document.querySelectorAll('[data-razao]').forEach(function (alvo) {{
      var r = cvResultado[alvo.dataset.razao];
      alvo.textContent = cvRevelado && r ? r[1] : '';
    }});
    document.getElementById('cv-sintese').hidden = !cvRevelado;
  }});
</script>
</body>
</html>
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--destino", required=True, help="pasta de chat-scratch que vai receber o HTML")
    parser.add_argument("--nome", default="", help="nome do arquivo; por padrao inclui a data")
    args = parser.parse_args()

    dados = json.loads((EXPERIMENTO / "apresentacao" / "comparador" / "dados.json").read_text("utf-8"))
    mapa_arquivo = EXPERIMENTO / "comparacao-cega" / "mapa-cego.json"
    mapa = json.loads(mapa_arquivo.read_text("utf-8"))["atribuicao"]
    mapa_simples = {letra: dado["nome"] for letra, dado in mapa.items()}
    mapa_codificado = base64.b64encode(
        json.dumps(mapa_simples, ensure_ascii=False).encode("utf-8")
    ).decode("ascii")

    resultado_codificado = base64.b64encode(
        json.dumps(RANKING, ensure_ascii=False).encode("utf-8")
    ).decode("ascii")

    cartoes = coletar_fontes(dados)
    completo = not any(c["estado"] == "pendente" for c in cartoes)

    pagina = ""
    qualidade = 70
    while qualidade >= 35:
        montar_imagens(cartoes, qualidade)
        pagina = html(cartoes, dados, mapa_codificado, completo, resultado_codificado)
        if len(pagina.encode("utf-8")) <= LIMITE_BYTES - MARGEM:
            break
        qualidade -= 6

    destino = Path(args.destino)
    destino.mkdir(parents=True, exist_ok=True)
    nome = args.nome or f"comparacao-telas-{datetime.now().strftime('%Y%m%d-%H%M')}.html"
    if not re.fullmatch(r"[A-Za-z0-9._-]+\.html", nome):
        raise SystemExit(f"nome de arquivo invalido: {nome}")

    arquivo = destino / nome
    arquivo.write_text(pagina, encoding="utf-8")
    tamanho = arquivo.stat().st_size

    print(f"arquivo:   {arquivo}")
    print(f"tamanho:   {tamanho / 1024:.1f} KB (limite 512 KB)")
    print(f"qualidade: JPEG {qualidade}")
    print(f"cartoes:   {len(cartoes)} ({sum(1 for c in cartoes if c['estado'] == 'coletado')} coletados)")
    if tamanho > LIMITE_BYTES:
        raise SystemExit("passou do limite de 512 KB")


if __name__ == "__main__":
    main()
