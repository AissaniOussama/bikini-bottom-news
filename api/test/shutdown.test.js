'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createShutdown } = require('../src/shutdown');
const { createSilentLogger } = require('../src/logger');
const { sleep } = require('../src/render');
const { AbortedError } = require('../src/semaphore');
const { startApp, fakeDb } = require('./helpers');

test('Shutdown endet zügig, auch wenn eine Anfrage schon vor dem Signal lief', async () => {
  // Der Bericht läuft 400 ms und nutzt eine Keep-Alive-Verbindung, so wie die WAF.
  const db = fakeDb();
  let dbEnded = false;
  db.end = async () => { dbEnded = true; };
  const ctx = await startApp({ db, env: { REPORT_DURATION_MS: '400', REPORT_CPU_MS: '5' } });
  const server = ctx.server;
  server.keepAliveTimeout = 75000;

  const exitCode = new Promise((resolve) => {
    const shutdown = createShutdown({
      server, db, state: ctx.state, logger: createSilentLogger(),
      drainDelayMs: 50, forceAfterMs: 3000, idleSweepMs: 20, exit: resolve,
    });
    setTimeout(() => shutdown('SIGTERM'), 100);
  });

  const agent = new http.Agent({ keepAlive: true });
  const status = await new Promise((resolve, reject) => {
    const req = http.request(`${ctx.url}/api/reports/weekly`, {
      method: 'POST', headers: { 'X-API-Key': 'test-schluessel' }, agent,
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 200, 'die laufende Anfrage wird zu Ende geführt');

  const started = Date.now();
  assert.equal(await exitCode, 0, 'kein erzwungenes Ende');
  assert.ok(Date.now() - started < 1500, 'die frei gewordene Verbindung hält das Schließen nicht auf');
  assert.equal(dbEnded, true);
  assert.equal(ctx.state.shuttingDown, true);
  agent.destroy();
});

test('sleep bricht bei bereits abgebrochenem Signal sofort ab', async () => {
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(sleep(5000, abort.signal), AbortedError);
});
