// Szenarien der Lasttests, exakt nach bewertungskriterien.md.
//
// Benutzung: buildOptions(SCENARIO, erlaubteGruppe, timeoutStandard) liefert
// das fertige options-Objekt für ein k6-Skript. startDelay() liefert die
// Wartezeit einer VU vor ihrer einzigen Anfrage.
//
// Warum per-vu-iterations und nicht ramping-vus?
// "N parallele Anfragen mit Ramp-up R" heißt: N Clients starten gleichmäßig
// über R Sekunden verteilt und jeder stellt genau eine Anfrage. ramping-vus
// lässt jede gestartete VU in einer Schleife weiterlaufen. Schnelle Antworten
// führen dann zu mehr als N Anfragen, und die Zahl hängt von der Antwortzeit
// ab. Mit per-vu-iterations (vus = N, iterations = 1) sind es immer genau N
// Anfragen. k6 initialisiert alle N VUs vor dem Start. Jede VU wartet dann
// (Index / N) * R Sekunden und sendet. Bei R = 0 gehen alle N Anfragen im
// selben Augenblick hinaus. Jede VU hat eine eigene Verbindung, die Anfragen
// sind also wirklich parallel und teilen sich keine Keep-Alive-Verbindung.
// Die Wartezeit steckt nur in iteration_duration, nicht in http_req_duration.

import exec from 'k6/execution';
import { baseOptions, env, toSeconds } from './config.js';

// kind "burst": n parallele Anfragen, rampUp in Sekunden.
// kind "rate":  konstante Ankunftsrate (rate je timeUnit über duration).
export const SCENARIOS = {
  // Webseite, GET /
  web_10_0s: { group: 'web', kind: 'burst', n: 10, rampUp: 0 },
  web_100_1s: { group: 'web', kind: 'burst', n: 100, rampUp: 1 },
  web_1000_5s: { group: 'web', kind: 'burst', n: 1000, rampUp: 5 },
  web_1000_1s: { group: 'web', kind: 'burst', n: 1000, rampUp: 1 },
  web_rate_1000rpm_10m: {
    group: 'web', kind: 'rate', rate: 1000, timeUnit: '1m', duration: '10m',
    preAllocatedVUs: 50, maxVUs: 300,
  },
  // Daten, POST /api/leserbriefe, Körper rund 1 kB
  data_10_0s: { group: 'data', kind: 'burst', n: 10, rampUp: 0 },
  data_100_1s: { group: 'data', kind: 'burst', n: 100, rampUp: 1 },
  data_1000_5s: { group: 'data', kind: 'burst', n: 1000, rampUp: 5 },
  // Daten mit 5 MB, POST /api/media
  data5mb_10_0s: { group: 'data5mb', kind: 'burst', n: 10, rampUp: 0, allow429: false },
  data5mb_100_1s: { group: 'data5mb', kind: 'burst', n: 100, rampUp: 1, allow429: false },
  data5mb_1000_5s_allow429: { group: 'data5mb', kind: 'burst', n: 1000, rampUp: 5, allow429: true },
  data5mb_1000_5s_strict: { group: 'data5mb', kind: 'burst', n: 1000, rampUp: 5, allow429: false },
  // Langlaufender Endpunkt, POST /api/reports/weekly
  report_10_parallel: { group: 'report', kind: 'burst', n: 10, rampUp: 0 },
  // 3 Berichte je Sekunde: zwei Pods schaffen das gerade noch (je 4 Plätze
  // mal 2 s), liegen dabei aber bei rund 225m CPU je Pod und damit weit über
  // dem HPA-Ziel von 60 % der 150m. Der Autoscaler muss also hochskalieren.
  report_sustained: {
    group: 'report', kind: 'rate', rate: 3, timeUnit: '1s', duration: '3m',
    preAllocatedVUs: 30, maxVUs: 300,
  },
};

export function scenarioDef(name, group) {
  const def = SCENARIOS[name];
  if (!def) {
    throw new Error(
      'Unbekanntes Szenario "' + name + '". Erlaubt: ' + Object.keys(SCENARIOS).join(', '),
    );
  }
  if (group && def.group !== group) {
    throw new Error('Szenario "' + name + '" gehört zur Gruppe ' + def.group + ', nicht zu ' + group);
  }
  return def;
}

// Baut das options-Objekt. timeoutDefault ist der Timeout je Anfrage (z. B.
// "120s"), er bestimmt, wie lange k6 höchstens auf die letzte Antwort wartet.
export function buildOptions(name, group, timeoutDefault) {
  const def = scenarioDef(name, group);
  const timeoutS = toSeconds(env('REQUEST_TIMEOUT', timeoutDefault));
  const options = baseOptions();
  const scenario = {};

  if (def.kind === 'burst') {
    scenario.executor = 'per-vu-iterations';
    scenario.vus = def.n;
    scenario.iterations = 1;
    // Ramp-up plus Timeout plus Reserve. Läuft diese Zeit ab, bricht k6 ab.
    scenario.maxDuration = Math.ceil(def.rampUp + timeoutS + 30) + 's';
    scenario.gracefulStop = '5s';
  } else {
    scenario.executor = 'constant-arrival-rate';
    scenario.rate = Number(env('RATE', def.rate));
    scenario.timeUnit = def.timeUnit;
    scenario.duration = env('DURATION', def.duration);
    scenario.preAllocatedVUs = def.preAllocatedVUs;
    scenario.maxVUs = def.maxVUs;
    // Laufende Anfragen dürfen nach Ablauf der Dauer noch fertig werden.
    scenario.gracefulStop = Math.ceil(timeoutS) + 's';
  }

  options.scenarios = {};
  options.scenarios[name] = scenario;
  // Bestanden ist ein Lauf nur, wenn keine einzige Anfrage scheitert.
  // Welche Statuscodes als Erfolg gelten, legt jedes Skript selbst mit
  // http.setResponseCallback fest (z. B. 201 und 429 beim Szenario allow429).
  options.thresholds = {
    http_req_failed: ['rate==0'],
    checks: ['rate==1'],
  };
  return options;
}

// Wartezeit in Sekunden vor der einzigen Anfrage dieser VU. Die VU-Nummer
// beginnt bei 1, der Index läuft deshalb von 0 bis n - 1.
export function startDelay(def) {
  if (def.kind !== 'burst' || def.rampUp <= 0) {
    return 0;
  }
  const index = (exec.vu.idInTest - 1) % def.n;
  return (index / def.n) * def.rampUp;
}
