// Auswertung am Ende eines k6-Laufs.
//
// Benutzung in jedem Skript:
//   import { makeSummary, countStatus } from './lib/summary.js';
//   export const handleSummary = makeSummary({ endpoint: 'GET /' });
//   ... im default-Teil nach jeder Anfrage: countStatus(response);
//
// handleSummary schreibt
//   1. eine Textauswertung mit einer Ergebniszeile ("ERGEBNIS ...") auf stdout,
//   2. die JSON-Auswertung zwischen zwei Markierungszeilen auf stdout
//      (run.sh schneidet sie aus dem Log des Jobs heraus),
//   3. die JSON-Auswertung in die Datei SUMMARY_FILE (Standard summary.json).

import { Counter } from 'k6/metrics';
import { BASE_URL, SCENARIO, SUMMARY_FILE, TARGET_IP } from './config.js';

export const JSON_BEGIN = '-----BBN-SUMMARY-JSON-BEGIN-----';
export const JSON_END = '-----BBN-SUMMARY-JSON-END-----';

// Eigene Zähler je Statusklasse. Tags auf einem einzigen Zähler würden in
// handleSummary nur erscheinen, wenn es dazu Thresholds gibt.
const status2xx = new Counter('bbn_status_2xx');
const status3xx = new Counter('bbn_status_3xx');
const status429 = new Counter('bbn_status_429');
const status4xx = new Counter('bbn_status_4xx_sonstige');
const status5xx = new Counter('bbn_status_5xx');
const statusNone = new Counter('bbn_status_keine_antwort');

// Zählt die Antwort in der passenden Statusklasse. Status 0 bedeutet bei k6:
// keine Antwort (Timeout, Verbindungsfehler, TLS-Fehler).
export function countStatus(response) {
  const status = response ? response.status : 0;
  if (status >= 200 && status < 300) {
    status2xx.add(1);
  } else if (status >= 300 && status < 400) {
    status3xx.add(1);
  } else if (status === 429) {
    status429.add(1);
  } else if (status >= 400 && status < 500) {
    status4xx.add(1);
  } else if (status >= 500) {
    status5xx.add(1);
  } else {
    statusNone.add(1);
  }
}

function value(data, metric, key, fallback) {
  const entry = data.metrics[metric];
  if (!entry || !entry.values || entry.values[key] === undefined || entry.values[key] === null) {
    return fallback;
  }
  return entry.values[key];
}

function round(number, digits) {
  const factor = Math.pow(10, digits);
  return Math.round(number * factor) / factor;
}

// Sammelt alle Thresholds und ob sie eingehalten wurden.
function thresholdResults(data) {
  const results = [];
  for (const name of Object.keys(data.metrics)) {
    const thresholds = data.metrics[name].thresholds;
    if (!thresholds) {
      continue;
    }
    for (const expression of Object.keys(thresholds)) {
      results.push({ metric: name, threshold: expression, ok: thresholds[expression].ok === true });
    }
  }
  return results;
}

export function buildResult(data, extra) {
  const thresholds = thresholdResults(data);
  const requests = value(data, 'http_reqs', 'count', 0);
  const checksPassed = value(data, 'checks', 'passes', 0);
  const checksFailed = value(data, 'checks', 'fails', 0);
  const durationS = data.state && data.state.testRunDurationMs
    ? data.state.testRunDurationMs / 1000
    : 0;
  const passed = requests > 0 && thresholds.every((entry) => entry.ok);

  return Object.assign({
    werkzeug: 'k6',
    szenario: SCENARIO,
    ziel: BASE_URL,
    zielIp: TARGET_IP || null,
    zeitpunkt: new Date().toISOString(),
    bestanden: passed,
    laufzeitSekunden: round(durationS, 2),
    anfragen: requests,
    anfragenJeSekunde: round(value(data, 'http_reqs', 'rate', 0), 2),
    fehlerquote: round(value(data, 'http_req_failed', 'rate', 0), 6),
    checks: { bestanden: checksPassed, fehlgeschlagen: checksFailed },
    status: {
      '2xx': value(data, 'bbn_status_2xx', 'count', 0),
      '3xx': value(data, 'bbn_status_3xx', 'count', 0),
      '429': value(data, 'bbn_status_429', 'count', 0),
      '4xx_sonstige': value(data, 'bbn_status_4xx_sonstige', 'count', 0),
      '5xx': value(data, 'bbn_status_5xx', 'count', 0),
      keine_antwort: value(data, 'bbn_status_keine_antwort', 'count', 0),
    },
    dauerMs: {
      min: round(value(data, 'http_req_duration', 'min', 0), 2),
      mittel: round(value(data, 'http_req_duration', 'avg', 0), 2),
      p50: round(value(data, 'http_req_duration', 'med', 0), 2),
      p90: round(value(data, 'http_req_duration', 'p(90)', 0), 2),
      p95: round(value(data, 'http_req_duration', 'p(95)', 0), 2),
      p99: round(value(data, 'http_req_duration', 'p(99)', 0), 2),
      max: round(value(data, 'http_req_duration', 'max', 0), 2),
    },
    iterationen: value(data, 'iterations', 'count', 0),
    // Nur bei konstanter Ankunftsrate: Anfragen, die k6 nicht starten konnte,
    // weil alle VUs noch beschäftigt waren.
    verworfeneIterationen: value(data, 'dropped_iterations', 'count', 0),
    maxVUs: value(data, 'vus_max', 'max', value(data, 'vus_max', 'value', 0)),
    gesendetBytes: value(data, 'data_sent', 'count', 0),
    empfangenBytes: value(data, 'data_received', 'count', 0),
    thresholds: thresholds,
  }, extra || {});
}

export function renderText(result) {
  const d = result.dauerMs;
  const s = result.status;
  const lines = [];
  lines.push('');
  lines.push('Lasttest ' + result.szenario + ' (' + (result.endpunkt || '') + ') gegen ' + result.ziel);
  lines.push('  Anfragen:      ' + result.anfragen + ' in ' + result.laufzeitSekunden + ' s ('
    + result.anfragenJeSekunde + ' je Sekunde)');
  lines.push('  Status:        2xx=' + s['2xx'] + ' 3xx=' + s['3xx'] + ' 429=' + s['429']
    + ' 4xx(sonst)=' + s['4xx_sonstige'] + ' 5xx=' + s['5xx'] + ' keine Antwort=' + s.keine_antwort);
  lines.push('  Dauer in ms:   min=' + d.min + ' p50=' + d.p50 + ' p90=' + d.p90 + ' p95=' + d.p95
    + ' p99=' + d.p99 + ' max=' + d.max);
  lines.push('  Checks:        ' + result.checks.bestanden + ' bestanden, '
    + result.checks.fehlgeschlagen + ' fehlgeschlagen');
  lines.push('  Verworfen:     ' + result.verworfeneIterationen + ' Iterationen, maximale VUs '
    + result.maxVUs);
  lines.push('  Datenmenge:    gesendet ' + result.gesendetBytes + ' Bytes, empfangen '
    + result.empfangenBytes + ' Bytes');
  for (const entry of result.thresholds) {
    lines.push('  Threshold:     ' + entry.metric + ' ' + entry.threshold + ' -> '
      + (entry.ok ? 'eingehalten' : 'VERLETZT'));
  }
  lines.push('ERGEBNIS ' + result.szenario + ': ' + (result.bestanden ? 'BESTANDEN' : 'NICHT BESTANDEN')
    + ' | Anfragen ' + result.anfragen
    + ' | Fehlerquote ' + round(result.fehlerquote * 100, 2) + ' %'
    + ' | p50 ' + d.p50 + ' ms | p95 ' + d.p95 + ' ms | p99 ' + d.p99 + ' ms | max ' + d.max + ' ms');
  lines.push('');
  return lines.join('\n');
}

// Liefert die Funktion, die ein Skript als handleSummary exportiert.
export function makeSummary(extra) {
  return function handleSummary(data) {
    const result = buildResult(data, extra);
    const json = JSON.stringify(result, null, 2);
    const output = {
      stdout: renderText(result) + JSON_BEGIN + '\n' + json + '\n' + JSON_END + '\n',
    };
    if (SUMMARY_FILE !== '' && SUMMARY_FILE !== '-') {
      output[SUMMARY_FILE] = json + '\n';
    }
    return output;
  };
}
