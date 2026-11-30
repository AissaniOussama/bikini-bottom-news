'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createServer, MAX_BODY_BYTES } = require('../src/server');
const firing = require('./fixtures/webhook-firing.json');
const resolved = require('./fixtures/webhook-resolved.json');

// Startet den Server auf einem freien Port und liefert eine kleine Hilfsfunktion
// für Anfragen über echtes HTTP.
async function start() {
  const logs = [];
  const ctx = createServer({ log: (line) => logs.push(line), pod: 'test-pod', version: '9.9' });
  await new Promise((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  const { port } = ctx.server.address();

  function request(method, path, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      const req = http.request({
        host: '127.0.0.1',
        port,
        method,
        path,
        agent: false,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length, ...headers } : headers
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      });
      req.on('error', reject);
      if (data) {
        req.write(data);
      }
      req.end();
    });
  }

  async function stop() {
    await new Promise((resolve) => ctx.server.close(resolve));
  }
  return { ...ctx, request, stop, logs };
}

test('healthz und readyz antworten mit 200', async () => {
  const app = await start();
  try {
    const health = await app.request('GET', '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { status: 'ok' });
    const ready = await app.request('GET', '/readyz');
    assert.equal(ready.status, 200);
    assert.deepEqual(ready.json, { status: 'ready' });
  } finally {
    await app.stop();
  }
});

test('readyz meldet 503 beim Herunterfahren, healthz bleibt 200', async () => {
  const app = await start();
  try {
    app.state.shuttingDown = true;
    const ready = await app.request('GET', '/readyz');
    assert.equal(ready.status, 503);
    assert.equal(ready.json.status, 'not-ready');
    assert.equal((await app.request('GET', '/healthz')).status, 200);
  } finally {
    await app.stop();
  }
});

test('Webhook firing und danach resolved erscheinen in JSON und HTML', async () => {
  const app = await start();
  try {
    const first = await app.request('POST', '/webhook', firing);
    assert.equal(first.status, 200);
    assert.deepEqual(first.json, { status: 'ok', accepted: 2, stored: 2 });

    let list = await app.request('GET', '/api/alerts');
    assert.equal(list.status, 200);
    assert.match(list.headers['content-type'], /application\/json/);
    assert.equal(list.json.count, 2);
    assert.equal(list.json.firing, 2);
    assert.equal(list.json.pod, 'test-pod');

    const second = await app.request('POST', '/webhook', resolved);
    assert.equal(second.status, 200);
    assert.equal(second.json.accepted, 1);

    list = await app.request('GET', '/api/alerts');
    assert.equal(list.json.count, 3);
    assert.equal(list.json.totalReceived, 3);
    assert.equal(list.json.firing, 1);
    // Neueste zuerst: der resolved-Eintrag steht oben.
    assert.equal(list.json.alerts[0].status, 'resolved');
    assert.equal(list.json.alerts[0].alertname, 'DatenbankNichtErreichbar');
    assert.equal(list.json.alerts[0].severity, 'critical');
    assert.equal(list.json.alerts[0].endsAt, '2026-11-15T20:19:45.500Z');
    assert.equal(list.json.alerts[2].status, 'firing');

    const page = await app.request('GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /text\/html; charset=utf-8/);
    assert.match(page.headers['content-security-policy'], /default-src 'none'/);
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.match(page.text, /resolved \(behoben\)/);
    assert.match(page.text, /firing \(aktiv\)/);
    assert.match(page.text, /PodNichtBereit/);
    assert.match(page.text, /content="10"/);
    assert.ok(page.text.indexOf('resolved (behoben)') < page.text.indexOf('firing (aktiv)'));

    assert.equal(app.logs.filter((l) => l.msg === 'webhook').length, 2);
  } finally {
    await app.stop();
  }
});

test('HTML-Seite escapet Inhalte aus dem Webhook', async () => {
  const app = await start();
  try {
    await app.request('POST', '/webhook', {
      version: '4',
      status: 'firing',
      alerts: [{ status: 'firing', labels: { alertname: '<script>alert(1)</script>' }, annotations: { summary: '<b>fett</b>' } }]
    });
    const page = await app.request('GET', '/');
    assert.ok(!page.text.includes('<script'));
    assert.ok(!page.text.includes('<b>'));
    assert.ok(page.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  } finally {
    await app.stop();
  }
});

test('Webhook lehnt kaputtes JSON und falsche Form mit 400 ab', async () => {
  const app = await start();
  try {
    const broken = await app.request('POST', '/webhook', '{"alerts": [');
    assert.equal(broken.status, 400);
    assert.equal(broken.json.error, 'invalid_json');
    const empty = await app.request('POST', '/webhook', '');
    assert.equal(empty.status, 400);
    const wrong = await app.request('POST', '/webhook', { hallo: 'welt' });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.json.error, 'invalid_payload');
    assert.equal((await app.request('GET', '/api/alerts')).json.count, 0);
  } finally {
    await app.stop();
  }
});

test('Webhook lehnt zu große Bodys mit 413 ab', async () => {
  const app = await start();
  try {
    const big = Buffer.alloc(MAX_BODY_BYTES + 1, 0x20);
    const res = await app.request('POST', '/webhook', big);
    assert.equal(res.status, 413);
    assert.equal(res.json.error, 'payload_too_large');
  } finally {
    await app.stop();
  }
});

test('Falsche Methoden und unbekannte Pfade', async () => {
  const app = await start();
  try {
    const get = await app.request('GET', '/webhook');
    assert.equal(get.status, 405);
    assert.equal(get.headers.allow, 'POST');
    const post = await app.request('POST', '/', { a: 1 });
    assert.equal(post.status, 405);
    const missing = await app.request('GET', '/gibt-es-nicht');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'not_found');
    const head = await app.request('HEAD', '/');
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
  } finally {
    await app.stop();
  }
});

test('Es bleiben höchstens 200 Alerts gespeichert', async () => {
  const app = await start();
  try {
    for (let i = 0; i < 5; i += 1) {
      const alerts = Array.from({ length: 50 }, (_, k) => ({ status: 'firing', labels: { alertname: `Runde${i}Nr${k}` } }));
      const res = await app.request('POST', '/webhook', { version: '4', status: 'firing', alerts });
      assert.equal(res.status, 200);
    }
    const list = await app.request('GET', '/api/alerts');
    assert.equal(list.json.count, 200);
    assert.equal(list.json.totalReceived, 250);
    assert.equal(list.json.alerts[0].alertname, 'Runde4Nr49');
    assert.equal(list.json.alerts[199].alertname, 'Runde1Nr0');
  } finally {
    await app.stop();
  }
});
