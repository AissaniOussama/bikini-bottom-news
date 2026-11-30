'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { escapeHtml, renderPage, formatTime } = require('../src/html');
const { parseWebhook } = require('../src/store');

const info = { firing: 1, total: 1, limit: 200, version: '1.0', pod: 'test', now: '2026-11-15T20:20:00Z' };

test('escapeHtml ersetzt alle kritischen Zeichen', () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml("a & b ' c ` d"), 'a &amp; b &#39; c &#96; d');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(5), '5');
});

test('formatTime zeigt deutsche Ortszeit', () => {
  assert.match(formatTime('2026-11-15T20:14:30Z'), /15\.11\.2026, 21:14:30/);
  assert.equal(formatTime(null), '');
  assert.equal(formatTime('unsinn'), '');
});

test('renderPage zeigt eine leere Liste freundlich an', () => {
  const html = renderPage([], { ...info, firing: 0, total: 0 });
  assert.match(html, /<html lang="de">/);
  assert.match(html, /<meta http-equiv="refresh" content="10">/);
  assert.match(html, /keine Alerts eingegangen/);
});

test('renderPage escapet fremde Inhalte in allen Spalten', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const alerts = parseWebhook({
    alerts: [{
      status: 'firing',
      labels: { alertname: evil, severity: '"><script>alert(2)</script>' },
      annotations: { summary: evil, description: '</td><script>alert(3)</script>' }
    }]
  });
  const html = renderPage(alerts, { ...info, pod: evil, version: evil });
  assert.ok(!html.includes('<img'), 'kein rohes img-Tag');
  assert.ok(!html.includes('<script'), 'kein rohes script-Tag');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  // Die Severity landet nie als Klasse im Attribut, nur als feste Klasse.
  assert.ok(html.includes('class="badge sev-other"'));
});

test('renderPage zeigt Status, Name, Severity, Summary und Description', () => {
  const firing = require('./fixtures/webhook-firing.json');
  const html = renderPage(parseWebhook(firing), info);
  assert.match(html, /firing \(aktiv\)/);
  assert.match(html, /DatenbankNichtErreichbar/);
  assert.match(html, /class="badge sev-critical">critical</);
  assert.match(html, /class="badge sev-warning">warning</);
  assert.match(html, /antwortet nicht/);
  assert.match(html, /pg_up ist seit 30 Sekunden 0/);
  assert.match(html, /seit 15\.11\.2026, 21:14:30/);
});
