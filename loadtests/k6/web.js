// k6-Lasttest für die Webseite (GET /).
//
// Szenarien: web_10_0s, web_100_1s, web_1000_5s, web_1000_1s,
//            web_rate_1000rpm_10m
//
// Benutzung lokal (k6 ab Version 1.0):
//   k6 run -e SCENARIO=web_100_1s -e TARGET_IP=<IP von Traefik> loadtests/k6/web.js
// Im Cluster: loadtests/run.sh web_100_1s
// Weitere Variablen stehen im Kopf von lib/config.js.

import http from 'k6/http';
import { check, sleep } from 'k6';
import { BASE_URL, SCENARIO, requestTimeout } from './lib/config.js';
import { buildOptions, scenarioDef, startDelay } from './lib/scenarios.js';
import { countStatus, makeSummary } from './lib/summary.js';

const TIMEOUT_DEFAULT = '120s';
const def = scenarioDef(SCENARIO, 'web');
const timeout = requestTimeout(TIMEOUT_DEFAULT);

export const options = buildOptions(SCENARIO, 'web', TIMEOUT_DEFAULT);

// Nur 200 gilt als Erfolg. Alles andere zählt in http_req_failed.
http.setResponseCallback(http.expectedStatuses(200));

export default function () {
  sleep(startDelay(def));
  const response = http.get(BASE_URL + '/', {
    timeout: timeout,
    tags: { endpunkt: 'startseite' },
  });
  countStatus(response);
  check(response, {
    'Status ist 200': (r) => r.status === 200,
    'Seite hat Inhalt': (r) => typeof r.body === 'string' && r.body.length > 0,
  });
}

export const handleSummary = makeSummary({ endpunkt: 'GET /' });
