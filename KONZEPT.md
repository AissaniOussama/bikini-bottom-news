# Bikini Bottom News: Konzept zur Belegarbeit

| | |
|---|---|
| **Modul** | IT-Infrastrukturen (WI B6.4.3), HTW Berlin, Prof. Witt |
| **Gruppe** | Gruppe 2 |
| **Cluster** | Cluster 2: `wikub20v` (Control Plane), `wikub21v` bis `wikub23v` (Worker), k3s, Traefik als Ingress Controller |
| **Stand** | 15.11.2026, Planung (Lab 6). Die Umsetzung folgt in der Belegarbeit. |

> **Hinweis zum Endstand:** Dieses Konzept zeigt den Planungsstand. In der Umsetzung kamen der Dienst `alert-inbox` (Empfänger der Alarme statt eines externen Gruppenkanals), der Diagnose-Service `api-diag-svc` und das DaemonSet `image-keeper` hinzu. Die WAF wartet im Endstand nicht mehr auf die API, damit sie bei einem Backend-Ausfall eine Fehlermeldung liefern kann. Die aktuellen Diagramme stehen in `Projektdokumentation_Bikini_Bottom_News.pdf` (Abschnitte 2.1 und 6.1).

Inhalt: [1. Anwendung](#1-beschreibung-der-anwendung) · [2. Geplante Infrastruktur](#2-geplante-kubernetes-infrastruktur) · [3. Diagramme](#3-diagramme) · [4. Monitoring-Konzept](#4-monitoring-konzept) · [5. Checkliste](#5-abgabe-checkliste)

---

## 1. Beschreibung der Anwendung

### 1.1 Anwendungsidee

**Bikini Bottom News** ist ein Nachrichtenportal für die Unterwasserstadt Bikini Bottom. Es veröffentlicht fiktive Meldungen aus der Welt von SpongeBob, zum Beispiel über die Krosse Krabbe, die Bootsfahrschule oder das Quallenfischen. Die Artikel werden beim ersten Start als Seed-Daten eingespielt.

Es gibt zwei Nutzergruppen. **Leserinnen und Leser** rufen die Startseite auf, filtern nach Ressort, lesen Artikel und durchsuchen das Archiv. **Die Redaktion** legt neue Artikel an, lädt Pressebilder hoch und erzeugt den Wochenrückblick. Schreibende Zugriffe sind durch einen API-Schlüssel geschützt. Die Anwendung ist bewusst klein gehalten, im Mittelpunkt der Belegarbeit steht die Infrastruktur.

### 1.2 Dienste-Zerlegung und Technologie-Stack

| Dienst | Aufgabe und Grund für die Trennung | Technologie und Begründung |
|---|---|---|
| `frontend` | Liefert die Weboberfläche aus. Hat keinen Zustand, lässt sich unabhängig von der API aktualisieren und bleibt erreichbar, wenn die API ausfällt. | HTML, CSS und JavaScript ohne Framework auf Nginx (`nginx-unprivileged`). Das Image ist wenige MB groß, startet in unter einer Sekunde und läuft ohne Root-Rechte. |
| `api` | REST-Schnittstelle für Artikel, Suche, Bild-Upload und Wochenrückblick. Enthält die Logik und trägt die Last, deshalb wird nur dieser Dienst automatisch skaliert. | Node.js 22 mit Express, `pg` als Treiber, `prom-client` für Metriken. Node.js hält viele gleichzeitige Verbindungen mit wenig Speicher und liest große Request-Bodys als Datenstrom. Der schnelle Start hilft beim Skalieren. |
| `db` | Speichert Artikel und Suchindex. Einziger Dienst mit dauerhaftem Zustand, braucht ein Volume, eigene Zugriffsregeln und ein Backup. | PostgreSQL 16. Die eingebaute Volltextsuche (`tsvector`, GIN-Index) ersetzt eine eigene Suchmaschine und spart mehrere GB Arbeitsspeicher auf den kleinen Worker-VMs. |
| `waf` | Web Application Firewall vor der API. Prüft Anfragen, bevor Anwendungscode sie sieht, und lässt sich getrennt konfigurieren. | Nginx mit ModSecurity und dem OWASP Core Rule Set. Frei verfügbar und deckt häufige Angriffe wie SQL-Injection und Cross-Site-Scripting ab. |
| `db-backup` | Tägliche Sicherung der Datenbank. Läuft nur zeitgesteuert und getrennt vom laufenden Betrieb. | `pg_dump` in einem CronJob, also Bordmittel von PostgreSQL und Kubernetes. |

Damit gibt es die drei geforderten Schichten Präsentation (`frontend`), Logik (`api`) und Daten (`db`), ergänzt um Schutz und Betrieb. Der Monitoring-Stack läuft in einem eigenen Namespace (Abschnitt 4).

### 1.3 Anforderungen

**Funktional**

1. Leserinnen und Leser können alle Artikel auflisten, nach Ressort filtern und einzelne Artikel lesen (`GET /api/articles`, `GET /api/articles/{id}`).
2. Leserinnen und Leser können das Archiv im Volltext durchsuchen (`GET /api/search?q=...`).
3. Die Redaktion kann mit einem API-Schlüssel neue Artikel anlegen (`POST /api/articles`).
4. Die Redaktion kann Pressebilder bis 8 MB hochladen (`POST /api/media`). Der Dienst ist ein Platzhalter: Er liest das Bild als Datenstrom, berechnet eine Prüfsumme und speichert nur Name, Größe und Prüfsumme.
5. Die Redaktion kann den Wochenrückblick erzeugen (`POST /api/reports/weekly`, langlaufender Endpunkt).

**Nicht-funktional**

1. **Verfügbarkeit:** Der Ausfall eines einzelnen Pods von `frontend`, `api` oder `waf` führt zu keiner Unterbrechung. Jeder dieser Dienste läuft mit mindestens zwei Replicas auf verschiedenen Nodes.
2. **Skalierbarkeit:** Die API wächst bei Last automatisch von 2 auf bis zu 6 Replicas (HorizontalPodAutoscaler). 1000 parallele Anfragen mit je 5 MB Body werden vollständig und ohne Fehlerantwort verarbeitet.
3. **Antwortzeit:** Lesende Anfragen antworten im Normalbetrieb mit p95 unter 500 ms.
4. **Sicherheit:** Zugriff von außen nur über HTTPS. Die Datenbank ist nur für berechtigte Pods erreichbar. Passwörter stehen in Secrets und nie im Klartext in Manifesten oder ConfigMaps.
5. **Wiederherstellbarkeit:** Die Daten überleben Pod-Neustarts. Eine tägliche Sicherung auf einem anderen Node begrenzt den Datenverlust auf höchstens 24 Stunden.

### 1.4 Langlaufender Endpunkt: Wochenrückblick

`POST /api/reports/weekly` erzeugt den „Wochenrückblick“, eine Zusammenfassung der Artikel der letzten sieben Tage je Ressort. In einer echten Redaktion entstünde daraus ein PDF für den Newsletter. Ablauf einer Anfrage:

1. Die API zählt per Aggregation in der Datenbank die Artikel der Woche je Ressort.
2. Sie belegt einen von vier **Render-Plätzen** des Pods. Sind alle belegt, wartet die Anfrage in einer Warteschlange.
3. Sie simuliert das Setzen des Dokuments mit einer festen Laufzeit von **2 Sekunden**. Davon sind rund 150 ms echte Rechenarbeit (Prüfsummen über den Berichtstext), der Rest ist Wartezeit.
4. Sie gibt den Platz frei und antwortet mit dem Bericht als JSON samt Laufzeit und Name des Pods.

**Begründung der Laufzeit:** Die Aufgabenstellung nennt für eine Berichterstellung 2 bis 5 Sekunden. Wir wählen den unteren Wert. Er macht Warteschlangen, Lastverteilung und Skalierung in den Messwerten deutlich sichtbar, und auch längere Wartezeiten bleiben unter den Timeouts von Traefik und WAF.

**Begründung der Render-Plätze und der Rechenarbeit:** Echtes PDF-Rendering ist rechenintensiv, ein Pod setzt nur wenige Dokumente gleichzeitig. Ohne die Begrenzung würde Node.js beliebig viele wartende Anfragen halten, und zusätzliche Replicas hätten keinen messbaren Effekt. Der Rechenanteil sorgt dafür, dass ein ausgelasteter Pod (2 Berichte je Sekunde, rund 300m CPU) klar über dem Zielwert des Autoscalers liegt und dieser tatsächlich auslöst.

**Erwartung im Lasttest:** Bei 10 gleichzeitigen Anfragen braucht ein einzelner Pod drei Durchgänge, die langsamste Anfrage dauert etwa 6 Sekunden. Mit drei Replicas stehen zwölf Plätze bereit. Der Service verteilt zufällig, deshalb erwarten wir einen Median nahe 2 Sekunden und einzelne Anfragen mit etwa 4 Sekunden. Gemessen wird mit k6 bei 1, 2 und 3 Replicas sowie mit aktivem Autoscaler. Dokumentiert werden Durchsatz und Latenz (p50, p95, p99).

---

## 2. Geplante Kubernetes-Infrastruktur

Alle Ressourcen liegen in zwei eigenen Namespaces: `bbn` für die Anwendung und `bbn-monitoring` für die Überwachung. Clusterweit kommen nur zwei ClusterRoles mit Bindings hinzu, die Prometheus und kube-state-metrics Leserechte geben. An `kube-system`, Traefik und k3s selbst wird nichts verändert.

### 2.1 Compute und Anwendung

| Dienst | Ressource | Image | Replicas | Container-Port |
|---|---|---|---|---|
| `frontend` | Deployment | `bbn-frontend:1.0` (eigenes Dockerfile, Basis `nginxinc/nginx-unprivileged:alpine`) | 2 | 8080 |
| `api` | Deployment und HorizontalPodAutoscaler | `bbn-api:1.0` (eigenes Dockerfile, Basis `node:22-alpine`) | 2 bis 6, Ziel 60 % CPU | 3000 |
| `waf` | Deployment | `owasp/modsecurity-crs:nginx-alpine` | 2 | 8080 |
| `db` | StatefulSet | `postgres:16-alpine` | 1 | 5432 |
| `db-exporter` | Deployment | `prometheuscommunity/postgres-exporter` | 1 | 9187 |
| `db-backup` | CronJob, täglich 03:00 Uhr | `postgres:16-alpine` | 1 Job | keiner |

**Images:** Eigene Images entstehen für `frontend` und `api`, jeweils mit Multi-Stage-Dockerfile und einem Benutzer ohne Root-Rechte. Der Cluster hat keine Registry. Die Images werden deshalb gebaut, mit `docker save` exportiert und auf jedem Node mit `k3s ctr images import` eingespielt. In den Manifesten steht `imagePullPolicy: Never`.

**Updates:** Die Deployments `frontend`, `api` und `waf` werden per `RollingUpdate` mit `maxUnavailable: 0` aktualisiert. Ein neuer Pod muss erst bereit sein, bevor ein alter beendet wird. Prometheus und Grafana nutzen wegen ihres Volumes die Strategie `Recreate`. Das StatefulSet `db` ersetzt seinen einzigen Pod, ein Datenbank-Update bedeutet eine kurze Unterbrechung. Über `topologySpreadConstraints` verteilen sich die Replicas auf verschiedene Worker.

**Skalierung:** Der Autoscaler hält die API bei durchschnittlich 60 % ihrer CPU-Requests. Für den Test mit 1000 parallelen Uploads zählt vor allem die Grundausstattung, weil der Autoscaler für einen Anstieg innerhalb von 5 Sekunden zu langsam reagiert. Deshalb lesen API und WAF große Bodys als Datenstrom, ohne sie im Speicher zu halten.

### 2.2 Netzwerk und Routing

| Komponente | Umsetzung |
|---|---|
| Ingress (Pfad) | Host `news.bikini-bottom.test`: `/` führt zu `frontend-svc`, `/api` führt zu `waf-svc` und von dort zu `api-svc` |
| Ingress (Host) | Host `grafana.bikini-bottom.test` führt zu `grafana-svc` im Namespace `bbn-monitoring` |
| Namensauflösung | Beide Hostnamen zeigen auf eine Node-IP, eingetragen in `/etc/hosts` des Clients |
| TLS | Selbstsigniertes Zertifikat für beide Hostnamen als Secret `bbn-tls` vom Typ `kubernetes.io/tls`, je einmal in beiden Namespaces. Traefik terminiert TLS. Die Ingress-Objekte sind per Annotation auf den Entrypoint `websecure` beschränkt, über Port 80 ist die Anwendung nicht erreichbar. |
| Services | Alle Dienste als `ClusterIP`. Von außen ist die Anwendung nur über den Ingress erreichbar, es gibt keinen NodePort. |
| Load Balancing | `frontend-svc`, `waf-svc` und `api-svc` verteilen auf ihre Replicas. Nur Pods mit bestandener Readiness-Probe erhalten Anfragen. |
| NetworkPolicies | Grundregel `default-deny` im Namespace `bbn`: jeder eingehende Verkehr ist verboten. Einzeln erlaubt werden: Traefik zu `frontend` und `waf` (`ingress-zugriff`), `waf` zu `api` (`api-zugriff`), `api`, `db-backup` und `db-exporter` zu `db` (`db-zugriff`), Prometheus zu den Metrik-Ports (`metrics-zugriff`). |
| WAF und große Uploads | Für die Route `/api/media` schaltet `waf-config` die Prüfung des Bodys ab. Geprüft werden dort Methode, Header und URL. Nginx reicht den Body ungepuffert an die API weiter. Alle anderen Routen werden vollständig geprüft. |

### 2.3 Storage und Konfiguration

| Komponente | Umsetzung |
|---|---|
| PersistentVolumeClaims | `db-data` (2 Gi) für PostgreSQL, `db-backup` (1 Gi) für die Sicherungen, `prometheus-data` (2 Gi) und `grafana-data` (1 Gi) im Monitoring. StorageClass `local-path`. |
| ConfigMaps | `frontend-nginx` (Nginx-Konfiguration), `api-config` (Datenbank-Host, Anzahl der Render-Plätze, Log-Stufe), `waf-config` (Regeln und Ausnahmen), `db-init` (Schema und Seed-Artikel), dazu `prometheus-config`, `alert-rules`, `alertmanager-config`, `grafana-datasource` und `grafana-dashboards` |
| Secrets | `db-credentials` (Benutzer und Passwort der Datenbank), `api-keys` (Schlüssel der Redaktion), `bbn-tls` (Zertifikat), `grafana-admin`, `alert-webhook`. Die Werte werden beim Einrichten per Skript zufällig erzeugt und stehen nicht im Repository. |

`local-path` legt ein Volume als Verzeichnis auf genau einem Node an und erzwingt die angegebene Größe nicht. Die Größen sind Planwerte, überwacht wird die Datenbankgröße (Abschnitt 4.3). Der CronJob `db-backup` wird per Node-Affinität auf einen anderen Worker gelegt als die Datenbank, damit Daten und Sicherung nicht auf derselben Platte liegen.

### 2.4 Betrieb

Readiness und Liveness prüfen bewusst Verschiedenes. Die Liveness-Probe fragt nur, ob der Prozess selbst noch reagiert. Die Readiness-Probe fragt zusätzlich, ob der Dienst seine Aufgabe gerade erfüllen kann. So führt ein Ausfall der Datenbank nicht dazu, dass Kubernetes gesunde API-Pods in einer Schleife neu startet.

| Dienst | Readiness-Probe | Liveness-Probe | Requests (CPU / RAM) | Limits (CPU / RAM) |
|---|---|---|---|---|
| `frontend` | `GET /` liefert die Startseite | `GET /healthz` (Nginx antwortet) | 25m / 32Mi | 200m / 64Mi |
| `api` | `GET /readyz` prüft die Verbindung zur Datenbank | `GET /healthz` prüft nur den Prozess | 150m / 128Mi | 500m / 384Mi |
| `waf` | `GET /readyz` wird an `/healthz` der API weitergereicht | TCP-Prüfung auf Port 8080 | 100m / 128Mi | 500m / 256Mi |
| `db` | `pg_isready` mit Benutzer und Datenbank | `pg_isready` nur auf den Server, mit längerer Toleranz | 250m / 256Mi | 1000m / 768Mi |
| `db-exporter` | `GET /metrics` | TCP-Prüfung auf Port 9187 | 25m / 32Mi | 100m / 64Mi |
| `db-backup` | keine Probes, weil der Job nur kurz läuft. Überwacht wird der Job-Status. | keine | 50m / 64Mi | 250m / 128Mi |
| Prometheus | `GET /-/ready` | `GET /-/healthy` | 100m / 256Mi | 500m / 768Mi |
| Grafana | `GET /api/health` | TCP-Prüfung auf Port 3000 | 50m / 128Mi | 300m / 256Mi |
| Alertmanager | `GET /-/ready` | `GET /-/healthy` | 25m / 32Mi | 100m / 64Mi |
| kube-state-metrics | `GET /readyz` | `GET /livez` | 25m / 64Mi | 100m / 128Mi |

Bei sechs API-Replicas belegt die Anwendung Requests von rund 1,4 CPU-Kernen, mit Monitoring rund 1,6. Die drei Worker stellen zusammen 6 Kerne und rund 11 GiB RAM bereit, der Autoscaler hat also genug Reserve.

Weitere geplante Maßnahmen: Container laufen ohne Root-Rechte und ohne zusätzliche Capabilities. Wo das Image es zulässt, ist das Dateisystem schreibgeschützt, beschreibbare Pfade wie `/tmp` werden als `emptyDir` eingebunden. Die eigenen Images werden mit Trivy auf bekannte Schwachstellen geprüft. Rolling Update, Rollback und der Ausfall einzelner Pods werden getestet und dokumentiert.

---

## 3. Diagramme

### 3.1 Diagramm 1: Cluster-Architektur und Datenfluss

Durchgezogene Pfeile zeigen den Datenfluss. Gestrichelte Linien zeigen, welche ConfigMaps, Secrets und Volumes ein Pod einbindet und welche Pods eine NetworkPolicy schützt. Jeder Pfeil zu einem Pod im Namespace `bbn` entspricht einer erlaubten Verbindung. Alle anderen Verbindungen sind blockiert.

```mermaid
flowchart TB
    client(["Client im HTW-Netz<br/>Browser oder k6"])
    chat(["Gruppenkanal<br/>Benachrichtigung"])

    subgraph cluster["k3s-Cluster 2 (wikub20v bis wikub23v)"]

        subgraph kubesystem["Namespace kube-system (unverändert)"]
            traefik["Traefik Ingress Controller<br/>Port 443, TLS-Terminierung"]
            metrics["metrics-server"]
        end

        subgraph bbn["Namespace bbn"]
            ingress{{"Ingress bbn<br/>Host news.bikini-bottom.test<br/>/ zu frontend-svc<br/>/api zu waf-svc"}}
            fsvc(["frontend-svc<br/>ClusterIP :8080"])
            fdep["Deployment frontend<br/>2 Pods<br/>Image bbn-frontend:1.0"]
            wsvc(["waf-svc<br/>ClusterIP :8080"])
            wdep["Deployment waf<br/>2 Pods<br/>Image owasp/modsecurity-crs:nginx-alpine"]
            asvc(["api-svc<br/>ClusterIP :3000"])
            adep["Deployment api<br/>2 bis 6 Pods<br/>Image bbn-api:1.0"]
            hpa[/"HorizontalPodAutoscaler api<br/>Ziel 60 % CPU"/]
            dsvc(["db-svc<br/>ClusterIP :5432"])
            ddep["StatefulSet db<br/>1 Pod<br/>Image postgres:16-alpine"]
            bjob["CronJob db-backup<br/>täglich 03:00 Uhr<br/>Image postgres:16-alpine"]
            exsvc(["db-exporter-svc<br/>ClusterIP :9187"])
            pgexp["Deployment db-exporter<br/>1 Pod<br/>Image prometheuscommunity/postgres-exporter"]

            pvcdb[("PVC db-data 2 Gi")]
            pvcbak[("PVC db-backup 1 Gi")]
            cmf[/"ConfigMap frontend-nginx"/]
            cmw[/"ConfigMap waf-config"/]
            cma[/"ConfigMap api-config"/]
            cmd[/"ConfigMap db-init"/]
            sdb[/"Secret db-credentials"/]
            skey[/"Secret api-keys"/]
            stls[/"Secret bbn-tls"/]

            np1["NetworkPolicy default-deny<br/>gilt für alle Pods im Namespace<br/>eingehender Verkehr verboten"]
            np2["NetworkPolicy db-zugriff<br/>nur api, db-backup und db-exporter<br/>dürfen auf db :5432"]
            np3["NetworkPolicy ingress-zugriff<br/>nur Traefik darf auf<br/>frontend und waf :8080"]
            np4["NetworkPolicy api-zugriff<br/>nur waf darf auf api :3000"]
            np5["NetworkPolicy metrics-zugriff<br/>nur Prometheus darf auf<br/>die Metrik-Ports"]
        end

        subgraph mon["Namespace bbn-monitoring"]
            ingmon{{"Ingress monitoring<br/>Host grafana.bikini-bottom.test"}}
            gsvc(["grafana-svc<br/>ClusterIP :3000"])
            graf["Deployment grafana<br/>1 Pod<br/>Image grafana/grafana"]
            psvc(["prometheus-svc<br/>ClusterIP :9090"])
            prom["Deployment prometheus<br/>1 Pod<br/>Image prom/prometheus"]
            amsvc(["alertmanager-svc<br/>ClusterIP :9093"])
            am["Deployment alertmanager<br/>1 Pod<br/>Image prom/alertmanager"]
            ksmsvc(["kube-state-metrics-svc<br/>ClusterIP :8080"])
            ksm["Deployment kube-state-metrics<br/>1 Pod<br/>Image kube-state-metrics"]
            pvcprom[("PVC prometheus-data 2 Gi")]
            pvcgraf[("PVC grafana-data 1 Gi")]
            cmprom[/"ConfigMaps prometheus-config<br/>und alert-rules"/]
            cmgraf[/"ConfigMaps grafana-datasource<br/>und grafana-dashboards"/]
            cmam[/"ConfigMap alertmanager-config"/]
            sgraf[/"Secret grafana-admin"/]
            shook[/"Secret alert-webhook"/]
            stlsmon[/"Secret bbn-tls"/]
        end
    end

    client -->|"HTTPS 443"| traefik
    traefik --> ingress & ingmon
    ingress -->|"/"| fsvc --> fdep
    ingress -->|"/api"| wsvc --> wdep
    wdep -->|"geprüfte Anfragen"| asvc --> adep
    adep -->|"SQL"| dsvc --> ddep
    bjob -->|"pg_dump"| dsvc
    pgexp -->|"Statistiken"| dsvc
    ingmon --> gsvc --> graf
    graf -->|"PromQL"| psvc --> prom
    prom -->|"Alerts"| amsvc --> am
    am -->|"Webhook"| chat
    prom -->|"scrape /metrics"| adep
    prom -->|"scrape"| exsvc --> pgexp
    prom -->|"scrape"| ksmsvc --> ksm
    prom -->|"scrape"| traefik
    metrics -->|"CPU-Werte"| hpa -->|"skaliert"| adep

    ddep -.- pvcdb & cmd & sdb
    bjob -.- pvcbak & sdb
    pgexp -.- sdb
    fdep -.- cmf
    wdep -.- cmw
    adep -.- cma & sdb & skey
    ingress -.- stls
    ingmon -.- stlsmon
    prom -.- pvcprom & cmprom
    graf -.- pvcgraf & cmgraf & sgraf
    am -.- cmam & shook
    np2 -.-|"schützt"| ddep
    np3 -.-|"schützt"| fdep & wdep
    np4 -.-|"schützt"| adep
    np5 -.-|"schützt"| pgexp
```

**Erlaubte und blockierte Wege im Namespace `bbn`**

| Von | Nach | Port | Status |
|---|---|---|---|
| Traefik (`kube-system`) | `frontend`, `waf` | 8080 | erlaubt |
| `waf` | `api` | 3000 | erlaubt |
| `api`, `db-backup`, `db-exporter` | `db` | 5432 | erlaubt |
| Prometheus (`bbn-monitoring`) | `api`, `db-exporter` | 3000, 9187 | erlaubt |
| Traefik oder `frontend` | `api` direkt, an der WAF vorbei | 3000 | blockiert |
| `frontend`, `waf` oder fremde Pods | `db` | 5432 | blockiert |
| Alle übrigen Pods aus anderen Namespaces | alle Pods in `bbn` | alle | blockiert |

### 3.2 Diagramm 2: Service-Abhängigkeiten und Resilienz

Durchgezogene Pfeile bedeuten „ruft auf“. Gestrichelte Pfeile mit Beschriftung bedeuten „wird nur bereit, wenn das Ziel bereit ist“ (Readiness-Abhängigkeit).

```mermaid
flowchart LR
    client(["Client"])
    chat(["Gruppenkanal"])

    traefik["Traefik<br/>1 Instanz, von k3s bereitgestellt"]

    frontend["frontend<br/>2 Replicas<br/>Liveness: Nginx antwortet<br/>Readiness: Startseite lieferbar"]
    waf["waf<br/>2 Replicas<br/>Liveness: Port offen<br/>Readiness: API erreichbar"]
    api["api<br/>2 bis 6 Replicas per HPA<br/>Liveness: Prozess antwortet<br/>Readiness: Datenbank erreichbar"]
    db[("db<br/>1 Replica, StatefulSet<br/>Daten auf PVC<br/>Liveness und Readiness: pg_isready")]
    backup["db-backup<br/>CronJob täglich"]
    exporter["db-exporter<br/>1 Replica"]

    subgraph beobachtung["Überwachung, je 1 Replica"]
        prom["prometheus"]
        graf["grafana"]
        am["alertmanager"]
        ksm["kube-state-metrics"]
    end

    heal{{"Selbstheilung<br/>Kubelet startet Container neu, wenn Liveness fehlschlägt<br/>Service nimmt Pods ohne Readiness aus der Verteilung<br/>Deployment und StatefulSet ersetzen fehlende Pods<br/>HPA ergänzt Replicas bei Last"}}

    client --> traefik
    traefik --> frontend & waf & graf
    waf --> api
    api --> db
    backup --> db
    exporter --> db
    prom --> api & exporter & ksm & traefik
    graf --> prom
    prom --> am
    am --> chat

    waf -.->|"bereit nur mit"| api
    api -.->|"bereit nur mit"| db

    heal -.-> frontend & waf & api & db & beobachtung
```

**Ausfallauswirkungen und Wiederherstellung**

| Ausfall | Auswirkung für Nutzer | Betroffene Dienste | Automatische Reaktion | Manueller Eingriff |
|---|---|---|---|---|
| Ein `frontend`-Pod | Keine. Der zweite Pod übernimmt. | keine | Der Service verteilt nur noch auf den gesunden Pod. Das Deployment startet Ersatz. | nicht nötig |
| Ein `api`-Pod | Laufende Anfragen an diesen Pod brechen ab. Neue Anfragen gehen an die übrigen Pods. | keine | Wie oben. Unter Last ergänzt der HPA weitere Pods. | nicht nötig |
| Alle `api`-Pods | Seite lädt, Artikel und Suche zeigen eine Fehlermeldung. | `waf` wird „not ready“ | Das Deployment startet neue Pods. Alert zu verfügbaren Replicas. | nur wenn die Pods nicht starten (Image, Konfiguration) |
| Ein `waf`-Pod | Keine. Der zweite Pod übernimmt. | keine | Wie bei `frontend`. | nicht nötig |
| Alle `waf`-Pods | Seite lädt, alle API-Aufrufe schlagen fehl. | `api` ist gesund, aber nicht erreichbar | Das Deployment startet neue Pods. Alert zum 5xx-Anteil. | nur bei fehlerhafter WAF-Konfiguration |
| `db`-Pod | Seite lädt, alle API-Aufrufe schlagen fehl, bis die Datenbank wieder läuft (erwartet unter einer Minute). | `api` und `waf` werden „not ready“, aber nicht neu gestartet | Das StatefulSet startet den Pod neu, das Volume bleibt erhalten. Die `api`-Pods werden von selbst wieder bereit. | nur bei beschädigten Daten: Rücksicherung aus dem Backup |
| Ein Worker-Node | Die Replicas auf den anderen Nodes arbeiten weiter. Liefen `db` oder Traefik auf diesem Node, ist die Anwendung gestört. | je nach Node | Kubernetes plant die Pods der Deployments nach etwa fünf Minuten auf andere Nodes um. | bei `db` nötig, weil das `local-path`-Volume an den Node gebunden ist |
| Traefik | Anwendung und Grafana sind von außen nicht erreichbar. | alle von außen erreichbaren Dienste | k3s startet den Traefik-Pod neu. | liegt außerhalb unserer Namespaces (Eskalationsstufe 4) |
| Prometheus, Grafana, Alertmanager oder ein Exporter | Keine für Leserinnen und Leser. Die Überwachung ist ganz oder teilweise blind. | Dashboards und Alerting | Das Deployment startet den Pod neu. | Kontrolle, ob Daten vollständig sind und Alerts wieder ankommen |

Die Datenbank ist der einzige eigene Dienst im Anfragepfad ohne Replikat und damit die bekannte Schwachstelle. Wir nehmen das für die Belegarbeit hin und mindern das Risiko durch das persistente Volume, die tägliche Sicherung auf einem anderen Node und einen eigenen Alert. Die Monitoring-Dienste laufen ebenfalls einfach, ihr Ausfall betrifft aber keine Nutzer.

---

## 4. Monitoring-Konzept

### 4.1 Ebene 1: Pod-Gesundheit

Jeder Dienst erhält eine Readiness- und eine Liveness-Probe (Tabelle in Abschnitt 2.4).

**Wann gilt ein Pod als „not ready“?** Wenn die Readiness-Probe dreimal hintereinander fehlschlägt. Beispiele: Die API erreicht die Datenbank nicht, die WAF erreicht die API nicht, ein Pod startet gerade erst. Kubernetes nimmt den Pod dann aus den Endpunkten des Service. Er bekommt keine neuen Anfragen, läuft aber weiter. Besteht die Probe wieder, wird er automatisch wieder aufgenommen.

**Wann gilt ein Pod als „unhealthy“?** Wenn die Liveness-Probe dreimal hintereinander fehlschlägt. Beispiele: Der Node.js-Prozess hängt und antwortet nicht mehr, Nginx nimmt keine Verbindungen an. Das Kubelet beendet den Container und startet ihn neu. Wiederholt sich das, verlängert Kubernetes die Pausen zwischen den Versuchen (`CrashLoopBackOff`).

### 4.2 Ebene 2: Metriken-Erfassung

**Wie wird überwacht?** Wir setzen Option 1 der Aufgabenstellung um und ergänzen einen Alertmanager. Die Komponenten laufen als Deployments und werden durch eigene Manifeste beschrieben.

| Komponente | Aufgabe | Manifeste |
|---|---|---|
| Prometheus | Sammelt alle 15 Sekunden Metriken und wertet die Alert-Regeln aus. Aufbewahrung 7 Tage. | Deployment, Service, PVC, ConfigMaps für Konfiguration und Regeln, ServiceAccount mit ClusterRole (nur lesend) |
| Grafana | Zeigt Dashboards. Datenquelle und Dashboards werden beim Start aus ConfigMaps geladen. | Deployment, Service, Ingress, PVC, ConfigMaps, Secret für das Admin-Passwort |
| Alertmanager | Bündelt Alerts und verschickt Benachrichtigungen. | Deployment, Service, ConfigMap, Secret für die Webhook-Adresse |
| kube-state-metrics | Liefert den Zustand der Kubernetes-Objekte (Replicas, Pod-Status, Neustarts, Jobs). | Deployment, Service, ServiceAccount mit ClusterRole (nur lesend) |
| `db-exporter` | Liefert Metriken aus PostgreSQL (Erreichbarkeit, Verbindungen, Datenbankgröße). Läuft im Namespace `bbn`. | Deployment, Service |

**Quellen der geforderten Metriken**

| Geforderte Metrik | Quelle |
|---|---|
| CPU und Speicher je Pod | cAdvisor im Kubelet, von Prometheus abgefragt. Zur Kontrolle `kubectl top pod`. |
| Laufende und gewünschte Replicas je Deployment | kube-state-metrics |
| Request-Rate und Antwortzeiten am Ingress | Metrik-Endpunkt des Traefik-Pods, den Prometheus direkt abfragt. An Traefik wird dafür nichts geändert. Zusätzlich liefert die API eigene Werte je Route über `/metrics`. |
| Health-Status aller Pods | kube-state-metrics (Bereitschaft, Neustarts, `CrashLoopBackOff`) |
| Lasttest-Ergebnisse des langlaufenden Endpunkts | k6 (Durchsatz, p50, p95, p99 bei 1, 2 und 3 Replicas und mit HPA), dazu das Histogramm der API in Grafana |

Geplante Dashboards: eine Übersicht (Verfügbarkeit, Replicas, Request-Rate, Fehlerquote), ein Dashboard für die API (Latenz je Route, belegte Render-Plätze, Länge der Warteschlange, Replicas im Zeitverlauf) und eines für Ressourcen (CPU und Speicher je Pod im Verhältnis zu den Limits).

### 4.3 Ebene 3: Alerting

Wir setzen den **Prometheus Alertmanager** ein. Die Regeln liegen als ConfigMap vor. Jede Regel hat die Stufe `warning` oder `critical`.

**Was wird überwacht?**

| Metrik | Quelle | Warnschwelle | Kritisch-Schwelle | Begründung | Aktion |
|---|---|---|---|---|---|
| CPU-Auslastung je Pod im Verhältnis zum Limit | cAdvisor | über 75 % für 5 Min. | über 90 % für 2 Min. | Bei der API greift der HPA schon vorher ein. Bleibt die Last trotzdem hoch, reicht die Skalierung nicht aus. | Alert, Obergrenze des HPA oder Limits prüfen |
| Arbeitsspeicher je Pod im Verhältnis zum Limit | cAdvisor | über 80 % für 5 Min. | über 92 % für 2 Min. | Ab 100 % beendet der Kernel den Container (OOM-Kill). Die Warnung lässt Zeit zum Reagieren. | Alert, Limit prüfen oder Speicherleck suchen |
| Request-Rate am Ingress | Traefik | keine, nur Anzeige | keine | Bezugsgröße für Fehlerquote und Lasttests. | keine |
| Anteil HTTP-5xx am Ingress | Traefik | über 1 % für 2 Min. | über 5 % für 1 Min. | Im Normalbetrieb gibt es keine 5xx-Antworten. 1 % filtert einzelne Ausreißer heraus, 5 % bedeutet eine spürbare Störung. | sofortiger Alert |
| Antwortzeit am Ingress (p95, ohne Wochenrückblick und Upload) | Traefik | über 1 s für 5 Min. | über 3 s für 2 Min. | Misst die ganze Strecke über Traefik, WAF und API aus Sicht der Nutzer. | WAF und API prüfen |
| Latenz lesender Routen (p95) | Histogramm der API | über 500 ms für 5 Min. | über 2 s für 2 Min. | Entspricht der Anforderung an die Antwortzeit aus Abschnitt 1.3. | Datenbank und Auslastung prüfen |
| Latenz Wochenrückblick (p95) | Histogramm der API | über 4 s für 3 Min. | über 10 s für 2 Min. | Normal sind 2 s. Ab 4 s wartet eine Anfrage mindestens einen ganzen Durchgang. Ab 10 s ist der Dienst praktisch nicht mehr nutzbar. | Skalierung prüfen |
| Länge der Render-Warteschlange je Pod | Metrik der API | über 20 für 2 Min. | über 100 für 2 Min. | 20 wartende Anfragen bedeuten rund 10 s Wartezeit bei vier Plätzen. | Skalierung prüfen |
| Verfügbare Replicas | kube-state-metrics | weniger als gewünscht für 2 Min. | keine verfügbar für 30 s | Kurze Abweichungen sind bei Updates normal. Zwei Minuten liegen über der üblichen Startzeit. | Alert, Ursache in Events und Logs suchen |
| Pod-Status | kube-state-metrics | „not ready“ länger als 1 Min. | mehr als 3 Neustarts in 10 Min. | Ein einzelner Neustart ist Selbstheilung. Viele Neustarts sind ein dauerhafter Fehler. | Neustart durch Kubelet, bei Schleife manuelle Analyse |
| HPA am Maximum | kube-state-metrics | 6 von 6 Replicas für 10 Min. | keine | Die Reserve ist aufgebraucht, weitere Last führt zu Wartezeiten. | Obergrenze oder Ressourcen anpassen |
| Datenbank erreichbar | `db-exporter` | keine | `pg_up` gleich 0 für 30 s | Ohne Datenbank funktioniert kein API-Aufruf. | sofortiger Alert |
| Datenbank-Verbindungen | `db-exporter` | über 70 % von `max_connections` | über 90 % | Bei 100 % lehnt PostgreSQL neue Verbindungen ab. | Pool-Größe der API prüfen |
| Datenbankgröße im Verhältnis zur geplanten Volume-Größe | `db-exporter` | über 70 % | über 90 % | Näherungswert, weil `local-path` die Größe nicht erzwingt. Eine volle Platte stoppt die Datenbank. | aufräumen oder Volume größer planen |
| Alter der letzten Sicherung | kube-state-metrics (letzter erfolgreicher Job) | älter als 26 h | älter als 50 h | Die Sicherung läuft täglich. 26 h erlauben etwas Verzug, 50 h bedeuten zwei Ausfälle in Folge. | CronJob prüfen |

**Wer wird informiert?**

| Stufe | Auslöser | Empfänger | Reaktionszeit |
|---|---|---|---|
| 1 | Alert der Stufe `warning` | Gruppenkanal im Messenger per Webhook | Sichtung am selben Tag |
| 2 | Alert der Stufe `critical` | Gruppenkanal mit Erwähnung des diensthabenden Gruppenmitglieds (wöchentlicher Wechsel) | innerhalb von 30 Minuten |
| 3 | `critical` länger als 30 Minuten ungelöst, erneute Benachrichtigung durch den Alertmanager | gesamte Gruppe | gemeinsame Fehlersuche |
| 4 | Ursache liegt außerhalb unserer Namespaces (Node, Netz, k3s, Traefik) | Betreuer des Clusters (Laboringenieur, Prof. Witt) | nach Absprache |

Ist ein Alert behoben, verschickt der Alertmanager eine Entwarnung in denselben Kanal.

**Was passiert bei Ausfall?**

1. **Readiness schlägt fehl:** Der Pod wird aus dem Service genommen und erhält keinen Verkehr mehr. Die übrigen Replicas bedienen alle Anfragen. Es gibt keinen Neustart.
2. **Liveness schlägt fehl:** Das Kubelet startet den Container neu. Bis er wieder bereit ist, bleibt er aus dem Service ausgeschlossen.
3. **Pod fällt ganz aus:** Das Deployment oder StatefulSet erzeugt einen neuen Pod.
4. **Node fällt aus:** Kubernetes plant die Pods der Deployments nach etwa fünf Minuten auf andere Nodes um. Der Datenbank-Pod kommt erst mit seinem Node zurück, weil sein Volume dort liegt.
5. **Last steigt:** Der HPA erhöht die Zahl der API-Replicas und senkt sie nach Abklingen der Last wieder.

**Manueller Eingriff ist nötig**, wenn die Selbstheilung nicht greift: bei `CrashLoopBackOff` (fehlerhafte Konfiguration oder defektes Image), bei `ErrImageNeverPull` (Image fehlt auf dem Node), bei Pods im Zustand `Pending` (zu wenig Ressourcen), bei einer vollen Platte, bei beschädigten Daten (Rücksicherung) und beim Ausfall des Nodes, auf dem das Datenbank-Volume liegt. Ein fehlerhaftes Update wird mit `kubectl rollout undo` zurückgenommen.

---

## 5. Abgabe-Checkliste

### Dokumentation

- [x] Anwendungsbeschreibung (max. 2 Seiten) inkl. Dienste-Zerlegung und Technologie-Stack (Abschnitt 1)
- [x] Beschreibung des langlaufenden Endpunkts inkl. Begründung der simulierten Laufzeit (Abschnitt 1.4)
- [x] Diagramm 1: Cluster-Architektur und Datenfluss (Abschnitt 3.1)
- [x] Diagramm 2: Service-Abhängigkeiten und Resilienz (Abschnitt 3.2)
- [x] Monitoring-Konzept mit Metrik-Tabelle (Abschnitt 4)

### Kubernetes-Ressourcen (geplant, noch nicht implementiert)

| Anforderung | Geplante Umsetzung | Abschnitt |
|---|---|---|
| Deployments für alle Dienste, mindestens einer mit `replicas ≥ 2` | `frontend` (2), `waf` (2), `api` (2 bis 6), `db-exporter` (1), dazu `db` als StatefulSet | 2.1 |
| Services | `ClusterIP` für alle Dienste, Erreichbarkeit von außen über den Ingress | 2.2 |
| Ingress mit Path- oder Host-basiertem Routing | Pfade `/` und `/api`, zusätzlich eigener Host für Grafana | 2.2 |
| PersistentVolumeClaims für die Datenbank | `db-data`, dazu Volumes für Sicherung und Monitoring | 2.3 |
| ConfigMaps für Konfigurationsdateien | Nginx, API, WAF, Datenbank-Schema, Prometheus, Alertmanager, Grafana | 2.3 |
| Secrets für Passwörter und sensible Daten | Datenbank, API-Schlüssel, TLS, Grafana, Webhook | 2.3 |
| NetworkPolicy für den Datenbankzugriff | `default-deny` und `db-zugriff`, dazu drei weitere Regeln | 2.2 und 3.1 |
| Liveness- und Readiness-Probes für alle Dienste | je Dienst unterschiedlich definiert | 2.4 |
| Ressourcenlimits für alle Dienste | Requests und Limits für CPU und RAM | 2.4 |
| TLS-Terminierung am Ingress | selbstsigniertes Zertifikat als TLS-Secret | 2.2 |
| Monitoring-Stack | Prometheus, Grafana, Alertmanager, kube-state-metrics, `db-exporter` | 4 |

---

## Quellen

- Kubernetes Authors: *Kubernetes Documentation*. https://kubernetes.io/docs/
- k3s Project: *k3s Documentation*. https://docs.k3s.io/
- Traefik Labs: *Traefik Proxy Documentation*. https://doc.traefik.io/traefik/
- Prometheus Authors: *Prometheus Documentation*. https://prometheus.io/docs/
- Grafana Labs: *Grafana Documentation* und *k6 Documentation*. https://grafana.com/docs/
- PostgreSQL Global Development Group: *Full Text Search*. https://www.postgresql.org/docs/16/textsearch.html
- OWASP: *ModSecurity Core Rule Set*. https://coreruleset.org/
- BSI: *SYS.1.6 Containerisierung*. https://www.bsi.bund.de
