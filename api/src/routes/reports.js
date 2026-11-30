'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { asyncHandler } = require('../middleware/errors');
const { AbortedError } = require('../semaphore');
const { renderReport } = require('../render');

const AGGREGATE_COLUMNS = 'ressort, count(*)::int AS articles, max(published_at) AS latest';

/** Artikel je Ressort der letzten sieben Tage. Gibt es keine, zählt das ganze Archiv. */
async function aggregateWeek(db) {
  const week = await db.query(
    `SELECT ${AGGREGATE_COLUMNS} FROM articles
      WHERE published_at >= now() - interval '7 days'
      GROUP BY ressort ORDER BY ressort`,
  );
  if (week.rows.length > 0) return week.rows;
  const all = await db.query(`SELECT ${AGGREGATE_COLUMNS} FROM articles GROUP BY ressort ORDER BY ressort`);
  return all.rows;
}

/**
 * Langlaufender Endpunkt „Wochenrückblick“.
 *
 * Ablauf: Schlüssel prüfen, Zahlen aus der Datenbank holen, auf einen
 * Render-Platz warten, rendern (Rechenarbeit plus Wartezeit), antworten.
 * Die Datenbankverbindung ist während des Renderns längst wieder im Pool.
 */
function reportRoutes({ config, db, semaphore, requireKey }) {
  const router = express.Router();

  router.post('/api/reports/weekly', requireKey, asyncHandler(async (req, res) => {
    // Gibt der Client auf, soll seine Anfrage weder die Warteschlange noch einen Platz blockieren.
    const abort = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) abort.abort();
    });

    const ressorts = await aggregateWeek(db);

    const queuedAt = performance.now();
    let release;
    try {
      release = await semaphore.acquire(abort.signal);
    } catch (err) {
      if (err instanceof AbortedError) return;
      throw err;
    }
    const waitedMs = performance.now() - queuedAt;

    let rendered;
    try {
      rendered = await renderReport({
        durationMs: config.reportDurationMs,
        cpuMs: config.reportCpuMs,
        signal: abort.signal,
      });
    } catch (err) {
      if (err instanceof AbortedError) return;
      throw err;
    } finally {
      release();
    }

    res.json({
      reportId: crypto.randomUUID(),
      generatedAt: new Date().toISOString(),
      ressorts,
      waitedMs: Math.round(waitedMs),
      renderMs: Math.round(rendered.renderMs),
      pod: config.pod,
    });
  }));

  return router;
}

module.exports = { reportRoutes, aggregateWeek };
