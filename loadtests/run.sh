#!/usr/bin/env bash
# Startet einen Lasttest als Kubernetes-Job und sammelt das Ergebnis ein.
#
# Benutzung (auf wikub20v im Projektverzeichnis):
#   loadtests/run.sh <szenario>
#   loadtests/run.sh --list
#
# Ablauf: Namespace bbn-loadtest anlegen, ConfigMap loadtest-scripts aus den
# Dateien unter loadtests/k6 und loadtests/loadgen erzeugen, Job aus der Vorlage
# unter loadtests/k8s starten, auf das Ende warten, Log und JSON-Auswertung nach
# loadtests/results/<szenario>-<zeit>.log und .json schreiben, Job löschen.
# Rückgabewert 0 = bestanden, 1 = nicht bestanden oder Job gescheitert,
# 2 = falscher Aufruf.
#
# Szenarien (nach bewertungskriterien.md):
#   web_10_0s  web_100_1s  web_1000_5s  web_1000_1s  web_rate_1000rpm_10m
#   data_10_0s  data_100_1s  data_1000_5s
#   data5mb_10_0s  data5mb_100_1s  data5mb_1000_5s_allow429  data5mb_1000_5s_strict
#   report_10_parallel  report_sustained
#
# Die beiden Szenarien data5mb_1000_5s_* unterscheiden sich im Test nur darin,
# welche Antworten zählen (201 und 429 oder nur 201). Ob die API überhaupt mit
# 429 abweist, bestimmt ihre Einstellung MAX_PARALLEL_UPLOADS in der ConfigMap
# api-config.
#
# Optionale Umgebungsvariablen:
#   ENGINE           k6 oder loadgen. Standard: loadgen für 5 MB ab 1000 Anfragen,
#                    sonst k6. loadgen kann alle Szenarien außer web_rate_* und report_*.
#   BASE_URL         Standard https://news.bikini-bottom.test
#   TARGET_IP        Standard: ClusterIP des Service traefik im Namespace kube-system
#   REQUEST_TIMEOUT  Timeout je Anfrage in Sekunden (Standard 120, bei 5 MB 300)
#   BODY_BYTES       Größe des Körpers bei data5mb_* (Standard 5242880)
#   RATE, DURATION   nur report_sustained: Berichte je Sekunde (3) und Dauer (3m)
#   KEEP_JOB=1       Job nach dem Lauf nicht löschen (zur Fehlersuche)
#   START_TIMEOUT    Sekunden, die der Pod zum Starten bekommt (Standard 180)
#   KUBECONFIG       Standard ~/.kube/config
#
# Beispiel für alle Webseiten-Tests nacheinander:
#   for s in web_10_0s web_100_1s web_1000_5s web_1000_1s; do loadtests/run.sh "$s"; done

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"

NAMESPACE="bbn-loadtest"
APP_NAMESPACE="bbn"
CONFIGMAP="loadtest-scripts"
KEY_SECRET="loadtest-api-key"
RESULT_DIR="$SCRIPT_DIR/results"
JSON_BEGIN="-----BBN-SUMMARY-JSON-BEGIN-----"
JSON_END="-----BBN-SUMMARY-JSON-END-----"

ALL_SCENARIOS="web_10_0s web_100_1s web_1000_5s web_1000_1s web_rate_1000rpm_10m
data_10_0s data_100_1s data_1000_5s
data5mb_10_0s data5mb_100_1s data5mb_1000_5s_allow429 data5mb_1000_5s_strict
report_10_parallel report_sustained"

info() { printf '[run.sh] %s\n' "$*"; }
fail() { printf '[run.sh] FEHLER: %s\n' "$1" >&2; exit "${2:-1}"; }

usage() {
  sed -n '2,/^$/p' "$0" | sed -e 's/^# \{0,1\}//' -e '/^set -euo/d'
}

# Wandelt 90, 90s, 3m oder 1h in ganze Sekunden um.
to_seconds() {
  local value="$1"
  case "$value" in
    *ms) fail "Zeitangabe in Millisekunden wird hier nicht unterstützt: $value" 2 ;;
    *h) echo $(( ${value%h} * 3600 )) ;;
    *m) echo $(( ${value%m} * 60 )) ;;
    *s) echo $(( ${value%s} )) ;;
    *) echo $(( value )) ;;
  esac
}

# Baut aus den Argumenten eine JSON-Liste, z. B. ["a","b c"].
json_array() {
  local out="[" sep="" item
  for item in "$@"; do
    item="${item//\\/\\\\}"
    item="${item//\"/\\\"}"
    out="${out}${sep}\"${item}\""
    sep=","
  done
  printf '%s]' "$out"
}

# Maskiert einen Wert für die rechte Seite von sed (Trennzeichen |).
sed_escape() {
  printf '%s' "$1" | sed -e 's/[\\&|]/\\&/g'
}

# ---------------------------------------------------------------------------
# Aufruf prüfen und Szenario zerlegen
# ---------------------------------------------------------------------------

if [ "$#" -ne 1 ]; then
  usage >&2
  exit 2
fi
case "$1" in
  -h|--help) usage; exit 0 ;;
  --list) printf '%s\n' $ALL_SCENARIOS; exit 0 ;;
esac

SCENARIO="$1"
GROUP=""       # web, data, data5mb, report
KIND="burst"   # burst = N parallele Anfragen, rate = konstante Ankunftsrate
N=0
RAMPUP=0
RUN_S=0        # geplante Dauer bei konstanter Ankunftsrate
ALLOW_STATUS=""

if [[ "$SCENARIO" =~ ^(web|data|data5mb)_([0-9]+)_([0-9]+)s(_allow429|_strict)?$ ]]; then
  GROUP="${BASH_REMATCH[1]}"
  N="${BASH_REMATCH[2]}"
  RAMPUP="${BASH_REMATCH[3]}"
  SUFFIX="${BASH_REMATCH[4]:-}"
elif [ "$SCENARIO" = "web_rate_1000rpm_10m" ]; then
  GROUP="web"; KIND="rate"; RUN_S=600
elif [ "$SCENARIO" = "report_10_parallel" ]; then
  GROUP="report"; N=10; RAMPUP=0
elif [ "$SCENARIO" = "report_sustained" ]; then
  GROUP="report"; KIND="rate"; RUN_S="$(to_seconds "${DURATION:-3m}")"
fi

# Nur die festgelegten Szenarien zulassen, auch wenn das Muster mehr erlaubt.
KNOWN=0
for s in $ALL_SCENARIOS; do
  if [ "$s" = "$SCENARIO" ]; then KNOWN=1; fi
done
if [ "$KNOWN" -ne 1 ] || [ -z "$GROUP" ]; then
  printf 'Unbekanntes Szenario: %s\nErlaubt:\n' "$SCENARIO" >&2
  printf '  %s\n' $ALL_SCENARIOS >&2
  exit 2
fi

case "$GROUP" in
  web) SCRIPT="web.js"; ALLOW_STATUS="200"; TIMEOUT_DEFAULT=120 ;;
  data) SCRIPT="data.js"; ALLOW_STATUS="201"; TIMEOUT_DEFAULT=120 ;;
  data5mb)
    SCRIPT="data5mb.js"; TIMEOUT_DEFAULT=300
    if [ "${SUFFIX:-}" = "_allow429" ]; then ALLOW_STATUS="201,429"; else ALLOW_STATUS="201"; fi
    ;;
  report) SCRIPT="report.js"; ALLOW_STATUS="200"; TIMEOUT_DEFAULT=120 ;;
esac

TIMEOUT_S="$(to_seconds "${REQUEST_TIMEOUT:-$TIMEOUT_DEFAULT}")"
BODY_BYTES_VALUE="${BODY_BYTES:-}"

# Werkzeug wählen.
if [ -n "${ENGINE:-}" ]; then
  ENGINE_VALUE="$ENGINE"
elif [ "$GROUP" = "data5mb" ] && [ "$N" -ge 1000 ]; then
  ENGINE_VALUE="loadgen"
else
  ENGINE_VALUE="k6"
fi
case "$ENGINE_VALUE" in
  k6) ;;
  loadgen)
    if [ "$KIND" != "burst" ] || [ "$GROUP" = "report" ]; then
      fail "Das Szenario $SCENARIO läuft nur mit k6 (ENGINE=k6)." 2
    fi
    ;;
  *) fail "ENGINE muss k6 oder loadgen sein, bekommen: $ENGINE_VALUE" 2 ;;
esac

# Frist des Jobs: geplante Laufzeit plus Timeout der letzten Anfrage plus
# Reserve für den Start von k6 (1000 VUs anlegen dauert einige Sekunden).
if [ "$KIND" = "rate" ]; then
  DEADLINE_S=$(( RUN_S + TIMEOUT_S + 180 ))
else
  DEADLINE_S=$(( RAMPUP + TIMEOUT_S + 180 ))
fi

command -v kubectl >/dev/null 2>&1 || fail "kubectl wurde nicht gefunden."

# ---------------------------------------------------------------------------
# Ziel bestimmen
# ---------------------------------------------------------------------------

BASE_URL_VALUE="${BASE_URL:-https://news.bikini-bottom.test}"
BASE_URL_VALUE="${BASE_URL_VALUE%/}"
# Hostname ohne Schema, Port und Pfad.
TARGET_HOST="${BASE_URL_VALUE#*://}"
TARGET_HOST="${TARGET_HOST%%/*}"
TARGET_HOST="${TARGET_HOST%%:*}"

TARGET_IP_VALUE="${TARGET_IP:-}"
if [ -z "$TARGET_IP_VALUE" ]; then
  TARGET_IP_VALUE="$(kubectl -n kube-system get service traefik -o jsonpath='{.spec.clusterIP}' 2>/dev/null || true)"
  if [ -z "$TARGET_IP_VALUE" ] || [ "$TARGET_IP_VALUE" = "None" ]; then
    fail "ClusterIP von traefik.kube-system.svc nicht gefunden. Bitte TARGET_IP setzen."
  fi
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
JOB_NAME="lt-${SCENARIO//_/-}-${STAMP}"
LOG_FILE="$RESULT_DIR/${SCENARIO}-${STAMP}.log"
JSON_FILE="$RESULT_DIR/${SCENARIO}-${STAMP}.json"
mkdir -p "$RESULT_DIR"

info "Szenario $SCENARIO mit $ENGINE_VALUE, Ziel $BASE_URL_VALUE über $TARGET_IP_VALUE (Traefik)"

# ---------------------------------------------------------------------------
# Namespace, ConfigMap und (nur für den Wochenrückblick) API-Schlüssel
# ---------------------------------------------------------------------------

kubectl apply -f "$SCRIPT_DIR/k8s/00-namespace.yaml" >/dev/null

kubectl -n "$NAMESPACE" create configmap "$CONFIGMAP" \
  --from-file=web.js="$SCRIPT_DIR/k6/web.js" \
  --from-file=data.js="$SCRIPT_DIR/k6/data.js" \
  --from-file=data5mb.js="$SCRIPT_DIR/k6/data5mb.js" \
  --from-file=report.js="$SCRIPT_DIR/k6/report.js" \
  --from-file=lib-config.js="$SCRIPT_DIR/k6/lib/config.js" \
  --from-file=lib-scenarios.js="$SCRIPT_DIR/k6/lib/scenarios.js" \
  --from-file=lib-summary.js="$SCRIPT_DIR/k6/lib/summary.js" \
  --from-file=loadgen.mjs="$SCRIPT_DIR/loadgen/loadgen.mjs" \
  --from-file=leserbrief.json="$SCRIPT_DIR/loadgen/leserbrief.json" \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null
kubectl -n "$NAMESPACE" label configmap "$CONFIGMAP" --overwrite \
  app=loadtest tier=ops part-of=bikini-bottom-news >/dev/null

SECRET_CREATED=0
JOB_CREATED=0

cleanup() {
  if [ "$JOB_CREATED" -eq 1 ]; then
    if [ "${KEEP_JOB:-0}" = "1" ]; then
      info "KEEP_JOB=1: Job $JOB_NAME bleibt bestehen (kubectl -n $NAMESPACE delete job $JOB_NAME)."
    else
      kubectl -n "$NAMESPACE" delete job "$JOB_NAME" --ignore-not-found --wait=false >/dev/null 2>&1 || true
    fi
  fi
  if [ "$SECRET_CREATED" -eq 1 ] && [ "${KEEP_JOB:-0}" != "1" ]; then
    kubectl -n "$NAMESPACE" delete secret "$KEY_SECRET" --ignore-not-found >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [ "$GROUP" = "report" ]; then
  # Der Schlüssel wandert direkt von Secret zu Secret. Er erscheint weder in
  # einer Datei noch in der Prozessliste noch in der Ausgabe.
  kubectl -n "$NAMESPACE" delete secret "$KEY_SECRET" --ignore-not-found >/dev/null
  SECRET_CREATED=1
  if ! kubectl -n "$APP_NAMESPACE" get secret api-keys -o jsonpath='{.data.API_KEY}' \
      | base64 -d \
      | kubectl -n "$NAMESPACE" create secret generic "$KEY_SECRET" --from-file=API_KEY=/dev/stdin >/dev/null; then
    fail "API-Schlüssel konnte nicht aus dem Secret api-keys im Namespace $APP_NAMESPACE gelesen werden."
  fi
  kubectl -n "$NAMESPACE" label secret "$KEY_SECRET" --overwrite \
    app=loadtest tier=ops part-of=bikini-bottom-news >/dev/null
fi

# ---------------------------------------------------------------------------
# Job aus der Vorlage erzeugen
# ---------------------------------------------------------------------------

if [ "$ENGINE_VALUE" = "k6" ]; then
  RATE_VALUE=""
  DURATION_VALUE=""
  if [ "$SCENARIO" = "report_sustained" ]; then
    RATE_VALUE="${RATE:-}"
    DURATION_VALUE="${DURATION:-}"
  fi
  sed \
    -e "s|__JOB_NAME__|$(sed_escape "$JOB_NAME")|g" \
    -e "s|__SCENARIO__|$(sed_escape "$SCENARIO")|g" \
    -e "s|__SCRIPT__|$(sed_escape "$SCRIPT")|g" \
    -e "s|__BASE_URL__|$(sed_escape "$BASE_URL_VALUE")|g" \
    -e "s|__TARGET_IP__|$(sed_escape "$TARGET_IP_VALUE")|g" \
    -e "s|__TIMEOUT__|$(sed_escape "${TIMEOUT_S}s")|g" \
    -e "s|__RATE__|$(sed_escape "$RATE_VALUE")|g" \
    -e "s|__DURATION__|$(sed_escape "$DURATION_VALUE")|g" \
    -e "s|__BODY_BYTES__|$(sed_escape "$BODY_BYTES_VALUE")|g" \
    -e "s|__DEADLINE_S__|$DEADLINE_S|g" \
    "$SCRIPT_DIR/k8s/k6-job.yaml.tmpl" | kubectl apply -f - >/dev/null
else
  LG_ARGS=(/scripts/loadgen.mjs --name "$SCENARIO" --n "$N" --rampup-s "$RAMPUP"
    --timeout-s "$TIMEOUT_S" --insecure --resolve "${TARGET_HOST}:${TARGET_IP_VALUE}"
    --allow-status "$ALLOW_STATUS" --out /results/summary.json --json-stdout)
  case "$GROUP" in
    web)
      LG_ARGS+=(--url "${BASE_URL_VALUE}/" --method GET)
      ;;
    data)
      LG_ARGS+=(--url "${BASE_URL_VALUE}/api/leserbriefe" --method POST
        --body-file /scripts/leserbrief.json --header "Content-Type: application/json")
      ;;
    data5mb)
      LG_ARGS+=(--url "${BASE_URL_VALUE}/api/media?name=lasttest.bin" --method POST
        --body-bytes "${BODY_BYTES_VALUE:-5242880}" --header "Content-Type: application/octet-stream")
      ;;
  esac
  sed \
    -e "s|__JOB_NAME__|$(sed_escape "$JOB_NAME")|g" \
    -e "s|__ARGS__|$(sed_escape "$(json_array "${LG_ARGS[@]}")")|g" \
    -e "s|__DEADLINE_S__|$DEADLINE_S|g" \
    "$SCRIPT_DIR/k8s/loadgen-job.yaml.tmpl" | kubectl apply -f - >/dev/null
fi
JOB_CREATED=1
info "Job $JOB_NAME gestartet (Frist ${DEADLINE_S} s)."

# ---------------------------------------------------------------------------
# Auf den Start des Pods warten
# ---------------------------------------------------------------------------

START_TIMEOUT_S="${START_TIMEOUT:-180}"
POD=""
PHASE=""
waited=0
while [ "$waited" -lt "$START_TIMEOUT_S" ]; do
  POD="$(kubectl -n "$NAMESPACE" get pods -l "job-name=$JOB_NAME" -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
  if [ -n "$POD" ]; then
    PHASE="$(kubectl -n "$NAMESPACE" get pod "$POD" -o jsonpath='{.status.phase}' 2>/dev/null || true)"
    case "$PHASE" in
      Running|Succeeded|Failed) break ;;
    esac
    REASON="$(kubectl -n "$NAMESPACE" get pod "$POD" -o jsonpath='{.status.containerStatuses[0].state.waiting.reason}' 2>/dev/null || true)"
    case "$REASON" in
      ErrImagePull|ImagePullBackOff|ErrImageNeverPull|InvalidImageName|CreateContainerConfigError)
        kubectl -n "$NAMESPACE" describe pod "$POD" | tail -n 15 >&2 || true
        fail "Der Pod startet nicht ($REASON). Fehlt das Image auf dem Worker? Siehe scripts/import-images.sh."
        ;;
    esac
  fi
  sleep 2
  waited=$(( waited + 2 ))
done
case "$PHASE" in
  Running|Succeeded|Failed) ;;
  *)
    if [ -n "$POD" ]; then kubectl -n "$NAMESPACE" describe pod "$POD" | tail -n 15 >&2 || true; fi
    fail "Der Pod des Jobs ist nach ${START_TIMEOUT_S} s nicht gestartet (Phase: ${PHASE:-keine})."
    ;;
esac

# ---------------------------------------------------------------------------
# Ausgabe mitlesen und auf das Ende warten
# ---------------------------------------------------------------------------

info "Pod $POD läuft, Ausgabe folgt."
# Mitlesen ist nur Komfort. Bricht die Verbindung ab, zählt trotzdem der
# Zustand des Jobs, und das vollständige Log wird danach noch einmal geholt.
kubectl -n "$NAMESPACE" logs -f "$POD" 2>/dev/null \
  | sed -e "/^${JSON_BEGIN}\$/,/^${JSON_END}\$/d" || true

RESULT=""
waited=0
while [ "$waited" -lt $(( DEADLINE_S + 60 )) ]; do
  CONDITIONS="$(kubectl -n "$NAMESPACE" get job "$JOB_NAME" -o jsonpath='{range .status.conditions[?(@.status=="True")]}{.type}{" "}{end}' 2>/dev/null || true)"
  case " $CONDITIONS " in
    *" Complete "*) RESULT="Complete"; break ;;
    *" Failed "*) RESULT="Failed"; break ;;
  esac
  sleep 2
  waited=$(( waited + 2 ))
done

# ---------------------------------------------------------------------------
# Ergebnis sichern
# ---------------------------------------------------------------------------

if ! kubectl -n "$NAMESPACE" logs "$POD" > "$LOG_FILE" 2>&1; then
  info "Warnung: Das Log des Pods konnte nicht vollständig gelesen werden."
fi
# JSON-Auswertung zwischen den beiden Markierungszeilen ausschneiden.
awk -v b="$JSON_BEGIN" -v e="$JSON_END" '
  $0 == b { inside = 1; next }
  $0 == e { inside = 0; next }
  inside { print }
' "$LOG_FILE" > "$JSON_FILE"

if [ ! -s "$JSON_FILE" ]; then
  rm -f "$JSON_FILE"
  info "Warnung: Keine JSON-Auswertung im Log gefunden (Abbruch vor dem Ende des Tests?)."
else
  info "Auswertung: $JSON_FILE"
fi
info "Log:        $LOG_FILE"
grep -E '^ERGEBNIS ' "$LOG_FILE" || true

case "$RESULT" in
  Complete)
    info "Job erfolgreich beendet: $SCENARIO BESTANDEN."
    exit 0
    ;;
  Failed)
    info "Job gescheitert: $SCENARIO NICHT BESTANDEN (Thresholds verletzt, Fehler oder Frist überschritten)."
    exit 1
    ;;
  *)
    info "Der Job hat innerhalb der Frist keinen Endzustand erreicht."
    exit 1
    ;;
esac
