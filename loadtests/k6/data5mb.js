// k6-Lasttest für den Daten verarbeitenden Endpunkt mit großem Körper
// (POST /api/media, Binärdaten, Standard 5 MB).
//
// Szenarien: data5mb_10_0s, data5mb_100_1s,
//            data5mb_1000_5s_allow429 (201 und 429 gelten als ordentliche Antwort),
//            data5mb_1000_5s_strict   (nur 201 gilt)
//
// Benutzung lokal:
//   k6 run -e SCENARIO=data5mb_10_0s -e TARGET_IP=<IP von Traefik> loadtests/k6/data5mb.js
// Im Cluster: loadtests/run.sh data5mb_10_0s
// Zusätzliche Variable: BODY_BYTES (Standard 5242880).
//
// ACHTUNG Speicher: k6 hält die Nutzlast je VU einmal im Speicher und kopiert
// sie beim Senden noch einmal. Bei 10 und 100 VUs ist das unkritisch (rund
// 1 GB bei 100 VUs). Bei 1000 VUs wären es über 5 GB, das passt nicht in den
// Job (Limit 3 Gi) und nicht sicher auf einen Worker (4 GB). Für die beiden
// 1000er-Szenarien nimmt run.sh deshalb den eigenen Lastgenerator
// loadgen/loadgen.mjs, der einen einzigen Puffer für alle Anfragen benutzt.
// Dieses Skript kann die 1000er-Szenarien trotzdem ausführen, falls genug
// Speicher vorhanden ist (ENGINE=k6 loadtests/run.sh data5mb_1000_5s_strict).

import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { randomBytes } from 'k6/crypto';
import { BASE_URL, SCENARIO, env, requestTimeout } from './lib/config.js';
import { buildOptions, scenarioDef, startDelay } from './lib/scenarios.js';
import { countStatus, makeSummary } from './lib/summary.js';

const TIMEOUT_DEFAULT = '300s';
const def = scenarioDef(SCENARIO, 'data5mb');
const timeout = requestTimeout(TIMEOUT_DEFAULT);
const bodyBytes = Number(env('BODY_BYTES', '5242880'));

export const options = buildOptions(SCENARIO, 'data5mb', TIMEOUT_DEFAULT);

if (def.allow429) {
  http.setResponseCallback(http.expectedStatuses(201, 429));
} else {
  http.setResponseCallback(http.expectedStatuses(201));
}

// Die Nutzlast entsteht im init-Kontext, einmal je VU. randomBytes läuft in Go
// und ist deutlich schneller als eine Schleife in JavaScript. Ein SharedArray
// hilft hier nicht, weil es nur JSON-Daten teilt und keine Binärpuffer.
// In der Auswertungsphase (handleSummary) gibt es keine VU, dort wird kein
// Puffer gebraucht.
const payload = randomBytes(bodyBytes);

const params = {
  headers: { 'Content-Type': 'application/octet-stream' },
  timeout: timeout,
  tags: { endpunkt: 'media' },
};

export default function () {
  sleep(startDelay(def));
  const url = BASE_URL + '/api/media?name=lasttest-' + exec.vu.idInTest + '.bin';
  const response = http.post(url, payload, params);
  countStatus(response);
  if (def.allow429) {
    check(response, {
      'Status ist 201 oder 429': (r) => r.status === 201 || r.status === 429,
    });
  } else {
    check(response, {
      'Status ist 201': (r) => r.status === 201,
    });
  }
  if (response.status === 201) {
    check(response, {
      'Server hat alle Bytes gezählt': (r) => {
        try {
          return Number(r.json('size')) === bodyBytes;
        } catch (error) {
          return false;
        }
      },
    });
  }
}

export const handleSummary = makeSummary({
  endpunkt: 'POST /api/media',
  koerperBytes: bodyBytes,
  erlaubt429: def.allow429 === true,
});
