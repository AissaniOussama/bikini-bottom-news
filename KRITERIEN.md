# Bewertungskriterien: Checkliste mit Nachweisen

Projekt: Bikini Bottom News, Gruppe 2, HTW Berlin, IT-Infrastrukturen.

Diese Datei geht alle Punkte aus `../bewertungskriterien.md` in derselben Reihenfolge durch.
Jede Zeile nennt den Status, die Umsetzung und einen prüfbaren Nachweis.
Alle Messwerte stammen aus den Läufen vom 15.11.2026 und 16.11.2026 auf Cluster 2 (wikub20v bis wikub23v).
Die Rohdaten der Lasttests liegen unter `loadtests/results/`.
Die Scan-Berichte liegen unter `docs/security-scans/`.

## Zusammenfassung

| Status | Anzahl |
|---|---|
| erfüllt | 50 |
| teilweise | 1 |
| offen | 0 |
| Summe | 51 |

Der Punkt mit Status teilweise sind die Benachrichtigungen: Nur der Kanal im Cluster wurde getestet, ein externer Kanal ist nicht eingerichtet.

Die eigenen Images liegen als `docker save`-Archive im GitHub-Release v1.0 (https://github.com/AissaniOussama/bikini-bottom-news/releases/tag/v1.0). In der ZIP-Datei fehlen sie nur wegen der Größe, `build-images.sh` baut sie außerdem aus den Dockerfiles (getestet am 30.11.2026 aus der entpackten Abgabe). Die Ausnahme der WAF beim schreibgeschützten Dateisystem ist ausprobiert und dokumentiert, so wie es das Kriterium verlangt.

Das Datenbank-Backup gilt seit dem 16.11.2026 als erfüllt. Der geplante Lauf um 03:00 Uhr und eine Rücksicherung in eine Testdatenbank sind belegt.
Die NetworkPolicies wurden am 16.11.2026 aktiv geprüft. Alle 12 Erwartungen trafen zu.

Legende: `[x]` bedeutet erfüllt. `[~]` bedeutet teilweise. `[ ]` bedeutet offen.

Alle Befehle laufen auf wikub20v im Verzeichnis `~/bbn`.
Alle Pfade sind relativ zur Projektwurzel `bikini-bottom-news/`.

## Anforderungen

### Abgabe und Kurzdokumentation (README: 1 Punkt)

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| Alle Dateien, Dockerfiles, Manifeste und Images sind enthalten oder in einem Repository verfügbar | [x] erfüllt | Quelltext, Dockerfiles, Manifeste und Skripte liegen im Projekt und im GitHub-Repository. Die drei eigenen Images liegen als `docker save`-Archive im GitHub-Release v1.0, weil sie die ZIP-Datei zu groß machen würden. `build-images.sh` baut sie außerdem aus den Dockerfiles, getestet am 30.11.2026 aus der frisch entpackten Abgabe mit leerem Docker-Cache. Fremde Images kommen aus öffentlichen Registries. | https://github.com/AissaniOussama/bikini-bottom-news/releases/tag/v1.0, `api/Dockerfile`, `frontend/Dockerfile`, `alert-inbox/Dockerfile`, `k8s/`, `docs/TESTPROTOKOLL.md` Abschnitt 18. Prüfen: `./scripts/build-images.sh 1.0` oder die Archive laden wie in der README beschrieben, danach `./scripts/import-images.sh 1.0` |
| Kurzdokumentation als README.md beschreibt die Bedienung (1 Punkt) | [x] erfüllt | Die README.md beschreibt Start, Adressen, Endpunkte und Abbau. | `README.md` |

### Start auf dem Cluster der Projektgruppe (4 Punkte)

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| Initialisierung läuft automatisch | [x] erfüllt | Die ConfigMap `db-init` wird nach `/docker-entrypoint-initdb.d` eingebunden. PostgreSQL legt beim ersten Start Tabellen und Beispieldaten an. | `k8s/09-db-init.yaml`, `k8s/10-db.yaml`. Messwert nach dem Neuaufbau am 16.11.: 24 Artikel und 3 Leserbriefe ohne Handarbeit vorhanden. |
| Webanwendung ist über die URL aus der README erreichbar | [x] erfüllt | Traefik leitet `https://news.bikini-bottom.test/` an den Service `frontend-svc` weiter. | `k8s/50-ingress.yaml`. Prüfen: `./scripts/smoke-test.sh` (Zeile Startseite, Status 200). Ergebnis nach dem Neuaufbau: 19 von 19 Prüfungen bestanden. Das Skript nutzt wie `scripts/probe.sh` die curl-Option `--noproxy`. So prüft es auch auf wikub20v direkt gegen den Cluster, obwohl dort ein Webproxy gesetzt ist. |
| Endpunkt, an den Daten gesendet werden | [x] erfüllt | `POST /api/leserbriefe` nimmt JSON mit `name`, `betreff` und `text` an. `POST /api/media?name=...` nimmt einen beliebigen Body bis 8 MB an. | `api/src/routes/leserbriefe.js`, `api/src/routes/media.js`. Prüfen: `./scripts/smoke-test.sh` (Zeilen Leserbrief senden und Upload 5 MB, jeweils Status 201). |
| URL für den Health-Status | [x] erfüllt | `https://news.bikini-bottom.test/api/health` meldet den Zustand von API und Datenbank. | `api/src/routes/health.js`. Prüfen: `./scripts/smoke-test.sh` (Zeile Health-URL, Status 200). Bei Datenbank-Ausfall liefert die URL 503 mit `"database":"down"`. |

### Persistenz (1 Punkt)

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| Persistente Daten liegen in Volumes und überleben einen Neustart | [x] erfüllt | Die Datenbank schreibt auf das PVC `db-data-db-0` (volumeClaimTemplate im StatefulSet, 2 Gi, local-path). Prometheus, Grafana und das Backup haben eigene PVCs. | `k8s/10-db.yaml`, `k8s/80-db-backup.yaml`, `k8s/91-prometheus.yaml`, `k8s/94-grafana.yaml`. Prüfen: `kubectl -n bbn get pvc` und `kubectl -n bbn-monitoring get pvc`. Messwert: Nach dem Löschen und nach dem Herunterskalieren des Datenbank-Pods waren alle Leserbriefe noch da. Hinweis: `scripts/teardown.sh` löscht die Namespaces und damit auch die Volumes. |

## Kubernetes-Ressourcen (6 Punkte)

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| Deployments statt einzelner Pods, StatefulSet für die Datenbank | [x] erfüllt | api, frontend, waf, db-exporter, prometheus, grafana, alertmanager, kube-state-metrics und alert-inbox sind Deployments. Die Datenbank ist das StatefulSet `db`. Dazu kommen der CronJob `db-backup` und das DaemonSet `image-keeper`. Es gibt keine von Hand erstellten Pods. | Prüfen: `grep -n "^kind: Pod$" k8s/*.yaml` findet nichts. Im Cluster: `kubectl -n bbn get deploy,sts,ds,cronjob` |
| Requests und Limits für jeden Container | [x] erfüllt | Jeder Container hat `resources.requests` und `resources.limits`. Das gilt auch für alle initContainer. Beispiel api: Requests 150m und 128Mi, Limits 1000m und 512Mi. Die Limits von api und waf wurden nach den ersten 5-MB-Tests angehoben. | `k8s/20-api.yaml`, `k8s/40-waf.yaml` und alle weiteren Manifeste mit Containern. Prüfen: `grep -n -A6 "resources:" k8s/20-api.yaml` |
| Konsistentes Labeling-Schema | [x] erfüllt | Jedes Objekt trägt `app`, `tier` und `part-of: bikini-bottom-news`. Pod-Vorlagen tragen zusätzlich `version`. Selektoren, Services und NetworkPolicies wählen über `app`. | Prüfen: `grep -c "part-of: bikini-bottom-news" k8s/*.yaml`. Beispiel für die Nutzung in einer Policy: `k8s/60-networkpolicies.yaml` (allow-waf-to-api wählt `app: api` und `app: waf`). |
| Deklarativ reproduzierbar | [x] erfüllt | `scripts/deploy.sh` legt die Namespaces an, erzeugt die Secrets und das Zertifikat und führt dann `kubectl apply -f k8s/` aus. Ein zweiter Lauf ändert nichts. | `scripts/deploy.sh`, `scripts/teardown.sh`. Messwert vom 16.11.: Abbau um 00:23:42, Neuaufbau von 00:24:40 bis 00:26:17, also rund 95 s. Danach liefen alle 16 Pods und der Rauchtest bestand 19 von 19 Prüfungen. Stabilität über Nacht: Um 03:26 Uhr liefen alle Pods in `bbn` und `bbn-monitoring` seit dem letzten Test ohne einen Neustart (restarts=0). `scripts/smoke-test.sh` bestand erneut mit 19 von 19 Prüfungen. |
| Konfiguration in ConfigMaps, sensible Daten in Secrets | [x] erfüllt | Einstellungen stehen in ConfigMaps wie `api-config`, `waf-config`, `frontend-nginx` und `prometheus-config`. Passwörter und Schlüssel stehen in den Secrets `db-credentials`, `api-keys`, `grafana-admin`, `alertmanager-config` und `bbn-tls`. Die Secrets erzeugt `deploy.sh` zufällig. Sie liegen nicht im Repository. | `k8s/20-api.yaml` (ConfigMap und `secretKeyRef`), `scripts/deploy.sh`. Prüfen: `kubectl -n bbn get configmap api-config -o yaml` zeigt kein Passwort. |
| Eigener Namespace, getrennt vom Monitoring | [x] erfüllt | Die Anwendung läuft in `bbn`. Das Monitoring läuft in `bbn-monitoring`. Lasttests laufen in `bbn-loadtest`. In kube-system wird nichts angelegt. | `k8s/00-namespaces.yaml`, `loadtests/k8s/00-namespace.yaml`. Prüfen: `kubectl get ns` |

## Lasttests (12 Punkte)

Alle Tests laufen als Kubernetes-Job im Namespace `bbn-loadtest`.
Das Ziel ist Traefik auf Port 443 mit TLS, also derselbe Weg wie im Browser.
Das Werkzeug ist k6 1.2.3.
Für 1000 Anfragen mit 5 MB kommt der eigene Generator `loadtests/loadgen/loadgen.mjs` zum Einsatz.
Start eines Tests: `loadtests/run.sh <szenario>`.
Die Werte unten sind der Endstand vom 16.11.2026 nach dem kompletten Neuaufbau.
Zu jedem Lauf gibt es eine Datei `.json` (Auswertung) und eine Datei `.log` (Ausgabe des Werkzeugs).

### Web-Endpunkt zum Anzeigen der Webseite (GET /)

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| 10 parallele Anfragen, 0 s Ramp-up | [x] erfüllt | Szenario `web_10_0s`. | `loadtests/results/web_10_0s-20261116-002650.json`. 10 Anfragen, Fehlerquote 0 %, p50 5,75 ms, p95 11,97 ms, max 12,4 ms. |
| 100 parallele Anfragen, 1 s Ramp-up | [x] erfüllt | Szenario `web_100_1s`. | `loadtests/results/web_100_1s-20261116-002705.json`. 100 Anfragen, Fehlerquote 0 %, p50 1,76 ms, p95 2,19 ms, max 3,34 ms. |
| 1000 parallele Anfragen, 5 s Ramp-up | [x] erfüllt | Szenario `web_1000_5s`. | `loadtests/results/web_1000_5s-20261116-002716.json`. 1000 Anfragen, Fehlerquote 0 %, p50 1,38 ms, p95 2,52 ms, max 27,58 ms. |
| 1000 parallele Anfragen, 1 s Ramp-up | [x] erfüllt | Szenario `web_1000_1s`. | `loadtests/results/web_1000_1s-20261116-002732.json`. 1000 Anfragen, Fehlerquote 0 %, p50 372,13 ms, p95 618,1 ms, max 681,51 ms. |
| 1000 Anfragen pro Minute über 10 Minuten | [x] erfüllt | Szenario `web_rate_1000rpm_10m` mit fester Rate. | `loadtests/results/web_rate_1000rpm_10m-20261116-004044.json`. 10001 Anfragen in 600 s (16,67 je Sekunde), Fehlerquote 0 %, p95 2,17 ms, max 6,06 ms, 0 verworfene Iterationen. |

### Daten verarbeitender Endpunkt

Normale Anfragen gehen an `POST /api/leserbriefe` mit rund 1 kB JSON.
Sie laufen über die WAF mit voller Regelprüfung.
Die Anfragen mit 5 MB gehen an `POST /api/media` mit genau 5.242.880 Bytes.

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| 10 parallel, 0 s Ramp-up, normale Requests | [x] erfüllt | Szenario `data_10_0s`. | `loadtests/results/data_10_0s-20261116-002745.json`. 10 Anfragen, Fehlerquote 0 %, p50 28,32 ms, p95 38,78 ms, max 39,03 ms. |
| 100 parallel, 1 s Ramp-up, normale Requests | [x] erfüllt | Szenario `data_100_1s`. | `loadtests/results/data_100_1s-20261116-002756.json`. 100 Anfragen, Fehlerquote 0 %, p50 7,43 ms, p95 9,48 ms, max 11,19 ms. |
| 1000 parallel, 5 s Ramp-up, normale Requests | [x] erfüllt | Szenario `data_1000_5s`. | `loadtests/results/data_1000_5s-20261116-002806.json`. 1000 Anfragen, Fehlerquote 0 %, p50 6,31 ms, p95 10,24 ms, max 25,27 ms. Kontrolllauf nach der WAF-Korrektur: `loadtests/results/data_1000_5s-20261116-011124.json`, ebenfalls 0 % Fehler, p95 15,48 ms. |
| 10 parallel, 0 s Ramp-up, 5 MB Body | [x] erfüllt | Szenario `data5mb_10_0s` mit k6. | `loadtests/results/data5mb_10_0s-20261116-002823.json`. 10 Anfragen, Fehlerquote 0 %, p50 207,3 ms, p95 231,64 ms, max 234,41 ms. |
| 100 parallel, 1 s Ramp-up, 5 MB Body | [x] erfüllt | Szenario `data5mb_100_1s` mit k6. | `loadtests/results/data5mb_100_1s-20261116-002834.json`. 100 Anfragen, Fehlerquote 0 %, p50 1199,19 ms, p95 1621,39 ms, max 1896,52 ms. Kontrolllauf: `loadtests/results/data5mb_100_1s-20261116-011155.json`. |
| 1000 parallel, 5 s Ramp-up, 5 MB Body, Abweisung mit 429 erlaubt | [x] erfüllt | Szenario `data5mb_1000_5s_allow429` mit loadgen. Der Test zählt 201 und 429 als gültig. Es trat kein 429 auf. Die API kann über `MAX_PARALLEL_UPLOADS` mit 429 abweisen, der Standard ist 0 und damit aus. | `loadtests/results/data5mb_1000_5s_allow429-20261116-002848.json`. 1000 von 1000 mit Status 201, p50 23118,9 ms, p95 25826,56 ms, max 26447,23 ms, Gesamtdauer 27,5 s, 1525,28 MBit/s. Am 21.11. mit vollständiger Antwortprüfung wiederholt: `loadtests/results/data5mb_1000_5s_allow429-20261121-134746.json`, 1000 von 1000 mit 201, 0 Fehler, p95 23795,66 ms. |
| 1000 parallel, 5 s Ramp-up, 5 MB Body, alle ordnungsgemäß beantwortet | [x] erfüllt | Szenario `data5mb_1000_5s_strict` mit loadgen. Nur Status 201 zählt. | `loadtests/results/data5mb_1000_5s_strict-20261116-003154.json`. 1000 von 1000 mit Status 201, 0 Fehler, p50 18516,14 ms, p95 20683,01 ms, max 22023,65 ms, Gesamtdauer 22,93 s, 1829,4 MBit/s. Kontrolllauf: `loadtests/results/data5mb_1000_5s_strict-20261116-011224.json` mit 1000 von 1000. Nach der Korrektur 5 fehlerfreie strenge Läufe hintereinander, dazu 2 fehlerfreie Läufe der Variante mit erlaubtem 429. Am 21.11. mit vollständiger Antwortprüfung (ID, Größe, Prüfsumme) wiederholt: `loadtests/results/data5mb_1000_5s_strict-20261121-134718.json`, 1000 von 1000, 0 Fehler, p95 18883,68 ms. |

Die ersten Versuche des strengen 5-MB-Tests sind gescheitert.
Der erste Versuch brachte 941 von 1000 Antworten mit 201.
Der zweite Versuch brachte nur 6 von 1000.
Diese Läufe liegen unter `loadtests/results/entwicklung/`.
Die Ursachen und die Lösung stehen in `docs/TESTPROTOKOLL.md` (Abschnitt 3).

Zusätzlich gemessen wurde der langlaufende Endpunkt `POST /api/reports/weekly`.
Die Dateien heißen `loadtests/results/report_10_parallel-<n>replicas-lauf<k>.json` und `loadtests/results/report_sustained-20261116-010731.json`.

## Verfügbarkeit (8 Punkte)

Die Ausfalltests liefen am 15.11.2026 zwischen 23:40 und 23:57.
Gemessen wurde mit `scripts/probe.sh` von wikub20v über Traefik.
Rolling Update und Rollback wurden am 16.11.2026 auf dem Endstand wiederholt.
Die Abläufe und Messwerte aller Ausfalltests stehen in `docs/TESTPROTOKOLL.md` (Abschnitte 6 und 7).

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| Ausfall eines Frontend-Webservers stört die Verfügbarkeit nicht | [x] erfüllt | Das Frontend läuft mit 2 Replicas, topologySpreadConstraints und PodDisruptionBudget. Der Service verteilt nur an bereite Pods. | `k8s/30-frontend.yaml`. Prüfen: `scripts/probe.sh 40 / 0.1` (Abstand aus den gezählten Anfragen abgeleitet, der Originalaufruf wurde nicht gesichert) und parallel `kubectl -n bbn delete pod <frontend-pod> --grace-period=0 --force`. Messwert: 349 von 349 Anfragen mit 200 in 40 s. Der Ersatz-Pod lief nach 5 s. Zusätzlich am 21.11.: geplanter Ausfall des ganzen Workers wikub22v mit `kubectl drain`, dabei 697 von 697 Aufrufen der Startseite und 684 von 684 Aufrufen von `/api/articles` mit 200 (`docs/TESTPROTOKOLL.md`, Abschnitt 16). |
| Ausfall des Backends wird im Monitoring angezeigt | [x] erfüllt | Die Regel `ApiNichtVerfuegbar` meldet, wenn kein API-Pod mehr antwortet. | `k8s/91-prometheus.yaml`. Prüfen: `kubectl -n bbn scale deployment api --replicas=0`, dann `https://alerts.bikini-bottom.test/` öffnen. Messwert: pending nach rund 30 s, firing nach rund 60 s, Meldung critical um 23:46:12, Entwarnung um 23:46:42. Bildschirmfoto: `docs/screenshots/02-alert-inbox.png`. |
| Frontend zeigt bei Backend-Ausfall eine passende Fehlermeldung | [x] erfüllt | Die Seite lädt weiter mit Status 200. Die WAF antwortet für die API mit 503 und JSON `backend_unavailable`. Das Frontend zeigt ein rotes Banner mit dem Text „Die Redaktion ist gerade nicht erreichbar (Backend-Ausfall)“. | `frontend/app.js`, `k8s/40-waf.yaml`. Bildschirmfoto: `docs/screenshots/03-backend-ausfall.png`. |
| Ausfall der Datenbank wird im Monitoring angezeigt | [x] erfüllt | Die Regel `DatenbankNichtErreichbar` wertet den db-exporter aus. | `k8s/91-prometheus.yaml`, `k8s/70-db-exporter.yaml`. Prüfen: `kubectl -n bbn scale statefulset db --replicas=0`. Messwert: firing nach rund 45 s, Meldung critical um 23:47:12. |
| Frontend zeigt bei Datenbank-Ausfall eine passende Fehlermeldung | [x] erfüllt | `/api/health` liefert 503 mit `"database":"down"`. Das Frontend zeigt ein oranges Banner mit dem Text „Das Archiv ist gerade nicht erreichbar (Datenbank-Ausfall)“. Die API-Pods werden nicht bereit, aber nicht neu gestartet. Nach der Rückkehr der Datenbank waren sie nach rund 12 s wieder bereit. | `frontend/app.js`, `k8s/20-api.yaml` (Service `api-diag-svc`). Bildschirmfoto: `docs/screenshots/04-datenbank-ausfall.png`. |
| Scale-Out bei Überlastung | [x] erfüllt | Der HorizontalPodAutoscaler `api` skaliert zwischen 2 und 6 Replicas bei einem Ziel von 60 % CPU. Frontend und WAF laufen fest mit je 2 Replicas und haben keinen Autoscaler. | `k8s/20-api.yaml`. Rohdaten: `loadtests/results/report_sustained-hpa-verlauf.log`. Messwert: 01:08:01 CPU 103 % bei 2 Replicas, 01:08:11 4 Replicas, 01:08:31 6 Replicas. Lauf dazu: `loadtests/results/report_sustained-20261116-010731.json` mit 541 Anfragen und 0 Fehlern. |
| Rolling Update des Backends ohne Downtime | [x] erfüllt | Die Strategie ist RollingUpdate mit maxSurge 1 und maxUnavailable 0. Dazu kommen minReadySeconds 5 und ein geordnetes Herunterfahren der API bei SIGTERM. | `k8s/20-api.yaml`, `api/src/shutdown.js`. Prüfen: Zuerst das Image 1.1 mit `./scripts/build-images.sh 1.1` bauen und mit `./scripts/import-images.sh 1.1` verteilen. Dann `kubectl -n bbn set image deployment/api api=bbn-api:1.1` und parallel je eine Dauermessung für Lesen und Schreiben mit `scripts/probe.sh` (Abstand rund 0,1 s, Messung von vor dem Update bis nach seinem Ende). Die genauen Aufrufe der Läufe vom 15. und 16.11. wurden nicht gesichert. Aus Anzahl und Abstand ergibt sich eine Messdauer von rund zwei Minuten je Messung. Messwert vom 16.11.: Dauer 15 s, 1108 GET alle mit 200, 1071 POST alle mit 201, in der Datenbank genau 1071 neue Zeilen (von 3114 auf 4185). |
| Rollback ist dokumentiert und funktioniert | [x] erfüllt | Der Rollback läuft mit `kubectl rollout undo`. Der Ablauf steht in der README.md (Abschnitt Betrieb, Rollback). | Prüfen: `kubectl -n bbn rollout undo deployment/api`, danach `kubectl -n bbn rollout history deployment/api`. Messwert vom 16.11.: Dauer 16 s, 886 von 886 Anfragen mit 200, Version danach wieder 1.0. |

## Monitoring (7 Punkte)

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| Prometheus und Grafana laufen als Deployments im Cluster | [x] erfüllt | Prometheus v3.5.0, Grafana 12.1.1, Alertmanager v0.28.1, kube-state-metrics v2.16.0 und alert-inbox sind Deployments im Namespace `bbn-monitoring`. | `k8s/91-prometheus.yaml` bis `k8s/96-alert-inbox.yaml`. Prüfen: `kubectl -n bbn-monitoring get deploy`. Messwert: Alle 11 Scrape-Ziele waren up. |
| Liveness und Readiness für alle Services, inhaltlich verschieden | [x] erfüllt | api: Readiness `/readyz` prüft die Datenbank, Liveness `/healthz` prüft nur den Prozess. frontend: Readiness `/`, Liveness `/healthz`. waf: Readiness HTTP `/waf-healthz`, Liveness TCP. db: Readiness meldet sich mit Benutzer und Passwort an und führt `SELECT 1` aus, Liveness `pg_isready` prüft nur, ob der Server antwortet (seit 21.11., vorher prüfte auch die Readiness nur mit `pg_isready`). Die Monitoring-Dienste haben ebenfalls beide Probes. | `k8s/20-api.yaml`, `k8s/30-frontend.yaml`, `k8s/40-waf.yaml`, `k8s/10-db.yaml`. Prüfen: `grep -n -E -A3 "readinessProbe\|livenessProbe" k8s/20-api.yaml`. Beleg im Betrieb: Beim Datenbank-Ausfall wurden die API-Pods nicht bereit, aber nicht neu gestartet (restarts=0). |
| Abhängigkeiten für eine geordnete Start-Reihenfolge | [x] erfüllt | api, db-exporter und db-backup haben den initContainer `wait-for-db`. Er wartet auf `db-svc:5432`. Grafana wartet mit `wait-for-prometheus` auf Prometheus. Die WAF wartet bewusst nicht auf die API, damit sie bei einem Backend-Ausfall die Fehlermeldung liefern kann. | `k8s/20-api.yaml`, `k8s/70-db-exporter.yaml`, `k8s/80-db-backup.yaml`, `k8s/94-grafana.yaml`. Messwert: Beim Neuaufbau aus dem Nichts liefen alle 16 Pods nach rund 95 s. |
| Container-Absturz wird erkannt und angezeigt | [x] erfüllt | Die Regel `ContainerAbgestuerzt` wertet den Neustart-Zähler von kube-state-metrics aus. Die Regel `PodNeustartSchleife` meldet wiederholte Neustarts. | `k8s/91-prometheus.yaml`. Messwert: Nach `kill -9` des API-Prozesses (Exit-Code 137) war der Alert nach rund 50 s firing. Die Meldung kam um 23:44:12 in der Alert-Inbox an. |
| Abgestürzter Container wird automatisch neu gestartet | [x] erfüllt | Das Kubelet startet den Container neu. Ein gelöschter Pod wird vom Deployment ersetzt. | Messwert: Neustart nach rund 3 s, danach restarts=1. Währenddessen 425 von 425 Anfragen auf `/api/articles` mit 200. Prüfen: `kubectl -n bbn get pods` (Spalte RESTARTS). |
| Überwachungslimits sind konfiguriert | [x] erfüllt | Es gibt 28 Alert-Regeln in 6 Gruppen. Beispiele: `CpuHoch` ab 75 % (warning) und 90 % (critical) des Limits, `SpeicherHoch` ab 80 % und 92 % des Limits. Dazu kommen Regeln für Ingress-Fehler, Latenz, Datenbankverbindungen und das Backup. | `k8s/91-prometheus.yaml` (ConfigMap `alert-rules`). Prüfen: `grep -c "alert: " k8s/91-prometheus.yaml` ergibt 28. Messwert: `promtool check config` war erfolgreich. |
| Benachrichtigungen bei Überschreitung | [~] teilweise | Der Alertmanager sendet jede Meldung per Webhook an den eigenen Dienst alert-inbox. Dieser zeigt die Meldungen unter `https://alerts.bikini-bottom.test/` an. Ein externer Kanal (Slack oder Discord) ist über `ALERT_WEBHOOK_URL` vorbereitet. Er wurde nicht eingerichtet und nicht getestet. | `scripts/alertmanager.yml.tmpl`, `scripts/deploy.sh`, `k8s/92-alertmanager.yaml`, `k8s/96-alert-inbox.yaml`, `alert-inbox/src/server.js`. Real eingegangen: ContainerAbgestuerzt (warning), ApiNichtVerfuegbar (critical, firing und resolved), DatenbankNichtErreichbar (critical), Ingress5xx (warning und critical). Bildschirmfoto vom 21.11.: `docs/screenshots/02-alert-inbox.png` zeigt `ApiNichtVerfuegbar` als firing (13:52:42) und resolved (13:54:57) sowie ältere Meldungen. Messwert: `amtool check-config` war erfolgreich. |

## Security (7 Punkte)

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| Dienste sind sinnvoll in Netzen isoliert | [x] erfüllt | Anwendung und Monitoring liegen in getrennten Namespaces. In beiden gilt zuerst ein Verbot für allen eingehenden Verkehr. Die Datenbank ist nur für api, db-exporter und db-backup erreichbar. Die API nimmt Anfragen nur von der WAF an. Prometheus darf zusätzlich die Metriken von api und db-exporter abrufen. | `k8s/60-networkpolicies.yaml`, `k8s/98-monitoring-networkpolicies.yaml`. Prüfen: `kubectl -n bbn get networkpolicy`. Aktive Prüfung am 16.11. um 03:27 Uhr: Alle 12 Verbindungsversuche verhielten sich wie erwartet. Die Ergebnisse stehen in der Tabelle unter dieser Kriterientabelle. |
| Kommunikation mit Endpunkten ist SSL-verschlüsselt | [x] erfüllt | Traefik terminiert TLS mit einem selbstsignierten Zertifikat aus dem Secret `bbn-tls`. Die Ingresse für die Inhalte hängen nur am Entrypoint websecure. Eigene Ingresse am Entrypoint web leiten HTTP mit 301 auf HTTPS um. | `k8s/50-ingress.yaml`, `k8s/97-monitoring-ingress.yaml`, `scripts/deploy.sh`. Prüfen: `./scripts/smoke-test.sh` (Zeile HTTP wird auf HTTPS umgeleitet, Status 301). |
| Geheimnisse sind nicht in ConfigMaps oder `docker inspect` sichtbar | [x] erfüllt | Alle Passwörter und Schlüssel stehen in Secrets. Die Container lesen sie über `secretKeyRef` oder als eingebundene Datei. In Dockerfiles und ConfigMaps stehen keine Geheimnisse. | `k8s/10-db.yaml`, `k8s/20-api.yaml`, `k8s/94-grafana.yaml`, `scripts/deploy.sh`. Prüfen: `kubectl -n bbn get configmap -o yaml` enthält kein Passwort. `kubectl -n bbn get secret` zeigt db-credentials, api-keys und bbn-tls. |
| Keine unnötigen Ports exponiert | [x] erfüllt | Alle Services sind vom Typ ClusterIP. Es gibt keine NodePorts. Von außen sind nur 443 und 80 (Umleitung) über Traefik erreichbar. `/metrics` ist von außen gesperrt. | Prüfen: `grep -n -E "type: NodePort\|hostPort:\|hostNetwork:" k8s/*.yaml` findet nichts. `./scripts/smoke-test.sh` (Zeile Metriken sind von außen gesperrt, Status 404). |
| Zusätzliche Maßnahmen wie Read-Only-Dateisystem oder Capabilities | [x] erfüllt | Alle Container setzen `capabilities drop ALL`, `allowPrivilegeEscalation: false` und seccomp `RuntimeDefault`. `readOnlyRootFilesystem: true` gilt überall außer bei der WAF. Das WAF-Image schreibt beim Start seine Konfiguration nach `/etc/nginx`. Das wurde ausprobiert und ist im Manifest begründet. | `k8s/40-waf.yaml` (Kommentar bei `readOnlyRootFilesystem: false`), alle anderen Manifeste mit Containern. Prüfen: `grep -n "readOnlyRootFilesystem" k8s/*.yaml` |
| Netzwerkisolation über NetworkPolicies | [x] erfüllt | Namespace `bbn`: default-deny-ingress, allow-ingress-to-frontend, allow-ingress-to-waf, allow-waf-to-api, allow-db-clients, allow-monitoring-scrape und db-deny-egress. Namespace `bbn-monitoring`: default-deny-ingress und 5 Erlaubnisregeln. | `k8s/60-networkpolicies.yaml`, `k8s/98-monitoring-networkpolicies.yaml`. Prüfen: `kubectl get networkpolicy -A`. Aktive Prüfung am 16.11. um 03:27 Uhr: 12 von 12 Erwartungen trafen zu (3 Verbindungen offen, 9 blockiert). Die Ergebnisse stehen in der Tabelle unter dieser Kriterientabelle. |
| Container laufen als Non-Root-User | [x] erfüllt | Alle Pods setzen `runAsNonRoot: true`. api und alert-inbox laufen mit uid 1000, frontend und waf mit uid 101, postgres mit uid 70. Die Dockerfiles setzen zusätzlich `USER`. | `api/Dockerfile`, `frontend/Dockerfile`, `alert-inbox/Dockerfile`, `k8s/`. Prüfen: `grep -n -E "runAsNonRoot\|runAsUser" k8s/*.yaml` |

### Aktive Prüfung der NetworkPolicies

Die Prüfung lief am 16.11.2026 um 03:27 Uhr.
Kurzlebige busybox-Pods mit bestimmten Labels versuchten per `nc -z` eine TCP-Verbindung.
Alle 12 Erwartungen trafen zu.

| Nr. | Quelle (Namespace) | Label der Quelle | Ziel | Ergebnis |
|---|---|---|---|---|
| 1 | bbn | app=api | db-svc:5432 | offen (erlaubt) |
| 2 | bbn | app=frontend | db-svc:5432 | blockiert |
| 3 | bbn | app=waf | db-svc:5432 | blockiert |
| 4 | bbn | app=fremd | db-svc:5432 | blockiert |
| 5 | bbn-loadtest | app=fremd | db-svc:5432 | blockiert |
| 6 | bbn | app=waf | api-svc:3000 | offen (erlaubt) |
| 7 | bbn | app=frontend | api-svc:3000 | blockiert |
| 8 | bbn-loadtest | app=fremd | api-svc:3000 | blockiert |
| 9 | bbn-loadtest | app=fremd | frontend-svc:8080 | blockiert |
| 10 | bbn-loadtest | app=fremd | waf-svc:8080 | blockiert |
| 11 | bbn-loadtest | app=fremd | prometheus-svc.bbn-monitoring:9090 | blockiert |
| 12 | bbn-monitoring | app=grafana | prometheus-svc:9090 | offen (erlaubt) |

Hinweis zur Einordnung: Die Policies entscheiden nach Labels.
Wer im Namespace `bbn` Pods anlegen darf, kann ein erlaubtes Label setzen.
Der Schutz wirkt also gegen andere Pods und Namespaces, nicht gegen Personen mit Schreibrechten im Namespace.

## Sonstiges (4 Punkte)

| Kriterium | Status | Umsetzung | Nachweis |
|---|---|---|---|
| Web-Application-Firewall | [x] erfüllt | Vor der API steht das Image owasp/modsecurity-crs (Nginx mit ModSecurity und Core Rule Set 4), per Digest festgelegt. Die Regeln blockieren (Paranoia 1, Schwelle 5). Für die eine Adresse `/api/media` ist ModSecurity ausgeschaltet, damit große Uploads als Datenstrom durchlaufen. | `k8s/40-waf.yaml`. Prüfen: `./scripts/smoke-test.sh` (Zeilen WAF blockt Cross-Site-Scripting und WAF blockt SQL-Injection, jeweils Status 403). Der Leserbrief-Lasttest mit 1000 Anfragen wurde nicht fälschlich blockiert. |
| Sicherheitsscan der eigenen Images durchgeführt und dokumentiert | [x] erfüllt | Trivy 0.67.2 hat die drei eigenen Images als docker-save-Archiv geprüft. Es gibt einen Scan vor und einen Scan nach der Härtung. | `docs/security-scans/vorher/` (erster Scan), `docs/security-scans/` (zweiter Scan), jeweils `bbn-api_1.0`, `bbn-frontend_1.0` und `bbn-alert-inbox_1.0` als `.txt` und `.json`. Erster Scan: bbn-api und bbn-alert-inbox je HIGH 10, bbn-frontend CRITICAL 1 und HIGH 56. |
| Der Scan findet keine kritischen Schwachstellen | [x] erfüllt | Die Dockerfiles führen `apk upgrade --no-cache` aus. npm, npx, corepack und yarn sind aus den Laufzeit-Images entfernt. curl ist aus dem Frontend-Image entfernt. | `docs/security-scans/bbn-api_1.0.json`, `docs/security-scans/bbn-frontend_1.0.json`, `docs/security-scans/bbn-alert-inbox_1.0.json`. Zweiter Scan: alle drei Images CRITICAL 0, HIGH 0, MEDIUM 0, LOW 0. Am 21.11.2026 wurden die drei finalen Images (dieselben Archive wie in `images/`) erneut mit Trivy 0.67.2 gescannt: 0 kritische und 0 hohe Lücken. bbn-frontend hat keine Befunde, bbn-api und bbn-alert-inbox je 6 mittlere und 4 niedrige, die seit dem 16.11. neu in der Schwachstellen-Datenbank stehen. Berichte mit Image-ID: `docs/security-scans/final/`. |
| Automatisiertes Datenbank-Backup | [x] erfüllt | Der CronJob `db-backup` läuft täglich um 03:00 Uhr (Europe/Berlin). Er schreibt mit `pg_dump -Fc` auf das eigene PVC `db-backup` und hebt Sicherungen 7 Tage auf. Das Backup-Volume lag auf einem anderen Node als die Datenbank. Die vollständige Rücksicherung in eine Testdatenbank wurde getestet und bestanden. Verbleibende Grenze: Eine Rücksicherung über die produktive Datenbank (Überschreiben im laufenden Betrieb) wurde nicht getestet. | `k8s/80-db-backup.yaml`. Prüfen: `kubectl -n bbn create job db-backup-manuell --from=cronjob/db-backup`. Messwert: Der manuelle Lauf war in wenigen Sekunden fertig, Datei `bbn-20261115-225721.dump` mit 86,5 kB. Die Probe mit `pg_restore -l` zeigte 24 Einträge. Darunter sind die Daten der Tabellen articles, leserbriefe und media und 3 Indizes. Geplanter Lauf am 16.11.: Der CronJob lief um 03:00 Uhr (Europe/Berlin) von selbst (Job `db-backup-29913240`, Status Complete nach 8 s). Datei `bbn-20261116-020005.dump` mit 129,1 kB. Der Zeitstempel im Dateinamen ist in UTC. Rücksicherung am 16.11. um 03:28 Uhr: Ein manueller Backup-Lauf schrieb `bbn-20261116-022810.dump` mit 129,2 kB. Danach wurde die Sicherung mit `pg_restore --no-owner` in die neu angelegte Testdatenbank `restoretest` auf demselben Server zurückgespielt. Dazu diente ein Hilfs-Pod mit dem Label `app=db-backup` und dem Image postgres:16-alpine. Er liest das PVC `db-backup`. Zeilenzahlen in `restoretest` für articles, leserbriefe und media: 24, 4189 und 4315. Das ist identisch mit der Originaldatenbank (24, 4189 und 4315). Die Volltextsuche nach „Qualle“ lieferte in `restoretest` 2 Treffer. Der Suchindex funktioniert also nach der Rücksicherung. Die Testdatenbank wurde danach wieder gelöscht. |

## Offene Punkte und bekannte Grenzen

Kein Kriterium ist vollständig offen.
Die folgenden Punkte gelten nur eingeschränkt oder wurden nicht getestet.

1. **Images ohne Registry.** Die drei eigenen Images liegen in keiner Registry, sondern als Dateien im GitHub-Release v1.0. Sie werden auf wikub20v geladen oder gebaut und auf alle 4 Nodes importiert. Die Manifeste nutzen deshalb `imagePullPolicy: Never`. Ohne `import-images.sh` startet der Stack nicht.
2. **Externer Benachrichtigungskanal fehlt.** Meldungen kommen nur in der Alert-Inbox im Cluster an. Ein Webhook für Slack oder Discord ist vorbereitet, aber nicht eingerichtet und nicht getestet. Fällt das Monitoring selbst aus, erfährt es niemand.
3. **WAF ohne schreibgeschütztes Dateisystem.** Die WAF ist der einzige Container mit `readOnlyRootFilesystem: false`. Alle anderen Härtungen gelten auch für die WAF.
4. **Rücksicherung über die produktive Datenbank nicht getestet.** Der geplante Lauf um 03:00 Uhr ist belegt. Die Rücksicherung in die Testdatenbank `restoretest` hat funktioniert, mit gleichen Zeilenzahlen wie im Original. Nicht getestet bleibt das Überschreiben der produktiven Datenbank im laufenden Betrieb.
5. **Datenbank ohne Replikat.** Die Datenbank ist eine Einzelinstanz. Ihr Volume vom Typ local-path ist an einen Node gebunden. Fällt dieser Node aus, steht die API bis zu seiner Rückkehr.
6. **Nur geplanter Node-Ausfall getestet.** Am 21.11. wurde der Worker wikub22v mit `kubectl drain` geleert, ohne einen einzigen Fehler (Abschnitt 16 im Testprotokoll). Ein plötzlicher Ausfall eines Nodes wurde nicht getestet, ebenso nicht der Ausfall des Nodes mit der Datenbank.
7. **Traefik ist eine Einzelinstanz.** Traefik gehört zu k3s und wird nicht verändert. Sein Lesezeitlimit von 60 s begrenzt die Dauer großer Uploads.
8. **Autoscaler nur für die API.** Frontend und WAF laufen fest mit je 2 Replicas.
9. **Grafana-Dashboards nur teilweise im Browser geprüft.** Die Dashboards BBN Übersicht, BBN API und BBN Ressourcen wurden geladen und Grafana meldet sich gesund. Alle Abfragen der Panels wurden über die Grafana-API ausgelesen und gegen Prometheus ausgeführt: 65 Abfragen lieferten Daten, keine war fehlerhaft, 4 waren zu Recht leer (keine aktiven Alerts, keine Neustarts, zum Zeitpunkt dieser Prüfung noch kein Backup-Lauf seit dem Neuaufbau). Am 20.11.2026 wurden BBN Übersicht und BBN API während eines Lasttests im Browser kontrolliert, die Panels zeigten Daten (`docs/TESTPROTOKOLL.md`, Abschnitt 15). Das vierte Dashboard BBN Kompakt nutzt dieselben Abfragen und wurde noch nicht im Browser angesehen.
10. **Messprotokolle der Ausfalltests.** Die Rohausgaben von `scripts/probe.sh` liegen nicht als eigene Dateien im Projekt. Die Werte stehen in `docs/TESTPROTOKOLL.md` und lassen sich mit den genannten Befehlen nachmessen.
11. **Mittlere und niedrige Befunde im Scan.** Der letzte Scan vom 21.11. findet keine kritischen und keine hohen Lücken. In bbn-api und bbn-alert-inbox stehen je 6 mittlere und 4 niedrige Befunde im Basis-Image.
12. **Namen ohne DNS.** Die Namen `*.bikini-bottom.test` brauchen einen Eintrag in `/etc/hosts` auf eine Node-IP. Das Zertifikat ist selbstsigniert, der Browser zeigt eine Warnung.
13. **Wenig Plattenplatz auf den Workern.** Die Worker haben nur 8,7 GB Platte. Ein Trivy-Lauf auf einem Node führte zu DiskPressure und zu gelöschten Images. Das DaemonSet `image-keeper` hält die eigenen Images seitdem in Benutzung. Scans gehören auf einen Rechner mit mehr Platz.
14. **Kein Git-Commit.** Der Stand wurde auf Wunsch nicht committet.
15. **NetworkPolicies entscheiden nach Labels.** Die aktive Prüfung vom 16.11. bestätigte alle 12 Erwartungen. Wer im Namespace `bbn` Pods anlegen darf, kann aber ein erlaubtes Label setzen. Der Schutz wirkt gegen andere Pods und Namespaces, nicht gegen Personen mit Schreibrechten im Namespace.
16. **Webhook der alert-inbox von außen erreichbar.** Der Ingress `alerts.bikini-bottom.test` leitet alle Pfade an die alert-inbox weiter, also auch `/webhook`. Von außen ließen sich damit gefälschte Meldungen einliefern. Abhilfe wäre, `/webhook` am Ingress zu sperren oder mit einem Token abzusichern.
