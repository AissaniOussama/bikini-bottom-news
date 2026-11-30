'use strict';

const { loadConfig } = require('../src/config');
const { createMetrics } = require('../src/metrics');
const { createSilentLogger } = require('../src/logger');
const { createApp } = require('../src/app');

/** Fehler, wie ihn der Treiber meldet, wenn kein Datenbankserver antwortet. */
function connectionRefused() {
  const err = new Error('connect ECONNREFUSED 127.0.0.1:5432');
  err.code = 'ECONNREFUSED';
  return err;
}

/** Datenbank-Attrappe: jede Abfrage schlägt wie bei einem Ausfall fehl. */
const downDb = { query: async () => { throw connectionRefused(); } };

/**
 * Datenbank-Attrappe mit eigener Antwortfunktion. Alle Abfragen werden
 * mitgeschrieben, damit Tests SQL und Parameter prüfen können.
 */
function fakeDb(responder = () => ({ rows: [] })) {
  const calls = [];
  return {
    calls,
    query: async (text, params) => {
      calls.push({ text, params });
      return responder(text, params);
    },
  };
}

/** Startet die Anwendung auf einem freien Port und liefert Basis-URL und Aufräumfunktion. */
async function startApp({ db = fakeDb(), env = {}, state = { shuttingDown: false }, logger = createSilentLogger() } = {}) {
  const config = loadConfig({ POD_NAME: 'test-pod', API_KEY: 'test-schluessel', REPORT_DURATION_MS: '60', REPORT_CPU_MS: '10', ...env });
  const metrics = createMetrics({ collectDefaults: false });
  const app = createApp({ config, db, metrics, logger, state });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return {
    app,
    server,
    config,
    metrics,
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

module.exports = { startApp, fakeDb, downDb, connectionRefused };
