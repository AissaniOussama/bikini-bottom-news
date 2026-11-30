'use strict';

/** Fehler mit festem HTTP-Status und maschinenlesbarem Code. */
class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Die Datenbank hat nicht rechtzeitig geantwortet (Prüfung mit Zeitlimit). */
class DatabaseTimeoutError extends Error {
  constructor(timeoutMs) {
    super(`Datenbank antwortet nicht innerhalb von ${timeoutMs} ms`);
    this.name = 'DatabaseTimeoutError';
    this.code = 'BBN_DB_TIMEOUT';
  }
}

// Netzwerkfehler, bei denen der Datenbankserver gar nicht erreicht wurde.
const NETWORK_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT',
  'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'BBN_DB_TIMEOUT',
]);

// SQLSTATE-Codes von PostgreSQL, die einen Ausfall und keinen Programmfehler bedeuten:
// 57P01 bis 57P03 (Server fährt herunter oder startet gerade), 53300 (zu viele Verbindungen).
const PG_UNAVAILABLE_CODES = new Set(['57P01', '57P02', '57P03', '53300']);

const UNAVAILABLE_MESSAGES = [
  'Connection terminated',
  'timeout exceeded when trying to connect',
  'Client has encountered a connection error',
  'the database system is',
];

/**
 * Entscheidet, ob ein Fehler bedeutet, dass die Datenbank nicht erreichbar ist.
 * Nur dann antwortet die API mit 503, alle anderen Fehler sind echte 500er.
 */
function isDatabaseUnavailable(err) {
  if (!err || typeof err !== 'object') return false;
  if (typeof err.code === 'string') {
    if (NETWORK_CODES.has(err.code) || PG_UNAVAILABLE_CODES.has(err.code)) return true;
    // SQLSTATE-Klasse 08 steht für Verbindungsfehler.
    if (/^08[0-9A-Z]{3}$/.test(err.code)) return true;
  }
  // Node meldet mehrere fehlgeschlagene Adressen (IPv4 und IPv6) als AggregateError.
  if (Array.isArray(err.errors) && err.errors.some(isDatabaseUnavailable)) return true;
  const message = typeof err.message === 'string' ? err.message : '';
  return UNAVAILABLE_MESSAGES.some((part) => message.includes(part));
}

module.exports = { HttpError, DatabaseTimeoutError, isDatabaseUnavailable };
