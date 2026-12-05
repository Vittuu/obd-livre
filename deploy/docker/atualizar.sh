#!/usr/bin/env bash
# Atualiza a OBD Livre API no servidor: baixa a versão nova do GitHub e recria o container.
#   bash /srv/projects/active/obd-livre/deploy/docker/atualizar.sh
# Os dados, o token e as escolhas da instalação ficam como estão. Instalação: deploy/docker/instalar.sh.
set -euo pipefail

PADRAO_STACK=/srv/stacks/apps/obd-livre
CONTAINER="obd-livre-api"

falha() {
  printf '\nERRO: %s\n' "$*" >&2
  exit 1
}

# Tudo dentro de main: o "git pull" abaixo pode trocar este arquivo enquanto ele roda.
main() {
  local aqui codigo stack compose porta antes depois resposta
  aqui="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  codigo="$(cd "$aqui/../.." && pwd)"
  [ "$(id -u)" -ne 0 ] || falha "rode sem sudo, com o usuário que instalou."

  # A stack que o instalar.sh usou: ele grava o caminho em .stack, ao lado deste script.
  stack="${OBD_LIVRE_STACK:-$(cat "$aqui/.stack" 2> /dev/null || true)}"
  stack="${stack:-$PADRAO_STACK}"
  compose="$stack/docker-compose.yml"
  [ -e "$compose" ] || falha "não achei $compose. Rode antes o deploy/docker/instalar.sh."
  porta="$( (sed -n 's/^OBD_LIVRE_PORTA=//p' "$stack/.env" 2> /dev/null || true) | tail -n 1)"
  porta="${porta:-8642}"

  antes="$(git -C "$codigo" rev-parse --short HEAD)"
  git -C "$codigo" pull --ff-only --quiet || falha "o git pull falhou (veja a mensagem acima). Nada foi mudado no container."
  depois="$(git -C "$codigo" rev-parse --short HEAD)"
  if [ "$antes" = "$depois" ]; then
    echo "O código já estava na versão mais nova ($depois)."
  else
    echo "Código atualizado: $antes → $depois."
  fi

  docker compose -f "$compose" pull --quiet
  docker compose -f "$compose" up -d --force-recreate

  for _ in $(seq 1 30); do
    if resposta="$(curl -fsS -m 2 "http://127.0.0.1:$porta/api/v1/health" 2> /dev/null)"; then
      echo "API no ar: $resposta"
      return 0
    fi
    sleep 1
  done
  docker logs --tail 40 "$CONTAINER" >&2 || true
  falha "a API não voltou em 127.0.0.1:$porta. Veja os logs acima."
}

main "$@"
