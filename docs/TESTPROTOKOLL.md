# Testprotokoll Bikini Bottom News

Gruppe 2, HTW Berlin, IT-Infrastrukturen bei Prof. Witt.

Dieses Protokoll beschreibt alle Tests, die wirklich ausgeführt wurden. Alle Tests liefen am 15.11.2026 und am 16.11.2026 auf Cluster 2. Jede Zahl stammt aus den Rohdaten unter `loadtests/results/` und `docs/security-scans/` oder aus den Mitschriften der Testläufe. Was nicht getestet wurde, steht in Abschnitt 13.

## 1. Testumgebung und Messmethode

### 1.1 Umgebung

| Merkmal | Wert |
|---|---|
| Cluster | 4 Nodes, wikub20v bis wikub23v |
| Rollen | wikub20v ist Control Plane mit Taint NoSchedule. wikub21v, wikub22v und wikub23v sind Worker. |
| Ausstattung je Node | 2 CPU, 4 GB RAM, 8,7 GB Platte |
| Kubernetes | k3s v1.36.4 |
| Ingress | Traefik 3.7.8, ein einzelner Pod auf wikub20v, von uns nicht verändert |
| Namespaces | `bbn` (Anwendung), `bbn-monitoring` (Überwachung), `bbn-loadtest` (nur während der Lasttests) |
| Stand der Anwendung | Images in Version 1.0. Die Pflicht-Lasttests in Abschnitt 2 liefen mit den gehärteten Images nach dem kompletten Neuaufbau. Die Tests vom 15.11. liefen auf dem Stand davor. |
| Autoscaler | HPA `api` mit mindestens 2 und höchstens 6 Replicas, Ziel 60 % CPU bezogen auf den Request von 150m |

### 1.2 Weg der Anfragen

Die Lasttests laufen als Kubernetes-Job im Namespace `bbn-loadtest` auf einem Worker. Das Ziel ist der Service von Traefik im Namespace `kube-system` (ClusterIP, Port 443, TLS). Der Host-Header und der TLS-Servername sind `news.bikini-bottom.test`. Die Anfragen nehmen damit denselben Weg wie ein Browser.

```mermaid
flowchart LR
  L[Lastgenerator im Namespace bbn-loadtest] --> T[Traefik Port 443 mit TLS]
  T --> F[Frontend]
  T --> W[WAF]
  W --> A[API]
  A --> D[(PostgreSQL)]
```

Die Startseite `GET /` geht von Traefik direkt an das Frontend. Alle Adressen unter `/api` gehen von Traefik über die WAF an die API. Die normalen Datenanfragen durchlaufen dabei die volle Regelprüfung der WAF. Für `/api/media` ist ModSecurity ausgeschaltet, die Begründung steht in Abschnitt 3.

Die Ausfalltests und die Update-Tests messen mit `scripts/probe.sh` von wikub20v aus. Das Skript ruft eine Adresse mit curl in kurzen Abständen über eine Node-IP auf (Standard 0,2 s Abstand, Zeitlimit 10 s je Anfrage). Es zählt die Statuscodes und meldet jeden Statuswechsel mit Uhrzeit.

Die kubectl-Befehle in diesem Protokoll sind verkürzt wiedergegeben. Sie gelten für den Namespace `bbn` und brauchen dort die Option `-n bbn`.

### 1.3 Werkzeuge

| Werkzeug | Einsatz | Grund |
|---|---|---|
| k6 1.2.3 | Alle Szenarien außer 1000 x 5 MB | Verbreitetes Werkzeug, Szenarien sind als Code im Projekt nachvollziehbar (`loadtests/k6/`). |
| loadgen (`loadtests/loadgen/loadgen.mjs`, Node.js) | Die beiden Szenarien mit 1000 x 5 MB | Bei k6 hält jede der 1000 VUs eine eigene Kopie der Nutzlast. Das sprengt den RAM eines Workers mit 4 GB. |
| `scripts/probe.sh` | Ausfall, Rolling Update, Rollback | Dauermessung mit curl, zählt Statuscodes. |
| `scripts/smoke-test.sh` | Funktionsprüfung von außen | 19 Prüfungen mit curl über Traefik. Ausgeführt nach dem kompletten Neuaufbau und zuletzt am 16.11. um 03:26 Uhr (Abschnitt 9). |

Auf wikub20v ist ein Webproxy gesetzt. `scripts/smoke-test.sh` nutzt deshalb jetzt wie `scripts/probe.sh` die curl-Option `--noproxy`. Beide Skripte prüfen damit auch auf wikub20v direkt gegen den Cluster.

Der eigene Generator benutzt einen einzigen gemeinsamen Puffer von 5 MB für alle Anfragen. Er schreibt den Puffer in Stücken von 64 kB und achtet dabei auf den Sendepuffer des Sockets. Die gemessene Speicherspitze des Generators lag bei rund 309 MB. Die Rohwerte der sieben bestandenen Läufe liegen zwischen 307,74 MB und 309,66 MB (Feld `speicherSpitzeMB`).

Gestartet wird jeder Lasttest mit `loadtests/run.sh <szenario>`. Das Skript legt den Namespace an, startet den Job, wartet auf das Ende und schreibt Log und JSON-Auswertung nach `loadtests/results/`. Der Dateiname besteht aus Szenario und Startzeit. Bei den Läufen mit fester Replica-Zahl steht im Dateinamen statt der Startzeit die Replica-Zahl und zum Teil die Nummer des Laufs.

### 1.4 Umsetzung von „N parallele Anfragen mit Ramp-up“

Die Vorgabe „N parallele Anfragen mit Ramp-up R“ ist so umgesetzt: N Clients starten gleichmäßig verteilt über R Sekunden. Jeder Client stellt genau eine Anfrage.

In k6 steht das in `loadtests/k6/lib/scenarios.js`:

- Der Executor ist `per-vu-iterations` mit `vus = N` und `iterations = 1`. Es entstehen also immer genau N Anfragen.
- k6 initialisiert alle N VUs vor dem Start.
- Jede VU wartet vor ihrer Anfrage `(Index / N) * R` Sekunden. Der Index läuft von 0 bis N minus 1.
- Bei R = 0 gehen alle N Anfragen im selben Augenblick hinaus.
- Jede VU hat eine eigene Verbindung. Die Anfragen teilen sich keine Keep-Alive-Verbindung.
- Die Wartezeit zählt nicht zur gemessenen Antwortzeit (`http_req_duration`).

Der Executor `ramping-vus` wurde bewusst nicht verwendet. Dort läuft jede gestartete VU in einer Schleife weiter. Bei schnellen Antworten entstehen dann mehr als N Anfragen, und die Zahl hängt von der Antwortzeit ab.

Der Generator loadgen arbeitet nach derselben Regel. Anfrage i startet zum Zeitpunkt `i / N * R`. Jede Anfrage bekommt eine eigene Verbindung ohne Keep-Alive. Im bestandenen Lauf waren laut Rohdaten bis zu 1000 Anfragen gleichzeitig offen (`maxGleichzeitig: 1000`).

Die beiden Szenarien mit fester Rate benutzen den Executor `constant-arrival-rate`. Für die Webseite sind das 1000 Anfragen je Minute über 10 Minuten. Für den Wochenrückblick sind es 3 Anfragen je Sekunde über 3 Minuten.

### 1.5 Wann gilt ein Test als bestanden

| Gruppe | Endpunkt | Erlaubter Status | Zeitlimit je Anfrage |
|---|---|---|---|
| web | `GET /` | 200 | 120 s |
| data | `POST /api/leserbriefe`, rund 1 kB JSON | 201 | 120 s |
| data5mb | `POST /api/media`, 5.242.880 Bytes | 201, in der Variante allow429 auch 429 | 300 s |
| report | `POST /api/reports/weekly` | 200 | 120 s |

Ein k6-Lauf ist nur bestanden, wenn keine einzige Anfrage scheitert (`http_req_failed: rate==0`) und alle Prüfungen stimmen (`checks: rate==1`). Ein Lauf von loadgen ist nur bestanden, wenn alle N Anfragen einen erlaubten Status bekommen. Bis zum 20.11. wertete loadgen nur den Status aus. Seit dem 21.11. liest es jede Antwort vollständig und zählt eine 201-Antwort nur, wenn sie eine ID, die gesendete Größe und eine Prüfsumme bestätigt. Ein Abbruch vor dem Ende der Antwort zählt als Fehler. Die Perzentile von loadgen folgen dem Verfahren „nearest rank“. Die Dauer zählt dort vom Absenden bis zum letzten Byte der Antwort.

Die Zeitangaben in den Dateinamen sind Ortszeit. Das Feld `zeitpunkt` in den JSON-Dateien ist UTC, also eine Stunde früher.

## 2. Die 12 Pflicht-Lasttests auf dem Endstand

Zeitraum: 16.11.2026, 00:26 bis 01:13. Die Suite lief nach dem kompletten Neuaufbau mit den gehärteten Images. Der HPA war aktiv mit mindestens 2 Replicas. Während der gesamten Abschluss-Suite gab es keinen Neustart eines Pods.

Alle Rohdaten dieses Abschnitts liegen in `loadtests/results/`. Zu jeder JSON-Datei gibt es ein gleichnamiges Log.

### 2.1 Webseite (`GET /`, k6)

| Nr. | Szenario | Anfragen | Ergebnis | Fehlerquote | p50 | p95 | p99 | max | Rohdatendatei |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 10 parallel, Ramp-up 0 s | 10 | bestanden | 0 % | 5,75 ms | 11,97 ms | 12,31 ms | 12,4 ms | `web_10_0s-20261116-002650.json` |
| 2 | 100 parallel, Ramp-up 1 s | 100 | bestanden | 0 % | 1,76 ms | 2,19 ms | 2,27 ms | 3,34 ms | `web_100_1s-20261116-002705.json` |
| 3 | 1000 parallel, Ramp-up 5 s | 1000 | bestanden | 0 % | 1,38 ms | 2,52 ms | 6,47 ms | 27,58 ms | `web_1000_5s-20261116-002716.json` |
| 4 | 1000 parallel, Ramp-up 1 s | 1000 | bestanden | 0 % | 372,13 ms | 618,1 ms | 645,55 ms | 681,51 ms | `web_1000_1s-20261116-002732.json` |
| 5 | 1000 Anfragen je Minute über 10 Minuten | 10001 | bestanden | 0 % | 1,74 ms | 2,17 ms | 2,56 ms | 6,06 ms | `web_rate_1000rpm_10m-20261116-004044.json` |

Zu Test 5: Es waren 10001 Anfragen in 600 s, das sind 16,67 Anfragen je Sekunde. k6 hat 0 Iterationen verworfen. Die Rate wurde also durchgehend gehalten.

Zu Test 4: 1000 Anfragen in einer Sekunde sind die härteste Last für die Startseite. Die Antwortzeiten steigen deutlich (p50 372,13 ms), es scheitert aber keine Anfrage.

### 2.2 Daten mit normalen Anfragen (`POST /api/leserbriefe`, k6, über die WAF)

| Nr. | Szenario | Anfragen | Ergebnis | Fehlerquote | p50 | p95 | p99 | max | Rohdatendatei |
|---|---|---|---|---|---|---|---|---|---|
| 6 | 10 parallel, Ramp-up 0 s | 10 | bestanden | 0 % | 28,32 ms | 38,78 ms | 38,98 ms | 39,03 ms | `data_10_0s-20261116-002745.json` |
| 7 | 100 parallel, Ramp-up 1 s | 100 | bestanden | 0 % | 7,43 ms | 9,48 ms | 10,79 ms | 11,19 ms | `data_100_1s-20261116-002756.json` |
| 8 | 1000 parallel, Ramp-up 5 s | 1000 | bestanden | 0 % | 6,31 ms | 10,24 ms | 15,65 ms | 25,27 ms | `data_1000_5s-20261116-002806.json` |

Jede Anfrage schreibt einen Leserbrief in die Datenbank. Die WAF hat keine dieser Anfragen fälschlich blockiert.

### 2.3 Daten mit 5 MB Request Body (`POST /api/media`, 5.242.880 Bytes)

| Nr. | Szenario | Werkzeug | Anfragen | Ergebnis | Fehlerquote | p50 | p95 | p99 | max | Rohdatendatei |
|---|---|---|---|---|---|---|---|---|---|---|
| 9 | 10 parallel, Ramp-up 0 s | k6 | 10 | bestanden | 0 % | 207,3 ms | 231,64 ms | 233,86 ms | 234,41 ms | `data5mb_10_0s-20261116-002823.json` |
| 10 | 100 parallel, Ramp-up 1 s | k6 | 100 | bestanden | 0 % | 1199,19 ms | 1621,39 ms | 1779,5 ms | 1896,52 ms | `data5mb_100_1s-20261116-002834.json` |
| 11 | 1000 parallel, Ramp-up 5 s, 429 erlaubt | loadgen | 1000 | bestanden | 0 % | 23118,9 ms | 25826,56 ms | 26125,33 ms | 26447,23 ms | `data5mb_1000_5s_allow429-20261116-002848.json` |
| 12 | 1000 parallel, Ramp-up 5 s, alle ordnungsgemäß beantwortet | loadgen | 1000 | bestanden | 0 % | 18516,14 ms | 20683,01 ms | 21438,05 ms | 22023,65 ms | `data5mb_1000_5s_strict-20261116-003154.json` |

Zu Test 11: Alle 1000 Anfragen bekamen den Status 201. Ein 429 ist nicht aufgetreten. Die Gesamtdauer war 27,5 s bei 1525,28 MBit/s. Gesendet wurden 5.242.880.000 Bytes. Die API kann über die Einstellung `MAX_PARALLEL_UPLOADS` mit 429 und `Retry-After` abweisen. Der Standardwert ist 0, die Abweisung ist also ausgeschaltet.

Zu Test 12: Alle 1000 Anfragen bekamen den Status 201, es gab 0 Fehler. Die Gesamtdauer war 22,93 s bei 1829,4 MBit/s. Bei den Läufen mit derselben Last am 15.11. skalierte der HPA von 2 auf 6 Replicas (Abschnitt 3.4).

### 2.4 Kontrollläufe nach der WAF-Korrektur

Nach der Korrektur an der WAF (Abschnitt 5) wurden drei Szenarien wiederholt. Alle drei blieben fehlerfrei.

| Szenario | Anfragen | Ergebnis | Fehlerquote | p50 | p95 | p99 | max | Rohdatendatei |
|---|---|---|---|---|---|---|---|---|
| data_1000_5s | 1000 | bestanden | 0 % | 7,1 ms | 15,48 ms | 105,27 ms | 159,78 ms | `data_1000_5s-20261116-011124.json` |
| data5mb_100_1s | 100 | bestanden | 0 % | 1209,8 ms | 1663,63 ms | 1762,91 ms | 2195,65 ms | `data5mb_100_1s-20261116-011155.json` |
| data5mb_1000_5s_strict | 1000 | bestanden | 0 % | 19030,61 ms | 22006,41 ms | 22690,91 ms | 22960,81 ms | `data5mb_1000_5s_strict-20261116-011224.json` |

Der strenge 5-MB-Kontrolllauf dauerte 23,29 s bei 1800,66 MBit/s.

## 3. Der Weg zum bestandenen 5-MB-Test

Der Test „1000 parallele Anfragen mit 5 MB“ hat nicht beim ersten Versuch funktioniert. Die Fehlversuche sind hier bewusst dokumentiert. Die Rohdaten dieses Abschnitts liegen in `loadtests/results/entwicklung/`. Die Dateinamen in den Tabellen dieses Abschnitts beziehen sich auf diesen Ordner.

### 3.1 Übersicht der drei Etappen

| Etappe | Zeit (15.11.) | Einstellung | Ergebnis | Rohdatendatei |
|---|---|---|---|---|
| 1 | 23:06 | Ausgangsstand | 941 von 1000 mit 201, 59 mit 503 | `data5mb_1000_5s_strict-20261115-230648.json` |
| 2 | 23:10 | Höchstens 16 gleichzeitig gelesene Uploads je Pod | 6 von 1000 mit 201 | `data5mb_1000_5s_strict-20261115-231028.json` |
| 3 | 23:18 | Mehr Ressourcen, tolerantere Probe, echter Datenstrom in der WAF | 1000 von 1000 mit 201 | `data5mb_1000_5s_strict-20261115-231843.json` |

### 3.2 Etappe 1: 59 Anfragen mit 503

Messwerte: 941 Anfragen mit 201, 59 mit 503. Gesamtdauer 44,31 s, p95 26403,76 ms, max 39319,15 ms.

Die Logs zeigten zwei Ursachen:

1. Die API-Pods liefen am CPU-Limit von 500m. Die Liveness-Probe lief dadurch in den Timeout. Kubernetes startete einen API-Pod mitten im Test neu.
2. Die Wartezeit auf eine Datenbankverbindung aus dem Pool war 5 s. Anfragen bekamen deshalb 503 mit `database_unavailable` und der Meldung „timeout exceeded when trying to connect“.

Der Speicher der API stieg bis 306 Mi bei einem Limit von 384 Mi.

### 3.3 Etappe 2: Rückstau macht es schlechter

Idee: Jeder Pod liest höchstens 16 Uploads gleichzeitig. Die übrigen warten per TCP-Rückstau.

Messwerte: 6 Anfragen mit 201, 497 mit 502, 305 mit 504 und 127 mit 499. 62 Anfragen liefen in das Zeitlimit des Generators, 3 Verbindungen wurden zurückgesetzt (ECONNRESET). Die Gesamtdauer war 305,23 s.

Ursachen:

1. Der Rückstau füllte die Netzwerkpuffer der WAF. Ein WAF-Pod wurde mit OOMKilled beendet (Limit 384 Mi).
2. Wartende Anfragen überschritten das feste Lesezeitlimit von Traefik von 60 s. Dieses Limit lässt sich nicht ändern, weil Traefik nicht angefasst wird.

Die Lehre daraus: Ein enger Rückstau verlagert das Problem nur vor die API. Er löst es nicht.

### 3.4 Etappe 3: Die Lösung

| Einstellung | Vorher | Nachher |
|---|---|---|
| Gleichzeitige Uploads je Pod (`UPLOAD_SLOTS`) | 16 (Etappe 2) | 512, reiner Überlastschutz |
| CPU-Limit API | 500m | 1000m |
| Speicherlimit API | 384 Mi | 512 Mi |
| Limits WAF | 384 Mi Speicher | 640 Mi Speicher und 1000m CPU |
| Liveness-Probe API | lief in den Timeout | timeout 5 s, failureThreshold 6 |
| Wartezeit auf eine Datenbankverbindung | 5 s | 20 s |
| WAF für `/api/media` | Regelprüfung und Zwischenspeichern des Bodys | ModSecurity aus, `proxy_request_buffering off` (echter Datenstrom) |

Die Werte stehen in `k8s/20-api.yaml` und `k8s/40-waf.yaml`. Die Wartezeit auf eine Datenbankverbindung ist der Standardwert von `DB_CONNECT_TIMEOUT_MS` in `api/src/config.js`.

Ergebnis mit diesen Einstellungen am 15.11.:

| Lauf | Szenario | Ergebnis | Gesamtdauer | p95 | Durchsatz | Rohdatendatei |
|---|---|---|---|---|---|---|
| 23:18 | strict | 1000 von 1000 mit 201 | 22,38 s | 20848,68 ms | 1874,26 MBit/s | `data5mb_1000_5s_strict-20261115-231843.json` |
| 23:20 | strict | 1000 von 1000 mit 201 | 26,73 s | 23724,69 ms | 1569,12 MBit/s | `data5mb_1000_5s_strict-20261115-232009.json` |
| 23:21 | allow429 | 1000 von 1000 mit 201, kein 429 | 22,95 s | 21280,08 ms | 1827,71 MBit/s | `data5mb_1000_5s_allow429-20261115-232111.json` |

Bei diesen drei Läufen gab es keine Neustarts von Pods. Der HPA skalierte dabei von 2 auf 6 Replicas.

Die beiden Varianten strict und allow429 senden dieselbe Last. Sie unterscheiden sich nur darin, welche Antworten als Erfolg zählen. Mit den Läufen vom 16.11. liegen in den Rohdaten insgesamt fünf fehlerfreie Läufe der strengen Variante und zwei fehlerfreie Läufe der Variante allow429. Die fünf strengen Läufe sind zwei vom 15.11. (23:18 und 23:20) und drei vom 16.11. (00:31, 01:00 und 01:12). In keinem dieser sieben Läufe gab es eine andere Antwort als 201.

### 3.5 Das Monitoring hat die Fehlversuche gemeldet

Während der Fehlversuche kamen in der Alert-Inbox Benachrichtigungen an:

- `Ingress5xx` als warning und als critical.
- `ContainerAbgestuerzt` für den neu gestarteten API-Pod.
- `ContainerAbgestuerzt` für den WAF-Pod mit OOMKilled.

Die Überwachung hat die Probleme also ohne unser Zutun erkannt.

## 4. Langlaufender Endpunkt

Der Endpunkt `POST /api/reports/weekly` erzeugt einen Wochenrückblick. Ein Bericht dauert 2 s (`REPORT_DURATION_MS: 2000`). Davon sind rund 150 ms echte CPU-Arbeit (`REPORT_CPU_MS: 150`). Jeder Pod hat 4 Render-Plätze (`RENDER_SLOTS: 4`). Der Aufruf braucht den Header `X-API-Key`.

### 4.1 10 parallele Anfragen bei 1, 2 und 3 Replicas

Die Replica-Zahl war jeweils fest eingestellt (HPA mit min gleich max). Je Replica-Zahl gab es 3 Läufe mit k6. Alle 9 Läufe sind bestanden, jeweils 10 von 10 Anfragen mit 200. Die Läufe fanden am 16.11. zwischen 01:02 und 01:05 statt, also nach der WAF-Korrektur.

| Replicas | Lauf | p50 | p95 | max | Gesamtdauer | Durchsatz | Rohdatendatei |
|---|---|---|---|---|---|---|---|
| 1 | 1 | 4026,3 ms | 6027,53 ms | 6035,74 ms | 6,05 s | 1,65/s | `report_10_parallel-1replicas-lauf1.json` |
| 1 | 2 | 4009,21 ms | 6010,38 ms | 6017,23 ms | 6,03 s | 1,66/s | `report_10_parallel-1replicas-lauf2.json` |
| 1 | 3 | 4015,54 ms | 6011,24 ms | 6014,55 ms | 6,03 s | 1,66/s | `report_10_parallel-1replicas-lauf3.json` |
| 2 | 1 | 2051,63 ms | 4027,18 ms | 4040,8 ms | 4,05 s | 2,47/s | `report_10_parallel-2replicas-lauf1.json` |
| 2 | 2 | 2038,56 ms | 4010,89 ms | 4014,57 ms | 4,03 s | 2,48/s | `report_10_parallel-2replicas-lauf2.json` |
| 2 | 3 | 2042,93 ms | 4035,06 ms | 4040,61 ms | 4,06 s | 2,46/s | `report_10_parallel-2replicas-lauf3.json` |
| 3 | 1 | 2038,61 ms | 2076,3 ms | 2093,45 ms | 2,1 s | 4,76/s | `report_10_parallel-3replicas-lauf1.json` |
| 3 | 2 | 2033,94 ms | 2072,14 ms | 2088,91 ms | 2,1 s | 4,76/s | `report_10_parallel-3replicas-lauf2.json` |
| 3 | 3 | 2029,36 ms | 2047,22 ms | 2049,4 ms | 2,06 s | 4,85/s | `report_10_parallel-3replicas-lauf3.json` |

Deutung:

- Mit 1 Replica gibt es 4 Plätze. 10 Anfragen brauchen 3 Durchgänge (4 + 4 + 2). Die letzte Anfrage ist nach rund 6 s fertig.
- Mit 2 Replicas gibt es 8 Plätze. 2 Anfragen warten einen Durchgang. Der Median halbiert sich auf rund 2 s, das Maximum liegt bei rund 4 s.
- Mit 3 Replicas gibt es 12 Plätze. In allen drei Läufen wartete keine Anfrage auf einen Render-Platz. Alle Anfragen sind nach rund 2,1 s fertig.
- Das p95 sinkt von 6,0 s über 4,0 s auf 2,1 s. Die Gesamtdauer sinkt von 6,05 s auf 2,06 s bis 2,1 s.

Mehr Replicas verkürzen also die Wartezeit eines langlaufenden Aufrufs messbar. Die Bearbeitungszeit eines einzelnen Berichts bleibt bei 2 s.

### 4.2 Dauerlast mit aktivem HPA

Szenario `report_sustained`: 3 Berichte je Sekunde über 3 Minuten. Der HPA war aktiv. Start war am 16.11. um 01:07.

| Anfragen | Ergebnis | Fehlerquote | p50 | p95 | p99 | max | Rohdatendatei |
|---|---|---|---|---|---|---|---|
| 541 | bestanden | 0 % | 2005,91 ms | 2017,83 ms | 2671,27 ms | 2676,62 ms | `report_sustained-20261116-010731.json` |

Der Verlauf des HPA wurde alle 10 s mitgeschrieben (`loadtests/results/report_sustained-hpa-verlauf.log`):

| Zeit | CPU (Ziel 60 %) | Replicas |
|---|---|---|
| 01:07:31 | 2 % | 2 |
| 01:07:41 | 2 % | 2 |
| 01:07:51 | 2 % | 2 |
| 01:08:01 | 103 % | 2 |
| 01:08:11 | 158 % | 4 |
| 01:08:21 | 158 % | 4 |
| 01:08:31 | 92 % | 6 |
| 01:08:41 | 64 % | 6 |
| 01:08:52 | 64 % | 6 |
| 01:09:02 | 65 % | 6 |
| 01:09:12 | 49 % | 6 |
| 01:09:22 | 49 % | 6 |
| 01:09:32 | 61 % | 6 |
| 01:09:42 | 63 % | 6 |
| 01:09:52 | 63 % | 6 |
| 01:10:02 | 63 % | 6 |
| 01:10:12 | 60 % | 6 |
| 01:10:22 | 60 % | 6 |
| 01:10:32 | 55 % | 6 |
| 01:10:43 | 53 % | 6 |
| 01:10:53 | 53 % | 6 |
| 01:11:03 | 27 % | 6 |
| 01:11:13 | 2 % | 6 |
| 01:11:23 | 2 % | 6 |

Beobachtung:

- Um 01:08:01 lag die CPU bei 103 % und damit über dem Ziel von 60 %.
- 10 s später liefen 4 Replicas, weitere 20 s später 6 Replicas.
- Danach pendelte die CPU zwischen 49 % und 65 % bei 6 Replicas.
- Nach dem Lastende fiel die CPU auf 2 %. Die Replicas blieben im mitgeschriebenen Zeitraum noch bei 6. Für das Herunterskalieren gilt ein Stabilisierungsfenster von 120 s (`k8s/20-api.yaml`).

Die Rückskalierung selbst ist in diesem Log nicht mehr enthalten. Beim ersten Lauf am 15.11. wurde sie beobachtet, sie lief schrittweise ab.

Damit ist der Scale-Out unter Überlast nachgewiesen. Der HPA skalierte auch beim 5-MB-Test von 2 auf 6 Replicas.

### 4.3 Erster Messlauf am 15.11. (Vorstufe)

Der erste Messlauf lief noch mit der alten WAF-Einstellung (Keep-Alive zur API, siehe Abschnitt 5). Er ist deshalb nur eine Vorstufe.

| Replicas | Gesamtdauer | p50 | p95 | max | Durchsatz | Rohdatendatei |
|---|---|---|---|---|---|---|
| 1 | 6,06 s | 4043 ms | 6040 ms | 6046 ms | 1,65/s | `entwicklung/report_10_parallel-1replicas.json` |
| 2 | 4,08 s | 2102 ms | 4060 ms | 4066 ms | 2,45/s | `entwicklung/report_10_parallel-2replicas.json` |
| 3 | 4,17 s | 2100 ms | 4102 ms | 4150 ms | 2,40/s | `entwicklung/report_10_parallel-3replicas.json` |

Mit 3 Replicas brachte der dritte Pod hier keinen Gewinn. Ein Pod bekam mehr als 4 Anfragen, einzelne Anfragen brauchten deshalb 4 s.

Die Dauerlast vom 15.11. (`entwicklung/report_sustained-20261115-233628.json`): 541 Anfragen, 0 Fehler, p50 2006 ms, p95 2017 ms, p99 2676 ms, max 2682 ms. Der HPA startete mit 2 Replicas. Nach 40 s lag die CPU bei 121 %. Nach weiteren 20 s liefen 4 Replicas, 10 s später 6 Replicas. Danach pendelte die CPU bei 57 % bis 60 %.

## 5. Befund zur Lastverteilung über die WAF

### 5.1 Beobachtung

In der Abschluss-Suite am 16.11. um 00:35 lieferte `report_10_parallel` mit 1, 2 und 3 Replicas zunächst dieselben Werte. Die Dauerlast hatte trotz 6 Replicas einen Median von über 5 s. Die Rohdaten liegen in `loadtests/results/vor-waf-korrektur/`.

### 5.2 Ursache

Die WAF hielt Verbindungen zur API offen (upstream keepalive). Der Kubernetes-Service verteilt aber je TCP-Verbindung und nicht je Anfrage. Wiederverwendete Verbindungen blieben beim selben Pod. Neue Pods des Autoscalers bekamen kaum Last.

### 5.3 Korrektur

1. Das keepalive im upstream der WAF wurde entfernt. Die WAF sendet den Header `Connection: close`. Jede Anfrage wird damit neu verteilt.
2. Das Pod-Template der WAF bekam die Annotation `bbn/config-version`. Eine geänderte ConfigMap allein startet die Pods nicht neu. Genau das hatte die erste Korrektur wirkungslos gemacht.

Beides steht in `k8s/40-waf.yaml`.

### 5.4 Vorher und Nachher

10 parallele Berichte, fest eingestellte Replica-Zahl:

| Replicas | Vorher p50 | Vorher p95 | Vorher max | Nachher p50 | Nachher p95 | Nachher max |
|---|---|---|---|---|---|---|
| 1 | 4028,12 ms | 6029,84 ms | 6035,29 ms | 4026,3 ms | 6027,53 ms | 6035,74 ms |
| 2 | 4013,31 ms | 6009,95 ms | 6021,51 ms | 2051,63 ms | 4027,18 ms | 4040,8 ms |
| 3 | 4022,36 ms | 6030,22 ms | 6047,59 ms | 2038,61 ms | 2076,3 ms | 2093,45 ms |

Vorher sind die Dateien `vor-waf-korrektur/report_10_parallel-<n>replicas.json` von 00:35. Nachher ist jeweils Lauf 1 aus der Tabelle in Abschnitt 4.1.

Dauerlast mit 3 Berichten je Sekunde:

| Stand | Anfragen | Fehlerquote | p50 | p95 | p99 | max | Rohdatendatei |
|---|---|---|---|---|---|---|---|
| Vorher (00:36) | 541 | 0 % | 5671,02 ms | 5685,01 ms | 6348,99 ms | 6683,1 ms | `vor-waf-korrektur/report_sustained-20261116-003649.json` |
| Nachher (01:07) | 541 | 0 % | 2005,91 ms | 2017,83 ms | 2671,27 ms | 2676,62 ms | `report_sustained-20261116-010731.json` |

Vorher gingen keine Anfragen verloren. Die Anfragen stauten sich aber auf wenigen Pods, obwohl 6 Replicas liefen. Nachher liegt der Median bei der reinen Bearbeitungszeit von 2 s.

Im Ordner `vor-waf-korrektur/` liegen außerdem Zwischenläufe von 00:52 bis 01:00 (Dateien mit `-lauf1` bis `-lauf3`, eine zweite Dauerlast und drei Kontrollläufe). Sie stammen aus der Phase der Korrektur. In diesen Läufen zeigten 2 Replicas noch die Werte von 1 Replica (p50 rund 4,0 s, max rund 6,0 s). Mit 3 Replicas lag p50 bei rund 2,0 s und das Maximum bei rund 4,0 s. Die zweite Dauerlast von 00:55 hatte 541 Anfragen ohne Fehler und einen Median von 2005,77 ms. Die drei Kontrollläufe von 00:59 bis 01:00 blieben fehlerfrei. Der strenge 5-MB-Lauf von 01:00 brachte 1000 von 1000 Antworten mit 201 in 26,5 s. Maßgeblich für den Endstand sind nur die Läufe ab 01:02.

Die Kontrollläufe nach der Korrektur stehen in Abschnitt 2.4. Sie blieben fehlerfrei. Der Verzicht auf Keep-Alive zwischen WAF und API hat die übrigen Pflichttests also nicht verschlechtert.

## 6. Ausfalltests

Alle Ausfalltests liefen am 15.11. zwischen 23:40 und 23:57. Gemessen wurde mit `scripts/probe.sh` von wikub20v über Traefik. Die genauen Aufrufe und Rohausgaben wurden nicht gesichert. Aus den gezählten Anfragen ergibt sich ein Abstand von rund 0,1 s statt der Voreinstellung von 0,2 s (zum Beispiel 349 Anfragen in 40 s).

### 6.1 Ausfall eines Frontend-Pods

| Punkt | Inhalt |
|---|---|
| Auslöser | `kubectl delete pod --grace-period=0 --force` auf einen der beiden Frontend-Pods |
| Beobachtung | Die Seite blieb durchgehend erreichbar. Der zweite Frontend-Pod lief weiter. |
| Messwert | 349 von 349 Anfragen auf `/` mit 200 in 40 s. Der Ersatz-Pod war nach 5 s Running. |
| Reaktion des Monitorings | Für diesen Test wurde keine Benachrichtigung festgehalten. |

Der Ausfall eines Frontend-Webservers beeinflusst die Verfügbarkeit nicht.

### 6.2 Container-Absturz in der API

| Punkt | Inhalt |
|---|---|
| Auslöser | `kill -9` auf den API-Prozess, ausgeführt vom Node aus |
| Beobachtung | Der Container endete mit Exit-Code 137. Das Kubelet startete ihn nach rund 3 s neu (restarts=1). |
| Messwert | 425 von 425 Anfragen auf `/api/articles` mit 200 |
| Reaktion des Monitorings | Alert `ContainerAbgestuerzt` nach rund 50 s firing. Benachrichtigung in der Alert-Inbox um 23:44:12 (22:44:12 UTC). |

Der Absturz wird also erkannt, angezeigt und automatisch behoben. Es liefen zwei API-Pods, und keine Anfrage scheiterte.

![Alert-Inbox mit eingegangenen Benachrichtigungen](screenshots/02-alert-inbox.png)

### 6.3 Ausfall des Backends

| Punkt | Inhalt |
|---|---|
| Auslöser | `kubectl scale deployment api --replicas=0` |
| Beobachtung | `/` liefert weiter 200, die Seite lädt. `/api/health` und `/api/articles` liefern 503 mit JSON von der WAF. Das Frontend zeigt das rote Banner „Die Redaktion ist gerade nicht erreichbar (Backend-Ausfall)“. |
| Messwert | Antwort der WAF: `{"error":"backend_unavailable","message":"Das Backend ist gerade nicht erreichbar."}` |
| Reaktion des Monitorings | Alert `ApiNichtVerfuegbar` nach rund 30 s pending und nach rund 60 s firing. Benachrichtigung critical in der Alert-Inbox um 23:46:12. Entwarnung (resolved) um 23:46:42 nach dem Hochskalieren. |

![Frontend bei Backend-Ausfall mit rotem Banner](screenshots/03-backend-ausfall.png)

### 6.4 Ausfall der Datenbank

| Punkt | Inhalt |
|---|---|
| Auslöser | `kubectl scale statefulset db --replicas=0` |
| Beobachtung | `/` liefert 200. `/api/health` liefert 503 mit `"status":"degraded"` und `"database":"down"`. `/api/articles` liefert 503 mit `backend_unavailable`. Das Frontend zeigt das orange Banner „Das Archiv ist gerade nicht erreichbar (Datenbank-Ausfall)“. |
| Messwert | Die API-Pods wurden „0/1 not ready“, aber nicht neu gestartet (restarts=0). Nach `--replicas=1` waren sie nach rund 12 s von selbst wieder bereit. |
| Reaktion des Monitorings | Alert `DatenbankNichtErreichbar` nach rund 45 s firing. Benachrichtigung critical um 23:47:12. |

Die Health-Adresse läuft über den Service `api-diag-svc`. Dieser Service erreicht auch Pods, die nicht bereit sind. Nur deshalb kann die Health-Adresse den Zustand „Datenbank down“ noch melden.

Die getrennten Probes zahlen sich hier aus. Die Readiness-Probe prüft die Datenbank und nimmt die Pods aus dem Verkehr. Die Liveness-Probe prüft nur den Prozess. Die Pods werden deshalb nicht sinnlos neu gestartet.

Nach dem Wiederanlauf waren alle Daten vollständig vorhanden. Sie liegen auf dem PVC `db-data-db-0`.

![Frontend bei Datenbank-Ausfall mit orangem Banner](screenshots/04-datenbank-ausfall.png)

Eine Nachbesserung gehört zu diesem Test. Beim Datenbank-Ausfall zeigte der Inhaltsbereich zuerst die Meldung für den Backend-Ausfall. Der Grund: Datenaufrufe enden in diesem Fall an der WAF mit 503. Jetzt hat das Ergebnis der Health-Prüfung Vorrang. Das Frontend-Image wurde danach neu gebaut.

Zum Vergleich der Normalbetrieb:

![Startseite im Normalbetrieb](screenshots/01-startseite.png)

### 6.5 Zusammenfassung der Ausfalltests

| Test | Verfügbarkeit für Nutzer | Alert | Zeit bis firing |
|---|---|---|---|
| Frontend-Pod gelöscht | 349 von 349 mit 200 | keiner festgehalten | entfällt |
| API-Container abgestürzt | 425 von 425 mit 200 | `ContainerAbgestuerzt` (warning) | rund 50 s |
| Backend auf 0 Replicas | Seite lädt, API liefert 503, rotes Banner | `ApiNichtVerfuegbar` (critical) | rund 60 s |
| Datenbank auf 0 Replicas | Seite lädt, API liefert 503, oranges Banner | `DatenbankNichtErreichbar` (critical) | rund 45 s |

## 7. Rolling Update und Rollback

Die Strategie des Deployments `api` ist `maxSurge 1`, `maxUnavailable 0` und `minReadySeconds 5`. Dazu kommt ein Graceful Shutdown der API nach SIGTERM (`api/src/shutdown.js`, `terminationGracePeriodSeconds: 45`). Einen preStop-Hook haben Frontend und WAF, die API hat keinen. Während des Updates wurden Lesen mit `GET /api/articles` und Schreiben mit `POST /api/leserbriefe` gemessen. Das Messwerkzeug war `scripts/probe.sh`. Das Skript kann neben GET auch POST mit JSON-Daten senden.

### 7.1 Endstand (16.11., 01:19 bis 01:21)

| Vorgang | Befehl | Zeit | Dauer | Messwert |
|---|---|---|---|---|
| Update 1.0 auf 1.1 | `kubectl set image deployment/api api=bbn-api:1.1` | 01:19:28 bis 01:19:43 | 15 s | 1108 GET alle mit 200, 1071 POST alle mit 201 |
| Rollback | `kubectl rollout undo deployment/api` | 01:20:41 bis 01:20:57 | 16 s | 886 von 886 Anfragen mit 200 |

In der Datenbank kamen während des Updates exakt 1071 neue Zeilen an (3114 auf 4185). Das entspricht genau der Zahl der bestätigten Schreibanfragen. Es ging also keine Anfrage verloren, und es wurde keine doppelt geschrieben. Nach dem Rollback meldete `/api/version` wieder 1.0.

### 7.2 Erster Lauf (15.11.)

| Vorgang | Dauer | Messwert |
|---|---|---|
| Update 1.0 auf 1.1 | 19 s | 1091 GET alle mit 200, 1057 POST alle mit 201 |
| Rollback | 18 s | 888 von 888 Anfragen mit 200 |

In der Datenbank kamen exakt 1057 neue Zeilen an (1114 auf 2171). `/api/version` zeigte nach dem Update 1.1 und nach dem Rollback wieder 1.0. `kubectl rollout history` zeigt die Revisionen.

## 8. Backup und Rücksicherung

Der CronJob `db-backup` läuft täglich um 03:00 Uhr (Europe/Berlin). Er sichert mit `pg_dump -Fc` auf ein eigenes PVC `db-backup`. Sicherungen werden 7 Tage aufbewahrt. Der Zeitstempel im Dateinamen einer Sicherung ist UTC.

### 8.1 Manueller Lauf und Rücksicherungsprobe (15.11.)

| Punkt | Inhalt |
|---|---|
| Auslöser | Manueller Lauf mit `kubectl create job db-backup-manuell --from=cronjob/db-backup` |
| Beobachtung | Der Job war in wenigen Sekunden fertig. |
| Messwert | Datei `bbn-20261115-225721.dump` mit 86,5 kB |
| Ablageort | Die Sicherung lag auf wikub22v, die Datenbank auf wikub21v. Das ist ein anderer Node (podAntiAffinity). |
| Rücksicherungsprobe | `pg_restore -l` zeigt 24 Einträge. TABLE DATA für `articles`, `leserbriefe` und `media` und 3 Indizes sind vorhanden. |

Die Probe zeigt, dass die Sicherung lesbar und vollständig aufgebaut ist. Die vollständige Rücksicherung wurde am 16.11. getestet (Abschnitt 8.3).

### 8.2 Geplanter Lauf (16.11., 03:00 Uhr)

Der CronJob lief am 16.11. um 03:00 Uhr (Europe/Berlin) von selbst. Niemand hat ihn von Hand gestartet.

| Punkt | Inhalt |
|---|---|
| Auslöser | Zeitplan des CronJobs `db-backup`, kein Eingriff |
| Job | `db-backup-29913240` |
| Status | Complete nach 8 s |
| Messwert | Datei `bbn-20261116-020005.dump` mit 129,1 kB |

Damit ist das automatische Backup nach Zeitplan nachgewiesen.

### 8.3 Vollständige Rücksicherung in eine Testdatenbank (16.11., 03:28 Uhr)

| Punkt | Inhalt |
|---|---|
| Sicherung | Manueller Backup-Lauf, Datei `bbn-20261116-022810.dump` mit 129,2 kB |
| Ziel | Neu angelegte Testdatenbank `restoretest` auf demselben Datenbankserver |
| Werkzeug | `pg_restore --no-owner` |
| Hilfs-Pod | Label `app=db-backup`, Image `postgres:16-alpine`. Der Pod liest das PVC `db-backup`. |
| Aufräumen | Die Testdatenbank wurde nach dem Test wieder gelöscht. |

Vergleich der Zeilenzahlen:

| Tabelle | Originaldatenbank | `restoretest` |
|---|---|---|
| `articles` | 24 | 24 |
| `leserbriefe` | 4189 | 4189 |
| `media` | 4315 | 4315 |

Die Zeilenzahlen sind in allen drei Tabellen identisch. Die Volltextsuche nach „Qualle“ lieferte in `restoretest` 2 Treffer. Der Suchindex funktioniert also nach der Rücksicherung.

Damit ist nachgewiesen, dass sich eine Sicherung vollständig zurückspielen lässt. Nicht getestet bleibt die Rücksicherung über die produktive Datenbank, also das Überschreiben im laufenden Betrieb.

Zur Persistenz: Die Daten liegen auf dem PVC `db-data-db-0` (StatefulSet mit volumeClaimTemplate, StorageClass local-path). Nach dem Löschen und nach dem Herunterskalieren des DB-Pods waren alle Leserbriefe noch da.

## 9. Reproduzierbarkeit: Löschen und Neuaufbau

Am 16.11. wurde die gesamte Infrastruktur gelöscht und aus den Dateien des Projekts neu aufgebaut.

| Zeit | Schritt | Ergebnis |
|---|---|---|
| 00:23:42 | `scripts/teardown.sh` | Löscht die Namespaces `bbn`, `bbn-monitoring`, `bbn-loadtest` und die 4 clusterweiten Objekte, mit Sicherheitsabfrage. Danach 0 Namespaces und 0 PVs des Projekts. |
| 00:24:40 | `scripts/import-images.sh` und `scripts/deploy.sh` | Start des Neuaufbaus |
| 00:26:17 | fertig | Alle 16 Pods Running. Dauer rund 95 s. |

Die 16 Pods: api 2, frontend 2, waf 2, db 1, db-exporter 1, image-keeper 3, dazu je einmal prometheus, grafana, alertmanager, kube-state-metrics und alert-inbox.

Weitere Ergebnisse:

- Die Datenbank wurde automatisch initialisiert. Es waren 24 Artikel und 3 Leserbriefe vorhanden (ConfigMap `db-init` über `/docker-entrypoint-initdb.d`).
- `scripts/smoke-test.sh` lief danach mit 19 von 19 bestandenen Prüfungen.
- `scripts/deploy.sh` ist idempotent. Ein zweiter Lauf ohne Löschen ändert nichts. Die Secrets bleiben erhalten.

Die Pflicht-Lasttests aus Abschnitt 2 liefen direkt im Anschluss auf diesem neu aufgebauten Stand.

Stabilität über Nacht: Am 16.11. um 03:26 Uhr liefen alle Pods in `bbn` und `bbn-monitoring` seit dem letzten Test ohne einen Neustart (restarts=0). `scripts/smoke-test.sh` bestand erneut mit 19 von 19 Prüfungen.

## 10. Sicherheitsprüfungen

### 10.1 Tests der WAF

Die WAF ist `owasp/modsecurity-crs` mit Nginx 1.30.6 und CRS 4. Die Regeln blockieren (`MODSEC_RULE_ENGINE On`, Paranoia 1, Schwelle 5).

| Test | Anfrage | Ergebnis |
|---|---|---|
| Cross-Site-Scripting | `/api/search?q=<script>alert(1)</script>` | 403 mit JSON `request_blocked` |
| SQL-Injection | `/api/articles?ressort=Sport' OR 1=1--` | 403 mit JSON `request_blocked` |
| Normale Anfragen | Aufrufe der Seite und der API | nicht blockiert |
| Leserbrief-Lasttest | 1000 Anfragen `POST /api/leserbriefe` | keine fälschlich blockiert |

Für `/api/media` ist ModSecurity ausgeschaltet. Die Begründung steht in Abschnitt 3.

### 10.2 Weitere Prüfungen von außen

- HTTP wird mit 301 auf HTTPS umgeleitet.
- `/metrics` ist von außen nicht erreichbar (404).
- Alle Services sind vom Typ ClusterIP. Es gibt keine NodePorts. Von außen sind nur Port 443 und Port 80 für die Umleitung über Traefik erreichbar.

### 10.3 Image-Scan mit Trivy

Werkzeug: Trivy 0.67.2 mit dem Scanner vuln. Die Eingabe war jeweils ein Archiv aus `docker save`. Die Berichte liegen in `docs/security-scans/vorher/` (erste Fassung der Images) und in `docs/security-scans/` (nach der Behebung).

Erster Scan (vorher):

| Image | CRITICAL | HIGH | MEDIUM | LOW | UNKNOWN |
|---|---|---|---|---|---|
| bbn-api:1.0 | 0 | 10 | 13 | 1 | 0 |
| bbn-alert-inbox:1.0 | 0 | 10 | 13 | 1 | 0 |
| bbn-frontend:1.0 | 1 | 56 | 83 | 96 | 2 |

Der eine kritische Befund im Frontend betraf das Paket brotli-libs (CVE-2026-111497).

Ursachen:

- Bei `bbn-api` und `bbn-alert-inbox` lagen alle hohen Befunde in den Abhängigkeiten des mitgelieferten npm (brace-expansion, pacote, sigstore, ip-address, picomatch).
- Beim Frontend lagen die Befunde in veralteten Alpine-Paketen des Nginx-Basis-Images (curl, libexpat, openssl, pcre2 und weitere).

Behebung in den Dockerfiles:

- `apk upgrade --no-cache` beim Bau.
- npm, npx, corepack und yarn aus dem Laufzeit-Image entfernt.
- curl aus dem Frontend-Image entfernt.

Zweiter Scan nach dem Neubau (nachher):

| Image | CRITICAL | HIGH | MEDIUM | LOW | UNKNOWN |
|---|---|---|---|---|---|
| bbn-api:1.0 | 0 | 0 | 0 | 0 | 0 |
| bbn-alert-inbox:1.0 | 0 | 0 | 0 | 0 | 0 |
| bbn-frontend:1.0 | 0 | 0 | 0 | 0 | 0 |

Die Zahlen beider Tabellen wurden in den JSON-Berichten nachgezählt und stimmen überein.

Eine Einschränkung: Das Frontend-Image wurde nach dem zweiten Scan noch einmal neu gebaut (Nachbesserung der Fehlermeldung, siehe Abschnitt 6.4). Die Basis ist gleich geblieben. Der Scan stammt aber vom Stand davor.

### 10.4 Aktive Prüfung der NetworkPolicies

Die Regeln stehen in `k8s/60-networkpolicies.yaml` und `k8s/98-monitoring-networkpolicies.yaml`. Am 16.11. um 03:27 Uhr wurde ihre Wirkung aktiv geprüft.

Methode: Kurzlebige busybox-Pods mit bestimmten Labels versuchten per `nc -z` eine TCP-Verbindung zum Ziel. Zu jeder Verbindung stand vorher fest, ob sie offen oder blockiert sein muss.

| Nr. | Namespace der Quelle | Label der Quelle | Ziel | Ergebnis |
|---|---|---|---|---|
| 1 | `bbn` | `app=api` | `db-svc:5432` | offen (erlaubt) |
| 2 | `bbn` | `app=frontend` | `db-svc:5432` | blockiert |
| 3 | `bbn` | `app=waf` | `db-svc:5432` | blockiert |
| 4 | `bbn` | `app=fremd` | `db-svc:5432` | blockiert |
| 5 | `bbn-loadtest` | `app=fremd` | `db-svc:5432` | blockiert |
| 6 | `bbn` | `app=waf` | `api-svc:3000` | offen (erlaubt) |
| 7 | `bbn` | `app=frontend` | `api-svc:3000` | blockiert |
| 8 | `bbn-loadtest` | `app=fremd` | `api-svc:3000` | blockiert |
| 9 | `bbn-loadtest` | `app=fremd` | `frontend-svc:8080` | blockiert |
| 10 | `bbn-loadtest` | `app=fremd` | `waf-svc:8080` | blockiert |
| 11 | `bbn-loadtest` | `app=fremd` | `prometheus-svc.bbn-monitoring:9090` | blockiert |
| 12 | `bbn-monitoring` | `app=grafana` | `prometheus-svc:9090` | offen (erlaubt) |

Alle 12 Erwartungen trafen zu. Die 3 erlaubten Verbindungen waren offen, die 9 übrigen waren blockiert.

Zur Einordnung: Die Policies entscheiden nach Labels. Wer im Namespace `bbn` Pods anlegen darf, kann ein erlaubtes Label setzen. Der Schutz wirkt also gegen andere Pods und Namespaces. Er wirkt nicht gegen Personen mit Schreibrechten im Namespace.

## 11. Prüfungen der Überwachung

Die Überwachung läuft im Namespace `bbn-monitoring`. Prometheus, Grafana, Alertmanager, kube-state-metrics und die Alert-Inbox sind Deployments (`k8s/91-prometheus.yaml` bis `k8s/96-alert-inbox.yaml`).

| Prüfung | Ergebnis |
|---|---|
| Scrape-Ziele in Prometheus | Alle 11 Ziele waren up: bbn-api je Pod, db-exporter, kube-state-metrics, alertmanager, prometheus, traefik und kubelet-cadvisor für die 4 Nodes. |
| Alert-Regeln | 28 Regeln. `promtool check config` war erfolgreich. |
| Konfiguration des Alertmanagers | `amtool check-config` war erfolgreich. |
| Weg der Benachrichtigung | Alertmanager, Webhook, Alert-Inbox. Die Meldungen sind unter `https://alerts.bikini-bottom.test/` sichtbar. |
| Grafana | Grafana meldete health ok. Die 3 Dashboards wurden per Provisioning geladen. |

Diese Benachrichtigungen sind während der Tests wirklich eingegangen:

| Alert | Stufe | Anlass |
|---|---|---|
| `ContainerAbgestuerzt` | warning | Container-Absturz der API (Abschnitt 6.2) und Fehlversuche des 5-MB-Tests (Abschnitt 3.5) |
| `ApiNichtVerfuegbar` | critical, firing und resolved | Ausfall des Backends (Abschnitt 6.3) |
| `DatenbankNichtErreichbar` | critical | Ausfall der Datenbank (Abschnitt 6.4) |
| `Ingress5xx` | warning und critical | Fehlversuche des 5-MB-Tests (Abschnitt 3.5) |

Die Wirkung der getrennten Probes zeigt der Datenbank-Ausfall in Abschnitt 6.4. Die Start-Reihenfolge ist über initContainer geregelt (`wait-for-db` bei api, db-exporter und db-backup, `wait-for-prometheus` bei Grafana). Sie lief beim Neuaufbau in Abschnitt 9 ohne Eingriff durch. Ein eigener Test der Start-Reihenfolge wurde nicht festgehalten.

## 12. Betriebserfahrung Plattenplatz

Diese Erfahrung war kein geplanter Test. Sie hat den Betrieb aber spürbar beeinflusst und wird deshalb offen dokumentiert.

| Punkt | Inhalt |
|---|---|
| Ausgangslage | Die Worker haben nur 8,7 GB Platte. Ab 85 % Belegung löscht das Kubelet ungenutzte Images. Ab rund 95 % meldet der Node DiskPressure und verdrängt Pods. |
| Auslöser | Der Trivy-Lauf auf wikub21v legte kurzzeitig 1,7 GB an (Schwachstellen-Datenbank). |
| Beobachtung | Der Node geriet unter DiskPressure. Pods wurden verdrängt, auch in fremden Namespaces. Deren Deployments ersetzten sie selbst. Selbst importierte Images wurden gelöscht. Das führte später zu `ErrImageNeverPull`. |
| Sofortmaßnahme | Die Scan-Dateien wurden sofort entfernt. |
| Dauerhafte Maßnahme 1 | Das DaemonSet `image-keeper` (`k8s/85-image-keeper.yaml`) hält die drei eigenen Images auf jedem Worker in Benutzung. Das Kubelet löscht sie deshalb nicht mehr. |
| Dauerhafte Maßnahme 2 | Der alte Namespace `lab4` (frühere Laborübung der Gruppe) wurde nach Rücksprache gelöscht. Danach lag wikub23v wieder bei 80 %. |

Eine positive Beobachtung dabei: Während eines Rolling Updates fehlte das neue Image auf einem Node. Die Seite blieb trotzdem erreichbar. Mit `maxUnavailable 0` lief der alte Pod weiter, bis der neue bereit war.

Empfehlung: Scans nicht auf Cluster-Nodes ausführen, sondern auf einem Rechner mit genug Platz.

## 13. Nicht getestete Punkte

Die folgenden Punkte wurden nicht getestet oder nicht eingerichtet. Sie werden hier ausdrücklich benannt.

| Punkt | Stand |
|---|---|
| Ausfall eines ganzen Worker-Nodes | Geplanter Ausfall per `kubectl drain` am 21.11. getestet (Abschnitt 16). Ein plötzlicher Ausfall wurde nicht getestet. |
| Rücksicherung über die produktive Datenbank (Überschreiben im laufenden Betrieb) | Nicht getestet. Getestet ist die vollständige Rücksicherung in eine Testdatenbank auf demselben Server (Abschnitt 8.3). |
| Externer Benachrichtigungskanal (Slack oder Discord) | Vorbereitet über `ALERT_WEBHOOK_URL`, aber nicht eingerichtet und nicht getestet. Getestet ist der Weg Alertmanager, Webhook, Alert-Inbox. |
| Grafana-Dashboards | Die 3 Dashboards wurden geladen (Grafana health ok). Alle Abfragen der Panels wurden über die Grafana-API ausgelesen und gegen Prometheus ausgeführt: 65 Abfragen lieferten Daten, keine war fehlerhaft, 4 waren zu Recht leer (keine aktiven Alerts, keine Neustarts, zum Zeitpunkt dieser Prüfung noch kein Backup-Lauf seit dem Neuaufbau). Nachtrag 20.11.: BBN Übersicht und BBN API wurden im Browser kontrolliert (Abschnitt 15). |
| Abweisung mit 429 unter Last | Die Funktion ist vorhanden (`MAX_PARALLEL_UPLOADS`), steht aber auf 0. In keinem Lasttest ist ein 429 aufgetreten. |
| Trivy-Scan des zuletzt neu gebauten Frontend-Images | Am 21.11. nachgeholt (Abschnitt 17.5): keine Befunde. |
| Rückskalierung des HPA im Endstand-Lauf | Im Log vom 16.11. nicht mehr enthalten. Beobachtet wurde sie beim Lauf am 15.11. und im Kontrolllauf am 20.11. (Abschnitt 15). |
| Benachrichtigung beim Ausfall eines Frontend-Pods | Nicht festgehalten. |
| Schutz der NetworkPolicies gegen Personen mit Schreibrechten im Namespace | Nicht gegeben. Die Policies entscheiden nach Labels. Wer im Namespace `bbn` Pods anlegen darf, kann ein erlaubtes Label setzen. Getestet ist die Wirkung gegen andere Pods und Namespaces (Abschnitt 10.4). |
| Eigener Test der Start-Reihenfolge | Nicht festgehalten. Der Neuaufbau lief ohne Eingriff durch. |

Bekannte Grenzen, die sich aus dem Aufbau ergeben:

- Die Datenbank ist eine Einzelinstanz ohne Replikat. Das Volume (local-path) ist an einen Node gebunden. Fällt dieser Node aus, steht die API bis zu seiner Rückkehr.
- Traefik ist eine Einzelinstanz von k3s und wird nicht verändert. Sein Lesezeitlimit von 60 s begrenzt die Dauer großer Uploads.
- Die Namen unter `bikini-bottom.test` brauchen einen Eintrag in `/etc/hosts`.

## 14. Zuordnung zu den Bewertungskriterien

Die Tabelle zeigt, wo jedes prüfbare Kriterium in diesem Protokoll belegt ist. Kriterien, die nur die Konfiguration betreffen, sind in der `README.md` und in den Manifesten unter `k8s/` beschrieben. Für sie gab es keinen eigenen Testlauf.

| Bereich | Kriterium | Beleg |
|---|---|---|
| Start | Start nach Anleitung, automatische Initialisierung | Abschnitt 9 |
| Start | Aufruf der Webseite, Daten-Endpunkt, Health-URL | Abschnitt 9 (smoke-test.sh, 19 von 19, nach dem Neuaufbau und erneut um 03:26 Uhr) |
| Persistenz | Daten bleiben nach Neustart erhalten | Abschnitt 6.4 und Abschnitt 8 |
| Kubernetes-Ressourcen | Deklarativ reproduzierbar mit dokumentiertem Skript | Abschnitt 9 |
| Kubernetes-Ressourcen | Deployments, Requests und Limits, Labels, ConfigMaps und Secrets, Namespaces | Konfiguration in `k8s/`, kein eigener Testlauf |
| Lasttests | Webseite, 10 parallel, Ramp-up 0 s | Abschnitt 2.1, Test 1 |
| Lasttests | Webseite, 100 parallel, Ramp-up 1 s | Abschnitt 2.1, Test 2 |
| Lasttests | Webseite, 1000 parallel, Ramp-up 5 s | Abschnitt 2.1, Test 3 |
| Lasttests | Webseite, 1000 parallel, Ramp-up 1 s | Abschnitt 2.1, Test 4 |
| Lasttests | Webseite, 1000 Anfragen je Minute über 10 Minuten | Abschnitt 2.1, Test 5 |
| Lasttests | Daten, 10 parallel, Ramp-up 0 s, normale Anfragen | Abschnitt 2.2, Test 6 |
| Lasttests | Daten, 100 parallel, Ramp-up 1 s, normale Anfragen | Abschnitt 2.2, Test 7 |
| Lasttests | Daten, 1000 parallel, Ramp-up 5 s, normale Anfragen | Abschnitt 2.2, Test 8 |
| Lasttests | Daten, 10 parallel, Ramp-up 0 s, 5 MB | Abschnitt 2.3, Test 9 |
| Lasttests | Daten, 100 parallel, Ramp-up 1 s, 5 MB | Abschnitt 2.3, Test 10 |
| Lasttests | Daten, 1000 parallel, Ramp-up 5 s, 5 MB, 429 erlaubt | Abschnitt 2.3, Test 11 |
| Lasttests | Daten, 1000 parallel, Ramp-up 5 s, 5 MB, ordnungsgemäß beantwortet | Abschnitt 2.3, Test 12, dazu Abschnitt 3 |
| Verfügbarkeit | Ausfall eines Frontend-Webservers | Abschnitt 6.1 |
| Verfügbarkeit | Ausfall des Backends im Monitoring | Abschnitt 6.3 |
| Verfügbarkeit | Fehlermeldung im Frontend bei Backend-Ausfall | Abschnitt 6.3 mit Bildschirmfoto |
| Verfügbarkeit | Ausfall der Datenbank im Monitoring | Abschnitt 6.4 |
| Verfügbarkeit | Fehlermeldung im Frontend bei Datenbank-Ausfall | Abschnitt 6.4 mit Bildschirmfoto |
| Verfügbarkeit | Scale-Out bei Überlastung | Abschnitt 4.2, Abschnitt 3.4 und Abschnitt 15 |
| Verfügbarkeit | Rolling Update ohne Downtime | Abschnitt 7 |
| Verfügbarkeit | Rollback | Abschnitt 7 |
| Monitoring | Prometheus und Grafana als Deployments im Cluster | Abschnitt 11 |
| Monitoring | Liveness- und Readiness-Probes, inhaltlich verschieden | Abschnitt 6.4, Konfiguration in `k8s/` |
| Monitoring | Geordnete Start-Reihenfolge | Abschnitt 11, kein eigener Testlauf |
| Monitoring | Container-Absturz wird erkannt und angezeigt | Abschnitt 6.2 |
| Monitoring | Container wird automatisch neu gestartet | Abschnitt 6.2 |
| Monitoring | Überwachungslimits sind konfiguriert | Abschnitt 11 (28 Alert-Regeln) |
| Monitoring | Benachrichtigungen bei Überschreitung | Abschnitt 11, Abschnitt 3.5 und Abschnitt 6 |
| Security | Isolation in Netzen und NetworkPolicies | Abschnitt 10.4 (12 von 12 Verbindungsprüfungen wie erwartet) |
| Security | Verschlüsselte Kommunikation | Abschnitt 10.2 (Umleitung auf HTTPS), alle Lasttests liefen über TLS (Abschnitt 1.2) |
| Security | Geheimnisse in Secrets | Konfiguration in `k8s/` und `scripts/deploy.sh`, kein eigener Testlauf |
| Security | Keine unnötigen Ports | Abschnitt 10.2 |
| Security | Read-Only-Dateisystem, Capabilities, Non-Root | Konfiguration in `k8s/`, kein eigener Testlauf |
| Sonstiges | Web-Application-Firewall | Abschnitt 10.1 |
| Sonstiges | Sicherheitsscan der eigenen Images | Abschnitt 10.3 |
| Sonstiges | Keine kritischen Schwachstellen | Abschnitt 10.3, zweiter Scan |
| Sonstiges | Automatisiertes Datenbank-Backup | Abschnitt 8.2 (geplanter Lauf um 03:00 Uhr) und Abschnitt 8.3 (vollständige Rücksicherung) |

## 15. Kontrolllauf am 20.11.2026

Vier Tage nach dem Endstand liefen drei Szenarien erneut, gestartet mit `loadtests/run.sh` auf wikub20v. Ziel war zu prüfen, ob sich der Stand reproduzierbar gleich verhält, und die Wirkung in Grafana zu beobachten. Zeitraum: 20.11.2026, 00:09 bis 00:13 Uhr.

| Szenario | Anfragen | Ergebnis | Fehlerquote | p50 | p95 | p99 | max | Rohdatendatei |
|---|---|---|---|---|---|---|---|---|
| web_1000_5s | 1000 | bestanden | 0 % | 1,34 ms | 2,48 ms | 14,57 ms | 37,13 ms | `web_1000_5s-20261120-000919.json` |
| data_1000_5s | 1000 | bestanden | 0 % | 6,64 ms | 12,76 ms | 61,56 ms | 102,97 ms | `data_1000_5s-20261120-000931.json` |
| report_sustained | 541 | bestanden | 0 % | 2006,19 ms | 2018,86 ms | 2671,65 ms | 3005,34 ms | `report_sustained-20261120-000942.json` |

Beobachtungen in Grafana:

- BBN Übersicht zeigte alle vier Dienste als verfügbar, 0 aktive Alerts und 0 nicht bereite Pods.
- Während `report_sustained` erhöhte der HPA die API gegen 00:10:30 Uhr von 2 auf 6 Replicas (Dashboard BBN API, Panel „Replicas und HPA im Zeitverlauf“). Die CPU relativ zum Request stieg kurz auf rund 175 % und pendelte sich bei 6 Replicas um 53 % ein. Das Ziel liegt bei 60 %.
- Die Warteschlange vor den Render-Plätzen blieb leer. Laut API lag die Wartezeit bei p50 0 ms, p95 0 ms und max 1001 ms.
- Ab etwa 00:15 Uhr skalierte der HPA schrittweise zurück (6, 5, 4, 3). Damit ist die Rückskalierung auch für den Endstand belegt.

![HPA im Kontrolllauf: 2 auf 6 Replicas, danach schrittweise zurück](screenshots/05-hpa-kontrolllauf.jpg)

Die Werte liegen eng an denen vom 16.11. (Abschnitte 2 und 4.2). Die Rohdaten dieses Laufs liegen unter `loadtests/results/` mit dem Datum 20261120 im Namen.

## 16. Geplanter Ausfall eines Worker-Nodes am 21.11.2026

Ziel: Zeigen, dass die Anwendung erreichbar bleibt, wenn ein ganzer Worker für eine Wartung geleert wird.

Vorgehen:

- Zwei Dauermessungen mit `scripts/probe.sh` liefen parallel über Traefik auf wikub20v (`TARGET_IP=10.4.66.200`), je 150 s mit 0,2 s Abstand: eine auf `/api/articles` (WAF, API, Datenbank) und eine auf `/` (Frontend).
- 10 s nach dem Start wurde wikub22v mit `kubectl drain wikub22v --ignore-daemonsets --delete-emptydir-data` geleert. Auf diesem Node liefen je ein Pod von api, waf und frontend sowie db-exporter, Prometheus und kube-state-metrics.
- Der Node mit der Datenbank (wikub21v) wurde bewusst nicht gewählt, weil das Volume der Datenbank an ihn gebunden ist.
- Danach wurde der Node mit `kubectl uncordon wikub22v` wieder freigegeben.

| Messung | Anfragen | Ergebnis |
|---|---|---|
| `GET /api/articles` | 684 in 150 s | 684 mit Status 200 |
| `GET /` | 697 in 150 s | 697 mit Status 200 |

Beobachtungen:

- Die Ersatz-Pods von api, waf und frontend liefen 6 s nach dem Drain auf wikub23v. Der neue API-Pod war zu diesem Zeitpunkt noch nicht bereit und bekam deshalb noch keinen Verkehr. Die zweiten Pods auf wikub21v beantworteten in dieser Zeit alle Anfragen.
- Die PodDisruptionBudgets mit `minAvailable: 1` sorgten dafür, dass von jedem Dienst immer ein Pod erreichbar blieb.
- Pods mit lokalem Volume können nicht umziehen: Prometheus war bis zum `uncordon` nicht verfügbar, die Anwendung war davon nicht betroffen.

Einordnung: Getestet ist ein geplanter Ausfall (Wartung). Ein plötzlicher Ausfall, etwa durch Stromverlust, wurde nicht getestet. Dabei würde Kubernetes den Node erst nach einer Wartezeit als ausgefallen erkennen.

## 17. Nachbesserungen am 21.11.2026

### 17.1 Uploads mit vollständiger Antwortprüfung

Der eigene Lastgenerator wertete bis zum 20.11. nur den Statuscode aus. Seit dem 21.11. liest er jede Antwort vollständig und zählt eine 201-Antwort nur, wenn sie eine ID, die gesendete Größe von 5.242.880 Bytes und eine Prüfsumme bestätigt. Ein Abbruch vor dem Ende der Antwort zählt als Fehler. Mit dieser Prüfung wurden beide Upload-Szenarien mit 1000 Anfragen wiederholt.

| Szenario | Anfragen | Ergebnis | p50 | p95 | max | Dauer | Rohdaten |
|---|---|---|---|---|---|---|---|
| 1000 × 5 MB, alle ordnungsgemäß | 1000 | 1000 mit 201 und gültiger Antwort, 0 Fehler | 17293,52 ms | 18883,68 ms | 19344,8 ms | 21,33 s (1966 MBit/s) | `data5mb_1000_5s_strict-20261121-134718.json` |
| 1000 × 5 MB, 429 erlaubt | 1000 | 1000 mit 201 und gültiger Antwort, 0 Fehler | 20478,09 ms | 23795,66 ms | 24514,3 ms | 24,86 s (1687 MBit/s) | `data5mb_1000_5s_allow429-20261121-134746.json` |

Laut Generator waren in beiden Läufen bis zu 1000 Anfragen gleichzeitig offen.

### 17.2 Readiness-Probe der Datenbank

Die Readiness-Probe der Datenbank meldet sich seit dem 21.11. mit Benutzer und Passwort an und führt `SELECT 1` aus. Die Liveness-Probe prüft weiter nur mit `pg_isready`, ob der Server antwortet. Nach dem Einspielen war `db-0` nach wenigen Sekunden wieder bereit, der Rauchtest bestand alle Prüfungen.

### 17.3 Alarm mit Benachrichtigung, erneut nachgewiesen

Das Backend wurde mit `kubectl -n bbn scale deployment api --replicas=0` abgeschaltet und nach rund zweieinhalb Minuten wieder auf 2 Replicas gestellt. Die alert-inbox zeigte den Alarm `ApiNichtVerfuegbar` (critical) um 13:52:42 als firing und um 13:54:57 als resolved. Der Bildschirm wurde als `screenshots/02-alert-inbox.png` gesichert. Darunter stehen weitere echte Meldungen vom 16.11. (Ingress5xx, WochenrueckblickLangsam).

![Alert-Inbox mit Alarm und Entwarnung vom 21.11.2026](screenshots/02-alert-inbox.png)

### 17.4 Rohdaten der Kontrollläufe

Die Rohdaten der Kontrollläufe vom 20.11. (Abschnitt 15) liegen jetzt ebenfalls unter `loadtests/results/`, zusammen mit den Läufen dieses Abschnitts.

### 17.5 Letzter Sicherheitsscan der finalen Images

Gescannt wurden die drei `docker save`-Archive, die heute im GitHub-Release v1.0 liegen, also genau die Images, die im Cluster laufen. Werkzeug: Trivy 0.67.2 mit dem Scanner vuln, ausgeführt auf dem eigenen Rechner in Docker, nicht auf einem Cluster-Node.

| Image | Image-ID | kritisch | hoch | mittel | niedrig |
|---|---|---|---|---|---|
| bbn-frontend:1.0 | sha256:c236f731f507… | 0 | 0 | 0 | 0 |
| bbn-api:1.0 | sha256:2c22eff6318f… | 0 | 0 | 6 | 4 |
| bbn-alert-inbox:1.0 | sha256:8ed29232ad13… | 0 | 0 | 6 | 4 |

Die mittleren und niedrigen Befunde stehen seit dem 16.11. neu in der Schwachstellen-Datenbank und betreffen Pakete des Basis-Images. Kritische oder hohe Lücken gibt es keine. Die Berichte liegen als `.txt` und `.json` unter `docs/security-scans/final/`.

## 18. Build aus der Abgabe (30.11.2026)

Die drei eigenen Images liegen nicht in der ZIP-Datei, weil sie zusammen rund 150 MB groß sind. Deshalb wurde geprüft, ob die Abgabe sie selbst bauen kann.

| Punkt | Inhalt |
|---|---|
| Vorgehen | ZIP-Datei der Abgabe frisch entpackt, Docker-Build-Cache geleert (`docker builder prune -af`), dann `scripts/build-images.sh` auf dem eigenen Rechner (Docker 29.4.1) |
| Ergebnis Build | Alle drei Images gebaut in 25 s, `npm ci` und `apk upgrade` liefen vollständig neu |
| Kurztest | Datenbank mit `01-schema.sql` und `02-seed.sql` aus `k8s/09-db-init.yaml`, dazu API und Frontend als Container und ein Nginx als Verteiler statt Traefik. Startseite 200, `/api/health` mit `database: up`, Suche, Leserbrief (201), Upload 1 MB (201 mit Prüfsumme), Wochenrückblick ohne Schlüssel 401 und mit Schlüssel erfolgreich, keine Fehler im Log der API |
| Nicht Teil des Tests | Kubernetes, WAF und Monitoring. Diese laufen nur auf dem Cluster. |

Die fertigen Archive liegen im GitHub-Release v1.0: https://github.com/AissaniOussama/bikini-bottom-news/releases/tag/v1.0

