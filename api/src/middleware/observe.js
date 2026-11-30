'use strict';

// Diese Pfade werden von Kubelet und Prometheus alle paar Sekunden abgefragt
// und würden das Log nur füllen.
const QUIET_PATHS = new Set(['/healthz', '/readyz', '/metrics']);

/**
 * Liefert das Routenmuster der Anfrage, zum Beispiel `/api/articles/:id`.
 * Der rohe Pfad wird nie als Label benutzt, sonst entstünde je Artikel-ID
 * (oder je Scan eines Angreifers) eine eigene Zeitreihe in Prometheus.
 */
function routePattern(req) {
  return req.route && typeof req.route.path === 'string' ? req.route.path : 'unmatched';
}

/** Misst jede Anfrage für die Metriken und schreibt eine Log-Zeile je Anfrage. */
function observeRequests({ metrics, logger }) {
  return function observe(req, res, next) {
    const start = process.hrtime.bigint();
    const path = req.path;

    res.once('close', () => {
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      const route = routePattern(req);
      // 499 steht (wie bei Nginx) für Anfragen, die der Client selbst abgebrochen hat.
      const status = res.writableFinished ? res.statusCode : 499;
      metrics.observeRequest(req.method, route, status, seconds);

      if (QUIET_PATHS.has(path)) return;
      const fields = {
        method: req.method,
        path,
        route,
        status,
        durationMs: Math.round(seconds * 1000),
      };
      if (status >= 500) logger.error('request', fields);
      else logger.info('request', fields);
    });

    next();
  };
}

module.exports = { observeRequests, routePattern };
