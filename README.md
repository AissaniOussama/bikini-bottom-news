# Bikini Bottom News

Belegarbeit der Gruppe 2 im Fach IT-Infrastrukturen (HTW Berlin, Prof. Witt).

Bikini Bottom News ist eine kleine Online-Zeitung. Sie läuft als Kubernetes-Anwendung auf dem k3s-Cluster der Gruppe (wikub20v bis wikub23v). Diese Datei beschreibt, wie die Anwendung gestartet und bedient wird. Messwerte und Begründungen stehen in den Dokumenten, die am Ende verlinkt sind.

* Repository: https://github.com/AissaniOussama/bikini-bottom-news
* Projektseite: https://aissanioussama.github.io/bikini-bottom-news/
* Fertige Images (zu groß für die ZIP-Datei der Abgabe): https://github.com/AissaniOussama/bikini-bottom-news/releases/tag/v1.0

![Startseite im Normalbetrieb](docs/screenshots/01-startseite.png)

## Inhalt

1. [Architektur](#architektur)
2. [Voraussetzungen](#voraussetzungen)
3. [Start](#start)
4. [Was deploy.sh automatisch erledigt](#was-deploysh-automatisch-erledigt)
5. [Adressen](#adressen)
6. [API-Endpunkte](#api-endpunkte)
7. [Passwörter aus den Secrets lesen](#passwörter-aus-den-secrets-lesen)
8. [Bedienung der Weboberfläche](#bedienung-der-weboberfläche)
9. [Monitoring und Benachrichtigungen](#monitoring-und-benachrichtigungen)
10. [Lasttests ausführen](#lasttests-ausführen)
11. [Betrieb](#betrieb)
12. [Verzeichnisstruktur](#verzeichnisstruktur)
13. [Weitere Dokumente](#weitere-dokumente)
14. [Bewertungskriterien im Überblick](#bewertungskriterien-im-überblick)
15. [Bekannte Grenzen](#bekannte-grenzen)

## Architektur

```mermaid
flowchart LR
    B["Browser"] -->|"HTTPS, Port 443"| T["Traefik (Ingress von k3s)"]
    T -->|"Pfad /"| F["frontend (Nginx, 2 Pods)"]
    T -->|"Pfad /api"| W["waf (ModSecurity, 2 Pods)"]
    W --> A["api (Node.js, 2 bis 6 Pods)"]
    A --> D[("db (PostgreSQL, StatefulSet)")]
    D --> V["Volume db-data-db-0"]
    C["CronJob db-backup"] --> D
    C --> BV["Volume db-backup"]
    P["Prometheus"] -.->|"liest Metriken"| A
    P --> AM["Alertmanager"]
    AM -->|"Webhook"| AI["alert-inbox"]
    G["Grafana"] --> P
```

Die Anwendung besteht aus diesen Teilen:

* **frontend**: statische Webseite hinter Nginx, 2 Replicas.
* **waf**: Web-Application-Firewall (OWASP ModSecurity mit Core Rule Set), 2 Replicas. Alle Aufrufe unter `/api` laufen durch die WAF.
* **api**: Backend in Node.js. Ein HorizontalPodAutoscaler hält 2 bis 6 Replicas.
* **db**: PostgreSQL 16 als StatefulSet mit einem Replica. Die Daten liegen auf dem Volume `db-data-db-0`.
* **db-backup**: CronJob für die tägliche Datenbanksicherung auf ein eigenes Volume.
* **Monitoring**: Prometheus, Alertmanager, Grafana, kube-state-metrics und der eigene Dienst alert-inbox.

Die Anwendung nutzt drei Namespaces:

| Namespace | Inhalt |
|---|---|
| `bbn` | Anwendung (frontend, waf, api, db, db-exporter, db-backup, image-keeper) |
| `bbn-monitoring` | Überwachung (Prometheus, Alertmanager, Grafana, kube-state-metrics, alert-inbox) |
| `bbn-loadtest` | Lasttest-Jobs, existiert nur während der Lasttests |

Clusterweit legt das Projekt nur zwei ClusterRoles und zwei ClusterRoleBindings an (`bbn-prometheus` und `bbn-kube-state-metrics`). Beide dürfen nur lesen. Traefik gehört zu k3s und wird nicht verändert.

## Voraussetzungen

* Zugang per ssh zu wikub20v. Das ist die Control Plane des Clusters.
* Auf wikub20v sind `docker`, `kubectl`, `openssl` und `sudo` vorhanden.
* Von wikub20v aus funktioniert ssh ohne Passwortabfrage zu wikub21v, wikub22v und wikub23v. Das Skript `import-images.sh` braucht das.
* Der Cluster hat keine Registry. Die drei eigenen Images werden deshalb auf wikub20v gebaut und auf alle vier Nodes kopiert. In den Manifesten steht `imagePullPolicy: Never`.
* Der Build lädt Basis-Images und npm-Pakete aus dem Internet. Ist auf wikub20v die Variable `https_proxy` gesetzt, reicht `build-images.sh` sie an den Build weiter.
* Der eigene Rechner muss die Node-Adressen erreichen (10.4.66.200 bis 10.4.66.203, also HTW-Netz oder VPN).

## Start

Die Schritte 2 bis 4 laufen auf wikub20v im Verzeichnis `~/bbn`.

**1. Projekt nach wikub20v kopieren**

Auf dem eigenen Rechner im Projektverzeichnis ausführen. Den Benutzernamen bei Bedarf anpassen.

```bash
ssh wiuser1@wikub20v 'mkdir -p ~/bbn'
rsync -a --exclude node_modules --exclude .git ./ wiuser1@wikub20v:~/bbn/
ssh wiuser1@wikub20v
cd ~/bbn
chmod +x scripts/*.sh loadtests/run.sh
```

Der `chmod`-Befehl ist nötig, wenn das Projekt aus einem ZIP entpackt wurde: ZIP-Archive von Windows speichern die Ausführungsrechte nicht. Alternativ lässt sich jedes Skript mit `bash` starten, zum Beispiel `bash scripts/deploy.sh`.

**2. Images bauen**

```bash
./scripts/build-images.sh 1.0
```

Das Skript baut `bbn-api:1.0`, `bbn-frontend:1.0` und `bbn-alert-inbox:1.0`. Ohne Angabe gilt der Tag 1.0. Die Manifeste erwarten genau diesen Tag.

Der Build wurde am 30.11.2026 aus der frisch entpackten Abgabe getestet, mit leerem Docker-Cache. Alle drei Images entstanden in rund 25 s.

Alternativ ohne Build: Die fertigen Images (erzeugt mit `docker save`, zusammen rund 150 MB) liegen nicht in der ZIP-Datei, weil sie die Abgabe zu groß machen würden. Sie liegen im GitHub-Release v1.0: https://github.com/AissaniOussama/bikini-bottom-news/releases/tag/v1.0. So werden sie heruntergeladen und geladen, danach geht es mit Schritt 3 weiter:

```bash
mkdir -p images
for n in bbn-api bbn-frontend bbn-alert-inbox; do
  curl -L -o "images/${n}_1.0.tar.gz" "https://github.com/AissaniOussama/bikini-bottom-news/releases/download/v1.0/${n}_1.0.tar.gz"
done
for f in images/*.tar.gz; do docker load -i "$f"; done
```

**3. Images auf alle Nodes verteilen**

```bash
./scripts/import-images.sh 1.0
```

Das Skript exportiert jedes Image mit `docker save` und spielt es auf jedem der vier Nodes in containerd ein. Am Ende zeigt es eine Kontrollliste. Dort darf keine Zeile mit `FEHLT` stehen.

**4. Anwendung installieren**

```bash
./scripts/deploy.sh
```

Das Skript wartet, bis alle Deployments und das StatefulSet bereit sind. Die Wartezeit je Rollout beträgt höchstens 300 s (Variable `ROLLOUT_TIMEOUT`). Am Ende gibt es die Adressen und die Zeile für `/etc/hosts` aus. Beim gemessenen Neuaufbau dauerten Schritt 3 und Schritt 4 zusammen rund 95 s. Danach liefen alle 16 Pods.

Kontrolle:

```bash
kubectl -n bbn get pods -o wide
kubectl -n bbn-monitoring get pods -o wide
```

**5. Namen in /etc/hosts eintragen**

Die Namen `*.bikini-bottom.test` gibt es in keinem DNS. Auf dem eigenen Rechner eintragen:

```bash
echo "10.4.66.201 news.bikini-bottom.test grafana.bikini-bottom.test alerts.bikini-bottom.test" | sudo tee -a /etc/hosts
```

Jede der vier Node-Adressen funktioniert (10.4.66.200 bis 10.4.66.203).

**6. Rauchtest**

```bash
./scripts/smoke-test.sh
```

Der Rauchtest läuft auf jedem Rechner, der die Node-Adresse erreicht und `curl` besitzt. Er ruft die Anwendung von außen über Traefik per HTTPS auf. Er braucht keinen Eintrag in `/etc/hosts`, weil er die Namen selbst auf eine Node-Adresse abbildet. Ohne Angabe nutzt er 10.4.66.201. Ein anderer Node lässt sich als Argument angeben, zum Beispiel `./scripts/smoke-test.sh 10.4.66.203`. Der Test umfasst 19 Prüfungen. Nach dem letzten Neuaufbau wurden alle 19 bestanden. Bei Erfolg endet die Ausgabe mit `Alle Prüfungen bestanden.`

Der Rauchtest läuft auch direkt auf wikub20v. Dort ist ein Webproxy gesetzt. Das Skript nutzt deshalb wie `scripts/probe.sh` die curl-Option `--noproxy` und prüft so direkt gegen den Cluster.

Stabilität über Nacht: Am 16.11.2026 um 03:26 Uhr liefen alle Pods in `bbn` und `bbn-monitoring` seit dem letzten Test ohne einen Neustart (restarts=0). Der Rauchtest bestand erneut mit 19 von 19 Prüfungen.

Der Rauchtest prüft unter anderem die Startseite, die Health-URL, das Senden eines Leserbriefs, einen Upload mit 5 MB samt Prüfsumme, die Sperrregeln der WAF und die Umleitung von HTTP auf HTTPS.

## Was deploy.sh automatisch erledigt

Es sind keine Handgriffe zur Initialisierung nötig. `deploy.sh` führt diese Schritte aus:

1. Es legt die Namespaces `bbn` und `bbn-monitoring` an.
2. Es erzeugt die Secrets mit Zufallswerten: `db-credentials`, `api-keys` und `grafana-admin`. Die Werte stehen in keiner Datei des Projekts und erscheinen nicht in der Ausgabe.
3. Es erzeugt ein selbstsigniertes TLS-Zertifikat für die drei Hostnamen (365 Tage gültig) und legt es als Secret `bbn-tls` in beiden Namespaces ab.
4. Es erzeugt die Konfiguration des Alertmanagers aus `scripts/alertmanager.yml.tmpl` und legt sie als Secret `alertmanager-config` ab.
5. Es wendet alle Manifeste mit `kubectl apply -f k8s/` an. Die Dateien sind nummeriert, damit die Reihenfolge stimmt.
6. Es wartet auf alle Rollouts und meldet Fehler mit Hinweisen zur Fehlersuche.

Die Datenbank initialisiert sich beim ersten Start selbst. Die ConfigMap `db-init` ist im Datenbank-Pod unter `/docker-entrypoint-initdb.d` eingebunden. PostgreSQL legt damit die Tabellen an und füllt sie mit 24 Artikeln und 3 Leserbriefen.

Die Start-Reihenfolge ist ebenfalls automatisch. Die API, der db-exporter und der Backup-Job warten mit einem initContainer auf die Datenbank. Grafana wartet auf Prometheus.

`deploy.sh` darf beliebig oft laufen. Vorhandene Secrets bleiben unverändert. Ein zweiter Lauf ohne vorheriges Löschen ändert nichts.

## Adressen

| Zweck | Adresse |
|---|---|
| Webseite | https://news.bikini-bottom.test/ |
| Health-Status der Anwendung | https://news.bikini-bottom.test/api/health |
| Grafana | https://grafana.bikini-bottom.test/ |
| Alert-Inbox (eingegangene Benachrichtigungen) | https://alerts.bikini-bottom.test/ |

Das Zertifikat ist selbstsigniert. Der Browser zeigt deshalb beim ersten Aufruf eine Warnung. Aufrufe über HTTP werden mit Status 301 auf HTTPS umgeleitet.

Die Health-URL antwortet im Normalbetrieb mit Status 200:

```bash
curl -k https://news.bikini-bottom.test/api/health
```

Die Antwort enthält die Felder `status`, `database`, `version` und `pod`. Bei einem Ausfall der Datenbank liefert die Adresse Status 503 mit `"status":"degraded"` und `"database":"down"`. Bei einem Ausfall des Backends antwortet die WAF mit Status 503 und `"error":"backend_unavailable"`.

## API-Endpunkte

Alle Endpunkte liegen unter `https://news.bikini-bottom.test`.

| Methode | Pfad | Zweck | Zugang |
|---|---|---|---|
| GET | `/api/health` | Zustand von API und Datenbank | offen |
| GET | `/api/version` | Version und Name des antwortenden Pods | offen |
| GET | `/api/articles` | Artikelliste, Parameter `limit`, `offset`, `ressort` | offen |
| GET | `/api/articles/<id>` | Einzelner Artikel | offen |
| GET | `/api/ressorts` | Ressorts mit Anzahl der Artikel | offen |
| GET | `/api/search?q=<begriff>` | Volltextsuche im Archiv | offen |
| GET | `/api/leserbriefe` | Zuletzt eingegangene Leserbriefe | offen |
| POST | `/api/leserbriefe` | Leserbrief senden (JSON) | offen |
| POST | `/api/media?name=<dateiname>` | Datei hochladen (beliebiger Body bis 8 MB) | offen |
| POST | `/api/reports/weekly` | Wochenrückblick erzeugen (langlaufend) | Header `X-API-Key` |
| POST | `/api/articles` | Artikel anlegen (JSON) | Header `X-API-Key` |

Der Pfad `/metrics` ist von außen nicht erreichbar (Status 404).

Die folgenden Beispiele setzen den Eintrag in `/etc/hosts` voraus. Die Option `-k` ist wegen des selbstsignierten Zertifikats nötig. Ohne diesen Eintrag, zum Beispiel auf wikub20v, helfen die Optionen, die auch `scripts/probe.sh` verwendet: `--noproxy '*' --resolve news.bikini-bottom.test:443:10.4.66.201`.

### Leserbrief senden

Das ist der Daten verarbeitende Endpunkt für normale Anfragen. Die API speichert den Brief in der Datenbank.

```bash
curl -k -X POST https://news.bikini-bottom.test/api/leserbriefe \
  -H 'Content-Type: application/json' \
  -d '{"name":"Testleser","betreff":"Lob an die Redaktion","text":"Die neue Seite ist gelungen, bitte mehr Berichte vom Quallenfischen."}'
```

Die Antwort hat Status 201 und enthält die `id` des Briefs und den Namen des Pods. Pflichtfelder sind `name` (2 bis 80 Zeichen), `betreff` (3 bis 150 Zeichen) und `text` (10 bis 5000 Zeichen). Ungültige Eingaben ergeben Status 400 mit einer Liste der Fehler.

### Datei hochladen

Dieser Endpunkt nimmt große Anfragen an, zum Beispiel 5 MB. Die API liest den Body als Datenstrom und speichert Name, Größe und Prüfsumme in der Datenbank.

```bash
head -c 5242880 /dev/urandom > /tmp/5mb.bin
curl -k -X POST "https://news.bikini-bottom.test/api/media?name=test.bin" \
  -H 'Content-Type: application/octet-stream' \
  --data-binary @/tmp/5mb.bin
```

Die Antwort hat Status 201 und enthält `id`, `name`, `size`, `sha256`, `durationMs` und `pod`. Die Obergrenze liegt bei 8 MB (`MAX_UPLOAD_BYTES` in der ConfigMap `api-config`). Größere Dateien ergeben Status 413.

### Wochenrückblick erzeugen

Dieser Endpunkt ist langlaufend. Ein Bericht dauert 2 s. Jeder Pod bearbeitet höchstens 4 Berichte gleichzeitig. Der Aufruf verlangt den API-Schlüssel aus dem Secret `api-keys`. Das Beispiel läuft auf wikub20v, weil dort `kubectl` vorhanden ist. Genau in dieser Form wurde der Aufruf nicht ausgeführt. Der Endpunkt selbst wurde mit den Lasttests `report_10_parallel` und `report_sustained` geprüft.

```bash
API_KEY=$(kubectl -n bbn get secret api-keys -o jsonpath='{.data.API_KEY}' | base64 -d)
curl -k --noproxy '*' --resolve news.bikini-bottom.test:443:10.4.66.201 \
  -X POST https://news.bikini-bottom.test/api/reports/weekly \
  -H "X-API-Key: $API_KEY"
```

Die Antwort hat Status 200 und enthält die Artikelzahlen je Ressort sowie `waitedMs`, `renderMs` und `pod`. Ohne Schlüssel antwortet die API mit Status 401.

## Passwörter aus den Secrets lesen

Passwörter stehen nur in Kubernetes-Secrets. Die Befehle laufen auf wikub20v.

```bash
# API-Schlüssel für die Redaktion
kubectl -n bbn get secret api-keys -o jsonpath='{.data.API_KEY}' | base64 -d

# Passwort für Grafana (Benutzer admin)
kubectl -n bbn-monitoring get secret grafana-admin -o jsonpath='{.data.GF_SECURITY_ADMIN_PASSWORD}' | base64 -d

# Passwort der Datenbank
kubectl -n bbn get secret db-credentials -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d
```

## Bedienung der Weboberfläche

Die Navigation im Seitenkopf führt zu fünf Bereichen:

| Bereich | Funktion |
|---|---|
| Startseite | Aktuelle Meldungen. Die Ressort-Leiste filtert nach Ressort. Ein Klick auf eine Meldung öffnet den Artikel. |
| Archivsuche | Volltextsuche über alle Artikel. Das Suchfeld im Seitenkopf führt ebenfalls dorthin. |
| Leserbriefe | Formular zum Senden eines Leserbriefs und Liste der zuletzt eingegangenen Briefe. |
| Leserfoto | Upload einer Bilddatei bis 8 MB mit Fortschrittsanzeige. |
| Redaktion | Artikel anlegen und Wochenrückblick erzeugen. Beides verlangt den API-Schlüssel. |

Im Bereich Redaktion wird zuerst der API-Schlüssel in das Feld eingetragen. Der Schlüssel bleibt nur im Browserfenster. Beim Wochenrückblick lassen sich 1 bis 10 gleichzeitige Aufträge starten. Das Ergebnis zeigt, welcher Pod welchen Auftrag bearbeitet hat.

Die Fußzeile zeigt den Systemstatus: Redaktion (Backend), Datenbank, Version, Pod, Oberfläche und Zeit der letzten Prüfung. Die Seite prüft den Zustand alle 15 s über `/api/health`.

Bei einem Ausfall zeigt die Seite eine passende Meldung:

**Backend nicht erreichbar.** Die Seite lädt weiter. Ein rotes Banner meldet „Die Redaktion ist gerade nicht erreichbar (Backend-Ausfall)“. Der Systemstatus zeigt die Redaktion als nicht erreichbar.

![Fehlermeldung bei Ausfall des Backends](docs/screenshots/03-backend-ausfall.png)

**Datenbank nicht erreichbar.** Ein oranges Banner meldet „Das Archiv ist gerade nicht erreichbar (Datenbank-Ausfall)“. Der Systemstatus zeigt die Datenbank als nicht erreichbar und die Redaktion als erreichbar.

![Fehlermeldung bei Ausfall der Datenbank](docs/screenshots/04-datenbank-ausfall.png)

## Monitoring und Benachrichtigungen

Alle Komponenten laufen als Deployments im Cluster: Prometheus, Alertmanager, Grafana, kube-state-metrics und alert-inbox im Namespace `bbn-monitoring`, der db-exporter im Namespace `bbn`.

* **Grafana** ist unter https://grafana.bikini-bottom.test/ erreichbar. Der Benutzer heißt `admin`. Das Passwort steht im Secret `grafana-admin`. Vier Dashboards sind fertig eingerichtet: BBN Kompakt (alles Wichtige auf einer Seite), BBN Übersicht, BBN API und BBN Ressourcen.
* **Prometheus** sammelt die Metriken von 11 Zielen. Dazu gehören die API-Pods, der db-exporter, kube-state-metrics, Traefik und die Container-Metriken der vier Nodes.
* **Alert-Regeln**: 28 Regeln stehen in der ConfigMap `alert-rules` (Datei `k8s/91-prometheus.yaml`). Beispiele sind `ApiNichtVerfuegbar`, `DatenbankNichtErreichbar`, `ContainerAbgestuerzt`, `CpuHoch`, `SpeicherHoch` und `Ingress5xx`.
* **Benachrichtigungen**: Der Alertmanager sendet jede Meldung per Webhook an den Dienst alert-inbox. Die Meldungen sind unter https://alerts.bikini-bottom.test/ lesbar. Ein Bildschirmfoto liegt unter `docs/screenshots/02-alert-inbox.png`.

Ein zusätzlicher externer Kanal ist vorbereitet. `deploy.sh` nimmt dafür einen Webhook von Slack oder Discord entgegen:

```bash
ALERT_WEBHOOK_URL='<webhook-adresse>' ./scripts/deploy.sh
kubectl -n bbn-monitoring rollout restart deployment/alertmanager
```

Ein externer Kanal wurde nicht eingerichtet und nicht getestet.

## Lasttests ausführen

Die Lasttests laufen als Kubernetes-Jobs im Namespace `bbn-loadtest`. Das Ziel ist Traefik. Die Anfragen nehmen also denselben Weg wie ein Browser. Aufruf auf wikub20v im Verzeichnis `~/bbn`:

```bash
loadtests/run.sh --list
loadtests/run.sh web_1000_5s
```

`run.sh` nimmt genau ein Szenario als Argument. Das Skript legt den Namespace an, startet den Job, wartet auf das Ende und löscht den Job wieder. Log und Auswertung landen in `loadtests/results/<szenario>-<zeit>.log` und `.json`. Der Rückgabewert 0 bedeutet bestanden, 1 bedeutet nicht bestanden, 2 bedeutet falscher Aufruf.

| Szenario | Inhalt |
|---|---|
| `web_10_0s` | Webseite, 10 parallele Anfragen, 0 s Ramp-up |
| `web_100_1s` | Webseite, 100 parallele Anfragen, 1 s Ramp-up |
| `web_1000_5s` | Webseite, 1000 parallele Anfragen, 5 s Ramp-up |
| `web_1000_1s` | Webseite, 1000 parallele Anfragen, 1 s Ramp-up |
| `web_rate_1000rpm_10m` | Webseite, 1000 Anfragen pro Minute über 10 Minuten |
| `data_10_0s` | Leserbrief senden, 10 parallele Anfragen, 0 s Ramp-up |
| `data_100_1s` | Leserbrief senden, 100 parallele Anfragen, 1 s Ramp-up |
| `data_1000_5s` | Leserbrief senden, 1000 parallele Anfragen, 5 s Ramp-up |
| `data5mb_10_0s` | Upload mit 5 MB, 10 parallele Anfragen, 0 s Ramp-up |
| `data5mb_100_1s` | Upload mit 5 MB, 100 parallele Anfragen, 1 s Ramp-up |
| `data5mb_1000_5s_allow429` | Upload mit 5 MB, 1000 parallele Anfragen, 5 s Ramp-up, Status 201 und 429 zählen |
| `data5mb_1000_5s_strict` | Upload mit 5 MB, 1000 parallele Anfragen, 5 s Ramp-up, nur Status 201 zählt |
| `report_10_parallel` | Wochenrückblick, 10 parallele Anfragen |
| `report_sustained` | Wochenrückblick, 3 Berichte pro Sekunde über 3 Minuten |

Die Tests nutzen k6 1.2.3. Die beiden Szenarien mit 1000 Uploads zu je 5 MB nutzen den eigenen Generator `loadtests/loadgen/loadgen.mjs`. Die Images `grafana/k6:1.2.3` und `node:22-alpine` lädt der Cluster bei Bedarf selbst.

Optionale Umgebungsvariablen stehen im Kopf von `loadtests/run.sh`. Beispiele sind `ENGINE`, `REQUEST_TIMEOUT`, `RATE`, `DURATION` und `KEEP_JOB=1`.

Für `report_10_parallel` lässt sich die Zahl der API-Pods festlegen. Dazu werden Minimum und Maximum des Autoscalers gleich gesetzt:

```bash
kubectl -n bbn patch hpa api --type merge -p '{"spec":{"minReplicas":3,"maxReplicas":3}}'
loadtests/run.sh report_10_parallel
kubectl apply -f k8s/20-api.yaml
```

Der letzte Befehl stellt den Autoscaler wieder auf 2 bis 6 Replicas.

Im Endstand vom 16.11.2026 wurden alle 12 Szenarien aus den Bewertungskriterien bestanden. Die Zahlen stehen in `docs/TESTPROTOKOLL.md`, die Rohdaten in `loadtests/results/`.

## Betrieb

Alle Befehle laufen auf wikub20v im Verzeichnis `~/bbn`.

### Skalieren

Die API skaliert automatisch. Der HorizontalPodAutoscaler `api` hält 2 bis 6 Replicas und zielt auf 60 % CPU-Auslastung.

```bash
kubectl -n bbn get hpa api
kubectl -n bbn get pods -l app=api -o wide
```

Frontend und WAF haben eine feste Zahl von 2 Replicas. Sie lassen sich von Hand ändern:

```bash
kubectl -n bbn scale deployment/frontend --replicas=3
```

Ein erneuter Lauf von `deploy.sh` setzt den Wert aus dem Manifest zurück.

### Rolling Update

Ein Update des Backends tauscht das Image ohne Unterbrechung. Die Strategie ist `maxSurge: 1` und `maxUnavailable: 0`.

```bash
./scripts/build-images.sh 1.1
IMAGES="bbn-api" ./scripts/import-images.sh 1.1
kubectl -n bbn set image deployment/api api=bbn-api:1.1
kubectl -n bbn rollout status deployment/api
```

Die laufende Version zeigt `/api/version` und die Fußzeile der Webseite. Im Test auf dem Endstand dauerte das Update 15 s. Währenddessen wurden 1108 GET-Anfragen und 1071 POST-Anfragen fehlerfrei beantwortet.

### Rollback

```bash
kubectl -n bbn rollout undo deployment/api
kubectl -n bbn rollout status deployment/api
kubectl -n bbn rollout history deployment/api
```

Im Test dauerte der Rollback 16 s. Alle 886 Anfragen in dieser Zeit lieferten Status 200. Die Version war danach wieder 1.0.

### Backup manuell auslösen

Der CronJob `db-backup` sichert die Datenbank täglich um 03:00 Uhr (Europe/Berlin) mit `pg_dump -Fc`. Die Sicherungen liegen auf dem Volume `db-backup` und werden 7 Tage aufbewahrt. Ein Lauf von Hand:

```bash
kubectl -n bbn create job db-backup-manuell --from=cronjob/db-backup
kubectl -n bbn wait --for=condition=complete job/db-backup-manuell --timeout=120s
kubectl -n bbn logs job/db-backup-manuell
kubectl -n bbn delete job db-backup-manuell
```

Das Log nennt die neue Datei `bbn-<datum>-<zeit>.dump` und listet alle vorhandenen Sicherungen auf. Der Zeitstempel im Dateinamen ist in UTC angegeben.

Der geplante Lauf wurde beobachtet. Am 16.11.2026 lief der CronJob um 03:00 Uhr (Europe/Berlin) von selbst. Der Job `db-backup-29913240` erreichte nach 8 s den Status Complete. Die Datei heißt `bbn-20261116-020005.dump` und ist 129,1 kB groß.

### Rücksicherung

Die Sicherungen liegen im Volume `db-backup`. Für die Rücksicherung braucht es einen Hilfs-Pod mit diesen Eigenschaften:

* Label `app: db-backup`. Nur mit diesem Label lässt die NetworkPolicy `allow-db-clients` den Zugriff auf die Datenbank zu.
* Image `postgres:16-alpine`, also dieselbe Hauptversion wie der Server.
* Das PVC `db-backup` ist eingehängt, zum Beispiel unter `/backup`.
* Server, Benutzer und Passwort kommen aus dem Secret `db-credentials` (Variablen `PGHOST`, `PGUSER`, `PGPASSWORD` wie im CronJob in `k8s/80-db-backup.yaml`).

#### Getesteter Weg: Rücksicherung in eine Testdatenbank

Die Sicherung wird in eine neu angelegte Datenbank auf demselben Server zurückgespielt. Die produktive Datenbank bleibt dabei unverändert. Im Hilfs-Pod genügen zwei Befehle. Statt `createdb` geht auch `CREATE DATABASE restoretest` in `psql`.

```bash
createdb restoretest
pg_restore --no-owner -d restoretest /backup/bbn-<datum>-<zeit>.dump
```

Danach lassen sich die Daten in der Testdatenbank prüfen. Am Ende wird die Testdatenbank wieder gelöscht.

Dieser Weg wurde am 16.11.2026 um 03:28 Uhr ausgeführt:

1. Ein Backup-Lauf von Hand erzeugte die Datei `bbn-20261116-022810.dump` mit 129,2 kB.
2. Der Hilfs-Pod spielte diese Datei mit `pg_restore --no-owner` in die neue Datenbank `restoretest` zurück.
3. Die Zeilenzahlen wurden verglichen.
4. Die Testdatenbank wurde wieder gelöscht.

| Tabelle | Originaldatenbank | restoretest |
|---|---|---|
| `articles` | 24 | 24 |
| `leserbriefe` | 4189 | 4189 |
| `media` | 4315 | 4315 |

Die Zeilenzahlen sind identisch. Die Volltextsuche nach „Qualle“ lieferte in `restoretest` 2 Treffer. Der Suchindex funktioniert also nach der Rücksicherung.

Schon vorher wurde die Lesbarkeit einer Sicherung mit `pg_restore -l` geprüft. Die Liste enthielt die Daten der Tabellen `articles`, `leserbriefe` und `media`.

#### Nicht getestet: Überschreiben der produktiven Datenbank

Die Rücksicherung über die produktive Datenbank im laufenden Betrieb wurde nicht getestet. Der folgende Ablauf ist aus dem Manifest `k8s/80-db-backup.yaml` abgeleitet und wurde nicht ausgeführt.

1. Job als Datei erzeugen:

   ```bash
   kubectl -n bbn create job db-restore --from=cronjob/db-backup --dry-run=client -o yaml > /tmp/db-restore.yaml
   ```

2. In `/tmp/db-restore.yaml` das Skript des Containers `pg-dump` durch diese eine Zeile ersetzen. Den Dateinamen aus dem Log der Sicherung übernehmen.

   ```bash
   pg_restore --clean --if-exists -d "$PGDATABASE" /backup/bbn-<datum>-<zeit>.dump
   ```

3. Job starten und Ergebnis prüfen:

   ```bash
   kubectl -n bbn apply -f /tmp/db-restore.yaml
   kubectl -n bbn logs -f job/db-restore
   kubectl -n bbn delete job db-restore
   ```

### NetworkPolicies prüfen

Die NetworkPolicies wurden am 16.11.2026 um 03:27 Uhr aktiv geprüft. Kurzlebige busybox-Pods mit bestimmten Labels versuchten per `nc -z` eine TCP-Verbindung zum Ziel.

| Namespace der Quelle | Label der Quelle | Ziel | Ergebnis |
|---|---|---|---|
| `bbn` | `app=api` | `db-svc:5432` | offen (erlaubt) |
| `bbn` | `app=frontend` | `db-svc:5432` | blockiert |
| `bbn` | `app=waf` | `db-svc:5432` | blockiert |
| `bbn` | `app=fremd` | `db-svc:5432` | blockiert |
| `bbn-loadtest` | `app=fremd` | `db-svc:5432` | blockiert |
| `bbn` | `app=waf` | `api-svc:3000` | offen (erlaubt) |
| `bbn` | `app=frontend` | `api-svc:3000` | blockiert |
| `bbn-loadtest` | `app=fremd` | `api-svc:3000` | blockiert |
| `bbn-loadtest` | `app=fremd` | `frontend-svc:8080` | blockiert |
| `bbn-loadtest` | `app=fremd` | `waf-svc:8080` | blockiert |
| `bbn-loadtest` | `app=fremd` | `prometheus-svc.bbn-monitoring:9090` | blockiert |
| `bbn-monitoring` | `app=grafana` | `prometheus-svc:9090` | offen (erlaubt) |

Alle 12 Erwartungen trafen zu.

Zur Einordnung: Die Policies entscheiden nach Labels. Wer im Namespace `bbn` Pods anlegen darf, kann ein erlaubtes Label setzen. Der Schutz wirkt also gegen andere Pods und Namespaces. Er wirkt nicht gegen Personen mit Schreibrechten im Namespace.

### Alles löschen

```bash
./scripts/teardown.sh
```

Das Skript löscht die Namespaces `bbn`, `bbn-monitoring` und `bbn-loadtest` sowie die ClusterRoles und ClusterRoleBindings mit dem Präfix `bbn-`. Andere Projekte im Cluster bleiben unberührt. Vor dem Löschen fragt das Skript nach. Nur die Eingabe `loeschen` startet den Vorgang.

Achtung: Mit den Namespaces verschwinden auch die Volumes. Datenbank, Sicherungen, Messwerte und alle Passwörter sind danach weg.

Ein Neuaufbau nach dem Löschen braucht nur die Schritte 3 und 4 aus dem Abschnitt Start. Die Images bleiben in Docker auf wikub20v erhalten.

## Verzeichnisstruktur

```text
bikini-bottom-news/
  README.md               diese Kurzdokumentation
  KRITERIEN.md            Nachweis je Bewertungskriterium
  ERKLAERUNG.md           Erklärung der Architektur und der Entscheidungen
  KONZEPT.md              Konzept aus der Planungsphase
  Konzept_Bikini_Bottom_News.pdf  dasselbe Konzept als PDF
  Projektdokumentation_Bikini_Bottom_News.pdf  Projektdokumentation als PDF
  api/                    Backend (Node.js) mit Dockerfile und Tests
  frontend/               Webseite (HTML, CSS, JavaScript) mit Dockerfile
  alert-inbox/            Empfänger für Benachrichtigungen mit Dockerfile und Tests
  k8s/                    alle Manifeste, nummeriert von 00 bis 98
  scripts/
    build-images.sh       baut die drei eigenen Images
    import-images.sh      verteilt die Images auf alle Nodes
    deploy.sh             erzeugt Secrets und Zertifikat, wendet die Manifeste an
    smoke-test.sh         Rauchtest von außen
    probe.sh              Dauermessung für Ausfall- und Update-Tests
    teardown.sh           löscht das gesamte Projekt aus dem Cluster
    alertmanager.yml.tmpl Vorlage für die Konfiguration des Alertmanagers
  loadtests/
    run.sh                startet ein Lasttest-Szenario
    k6/                   Testskripte für k6
    loadgen/              eigener Generator für 1000 Uploads mit 5 MB
    k8s/                  Vorlagen für die Lasttest-Jobs
    results/              Rohdaten der Läufe
  docs/
    TESTPROTOKOLL.md      alle Tests mit Messwerten
    screenshots/          Bildschirmfotos
    security-scans/       Ergebnisse der Trivy-Scans
```

## Weitere Dokumente

* [Projektdokumentation_Bikini_Bottom_News.pdf](Projektdokumentation_Bikini_Bottom_News.pdf): Projektdokumentation mit Architektur, Entscheidungen, Tests und Ergebnissen auf 18 Seiten.
* [KRITERIEN.md](KRITERIEN.md): Nachweis für jedes Bewertungskriterium.
* [ERKLAERUNG.md](ERKLAERUNG.md): Erklärung der Architektur und der Entscheidungen.
* [docs/TESTPROTOKOLL.md](docs/TESTPROTOKOLL.md): Lasttests, Ausfalltests und Sicherheitsscans mit allen Messwerten.
* [KONZEPT.md](KONZEPT.md): Konzept aus der Planungsphase.

## Bewertungskriterien im Überblick

Der ausführliche Nachweis je Unterpunkt steht in [KRITERIEN.md](KRITERIEN.md). Diese Tabelle zeigt nur, wo jeder Block umgesetzt ist.

| Block | Umsetzung | Fundstelle |
|---|---|---|
| Abgabe | Dockerfiles, Manifeste und Skripte liegen im Projekt. Die drei eigenen Images baut `build-images.sh` aus den Dockerfiles. Fertig gebaut liegen sie zusätzlich im GitHub-Release v1.0, weil sie für die ZIP-Datei zu groß sind. | `api/`, `frontend/`, `alert-inbox/`, `k8s/`, `scripts/`, https://github.com/AissaniOussama/bikini-bottom-news/releases/tag/v1.0 |
| Start und Initialisierung | `deploy.sh` startet alles. Die Datenbank füllt sich selbst über die ConfigMap `db-init`. URL, Daten-Endpunkt und Health-URL stehen oben. | Abschnitte Start, Adressen, API-Endpunkte |
| Persistenz | Die Datenbank liegt auf dem Volume `db-data-db-0`, die Sicherungen auf dem Volume `db-backup`. | `k8s/10-db.yaml`, `k8s/80-db-backup.yaml` |
| Kubernetes-Ressourcen | Deployments, ein StatefulSet für die Datenbank, Requests und Limits je Container, Labels `app`, `tier` und `part-of`, ConfigMaps und Secrets, eigene Namespaces. | `k8s/` |
| Lasttests | 12 Szenarien aus den Kriterien, alle bestanden. | Abschnitt Lasttests ausführen, `loadtests/results/` |
| Verfügbarkeit | 2 Replicas für das Frontend, Fehlermeldungen im Frontend, Alerts für Backend und Datenbank, Autoscaler für die API, Rolling Update und Rollback. | Abschnitte Bedienung der Weboberfläche und Betrieb |
| Monitoring | Prometheus und Grafana als Deployments, Readiness- und Liveness-Probes mit verschiedenem Inhalt, initContainer für die Start-Reihenfolge, 28 Alert-Regeln, Benachrichtigung an alert-inbox. | Abschnitt Monitoring und Benachrichtigungen, `k8s/90` bis `k8s/98` |
| Security | NetworkPolicies in beiden Namespaces (aktiv geprüft, alle 12 Erwartungen trafen zu), TLS über Traefik, Secrets, nur Services vom Typ ClusterIP, Container ohne Root-Rechte, Dateisystem nur lesbar außer bei der WAF. | `k8s/60-networkpolicies.yaml`, `k8s/98-monitoring-networkpolicies.yaml`, Abschnitt NetworkPolicies prüfen |
| Sonstiges | WAF mit ModSecurity, Trivy-Scan der drei eigenen Images (zweiter Scan ohne Befund), tägliches Datenbank-Backup (geplanter Lauf um 03:00 Uhr beobachtet, Rücksicherung in eine Testdatenbank getestet). | `k8s/40-waf.yaml`, `docs/security-scans/`, `k8s/80-db-backup.yaml`, Abschnitt Rücksicherung |

## Bekannte Grenzen

* Die Namen `*.bikini-bottom.test` brauchen einen Eintrag in `/etc/hosts`.
* Das Zertifikat ist selbstsigniert. Browser und `curl` melden das.
* Die Datenbank ist eine Einzelinstanz ohne Replikat. Ihr Volume vom Typ local-path ist an einen Node gebunden. Fällt dieser Node aus, steht die API bis zu seiner Rückkehr.
* Traefik ist eine Einzelinstanz von k3s und wird nicht verändert. Sein Lesezeitlimit von 60 s begrenzt die Dauer großer Uploads.
* Getestet wurde ein geplanter Ausfall eines Worker-Nodes (`kubectl drain wikub22v`, keine fehlgeschlagene Anfrage). Ein plötzlicher Ausfall eines Nodes und der Ausfall des Nodes mit der Datenbank wurden nicht getestet.
* Die Rücksicherung wurde vollständig in eine Testdatenbank getestet. Nicht getestet wurde die Rücksicherung über die produktive Datenbank (Überschreiben im laufenden Betrieb).
* Die NetworkPolicies wurden aktiv geprüft und entscheiden nach Labels. Wer im Namespace `bbn` Pods anlegen darf, kann ein erlaubtes Label setzen. Der Schutz wirkt gegen andere Pods und Namespaces, nicht gegen Personen mit Schreibrechten im Namespace.
* Der externe Benachrichtigungskanal (Slack oder Discord) ist vorbereitet, aber nicht eingerichtet und nicht getestet.
* Der Ingress der alert-inbox leitet auch `/webhook` weiter. Von außen ließen sich damit gefälschte Meldungen einliefern.
* HTTPS gilt vom Browser bis Traefik. Innerhalb des Clusters laufen die Verbindungen über HTTP, abgesichert durch die NetworkPolicies.
* Die Grafana-Dashboards wurden geladen. Alle Abfragen der Panels wurden über die Grafana-API ausgelesen und gegen Prometheus ausgeführt: 65 Abfragen lieferten Daten, keine war fehlerhaft, 4 waren zu Recht leer (keine aktiven Alerts, keine Neustarts, zum Zeitpunkt dieser Prüfung noch kein Backup-Lauf seit dem Neuaufbau). Der geplante Backup-Lauf fand danach am 16.11.2026 um 03:00 Uhr statt. Am 20.11.2026 wurden BBN Übersicht und BBN API während eines Lasttests im Browser kontrolliert, die Panels zeigten Daten. BBN Kompakt kam danach hinzu und nutzt dieselben Abfragen. BBN Ressourcen und BBN Kompakt wurden noch nicht im Browser angesehen.
* Die Worker haben nur 8,7 GB Platte. Große Dateien auf einem Node können DiskPressure auslösen. Dann verdrängt das Kubelet Pods und löscht ungenutzte Images. Das DaemonSet `image-keeper` hält deshalb die drei eigenen Images auf jedem Worker in Benutzung. Sicherheitsscans gehören auf einen Rechner mit genug Platz und nicht auf einen Cluster-Node.
* Der letzte Trivy-Scan vom 21.11. (`docs/security-scans/final/`) findet in den finalen Images keine kritischen und keine hohen Lücken, in bbn-api und bbn-alert-inbox aber je 6 mittlere und 4 niedrige.
* Die Manifeste erwarten den Image-Tag 1.0. Ein anderer Tag muss von Hand im Deployment gesetzt werden.
