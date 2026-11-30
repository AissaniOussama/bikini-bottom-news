#!/usr/bin/env bash
# Entfernt Bikini Bottom News vollständig aus dem Cluster.
# Gelöscht werden NUR die Namespaces bbn, bbn-monitoring und bbn-loadtest sowie
# ClusterRoles und ClusterRoleBindings, deren Name mit bbn- beginnt.
# Andere Projekte im Cluster bleiben unberührt.
set -euo pipefail

NAMESPACES=("bbn" "bbn-monitoring" "bbn-loadtest")

command -v kubectl >/dev/null 2>&1 || { echo "FEHLER: kubectl fehlt auf diesem Rechner." >&2; exit 1; }

# Clusterweite Objekte des Projekts heraussuchen (nur mit Präfix bbn-).
CLUSTER_OBJECTS="$(kubectl get clusterroles,clusterrolebindings -o name 2>/dev/null \
  | grep -E '/bbn-' || true)"

echo "Folgendes wird gelöscht:"
for ns in "${NAMESPACES[@]}"; do
  if kubectl get namespace "$ns" >/dev/null 2>&1; then
    echo "  Namespace $ns (mit allen Pods, Secrets und Volumes)"
  else
    echo "  Namespace $ns (nicht vorhanden, wird übersprungen)"
  fi
done
if [ -n "$CLUSTER_OBJECTS" ]; then
  printf '%s\n' "$CLUSTER_OBJECTS" | sed 's/^/  /'
else
  echo "  keine ClusterRoles oder ClusterRoleBindings mit Präfix bbn-"
fi

cat <<'WARNUNG'

ACHTUNG: Mit den Namespaces verschwinden auch die Volumes. Datenbank,
Sicherungen, Messwerte und alle Passwörter sind danach unwiederbringlich weg.
WARNUNG

# Sicherheitsabfrage: nur das ausgeschriebene Wort löst das Löschen aus.
printf 'Zum Bestätigen bitte "loeschen" eingeben: '
read -r antwort || antwort=""
if [ "$antwort" != "loeschen" ]; then
  echo "Abgebrochen, es wurde nichts gelöscht."
  exit 1
fi

for ns in "${NAMESPACES[@]}"; do
  kubectl delete namespace "$ns" --ignore-not-found --wait=false
done

if [ -n "$CLUSTER_OBJECTS" ]; then
  # Die Namen stammen aus der Liste oben und beginnen alle mit bbn-.
  printf '%s\n' "$CLUSTER_OBJECTS" | while IFS= read -r obj; do
    [ -n "$obj" ] && kubectl delete "$obj" --ignore-not-found
  done
fi

echo "Warte, bis die Namespaces verschwunden sind (höchstens 3 Minuten)."
for ns in "${NAMESPACES[@]}"; do
  kubectl wait --for=delete "namespace/$ns" --timeout=180s >/dev/null 2>&1 || true
done

echo "Fertig. Verbleibende Namespaces des Projekts:"
kubectl get namespaces -l part-of=bikini-bottom-news 2>/dev/null || true
