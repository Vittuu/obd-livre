#!/usr/bin/env bash
# Instala a OBD Livre API num servidor Linux com Docker. Rode no servidor, com o seu usuário (sem sudo):
#   git clone https://github.com/Vittuu/obd-livre /srv/projects/active/obd-livre
#   bash /srv/projects/active/obd-livre/deploy/docker/instalar.sh
# Pode rodar de novo quando quiser: não apaga dados, não troca o token e mantém as escolhas anteriores.
# Para trocar o token: bash .../deploy/docker/instalar.sh --novo-token
#
# Escolhas (variáveis de ambiente; valem na primeira vez e ficam gravadas): OBD_LIVRE_DADOS,
# OBD_LIVRE_SEGREDO, OBD_LIVRE_STACK, OBD_LIVRE_PORTA e OBD_LIVRE_TZ. Guia: docs/SERVIDOR.md.
set -euo pipefail

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CODIGO="$(cd "$AQUI/../.." && pwd)"
PADRAO_DADOS=/srv/data/obd-livre
PADRAO_SEGREDO=/srv/secrets/obd-livre.env
PADRAO_STACK=/srv/stacks/apps/obd-livre
PADRAO_PORTA=8642
IMAGEM="node:24-slim" # a mesma do docker-compose.yml
CONTAINER="obd-livre-api"

passo() { printf '\n== %s\n' "$*"; }
falha() {
  printf '\nERRO: %s\n' "$*" >&2
  exit 1
}

NOVO_TOKEN=""
for opcao in "$@"; do
  case "$opcao" in
    --novo-token) NOVO_TOKEN=1 ;;
    -h | --help)
      sed -n '2,9s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *) falha "opção desconhecida: $opcao. A única opção é --novo-token (troca o token)." ;;
  esac
done

# A stack da instalação anterior (o instalador grava o caminho em .stack; o atualizar.sh também lê).
STACK="${OBD_LIVRE_STACK:-$(cat "$AQUI/.stack" 2> /dev/null || true)}"
STACK="${STACK:-$PADRAO_STACK}"

# Valor gravado no .env da stack pela instalação anterior (vazio se não houver).
anterior() { (sed -n "s/^$1=//p" "$STACK/.env" 2> /dev/null || true) | tail -n 1; }

# Ordem: variável de ambiente, depois a instalação anterior, depois o padrão.
DADOS="${OBD_LIVRE_DADOS:-$(anterior OBD_LIVRE_DADOS)}"
DADOS="${DADOS:-$PADRAO_DADOS}"
SEGREDO="${OBD_LIVRE_SEGREDO:-$(anterior OBD_LIVRE_SEGREDO)}"
SEGREDO="${SEGREDO:-$PADRAO_SEGREDO}"
PORTA="${OBD_LIVRE_PORTA:-$(anterior OBD_LIVRE_PORTA)}"
PORTA="${PORTA:-$PADRAO_PORTA}"
FUSO="${OBD_LIVRE_TZ:-$(anterior OBD_LIVRE_TZ)}" # vazio: o do docker-compose.yml (America/Sao_Paulo)

# Node.js da imagem, sem rede e sem log, com o código e os dados só para leitura.
node_da_imagem() {
  docker run --rm -i --log-driver none --network none --user "$(id -u):$(id -g)" \
    -v "$CODIGO:/app:ro" -v "$DADOS:/data:ro" -w /app "$IMAGEM" node "$@"
}

novo_token() {
  node_da_imagem --input-type=module -e 'import { newToken } from "./server/server.js"; console.log(newToken());' < /dev/null
}

# O Tailscale Serve já leva https://<servidor>:PORTA para http://127.0.0.1:PORTA?
serve_configurado() {
  tailscale serve status --json 2> /dev/null | node_da_imagem -e '
    let texto = "";
    process.stdin.on("data", (parte) => (texto += parte)).on("end", () => {
      const porta = process.argv[1];
      const destino = new RegExp("^http://(127\\.0\\.0\\.1|localhost):" + porta + "/?$");
      let ok = false;
      try {
        const web = JSON.parse(texto).Web ?? {};
        ok = Object.entries(web).some(([alvo, site]) => alvo.endsWith(":" + porta) &&
          Object.values(site.Handlers ?? {}).some((h) => destino.test(h.Proxy ?? "")));
      } catch {}
      process.exit(ok ? 0 : 1);
    });' "$PORTA"
}

# Grava NOME=valor no arquivo do token (permissão 600), trocando a linha se ela já existir.
grava_variavel() {
  local nome="$1" valor="$2" temp
  temp="$(mktemp "$SEGREDO.XXXXXX")"
  { grep -v "^$nome=" "$SEGREDO" 2> /dev/null || true; printf '%s=%s\n' "$nome" "$valor"; } > "$temp"
  chmod 600 "$temp"
  mv -f "$temp" "$SEGREDO"
}

passo "Conferindo o servidor"
[ "$(id -u)" -ne 0 ] || falha "rode sem sudo, com o seu usuário: ele fica dono dos dados, e o container roda com ele."
command -v docker > /dev/null || falha "o Docker não está instalado."
docker compose version > /dev/null 2>&1 || falha "falta o Docker Compose (o plugin \"docker compose\")."
docker info > /dev/null 2>&1 || falha "sem acesso ao Docker. Ponha o seu usuário no grupo docker (sudo usermod -aG docker \$USER) e entre de novo."
command -v curl > /dev/null || falha "falta o curl (sudo apt install curl)."
[ -f "$CODIGO/server/server.js" ] || falha "não achei o OBD Livre em $CODIGO."
for caminho in "$DADOS" "$SEGREDO" "$STACK"; do
  case "$caminho" in
    /*) ;;
    *) falha "use caminhos completos, começando com /: $caminho" ;;
  esac
done
if ! [[ "$PORTA" =~ ^[0-9]{1,5}$ ]] || [ "$PORTA" -lt 1 ] || [ "$PORTA" -gt 65535 ]; then
  falha "porta inválida em OBD_LIVRE_PORTA: $PORTA"
fi
echo "Código: $CODIGO"

passo "Pastas"
if ! mkdir -p "$DADOS" "$STACK" "$(dirname "$SEGREDO")" 2> /dev/null; then
  falha "não consegui criar $DADOS, $STACK e $(dirname "$SEGREDO"). O padrão usa /srv: crie /srv/data, /srv/secrets e /srv/stacks/apps com permissão de escrita para o seu usuário, ou escolha outras pastas (veja \"Outras pastas\" em docs/SERVIDOR.md)."
fi
for pasta in "$DADOS" "$STACK" "$(dirname "$SEGREDO")"; do
  [ -w "$pasta" ] || falha "sem permissão para gravar em $pasta."
done
if [ -e "$SEGREDO" ] && { [ ! -r "$SEGREDO" ] || [ ! -w "$SEGREDO" ]; }; then
  falha "sem permissão para ler e gravar $SEGREDO (ele deve ser do seu usuário)."
fi
echo "Dados:  $DADOS"
echo "Stack:  $STACK"

passo "Imagem do Node.js ($IMAGEM)"
docker image inspect "$IMAGEM" > /dev/null 2>&1 || docker pull "$IMAGEM"
if [ -n "$FUSO" ]; then
  node_da_imagem -e 'try { new Intl.DateTimeFormat("pt-BR", { timeZone: process.argv[1] }); } catch { process.exit(1); }' "$FUSO" < /dev/null ||
    falha "fuso desconhecido em OBD_LIVRE_TZ: $FUSO (exemplos: America/Sao_Paulo, America/Manaus)."
fi
echo "Ok."

passo "Token de acesso"
if [ -n "$NOVO_TOKEN" ]; then
  token="$(novo_token)" || falha "não consegui criar o token."
  origem="Token novo criado: o anterior deixou de valer. Troque também no app (Ajustes → Integração) e no bot."
elif [ -f "$SEGREDO" ] && grep -q '^OBD_API_TOKEN=.' "$SEGREDO"; then
  token=""
  origem="Mantido o token que já existia."
elif [ ! -e "$SEGREDO" ] && [ -f "$DADOS/config.json" ]; then
  # Primeira instalação com a pasta de dados trazida do Windows: o token dela continua valendo.
  token="$(node_da_imagem --input-type=module -e '
    import fs from "node:fs";
    import { checkToken } from "./server/server.js";
    let token = "";
    try {
      const texto = fs.readFileSync("/data/config.json", "utf8").replace(/^﻿/, "");
      token = String(JSON.parse(texto).token ?? "").trim();
    } catch {}
    console.log(checkToken(token) === null ? token : "");
  ' < /dev/null)" || falha "não consegui ler o config.json da pasta de dados."
  if [ -n "$token" ]; then
    origem="Mantido o token do config.json (dados trazidos do Windows): o app e o bot continuam com ele."
  else
    token="$(novo_token)" || falha "não consegui criar o token."
    origem="Token novo criado (o config.json não tinha um token válido)."
  fi
else
  token="$(novo_token)" || falha "não consegui criar o token."
  origem="Token novo criado."
fi
if [ -n "$token" ]; then
  grava_variavel OBD_API_TOKEN "$token"
fi
unset token
echo "$origem"
echo "Ele fica em $SEGREDO (só o seu usuário lê)."
# Daqui em diante o token vem só desse arquivo: um config.json nos dados nunca volta a valer.
if [ -f "$DADOS/config.json" ]; then
  mv -f "$DADOS/config.json" "$DADOS/config.json.antigo"
  chmod 600 "$DADOS/config.json.antigo" 2> /dev/null || true
  echo "O config.json da pasta de dados virou config.json.antigo e não é mais usado."
fi

passo "Endereço pelo Tailscale"
NOME=""
if command -v tailscale > /dev/null; then
  NOME="$(tailscale status --json 2> /dev/null | node_da_imagem -e '
    let texto = "";
    process.stdin.on("data", (parte) => (texto += parte)).on("end", () => {
      try { console.log(JSON.parse(texto).Self.DNSName.replace(/\.$/, "")); } catch {}
    });' || true)"
fi
if [ -n "$NOME" ]; then
  grava_variavel OBD_API_PUBLIC_URL "https://$NOME:$PORTA"
  echo "https://$NOME:$PORTA"
elif command -v tailscale > /dev/null; then
  echo "Não consegui o nome deste servidor no Tailscale. Ele está conectado? Confira com: tailscale status"
else
  echo "Tailscale não instalado neste servidor: o celular e o bot vão precisar de outro caminho até a porta $PORTA."
fi
URL="$( (sed -n 's/^OBD_API_PUBLIC_URL=//p' "$SEGREDO" 2> /dev/null || true) | tail -n 1)"

passo "Stack do Docker Compose"
if [ ! "$STACK" -ef "$AQUI" ]; then
  ln -sfn "$AQUI/docker-compose.yml" "$STACK/docker-compose.yml"
fi
{
  echo "# Escrito pelo deploy/docker/instalar.sh: pastas, porta, fuso e usuário da OBD Livre API."
  echo "OBD_LIVRE_CODIGO=$CODIGO"
  echo "OBD_LIVRE_DADOS=$DADOS"
  echo "OBD_LIVRE_SEGREDO=$SEGREDO"
  echo "OBD_LIVRE_PORTA=$PORTA"
  echo "OBD_LIVRE_UID=$(id -u)"
  echo "OBD_LIVRE_GID=$(id -g)"
  if [ -n "$FUSO" ]; then echo "OBD_LIVRE_TZ=$FUSO"; fi
  # Linhas acrescentadas à mão continuam.
  grep -vE '^(# Escrito pelo deploy/docker/instalar\.sh|OBD_LIVRE_(CODIGO|DADOS|SEGREDO|PORTA|UID|GID|TZ)=)' "$STACK/.env" 2> /dev/null || true
} > "$STACK/.env.novo"
mv -f "$STACK/.env.novo" "$STACK/.env"
if ! printf '%s\n' "$STACK" > "$AQUI/.stack" 2> /dev/null; then
  echo "Aviso: não consegui gravar $AQUI/.stack; para atualizar, use OBD_LIVRE_STACK=$STACK antes do atualizar.sh."
fi
echo "$STACK/docker-compose.yml → $AQUI/docker-compose.yml"

passo "Subindo o container"
docker compose -f "$STACK/docker-compose.yml" up -d --force-recreate

passo "Testando"
ok=""
for _ in $(seq 1 30); do
  if curl -fsS -m 2 "http://127.0.0.1:$PORTA/api/v1/health" > /dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 1
done
if [ -z "$ok" ]; then
  docker logs --tail 40 "$CONTAINER" >&2 || true
  falha "a API não respondeu em 127.0.0.1:$PORTA. Veja os logs acima."
fi
echo "A API responde em http://127.0.0.1:$PORTA/api/v1 (só dentro deste servidor)."

passo "HTTPS pelo Tailscale Serve"
FALTA_SERVE=""
if [ -z "$NOME" ]; then
  echo "Pulei: sem o nome do servidor no Tailscale."
elif serve_configurado; then
  echo "Já configurado."
elif timeout 20 tailscale serve --bg --yes --https="$PORTA" "http://127.0.0.1:$PORTA" > /dev/null 2>&1 && serve_configurado; then
  echo "Configurado."
else
  FALTA_SERVE=1
  echo "Este passo precisa da senha de administrador. Rode uma vez (fica valendo depois de reiniciar):"
  echo "  sudo tailscale serve --bg --https=$PORTA http://127.0.0.1:$PORTA"
fi

passo "Pronto"
echo "  No app (Ajustes → Integração):  ${URL:-https://<servidor>:$PORTA}"
echo "  No bot:                         ${URL:-https://<servidor>:$PORTA}/api/v1"
echo "  Token:                          cat $SEGREDO"
echo "  Fuso:                           ${FUSO:-America/Sao_Paulo}"
echo "  Logs:                           docker logs -f $CONTAINER"
echo "  Atualizar:                      bash $AQUI/atualizar.sh"
echo "  Trocar o token:                 bash $AQUI/instalar.sh --novo-token"
if [ -n "$FALTA_SERVE" ]; then
  echo
  echo "  Falta o passo do Tailscale Serve acima (sudo) para o celular e o bot chegarem."
fi
