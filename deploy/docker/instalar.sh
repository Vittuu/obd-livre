#!/usr/bin/env bash
# Instala a OBD Livre API num servidor Linux com Docker. Rode no servidor, com o seu usuário (sem sudo):
#   git clone https://github.com/Vittuu/obd-livre /srv/projects/active/obd-livre
#   bash /srv/projects/active/obd-livre/deploy/docker/instalar.sh
# Pode rodar de novo quando quiser: não apaga dados e não troca o token. Guia: docs/SERVIDOR.md.
#
# Pastas (padrão no layout /srv): OBD_LIVRE_DADOS, OBD_LIVRE_SEGREDO, OBD_LIVRE_STACK e
# OBD_LIVRE_PORTA trocam os padrões abaixo; o código é o desta cópia do repositório.
set -euo pipefail

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CODIGO="$(cd "$AQUI/../.." && pwd)"
DADOS="${OBD_LIVRE_DADOS:-/srv/data/obd-livre}"
SEGREDO="${OBD_LIVRE_SEGREDO:-/srv/secrets/obd-livre.env}"
STACK="${OBD_LIVRE_STACK:-/srv/stacks/apps/obd-livre}"
PORTA="${OBD_LIVRE_PORTA:-8642}"
IMAGEM="node:24-slim" # a mesma do docker-compose.yml
CONTAINER="obd-livre-api"

passo() { printf '\n== %s\n' "$*"; }
falha() {
  printf '\nERRO: %s\n' "$*" >&2
  exit 1
}

# Node.js da imagem, sem rede, com o código e os dados só para leitura.
node_da_imagem() {
  docker run --rm -i --network none --user "$(id -u):$(id -g)" \
    -v "$CODIGO:/app:ro" -v "$DADOS:/data:ro" -w /app "$IMAGEM" node "$@"
}

# O Tailscale Serve já leva https://<servidor>:PORTA para http://127.0.0.1:PORTA?
serve_configurado() {
  tailscale serve status --json 2>/dev/null | node_da_imagem -e '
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

# Grava NOME=valor no arquivo do token, trocando a linha se ela já existir.
grava_variavel() {
  local nome="$1" valor="$2" temp
  temp="$(mktemp "$SEGREDO.XXXXXX")"
  { grep -v "^$nome=" "$SEGREDO" 2>/dev/null || true; printf '%s=%s\n' "$nome" "$valor"; } > "$temp"
  chmod 600 "$temp"
  mv "$temp" "$SEGREDO"
}

passo "Conferindo o servidor"
[ "$(id -u)" -ne 0 ] || falha "rode sem sudo, com o seu usuário: ele fica dono dos dados, e o container roda com ele."
command -v docker > /dev/null || falha "o Docker não está instalado."
docker compose version > /dev/null 2>&1 || falha "falta o Docker Compose (o plugin \"docker compose\")."
docker info > /dev/null 2>&1 || falha "sem acesso ao Docker. Ponha o seu usuário no grupo docker (sudo usermod -aG docker \$USER) e entre de novo."
command -v curl > /dev/null || falha "falta o curl (sudo apt install curl)."
[ -f "$CODIGO/server/server.js" ] || falha "não achei o OBD Livre em $CODIGO."
[[ "$PORTA" =~ ^[0-9]{1,5}$ ]] || falha "OBD_LIVRE_PORTA inválida: $PORTA"
for pasta in "$(dirname "$DADOS")" "$(dirname "$SEGREDO")" "$(dirname "$STACK")"; do
  [ -d "$pasta" ] || falha "a pasta $pasta não existe. Crie-a ou escolha outras com OBD_LIVRE_DADOS, OBD_LIVRE_SEGREDO e OBD_LIVRE_STACK (veja docs/SERVIDOR.md)."
done
echo "Código: $CODIGO"

passo "Pastas"
mkdir -p "$DADOS" "$STACK"
[ -w "$DADOS" ] || falha "sem permissão para gravar em $DADOS."
echo "Dados:  $DADOS"
echo "Stack:  $STACK"

passo "Imagem do Node.js ($IMAGEM)"
docker image inspect "$IMAGEM" > /dev/null 2>&1 || docker pull "$IMAGEM"
echo "Ok."

passo "Token de acesso"
if [ -f "$SEGREDO" ] && grep -q '^OBD_API_TOKEN=.' "$SEGREDO"; then
  echo "Mantido o que já está em $SEGREDO."
else
  # O token de uma instalação anterior (config.json nos dados) continua valendo; senão, um novo.
  token="$(node_da_imagem --input-type=module -e '
    import fs from "node:fs";
    import { checkToken, newToken } from "./server/server.js";
    let token = "";
    try {
      token = String(JSON.parse(fs.readFileSync("/data/config.json", "utf8")).token ?? "").trim();
    } catch {}
    console.log(checkToken(token) === null ? token : newToken());
  ' < /dev/null)"
  [ -n "$token" ] || falha "não consegui criar o token."
  grava_variavel OBD_API_TOKEN "$token"
  unset token
  echo "Guardado em $SEGREDO (só o seu usuário lê)."
fi

passo "Endereço pelo Tailscale"
NOME=""
if command -v tailscale > /dev/null; then
  NOME="$(tailscale status --json 2>/dev/null | node_da_imagem -e '
    let texto = "";
    process.stdin.on("data", (parte) => (texto += parte)).on("end", () => {
      try { console.log(JSON.parse(texto).Self.DNSName.replace(/\.$/, "")); } catch {}
    });' || true)"
fi
URL=""
if [ -n "$NOME" ]; then
  URL="https://$NOME:$PORTA"
  grava_variavel OBD_API_PUBLIC_URL "$URL"
  echo "$URL"
else
  echo "Tailscale não encontrado neste servidor: o celular e o bot vão precisar de outro caminho até a porta $PORTA."
fi

passo "Stack do Docker Compose"
if [ ! "$STACK" -ef "$AQUI" ]; then
  ln -sfn "$AQUI/docker-compose.yml" "$STACK/docker-compose.yml"
fi
cat > "$STACK/.env" << EOF
# Escrito pelo deploy/docker/instalar.sh: pastas e usuário da OBD Livre API neste servidor.
OBD_LIVRE_CODIGO=$CODIGO
OBD_LIVRE_DADOS=$DADOS
OBD_LIVRE_SEGREDO=$SEGREDO
OBD_LIVRE_PORTA=$PORTA
OBD_LIVRE_UID=$(id -u)
OBD_LIVRE_GID=$(id -g)
EOF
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
  echo "Pulei: sem Tailscale."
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
echo "  Logs:                           docker logs -f $CONTAINER"
echo "  Atualizar:                      bash $AQUI/atualizar.sh"
if [ -n "$FALTA_SERVE" ]; then
  echo
  echo "  Falta o passo do Tailscale Serve acima (sudo) para o celular e o bot chegarem."
fi
