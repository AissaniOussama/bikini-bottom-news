'use strict';

const { Pool } = require('pg');
const { DatabaseTimeoutError } = require('./errors');

/**
 * Erzeugt den Datenbankzugriff. Der Pool verbindet sich erst bei der ersten
 * Abfrage, der Dienst startet also auch dann, wenn die Datenbank noch fehlt.
 *
 * Die Routen kennen nur die Methode query(text, params). In Tests wird an
 * dieser Stelle ein einfaches Objekt mit derselben Methode eingesetzt.
 */
function createDb(config, logger) {
  const pool = new Pool({
    host: config.db.host,
    port: config.db.port,
    database: config.db.database,
    user: config.db.user,
    password: config.db.password,
    max: config.db.poolMax,
    idleTimeoutMillis: 30000,
    // Gilt für den Verbindungsaufbau und für das Warten auf eine freie Verbindung im Pool.
    connectionTimeoutMillis: config.db.connectTimeoutMs,
    // Schutz vor hängenden Abfragen, alle Abfragen der API sind sonst im Millisekundenbereich.
    statement_timeout: 15000,
    application_name: `bbn-api ${config.pod}`.slice(0, 63),
  });

  // Fehler auf ruhenden Verbindungen (zum Beispiel beim Neustart der Datenbank)
  // dürfen den Prozess nicht beenden. Der Pool ersetzt die Verbindung selbst.
  pool.on('error', (err) => {
    logger.warn('db_idle_client_error', { error: err.message, code: err.code });
  });

  return {
    query: (text, params) => pool.query(text, params),
    end: () => pool.end(),
  };
}

/**
 * Prüft die Datenbank mit `SELECT 1` und hartem Zeitlimit. Das Zeitlimit deckt
 * auch den Verbindungsaufbau ab, deshalb läuft ein eigener Timer gegen die Abfrage.
 */
async function checkDatabase(db, timeoutMs = 1000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DatabaseTimeoutError(timeoutMs)), timeoutMs);
  });
  const query = Promise.resolve().then(() => db.query('SELECT 1'));
  // Läuft das Zeitlimit zuerst ab, endet die Abfrage später trotzdem irgendwann.
  // Ihr Fehler ist dann uninteressant und darf nicht als unbehandelt gelten.
  query.catch(() => {});
  try {
    await Promise.race([query, timeout]);
    return true;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { createDb, checkDatabase };
