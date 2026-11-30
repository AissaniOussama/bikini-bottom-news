# Bikini Bottom News: Lernhilfe für die Präsentation

Diese Datei erklärt jeden Punkt der Bewertungskriterien in wenigen Sätzen.
Die Reihenfolge entspricht der Datei `../bewertungskriterien.md`.
Alle Zahlen stammen aus unseren Messungen vom 15. und 16.11.2026 auf Cluster 2.
Die Rohdaten liegen unter `loadtests/results/` und `docs/security-scans/`.

## Vorab: das Wichtigste in einer Minute

* Der Cluster hat 4 Nodes (Rechner im Cluster). `wikub20v` ist die Control Plane, `wikub21v` bis `wikub23v` sind Worker. Jeder Node hat 2 CPU, 4 GB RAM und 8,7 GB Platte.
* Alle Befehle laufen auf `wikub20v` im Verzeichnis `~/bbn`.
* Der Weg einer Anfrage: Browser, dann Traefik (der Eingangs-Proxy von k3s), dann entweder das Frontend (statische Seite) oder die WAF und dahinter die API. Die API spricht mit der Datenbank PostgreSQL.
* Die Anwendung liegt im Namespace `bbn`. Die Überwachung liegt im Namespace `bbn-monitoring`. Lasttests laufen im Namespace `bbn-loadtest`.
* Adressen: `https://news.bikini-bottom.test/` (Zeitung), `https://news.bikini-bottom.test/api/health` (Health), `https://grafana.bikini-bottom.test/` (Grafana), `https://alerts.bikini-bottom.test/` (eingegangene Benachrichtigungen).
* Die Namen brauchen einen Eintrag in `/etc/hosts` auf eine Node-IP (10.4.66.200 bis 10.4.66.203). Die Skripte `smoke-test.sh` und `probe.sh` brauchen das nicht, sie nutzen `curl --resolve`. Beide nutzen außerdem die curl-Option `--noproxy`. Auf `wikub20v` ist ein Webproxy gesetzt, und so prüfen sie trotzdem direkt gegen den Cluster.

Für die curl-Befehle in dieser Datei gilt diese Abkürzung (für die Bash auf `wikub20v`):

```bash
R="--resolve news.bikini-bottom.test:443:10.4.66.201"
```

## 1. Anforderungen

### 1.1 Alle Dateien, Dockerfiles, Manifeste und Images sind in der Abgabe

Die drei eigenen Images heißen `bbn-api`, `bbn-frontend` und `bbn-alert-inbox`.
Ihre Dockerfiles liegen in `api/`, `frontend/` und `alert-inbox/`.
Im Cluster gibt es keine Registry (zentrales Lager für Images).
Deshalb baut `scripts/build-images.sh` die Images auf `wikub20v`, und `scripts/import-images.sh` kopiert sie mit `docker save` und `k3s ctr images import` auf alle 4 Nodes.
In den Manifesten steht dazu `imagePullPolicy: Never`. Alle Kubernetes-Dateien liegen in `k8s/`.

Zeigen: `ls k8s/ scripts/ api/ frontend/ alert-inbox/`

### 1.2 Kurzdokumentation als README.md

Die Datei `README.md` im Projektverzeichnis beschreibt Start, Adressen und Bedienung.
Sie nennt die drei Schritte Bauen, Verteilen und Installieren.
Sie nennt auch die Health-URL und die Endpunkte zum Senden von Daten.

Zeigen: `less README.md`

### 1.3 Start auf dem Cluster wie in der README beschrieben

Der Start besteht aus drei Befehlen: `./scripts/build-images.sh 1.0`, `./scripts/import-images.sh 1.0` und `./scripts/deploy.sh`.
`deploy.sh` legt die Namespaces an, erzeugt zufällige Secrets und das TLS-Zertifikat, führt `kubectl apply -f k8s/` aus und wartet auf alle Rollouts.
Wir haben das am 16.11. geprüft: Nach dem vollständigen Löschen waren nach rund 95 Sekunden wieder alle 16 Pods im Zustand Running.
Danach hat der Rauchtest 19 von 19 Prüfungen bestanden.

Zeigen: `./scripts/deploy.sh` (ändert bei einem zweiten Lauf nichts)

### 1.4 Initialisierung läuft automatisch

Die Tabellen und Beispieldaten stehen als SQL in der ConfigMap `db-init` (Datei `k8s/09-db-init.yaml`).
Die ConfigMap ist im Datenbank-Pod unter `/docker-entrypoint-initdb.d` eingehängt.
Das PostgreSQL-Image führt alles in diesem Ordner beim ersten Start mit leerem Datenverzeichnis selbst aus.
Nach dem Neuaufbau waren ohne Handarbeit 24 Artikel und 3 Leserbriefe vorhanden.

Zeigen: `curl -sk $R "https://news.bikini-bottom.test/api/articles?limit=2"`

### 1.5 Webanwendung ist über die URL der README erreichbar

Die Zeitung liegt unter `https://news.bikini-bottom.test/`.
Der Ingress `bbn` (Datei `k8s/50-ingress.yaml`) sagt Traefik, wohin die Anfragen gehen: `/api` zur WAF, alles andere zum Frontend.
Ein Ingress ist die Regel, die einen Hostnamen und Pfad von außen einem Service im Cluster zuordnet.
Aufrufe über HTTP werden mit 301 auf HTTPS umgeleitet.

Zeigen: Browser auf `https://news.bikini-bottom.test/` oder `curl -sk $R -o /dev/null -w '%{http_code}\n' https://news.bikini-bottom.test/`

### 1.6 Endpunkt, an den Daten gesendet werden

Es gibt drei Endpunkte für Daten.
`POST /api/leserbriefe` nimmt JSON mit `name`, `betreff` und `text` an und speichert es in der Datenbank.
`POST /api/media?name=...` nimmt einen beliebigen Body bis 8 MB an und antwortet mit Größe und Prüfsumme.
`POST /api/reports/weekly` ist ein langlaufender Endpunkt und verlangt den Header `X-API-Key`.

Zeigen:

```bash
curl -sk $R -X POST -H 'Content-Type: application/json' -d '{"name":"Testleser","betreff":"Lob an die Redaktion","text":"Die neue Seite ist gelungen, bitte mehr Berichte vom Quallenfischen."}' https://news.bikini-bottom.test/api/leserbriefe
```

### 1.7 URL für den Health-Status

Die Health-URL ist `https://news.bikini-bottom.test/api/health`.
Sie liefert im Normalfall 200 und bei einem Ausfall 503 mit einer lesbaren JSON-Meldung.
Die WAF leitet diese eine Adresse an den Service `api-diag-svc` weiter. Dieser erreicht auch API-Pods, die gerade nicht bereit sind.
So kann ein laufender API-Pod bei einem Datenbank-Ausfall selbst melden, dass die Datenbank fehlt.

Zeigen: `curl -sk $R https://news.bikini-bottom.test/api/health`

### 1.8 Persistente Daten liegen in Volumes

Die Datenbank ist ein StatefulSet (Kubernetes-Objekt für Dienste mit festem Namen und eigenem Speicher).
Über ein `volumeClaimTemplate` bekommt der Pod `db-0` das Volume `db-data-db-0` mit 2 Gi (Datei `k8s/10-db.yaml`).
Die Daten liegen damit außerhalb des Containers und überleben einen Neustart des Pods.
Getestet: Nach dem Löschen und nach dem Herunterskalieren des Datenbank-Pods waren alle Leserbriefe noch da.
Achtung: `scripts/teardown.sh` löscht die Namespaces und damit auch die Volumes.

Zeigen: `kubectl -n bbn get pvc`

## 2. Kubernetes-Ressourcen

### 2.1 Deployments statt einzelner Pods, StatefulSet für die Datenbank

Kein Pod wurde von Hand angelegt.
`api`, `frontend`, `waf`, `db-exporter` und alle Monitoring-Dienste sind Deployments. Ein Deployment sorgt dafür, dass immer die gewünschte Zahl an Pods läuft.
Die Datenbank `db` ist ein StatefulSet. Das Backup ist ein CronJob. Der `image-keeper` ist ein DaemonSet (ein Pod je Worker).
So ersetzt Kubernetes jeden ausgefallenen Pod selbst.

Zeigen: `kubectl -n bbn get deployments,statefulsets,daemonsets,cronjobs`

### 2.2 Requests und Limits für jeden Container

Ein Request ist die zugesicherte Menge an CPU und RAM. Ein Limit ist die Obergrenze.
Jeder Container hat beides, auch die kleinen initContainer.
Beispiel API: Request 150m CPU und 128 Mi, Limit 1000m CPU und 512 Mi (Datei `k8s/20-api.yaml`).
Die Limits der API und der WAF stammen aus den Lasttests. Mit 500m CPU und 384 Mi scheiterte der große Upload-Test.
Der Request der API ist bewusst klein, weil der Autoscaler relativ zu diesem Wert rechnet.

Zeigen: `kubectl -n bbn describe deployment api | grep -A 6 Limits`

### 2.3 Einheitliches Labeling-Schema

Jedes Objekt trägt die Labels `app`, `tier` und `part-of: bikini-bottom-news`. Pods tragen zusätzlich `version`.
Labels sind Schlagworte an Objekten, über die andere Objekte sie finden.
Services wählen ihre Pods über `app`. Die NetworkPolicies nutzen dieselben Labels.
Auch die von `deploy.sh` erzeugten Secrets bekommen diese Labels.

Zeigen: `kubectl -n bbn get pods --show-labels`

### 2.4 Deklarativ reproduzierbar

Der gesamte Stack steht in den nummerierten Dateien `k8s/00` bis `k8s/98`.
`kubectl` arbeitet sie in alphabetischer Reihenfolge ab, deshalb die Nummern.
Das dokumentierte Skript `scripts/deploy.sh` erzeugt vorher nur die Secrets und führt dann `kubectl apply -f k8s/` aus.
Bewiesen am 16.11.: `teardown.sh` um 00:23:42, Neuaufbau ab 00:24:40, um 00:26:17 liefen alle 16 Pods.
Das Skript ist idempotent. Das heißt, ein zweiter Lauf ändert nichts und lässt die Secrets unangetastet.

Zeigen: `./scripts/deploy.sh`

### 2.5 Konfiguration in ConfigMaps, Geheimnisse in Secrets

Unkritische Einstellungen stehen in ConfigMaps, zum Beispiel `api-config` mit Port, Datenbank-Host und Poolgröße.
Passwörter und Schlüssel stehen in den Secrets `db-credentials`, `api-keys`, `grafana-admin`, `bbn-tls` und `alertmanager-config`.
`deploy.sh` erzeugt die Werte zufällig mit `openssl rand`. Sie stehen nicht im Repository und nicht in den Dockerfiles.
Die Container lesen die Werte über `secretKeyRef` als Umgebungsvariablen.

Zeigen: `kubectl -n bbn get configmap api-config -o yaml` (enthält kein Passwort)

### 2.6 Eigener Namespace, Monitoring getrennt

Die Anwendung läuft im Namespace `bbn`, die Überwachung in `bbn-monitoring` (Datei `k8s/00-namespaces.yaml`).
Ein Namespace ist ein abgegrenzter Bereich im Cluster mit eigenen Rechten, Secrets und Netzregeln.
Die Trennung verhindert, dass ein Fehler in der Anwendung die Überwachung mitreißt.
Clusterweit legen wir nur 2 ClusterRoles und 2 ClusterRoleBindings an (`bbn-prometheus` und `bbn-kube-state-metrics`). Beide dürfen nur lesen.

Zeigen: `kubectl get namespaces -l part-of=bikini-bottom-news`

## 3. Lasttests

Allgemein gilt für alle Tests:
Das Werkzeug ist k6 1.2.3 (ein Programm für Lasttests). Es läuft als Kubernetes-Job im Namespace `bbn-loadtest` auf einem Worker.
Das Ziel ist Traefik auf Port 443 mit TLS. Die Anfragen gehen also denselben Weg wie ein Browser.
Gestartet wird jeder Test mit `loadtests/run.sh <szenario>`. Die Liste der Szenarien zeigt `loadtests/run.sh --list`.
Ergebnisse landen als `.log` und `.json` in `loadtests/results/`.
p95 bedeutet: 95 Prozent der Anfragen waren höchstens so langsam. Ramp-up ist die Zeit, in der die Anfragen nach und nach starten.

### 3.1 Webseite, 10 parallele Anfragen, 0 s Ramp-up

Der Test ruft die Startseite `GET /` auf. Das Frontend ist ein Nginx mit statischen Dateien und 2 Replicas.
Ergebnis: bestanden, 10 Anfragen, 0 % Fehler, p50 5,75 ms, p95 11,97 ms, max 12,4 ms.

Zeigen: `loadtests/run.sh web_10_0s`

### 3.2 Webseite, 100 parallele Anfragen, 1 s Ramp-up

Gleicher Aufbau mit 100 Anfragen.
Ergebnis: bestanden, 0 % Fehler, p50 1,76 ms, p95 2,19 ms, max 3,34 ms.
Statische Dateien kosten kaum Rechenzeit, deshalb sind die Zeiten so klein.

Zeigen: `loadtests/run.sh web_100_1s`

### 3.3 Webseite, 1000 parallele Anfragen, 5 s Ramp-up

Ergebnis: bestanden, 1000 Anfragen, 0 % Fehler, p50 1,38 ms, p95 2,52 ms, max 27,58 ms.
Bei 5 Sekunden Ramp-up verteilen sich die Anfragen, das Frontend merkt die Last kaum.

Zeigen: `loadtests/run.sh web_1000_5s`

### 3.4 Webseite, 1000 parallele Anfragen, 1 s Ramp-up

Ergebnis: bestanden, 1000 Anfragen, 0 % Fehler, p50 372,13 ms, p95 618,1 ms, max 681,51 ms.
Hier kommen alle Anfragen fast gleichzeitig, deshalb steigen die Zeiten deutlich.
Es ging trotzdem keine Anfrage verloren.

Zeigen: `loadtests/run.sh web_1000_1s`

### 3.5 Webseite, 1000 Anfragen pro Minute über 10 Minuten

Der Test hält eine feste Rate von 16,67 Anfragen pro Sekunde über 600 Sekunden.
Ergebnis: bestanden, 10001 Anfragen, 0 % Fehler, p50 1,74 ms, p95 2,17 ms, max 6,06 ms.
k6 musste keine Iteration verwerfen. Das heißt, die Rate wurde die ganze Zeit gehalten.

Zeigen: `loadtests/run.sh web_rate_1000rpm_10m` (dauert 10 Minuten, besser nur das Ergebnis zeigen)

### 3.6 Daten, 10 parallele Anfragen, normale Requests

Der Test sendet Leserbriefe als JSON mit rund 1 kB an `POST /api/leserbriefe`.
Jede Anfrage läuft durch die WAF mit voller Regelprüfung und endet als Zeile in der Datenbank.
Ergebnis: bestanden, 10 Anfragen, 0 % Fehler, p50 28,32 ms, p95 38,78 ms, max 39,03 ms.

Zeigen: `loadtests/run.sh data_10_0s`

### 3.7 Daten, 100 parallele Anfragen, 1 s Ramp-up

Ergebnis: bestanden, 100 Anfragen, 0 % Fehler, p50 7,43 ms, p95 9,48 ms, max 11,19 ms.
Die WAF hat keinen der normalen Leserbriefe fälschlich blockiert.

Zeigen: `loadtests/run.sh data_100_1s`

### 3.8 Daten, 1000 parallele Anfragen, 5 s Ramp-up

Ergebnis: bestanden, 1000 Anfragen, 0 % Fehler, p50 6,31 ms, p95 10,24 ms, max 25,27 ms.
Ein Kontrolllauf nach der WAF-Korrektur war ebenfalls fehlerfrei (p95 15,48 ms, max 159,78 ms).
Die API hält je Pod höchstens 10 Datenbankverbindungen. So bleiben auch 6 Pods unter den 100 Verbindungen der Datenbank.

Zeigen: `loadtests/run.sh data_1000_5s`

### 3.9 Daten 5 MB, 10 parallele Anfragen

Der Test sendet je Anfrage genau 5.242.880 Bytes an `POST /api/media`.
Die API liest den Body als Datenstrom, zählt die Bytes und bildet eine Prüfsumme. Sie hält die Datei nie ganz im Speicher.
Ergebnis: bestanden, 10 Anfragen, 0 % Fehler, p50 207,3 ms, p95 231,64 ms, max 234,41 ms.

Zeigen: `loadtests/run.sh data5mb_10_0s`

### 3.10 Daten 5 MB, 100 parallele Anfragen, 1 s Ramp-up

Ergebnis: bestanden, 100 Anfragen, 0 % Fehler, p50 1199,19 ms, p95 1621,39 ms, max 1896,52 ms.
Der Kontrolllauf nach der WAF-Korrektur lag bei p95 1663,63 ms und max 2195,65 ms.
Die Zeiten bestehen fast nur aus der Übertragung von zusammen rund 500 MB.

Zeigen: `loadtests/run.sh data5mb_100_1s`

### 3.11 Daten 5 MB, 1000 parallele Anfragen, 429 erlaubt

In dieser Variante dürfte die API überlastete Anfragen mit 429 abweisen. 429 heißt: zu viele Anfragen, bitte später wiederkommen.
Der Test läuft wie 3.12 mit dem eigenen Generator `loadgen` statt mit k6.
Die API kann das über die Einstellung `MAX_PARALLEL_UPLOADS` in der ConfigMap `api-config`. Der Standard ist 0, also aus.
Ergebnis: bestanden, 1000 von 1000 mit 201, kein einziges 429 war nötig.
Messwerte: p50 23118,9 ms, p95 25826,56 ms, max 26447,23 ms, Gesamtdauer 27,5 s, 1525,28 MBit/s.

Zeigen: `loadtests/run.sh data5mb_1000_5s_allow429`

### 3.12 Daten 5 MB, 1000 parallele Anfragen, alle ordnungsgemäß beantwortet

Das ist der härteste Test: 1000 Uploads zu je 5 MB, zusammen 5.242.880.000 Bytes, und jede Antwort muss 201 sein.
Ergebnis: bestanden, 1000 von 1000 mit 201, 0 Fehler, p50 18516,14 ms, p95 20683,01 ms, max 22023,65 ms, Gesamtdauer 22,93 s, 1829,4 MBit/s.
Nach der Korrektur lief der strenge Test 5-mal hintereinander fehlerfrei, ohne Pod-Neustart. Dazu kommen 2 fehlerfreie Läufe der Variante mit erlaubtem 429. Der Autoscaler ging dabei von 2 auf 6 API-Pods.
Für diesen Test nutzen wir den eigenen Generator `loadtests/loadgen/loadgen.mjs` statt k6.
Der erste Versuch am 15.11. scheiterte mit 941 von 1000. Die Geschichte dazu steht unten bei den Fragen.

Zeigen: `loadtests/run.sh data5mb_1000_5s_strict` und parallel `kubectl -n bbn get hpa api -w`

## 4. Verfügbarkeit

Für diese Tests gibt es `scripts/probe.sh`. Das Skript ruft eine Adresse in kurzen Abständen auf und zählt die Statuscodes.
Aufruf: `scripts/probe.sh <sekunden> <pfad> [abstand]`.

### 4.1 Ausfall eines Frontend-Webservers

Das Frontend läuft mit 2 Replicas, möglichst auf verschiedenen Workern.
Der Service `frontend-svc` schickt Anfragen nur an Pods, die bereit sind.
Fällt ein Pod aus, bedient der andere weiter, und das Deployment startet Ersatz.
Getestet mit hartem Löschen eines Pods: 349 von 349 Anfragen auf `/` mit 200 in 40 s. Der Ersatz-Pod lief nach 5 s.

Zeigen: in Fenster 1 `./scripts/probe.sh 40 /`, in Fenster 2 `kubectl -n bbn delete pod <frontend-pod> --grace-period=0 --force`

### 4.2 Ausfall des Backends wird im Monitoring angezeigt

Die Alert-Regel `ApiNichtVerfuegbar` in `k8s/91-prometheus.yaml` feuert, wenn 30 Sekunden lang kein API-Pod verfügbar ist.
Prometheus (sammelt Messwerte) gibt den Alarm an den Alertmanager (verteilt Benachrichtigungen) weiter.
Getestet mit `kubectl scale deployment api --replicas=0`: pending nach rund 30 s, firing nach rund 60 s.
Die Benachrichtigung mit Stufe critical kam um 23:46:12 in der Alert-Inbox an, die Entwarnung um 23:46:42.

Zeigen: `kubectl -n bbn scale deployment api --replicas=0`, dann Browser auf `https://alerts.bikini-bottom.test/`

### 4.3 Frontend zeigt bei Backend-Ausfall eine passende Meldung

Die Startseite lädt weiter mit 200, weil das Frontend ein eigener Dienst ist.
Fehlt die API, antwortet die WAF mit 503 und dem JSON `backend_unavailable`.
Das Frontend (Datei `frontend/app.js`) prüft regelmäßig `/api/health` und zeigt dann ein rotes Banner: „Die Redaktion ist gerade nicht erreichbar (Backend-Ausfall)“.
Ein Bildschirmfoto liegt in `docs/screenshots/03-backend-ausfall.png`.

Zeigen: Browser auf der Startseite während `--replicas=0`, danach `kubectl -n bbn scale deployment api --replicas=2`

### 4.4 Ausfall der Datenbank wird im Monitoring angezeigt

Die Regel `DatenbankNichtErreichbar` feuert nach 30 Sekunden ohne erreichbare Datenbank.
Die Messwerte dazu liefert der `db-exporter` (ein kleiner Dienst, der PostgreSQL-Werte für Prometheus bereitstellt).
Getestet mit `kubectl scale statefulset db --replicas=0`: firing nach rund 45 s, Benachrichtigung critical um 23:47:12.
Der Alertmanager ist so eingestellt, dass er in diesem Fall die Folgemeldung zur API unterdrückt (`inhibit_rules` in `scripts/alertmanager.yml.tmpl`). Gemeldet werden soll die Ursache.

Zeigen: `kubectl -n bbn scale statefulset db --replicas=0`, dann die Alert-Inbox im Browser

### 4.5 Frontend zeigt bei Datenbank-Ausfall eine passende Meldung

Bei einem Datenbank-Ausfall laufen die API-Pods weiter, sind aber nicht bereit.
`/api/health` liefert dann 503 mit `"status":"degraded"` und `"database":"down"`.
Das Frontend erkennt daran den Unterschied zum Backend-Ausfall und zeigt ein oranges Banner: „Das Archiv ist gerade nicht erreichbar (Datenbank-Ausfall)“.
Nach `--replicas=1` waren die API-Pods nach rund 12 s von selbst wieder bereit, und alle Daten waren da.
Bildschirmfoto: `docs/screenshots/04-datenbank-ausfall.png`.

Zeigen: `curl -sk $R https://news.bikini-bottom.test/api/health`, danach `kubectl -n bbn scale statefulset db --replicas=1`

### 4.6 Horizontale Skalierung bei Überlast

Der HorizontalPodAutoscaler `api` (kurz HPA, Datei `k8s/20-api.yaml`) regelt die Zahl der API-Pods zwischen 2 und 6.
Das Ziel sind 60 % CPU bezogen auf den Request von 150m, also 90m je Pod.
Hochskaliert wird sofort mit bis zu 2 Pods je 15 Sekunden. Herunter geht es langsam mit einem Fenster von 120 Sekunden.
Gemessen bei Dauerlast mit 3 Berichten pro Sekunde: um 01:08:01 103 % CPU, um 01:08:11 4 Replicas, um 01:08:31 6 Replicas. 541 Anfragen, 0 Fehler.

Zeigen: in Fenster 1 `kubectl -n bbn get hpa api -w`, in Fenster 2 `loadtests/run.sh report_sustained`

### 4.7 Rolling Update des Backends ohne Downtime

Bei einem Rolling Update tauscht Kubernetes die Pods einzeln aus.
Unsere Strategie ist `maxSurge: 1` und `maxUnavailable: 0`. Es kommt also erst ein neuer Pod dazu, bevor ein alter geht.
Ein neuer Pod muss 5 Sekunden stabil bereit sein (`minReadySeconds`). Ein alter Pod beendet laufende Anfragen sauber (Graceful Shutdown in `api/src/shutdown.js`).
Gemessen beim Update 1.0 auf 1.1: Dauer 15 s, 1108 GET alle 200, 1071 POST alle 201, in der Datenbank exakt 1071 neue Zeilen.

Zeigen: in Fenster 1 `./scripts/probe.sh 60 /api/articles 0.1`, in Fenster 2 `kubectl -n bbn set image deployment/api api=bbn-api:1.1`

### 4.8 Rollback auf die vorherige Version

Kubernetes merkt sich die letzten Stände eines Deployments als Revisionen (`revisionHistoryLimit: 3`).
`kubectl rollout undo` stellt den vorherigen Stand wieder her, wieder als Rolling Update.
Gemessen: Dauer 16 s, 886 von 886 Anfragen mit 200, `/api/version` zeigte danach wieder 1.0.

Zeigen: `kubectl -n bbn rollout undo deployment/api`, dann `kubectl -n bbn rollout history deployment/api`

## 5. Monitoring

### 5.1 Prometheus und Grafana laufen als Deployments im Cluster

Prometheus v3.5.0, Grafana 12.1.1, Alertmanager v0.28.1, kube-state-metrics v2.16.0 und unsere `alert-inbox` laufen als Deployments im Namespace `bbn-monitoring`.
Der `db-exporter` (postgres-exporter v0.17.1) läuft im Namespace `bbn` neben der Datenbank.
Prometheus fragt 11 Ziele ab, alle waren up. Dazu gehören die API-Pods, der db-exporter, Traefik und die 4 Nodes.
Grafana bekommt 4 Dashboards automatisch (BBN Kompakt, BBN Übersicht, BBN API, BBN Ressourcen). Die Dateien sind `k8s/91` bis `k8s/97`.
BBN Kompakt zeigt das Wichtigste auf einer Seite. Die anderen drei gehen ins Detail.
Am 20.11. haben wir BBN Übersicht und BBN API während eines Lasttests im Browser angesehen: Alle Dienste waren grün, und der Autoscaler fuhr die API von 2 auf 6 Pods hoch.

Zeigen: `kubectl -n bbn-monitoring get deployments`

### 5.2 Liveness und Readiness für alle Services, inhaltlich verschieden

Eine Readiness-Probe entscheidet, ob ein Pod Anfragen bekommt. Eine Liveness-Probe entscheidet, ob der Container neu gestartet wird.
API: Readiness ruft `/readyz` auf und prüft die Datenbank. Liveness ruft `/healthz` auf und prüft nur den Prozess.
Frontend: Readiness ruft `/` auf, Liveness `/healthz`. WAF: Readiness per HTTP auf `/waf-healthz`, Liveness nur per TCP auf den Port.
Datenbank: Readiness mit `pg_isready` samt Benutzer und Datenbank, Liveness mit `pg_isready` nur für den Server.
Der Grund für den Unterschied: Bei einem Datenbank-Ausfall sollen die API-Pods keinen Verkehr bekommen, aber nicht sinnlos neu starten.

Zeigen: `kubectl -n bbn describe deployment api | grep -E 'Liveness|Readiness|Startup'`

### 5.3 Geordnete Start-Reihenfolge

Die API hat einen initContainer `wait-for-db`. Ein initContainer läuft vor dem eigentlichen Container und muss erst fertig werden.
Er wartet mit `nc` auf `db-svc:5432`, bei der API höchstens 2 Minuten.
Auch `db-exporter` und das Backup haben einen initContainer `wait-for-db`. Grafana wartet auf Prometheus (`wait-for-prometheus`).
Die WAF wartet bewusst nicht auf die API. Sie muss auch ohne API bereit sein, damit sie die Fehlermeldung ausliefern kann.

Zeigen: `kubectl -n bbn get pod -l app=api -o jsonpath='{.items[0].spec.initContainers[0].name}'`

### 5.4 Ein Container-Absturz wird erkannt und angezeigt

Die Regel `ContainerAbgestuerzt` feuert, sobald der Neustart-Zähler eines Containers in 5 Minuten steigt.
Den Zähler liefert kube-state-metrics (stellt den Zustand der Kubernetes-Objekte als Messwerte bereit).
Getestet mit `kill -9` auf den API-Prozess vom Node aus: Alert nach rund 50 s firing, Benachrichtigung um 23:44:12 in der Alert-Inbox.
Bei mehr als 3 Neustarts in 10 Minuten feuert zusätzlich `PodNeustartSchleife` mit Stufe critical.

Zeigen: `kubectl -n bbn get pods -l app=api` (Spalte RESTARTS) und die Alert-Inbox

### 5.5 Ein abgestürzter Container wird automatisch neu gestartet

Das erledigt das Kubelet (der Agent von Kubernetes auf jedem Node) ohne unser Zutun.
Im Test endete der Container mit Exit-Code 137 und lief nach rund 3 s wieder (restarts=1).
Währenddessen wurden 425 von 425 Anfragen auf `/api/articles` mit 200 beantwortet, weil der zweite API-Pod übernahm.
Hängt ein Prozess nur, greift die Liveness-Probe und löst den Neustart aus.

Zeigen: `kubectl -n bbn describe pod <api-pod> | grep -A 5 'Last State'`

### 5.6 Überwachungslimits sind konfiguriert

Die Grenzwerte stehen als 28 Alert-Regeln in der ConfigMap `alert-rules` (Datei `k8s/91-prometheus.yaml`).
Beispiele: `CpuHoch` ab 75 % des CPU-Limits über 5 Minuten, `SpeicherHoch` ab 80 % des Speicherlimits über 5 Minuten.
Viele Regeln gibt es in zwei Stufen, warning und critical. Weitere Regeln betreffen Fehlerquote und Latenz am Ingress, Datenbankverbindungen, Datenbankgröße und das Alter des Backups.
Zu jeder Regel steht die Begründung als Kommentar in der Datei. `promtool check config` war erfolgreich.

Zeigen: `grep -c 'alert:' k8s/91-prometheus.yaml`

### 5.7 Benachrichtigungen bei Überschreitung

Der Alertmanager schickt jede Meldung per Webhook an unseren Dienst `alert-inbox`. Ein Webhook ist ein HTTP-Aufruf, den ein System bei einem Ereignis auslöst.
Die Inbox zeigt die Meldungen unter `https://alerts.bikini-bottom.test/`.
Meldungen mit critical gehen ohne Wartezeit raus und werden alle 10 Minuten wiederholt, warning alle 30 Minuten (Datei `scripts/alertmanager.yml.tmpl`).
Real eingegangen sind: ContainerAbgestuerzt, ApiNichtVerfuegbar (firing und resolved), DatenbankNichtErreichbar und Ingress5xx.
Ehrlich: Ein externer Kanal wie Slack oder Discord ist über `ALERT_WEBHOOK_URL` vorbereitet, aber nicht eingerichtet und nicht getestet.

Zeigen: Browser auf `https://alerts.bikini-bottom.test/`

## 6. Security

### 6.1 Dienste sind in verschiedenen Netzen isoliert

Die Trennung hat zwei Ebenen: zwei Namespaces und Netzregeln je Dienst.
Im Namespace `bbn` ist eingehend zuerst alles verboten. Danach wird jede nötige Verbindung einzeln erlaubt.
Traefik darf nur zum Frontend und zur WAF. Anfragen an die API dürfen nur von der WAF kommen. Nur API, Exporter und Backup dürfen zur Datenbank.
Prometheus darf zusätzlich die Messwerte bei API und Exporter abholen.
Die Datenbank darf selbst keine Verbindungen nach außen aufbauen, nur DNS.
Das ist aktiv geprüft (16.11.2026, 03:27 Uhr): Kurzlebige busybox-Pods mit bestimmten Labels versuchten per `nc -z` eine TCP-Verbindung. Alle 12 Erwartungen trafen zu, die Einzelergebnisse stehen in 6.6.
Ehrlich: Die Regeln entscheiden nach Labels. Der Schutz wirkt gegen andere Pods und Namespaces, nicht gegen Personen mit Schreibrechten im Namespace `bbn`.

Zeigen: `kubectl -n bbn get networkpolicy`

### 6.2 Kommunikation ist SSL-verschlüsselt

Traefik beendet die TLS-Verbindung (TLS ist der heutige Name für SSL) mit dem Zertifikat aus dem Secret `bbn-tls`.
Das Zertifikat ist selbstsigniert. `deploy.sh` erzeugt es für alle drei Hostnamen.
Der Ingress hört nur auf dem Entrypoint `websecure` (Port 443). Ein zweiter Ingress auf Port 80 leitet nur mit 301 auf HTTPS um.
Innerhalb des Clusters läuft der Verkehr unverschlüsselt weiter. Das ist eine bewusste Grenze.

Zeigen: `curl -s -o /dev/null -w '%{http_code}\n' --resolve news.bikini-bottom.test:80:10.4.66.201 http://news.bikini-bottom.test/` (liefert 301)

### 6.3 Geheimnisse sind nicht in ConfigMaps oder docker inspect sichtbar

Alle Passwörter und Schlüssel liegen in Kubernetes-Secrets.
Die Images enthalten keine Passwörter, also zeigt auch `docker inspect` keine.
In den ConfigMaps stehen nur unkritische Werte wie Ports und Hostnamen.
`deploy.sh` schreibt die Zufallswerte in Dateien in einem temporären Ordner und löscht ihn am Ende. So tauchen sie weder in der Ausgabe noch in der Prozessliste auf.

Zeigen: `kubectl -n bbn get configmaps -o yaml | grep -i -c password` (zählt die Treffer, erwartet ist 0) und `kubectl -n bbn get secrets`

### 6.4 Keine unnötigen Ports

Alle Services haben den Typ ClusterIP. Sie sind also nur im Cluster erreichbar. Es gibt keinen NodePort.
Von außen sind nur 443 und 80 (nur für die Umleitung) über Traefik offen.
Prometheus und Alertmanager haben bewusst keinen Ingress. `/metrics` liefert von außen 404.

Zeigen: `kubectl get svc -n bbn` und `kubectl get svc -n bbn-monitoring`

### 6.5 Zusätzliche Härtung: Read-only-Dateisystem und Capabilities

Alle Container bis auf die WAF laufen mit `readOnlyRootFilesystem: true`. Der Container kann sein eigenes Dateisystem also nicht verändern.
Dazu kommen `capabilities: drop: ["ALL"]` (alle Sonderrechte des Kernels entzogen), `allowPrivilegeEscalation: false` und das seccomp-Profil `RuntimeDefault`.
Zur Ausnahme WAF: Ihr Image schreibt beim Start seine Konfiguration nach `/etc/nginx`.
Wir haben das ausprobiert und die Begründung in `k8s/40-waf.yaml` dokumentiert. Alle anderen Härtungen gelten auch für die WAF.

Zeigen: `grep -n readOnlyRootFilesystem k8s/*.yaml`

### 6.6 Netzwerkisolation über NetworkPolicies

Eine NetworkPolicy ist eine Firewall-Regel für Pods.
Im Namespace `bbn` gibt es 7 Stück: `default-deny-ingress`, `allow-ingress-to-frontend`, `allow-ingress-to-waf`, `allow-waf-to-api`, `allow-db-clients`, `allow-monitoring-scrape` und `db-deny-egress` (Datei `k8s/60-networkpolicies.yaml`).
Im Namespace `bbn-monitoring` gibt es `default-deny-ingress` und 5 Erlaubnisregeln (Datei `k8s/98-monitoring-networkpolicies.yaml`).
Die Isolation entsteht also durch echte Regeln und nicht nur durch fehlende Services.

Die Regeln sind aktiv geprüft (16.11.2026, 03:27 Uhr). Kurzlebige busybox-Pods mit bestimmten Labels versuchten per `nc -z` eine TCP-Verbindung. Alle 12 Erwartungen trafen zu:

| Quelle (Namespace / Label) | Ziel | Ergebnis |
|---|---|---|
| `bbn` / `app=api` | `db-svc:5432` | offen (erlaubt) |
| `bbn` / `app=frontend` | `db-svc:5432` | blockiert |
| `bbn` / `app=waf` | `db-svc:5432` | blockiert |
| `bbn` / `app=fremd` | `db-svc:5432` | blockiert |
| `bbn-loadtest` / `app=fremd` | `db-svc:5432` | blockiert |
| `bbn` / `app=waf` | `api-svc:3000` | offen (erlaubt) |
| `bbn` / `app=frontend` | `api-svc:3000` | blockiert |
| `bbn-loadtest` / `app=fremd` | `api-svc:3000` | blockiert |
| `bbn-loadtest` / `app=fremd` | `frontend-svc:8080` | blockiert |
| `bbn-loadtest` / `app=fremd` | `waf-svc:8080` | blockiert |
| `bbn-loadtest` / `app=fremd` | `prometheus-svc.bbn-monitoring:9090` | blockiert |
| `bbn-monitoring` / `app=grafana` | `prometheus-svc:9090` | offen (erlaubt) |

Ehrlich: Die Policies entscheiden nach Labels. Wer im Namespace `bbn` Pods anlegen darf, kann ein erlaubtes Label setzen. Der Schutz wirkt also gegen andere Pods und Namespaces, nicht gegen Personen mit Schreibrechten im Namespace.

Zeigen: `kubectl -n bbn describe networkpolicy allow-waf-to-api`

### 6.7 Container laufen als Non-Root

Jeder Pod hat `runAsNonRoot: true`. Kubernetes verweigert dann den Start als Benutzer root.
Die API und die alert-inbox laufen mit uid 1000, Frontend und WAF mit uid 101, PostgreSQL mit uid 70.
Zusätzlich steht in den Dockerfiles `USER node` (API, alert-inbox) und `USER 101` (Frontend).
Auch die busybox-initContainer laufen nicht als root, sondern mit uid 65534.

Zeigen: `kubectl -n bbn exec deploy/api -- id`

## 7. Sonstiges

### 7.1 Web Application Firewall

Die WAF ist ein Nginx mit ModSecurity und dem OWASP Core Rule Set (ein öffentlicher Regelsatz gegen typische Web-Angriffe).
Sie steht als eigenes Deployment mit 2 Replicas vor der API (Datei `k8s/40-waf.yaml`). Das Image ist per Digest festgelegt.
Die Regeln blockieren wirklich (`MODSEC_RULE_ENGINE On`, Paranoia-Stufe 1, Schwelle 5).
Getestet: Ein Script-Tag in der Suche und eine SQL-Injection im Ressort-Filter liefern jeweils 403 mit dem JSON `request_blocked`.
Die Ausnahme ist `/api/media`. Dort ist ModSecurity ausgeschaltet (Begründung bei den Fragen).

Zeigen: `curl -sk $R "https://news.bikini-bottom.test/api/search?q=%3Cscript%3Ealert(1)%3C/script%3E"`

### 7.2 Sicherheitsscan der eigenen Images

Gescannt wurde mit Trivy 0.67.2 (ein Scanner für bekannte Schwachstellen in Images).
Die Berichte liegen in `docs/security-scans/`. Der Stand vor der Härtung liegt in `docs/security-scans/vorher/`.
Erster Scan: `bbn-api` und `bbn-alert-inbox` je CRITICAL 0, HIGH 10, MEDIUM 13, LOW 1. `bbn-frontend` CRITICAL 1, HIGH 56, MEDIUM 83, LOW 96, UNKNOWN 2.
Die Ursachen waren das mitgelieferte npm und veraltete Alpine-Pakete im Nginx-Basis-Image.

Zeigen: `head -12 docs/security-scans/vorher/bbn-frontend_1.0.txt` (Stand vor der Härtung)

### 7.3 Der Scan findet keine kritischen Schwachstellen

Wir haben die Dockerfiles nachgebessert: `apk upgrade --no-cache`, npm, npx, corepack und yarn aus dem Laufzeit-Image entfernt, curl aus dem Frontend-Image entfernt.
Zweiter Scan nach dem Neubau: alle drei Images CRITICAL 0, HIGH 0, MEDIUM 0, LOW 0.
Das Frontend-Image wurde danach wegen einer Korrektur an der Fehlermeldung noch einmal gebaut. Am 21.11.2026 wurden die drei finalen Images (dieselben Archive wie im GitHub-Release v1.0) erneut mit Trivy 0.67.2 gescannt: 0 kritische und 0 hohe Lücken. bbn-frontend hat keine Befunde, bbn-api und bbn-alert-inbox je 6 mittlere und 4 niedrige, die seit dem 16.11. neu in der Schwachstellen-Datenbank stehen. Berichte mit Image-ID: `docs/security-scans/final/`.

Zeigen: `head -8 docs/security-scans/bbn-frontend_1.0.txt` (Spalte Vulnerabilities zeigt 0)

### 7.4 Automatisches Datenbank-Backup

Der CronJob `db-backup` (Datei `k8s/80-db-backup.yaml`) läuft täglich um 03:00 Uhr nach Berliner Zeit.
Er schreibt mit `pg_dump -Fc` eine Sicherung auf das eigene Volume `db-backup` und löscht Sicherungen, die älter als 7 Tage sind.
Die Sicherung soll möglichst auf einem anderen Node liegen als die Datenbank. Im Test lag sie auf `wikub22v`, die Datenbank auf `wikub21v`.
Ein manueller Lauf erzeugte die Datei `bbn-20261115-225721.dump` mit 86,5 kB. `pg_restore -l` zeigte 24 Einträge.
Der geplante Lauf ist belegt: Am 16.11.2026 lief der CronJob um 03:00 Uhr (Europe/Berlin) von selbst (Job `db-backup-29913240`, Status Complete nach 8 s). Er schrieb die Datei `bbn-20261116-020005.dump` mit 129,1 kB. Der Zeitstempel im Dateinamen ist in UTC.
Die vollständige Rücksicherung ist getestet (16.11.2026, 03:28 Uhr). Ein manueller Lauf erzeugte `bbn-20261116-022810.dump` mit 129,2 kB. Diese Sicherung wurde mit `pg_restore --no-owner` in eine neu angelegte Testdatenbank `restoretest` auf demselben Server zurückgespielt. Dafür lief ein Hilfs-Pod mit dem Label `app=db-backup` und dem Image `postgres:16-alpine`, der das PVC `db-backup` liest.
Ergebnis: Die Zeilenzahlen in `restoretest` für articles, leserbriefe und media waren 24, 4189 und 4315. Das ist identisch mit der Originaldatenbank (24, 4189 und 4315). Die Volltextsuche nach „Qualle“ lieferte in `restoretest` 2 Treffer. Der Suchindex funktioniert also nach der Rücksicherung. Die Testdatenbank wurde danach wieder gelöscht.
Ehrlich: Nicht getestet bleibt die Rücksicherung über die produktive Datenbank, also das Überschreiben im laufenden Betrieb.

Zeigen: `kubectl -n bbn create job db-backup-manuell --from=cronjob/db-backup`, dann `kubectl -n bbn get jobs`

## Fragen, die in der Präsentation kommen können

**1. Warum ist die WAF für den Upload ausgeschaltet?**
Solange ModSecurity aktiv ist, liest es jeden Body vollständig ein, bevor Nginx ihn weiterreicht. Bei 1000 parallelen Uploads zu je 5 MB wären das bis zu 5 GB auf den Platten der Nodes, die nur 8,7 GB haben. Die API interpretiert den Inhalt nie, sie zählt nur Bytes und bildet eine Prüfsumme. Die Ausnahme gilt nur für die eine Adresse `/api/media`. Größe (10 MB) und Methode (nur POST) begrenzt Nginx dort selbst.

**2. Was passierte beim ersten 5-MB-Test mit 1000 Anfragen?**
Er scheiterte: 941 von 1000 mit 201, 59 mit 503. Die API-Pods liefen am CPU-Limit von 500m, die Liveness-Probe lief in den Timeout, und Kubernetes startete einen API-Pod mitten im Test neu. Zusätzlich wartete die API nur 5 s auf eine freie Datenbankverbindung und antwortete dann mit 503. Das Monitoring hat diese Fehlversuche selbst gemeldet (Ingress5xx und ContainerAbgestuerzt).

**3. Wie habt ihr das gelöst, und gab es Fehlversuche?**
Der zweite Versuch war schlechter. Wir haben die API auf 16 gleichzeitige Uploads je Pod begrenzt. Der Rückstau füllte die Netzwerkpuffer der WAF, ein WAF-Pod wurde mit OOMKilled beendet, und es kamen nur 6 von 1000 durch. Die Lösung war das Gegenteil: großzügige Grenze (`UPLOAD_SLOTS` 512), CPU-Limit der API 1000m, Speicher API 512 Mi, WAF 640 Mi und 1000m, tolerantere Liveness, Pool-Wartezeit 20 s und echter Datenstrom durch die WAF. Danach 1000 von 1000, dreimal hintereinander.

**4. Warum reagierte der Autoscaler anfangs nicht richtig?**
Der Autoscaler selbst hat Pods gestartet, aber die neuen Pods bekamen kaum Last. Die WAF hielt ihre Verbindungen zur API offen (keepalive). Ein Kubernetes-Service verteilt je TCP-Verbindung, also blieben wiederverwendete Verbindungen beim selben Pod. Wir haben keepalive entfernt und den Header `Connection: close` gesetzt. Seitdem wird jede Anfrage neu verteilt.

**5. Woran habt ihr diesen Fehler bemerkt?**
An den Messwerten. Der Test mit 10 parallelen Wochenrückblicken lieferte mit 1, 2 und 3 Replicas dieselben Zeiten (p50 rund 4,0 s, max 6,0 s). Die Dauerlast hatte trotz 6 Replicas p50 5671 ms. Nach der Korrektur sank p95 von 6,0 s (1 Replica) über 4,0 s (2) auf 2,1 s (3). Die alten Rohdaten liegen in `loadtests/results/vor-waf-korrektur/`.

**6. Warum hat die erste Korrektur an der WAF nicht gewirkt?**
Eine geänderte ConfigMap startet die Pods nicht neu. Die WAF liest ihre Vorlage nur beim Start. Deshalb gibt es jetzt die Annotation `bbn/config-version` am Pod-Template der WAF. Wer die ConfigMap ändert, erhöht diese Zahl, und `kubectl apply` tauscht die Pods per Rolling Update aus.

**7. Warum gibt es zwei Services für die API?**
`api-svc` ist der normale Service. Er verteilt nur auf Pods, die die Readiness-Probe bestehen. `api-diag-svc` hat `publishNotReadyAddresses: true` und erreicht auch nicht bereite Pods. Nur die Health-URL nutzt ihn. Ohne ihn käme bei einem Datenbank-Ausfall gar keine Antwort der API mehr an, und das Frontend könnte Backend-Ausfall und Datenbank-Ausfall nicht unterscheiden.

**8. Warum unterscheiden sich Readiness und Liveness?**
Readiness beantwortet die Frage, ob der Pod gerade Anfragen bedienen kann. Liveness beantwortet die Frage, ob der Prozess kaputt ist und neu gestartet werden muss. Würde die Liveness auch die Datenbank prüfen, würden bei einem Datenbank-Ausfall alle API-Pods in einer Schleife neu starten. Im Test wurden die API-Pods „0/1 not ready“, aber nicht neu gestartet (restarts=0), und waren nach rund 12 s von selbst wieder bereit.

**9. Was ist der image-keeper?**
Ein DaemonSet, das auf jedem Worker drei schlafende Container startet, je einen pro eigenem Image (Datei `k8s/85-image-keeper.yaml`). Das Kubelet löscht ab 85 % Plattenbelegung alle Images, die kein Container benutzt. Ohne Registry kann ein Node ein gelöschtes Image nicht nachladen, und der Pod scheitert mit ErrImageNeverPull. Benutzte Images löscht das Kubelet nicht. Die Container brauchen fast keine Ressourcen (Request 1m CPU und 4 Mi).

**10. Was war das Problem mit dem Plattenplatz?**
Der Trivy-Lauf auf `wikub21v` legte kurzzeitig 1,7 GB für die Schwachstellen-Datenbank an. Der Node geriet unter DiskPressure, Pods wurden verdrängt, auch in fremden Namespaces, und unsere importierten Images wurden gelöscht. Wir haben die Scan-Dateien sofort entfernt, den image-keeper gebaut und den alten Namespace lab4 nach Rücksprache gelöscht. Die Lehre: Scans nicht auf Cluster-Nodes ausführen.

**11. Warum loadgen statt k6 beim größten Test?**
Bei k6 hält jede der 1000 virtuellen Nutzer eine eigene Kopie der 5-MB-Nutzlast. Das sprengt den RAM eines Workers mit 4 GB. Unser Generator `loadtests/loadgen/loadgen.mjs` ist ein Node.js-Programm mit einem gemeinsamen 5-MB-Puffer für alle Anfragen. Seine Speicherspitze lag bei 309 MB. Der Weg der Anfragen ist derselbe wie bei k6.

**12. Warum kein Elasticsearch?**
Unser Monitoring fragt nach Messwerten und Grenzwerten, also nach Zahlen über die Zeit. Dafür ist Prometheus gebaut. Elasticsearch ist ein Suchsystem für Logs und braucht viel Arbeitsspeicher und Platte. Unsere Nodes haben 4 GB RAM und 8,7 GB Platte, und der Plattenplatz war schon ohne Elasticsearch knapp. Die Logs der Container lesen wir mit `kubectl logs`. Ehrlich: Wir haben Elasticsearch nicht ausprobiert, das ist eine Abwägung und keine Messung.

**13. Wo liegen die Grenzen der Lösung?**
Die Datenbank ist eine Einzelinstanz, und ihr Volume ist an einen Node gebunden. Fällt dieser Node aus, steht die API bis zu seiner Rückkehr. Traefik ist eine Einzelinstanz von k3s, die wir nicht verändern. Getestet wurde nur ein geplanter Ausfall eines Worker-Nodes per `kubectl drain`, ohne Fehler. Ein externer Benachrichtigungskanal ist nur vorbereitet. Die Rücksicherung des Backups ist nur in eine Testdatenbank getestet, nicht über die produktive Datenbank im laufenden Betrieb. Die NetworkPolicies entscheiden nach Labels und schützen deshalb nicht gegen Personen mit Schreibrechten im Namespace.

**14. Warum hat das Deployment der API kein Feld replicas?**
Die Anzahl gehört dem Autoscaler. Stünde im Manifest ein fester Wert, würde jedes `kubectl apply` die Skalierung zurücksetzen. Der HPA hält mindestens 2 Pods, damit ein einzelner Pod-Ausfall nichts unterbricht.

**15. Was bedeutet der Test mit dem langlaufenden Endpunkt?**
Ein Wochenrückblick dauert 2 Sekunden, und jeder Pod hat 4 Render-Plätze. 10 parallele Anfragen brauchen mit 1 Pod drei Durchgänge (4, 4 und 2), also rund 6 s. Mit 3 Pods gibt es 12 Plätze. In allen drei Läufen mit 3 Replicas musste keine Anfrage warten. Gemessen: p95 6,0 s mit 1 Replica, 4,0 s mit 2 und 2,1 s mit 3. Das zeigt, dass mehr Pods hier wirklich helfen.

**16. Warum begrenzt Traefik die Dauer großer Uploads?**
Traefik hat ein festes Lesezeitlimit von 60 Sekunden. Wir fassen Traefik nicht an, weil es zu k3s gehört und nicht Teil unseres Projekts ist. Der größte Test brauchte in unseren Läufen zwischen 22,4 und 27,5 Sekunden und bleibt damit unter der Grenze. Bei deutlich mehr Last oder langsamerer Leitung würden Uploads an dieser Grenze scheitern.

**17. Warum ist die WAF nicht read-only?**
Das Image erzeugt beim Start seine Konfiguration aus Vorlagen und schreibt sie nach `/etc/nginx` und `/etc/modsecurity.d`. Ein leeres Volume an diesen Stellen würde mitgelieferte Dateien verdecken. Deshalb bleibt das Dateisystem dort schreibbar. Non-Root, drop ALL, kein Privilege Escalation und seccomp gelten trotzdem.

**18. Ist das Projekt in Git eingecheckt?**
Nein. Auf Wunsch des Auftraggebers wurde nicht committet. Die Abgabe enthält alle Dateien im Projektverzeichnis.

**19. Wurde die Rücksicherung getestet?**
Ja, in eine Testdatenbank. Am 16.11.2026 um 03:28 Uhr haben wir die Sicherung `bbn-20261116-022810.dump` (129,2 kB) mit `pg_restore --no-owner` in die neu angelegte Datenbank `restoretest` auf demselben Server zurückgespielt. Die Zeilenzahlen für articles, leserbriefe und media waren 24, 4189 und 4315, identisch mit dem Original. Die Volltextsuche nach „Qualle“ lieferte dort 2 Treffer. Danach haben wir die Testdatenbank gelöscht. Auch der geplante Lauf um 03:00 Uhr lief von selbst (Job `db-backup-29913240`, Complete nach 8 s, 129,1 kB). Ehrlich: Das Überschreiben der produktiven Datenbank im laufenden Betrieb haben wir nicht getestet.

**20. Wie habt ihr geprüft, dass die NetworkPolicies wirklich wirken?**
Mit einem aktiven Test am 16.11.2026 um 03:27 Uhr. Kurzlebige busybox-Pods mit bestimmten Labels versuchten per `nc -z` eine TCP-Verbindung. Alle 12 Erwartungen trafen zu. Ein Pod mit `app=api` erreichte `db-svc:5432`, Pods mit `app=frontend`, `app=waf` oder `app=fremd` wurden blockiert. Ein Pod mit `app=waf` erreichte `api-svc:3000`, ein Pod mit `app=frontend` nicht. Ein fremder Pod aus `bbn-loadtest` kam weder zur Datenbank noch zur API, zum Frontend, zur WAF oder zu Prometheus. Grafana erreichte Prometheus. Ehrlich: Die Policies entscheiden nach Labels. Wer im Namespace `bbn` Pods anlegen darf, kann ein erlaubtes Label setzen. Der Schutz wirkt gegen andere Pods und Namespaces, nicht gegen Personen mit Schreibrechten im Namespace.

## Vorschlag für die Live-Demo

Vorbereitung vor dem Termin: zwei Terminals auf `wikub20v` im Verzeichnis `~/bbn` öffnen.
Im Browser die Zeitung, Grafana und die Alert-Inbox öffnen.
Für Schritt 8 muss das API-Image mit Tag 1.1 schon gebaut und verteilt sein.
`build-images.sh` baut dabei alle drei Images mit dem Tag 1.1. Deshalb vorher mit `df -h /` den freien Plattenplatz auf `wikub20v` prüfen.
Die Befehle:

```bash
./scripts/build-images.sh 1.1
IMAGES="bbn-api" ./scripts/import-images.sh 1.1
```

**Schritt 1: Überblick zeigen.** Alle Pods laufen, verteilt auf die Worker.

```bash
kubectl -n bbn get pods -o wide
kubectl -n bbn-monitoring get pods
```

**Schritt 2: Rauchtest von außen.** 19 Prüfungen: Seite, Health, Daten-Endpunkt, 5-MB-Upload, WAF, Umleitung auf HTTPS, Grafana, Alert-Inbox. Stand 16.11.2026, 03:26 Uhr: Alle Pods in `bbn` und `bbn-monitoring` liefen seit dem letzten Test ohne Neustart (restarts=0), und der Rauchtest bestand erneut mit 19 von 19 Prüfungen.

```bash
./scripts/smoke-test.sh
```

**Schritt 3: Anwendung im Browser.** Startseite zeigen, einen Leserbrief absenden, Systemstatus auf der Seite zeigen. Dann die Health-URL:

```bash
curl -sk --resolve news.bikini-bottom.test:443:10.4.66.201 https://news.bikini-bottom.test/api/health
```

**Schritt 4: Ausfall eines Frontend-Pods.** Terminal 1 misst, Terminal 2 löscht einen Pod. Erwartung: nur Status 200.

```bash
# Terminal 1
./scripts/probe.sh 40 /
# Terminal 2 (Pod-Namen aus der ersten Zeile einsetzen)
kubectl -n bbn get pods -l app=frontend
kubectl -n bbn delete pod <frontend-pod> --grace-period=0 --force
```

**Schritt 5: Backend-Ausfall.** Rotes Banner im Browser, nach rund einer Minute Meldung `ApiNichtVerfuegbar` in der Alert-Inbox. Danach wieder hochfahren und die Entwarnung zeigen.

```bash
kubectl -n bbn scale deployment api --replicas=0
kubectl -n bbn scale deployment api --replicas=2
```

**Schritt 6: Datenbank-Ausfall.** Oranges Banner im Browser, Health-URL zeigt `"database":"down"`, Meldung `DatenbankNichtErreichbar`. Die API-Pods sind nicht bereit, starten aber nicht neu.

```bash
kubectl -n bbn scale statefulset db --replicas=0
kubectl -n bbn get pods -l app=api
kubectl -n bbn scale statefulset db --replicas=1
```

**Schritt 7: Scale-Out.** Terminal 1 beobachtet den Autoscaler, Terminal 2 erzeugt 3 Minuten Dauerlast. Erwartung: von 2 auf 6 Replicas.

```bash
# Terminal 1
kubectl -n bbn get hpa api -w
# Terminal 2
loadtests/run.sh report_sustained
```

**Schritt 8: Rolling Update ohne Downtime.** Terminal 1 misst, Terminal 2 wechselt das Image. Erwartung: nur Status 200, danach Version 1.1.

```bash
# Terminal 1
./scripts/probe.sh 60 /api/articles 0.1
# Terminal 2
kubectl -n bbn set image deployment/api api=bbn-api:1.1
kubectl -n bbn rollout status deployment/api
curl -sk --resolve news.bikini-bottom.test:443:10.4.66.201 https://news.bikini-bottom.test/api/version
```

**Schritt 9: Rollback.** Zurück auf 1.0 und die Revisionen zeigen.

```bash
kubectl -n bbn rollout undo deployment/api
kubectl -n bbn rollout status deployment/api
kubectl -n bbn rollout history deployment/api
```

**Schritt 10: Security und Backup.** WAF blockt einen Angriff mit 403, Netzregeln und Secrets zeigen, Backup von Hand auslösen.

```bash
curl -sk --resolve news.bikini-bottom.test:443:10.4.66.201 "https://news.bikini-bottom.test/api/search?q=%3Cscript%3Ealert(1)%3C/script%3E"
kubectl -n bbn get networkpolicy
kubectl -n bbn get secrets
kubectl -n bbn create job db-backup-manuell --from=cronjob/db-backup
kubectl -n bbn get jobs
```

Hinweise zur Demo:

* Falls Zeit übrig ist, lässt sich der große Upload-Test zusätzlich zeigen mit `loadtests/run.sh data5mb_1000_5s_strict`. Die Uploads selbst dauerten in unseren Läufen 22,4 bis 27,5 Sekunden. Dazu kommt der Start des Jobs, den wir nicht gemessen haben.
* Der Job `db-backup-manuell` darf nur einmal existieren. Vor einer Wiederholung löschen: `kubectl -n bbn delete job db-backup-manuell`.
* Nach Schritt 5 und 6 kurz warten, bis alle Pods wieder bereit sind, bevor der nächste Schritt startet.
* `scripts/teardown.sh` nicht in der Demo ausführen. Es löscht nach der Eingabe von `loeschen` alle Daten, Sicherungen und Passwörter.
