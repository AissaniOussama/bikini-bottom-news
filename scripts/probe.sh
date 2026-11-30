#!/usr/bin/env bash
# Dauermessung für Ausfall- und Update-Tests.
# Ruft eine Adresse in kurzen Abständen auf und zählt die Statuscodes.
# Läuft auf wikub20v, Ziel ist Traefik über eine Node-IP.
#
#   scripts/probe.sh <sekunden> <pfad> [abstand-in-sekunden] [methode] [daten]
#   scripts/probe.sh 60 /                # Startseite, 60 s lang
#   scripts/probe.sh 90 /api/articles 0.1
# Ausgabe: je Sekunde eine Zeile bei Statuswechsel, am Ende die Zählung.
set -uo pipefail
DAUER="${1:?Dauer in Sekunden fehlt}"; PFAD="${2:?Pfad fehlt}"; ABSTAND="${3:-0.2}"; METHODE="${4:-GET}"; DATEN="${5:-}"
IP="${TARGET_IP:-10.4.66.201}"; HOST="${TARGET_HOST:-news.bikini-bottom.test}"
ENDE=$(( $(date +%s) + DAUER )); declare -A ZAEHLER; LETZTER=""; N=0
ARGS=(-sk -m 10 --noproxy '*' --resolve "$HOST:443:$IP" -o /dev/null -w '%{http_code}' -X "$METHODE")
[ -n "$DATEN" ] && ARGS+=(-H 'Content-Type: application/json' -d "$DATEN")
while [ "$(date +%s)" -lt "$ENDE" ]; do
  CODE="$(curl "${ARGS[@]}" "https://$HOST$PFAD" 2>/dev/null)"; [ -z "$CODE" ] && CODE="000"
  ZAEHLER[$CODE]=$(( ${ZAEHLER[$CODE]:-0} + 1 )); N=$((N+1))
  if [ "$CODE" != "$LETZTER" ]; then echo "$(date +%H:%M:%S) Status $CODE"; LETZTER="$CODE"; fi
  sleep "$ABSTAND"
done
printf 'ERGEBNIS %s %s: %d Anfragen in %d s,' "$METHODE" "$PFAD" "$N" "$DAUER"
for CODE in $(printf '%s\n' "${!ZAEHLER[@]}" | sort); do printf ' %s=%d' "$CODE" "${ZAEHLER[$CODE]}"; done; echo
