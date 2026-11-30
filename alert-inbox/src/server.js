'use strict';

// alert-inbox: nimmt Webhooks des Alertmanagers an und zeigt die letzten
// Alerts als HTML-Seite und als JSON. Nur node:http, keine Abhängigkeiten,
// kein Schreiben ins Dateisystem.

const http = require('node:http');
const os = require('node:os');
const { AlertStore, parseWebhook, PayloadError, MAX_ALERTS } = require('./store');
const { renderPage } = require('./html');

const MAX_BODY_BYTES = 1024 * 1024;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store'
};

// Die Seite braucht nur ihr eigenes eingebettetes Stylesheet, sonst nichts.
const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': HTML_CSP,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html)
  });
  res.end(res.req.method === 'HEAD' ? undefined : html);
}

// Liest den Request-Body bis zur Obergrenze. Bei Überschreitung wird der
// Rest verworfen und ein Fehler mit Status 413 gemeldet.
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(Object.assign(new Error('Body zu groß'), { status: 413 }));
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) {
        return;
      }
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error('Body zu groß'), { status: 413 }));
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', reject);
    req.on('aborted', () => reject(Object.assign(new Error('Verbindung abgebrochen'), { status: 400 })));
  });
}

function createApp(options = {}) {
  const store = options.store || new AlertStore(options.limit || MAX_ALERTS);
  const version = options.version || process.env.APP_VERSION || '1.0';
  const pod = options.pod || process.env.POD_NAME || os.hostname();
  const log = options.log || (() => {});
  const state = { shuttingDown: false };

  async function handleWebhook(req, res) {
    let raw;
    try {
      raw = await readBody(req, MAX_BODY_BYTES);
    } catch (err) {
      if (err.status === 413) {
        // Verbindung schließen, damit ein Rest des Bodys nicht weiter gelesen wird.
        sendJson(res, 413, { error: 'payload_too_large', message: 'Die Nachricht ist zu groß.' }, { Connection: 'close' });
        return 413;
      }
      if (!res.headersSent && !res.destroyed) {
        sendJson(res, 400, { error: 'bad_request', message: 'Der Body konnte nicht gelesen werden.' });
      }
      return 400;
    }
    let payload;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      sendJson(res, 400, { error: 'invalid_json', message: 'Der Body ist kein gültiges JSON.' });
      return 400;
    }
    let alerts;
    try {
      alerts = parseWebhook(payload);
    } catch (err) {
      if (err instanceof PayloadError) {
        sendJson(res, 400, { error: 'invalid_payload', message: err.message });
        return 400;
      }
      throw err;
    }
    const accepted = store.add(alerts);
    log({
      msg: 'webhook',
      accepted,
      status: typeof payload.status === 'string' ? payload.status : '',
      alertnames: [...new Set(alerts.map((a) => a.alertname))].slice(0, 20)
    });
    sendJson(res, 200, { status: 'ok', accepted, stored: store.size });
    return 200;
  }

  async function route(req, res) {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      sendJson(res, 400, { error: 'bad_request', message: 'Ungültige Adresse.' });
      return;
    }
    const method = req.method;
    const isRead = method === 'GET' || method === 'HEAD';

    if (pathname === '/webhook') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed', message: 'Nur POST ist erlaubt.' }, { Allow: 'POST' });
        return;
      }
      await handleWebhook(req, res);
      return;
    }

    const known = ['/', '/api/alerts', '/healthz', '/readyz'];
    if (known.includes(pathname) && !isRead) {
      // Unerwarteten Body nicht einlesen.
      sendJson(res, 405, { error: 'method_not_allowed', message: 'Nur GET ist erlaubt.' }, { Allow: 'GET, HEAD', Connection: 'close' });
      return;
    }

    if (pathname === '/healthz') {
      // Liveness: prüft nur, dass der Prozess antwortet.
      sendJson(res, 200, { status: 'ok' });
      return;
    }
    if (pathname === '/readyz') {
      // Readiness: bereit, sobald der Server lauscht, und nicht mehr beim Herunterfahren.
      const listening = options.isListening ? options.isListening() : true;
      if (listening && !state.shuttingDown) {
        sendJson(res, 200, { status: 'ready' });
      } else {
        sendJson(res, 503, { status: 'not-ready', reason: state.shuttingDown ? 'shutdown' : 'starting' });
      }
      return;
    }
    if (pathname === '/api/alerts') {
      const alerts = store.list();
      sendJson(res, 200, {
        count: alerts.length,
        limit: store.limit,
        totalReceived: store.totalReceived,
        firing: store.countFiring(),
        version,
        pod,
        alerts
      });
      return;
    }
    if (pathname === '/') {
      const html = renderPage(store.list(), {
        firing: store.countFiring(),
        total: store.totalReceived,
        limit: store.limit,
        version,
        pod,
        now: new Date().toISOString()
      });
      sendHtml(res, 200, html);
      return;
    }
    sendJson(res, 404, { error: 'not_found', message: 'Diese Adresse gibt es hier nicht.' });
  }

  function handler(req, res) {
    route(req, res).catch((err) => {
      log({ msg: 'fehler', error: err && err.message ? err.message : String(err) });
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_error', message: 'Interner Fehler.' });
      } else {
        res.destroy();
      }
    });
  }

  return { handler, store, state };
}

function createServer(options = {}) {
  let server;
  const app = createApp({ ...options, isListening: () => Boolean(server && server.listening) });
  server = http.createServer(app.handler);
  // Etwas länger als übliche Leerlaufzeiten von Proxys, damit nicht der
  // Dienst die Verbindung zuerst schließt.
  server.keepAliveTimeout = 75000;
  server.headersTimeout = 76000;
  server.requestTimeout = 30000;
  return { server, store: app.store, state: app.state };
}

function logLine(fields) {
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), app: 'alert-inbox', ...fields }) + '\n');
}

function main() {
  const port = Number(process.env.PORT) || 8080;
  const { server, state } = createServer({ log: logLine });

  server.listen(port, '0.0.0.0', () => {
    logLine({ msg: 'gestartet', port });
  });

  let stopping = false;
  function shutdown(signal) {
    if (stopping) {
      return;
    }
    stopping = true;
    state.shuttingDown = true;
    logLine({ msg: 'beende', signal });
    // Kurz warten, bis der Pod aus den Endpunkten des Service entfernt ist.
    const delay = Number(process.env.SHUTDOWN_DELAY_MS ?? 3000);
    setTimeout(() => {
      server.close(() => process.exit(0));
      server.closeIdleConnections();
      setTimeout(() => process.exit(0), 5000).unref();
    }, delay);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (require.main === module) {
  main();
}

module.exports = { createApp, createServer, MAX_BODY_BYTES };
