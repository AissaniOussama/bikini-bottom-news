'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ARTICLE_RULES, LESERBRIEF_RULES, validateBody, parseIntParam, sanitizeFileName,
} = require('../src/validation');
const { loadConfig } = require('../src/config');
const { isDatabaseUnavailable, DatabaseTimeoutError } = require('../src/errors');
const { toSafeSnippet } = require('../src/routes/search');

const expectHttpError = (status, code) => (err) => err.status === status && err.code === code;

test('gültiger Leserbrief wird bereinigt übernommen', () => {
  const values = validateBody(
    { name: '  Sandy  ', betreff: 'Baumkuppel', text: 'Die Luft hier unten ist erstaunlich gut.', extra: 1 },
    LESERBRIEF_RULES,
  );
  assert.deepEqual(values, { name: 'Sandy', betreff: 'Baumkuppel', text: 'Die Luft hier unten ist erstaunlich gut.' });
});

test('Leserbrief mit fehlenden und zu langen Feldern nennt alle Befunde', () => {
  assert.throws(
    () => validateBody({ name: 'x'.repeat(81), text: 'kurz' }, LESERBRIEF_RULES),
    (err) => {
      assert.equal(err.status, 400);
      assert.deepEqual(err.details.map((d) => d.field), ['name', 'betreff', 'text']);
      return true;
    },
  );
});

test('Body, der kein Objekt ist, wird abgelehnt', () => {
  for (const input of [undefined, null, 'text', 42, []]) {
    assert.throws(() => validateBody(input, LESERBRIEF_RULES), expectHttpError(400, 'validation_failed'));
  }
});

test('Artikel verlangt ein bekanntes Ressort', () => {
  const article = {
    title: 'Quallenfelder gesperrt',
    teaser: 'Die Stadt sperrt die Quallenfelder bis Freitag.',
    body: 'Nach einem Rekordschwarm bleiben die Felder zu. Die Imker sind verstimmt.',
    ressort: 'Lokales',
    author: 'Redaktion',
  };
  assert.equal(validateBody(article, ARTICLE_RULES).ressort, 'Lokales');
  assert.throws(() => validateBody({ ...article, ressort: 'Klatsch' }, ARTICLE_RULES), expectHttpError(400, 'validation_failed'));
  assert.throws(() => validateBody({ ...article, title: 7 }, ARTICLE_RULES), expectHttpError(400, 'validation_failed'));
});

test('parseIntParam nutzt Standardwert, begrenzt und lehnt Unsinn ab', () => {
  const options = { name: 'limit', fallback: 20, min: 1, max: 100 };
  assert.equal(parseIntParam(undefined, options), 20);
  assert.equal(parseIntParam('5', options), 5);
  assert.equal(parseIntParam('0', options), 1);
  assert.equal(parseIntParam('5000', options), 100);
  for (const bad of ['abc', '-1', '1.5', '1; DROP TABLE articles', ['1', '2']]) {
    assert.throws(() => parseIntParam(bad, options), expectHttpError(400, 'invalid_parameter'));
  }
});

test('sanitizeFileName entfernt Pfade und Steuerzeichen', () => {
  assert.equal(sanitizeFileName('qualle.jpg'), 'qualle.jpg');
  assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFileName('C:\\Bilder\\riff.png'), 'riff.png');
  assert.equal(sanitizeFileName('a\u0000b\n.png'), 'ab.png');
  assert.equal(sanitizeFileName(undefined), 'upload.bin');
  assert.equal(sanitizeFileName('..'), 'upload.bin');
  assert.equal(sanitizeFileName('x'.repeat(500)).length, 200);
});

test('Konfiguration hat die Standardwerte der Spezifikation', () => {
  const config = loadConfig({});
  assert.equal(config.port, 3000);
  assert.equal(config.db.port, 5432);
  assert.equal(config.db.poolMax, 10);
  assert.equal(config.renderSlots, 4);
  assert.equal(config.reportDurationMs, 2000);
  assert.equal(config.reportCpuMs, 150);
  assert.equal(config.maxUploadBytes, 8388608);
  assert.equal(config.maxParallelUploads, 0);
  assert.equal(config.logLevel, 'info');
  assert.equal(config.version, '1.0');
  assert.ok(config.pod.length > 0);
});

test('Konfiguration lehnt ungültige Werte mit klarer Meldung ab', () => {
  assert.throws(() => loadConfig({ RENDER_SLOTS: '0' }), /RENDER_SLOTS/);
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/);
  assert.throws(() => loadConfig({ LOG_LEVEL: 'laut' }), /LOG_LEVEL/);
});

test('Ausfall der Datenbank wird von Programmfehlern unterschieden', () => {
  const withCode = (code, message = 'x') => Object.assign(new Error(message), { code });
  assert.equal(isDatabaseUnavailable(withCode('ECONNREFUSED')), true);
  assert.equal(isDatabaseUnavailable(withCode('ENOTFOUND')), true);
  assert.equal(isDatabaseUnavailable(withCode('57P03')), true);
  assert.equal(isDatabaseUnavailable(withCode('08006')), true);
  assert.equal(isDatabaseUnavailable(new Error('Connection terminated unexpectedly')), true);
  assert.equal(isDatabaseUnavailable(new Error('timeout exceeded when trying to connect')), true);
  assert.equal(isDatabaseUnavailable(new DatabaseTimeoutError(1000)), true);
  assert.equal(isDatabaseUnavailable(new AggregateError([withCode('ECONNREFUSED')])), true);
  // Syntaxfehler und fehlende Tabellen sind Fehler im Programm, kein Ausfall.
  assert.equal(isDatabaseUnavailable(withCode('42601')), false);
  assert.equal(isDatabaseUnavailable(withCode('42P01')), false);
  assert.equal(isDatabaseUnavailable(new TypeError('x is not a function')), false);
});

test('Suchausschnitt enthält außer <b> kein Markup', () => {
  const snippet = toSafeSnippet('<script>alert(1)</script> [[bbn-treffer]]Qualle[[/bbn-treffer]] & mehr');
  assert.equal(snippet, '&lt;script&gt;alert(1)&lt;/script&gt; <b>Qualle</b> &amp; mehr');
});
