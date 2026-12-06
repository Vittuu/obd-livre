#!/usr/bin/env python3
"""Monta folhas de contato das capturas, para a revisao visual.

    python apresentacao/scripts/gerar_folhas_contato.py

Gera em `apresentacao/pacote-cego/folhas-contato/`:

    <letra>-desktop-estados.png    os cinco cenarios de viewport, lado a lado
    <letra>-mobile-estados.png     os mesmos cinco em 390x844
    <letra>-pagina-inteira.png     a pagina inteira, desktop e mobile
    estado-<cenario>-desktop.png   o mesmo cenario nas oito letras
    estado-<cenario>-mobile.png    idem, em mobile

Nenhuma captura e cortada: tudo e reduzido proporcionalmente e inteiro.
As originais continuam em `pacote-cego/capturas/<letra>/`, intactas.
Nada aqui escreve nome de ferramenta, nota ou avaliacao.
"""
from __future__ import annotations

import hashlib
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

EXPERIMENTO = Path(__file__).resolve().parents[2]
CAPTURAS = EXPERIMENTO / "apresentacao" / "pacote-cego" / "capturas"
DESTINO = EXPERIMENTO / "apresentacao" / "pacote-cego" / "folhas-contato"

LETRAS = list("ABCDEFGH")
ESTADOS = [
    ("dados", "Dados disponíveis"),
    ("carregando", "Carregando"),
    ("vazio", "Vazio"),
    ("erro", "Erro"),
    ("dados-com-detalhe", "Detalhe da falha aberto"),
]

FUNDO = (244, 245, 247)
TEXTO = (26, 28, 32)
TEXTO_FRACO = (90, 96, 105)
MOLDURA = (200, 205, 212)

MARGEM = 24
ESPACO = 18
ALTURA_ROTULO = 26
ALTURA_TITULO = 44


def fonte(tamanho: int, negrito: bool = False):
    nomes = ["segoeuib.ttf", "arialbd.ttf"] if negrito else ["segoeui.ttf", "arial.ttf"]
    for nome in nomes:
        try:
            return ImageFont.truetype(nome, tamanho)
        except OSError:
            continue
    return ImageFont.load_default()


F_TITULO = fonte(22, negrito=True)
F_ROTULO = fonte(15)
F_NOTA = fonte(13)


def reduzir(caminho: Path, largura: int) -> Image.Image:
    """Reduz pela largura, mantendo a proporcao. Nunca corta."""
    with Image.open(caminho) as imagem:
        imagem = imagem.convert("RGB")
        altura = max(1, round(imagem.height * largura / imagem.width))
        return imagem.resize((largura, altura), Image.LANCZOS)


def montar(titulo: str, nota: str, celulas: list[tuple[str, Image.Image]], colunas: int) -> Image.Image:
    """Grade de celulas rotuladas, todas do mesmo tamanho de caixa."""
    largura_celula = max(img.width for _, img in celulas)
    altura_celula = max(img.height for _, img in celulas)
    linhas = (len(celulas) + colunas - 1) // colunas

    largura = MARGEM * 2 + colunas * largura_celula + (colunas - 1) * ESPACO
    altura = (
        MARGEM * 2
        + ALTURA_TITULO
        + linhas * (ALTURA_ROTULO + altura_celula)
        + (linhas - 1) * ESPACO
    )

    folha = Image.new("RGB", (largura, altura), FUNDO)
    desenho = ImageDraw.Draw(folha)
    desenho.text((MARGEM, MARGEM - 4), titulo, fill=TEXTO, font=F_TITULO)
    if nota:
        desenho.text((MARGEM, MARGEM + 22), nota, fill=TEXTO_FRACO, font=F_NOTA)

    for indice, (rotulo, imagem) in enumerate(celulas):
        coluna, linha = indice % colunas, indice // colunas
        x = MARGEM + coluna * (largura_celula + ESPACO)
        y = MARGEM + ALTURA_TITULO + linha * (ALTURA_ROTULO + altura_celula + ESPACO)
        desenho.text((x, y + 4), rotulo, fill=TEXTO_FRACO, font=F_ROTULO)
        destino = (x, y + ALTURA_ROTULO)
        folha.paste(imagem, destino)
        desenho.rectangle(
            [destino, (destino[0] + imagem.width - 1, destino[1] + imagem.height - 1)],
            outline=MOLDURA,
        )
    return folha


def caminho(letra: str, prefixo: str, cenario: str) -> Path:
    return CAPTURAS / letra / f"{prefixo}-{cenario}.png"


def folhas_por_letra(letra: str) -> list[Path]:
    saidas = []

    celulas = [
        (rotulo, reduzir(caminho(letra, "desktop-1440x1000", cenario), 560))
        for cenario, rotulo in ESTADOS
        if caminho(letra, "desktop-1440x1000", cenario).exists()
    ]
    if celulas:
        folha = montar(
            f"Variante {letra} — desktop 1440x1000",
            "Capturas nativas, reduzidas proporcionalmente. Nenhuma foi cortada.",
            celulas,
            colunas=3,
        )
        destino = DESTINO / f"{letra}-desktop-estados.png"
        folha.save(destino, optimize=True)
        saidas.append(destino)

    celulas = [
        (rotulo, reduzir(caminho(letra, "mobile-390x844", cenario), 300))
        for cenario, rotulo in ESTADOS
        if caminho(letra, "mobile-390x844", cenario).exists()
    ]
    if celulas:
        folha = montar(
            f"Variante {letra} — mobile 390x844",
            "Capturas nativas, reduzidas proporcionalmente. Nenhuma foi cortada.",
            celulas,
            colunas=5,
        )
        destino = DESTINO / f"{letra}-mobile-estados.png"
        folha.save(destino, optimize=True)
        saidas.append(destino)

    inteiras = []
    arquivo = caminho(letra, "desktop-1440x1000", "pagina-inteira")
    if arquivo.exists():
        inteiras.append(("Desktop, página inteira", reduzir(arquivo, 760)))
    arquivo = caminho(letra, "mobile-390x844", "pagina-inteira")
    if arquivo.exists():
        inteiras.append(("Mobile, página inteira", reduzir(arquivo, 300)))
    if inteiras:
        altura = max(img.height for _, img in inteiras)
        ajustadas = []
        for rotulo, imagem in inteiras:
            caixa = Image.new("RGB", (imagem.width, altura), FUNDO)
            caixa.paste(imagem, (0, 0))
            ajustadas.append((rotulo, caixa))
        folha = montar(
            f"Variante {letra} — página inteira",
            "Alturas diferentes são da própria página: nada foi cortado nem esticado.",
            ajustadas,
            colunas=2,
        )
        destino = DESTINO / f"{letra}-pagina-inteira.png"
        folha.save(destino, optimize=True)
        saidas.append(destino)

    return saidas


def folhas_por_estado() -> list[Path]:
    saidas = []
    for cenario, rotulo in ESTADOS:
        for prefixo, largura, colunas, nome_tamanho in (
            ("desktop-1440x1000", 450, 4, "desktop 1440x1000"),
            ("mobile-390x844", 240, 8, "mobile 390x844"),
        ):
            celulas = [
                (letra, reduzir(caminho(letra, prefixo, cenario), largura))
                for letra in LETRAS
                if caminho(letra, prefixo, cenario).exists()
            ]
            if not celulas:
                continue
            folha = montar(
                f"Cenário “{rotulo}” — {nome_tamanho}",
                "As oito variantes, mesma escala. Diferença de tema é decisão de cada resultado.",
                celulas,
                colunas=colunas,
            )
            sufixo = "desktop" if prefixo.startswith("desktop") else "mobile"
            destino = DESTINO / f"estado-{cenario}-{sufixo}.png"
            folha.save(destino, optimize=True)
            saidas.append(destino)
    return saidas


def inventariar() -> Path:
    """Escreve a lista fechada do que o avaliador pode ler, com tamanho e sha256."""
    pacote = EXPERIMENTO / "apresentacao" / "pacote-cego"
    arquivos = sorted(
        (a for a in pacote.rglob("*") if a.is_file() and a.name != "ARQUIVOS-DO-PACOTE.txt"),
        key=lambda a: a.relative_to(pacote).as_posix(),
    )
    linhas = [
        "LISTA FECHADA DO PACOTE DE AVALIACAO CEGA",
        "",
        "O avaliador pode ler estes arquivos, e apenas estes. Qualquer outro caminho do",
        "repositorio esta fora do escopo da avaliacao cega: relatorios, manifestos, o mapa",
        "de rotulos, a lista de fontes e as conversas dos ensaios revelam a identidade.",
        "",
        f"Total: {len(arquivos)} arquivos.",
        "",
        f"{'tamanho':>10}  {'sha256 (12)':<12}  caminho",
        f"{'-' * 10}  {'-' * 12}  {'-' * 50}",
    ]
    for arquivo in arquivos:
        dados = arquivo.read_bytes()
        resumo = hashlib.sha256(dados).hexdigest()[:12]
        linhas.append(
            f"{len(dados):>10}  {resumo:<12}  {arquivo.relative_to(pacote).as_posix()}"
        )

    destino = pacote / "ARQUIVOS-DO-PACOTE.txt"
    destino.write_text("\n".join(linhas) + "\n", encoding="utf-8")
    return destino


def main() -> None:
    if not CAPTURAS.exists():
        raise SystemExit("Rode antes: node apresentacao/scripts/gerar-apresentacao.mjs")

    DESTINO.mkdir(parents=True, exist_ok=True)
    for antigo in DESTINO.glob("*.png"):
        antigo.unlink()

    geradas = []
    for letra in LETRAS:
        if (CAPTURAS / letra).exists():
            geradas += folhas_por_letra(letra)
    geradas += folhas_por_estado()

    total = sum(arquivo.stat().st_size for arquivo in geradas)
    print(f"{len(geradas)} folhas, {total / 1024 / 1024:.1f} MB, em {DESTINO}")

    inventario = inventariar()
    print(f"lista fechada: {inventario}")


if __name__ == "__main__":
    main()
