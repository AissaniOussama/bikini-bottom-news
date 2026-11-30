'use strict';

const { HttpError } = require('./errors');

const RESSORTS = Object.freeze(['Lokales', 'Wirtschaft', 'Sport', 'Kultur', 'Wissenschaft', 'Verkehr']);

const ARTICLE_RULES = Object.freeze({
  title: { min: 5, max: 200 },
  teaser: { min: 10, max: 500 },
  body: { min: 20, max: 50000 },
  ressort: { oneOf: RESSORTS },
  author: { min: 2, max: 100 },
});

const LESERBRIEF_RULES = Object.freeze({
  name: { min: 2, max: 80 },
  betreff: { min: 3, max: 150 },
  text: { min: 10, max: 5000 },
});

/**
 * Prüft ein JSON-Objekt gegen einfache Regeln (Pflichtfeld, Länge, erlaubte Werte).
 * Liefert die bereinigten Werte oder wirft einen HttpError 400 mit allen Befunden.
 */
function validateBody(input, rules) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'validation_failed', 'Erwartet wird ein JSON-Objekt (Content-Type application/json).');
  }

  const values = {};
  const details = [];
  for (const [field, rule] of Object.entries(rules)) {
    const raw = input[field];
    if (typeof raw !== 'string') {
      details.push({ field, message: 'Pflichtfeld, erwartet wird ein Text.' });
      continue;
    }
    const value = raw.trim();
    if (value.includes('\u0000')) {
      details.push({ field, message: 'Enthält ein unzulässiges Zeichen.' });
    } else if (rule.oneOf && !rule.oneOf.includes(value)) {
      details.push({ field, message: `Erlaubt sind: ${rule.oneOf.join(', ')}.` });
    } else if (rule.min !== undefined && value.length < rule.min) {
      details.push({ field, message: `Mindestens ${rule.min} Zeichen.` });
    } else if (rule.max !== undefined && value.length > rule.max) {
      details.push({ field, message: `Höchstens ${rule.max} Zeichen.` });
    } else {
      values[field] = value;
    }
  }

  if (details.length > 0) {
    throw new HttpError(400, 'validation_failed', 'Die Eingabe ist unvollständig oder ungültig.', details);
  }
  return values;
}

/**
 * Liest einen ganzzahligen Query-Parameter. Fehlt er, gilt der Standardwert.
 * Werte außerhalb des Bereichs werden auf die Grenzen gesetzt, Unsinn ergibt 400.
 */
function parseIntParam(raw, { name, fallback, min, max }) {
  if (raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw)) {
    throw new HttpError(400, 'invalid_parameter', `Der Parameter ${name} muss eine nicht negative ganze Zahl sein.`);
  }
  return Math.min(Math.max(Number(raw), min), max);
}

/** Macht aus dem Query-Parameter `name` einen ungefährlichen Dateinamen. */
function sanitizeFileName(raw) {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== 'string') return 'upload.bin';
  const base = first.split(/[\\/]/).pop();
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'upload.bin' : cleaned;
}

module.exports = {
  RESSORTS, ARTICLE_RULES, LESERBRIEF_RULES,
  validateBody, parseIntParam, sanitizeFileName,
};
