'use strict';

const { loadConfig } = require('./config');
const { createLogger } = require('./logger');
const { createMetrics } = require('./metrics');
const { createDb } = require('./db');
const { createApp } = require('./app');
const { createShutdown } = require('./shutdown');

function main() {
  const config = loadConfig(process.env);
  const logger = createLogger({ level: config.logLevel, pod: config.pod });
  const metrics = createMetrics();
  const db = createDb(config, logger);
  const state = { shuttingDown: false };
  const app = createApp({ config, db, metrics, logger, state });

  if (!config.apiKey) {
    logger.warn('api_key_missing', { hint: 'API_KEY ist nicht gesetzt, geschützte Routen antworten immer mit 401.' });
  }

  const server = app.listen(config.port, () => {
    logger.info('server_started', {
      port: server.address().port,
      version: config.version,
      renderSlots: config.renderSlots,
      dbHost: config.db.host,
    });
  });

  // Traefik und Nginx halten Verbindungen lange offen. Der Server muss seine
  // Seite später schließen als der Proxy davor, sonst entstehen vereinzelte 502.
  server.keepAliveTimeout = 75000;
  server.headersTimeout = 76000;
  // Kein Zeitlimit je Anfrage: große Uploads und wartende Berichte dürfen dauern.
  server.requestTimeout = 0;

  const shutdown = createShutdown({ server, db, state, logger });
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Ein unerwarteter Fehler hinterlässt den Prozess in unklarem Zustand.
  // Dann lieber sauber protokollieren und von Kubernetes neu starten lassen.
  process.on('uncaughtException', (err) => {
    logger.error('uncaught_exception', { error: err.message, stack: err.stack });
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled_rejection', { error: String(reason && reason.message ? reason.message : reason) });
    process.exit(1);
  });
}

main();
