// Mockserver NUR zum lokalen Testen des Frontends. Er gehört nicht ins Image
// und nicht in den Cluster (siehe .dockerignore).
//
// Start:   node dev/mock-server.mjs            (Port 8099, änderbar über PORT)
// Seite:   http://localhost:8099/
//
// Der Server liefert die statischen Dateien mit denselben Security-Headern wie Nginx
// (damit Verstöße gegen die Content-Security-Policy schon lokal auffallen) und
// simuliert die API. Ausfälle lassen sich umschalten:
//   http://localhost:8099/__mock/mode?set=ok              alles läuft
//   http://localhost:8099/__mock/mode?set=db-down         API läuft, Datenbank fehlt
//   http://localhost:8099/__mock/mode?set=backend-503     Traefik ohne erreichbare WAF (503, Text)
//   http://localhost:8099/__mock/mode?set=backend-waf     WAF ohne erreichbare API (503, JSON ohne Feld database)
//   http://localhost:8099/__mock/mode?set=backend-reset   Verbindung wird abgebrochen (Netzwerkfehler)
// Weitere Schalter: &delay=<ms> verzögert jede API-Antwort, &upload429=1 lehnt Uploads mit 429 ab.

import http from 'node:http';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WURZEL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8099);
// Kein fester Schlüssel in der Datei: ohne Vorgabe wird bei jedem Start ein zufälliger erzeugt
const API_KEY = process.env.API_KEY || crypto.randomBytes(8).toString('hex');
const MAX_UPLOAD_BYTES = 8388608;
const MODI = ['ok', 'db-down', 'backend-503', 'backend-waf', 'backend-reset'];

let modus = 'ok';
let verzoegerung = 0;
let upload429 = false;
let zaehler = 0;

const TYPEN = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8'
};

const SICHERHEIT = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'"
};

const vorTagen = (t) => new Date(Date.now() - t * 86400000).toISOString();
const RESSORTS = ['Lokales', 'Wirtschaft', 'Sport', 'Kultur', 'Wissenschaft', 'Verkehr'];
// Die Artikel kommen aus denselben Startdaten wie im Cluster (k8s/09-db-init.yaml),
// damit lokal dieselben Meldungen erscheinen. Fehlt die Datei, gibt es Testmeldungen
// mit Sonderzeichen, an denen sich das Escaping im Frontend prüfen lässt.
function ladeStartartikel() {
  try {
    const yaml = readFileSync(path.join(WURZEL, '..', 'k8s', '09-db-init.yaml'), 'utf8');
    const start = yaml.indexOf('INSERT INTO articles');
    const ende = yaml.indexOf('INSERT INTO leserbriefe');
    if (start < 0 || ende < start) throw new Error('Startdaten nicht gefunden');
    const muster = /\(\$t\$([\s\S]*?)\$t\$,\s*\$t\$([\s\S]*?)\$t\$,\s*\$t\$([\s\S]*?)\$t\$,\s*'([^']+)',\s*'([^']+)',\s*now\(\)\s*-\s*interval\s*'([^']+)'\)/g;
    const einheiten = { day: 86400000, hour: 3600000, minute: 60000 };
    const liste = [];
    for (const m of yaml.slice(start, ende).matchAll(muster)) {
      let abstand = 0;
      for (const [, zahl, einheit] of m[6].matchAll(/(\d+)\s*(day|hour|minute)s?/g)) abstand += Number(zahl) * einheiten[einheit];
      liste.push({
        id: liste.length + 1,
        title: m[1].trim(),
        teaser: m[2].trim(),
        // Die Zeilen sind in der YAML-Datei um 4 Leerzeichen eingerückt
        body: m[3].split('\n').map((zeile) => zeile.replace(/^ {4}/, '')).join('\n').trim(),
        ressort: m[4],
        author: m[5],
        published_at: new Date(Date.now() - abstand).toISOString()
      });
    }
    if (liste.length) return liste;
  } catch {
    // Datei fehlt oder ist anders aufgebaut: weiter mit Testmeldungen
  }
  return Array.from({ length: 17 }, (_, i) => ({
    id: i + 1,
    title: 'Testmeldung ' + (i + 1) + ' aus dem Ressort ' + RESSORTS[i % 6],
    teaser: 'Kurzer Vorspann zur Testmeldung ' + (i + 1) + ' mit <b>Zeichen</b> & Sonderfällen, die nicht als HTML erscheinen dürfen.',
    body: 'Erster Absatz der Testmeldung ' + (i + 1) + '. Die Quallenfelder liegen ruhig in der Strömung.\n\nZweiter Absatz mit <script>alert(1)</script> als reinem Text.\n\nDritter Absatz.',
    ressort: RESSORTS[i % 6],
    author: 'Mock Redaktion',
    published_at: vorTagen(i * 0.6)
  }));
}
const artikel = ladeStartartikel();
const leserbriefe = [
  { id: 1, name: 'Testleser', betreff: 'Erster Brief', text: 'Ein Brief aus dem Mockserver.', created_at: vorTagen(1) }
];

function pod() {
  zaehler += 1;
  return 'api-mock-' + (zaehler % 2 === 0 ? 'aaaaa' : 'bbbbb');
}

function sende(res, status, daten, kopf = {}) {
  const text = JSON.stringify(daten);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...kopf });
  res.end(text);
}

function leseText(req, grenze) {
  return new Promise((erfuellt, abgelehnt) => {
    const teile = [];
    let laenge = 0;
    req.on('data', (teil) => {
      laenge += teil.length;
      if (laenge > grenze) {
        abgelehnt(new Error('zu gross'));
        req.destroy();
        return;
      }
      teile.push(teil);
    });
    req.on('end', () => erfuellt(Buffer.concat(teile).toString('utf8')));
    req.on('error', abgelehnt);
  });
}

const DB_AUS = { error: 'database_unavailable', message: 'Die Datenbank ist gerade nicht erreichbar.' };

async function apiRoute(req, res, url) {
  const pfad = url.pathname;
  const dbAus = modus === 'db-down';

  if (pfad === '/api/health' && req.method === 'GET') {
    if (dbAus) return sende(res, 503, { status: 'degraded', database: 'down', version: '1.0', pod: pod() });
    return sende(res, 200, { status: 'ok', database: 'up', version: '1.0', pod: pod() });
  }
  if (pfad === '/api/version' && req.method === 'GET') return sende(res, 200, { version: '1.0', pod: pod() });

  if (pfad === '/api/reports/weekly' && req.method === 'POST') {
    if (req.headers['x-api-key'] !== API_KEY) return sende(res, 401, { error: 'unauthorized', message: 'API-Schlüssel fehlt oder ist falsch.' });
    if (dbAus) return sende(res, 503, DB_AUS);
    const wartet = Math.round(Math.random() * 400);
    await new Promise((weiter) => setTimeout(weiter, 2000 + wartet));
    return sende(res, 200, {
      reportId: crypto.randomUUID(),
      generatedAt: new Date().toISOString(),
      ressorts: RESSORTS.map((r) => ({ ressort: r, count: artikel.filter((a) => a.ressort === r).length })),
      waitedMs: wartet,
      renderMs: 2000,
      pod: pod()
    });
  }

  if (pfad === '/api/media' && req.method === 'POST') {
    if (upload429) {
      req.resume();
      return sende(res, 429, { error: 'too_many_uploads', message: 'Zu viele gleichzeitige Uploads.' }, { 'Retry-After': '3' });
    }
    const beginn = Date.now();
    const hash = crypto.createHash('sha256');
    let groesse = 0;
    for await (const teil of req) {
      groesse += teil.length;
      if (groesse > MAX_UPLOAD_BYTES) return sende(res, 413, { error: 'payload_too_large', message: 'Die Datei ist zu groß.' });
      hash.update(teil);
    }
    if (dbAus) return sende(res, 503, DB_AUS);
    return sende(res, 201, { id: Date.now() % 100000, name: url.searchParams.get('name') || 'unbenannt', size: groesse, sha256: hash.digest('hex'), durationMs: Date.now() - beginn, pod: pod() });
  }

  if (dbAus) {
    req.resume();
    return sende(res, 503, DB_AUS);
  }

  if (pfad === '/api/ressorts' && req.method === 'GET') {
    return sende(res, 200, { ressorts: RESSORTS.map((r) => ({ ressort: r, count: artikel.filter((a) => a.ressort === r).length })) });
  }

  if (pfad === '/api/articles' && req.method === 'GET') {
    const ressort = url.searchParams.get('ressort');
    const limit = Math.min(100, Number(url.searchParams.get('limit') || 20));
    const offset = Number(url.searchParams.get('offset') || 0);
    const passend = artikel.filter((a) => !ressort || a.ressort === ressort).sort((a, b) => b.published_at.localeCompare(a.published_at));
    const seite = passend.slice(offset, offset + limit).map(({ body, ...rest }) => rest);
    return sende(res, 200, { articles: seite, total: passend.length, limit, offset });
  }

  if (pfad === '/api/articles' && req.method === 'POST') {
    if (req.headers['x-api-key'] !== API_KEY) return sende(res, 401, { error: 'unauthorized', message: 'API-Schlüssel fehlt oder ist falsch.' });
    let daten;
    try {
      daten = JSON.parse(await leseText(req, 65536));
    } catch {
      return sende(res, 400, { error: 'validation_failed', message: 'Ungültiges JSON.' });
    }
    const fehlend = ['title', 'teaser', 'body', 'ressort', 'author'].filter((f) => typeof daten[f] !== 'string' || !daten[f].trim());
    if (fehlend.length) return sende(res, 400, { error: 'validation_failed', message: 'Die Eingabe ist ungültig.', details: fehlend.map((f) => 'Feld ' + f + ' fehlt.') });
    const neu = { id: artikel.length + 1, ...daten, published_at: new Date().toISOString() };
    artikel.push(neu);
    return sende(res, 201, neu);
  }

  const einzel = /^\/api\/articles\/(\d+)$/.exec(pfad);
  if (einzel && req.method === 'GET') {
    const gefunden = artikel.find((a) => a.id === Number(einzel[1]));
    return gefunden ? sende(res, 200, gefunden) : sende(res, 404, { error: 'not_found', message: 'Artikel nicht gefunden.' });
  }

  if (pfad === '/api/search' && req.method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return sende(res, 400, { error: 'validation_failed', message: 'Der Suchbegriff fehlt.' });
    const klein = q.toLowerCase();
    const treffer = artikel.filter((a) => (a.title + ' ' + a.body).toLowerCase().includes(klein)).slice(0, 20).map(({ body, ...rest }) => ({
      ...rest,
      rank: 0.5,
      snippet: body.slice(0, 120).replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => '<b>' + m + '</b>')
    }));
    return sende(res, 200, { query: q, results: treffer, total: treffer.length });
  }

  if (pfad === '/api/leserbriefe' && req.method === 'GET') {
    return sende(res, 200, { leserbriefe: leserbriefe.slice().reverse().slice(0, 10) });
  }

  if (pfad === '/api/leserbriefe' && req.method === 'POST') {
    let daten;
    try {
      daten = JSON.parse(await leseText(req, 65536));
    } catch {
      return sende(res, 400, { error: 'validation_failed', message: 'Ungültiges JSON.' });
    }
    if (!daten.name || !daten.betreff || !daten.text || daten.text.length < 10) {
      return sende(res, 400, { error: 'validation_failed', message: 'Die Eingabe ist ungültig.', details: ['Der Text muss mindestens 10 Zeichen lang sein.'] });
    }
    const neu = { id: leserbriefe.length + 1, name: daten.name, betreff: daten.betreff, text: daten.text.slice(0, 280), created_at: new Date().toISOString() };
    leserbriefe.push(neu);
    return sende(res, 201, { id: neu.id, pod: pod() });
  }

  req.resume();
  return sende(res, 404, { error: 'not_found', message: 'Diese Route gibt es nicht.' });
}

async function statisch(req, res, url) {
  let pfad = decodeURIComponent(url.pathname);
  if (pfad === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  if (pfad === '/version.json') {
    res.writeHead(200, { 'Content-Type': TYPEN['.json'], 'Cache-Control': 'no-store', ...SICHERHEIT });
    return res.end(JSON.stringify({ version: 'lokal', built: new Date().toISOString() }));
  }
  if (pfad === '/') pfad = '/index.html';
  const datei = path.join(WURZEL, pfad);
  const erlaubt = /^\/(index\.html|styles\.css|app\.js|assets\/[A-Za-z0-9._-]+)$/.test(pfad);
  if (!erlaubt || !datei.startsWith(WURZEL + path.sep)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SICHERHEIT });
    return res.end('nicht gefunden');
  }
  try {
    const inhalt = await readFile(datei);
    res.writeHead(200, { 'Content-Type': TYPEN[path.extname(datei)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SICHERHEIT });
    res.end(inhalt);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SICHERHEIT });
    res.end('nicht gefunden');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/__mock/mode') {
      const neu = url.searchParams.get('set');
      if (neu && MODI.includes(neu)) modus = neu;
      if (url.searchParams.has('delay')) verzoegerung = Math.max(0, Number(url.searchParams.get('delay')) || 0);
      if (url.searchParams.has('upload429')) upload429 = url.searchParams.get('upload429') === '1';
      return sende(res, 200, { modus, verzoegerung, upload429, erlaubt: MODI });
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      if (verzoegerung) await new Promise((weiter) => setTimeout(weiter, verzoegerung));
      if (modus === 'backend-reset') return req.socket.destroy();
      if (modus === 'backend-503') {
        req.resume();
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('no available server\n');
      }
      if (modus === 'backend-waf') {
        req.resume();
        return sende(res, 503, { error: 'backend_unavailable', message: 'Das Backend ist gerade nicht erreichbar.' });
      }
      return await apiRoute(req, res, url);
    }
    return await statisch(req, res, url);
  } catch (fehler) {
    console.error(fehler);
    if (!res.headersSent) sende(res, 500, { error: 'internal_error', message: 'Interner Fehler im Mockserver.' });
    else res.end();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('Mockserver läuft auf http://localhost:' + PORT + '/ (Modus ' + modus + ', API-Schlüssel zum Testen: ' + API_KEY + ')');
});
