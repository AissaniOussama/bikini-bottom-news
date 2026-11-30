'use strict';

const { HttpError, isDatabaseUnavailable } = require('../errors');

/** Verpackt asynchrone Handler, damit abgelehnte Promises bei Express ankommen. */
function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function notFound(req, res) {
  res.status(404).json({ error: 'not_found', message: 'Diese Adresse gibt es in der Redaktion nicht.' });
}

/**
 * Zentrale Fehlerbehandlung. Nach außen gehen nur Status, Code und eine
 * deutsche Meldung. Stacktraces stehen ausschließlich im Log des Pods.
 */
function errorHandler({ logger }) {
  // Express erkennt Fehler-Middleware an den vier Parametern.
  // eslint-disable-next-line no-unused-vars
  return function handleError(err, req, res, next) {
    if (res.headersSent) {
      // Die Antwort ist schon unterwegs und nicht mehr zu retten.
      logger.error('error_after_headers', { error: String(err && err.message) });
      res.destroy();
      return;
    }

    if (err instanceof HttpError) {
      const body = { error: err.code, message: err.message };
      if (err.details) body.details = err.details;
      res.status(err.status).json(body);
      return;
    }

    if (isDatabaseUnavailable(err)) {
      logger.warn('database_unavailable', { error: err.message, code: err.code });
      res.status(503).json({
        error: 'database_unavailable',
        message: 'Die Datenbank ist gerade nicht erreichbar.',
      });
      return;
    }

    // Fehler des JSON-Parsers von Express.
    if (err && err.type === 'entity.too.large') {
      res.status(413).json({ error: 'payload_too_large', message: 'Die Eingabe ist zu groß (höchstens 64 kB).' });
      return;
    }
    if (err && (err.type === 'entity.parse.failed' || err.type === 'charset.unsupported' || err.type === 'encoding.unsupported')) {
      res.status(400).json({ error: 'invalid_json', message: 'Der Request-Body ist kein gültiges JSON.' });
      return;
    }
    const clientStatus = err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : null;
    if (clientStatus) {
      res.status(clientStatus).json({ error: 'bad_request', message: 'Die Anfrage konnte nicht verarbeitet werden.' });
      return;
    }

    logger.error('unhandled_error', {
      error: String(err && err.message),
      code: err && err.code,
      stack: err && err.stack,
      path: req.path,
    });
    res.status(500).json({ error: 'internal_error', message: 'Interner Fehler. Die Redaktion kümmert sich darum.' });
  };
}

module.exports = { asyncHandler, notFound, errorHandler };
