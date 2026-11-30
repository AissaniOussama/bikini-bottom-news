'use strict';

const express = require('express');
const { checkDatabase } = require('../db');
const { asyncHandler } = require('../middleware/errors');

const DB_CHECK_TIMEOUT_MS = 1000;

/**
 * Prüfpunkte für Kubernetes und Prometheus sowie die öffentliche Health-URL.
 *
 * Liveness und Readiness prüfen bewusst Verschiedenes: Ein Ausfall der
 * Datenbank nimmt den Pod nur aus dem Service (Readiness), er löst aber keinen
 * Neustart aus (Liveness), denn ein Neustart der API repariert die Datenbank nicht.
 */
function healthRoutes({ config, db, metrics, state, logger }) {
  const router = express.Router();

  async function databaseIsUp() {
    try {
      await checkDatabase(db, DB_CHECK_TIMEOUT_MS);
      metrics.dbUp.set(1);
      return true;
    } catch (err) {
      metrics.dbUp.set(0);
      logger.debug('db_check_failed', { error: err.message, code: err.code });
      return false;
    }
  }

  router.get('/healthz', (req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/readyz', asyncHandler(async (req, res) => {
    if (state.shuttingDown) {
      res.status(503).json({ status: 'not-ready', reason: 'shutdown' });
      return;
    }
    if (await databaseIsUp()) {
      res.json({ status: 'ready' });
    } else {
      res.status(503).json({ status: 'not-ready', reason: 'database' });
    }
  }));

  router.get('/metrics', asyncHandler(async (req, res) => {
    res.set('Content-Type', metrics.registry.contentType);
    res.send(await metrics.registry.metrics());
  }));

  router.get('/api/health', asyncHandler(async (req, res) => {
    const up = await databaseIsUp();
    res.status(up ? 200 : 503).json({
      status: up ? 'ok' : 'degraded',
      database: up ? 'up' : 'down',
      version: config.version,
      pod: config.pod,
    });
  }));

  router.get('/api/version', (req, res) => {
    res.json({ version: config.version, pod: config.pod });
  });

  return router;
}

module.exports = { healthRoutes };
