'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AlertStore, parseWebhook, PayloadError } = require('../src/store');
const firing = require('./fixtures/webhook-firing.json');
const resolved = require('./fixtures/webhook-resolved.json');

test('parseWebhook liest einen firing-Payload im Format Version 4', () => {
  const alerts = parseWebhook(firing, new Date('2026-11-15T20:15:10Z'));
  assert.equal(alerts.length, 2);
  const first = alerts[0];
  assert.equal(first.status, 'firing');
  assert.equal(first.alertname, 'DatenbankNichtErreichbar');
  assert.equal(first.severity, 'critical');
  assert.match(first.summary, /Datenbank/);
  assert.match(first.description, /pg_up/);
  assert.equal(first.receivedAt, '2026-11-15T20:15:10.000Z');
  assert.equal(first.startsAt, '2026-11-15T20:14:30.123Z');
  // Das Jahr 0001 bedeutet beim Alertmanager, dass es noch kein Ende gibt.
  assert.equal(first.endsAt, null);
  assert.equal(first.fingerprint, 'c1f0a4d3b2e59876');
  assert.equal(first.receiver, 'alert-inbox');
  assert.equal(alerts[1].severity, 'warning');
});

test('parseWebhook liest einen resolved-Payload mit Endzeit', () => {
  const alerts = parseWebhook(resolved);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].status, 'resolved');
  assert.equal(alerts[0].endsAt, '2026-11-15T20:19:45.500Z');
});

test('parseWebhook lehnt falsche Formen ab', () => {
  assert.throws(() => parseWebhook(null), PayloadError);
  assert.throws(() => parseWebhook([]), PayloadError);
  assert.throws(() => parseWebhook({}), PayloadError);
  assert.throws(() => parseWebhook({ alerts: 'nein' }), PayloadError);
  assert.throws(() => parseWebhook({ alerts: [42] }), PayloadError);
});

test('parseWebhook kommt mit fehlenden Feldern und falschen Typen zurecht', () => {
  const alerts = parseWebhook({ status: 'firing', alerts: [{ labels: { severity: 7 }, annotations: 'x', startsAt: 'kein Datum' }] });
  assert.equal(alerts[0].status, 'firing');
  assert.equal(alerts[0].alertname, '(ohne Namen)');
  assert.equal(alerts[0].severity, '7');
  assert.equal(alerts[0].summary, '');
  assert.equal(alerts[0].startsAt, null);
  const other = parseWebhook({ alerts: [{ status: 'kaputt' }] });
  assert.equal(other[0].status, 'unknown');
});

test('parseWebhook begrenzt überlange Texte', () => {
  const alerts = parseWebhook({ alerts: [{ status: 'firing', annotations: { description: 'x'.repeat(10000) } }] });
  assert.equal(alerts[0].description.length, 2000);
});

test('AlertStore behält nur die letzten 200 Alerts, neueste zuerst', () => {
  const store = new AlertStore();
  for (let i = 1; i <= 250; i += 1) {
    store.add(parseWebhook({ alerts: [{ status: 'firing', labels: { alertname: `A${i}` } }] }));
  }
  assert.equal(store.size, 200);
  assert.equal(store.totalReceived, 250);
  const list = store.list();
  assert.equal(list[0].alertname, 'A250');
  assert.equal(list[199].alertname, 'A51');
});

test('AlertStore kürzt auch, wenn ein einzelner Webhook mehr Alerts bringt als Platz ist', () => {
  const store = new AlertStore(5);
  const alerts = Array.from({ length: 8 }, (_, i) => ({ status: 'firing', labels: { alertname: `B${i}` } }));
  store.add(parseWebhook({ alerts }));
  assert.equal(store.size, 5);
  assert.equal(store.list()[0].alertname, 'B7');
});

test('countFiring zählt nach firing und resolved nur noch offene Alerts', () => {
  const store = new AlertStore();
  store.add(parseWebhook(firing));
  assert.equal(store.countFiring(), 2);
  store.add(parseWebhook(resolved));
  assert.equal(store.countFiring(), 1);
});
