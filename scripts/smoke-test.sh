#!/usr/bin/env bash
# Rauchtest von außen: ruft die wichtigsten Adressen über Traefik per HTTPS auf.
# Braucht keinen Eintrag in /etc/hosts, die Namen werden per --resolve auf eine
# Node-IP abgebildet.
#
#   ./scripts/smoke-test.sh              # Node-IP 10.4.66.201
#   ./scripts/smoke-test.sh 10.4.66.203  # anderer Node
set -uo pipefail
IP="${1:-10.4.66.201}"
B=https://news.bikini-bottom.test
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
R=(--resolve "news.bikini-bottom.test:443:$IP" --resolve "grafana.bikini-bottom.test:443:$IP" --resolve "alerts.bikini-bottom.test:443:$IP" --resolve "news.bikini-bottom.test:80:$IP")
FAIL=0
# c <Beschreibung> <erwarteter Status> <curl-Argumente...>
c() {
  local name="$1" want="$2"; shift 2
  local got
  got="$(curl -sk --noproxy '*' -m 60 "${R[@]}" -o "$TMP/out" -w '%{http_code} %{time_total}' "$@")"
  local code="${got%% *}" mark="ok    "
  if [ "$code" != "$want" ]; then mark="FEHLER"; FAIL=$((FAIL+1)); fi
  printf '%s %-44s %s (erwartet %s) %ss  %s\n' "$mark" "$name" "$code" "$want" "${got##* }" "$(head -c 110 "$TMP/out" | tr '\n' ' ')"
}
c "Startseite"                         200 "$B/"
c "Health-URL"                         200 "$B/api/health"
c "Artikelliste"                       200 "$B/api/articles?limit=2"
c "Ressorts"                           200 "$B/api/ressorts"
c "Suche"                              200 "$B/api/search?q=Qualle"
c "Artikel nach Ressort"               200 "$B/api/articles?ressort=Sport&limit=1"
c "Einzelartikel"                      200 "$B/api/articles/1"
c "Leserbriefe lesen"                  200 "$B/api/leserbriefe"
c "Leserbrief senden (Daten-Endpunkt)" 201 -X POST -H 'Content-Type: application/json' -d '{"name":"Testleser","betreff":"Lob an die Redaktion","text":"Die neue Seite ist gelungen, bitte mehr Berichte vom Quallenfischen."}' "$B/api/leserbriefe"
head -c 5242880 /dev/urandom > "$TMP/5mb.bin"
c "Upload 5 MB"                        201 -X POST -H 'Content-Type: application/octet-stream' --data-binary "@$TMP/5mb.bin" "$B/api/media?name=test.bin"
if command -v sha256sum >/dev/null 2>&1; then SUM="$(sha256sum "$TMP/5mb.bin" | cut -c1-64)"; else SUM="$(shasum -a 256 "$TMP/5mb.bin" | cut -c1-64)"; fi
if grep -q "$SUM" "$TMP/out"; then echo "ok     Prüfsumme des Uploads stimmt"; else echo "FEHLER Prüfsumme des Uploads stimmt nicht"; FAIL=$((FAIL+1)); fi
c "Wochenrückblick ohne Schlüssel"     401 -X POST "$B/api/reports/weekly"
c "WAF blockt Cross-Site-Scripting"    403 "$B/api/search?q=%3Cscript%3Ealert(1)%3C/script%3E"
c "WAF blockt SQL-Injection"           403 "$B/api/articles?ressort=Sport%27%20OR%201=1--"
c "HTTP wird auf HTTPS umgeleitet"     301 "http://news.bikini-bottom.test/"
c "Metriken sind von außen gesperrt"   404 "$B/metrics"
c "Unbekannte API-Adresse"             404 "$B/api/unbekannt"
c "Grafana"                            200 "https://grafana.bikini-bottom.test/api/health"
c "Alert-Inbox"                        200 "https://alerts.bikini-bottom.test/"
echo
if [ "$FAIL" -eq 0 ]; then echo "Alle Prüfungen bestanden."; else echo "$FAIL Prüfung(en) fehlgeschlagen."; exit 1; fi
