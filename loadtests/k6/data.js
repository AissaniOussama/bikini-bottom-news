// k6-Lasttest für den Daten verarbeitenden Endpunkt mit normalem Körper
// (POST /api/leserbriefe, JSON, rund 1 kB).
//
// Szenarien: data_10_0s, data_100_1s, data_1000_5s
//
// Benutzung lokal:
//   k6 run -e SCENARIO=data_100_1s -e TARGET_IP=<IP von Traefik> loadtests/k6/data.js
// Im Cluster: loadtests/run.sh data_100_1s
// Weitere Variablen stehen im Kopf von lib/config.js.
//
// Die Leserbriefe liegen in einem SharedArray. k6 baut es genau einmal auf
// und teilt es zwischen allen VUs, statt es für jede der 1000 VUs neu
// anzulegen.

import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { BASE_URL, SCENARIO, requestTimeout } from './lib/config.js';
import { buildOptions, scenarioDef, startDelay } from './lib/scenarios.js';
import { countStatus, makeSummary } from './lib/summary.js';

const TIMEOUT_DEFAULT = '120s';
const def = scenarioDef(SCENARIO, 'data');
const timeout = requestTimeout(TIMEOUT_DEFAULT);

export const options = buildOptions(SCENARIO, 'data', TIMEOUT_DEFAULT);

http.setResponseCallback(http.expectedStatuses(201));

const letters = new SharedArray('leserbriefe', function () {
  const names = ['Perla Probelauf', 'Lars Lasttest', 'Thea Tiefsee', 'Karl Koralle', 'Mia Muschel'];
  const subjects = [
    'Lasttest: Lob für den Verkehrsbericht',
    'Lasttest: Frage zur Quallenfeld-Sperrung',
    'Lasttest: Anmerkung zum Sportteil',
    'Lasttest: Wunsch nach mehr Wissenschaft',
    'Lasttest: Dank an die Redaktion',
  ];
  const sentences = [
    'Liebe Redaktion, ich lese die Bikini Bottom News jeden Morgen beim Algenkaffee.',
    'Der Bericht über die Strömung an der Muschelstraße hat mir den Weg zur Arbeit gerettet.',
    'Bitte schreiben Sie öfter über das Quallenfischen, das interessiert die ganze Nachbarschaft.',
    'Die Suche auf Ihrer Seite findet sogar Artikel, die ich selbst längst vergessen hatte.',
    'Mein Nachbar behauptet, der Wochenrückblick sei das Beste an der ganzen Zeitung.',
    'Ich wünsche mir eine Rubrik mit Rezepten, die auch ohne Geheimformel gelingen.',
    'Vielen Dank für Ihre Arbeit und viele Grüße vom Meeresgrund.',
  ];
  const result = [];
  for (let i = 0; i < 20; i++) {
    let text = '';
    let j = i;
    // Rund 900 Zeichen Text, zusammen mit Name und Betreff etwa 1 kB JSON.
    while (text.length < 880) {
      text += sentences[j % sentences.length] + ' ';
      j++;
    }
    result.push({
      name: names[i % names.length],
      betreff: subjects[i % subjects.length],
      text: text.trim(),
    });
  }
  return result;
});

const params = {
  headers: { 'Content-Type': 'application/json' },
  timeout: timeout,
  tags: { endpunkt: 'leserbriefe' },
};

export default function () {
  sleep(startDelay(def));
  const letter = letters[exec.vu.idInTest % letters.length];
  const response = http.post(BASE_URL + '/api/leserbriefe', JSON.stringify(letter), params);
  countStatus(response);
  check(response, {
    'Status ist 201': (r) => r.status === 201,
    'Antwort enthält eine id': (r) => {
      try {
        return r.json('id') !== undefined && r.json('id') !== null;
      } catch (error) {
        return false;
      }
    },
  });
}

export const handleSummary = makeSummary({ endpunkt: 'POST /api/leserbriefe' });
