'use strict';

const os = require('node:os');

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];

/**
 * Liest eine ganzzahlige Umgebungsvariable. Ungültige Werte führen zu einem
 * klaren Fehler beim Start statt zu stillem Fehlverhalten im Betrieb.
 */
function readInt(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Umgebungsvariable ${name} ist ungültig: erwartet wird eine ganze Zahl von ${min} bis ${max}.`);
  }
  return value;
}

function readString(env, name, fallback) {
  const raw = env[name];
  return raw === undefined || raw === '' ? fallback : raw;
}

/**
 * Baut die Konfiguration aus den Umgebungsvariablen. Die Funktion bekommt die
 * Umgebung als Parameter, damit Tests eigene Werte übergeben können.
 */
function loadConfig(env = process.env) {
  const logLevel = readString(env, 'LOG_LEVEL', 'info').toLowerCase();
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new Error(`Umgebungsvariable LOG_LEVEL ist ungültig: erlaubt sind ${LOG_LEVELS.join(', ')}.`);
  }

  return Object.freeze({
    port: readInt(env, 'PORT', 3000, { min: 0, max: 65535 }),
    db: Object.freeze({
      host: readString(env, 'DB_HOST', 'localhost'),
      port: readInt(env, 'DB_PORT', 5432, { min: 1, max: 65535 }),
      database: readString(env, 'DB_NAME', 'bbn'),
      user: readString(env, 'DB_USER', 'bbn'),
      password: readString(env, 'DB_PASSWORD', undefined),
      poolMax: readInt(env, 'DB_POOL_MAX', 10, { min: 1, max: 200 }),
      // Wartezeit auf eine freie Verbindung. Unter Last stauen sich Schreibzugriffe kurz.
      connectTimeoutMs: readInt(env, 'DB_CONNECT_TIMEOUT_MS', 20000, { min: 100, max: 120000 }),
    }),
    // Ohne gesetzten Schlüssel bleiben die geschützten Routen für alle gesperrt.
    apiKey: readString(env, 'API_KEY', ''),
    renderSlots: readInt(env, 'RENDER_SLOTS', 4, { min: 1, max: 1000 }),
    reportDurationMs: readInt(env, 'REPORT_DURATION_MS', 2000, { min: 0, max: 600000 }),
    reportCpuMs: readInt(env, 'REPORT_CPU_MS', 150, { min: 0, max: 600000 }),
    maxUploadBytes: readInt(env, 'MAX_UPLOAD_BYTES', 8388608, { min: 1 }),
    maxParallelUploads: readInt(env, 'MAX_PARALLEL_UPLOADS', 0, { min: 0 }),
    uploadSlots: readInt(env, 'UPLOAD_SLOTS', 512, { min: 1, max: 10000 }),
    logLevel,
    version: readString(env, 'APP_VERSION', '1.0'),
    pod: readString(env, 'POD_NAME', os.hostname()),
  });
}

module.exports = { loadConfig, LOG_LEVELS };
