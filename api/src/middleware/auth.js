'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../errors');

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest();

/**
 * Verlangt den Header X-API-Key. Verglichen werden die Hashes in konstanter
 * Zeit, damit die Antwortzeit nichts über den richtigen Schlüssel verrät.
 * Ist im Dienst kein Schlüssel hinterlegt, wird jede Anfrage abgelehnt.
 */
function requireApiKey(config) {
  const expected = config.apiKey ? sha256(config.apiKey) : null;
  return function checkApiKey(req, res, next) {
    const given = req.get('X-API-Key');
    if (expected && typeof given === 'string' && given.length > 0
      && crypto.timingSafeEqual(sha256(given), expected)) {
      next();
      return;
    }
    next(new HttpError(401, 'unauthorized', 'Für diese Aktion ist ein gültiger Redaktionsschlüssel (X-API-Key) nötig.'));
  };
}

module.exports = { requireApiKey };
