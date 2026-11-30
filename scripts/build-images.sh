#!/usr/bin/env bash
# Baut die drei eigenen Images auf wikub20v.
# Aufruf: ./scripts/build-images.sh [tag]     Standard-Tag ist 1.0
# Danach bringt scripts/import-images.sh die Images auf die Nodes,
# denn im Cluster gibt es keine Registry.
set -euo pipefail

TAG="${1:-1.0}"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

command -v docker >/dev/null 2>&1 || { echo "FEHLER: docker fehlt auf diesem Rechner." >&2; exit 1; }

# Nur einfache Tags zulassen, damit kein Tippfehler als Image-Name endet.
case "$TAG" in
  ""|*[!A-Za-z0-9._-]*) echo "FEHLER: ungültiger Tag '$TAG'." >&2; exit 1 ;;
esac

# Image-Name und zugehöriges Quellverzeichnis.
# Im HTW-Netz kommt npm nur über den Webproxy ins Internet. Ist auf dem
# Build-Rechner https_proxy gesetzt, wird er an den Build weitergereicht.
PROXY_ARGS=()
PROXY_URL="${https_proxy:-${HTTPS_PROXY:-}}"
if [ -n "$PROXY_URL" ]; then
  PROXY_ARGS=(--build-arg "HTTP_PROXY=$PROXY_URL" --build-arg "HTTPS_PROXY=$PROXY_URL" --build-arg "http_proxy=$PROXY_URL" --build-arg "https_proxy=$PROXY_URL")
fi

IMAGES=(
  "bbn-api:api"
  "bbn-frontend:frontend"
  "bbn-alert-inbox:alert-inbox"
)

for entry in "${IMAGES[@]}"; do
  name="${entry%%:*}"
  dir="${entry#*:}"
  [ -f "$dir/Dockerfile" ] || { echo "FEHLER: $dir/Dockerfile fehlt." >&2; exit 1; }
  printf '\n==> Baue %s:%s aus %s/\n' "$name" "$TAG" "$dir"
  # APP_VERSION landet im Image, damit /api/version und die Fußzeile
  # der Seite den gebauten Stand anzeigen.
  docker build \
    --build-arg "APP_VERSION=$TAG" \
    ${PROXY_ARGS[@]+"${PROXY_ARGS[@]}"} \
    -t "$name:$TAG" \
    "$dir"
done

printf '\nFertig. Gebaute Images:\n'
for entry in "${IMAGES[@]}"; do
  docker image ls --format '  {{.Repository}}:{{.Tag}}  {{.Size}}' "${entry%%:*}:$TAG"
done

cat <<HINWEIS

Nächster Schritt: ./scripts/import-images.sh $TAG
Die Manifeste erwarten den Tag 1.0. Bei einem anderen Tag das Image im
Deployment anpassen, zum Beispiel:
  kubectl -n bbn set image deployment/api api=bbn-api:$TAG
HINWEIS
