'use strict';

/**
 * Geordnetes Herunterfahren.
 *
 * 1. Readiness meldet sofort 503. Kubernetes nimmt den Pod aus den Endpoints.
 * 2. Kurze Wartezeit, bis diese Änderung bei kube-proxy und der WAF angekommen
 *    ist. In dieser Zeit werden neue Anfragen noch normal bedient.
 * 3. server.close() nimmt keine neuen Verbindungen mehr an, laufende Anfragen
 *    (auch Wochenrückblicke und Uploads) laufen zu Ende.
 * 4. Spätestens nach der Obergrenze endet der Prozess in jedem Fall.
 */
function createShutdown({
  server, db, state, logger,
  drainDelayMs = 5000,
  forceAfterMs = 30000,
  idleSweepMs = 250,
  exit = (code) => process.exit(code),
}) {
  let started = false;

  return async function shutdown(signal) {
    if (started) return;
    started = true;
    state.shuttingDown = true;
    logger.info('shutdown_started', { signal, drainDelayMs, forceAfterMs });

    const forceTimer = setTimeout(() => {
      logger.error('shutdown_forced', { afterMs: forceAfterMs });
      exit(1);
    }, forceAfterMs);
    forceTimer.unref();

    await new Promise((resolve) => setTimeout(resolve, drainDelayMs));

    await new Promise((resolve) => {
      // Ruhende Keep-Alive-Verbindungen würden das Schließen aufhalten. Node
      // räumt sie nur einmal beim Aufruf von close() ab. Eine Verbindung, deren
      // Anfrage schon vor dem SIGTERM lief (Wochenrückblick, Upload), wird erst
      // danach frei und bliebe bis zum keepAliveTimeout offen. Deshalb wird
      // regelmäßig nachgeräumt, bis der Server wirklich geschlossen ist.
      const sweep = () => {
        if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      };
      const sweepTimer = setInterval(sweep, idleSweepMs);
      server.close((err) => {
        clearInterval(sweepTimer);
        if (err) logger.warn('server_close_error', { error: err.message });
        resolve();
      });
      sweep();
    });

    try {
      await db.end();
    } catch (err) {
      logger.warn('db_end_error', { error: err.message });
    }

    clearTimeout(forceTimer);
    logger.info('shutdown_complete', { signal });
    exit(0);
  };
}

module.exports = { createShutdown };
