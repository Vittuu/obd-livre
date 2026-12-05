#!/usr/bin/env bash
# Atualiza a OBD Livre API no servidor: baixa a versão nova do GitHub e recria o container.
#   bash /srv/projects/active/obd-livre/deploy/docker/atualizar.sh
# Os dados e o token ficam onde estão. Instalação: deploy/docker/instalar.sh.
set -euo pipefail

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CODIGO="$(cd "$AQUI/../.." && pwd)"
STACK="${OBD_LIVRE_STACK:-/srv/stacks/apps/obd-livre}"
COMPOSE="$STACK/docker-compose.yml"
CONTAINER="obd-livre-api"

falha() {
  printf '\nERRO: %s\n' "$*" >&2
  exit 1
}

[ "$(id -u)" -ne 0 ] || falha "rode sem sudo, com o usuário que instalou."
[ -e "$COMPOSE" ] || falha "não achei $COMPOSE. Rode antes o deploy/docker/instalar.sh."
PORTA="$(sed -n 's/^OBD_LIVRE_PORTA=//p' "$STACK/.env" 2> /dev/null | tail -n 1)"
PORTA="${PORTA:-8642}"

antes="$(git -C "$CODIGO" rev-parse --short HEAD)"
git -C "$CODIGO" pull --ff-only --quiet
depois="$(git -C "$CODIGO" rev-parse --short HEAD)"
if [ "$antes" = "$depois" ]; then
  echo "O código já estava na versão mais nova ($depois)."
else
  echo "Código atualizado: $antes → $depois."
fi

docker compose -f "$COMPOSE" pull --quiet
docker compose -f "$COMPOSE" up -d --force-recreate

for _ in $(seq 1 30); do
  if resposta="$(curl -fsS -m 2 "http://127.0.0.1:$PORTA/api/v1/health" 2> /dev/null)"; then
    echo "API no ar: $resposta"
    exit 0
  fi
  sleep 1
done
docker logs --tail 40 "$CONTAINER" >&2 || true
falha "a API não voltou em 127.0.0.1:$PORTA. Veja os logs acima."
