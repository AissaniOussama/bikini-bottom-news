'use strict';

const express = require('express');
const { Semaphore } = require('./semaphore');
const { observeRequests } = require('./middleware/observe');
const { requireApiKey } = require('./middleware/auth');
const { notFound, errorHandler } = require('./middleware/errors');
const { healthRoutes } = require('./routes/health');
const { articleRoutes } = require('./routes/articles');
const { searchRoutes } = require('./routes/search');
const { leserbriefRoutes } = require('./routes/leserbriefe');
const { mediaRoutes } = require('./routes/media');
const { reportRoutes } = require('./routes/reports');

/**
 * Baut die Express-Anwendung zusammen. Alle Abhängigkeiten kommen von außen
 * (Konfiguration, Datenbank, Metriken, Logger, Zustand), deshalb lässt sich
 * die Anwendung in Tests ohne echte Datenbank starten.
 *
 * @param {object} deps
 * @param {object} deps.config Ergebnis von loadConfig
 * @param {{query: Function}} deps.db Datenbankzugriff
 * @param {object} deps.metrics Ergebnis von createMetrics
 * @param {object} deps.logger
 * @param {{shuttingDown: boolean}} deps.state gemeinsamer Zustand mit dem Shutdown
 */
function createApp({ config, db, metrics, logger, state = { shuttingDown: false } }) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');

  const semaphore = new Semaphore(config.renderSlots, ({ inUse, queued }) => {
    metrics.renderSlotsInUse.set(inUse);
    metrics.renderQueueLength.set(queued);
  });
  // Der JSON-Parser hängt nur an den beiden Routen, die JSON annehmen. Der
  // Upload darf nie durch einen Body-Parser laufen.
  const jsonBody = express.json({ limit: '64kb' });
  const requireKey = requireApiKey(config);
  const deps = { config, db, metrics, logger, state, semaphore, jsonBody, requireKey };

  app.use(observeRequests({ metrics, logger }));
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Beim Herunterfahren sollen Clients ihre Keep-Alive-Verbindung aufgeben,
    // damit server.close() zügig fertig wird.
    if (state.shuttingDown) res.set('Connection', 'close');
    next();
  });

  app.use(healthRoutes(deps));
  app.use(articleRoutes(deps));
  app.use(searchRoutes(deps));
  app.use(leserbriefRoutes(deps));
  app.use(mediaRoutes(deps));
  app.use(reportRoutes(deps));

  app.use(notFound);
  app.use(errorHandler({ logger }));

  // Für Tests und Diagnose.
  app.locals.semaphore = semaphore;
  return app;
}

module.exports = { createApp };
