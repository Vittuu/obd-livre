#!/usr/bin/env python3
"""Monta o ZIP da entrega final: tudo o que e preciso para ler o resultado e
navegar nas oito implementacoes sem depender de nenhum workspace irmao.

    python apresentacao/scripts/empacotar_entrega.py --destino <pasta> [--nome <arquivo.zip>]

Inclui parecer, procedencia, comparador, pacote cego, as oito copias navegaveis,
as evidencias e os scripts para servir. Nao inclui instalacao de skill, cache,
venv, node_modules nem segredo de credencial.

No fim, reabre o ZIP, testa a integridade, conta os arquivos e confere que os
caminhos essenciais estao la. Imprime tamanho e sha256 do pacote.
"""
from __future__ import annotations

import argparse
import hashlib
import zipfile
from datetime import datetime
from pathlib import Path

EXPERIMENTO = Path(__file__).resolve().parents[2]
LETRAS = list("ABCDEFGH")

# Pastas e arquivos que entram, na ordem em que aparecem no HASHES.txt.
INCLUIR_ARQUIVOS = [
    "PARECER-CONSOLIDADO.md",
    "README.md",
    "BRIEFING.md",
    "PROTOCOLO.md",
    "FONTES.md",
    "MANIFESTO.md",
    "COMPARACAO-CEGA.md",
    "fontes/fontes.json",
    "comparacao-cega/index.html",
    "comparacao-cega/mapa-cego.json",
]

INCLUIR_PASTAS = [
    "avaliacao-cega",
    "base",
    "evidencias/base",
    "scripts",
    "manifesto",
    "apresentacao/comparador",
    "apresentacao/anexos-evidencia",
    "apresentacao/pacote-cego",
    "apresentacao/modelos",
    "apresentacao/scripts",
    "coleta",
]

INCLUIR_APRESENTACAO = [
    "apresentacao/README.md",
    "apresentacao/COLETA.md",
    "apresentacao/classificacao-aplicacao.json",
    "apresentacao/coleta.json",
]

# Nada disto entra, em nenhum nivel.
PROIBIDO = (
    "node_modules", ".venv", "venv", "__pycache__", ".pytest_cache", ".git",
    ".claude", ".agents", ".ferramenta", "skills", ".env", ".DS_Store",
)

ESSENCIAIS = [
    "PARECER-CONSOLIDADO.md",
    "avaliacao-cega/parecer.md",
    "avaliacao-cega/rubrica.md",
    "avaliacao-cega/pacote-avaliado-ARQUIVOS.txt",
    "apresentacao/comparador/index.html",
    "apresentacao/comparador/dados.json",
    "apresentacao/pacote-cego/ARQUIVOS-DO-PACOTE.txt",
    "apresentacao/anexos-evidencia/LEIA-ME.md",
    "scripts/servir.mjs",
    "base/index.html",
    "HASHES.txt",
    "LEIA-ME.txt",
] + [f"coleta/{letra}/implementacao/index.html" for letra in LETRAS]


def proibido(caminho: Path) -> bool:
    return any(parte in PROIBIDO for parte in caminho.parts)


def reunir() -> list[Path]:
    arquivos: list[Path] = []
    for nome in INCLUIR_ARQUIVOS + INCLUIR_APRESENTACAO:
        alvo = EXPERIMENTO / nome
        if alvo.is_file():
            arquivos.append(alvo)
    for pasta in INCLUIR_PASTAS:
        raiz = EXPERIMENTO / pasta
        if not raiz.exists():
            continue
        for alvo in sorted(raiz.rglob("*")):
            if alvo.is_file() and not proibido(alvo.relative_to(EXPERIMENTO)):
                arquivos.append(alvo)
    # Remove duplicatas preservando a ordem.
    vistos, unicos = set(), []
    for alvo in arquivos:
        chave = alvo.resolve()
        if chave not in vistos:
            vistos.add(chave)
            unicos.append(alvo)
    return unicos


LEIA_ME = """ENTREGA DA COMPARACAO DE SETE SKILLS DE UI E UM CONTROLE
=========================================================

Este pacote abre offline. Nada aqui faz requisicao de rede.

POR ONDE COMECAR
----------------
1. PARECER-CONSOLIDADO.md  — o resultado, variante por variante, com o ranking,
   a sintese do coordenador (que e julgamento, nao medicao) e os limites do teste.
2. avaliacao-cega/parecer.md — o parecer bruto do avaliador cego, preservado sem
   edicao, junto com a rubrica que foi congelada antes de ele ver qualquer imagem.
3. apresentacao/COLETA.md — integridade, procedencia e discrepancias dos oito ensaios.

PARA VER AS TELAS LADO A LADO
-----------------------------
Precisa de Node 22 ou mais novo. Abra um terminal nesta pasta e rode:

    node scripts/servir.mjs --raiz . --porta 8203

Depois abra no navegador:

    http://127.0.0.1:8203/apresentacao/comparador/index.html

O comparador mostra as oito letras mais a tela de partida, nos seis cenarios, em
desktop 1440x1000 e mobile 390x844, com links para abrir cada implementacao de
verdade. O botao "Revelar as ferramentas" diz qual skill fez qual letra; recarregar
a pagina volta ao estado cego.

O servidor so escuta em 127.0.0.1. Nao exponha em rede nem publique.

PARA ABRIR UMA TELA SOZINHA
---------------------------
As oito implementacoes estao em coleta/<letra>/implementacao/. Elas usam JavaScript
de modulo, entao precisam ser servidas por HTTP: abra pelo servidor acima, nao por
clique duplo no arquivo.

O QUE TEM AQUI
--------------
  PARECER-CONSOLIDADO.md        o resultado consolidado
  avaliacao-cega/               parecer bruto, rubrica e a lista do pacote avaliado
  apresentacao/COLETA.md        integridade e procedencia
  apresentacao/comparador/      a galeria A-H
  apresentacao/pacote-cego/     o pacote fechado que o avaliador leu (144 arquivos)
  apresentacao/anexos-evidencia/ a captura com artefato, preservada e identificada
  coleta/<letra>/               implementacao, relatorio, manifesto e evidencias
  base/ e evidencias/base/      a tela de partida, igual para todas
  scripts/                      servir, verificar e capturar
  BRIEFING.md e PROTOCOLO.md    as regras que todas receberam
  HASHES.txt                    sha256 de cada arquivo deste pacote

O QUE NAO TEM, DE PROPOSITO
---------------------------
Instalacao de skill, cache, ambiente virtual, node_modules e qualquer segredo.
Nenhuma skill precisa estar instalada para ler esta entrega.

UMA NOTA DE HONESTIDADE
-----------------------
As oito variantes passaram 214 de 214 checagens funcionais. As diferencas do
parecer sao visuais e operacionais, observadas em capturas. Uma execucao por
ferramenta, uma tela, um briefing. Nao e um benchmark cientifico.
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--destino", required=True)
    parser.add_argument("--nome", default="")
    args = parser.parse_args()

    arquivos = reunir()
    linhas = [
        "SHA256 DE CADA ARQUIVO DESTE PACOTE",
        "",
        f"Gerado em {datetime.now().astimezone().isoformat(timespec='seconds')}.",
        f"{len(arquivos)} arquivos, alem deste HASHES.txt e do LEIA-ME.txt.",
        "",
        f"{'tamanho':>10}  {'sha256':<64}  caminho",
        f"{'-' * 10}  {'-' * 64}  {'-' * 40}",
    ]
    total = 0
    for alvo in arquivos:
        dados = alvo.read_bytes()
        total += len(dados)
        linhas.append(
            f"{len(dados):>10}  {hashlib.sha256(dados).hexdigest():<64}  "
            f"{alvo.relative_to(EXPERIMENTO).as_posix()}"
        )
    hashes = "\n".join(linhas) + "\n"

    destino = Path(args.destino)
    destino.mkdir(parents=True, exist_ok=True)
    nome = args.nome or f"comparacao-skills-ui-entrega-{datetime.now().strftime('%Y%m%d')}.zip"
    zip_path = destino / nome

    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        z.writestr("LEIA-ME.txt", LEIA_ME)
        z.writestr("HASHES.txt", hashes)
        for alvo in arquivos:
            z.write(alvo, alvo.relative_to(EXPERIMENTO).as_posix())

    # Validacao: reabre, testa e confere os caminhos essenciais.
    with zipfile.ZipFile(zip_path) as z:
        corrompido = z.testzip()
        nomes = set(z.namelist())
    faltando = [c for c in ESSENCIAIS if c not in nomes]

    bytes_zip = zip_path.stat().st_size
    sha = hashlib.sha256(zip_path.read_bytes()).hexdigest()

    print(f"arquivo:   {zip_path}")
    print(f"tamanho:   {bytes_zip / 1024 / 1024:.1f} MB ({bytes_zip} bytes)")
    print(f"sha256:    {sha}")
    print(f"conteudo:  {len(nomes)} entradas, {total / 1024 / 1024:.1f} MB descompactados")
    print(f"integridade: {'OK' if corrompido is None else 'FALHOU em ' + corrompido}")
    print(f"essenciais:  {'todos presentes' if not faltando else 'FALTAM ' + ', '.join(faltando)}")

    if corrompido is not None or faltando:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
