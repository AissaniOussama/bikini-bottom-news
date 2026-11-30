// Gemeinsame Einstellungen aller k6-Skripte von Bikini Bottom News.
//
// Benutzung: wird von web.js, data.js, data5mb.js und report.js importiert.
// Gesteuert wird alles über Umgebungsvariablen (k6 run -e NAME=wert ...):
//   SCENARIO         Name des Szenarios, siehe lib/scenarios.js (Pflicht)
//   BASE_URL         Ziel, Standard https://news.bikini-bottom.test
//   TARGET_IP        IP, auf die der Hostname aus BASE_URL abgebildet wird
//                    (im Cluster die ClusterIP des Traefik-Service). Der
//                    Host-Header und der TLS-Servername bleiben dabei erhalten.
//   REQUEST_TIMEOUT  Timeout je Anfrage, z. B. 120s (Standard je Skript)
//   API_KEY          Schlüssel für den Wochenrückblick (nur report.js)
//   SUMMARY_FILE     Pfad der JSON-Auswertung, Standard summary.json
//
// Diese Datei läuft im init-Kontext jeder VU. Sie enthält deshalb nur
// leichte Berechnungen und keine großen Datenstrukturen.

// Liest eine Umgebungsvariable. Leere Zeichenketten gelten als nicht gesetzt,
// weil die Job-Vorlage alle Variablen immer anlegt.
export function env(name, fallback) {
  const value = __ENV[name];
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback;
  }
  return String(value).trim();
}

export const BASE_URL = env('BASE_URL', 'https://news.bikini-bottom.test').replace(/\/+$/, '');
export const TARGET_IP = env('TARGET_IP', '');
export const SCENARIO = env('SCENARIO', '');
export const SUMMARY_FILE = env('SUMMARY_FILE', 'summary.json');

// k6 bringt keine URL-Klasse mit, deshalb wird der Hostname von Hand zerlegt.
export function hostOf(url) {
  const match = /^[a-z][a-z0-9+.-]*:\/\/(\[[^\]]+\]|[^\/:?#]+)(?::(\d+))?/i.exec(url);
  if (!match) {
    throw new Error('BASE_URL ist keine gültige URL: ' + url);
  }
  return { host: match[1], port: match[2] || '' };
}

// Wandelt Angaben wie "120s", "2m", "1500ms" oder "90" (Sekunden) in Sekunden um.
export function toSeconds(text) {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(String(text).trim());
  if (!match) {
    throw new Error('Ungültige Zeitangabe: ' + text);
  }
  const factor = { ms: 0.001, s: 1, m: 60, h: 3600 }[match[2] || 's'];
  return Number(match[1]) * factor;
}

// Liefert den Timeout je Anfrage als k6-Zeichenkette, z. B. "120s".
export function requestTimeout(defaultValue) {
  const seconds = toSeconds(env('REQUEST_TIMEOUT', defaultValue));
  return seconds + 's';
}

// Optionen, die für jedes Szenario gleich sind.
export function baseOptions() {
  const options = {
    // Das Zertifikat ist selbstsigniert.
    insecureSkipTLSVerify: true,
    // Kennzahlen, die handleSummary für http_req_duration bekommt.
    summaryTrendStats: ['min', 'avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
    // Kein Aufruf nach außen, der Cluster hat nur einen Proxy.
    noUsageReport: true,
    userAgent: 'bbn-loadtest-k6/1.0',
  };
  if (TARGET_IP !== '') {
    const target = hostOf(BASE_URL);
    // hosts ersetzt nur die DNS-Auflösung. SNI und Host-Header bleiben
    // news.bikini-bottom.test, damit Traefik den richtigen Ingress wählt.
    options.hosts = {};
    options.hosts[target.host] = TARGET_IP;
  }
  return options;
}
