// k6-Lasttest für den langlaufenden Endpunkt (POST /api/reports/weekly).
//
// Szenarien: report_10_parallel (10 parallele Anfragen ohne Ramp-up),
//            report_sustained   (konstante Ankunftsrate über 3 Minuten, damit
//                                der HPA der API hochskaliert)
//
// Benutzung lokal:
//   k6 run -e SCENARIO=report_10_parallel -e API_KEY=<Schlüssel> \
//          -e TARGET_IP=<IP von Traefik> loadtests/k6/report.js
// Im Cluster: loadtests/run.sh report_10_parallel
//   (run.sh kopiert den Schlüssel aus dem Secret api-keys in ein Secret des
//   Namespace bbn-loadtest, er steht in keiner Datei).
// Zusätzliche Variablen für report_sustained: RATE (Berichte je Sekunde,
// Standard 3) und DURATION (Standard 3m).

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';
import { BASE_URL, SCENARIO, env, requestTimeout } from './lib/config.js';
import { buildOptions, scenarioDef, startDelay } from './lib/scenarios.js';
import { countStatus, makeSummary } from './lib/summary.js';

const TIMEOUT_DEFAULT = '120s';
const def = scenarioDef(SCENARIO, 'report');
const timeout = requestTimeout(TIMEOUT_DEFAULT);
const apiKey = env('API_KEY', '');

if (apiKey === '') {
  throw new Error('API_KEY fehlt. Der Wochenrückblick verlangt den Header X-API-Key.');
}

export const options = buildOptions(SCENARIO, 'report', TIMEOUT_DEFAULT);

http.setResponseCallback(http.expectedStatuses(200));

// Wartezeit in der Warteschlange und reine Renderzeit, wie die API sie meldet.
const waited = new Trend('bbn_report_waited_ms');
const rendered = new Trend('bbn_report_render_ms');

const params = {
  headers: { 'X-API-Key': apiKey },
  timeout: timeout,
  tags: { endpunkt: 'wochenrueckblick' },
};

export default function () {
  sleep(startDelay(def));
  const response = http.post(BASE_URL + '/api/reports/weekly', null, params);
  countStatus(response);
  let report = null;
  try {
    report = response.json();
  } catch (error) {
    report = null;
  }
  check(response, {
    'Status ist 200': (r) => r.status === 200,
    'Antwort enthält eine reportId': () => report !== null && typeof report.reportId === 'string',
  });
  if (report !== null && typeof report.waitedMs === 'number') {
    waited.add(report.waitedMs);
  }
  if (report !== null && typeof report.renderMs === 'number') {
    rendered.add(report.renderMs);
  }
}

function trend(data, name) {
  const metric = data.metrics[name];
  if (!metric || !metric.values) {
    return null;
  }
  return {
    p50: metric.values.med,
    p95: metric.values['p(95)'],
    p99: metric.values['p(99)'],
    max: metric.values.max,
  };
}

const summarize = makeSummary({ endpunkt: 'POST /api/reports/weekly' });

export function handleSummary(data) {
  const output = summarize(data);
  // Zusatzzeile mit den Werten, die die API selbst gemessen hat.
  const w = trend(data, 'bbn_report_waited_ms');
  const r = trend(data, 'bbn_report_render_ms');
  if (w && r) {
    output.stdout = 'Wochenrückblick laut API: Wartezeit p50=' + Math.round(w.p50) + ' ms p95='
      + Math.round(w.p95) + ' ms max=' + Math.round(w.max) + ' ms, Renderzeit p50='
      + Math.round(r.p50) + ' ms max=' + Math.round(r.max) + ' ms\n' + output.stdout;
  }
  return output;
}
