'use strict';

const client = require('prom-client');

// Die Buckets reichen bis 60 s, weil der Wochenrückblick unter Last lange in
// der Warteschlange stehen kann und große Uploads ebenfalls Zeit brauchen.
const DURATION_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 4, 6, 8, 10, 15, 30, 60];

const KNOWN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

/**
 * Legt alle Metriken in einer eigenen Registry an. So kann jeder Test eine
 * frische Instanz bekommen, ohne dass Metriken doppelt registriert werden.
 */
function createMetrics({ collectDefaults = true } = {}) {
  const registry = new client.Registry();
  if (collectDefaults) client.collectDefaultMetrics({ register: registry });

  const httpDuration = new client.Histogram({
    name: 'http_request_duration_seconds',
    help: 'Dauer der HTTP-Anfragen in Sekunden',
    labelNames: ['method', 'route', 'status'],
    buckets: DURATION_BUCKETS,
    registers: [registry],
  });
  const httpTotal = new client.Counter({
    name: 'http_requests_total',
    help: 'Anzahl der HTTP-Anfragen',
    labelNames: ['method', 'route', 'status'],
    registers: [registry],
  });
  const renderSlotsInUse = new client.Gauge({
    name: 'bbn_render_slots_in_use',
    help: 'Belegte Render-Plätze für den Wochenrückblick',
    registers: [registry],
  });
  const renderQueueLength = new client.Gauge({
    name: 'bbn_render_queue_length',
    help: 'Wartende Anfragen vor den Render-Plätzen',
    registers: [registry],
  });
  const uploadBytes = new client.Counter({
    name: 'bbn_upload_bytes_total',
    help: 'Empfangene Bytes aller Uploads',
    registers: [registry],
  });
  const uploadsInProgress = new client.Gauge({
    name: 'bbn_uploads_in_progress',
    help: 'Uploads, die gerade gelesen werden',
    registers: [registry],
  });
  const uploadQueueLength = new client.Gauge({
    name: 'bbn_upload_queue_length',
    help: 'Uploads, die auf einen freien Lese-Platz warten',
    registers: [registry],
  });
  const dbUp = new client.Gauge({
    name: 'bbn_db_up',
    help: 'Ergebnis der letzten Datenbankprüfung (1 erreichbar, 0 nicht erreichbar)',
    registers: [registry],
  });

  return {
    registry,
    renderSlotsInUse,
    renderQueueLength,
    uploadBytes,
    uploadsInProgress,
    uploadQueueLength,
    dbUp,
    /** Verbucht eine abgeschlossene Anfrage. `route` ist immer ein Routenmuster. */
    observeRequest(method, route, status, seconds) {
      const labels = {
        method: KNOWN_METHODS.has(method) ? method : 'OTHER',
        route,
        status: String(status),
      };
      httpDuration.observe(labels, seconds);
      httpTotal.inc(labels);
    },
  };
}

module.exports = { createMetrics, DURATION_BUCKETS };
