'use strict';

// Speicher für die zuletzt eingegangenen Alerts.
// Alles liegt nur im Arbeitsspeicher. Nach einem Neustart des Pods ist die
// Liste leer, der Alertmanager schickt offene Alerts aber regelmäßig erneut.

const MAX_ALERTS = 200;
const MAX_TEXT = 2000;
const MAX_LABEL_KEY = 100;
const MAX_LABEL_VALUE = 500;
const MAX_LABELS = 40;
const MAX_ALERTS_PER_REQUEST = 500;

class PayloadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PayloadError';
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Wandelt einen beliebigen Wert in einen begrenzten Text um.
function text(value, max = MAX_TEXT) {
  if (value === undefined || value === null) {
    return '';
  }
  const s = typeof value === 'string' ? value : String(value);
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

// Übernimmt nur Zeichenketten aus einer Label- oder Annotation-Map und
// begrenzt Anzahl und Länge, damit ein einzelner Request den Speicher
// nicht füllen kann.
function cleanMap(value, maxValue = MAX_LABEL_VALUE) {
  const result = {};
  if (!isPlainObject(value)) {
    return result;
  }
  let count = 0;
  for (const key of Object.keys(value)) {
    if (count >= MAX_LABELS) {
      break;
    }
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    result[text(key, MAX_LABEL_KEY)] = text(value[key], maxValue);
    count += 1;
  }
  return result;
}

// Gibt einen ISO-Zeitstempel zurück oder null, wenn der Wert kein Datum ist.
// Der Alertmanager schickt bei offenen Alerts als Ende das Jahr 0001.
function isoOrNull(value) {
  if (typeof value !== 'string' || value === '') {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.getUTCFullYear() < 1971) {
    return null;
  }
  return date.toISOString();
}

function normalizeStatus(value, fallback) {
  if (value === 'firing' || value === 'resolved') {
    return value;
  }
  if (fallback === 'firing' || fallback === 'resolved') {
    return fallback;
  }
  return 'unknown';
}

// Prüft das Webhook-JSON des Alertmanagers (Format Version 4) und liefert
// die enthaltenen Alerts in der internen, flachen Form zurück.
function parseWebhook(payload, now = new Date()) {
  if (!isPlainObject(payload)) {
    throw new PayloadError('Erwartet wird ein JSON-Objekt im Webhook-Format des Alertmanagers.');
  }
  if (!Array.isArray(payload.alerts)) {
    throw new PayloadError('Das Feld "alerts" fehlt oder ist keine Liste.');
  }
  if (payload.alerts.length > MAX_ALERTS_PER_REQUEST) {
    throw new PayloadError('Zu viele Alerts in einer Nachricht.');
  }
  const receivedAt = now.toISOString();
  const receiver = text(payload.receiver, 200);
  const groupKey = text(payload.groupKey, 500);
  const alerts = [];
  for (const raw of payload.alerts) {
    if (!isPlainObject(raw)) {
      throw new PayloadError('Ein Eintrag in "alerts" ist kein Objekt.');
    }
    const labels = cleanMap(raw.labels);
    const annotations = cleanMap(raw.annotations, MAX_TEXT);
    alerts.push({
      receivedAt,
      status: normalizeStatus(raw.status, payload.status),
      alertname: labels.alertname || '(ohne Namen)',
      severity: labels.severity || '',
      summary: annotations.summary || '',
      description: annotations.description || '',
      startsAt: isoOrNull(raw.startsAt),
      endsAt: isoOrNull(raw.endsAt),
      fingerprint: text(raw.fingerprint, 100),
      generatorURL: text(raw.generatorURL, 1000),
      receiver,
      groupKey,
      labels,
      annotations
    });
  }
  return alerts;
}

class AlertStore {
  constructor(limit = MAX_ALERTS) {
    this.limit = limit;
    this.items = [];
    this.totalReceived = 0;
    this.nextId = 1;
  }

  // Hängt Alerts an und wirft die ältesten weg, sobald die Grenze erreicht ist.
  add(alerts) {
    for (const alert of alerts) {
      this.items.push({ id: this.nextId, ...alert });
      this.nextId += 1;
      this.totalReceived += 1;
    }
    if (this.items.length > this.limit) {
      this.items.splice(0, this.items.length - this.limit);
    }
    return alerts.length;
  }

  // Neueste Einträge zuerst.
  list() {
    return this.items.slice().reverse();
  }

  get size() {
    return this.items.length;
  }

  // Zählt, welche Alerts nach dem letzten bekannten Stand noch offen sind.
  // Schlüssel ist der Fingerprint, ersatzweise der Name.
  countFiring() {
    const last = new Map();
    for (const item of this.items) {
      last.set(item.fingerprint || item.alertname, item.status);
    }
    let firing = 0;
    for (const status of last.values()) {
      if (status === 'firing') {
        firing += 1;
      }
    }
    return firing;
  }
}

module.exports = { AlertStore, parseWebhook, PayloadError, MAX_ALERTS };
