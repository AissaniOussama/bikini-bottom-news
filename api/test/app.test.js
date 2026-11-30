'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startApp, fakeDb, downDb } = require('./helpers');

const KEY = { 'X-API-Key': 'test-schluessel' };

async function withApp(options, run) {
  const ctx = await startApp(options);
  try {
    await run(ctx);
  } finally {
    await ctx.close();
  }
}

const getJson = async (url, init) => {
  const res = await fetch(url, init);
  return { res, body: await res.json() };
};

test('healthz prüft nur den Prozess und braucht keine Datenbank', async () => {
  await withApp({ db: downDb }, async ({ url }) => {
    const { res, body } = await getJson(`${url}/healthz`);
    assert.equal(res.status, 200);
    assert.deepEqual(body, { status: 'ok' });
  });
});

test('readyz meldet ready, wenn die Datenbank antwortet', async () => {
  const db = fakeDb();
  await withApp({ db }, async ({ url, metrics }) => {
    const { res, body } = await getJson(`${url}/readyz`);
    assert.equal(res.status, 200);
    assert.deepEqual(body, { status: 'ready' });
    assert.equal(db.calls[0].text, 'SELECT 1');
    assert.match(await metrics.registry.metrics(), /^bbn_db_up 1$/m);
  });
});

test('readyz meldet 503 bei Ausfall der Datenbank und setzt bbn_db_up auf 0', async () => {
  await withApp({ db: downDb }, async ({ url, metrics }) => {
    const { res, body } = await getJson(`${url}/readyz`);
    assert.equal(res.status, 503);
    assert.deepEqual(body, { status: 'not-ready', reason: 'database' });
    assert.match(await metrics.registry.metrics(), /^bbn_db_up 0$/m);
  });
});

test('readyz gibt nach 1 s auf, wenn die Datenbank hängt', async () => {
  const hanging = { query: () => new Promise(() => {}) };
  await withApp({ db: hanging }, async ({ url }) => {
    const start = Date.now();
    const { res } = await getJson(`${url}/readyz`);
    const elapsed = Date.now() - start;
    assert.equal(res.status, 503);
    assert.ok(elapsed >= 950 && elapsed < 2000, `Dauer ${elapsed} ms`);
  });
});

test('readyz meldet beim Herunterfahren immer 503, healthz bleibt 200', async () => {
  await withApp({ state: { shuttingDown: true } }, async ({ url }) => {
    const ready = await getJson(`${url}/readyz`);
    assert.equal(ready.res.status, 503);
    assert.equal(ready.body.status, 'not-ready');
    assert.equal(ready.res.headers.get('connection'), 'close');
    const live = await getJson(`${url}/healthz`);
    assert.equal(live.res.status, 200);
  });
});

test('api/health unterscheidet Datenbank up und down', async () => {
  await withApp({}, async ({ url }) => {
    const { res, body } = await getJson(`${url}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(body, { status: 'ok', database: 'up', version: '1.0', pod: 'test-pod' });
  });
  await withApp({ db: downDb }, async ({ url }) => {
    const { res, body } = await getJson(`${url}/api/health`);
    assert.equal(res.status, 503);
    assert.deepEqual(body, { status: 'degraded', database: 'down', version: '1.0', pod: 'test-pod' });
  });
});

test('api/version liefert Version und Pod', async () => {
  await withApp({ env: { APP_VERSION: '1.1' } }, async ({ url }) => {
    const { body } = await getJson(`${url}/api/version`);
    assert.deepEqual(body, { version: '1.1', pod: 'test-pod' });
  });
});

test('unbekannte Route liefert 404 als JSON', async () => {
  await withApp({}, async ({ url }) => {
    const { res, body } = await getJson(`${url}/api/gibt-es-nicht`);
    assert.equal(res.status, 404);
    assert.equal(body.error, 'not_found');
    assert.match(res.headers.get('content-type'), /application\/json; charset=utf-8/);
  });
});

test('Datenrouten antworten bei Ausfall der Datenbank mit 503 und fester Meldung', async () => {
  await withApp({ db: downDb }, async ({ url }) => {
    const expected = { error: 'database_unavailable', message: 'Die Datenbank ist gerade nicht erreichbar.' };
    for (const path of ['/api/articles', '/api/articles/1', '/api/ressorts', '/api/search?q=qualle', '/api/leserbriefe']) {
      const { res, body } = await getJson(`${url}${path}`);
      assert.equal(res.status, 503, path);
      assert.deepEqual(body, expected, path);
    }
  });
});

test('Programmfehler ergeben 500 ohne Stacktrace und ohne interne Details', async () => {
  const broken = { query: async () => { throw new TypeError('geheim: interner Fehlertext'); } };
  await withApp({ db: broken }, async ({ url }) => {
    const res = await fetch(`${url}/api/articles`);
    const text = await res.text();
    assert.equal(res.status, 500);
    assert.equal(JSON.parse(text).error, 'internal_error');
    assert.doesNotMatch(text, /geheim|TypeError|\.js|at /);
  });
});

test('Artikelliste reicht Filter, Limit und Offset als Parameter weiter', async () => {
  const rows = [{ id: 2, title: 'B' }, { id: 1, title: 'A' }];
  const db = fakeDb((text) => (text.includes('count(*)') ? { rows: [{ total: 7 }] } : { rows }));
  await withApp({ db }, async ({ url }) => {
    const { res, body } = await getJson(`${url}/api/articles?ressort=Sport&limit=2&offset=4`);
    assert.equal(res.status, 200);
    assert.deepEqual(body, { articles: rows, total: 7, limit: 2, offset: 4 });
    assert.deepEqual(db.calls[0].params, ['Sport', 2, 4]);
    assert.doesNotMatch(db.calls[0].text, /Sport/, 'Werte stehen nie im SQL-Text');

    const bad = await getJson(`${url}/api/articles?limit=abc`);
    assert.equal(bad.res.status, 400);
    const unknown = await getJson(`${url}/api/articles?ressort=Klatsch`);
    assert.equal(unknown.res.status, 400);
  });
});

test('Einzelartikel: gefunden, nicht gefunden, ungültige ID', async () => {
  const db = fakeDb((text, params) => ({ rows: params[0] === 5 ? [{ id: 5, title: 'T', body: 'B' }] : [] }));
  await withApp({ db }, async ({ url }) => {
    assert.equal((await getJson(`${url}/api/articles/5`)).body.body, 'B');
    const missing = await getJson(`${url}/api/articles/6`);
    assert.equal(missing.res.status, 404);
    assert.equal(missing.body.error, 'not_found');
    const invalid = await getJson(`${url}/api/articles/abc`);
    assert.equal(invalid.res.status, 404);
    assert.equal(db.calls.length, 2, 'ungültige ID erreicht die Datenbank nicht');
  });
});

test('Suche verlangt q und liefert bereinigte Ausschnitte', async () => {
  const db = fakeDb(() => ({ rows: [{ id: 1, title: 'T', rank: 0.5, snippet: 'Die [[bbn-treffer]]Qualle[[/bbn-treffer]] <i>' }] }));
  await withApp({ db }, async ({ url }) => {
    const empty = await getJson(`${url}/api/search?q=%20`);
    assert.equal(empty.res.status, 400);
    assert.equal(db.calls.length, 0);

    const { res, body } = await getJson(`${url}/api/search?q=qualle&limit=3`);
    assert.equal(res.status, 200);
    assert.equal(body.results[0].snippet, 'Die <b>Qualle</b> &lt;i&gt;');
    assert.equal(body.total, 1);
    assert.match(db.calls[0].text, /websearch_to_tsquery\('german', \$1\)/);
    assert.equal(db.calls[0].params[0], 'qualle');
    assert.equal(db.calls[0].params[1], 3);
  });
});

test('Leserbrief: Validierung und Anlegen', async () => {
  const db = fakeDb(() => ({ rows: [{ id: '41' }] }));
  await withApp({ db }, async ({ url }) => {
    const post = (payload, headers = { 'Content-Type': 'application/json' }) => getJson(`${url}/api/leserbriefe`, {
      method: 'POST', headers, body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });

    const invalid = await post({ name: 'P', betreff: '', text: 'zu kurz' });
    assert.equal(invalid.res.status, 400);
    assert.equal(invalid.body.error, 'validation_failed');
    assert.equal(invalid.body.details.length, 3);

    const brokenJson = await post('{"name": ');
    assert.equal(brokenJson.res.status, 400);
    assert.equal(brokenJson.body.error, 'invalid_json');

    const tooBig = await post({ name: 'Patrick', betreff: 'Stein', text: 'x'.repeat(70000) });
    assert.equal(tooBig.res.status, 413);
    assert.equal(db.calls.length, 0);

    const ok = await post({ name: 'Patrick', betreff: 'Mein Stein', text: 'Unter meinem Stein ist es wieder zu laut.' });
    assert.equal(ok.res.status, 201);
    assert.deepEqual(ok.body, { id: 41, pod: 'test-pod' });
    assert.deepEqual(db.calls[0].params, ['Patrick', 'Mein Stein', 'Unter meinem Stein ist es wieder zu laut.']);
  });
});

test('Artikel anlegen verlangt den Schlüssel', async () => {
  const db = fakeDb(() => ({ rows: [{ id: 9, title: 'Neue Ampel am Muschelweg' }] }));
  await withApp({ db }, async ({ url }) => {
    const article = {
      title: 'Neue Ampel am Muschelweg',
      teaser: 'Die Kreuzung bekommt nach Jahren eine Ampel.',
      body: 'Die Verkehrsbehörde hat die Ampel am Muschelweg in Betrieb genommen.',
      ressort: 'Verkehr',
      author: 'Redaktion',
    };
    const post = (headers) => getJson(`${url}/api/articles`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(article),
    });
    assert.equal((await post({})).res.status, 401);
    assert.equal((await post({ 'X-API-Key': 'falsch' })).res.status, 401);
    assert.equal(db.calls.length, 0);
    const ok = await post(KEY);
    assert.equal(ok.res.status, 201);
    assert.equal(ok.body.id, 9);
  });
});

test('ohne konfigurierten Schlüssel bleibt alles Geschützte gesperrt', async () => {
  await withApp({ env: { API_KEY: '' } }, async ({ url }) => {
    for (const headers of [{}, { 'X-API-Key': '' }, { 'X-API-Key': 'irgendwas' }]) {
      const { res } = await getJson(`${url}/api/reports/weekly`, { method: 'POST', headers });
      assert.equal(res.status, 401);
    }
  });
});

test('Upload wird gestreamt, gehasht und als Metadaten gespeichert', async () => {
  const db = fakeDb(() => ({ rows: [{ id: '3' }] }));
  await withApp({ db }, async ({ url, metrics }) => {
    const payload = crypto.randomBytes(3 * 1024 * 1024);
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
    const { res, body } = await getJson(`${url}/api/media?name=../riff.jpg`, {
      method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: payload,
    });
    assert.equal(res.status, 201);
    assert.equal(body.id, 3);
    assert.equal(body.name, 'riff.jpg');
    assert.equal(body.size, payload.length);
    assert.equal(body.sha256, sha256);
    assert.equal(body.pod, 'test-pod');
    assert.equal(typeof body.durationMs, 'number');
    assert.deepEqual(db.calls[0].params, ['riff.jpg', 'image/jpeg', payload.length, sha256]);

    const text = await metrics.registry.metrics();
    assert.match(text, new RegExp(`^bbn_upload_bytes_total ${payload.length}$`, 'm'));
    assert.match(text, /^bbn_uploads_in_progress 0$/m);
  });
});

test('Upload über dem Limit ergibt 413 und speichert nichts', async () => {
  const db = fakeDb();
  await withApp({ db, env: { MAX_UPLOAD_BYTES: '1000' } }, async ({ url }) => {
    const slightly = await getJson(`${url}/api/media?name=a.bin`, { method: 'POST', body: Buffer.alloc(1500) });
    assert.equal(slightly.res.status, 413);
    assert.equal(slightly.body.error, 'payload_too_large');

    // Weit über dem Limit: die API liest nicht endlos weiter, antwortet aber trotzdem.
    const res = await fetch(`${url}/api/media?name=b.bin`, { method: 'POST', body: Buffer.alloc(200000) }).catch((err) => err);
    if (res instanceof Response) assert.equal(res.status, 413);
    assert.equal(db.calls.length, 0);
  });
});

test('leerer Upload ergibt 400, Upload ohne Datenbank ergibt 503', async () => {
  await withApp({}, async ({ url }) => {
    const { res } = await getJson(`${url}/api/media?name=leer.bin`, { method: 'POST' });
    assert.equal(res.status, 400);
  });
  await withApp({ db: downDb }, async ({ url }) => {
    const { res, body } = await getJson(`${url}/api/media?name=a.bin`, { method: 'POST', body: Buffer.alloc(4096) });
    assert.equal(res.status, 503);
    assert.equal(body.error, 'database_unavailable');
  });
});

test('MAX_PARALLEL_UPLOADS begrenzt gleichzeitige Uploads mit 429 und Retry-After', async () => {
  let unblock;
  const gate = new Promise((resolve) => { unblock = resolve; });
  // Die Obergrenze zählt Uploads, deren Body gerade gelesen wird.
  // Deshalb sendet der erste Client seinen Body bewusst langsam.
  const db = fakeDb(() => ({ rows: [{ id: '1' }] }));
  await withApp({ db, env: { MAX_PARALLEL_UPLOADS: '1' } }, async ({ url }) => {
    const slowBody = new ReadableStream({
      async start(controller) {
        controller.enqueue(new Uint8Array(1024));
        await gate;
        controller.enqueue(new Uint8Array(1024));
        controller.close();
      },
    });
    const first = fetch(`${url}/api/media?name=langsam.bin`, { method: 'POST', body: slowBody, duplex: 'half' });
    await new Promise((resolve) => setTimeout(resolve, 150));

    const second = await getJson(`${url}/api/media?name=zweiter.bin`, { method: 'POST', body: Buffer.alloc(2048) });
    assert.equal(second.res.status, 429);
    assert.equal(second.res.headers.get('retry-after'), '2');
    assert.equal(second.body.error, 'too_many_uploads');

    unblock();
    const firstRes = await first;
    assert.equal(firstRes.status, 201);
    assert.equal((await firstRes.json()).size, 2048);
  });
});

test('Wochenrückblick: Schlüssel, Antwortformat und Rückfall auf alle Artikel', async () => {
  const db = fakeDb((text) => (text.includes("interval '7 days'")
    ? { rows: [] }
    : { rows: [{ ressort: 'Sport', articles: 4, latest: '2026-01-01T00:00:00.000Z' }] }));
  await withApp({ db }, async ({ url }) => {
    const denied = await getJson(`${url}/api/reports/weekly`, { method: 'POST' });
    assert.equal(denied.res.status, 401);
    assert.equal(db.calls.length, 0);

    const { res, body } = await getJson(`${url}/api/reports/weekly`, { method: 'POST', headers: KEY });
    assert.equal(res.status, 200);
    assert.match(body.reportId, /^[0-9a-f-]{36}$/);
    assert.ok(!Number.isNaN(Date.parse(body.generatedAt)));
    assert.deepEqual(body.ressorts, [{ ressort: 'Sport', articles: 4, latest: '2026-01-01T00:00:00.000Z' }]);
    assert.ok(body.renderMs >= 55, `renderMs ${body.renderMs}`);
    assert.equal(typeof body.waitedMs, 'number');
    assert.equal(body.pod, 'test-pod');
    assert.equal(db.calls.length, 2);
  });
});

test('Wochenrückblick: die Semaphore staffelt parallele Anfragen', async () => {
  const db = fakeDb(() => ({ rows: [{ ressort: 'Kultur', articles: 1, latest: null }] }));
  const env = { RENDER_SLOTS: '2', REPORT_DURATION_MS: '200', REPORT_CPU_MS: '10' };
  await withApp({ db, env }, async ({ url, app, metrics }) => {
    let maxInUse = 0;
    let maxQueued = 0;
    const probe = setInterval(() => {
      maxInUse = Math.max(maxInUse, app.locals.semaphore.inUse);
      maxQueued = Math.max(maxQueued, app.locals.semaphore.queued);
    }, 5);
    const start = Date.now();
    const bodies = await Promise.all(Array.from({ length: 6 }, () => getJson(`${url}/api/reports/weekly`, { method: 'POST', headers: KEY }).then((r) => r.body)));
    const elapsed = Date.now() - start;
    clearInterval(probe);

    assert.equal(maxInUse, 2);
    assert.ok(maxQueued >= 3, `Warteschlange höchstens ${maxQueued}`);
    // Sechs Berichte auf zwei Plätzen brauchen drei Durchgänge zu je 200 ms.
    assert.ok(elapsed >= 590 && elapsed < 1500, `Gesamtdauer ${elapsed} ms`);
    const waits = bodies.map((b) => b.waitedMs).sort((a, b) => a - b);
    assert.ok(waits[0] < 50 && waits[1] < 50, `Wartezeiten ${waits}`);
    assert.ok(waits[4] >= 330 && waits[5] >= 330, `Wartezeiten ${waits}`);

    const text = await metrics.registry.metrics();
    assert.match(text, /^bbn_render_slots_in_use 0$/m);
    assert.match(text, /^bbn_render_queue_length 0$/m);
  });
});

test('Wochenrückblick: abgebrochene Anfragen geben Warteschlange und Platz frei', async () => {
  const db = fakeDb(() => ({ rows: [{ ressort: 'Kultur', articles: 1, latest: null }] }));
  const env = { RENDER_SLOTS: '1', REPORT_DURATION_MS: '3000', REPORT_CPU_MS: '5' };
  await withApp({ db, env }, async ({ url, app }) => {
    const controller = new AbortController();
    const requests = [1, 2, 3].map(() => fetch(`${url}/api/reports/weekly`, { method: 'POST', headers: KEY, signal: controller.signal }).catch(() => null));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(app.locals.semaphore.inUse, 1);
    assert.equal(app.locals.semaphore.queued, 2);

    controller.abort();
    await Promise.all(requests);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(app.locals.semaphore.inUse, 0);
    assert.equal(app.locals.semaphore.queued, 0);
  });
});

test('Metriken tragen das Routenmuster als Label, nie den rohen Pfad', async () => {
  const db = fakeDb((text, params) => ({ rows: params && params[0] === 4711 ? [{ id: 4711 }] : [] }));
  await withApp({ db }, async ({ url }) => {
    await fetch(`${url}/api/articles/4711`);
    await fetch(`${url}/api/articles/4712`);
    await fetch(`${url}/wp-admin/setup.php?x=1`);
    await fetch(`${url}/api/search`);
    // Die Messung entsteht beim Ereignis close der Antwort. Das kann knapp nach
    // dem Eintreffen der Kopfzeilen beim Client liegen, deshalb kurz warten.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const res = await fetch(`${url}/metrics`);
    const text = await res.text();
    assert.match(res.headers.get('content-type'), /text\/plain/);
    assert.match(text, /http_requests_total\{method="GET",route="\/api\/articles\/:id",status="200"\} 1/);
    assert.match(text, /http_requests_total\{method="GET",route="\/api\/articles\/:id",status="404"\} 1/);
    assert.match(text, /http_requests_total\{method="GET",route="unmatched",status="404"\} 1/);
    assert.match(text, /http_requests_total\{method="GET",route="\/api\/search",status="400"\} 1/);
    assert.match(text, /http_request_duration_seconds_bucket\{le="60",method="GET",route="\/api\/articles\/:id",status="200"\} 1/);
    assert.doesNotMatch(text, /4711|4712|wp-admin/);
  });
});

test('je Anfrage entsteht eine JSON-Log-Zeile, Prüfpunkte bleiben stumm', async () => {
  const lines = [];
  const logger = { debug() {}, warn() {}, info: (msg, fields) => lines.push({ msg, ...fields }), error: (msg, fields) => lines.push({ msg, ...fields }) };
  await withApp({ logger }, async ({ url }) => {
    await fetch(`${url}/healthz`);
    await fetch(`${url}/readyz`);
    await fetch(`${url}/metrics`);
    await (await fetch(`${url}/api/articles/12?geheim=1`)).text();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].msg, 'request');
    assert.equal(lines[0].method, 'GET');
    assert.equal(lines[0].path, '/api/articles/12');
    assert.equal(lines[0].route, '/api/articles/:id');
    assert.equal(lines[0].status, 404);
  });
});
