#!/usr/bin/env node
// Eigener Lastgenerator für Bikini Bottom News (Node.js 22, keine Abhängigkeiten).
//
// Wozu? k6 hält die Nutzlast je VU einmal im Speicher. 1000 VUs mal 5 MB
// passen nicht sicher in einen Worker mit 4 GB. Dieses Programm benutzt EINEN
// gemeinsamen Puffer für alle Anfragen und schreibt ihn stückweise mit
// Rücksicht auf den Sendepuffer des Sockets (Backpressure). Der Speicher
// bleibt dadurch klein, egal wie viele Anfragen gleichzeitig laufen.
//
// Benutzung:
//   node loadgen.mjs --url https://news.bikini-bottom.test/api/media?name=test.bin \
//        --method POST --n 1000 --rampup-s 5 --body-bytes 5242880 \
//        --header "Content-Type: application/octet-stream" \
//        --timeout-s 300 --insecure --resolve news.bikini-bottom.test:10.43.0.10 \
//        --allow-status 201,429 --out ergebnis.json
//
// Parameter:
//   --url <url>            Ziel (http oder https), Pflicht
//   --method <name>        HTTP-Methode, Standard GET (POST, wenn ein Körper gesetzt ist)
//   --n <zahl>             Anzahl der Anfragen, Standard 10
//   --rampup-s <sek>       Die n Anfragen starten gleichmäßig verteilt über diese
//                          Zeit. Anfrage i startet bei i / n * Ramp-up. 0 = alle sofort.
//   --body-bytes <zahl>    Größe des Zufallskörpers in Bytes, Standard 0 (kein Körper)
//   --body-file <datei>    Körper aus Datei statt Zufallsdaten (z. B. leserbrief.json)
//   --header "Name: Wert"  Zusätzlicher Header, mehrfach erlaubt
//   --timeout-s <sek>      Zeitlimit je Anfrage vom Start bis zum Ende der Antwort, Standard 120
//   --insecure             Zertifikat nicht prüfen (selbstsigniert)
//   --resolve host:ip      Hostname auf diese IP abbilden, mehrfach erlaubt. Host-Header
//                          und TLS-Servername bleiben der Hostname aus der URL.
//   --allow-status <liste> Statuscodes, die als ordentliche Antwort gelten, z. B. 201,429.
//                          Standard: alle 2xx.
//   --out <datei>          JSON-Auswertung, Standard loadgen-summary.json ("-" = keine Datei)
//   --json-stdout          JSON zusätzlich zwischen Markierungszeilen ausgeben (für run.sh)
//   --name <text>          Name des Laufs für die Auswertung
//
// Rückgabewert: 0, wenn alle Anfragen einen erlaubten Status bekamen, sonst 1.
// Bei falschen Parametern 2.
//
// Hinweise:
//   Jede Anfrage bekommt eine eigene Verbindung (kein Keep-Alive), so wie n
//   getrennte Clients. Dafür braucht der Prozess n freie Dateideskriptoren,
//   bei Bedarf vorher "ulimit -n 4096" setzen.
//   Die Dauer einer Anfrage zählt vom Absenden bis zum letzten Byte der Antwort.
//   Perzentile nach dem Verfahren "nearest rank": p95 ist der kleinste Messwert,
//   unter oder auf dem mindestens 95 % aller Messwerte liegen.

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns';
import fs from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

export const JSON_BEGIN = '-----BBN-SUMMARY-JSON-BEGIN-----';
export const JSON_END = '-----BBN-SUMMARY-JSON-END-----';

// Größe der Stücke, in denen der Körper geschrieben wird. Es sind nur
// Ausschnitte desselben Puffers (subarray), es wird nichts kopiert.
const CHUNK_BYTES = 64 * 1024;

class UsageError extends Error {}

// ---------------------------------------------------------------------------
// Reine Hilfsfunktionen (werden auch von Tests importiert)
// ---------------------------------------------------------------------------

// Perzentil nach "nearest rank" auf einem aufsteigend sortierten Feld.
export function percentile(sorted, p) {
  if (sorted.length === 0) {
    return null;
  }
  if (p <= 0) {
    return sorted[0];
  }
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

// "201,429" oder "200-299,429" -> Prüffunktion. Leer -> alle 2xx.
export function parseAllowStatus(text) {
  if (text === undefined || text === null || String(text).trim() === '') {
    return { label: '2xx', test: (status) => status >= 200 && status < 300 };
  }
  const ranges = [];
  for (const part of String(text).split(',')) {
    const match = /^\s*(\d{3})(?:\s*-\s*(\d{3}))?\s*$/.exec(part);
    if (!match) {
      throw new UsageError('Ungültiger Wert für --allow-status: ' + part);
    }
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    ranges.push([Math.min(from, to), Math.max(from, to)]);
  }
  return {
    label: String(text).replace(/\s+/g, ''),
    test: (status) => ranges.some(([from, to]) => status >= from && status <= to),
  };
}

// "host:ip" -> Map host -> { address, family }. IPv6 darf in eckigen Klammern stehen.
export function parseResolve(entries) {
  const map = new Map();
  for (const entry of entries || []) {
    const index = entry.indexOf(':');
    if (index <= 0 || index === entry.length - 1) {
      throw new UsageError('Ungültiger Wert für --resolve (erwartet host:ip): ' + entry);
    }
    const host = entry.slice(0, index).toLowerCase();
    const address = entry.slice(index + 1).replace(/^\[(.*)\]$/, '$1');
    const family = net.isIP(address);
    if (family === 0) {
      throw new UsageError('--resolve braucht eine IP-Adresse, bekommen: ' + address);
    }
    map.set(host, { address, family });
  }
  return map;
}

// "Name: Wert" -> [Name, Wert]
export function parseHeader(text) {
  const index = text.indexOf(':');
  if (index <= 0) {
    throw new UsageError('Ungültiger Header (erwartet "Name: Wert"): ' + text);
  }
  return [text.slice(0, index).trim(), text.slice(index + 1).trim()];
}

// Ersatz für dns.lookup: bekannte Hostnamen kommen aus --resolve, alle
// anderen gehen an die normale Namensauflösung.
export function makeLookup(resolveMap) {
  return function lookup(hostname, options, callback) {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    const hit = resolveMap.get(String(hostname).toLowerCase());
    if (!hit) {
      dns.lookup(hostname, options, callback);
      return;
    }
    // Neuere Node-Versionen fragen mit all: true und erwarten dann eine Liste.
    if (options && options.all) {
      process.nextTick(callback, null, [{ address: hit.address, family: hit.family }]);
    } else {
      process.nextTick(callback, null, hit.address, hit.family);
    }
  };
}

function toInt(value, name, min) {
  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number) || number < min) {
    throw new UsageError('--' + name + ' muss eine ganze Zahl ab ' + min + ' sein, bekommen: ' + value);
  }
  return number;
}

function toNumber(value, name, min) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min) {
    throw new UsageError('--' + name + ' muss eine Zahl ab ' + min + ' sein, bekommen: ' + value);
  }
  return number;
}

export function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        url: { type: 'string' },
        method: { type: 'string' },
        n: { type: 'string', default: '10' },
        'rampup-s': { type: 'string', default: '0' },
        'body-bytes': { type: 'string', default: '0' },
        'body-file': { type: 'string' },
        header: { type: 'string', multiple: true, default: [] },
        'timeout-s': { type: 'string', default: '120' },
        insecure: { type: 'boolean', default: false },
        resolve: { type: 'string', multiple: true, default: [] },
        'allow-status': { type: 'string' },
        out: { type: 'string', default: 'loadgen-summary.json' },
        'json-stdout': { type: 'boolean', default: false },
        name: { type: 'string', default: '' },
        help: { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const v = parsed.values;
  if (v.help) {
    return { help: true };
  }
  if (!v.url) {
    throw new UsageError('--url fehlt.');
  }
  let url;
  try {
    url = new URL(v.url);
  } catch {
    throw new UsageError('--url ist keine gültige URL: ' + v.url);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError('--url muss mit http:// oder https:// beginnen.');
  }
  const bodyBytes = toInt(v['body-bytes'], 'body-bytes', 0);
  if (bodyBytes > 0 && v['body-file']) {
    throw new UsageError('--body-bytes und --body-file schließen sich aus.');
  }
  const hasBody = bodyBytes > 0 || Boolean(v['body-file']);
  return {
    help: false,
    url,
    method: (v.method || (hasBody ? 'POST' : 'GET')).toUpperCase(),
    n: toInt(v.n, 'n', 1),
    rampupS: toNumber(v['rampup-s'], 'rampup-s', 0),
    bodyBytes,
    bodyFile: v['body-file'] || '',
    headers: v.header.map(parseHeader),
    timeoutS: toNumber(v['timeout-s'], 'timeout-s', 0.001),
    insecure: v.insecure,
    resolve: parseResolve(v.resolve),
    allow: parseAllowStatus(v['allow-status']),
    out: v.out,
    jsonStdout: v['json-stdout'],
    name: v.name,
  };
}

// ---------------------------------------------------------------------------
// Eine einzelne Anfrage
// ---------------------------------------------------------------------------

// Sendet eine Anfrage und liefert { status, error, durationMs, sentBytes }.
// Wirft nie. status ist 0, wenn keine Antwort kam.
function sendOne(ctx) {
  return new Promise((resolve) => {
    const started = performance.now();
    let finished = false;
    let status = 0;
    let sentBytes = 0;
    let request = null;
    let timer = null;

    const finish = (errorCode) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      resolve({
        status,
        error: status === 0 ? (errorCode || 'unbekannt') : null,
        durationMs: performance.now() - started,
        sentBytes,
      });
      // Sicherstellen, dass der Socket in jedem Fall freigegeben wird.
      if (request && !request.destroyed) {
        request.destroy();
      }
    };

    timer = setTimeout(() => {
      // Ein Timeout ist immer ein Fehler, auch wenn schon Header da waren.
      status = 0;
      finish('timeout');
    }, ctx.timeoutMs);

    try {
      request = ctx.transport.request(ctx.requestOptions);
    } catch (error) {
      finish(error.code || error.message);
      return;
    }

    request.on('response', (response) => {
      status = response.statusCode || 0;
      // Die Antwort wird vollständig gelesen. Bei 201 muss sie eine ID und genau
      // die gesendete Größe bestätigen, sonst zählt sie als Fehler. Bricht die
      // Verbindung vor dem Ende der Antwort ab, zählt das ebenfalls als Fehler.
      const teile = [];
      response.on('data', (teil) => teile.push(teil));
      response.on('end', () => {
        if (status === 201 && ctx.body !== null) {
          let antwort = null;
          try {
            antwort = JSON.parse(Buffer.concat(teile).toString('utf8'));
          } catch {
            antwort = null;
          }
          // Uploads (/api/media) bestätigen zusätzlich Größe und Prüfsumme.
          const istUpload = String(ctx.requestOptions.path || '').startsWith('/api/media');
          const ohneId = !antwort || antwort.id === undefined || antwort.id === null;
          const falscheGroesse = istUpload && (Number(antwort?.size) !== ctx.body.length || typeof antwort?.sha256 !== 'string');
          if (ohneId || falscheGroesse) {
            status = 0;
            finish('antwort_unvollstaendig');
            return;
          }
        }
        finish(null);
      });
      response.on('close', () => {
        if (!response.complete) {
          status = 0;
          finish('antwort_abgebrochen');
        }
      });
      response.on('error', () => { status = 0; finish('antwort_fehler'); });
    });

    request.on('error', (error) => {
      // Kam der Status schon an (z. B. frühes 429 und der Server schließt die
      // Verbindung, bevor der Körper ganz gesendet ist), zählt die Antwort.
      finish(error.code || error.message || 'fehler');
    });

    const body = ctx.body;
    if (body === null || body.length === 0) {
      request.end();
      return;
    }

    // Körper stückweise schreiben. write() liefert false, sobald der
    // Sendepuffer voll ist. Dann wird auf "drain" gewartet. So liegen je
    // Anfrage nur wenige Kilobyte im Speicher und nie der ganze Körper.
    let offset = 0;
    const pump = () => {
      while (!finished && status === 0 && offset < body.length) {
        const end = Math.min(offset + CHUNK_BYTES, body.length);
        const chunk = body.subarray(offset, end);
        offset = end;
        sentBytes = offset;
        if (!request.write(chunk)) {
          request.once('drain', pump);
          return;
        }
      }
      if (!finished && !request.writableEnded) {
        // Fertig oder der Server hat schon geantwortet: Anfrage abschließen.
        request.end();
      }
    };
    pump();
  });
}

// ---------------------------------------------------------------------------
// Der ganze Lauf
// ---------------------------------------------------------------------------

export async function runLoad(config) {
  const isHttps = config.url.protocol === 'https:';
  const transport = isHttps ? https : http;

  // Ein gemeinsamer Körper für alle Anfragen.
  let body = null;
  if (config.bodyFile) {
    body = fs.readFileSync(config.bodyFile);
  } else if (config.bodyBytes > 0) {
    body = Buffer.allocUnsafe(config.bodyBytes);
    // randomFillSync verträgt höchstens 2 GiB je Aufruf, das reicht hier.
    randomFillSync(body);
  }

  // Eigener Agent: keine Begrenzung der Sockets, kein Keep-Alive.
  const agentOptions = { keepAlive: false, maxSockets: Infinity, maxTotalSockets: Infinity };
  const agent = isHttps
    ? new https.Agent({ ...agentOptions, rejectUnauthorized: !config.insecure })
    : new http.Agent(agentOptions);

  const headers = { 'User-Agent': 'bbn-loadgen/1.0', Accept: '*/*' };
  for (const [name, value] of config.headers) {
    headers[name] = value;
  }
  if (body !== null) {
    // Feste Länge statt chunked, so sieht der Server einen normalen Upload.
    headers['Content-Length'] = String(body.length);
  }

  const requestOptions = {
    protocol: config.url.protocol,
    hostname: config.url.hostname.replace(/^\[(.*)\]$/, '$1'),
    port: config.url.port || (isHttps ? 443 : 80),
    path: config.url.pathname + config.url.search,
    method: config.method,
    headers,
    agent,
  };
  if (config.resolve.size > 0) {
    requestOptions.lookup = makeLookup(config.resolve);
  }
  if (isHttps) {
    requestOptions.rejectUnauthorized = !config.insecure;
    // Servername für SNI ausdrücklich setzen (bei IP-Adressen nicht erlaubt).
    if (net.isIP(requestOptions.hostname) === 0) {
      requestOptions.servername = requestOptions.hostname;
    }
  }

  const ctx = {
    transport,
    requestOptions,
    body,
    timeoutMs: config.timeoutS * 1000,
  };

  const n = config.n;
  const durations = new Float64Array(n);
  let answered = 0;
  const statusCounts = new Map();
  const errorCounts = new Map();
  let allowed = 0;
  let notAllowed = 0;
  let sentBytes = 0;
  let maxStartLagMs = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  let done = 0;

  // Speicher während des Laufs beobachten (Spitzenwert des RSS).
  let peakRss = process.memoryUsage.rss();
  const sampler = setInterval(() => {
    const rss = process.memoryUsage.rss();
    if (rss > peakRss) {
      peakRss = rss;
    }
  }, 100);
  sampler.unref();

  const startedAt = new Date();
  const t0 = performance.now();
  let lastFinish = t0;

  await new Promise((resolveAll) => {
    for (let i = 0; i < n; i++) {
      const plannedMs = n > 0 ? (i / n) * config.rampupS * 1000 : 0;
      const launch = () => {
        const lag = performance.now() - t0 - plannedMs;
        if (lag > maxStartLagMs) {
          maxStartLagMs = lag;
        }
        inFlight++;
        if (inFlight > maxInFlight) {
          maxInFlight = inFlight;
        }
        sendOne(ctx).then((result) => {
          inFlight--;
          done++;
          lastFinish = performance.now();
          sentBytes += result.sentBytes;
          if (result.status > 0) {
            durations[answered++] = result.durationMs;
            statusCounts.set(result.status, (statusCounts.get(result.status) || 0) + 1);
            if (config.allow.test(result.status)) {
              allowed++;
            } else {
              notAllowed++;
            }
          } else {
            errorCounts.set(result.error, (errorCounts.get(result.error) || 0) + 1);
          }
          if (done === n) {
            resolveAll();
          }
        });
      };
      if (plannedMs <= 0) {
        // Alle Anfragen ohne Verzögerung im selben Durchlauf der Event-Loop.
        launch();
      } else {
        setTimeout(launch, plannedMs);
      }
    }
  });

  clearInterval(sampler);
  peakRss = Math.max(peakRss, process.memoryUsage.rss());
  agent.destroy();

  const wallMs = lastFinish - t0;
  const sorted = durations.subarray(0, answered).slice().sort();
  let sum = 0;
  for (const value of sorted) {
    sum += value;
  }
  const r2 = (value) => (value === null ? null : Math.round(value * 100) / 100);
  const errors = [...errorCounts.values()].reduce((a, b) => a + b, 0);

  return {
    werkzeug: 'loadgen',
    szenario: config.name || null,
    ziel: config.url.href,
    aufgeloest: Object.fromEntries([...config.resolve].map(([host, hit]) => [host, hit.address])),
    methode: config.method,
    zeitpunkt: startedAt.toISOString(),
    anfragen: n,
    rampUpSekunden: config.rampupS,
    koerperBytes: body === null ? 0 : body.length,
    timeoutSekunden: config.timeoutS,
    erlaubteStatus: config.allow.label,
    bestanden: allowed === n,
    beantwortet: answered,
    ordentlichBeantwortet: allowed,
    unerlaubterStatus: notAllowed,
    fehler: errors,
    status: Object.fromEntries([...statusCounts].sort((a, b) => a[0] - b[0])),
    fehlerArten: Object.fromEntries([...errorCounts].sort()),
    dauerMs: {
      min: r2(answered ? sorted[0] : null),
      mittel: r2(answered ? sum / answered : null),
      p50: r2(percentile(sorted, 50)),
      p90: r2(percentile(sorted, 90)),
      p95: r2(percentile(sorted, 95)),
      p99: r2(percentile(sorted, 99)),
      max: r2(answered ? sorted[answered - 1] : null),
    },
    laufzeitSekunden: r2(wallMs / 1000),
    anfragenJeSekunde: r2(wallMs > 0 ? n / (wallMs / 1000) : 0),
    gesendetBytes: sentBytes,
    gesendetMBitJeSekunde: r2(wallMs > 0 ? (sentBytes * 8) / 1e6 / (wallMs / 1000) : 0),
    maxGleichzeitig: maxInFlight,
    // Größte Verspätung eines Starts gegenüber dem Plan. Große Werte heißen,
    // dass der Lastgenerator selbst überlastet war.
    maxStartverzugMs: r2(maxStartLagMs),
    speicherSpitzeMB: r2(peakRss / 1024 / 1024),
  };
}

export function renderText(result) {
  const d = result.dauerMs;
  const statusText = Object.entries(result.status).map(([code, count]) => code + '=' + count).join(' ') || 'keine';
  const errorText = Object.entries(result.fehlerArten).map(([code, count]) => code + '=' + count).join(' ') || 'keine';
  const lines = [];
  lines.push('');
  lines.push('Lasttest ' + (result.szenario || '(ohne Namen)') + ': ' + result.methode + ' ' + result.ziel);
  lines.push('  Anfragen:      ' + result.anfragen + ', Ramp-up ' + result.rampUpSekunden + ' s, Körper '
    + result.koerperBytes + ' Bytes, gleichzeitig höchstens ' + result.maxGleichzeitig);
  lines.push('  Status:        ' + statusText + ' (erlaubt: ' + result.erlaubteStatus + ')');
  lines.push('  Fehler:        ' + result.fehler + ' (' + errorText + ')');
  lines.push('  Dauer in ms:   min=' + d.min + ' p50=' + d.p50 + ' p90=' + d.p90 + ' p95=' + d.p95
    + ' p99=' + d.p99 + ' max=' + d.max);
  lines.push('  Durchsatz:     ' + result.anfragenJeSekunde + ' Anfragen je Sekunde über '
    + result.laufzeitSekunden + ' s, ' + result.gesendetMBitJeSekunde + ' MBit/s');
  lines.push('  Gesendet:      ' + result.gesendetBytes + ' Bytes Körper');
  lines.push('  Generator:     Speicherspitze ' + result.speicherSpitzeMB + ' MB, größter Startverzug '
    + result.maxStartverzugMs + ' ms');
  lines.push('ERGEBNIS ' + (result.szenario || 'loadgen') + ': '
    + (result.bestanden ? 'BESTANDEN' : 'NICHT BESTANDEN')
    + ' | Anfragen ' + result.anfragen
    + ' | ordentlich beantwortet ' + result.ordentlichBeantwortet
    + ' | Fehler ' + (result.fehler + result.unerlaubterStatus)
    + ' | p50 ' + d.p50 + ' ms | p95 ' + d.p95 + ' ms | p99 ' + d.p99 + ' ms | max ' + d.max + ' ms');
  lines.push('');
  return lines.join('\n');
}

const HELP = 'Aufruf: node loadgen.mjs --url <url> [--method POST] [--n 1000] [--rampup-s 5]\n'
  + '       [--body-bytes 5242880 | --body-file datei] [--header "Name: Wert"]...\n'
  + '       [--timeout-s 300] [--insecure] [--resolve host:ip]... [--allow-status 201,429]\n'
  + '       [--out datei.json] [--json-stdout] [--name text]\n'
  + 'Die Beschreibung aller Parameter steht im Kopf dieser Datei.\n';

async function main() {
  let config;
  try {
    config = parseCli(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write('Fehler: ' + error.message + '\n' + HELP);
      process.exitCode = 2;
      return;
    }
    throw error;
  }
  if (config.help) {
    process.stdout.write(HELP);
    return;
  }
  const result = await runLoad(config);
  const json = JSON.stringify(result, null, 2);
  let text = renderText(result);
  if (result.fehlerArten.EMFILE) {
    text += 'Hinweis: EMFILE bedeutet zu wenige Dateideskriptoren. Vorher "ulimit -n 4096" setzen.\n';
  }
  if (config.jsonStdout) {
    text += JSON_BEGIN + '\n' + json + '\n' + JSON_END + '\n';
  }
  process.stdout.write(text);
  if (config.out && config.out !== '-') {
    try {
      fs.writeFileSync(config.out, json + '\n');
    } catch (error) {
      process.stderr.write('Warnung: JSON-Datei ' + config.out + ' nicht geschrieben: ' + error.message + '\n');
    }
  }
  process.exitCode = result.bestanden ? 0 : 1;
}

// Nur starten, wenn die Datei direkt aufgerufen wird. Der Vergleich läuft über
// aufgelöste Pfade, weil die Datei im Cluster über die symbolischen Links
// einer ConfigMap eingehängt ist.
function isMain() {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch((error) => {
    process.stderr.write('Unerwarteter Fehler: ' + (error && error.stack ? error.stack : error) + '\n');
    process.exitCode = 3;
  });
}
