#!/usr/bin/env bash
# Installiert oder aktualisiert Bikini Bottom News im Cluster.
# Aufruf auf wikub20v im Projektverzeichnis: ./scripts/deploy.sh
# Das Skript darf beliebig oft laufen. Vorhandene Secrets bleiben unangetastet.
#
# Optionale Umgebungsvariablen:
#   ALERT_WEBHOOK_URL   zusätzlicher externer Empfänger für Alarme (Slack, Discord)
#   ROLLOUT_TIMEOUT     Wartezeit je Rollout, Standard 300s
set -euo pipefail

NS_APP="bbn"
NS_MON="bbn-monitoring"
HOSTS=("news.bikini-bottom.test" "grafana.bikini-bottom.test" "alerts.bikini-bottom.test")
ROLLOUT_TIMEOUT="${ROLLOUT_TIMEOUT:-300s}"

# Immer vom Projektverzeichnis aus arbeiten, egal von wo das Skript gestartet wird.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

info() { printf '\n==> %s\n' "$*"; }
warn() { printf 'WARNUNG: %s\n' "$*" >&2; }
die()  { printf 'FEHLER: %s\n' "$*" >&2; exit 1; }

for tool in kubectl openssl base64 awk; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool fehlt auf diesem Rechner."
done
[ -d k8s ] || die "Verzeichnis k8s/ nicht gefunden (erwartet in $ROOT_DIR)."

# Arbeitsverzeichnis für Schlüssel und Passwörter. Nur für diesen Benutzer
# lesbar und am Ende immer gelöscht, auch bei einem Abbruch.
umask 077
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

secret_exists() { kubectl -n "$1" get secret "$2" >/dev/null 2>&1; }

# Secrets sollen dasselbe Label-Schema tragen wie alle anderen Objekte.
label_secret() {
  kubectl -n "$1" label secret "$2" --overwrite \
    "app=$3" "tier=$4" "part-of=bikini-bottom-news" >/dev/null
}

# Zufallswert in eine Datei schreiben. So taucht er weder in der Ausgabe
# noch in der Prozessliste auf.
random_hex() { openssl rand -hex "$1" | tr -d '\n' > "$2"; }

# ---------------------------------------------------------------------------
info "Namespaces anlegen"
kubectl apply -f k8s/00-namespaces.yaml

# ---------------------------------------------------------------------------
info "Secrets prüfen (vorhandene werden nie überschrieben)"

if secret_exists "$NS_APP" db-credentials; then
  echo "db-credentials vorhanden, bleibt unverändert."
else
  random_hex 24 "$WORK_DIR/db-password"
  printf 'bbn' > "$WORK_DIR/db-name"
  printf 'bbn' > "$WORK_DIR/db-user"
  # Verbindungsadresse für den Exporter. Das Passwort besteht nur aus
  # Hex-Zeichen und braucht deshalb keine Sonderbehandlung in der URL.
  printf 'postgresql://bbn:%s@db-svc.bbn.svc:5432/bbn?sslmode=disable' \
    "$(cat "$WORK_DIR/db-password")" > "$WORK_DIR/db-dsn"
  kubectl -n "$NS_APP" create secret generic db-credentials \
    --from-file=POSTGRES_DB="$WORK_DIR/db-name" \
    --from-file=POSTGRES_USER="$WORK_DIR/db-user" \
    --from-file=POSTGRES_PASSWORD="$WORK_DIR/db-password" \
    --from-file=DATA_SOURCE_NAME="$WORK_DIR/db-dsn"
  label_secret "$NS_APP" db-credentials db database
  # Das Passwort gilt nur für eine NEUE Datenbank. Existiert schon ein Volume
  # mit altem Passwort, passt das neue Secret nicht dazu.
  if kubectl -n "$NS_APP" get pvc db-data-db-0 >/dev/null 2>&1; then
    warn "Es gibt bereits ein Datenbank-Volume (db-data-db-0), aber das Secret wurde neu erzeugt."
    warn "Das alte Passwort im Volume passt nicht mehr. Entweder das Volume löschen oder das Passwort in der Datenbank anpassen."
  fi
fi

if secret_exists "$NS_APP" api-keys; then
  echo "api-keys vorhanden, bleibt unverändert."
else
  random_hex 24 "$WORK_DIR/api-key"
  kubectl -n "$NS_APP" create secret generic api-keys \
    --from-file=API_KEY="$WORK_DIR/api-key"
  label_secret "$NS_APP" api-keys api backend
fi

if secret_exists "$NS_MON" grafana-admin; then
  echo "grafana-admin vorhanden, bleibt unverändert."
else
  random_hex 16 "$WORK_DIR/grafana-password"
  printf 'admin' > "$WORK_DIR/grafana-user"
  kubectl -n "$NS_MON" create secret generic grafana-admin \
    --from-file=GF_SECURITY_ADMIN_USER="$WORK_DIR/grafana-user" \
    --from-file=GF_SECURITY_ADMIN_PASSWORD="$WORK_DIR/grafana-password"
  label_secret "$NS_MON" grafana-admin grafana monitoring
fi

# ---------------------------------------------------------------------------
# TLS: ein selbstsigniertes Zertifikat für alle drei Hostnamen. Beide Namespaces
# bekommen dasselbe Zertifikat. Existiert es schon in einem der beiden,
# wird es von dort übernommen statt neu erzeugt.
info "TLS-Zertifikat prüfen"

TLS_CRT="$WORK_DIR/tls.crt"
TLS_KEY="$WORK_DIR/tls.key"

load_tls_from() {
  kubectl -n "$1" get secret bbn-tls -o jsonpath='{.data.tls\.crt}' | base64 -d > "$TLS_CRT"
  kubectl -n "$1" get secret bbn-tls -o jsonpath='{.data.tls\.key}' | base64 -d > "$TLS_KEY"
}

if secret_exists "$NS_APP" bbn-tls && secret_exists "$NS_MON" bbn-tls; then
  echo "bbn-tls in beiden Namespaces vorhanden, bleibt unverändert."
else
  if secret_exists "$NS_APP" bbn-tls; then
    load_tls_from "$NS_APP"
  elif secret_exists "$NS_MON" bbn-tls; then
    load_tls_from "$NS_MON"
  else
    san=""
    for h in "${HOSTS[@]}"; do san="${san:+$san,}DNS:$h"; done
    openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 365 \
      -keyout "$TLS_KEY" -out "$TLS_CRT" \
      -subj "/CN=${HOSTS[0]}/O=Bikini Bottom News" \
      -addext "subjectAltName=$san" >/dev/null 2>&1 \
      || die "Zertifikat konnte nicht erzeugt werden (openssl req)."
    echo "Neues selbstsigniertes Zertifikat erzeugt (365 Tage gültig)."
  fi
  for ns in "$NS_APP" "$NS_MON"; do
    if ! secret_exists "$ns" bbn-tls; then
      kubectl -n "$ns" create secret tls bbn-tls --cert="$TLS_CRT" --key="$TLS_KEY"
      label_secret "$ns" bbn-tls bbn-ingress frontend
    fi
  done
fi

# ---------------------------------------------------------------------------
# Alertmanager: Die Konfiguration entsteht aus der Vorlage. Die Zeile, die nur
# aus dem Platzhalter __EXTRA_RECEIVER__ besteht, wird entweder zu einer
# Leerzeile oder zu einem zweiten Kanal für den Empfänger alert-inbox.
# Die Vorlage erlaubt an dieser Stelle nur Discord oder Slack.
info "Alertmanager-Konfiguration prüfen"

AM_TMPL="scripts/alertmanager.yml.tmpl"
AM_OUT="$WORK_DIR/alertmanager.yml"

render_alertmanager() {
  [ -f "$AM_TMPL" ] || die "Vorlage $AM_TMPL fehlt."
  local url="${ALERT_WEBHOOK_URL:-}" kind=""
  case "$url" in
    "") kind="none" ;;
    *"'"*|*" "*) die "ALERT_WEBHOOK_URL enthält unerlaubte Zeichen (Leerzeichen oder Hochkomma)." ;;
    https://discord.com/api/webhooks/*|https://discordapp.com/api/webhooks/*) kind="discord" ;;
    https://hooks.slack.com/*) kind="slack" ;;
    *) die "ALERT_WEBHOOK_URL muss ein Webhook von Discord oder Slack sein." ;;
  esac
  # Die URL kommt über die Umgebung zu awk, damit Sonderzeichen wie & oder /
  # nicht als Teil eines Suchmusters gedeutet werden.
  EXTRA_URL="$url" EXTRA_KIND="$kind" awk '
    $0 == "__EXTRA_RECEIVER__" {
      url = ENVIRON["EXTRA_URL"]
      kind = ENVIRON["EXTRA_KIND"]
      if (kind == "discord") {
        print "    discord_configs:"
        printf "      - webhook_url: \047%s\047\n", url
        print "        send_resolved: true"
      } else if (kind == "slack") {
        print "    slack_configs:"
        printf "      - api_url: \047%s\047\n", url
        print "        send_resolved: true"
      } else {
        print ""
      }
      next
    }
    { print }
  ' "$AM_TMPL" > "$AM_OUT"
  # Bleibt der Platzhalter stehen, passt die Vorlage nicht mehr zum Skript.
  if grep -q '__EXTRA_RECEIVER__' "$AM_OUT"; then
    die "Platzhalter in $AM_TMPL wurde nicht ersetzt (Zeile muss allein und ohne Einrückung stehen)."
  fi
}

apply_alertmanager_secret() {
  render_alertmanager
  kubectl -n "$NS_MON" create secret generic alertmanager-config \
    --from-file=alertmanager.yml="$AM_OUT" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  label_secret "$NS_MON" alertmanager-config alertmanager monitoring
}

if ! secret_exists "$NS_MON" alertmanager-config; then
  apply_alertmanager_secret
  echo "alertmanager-config erzeugt."
elif [ -n "${ALERT_WEBHOOK_URL:-}" ]; then
  # Nur wenn ausdrücklich eine URL übergeben wird, darf die Konfiguration
  # erneuert werden. Sie enthält keinen Zufallswert, der verloren gehen könnte.
  apply_alertmanager_secret
  echo "alertmanager-config mit externem Webhook erneuert."
  echo "Wirksam nach: kubectl -n $NS_MON rollout restart deployment/alertmanager"
else
  echo "alertmanager-config vorhanden, bleibt unverändert."
fi

# ---------------------------------------------------------------------------
info "Manifeste anwenden"
# kubectl arbeitet die Dateien in alphabetischer Reihenfolge ab,
# deshalb sind sie nummeriert.
kubectl apply -f k8s/

# ---------------------------------------------------------------------------
info "Auf Rollouts warten (je bis zu $ROLLOUT_TIMEOUT)"
failed=0
for ns in "$NS_APP" "$NS_MON"; do
  # Die Liste kommt aus dem Cluster, damit hier keine Namen doppelt gepflegt werden.
  for res in $(kubectl -n "$ns" get statefulsets,deployments -o name 2>/dev/null); do
    if ! kubectl -n "$ns" rollout status "$res" --timeout="$ROLLOUT_TIMEOUT"; then
      warn "$res in $ns ist nicht rechtzeitig fertig geworden."
      failed=1
    fi
  done
done

if [ "$failed" -ne 0 ]; then
  cat >&2 <<HINWEIS

Mindestens ein Rollout ist nicht fertig geworden. Zur Fehlersuche:
  kubectl -n $NS_APP get pods -o wide
  kubectl -n $NS_MON get pods -o wide
  kubectl -n $NS_APP describe pod <name>
Häufige Ursache ist ErrImageNeverPull: Die eigenen Images fehlen auf einem Node.
Dann erst scripts/build-images.sh und scripts/import-images.sh ausführen.
HINWEIS
  exit 1
fi

# ---------------------------------------------------------------------------
NODE_IP="$(kubectl get nodes -o jsonpath='{.items[0].status.addresses[?(@.type=="InternalIP")].address}' 2>/dev/null || true)"
NODE_IP="${NODE_IP:-<IP eines Cluster-Nodes>}"

cat <<AUSGABE

Fertig. Bikini Bottom News läuft.

Adressen:
  https://${HOSTS[0]}/              Zeitung
  https://${HOSTS[0]}/api/health    Zustand von API und Datenbank
  https://${HOSTS[1]}/           Grafana
  https://${HOSTS[2]}/            Eingegangene Alarme

Die Namen gibt es in keinem DNS. Auf dem eigenen Rechner in /etc/hosts eintragen:
  $NODE_IP  ${HOSTS[*]}

Das Zertifikat ist selbstsigniert, der Browser zeigt deshalb eine Warnung.

Passwörter werden hier nicht angezeigt. Bei Bedarf so auslesen:
  kubectl -n $NS_APP get secret api-keys -o jsonpath='{.data.API_KEY}' | base64 -d
  kubectl -n $NS_MON get secret grafana-admin -o jsonpath='{.data.GF_SECURITY_ADMIN_PASSWORD}' | base64 -d
  kubectl -n $NS_APP get secret db-credentials -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d
AUSGABE
