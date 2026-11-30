'use strict';

const { LOG_LEVELS } = require('./config');

/**
 * Sehr kleiner Logger: eine JSON-Zeile je Ereignis auf stdout.
 * Kubernetes sammelt stdout ein, deshalb wird nichts in Dateien geschrieben.
 */
function createLogger({ level = 'info', pod, stream = process.stdout } = {}) {
  const threshold = LOG_LEVELS.indexOf(level);

  function write(entryLevel, msg, fields) {
    if (LOG_LEVELS.indexOf(entryLevel) < threshold) return;
    const entry = { time: new Date().toISOString(), level: entryLevel, msg, pod, ...fields };
    stream.write(`${JSON.stringify(entry)}\n`);
  }

  return {
    debug: (msg, fields) => write('debug', msg, fields),
    info: (msg, fields) => write('info', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    error: (msg, fields) => write('error', msg, fields),
  };
}

/** Logger ohne Ausgabe, praktisch für Tests. */
function createSilentLogger() {
  const noop = () => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}

module.exports = { createLogger, createSilentLogger };
