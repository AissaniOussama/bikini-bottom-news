#!/usr/bin/env bash
# Verteilt die selbst gebauten Images auf alle Nodes des Clusters.
#
# Hintergrund: Der Cluster hat keine Registry. Die Images liegen nach dem Bauen
# nur im Docker von wikub20v. k3s nutzt aber containerd und sieht sie dort nicht.
# Deshalb wird jedes Image mit "docker save" exportiert und auf jedem Node mit
# "k3s ctr images import" eingespielt. In den Manifesten steht imagePullPolicy: Never.
#
# Aufruf auf wikub20v im Projektverzeichnis:
#   ./scripts/import-images.sh            # Tag 1.0
#   ./scripts/import-images.sh 1.1        # anderer Tag
#   IMAGES="bbn-api" ./scripts/import-images.sh 1.1   # nur ein Image
set -euo pipefail

TAG="${1:-1.0}"
IMAGES="${IMAGES:-bbn-api bbn-frontend bbn-alert-inbox}"
NODES="${NODES:-wikub20v wikub21v wikub22v wikub23v}"
LOCAL_NODE="$(hostname -s)"

for image in $IMAGES; do
  ref="${image}:${TAG}"
  if ! docker image inspect "$ref" >/dev/null 2>&1; then
    echo "FEHLER: Image $ref existiert lokal nicht. Erst ./scripts/build-images.sh $TAG ausführen." >&2
    exit 1
  fi
  for node in $NODES; do
    printf '%-24s -> %-10s ' "$ref" "$node"
    if [ "$node" = "$LOCAL_NODE" ]; then
      docker save "$ref" | sudo k3s ctr images import - >/dev/null
    else
      docker save "$ref" | ssh -o BatchMode=yes "$node" 'sudo k3s ctr images import - >/dev/null'
    fi
    echo "importiert"
  done
done

echo
echo "Kontrolle (Image-ID muss auf allen Nodes gleich sein):"
for node in $NODES; do
  for image in $IMAGES; do
    if [ "$node" = "$LOCAL_NODE" ]; then
      line="$(sudo k3s crictl images 2>/dev/null | grep "library/${image} " | grep " ${TAG} " || true)"
    else
      line="$(ssh -n -o BatchMode=yes "$node" "sudo k3s crictl images 2>/dev/null | grep 'library/${image} ' | grep ' ${TAG} '" || true)"
    fi
    printf '%-10s %s\n' "$node" "${line:-FEHLT: ${image}:${TAG}}"
  done
done
