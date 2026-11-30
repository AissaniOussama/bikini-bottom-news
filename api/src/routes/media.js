'use strict';

const express = require('express');
const { performance } = require('node:perf_hooks');
const { asyncHandler } = require('../middleware/errors');
const { readBodyStream, ClientAbortedError } = require('../upload');
const { sanitizeFileName } = require('../validation');
const { Semaphore, AbortedError } = require('../semaphore');

const RETRY_AFTER_SECONDS = 2;

/**
 * Schickt eine Fehlerantwort, nachdem der Body gelesen oder verworfen wurde.
 * Konnte der Body nicht vollständig gelesen werden, wird die Verbindung danach
 * geschlossen, weil auf ihr noch Reste des Uploads unterwegs sind.
 */
function rejectUpload(req, res, bodyComplete, status, body, headers = {}) {
  res.set(headers);
  if (!bodyComplete) {
    res.set('Connection', 'close');
    res.once('finish', () => req.destroy());
  }
  res.status(status).json(body);
}

function mediaRoutes({ config, db, metrics }) {
  const router = express.Router();
  let uploadsInProgress = 0;
  // Überlastschutz: Mehr als so viele Uploads liest ein Pod nicht gleichzeitig.
  // Weitere warten, ohne dass ihr Body gelesen wird (TCP-Rückstau zum Sender).
  // Der Wert ist bewusst großzügig. Ein Versuch mit 16 Plätzen ist gescheitert:
  // Der Rückstau füllte die Puffer der WAF bis zum Speicherlimit, und wartende
  // Anfragen überschritten das Lesezeitlimit von Traefik (60 s).
  const uploadSlots = new Semaphore(config.uploadSlots, ({ queued }) => {
    metrics.uploadQueueLength.set(queued);
  });

  // Bewusst ohne Body-Parser: Der Body wird als Datenstrom gelesen und nie gesammelt.
  router.post('/api/media', asyncHandler(async (req, res) => {
    const start = performance.now();
    const name = sanitizeFileName(req.query.name);
    const contentType = String(req.get('Content-Type') || 'application/octet-stream').slice(0, 255);
    const maxBytes = config.maxUploadBytes;

    try {
      // Optionale Obergrenze je Pod. Der Body wird trotzdem angenommen und
      // verworfen (ohne Hash), damit der Client die 429 zuverlässig erhält.
      if (config.maxParallelUploads > 0 && uploadsInProgress >= config.maxParallelUploads) {
        const drained = await readBodyStream(req, { maxBytes, hash: false });
        rejectUpload(req, res, drained.complete, 429, {
          error: 'too_many_uploads',
          message: 'Gerade laufen zu viele Uploads. Bitte gleich noch einmal versuchen.',
        }, { 'Retry-After': String(RETRY_AFTER_SECONDS) });
        return;
      }

      uploadsInProgress += 1;
      metrics.uploadsInProgress.inc();
      let upload;
      let release = () => {};
      // Bricht der Client ab, während er noch auf einen Platz wartet, verlässt
      // seine Anfrage die Warteschlange wieder.
      // Das Ereignis kommt von der Antwort: Solange der Body nicht gelesen
      // wird, meldet die Anfrage selbst einen Abbruch nicht zuverlässig.
      const waiting = new AbortController();
      const onClose = () => { if (!res.writableFinished) waiting.abort(); };
      res.once('close', onClose);
      try {
        release = await uploadSlots.acquire(waiting.signal);
        res.off('close', onClose);
        upload = await readBodyStream(req, {
          maxBytes,
          onChunk: (bytes) => metrics.uploadBytes.inc(bytes),
        });
      } catch (err) {
        if (err instanceof AbortedError) throw new ClientAbortedError();
        throw err;
      } finally {
        res.off('close', onClose);
        release();
        uploadsInProgress -= 1;
        metrics.uploadsInProgress.dec();
      }

      if (upload.tooLarge) {
        rejectUpload(req, res, upload.complete, 413, {
          error: 'payload_too_large',
          message: `Die Datei ist zu groß. Erlaubt sind höchstens ${maxBytes} Bytes.`,
        });
        return;
      }
      if (upload.size === 0) {
        res.status(400).json({ error: 'empty_upload', message: 'Der Upload enthält keine Daten.' });
        return;
      }

      const result = await db.query(
        'INSERT INTO media (name, content_type, size_bytes, sha256) VALUES ($1, $2, $3, $4) RETURNING id',
        [name, contentType, upload.size, upload.sha256],
      );
      res.status(201).json({
        id: Number(result.rows[0].id),
        name,
        size: upload.size,
        sha256: upload.sha256,
        durationMs: Math.round(performance.now() - start),
        pod: config.pod,
      });
    } catch (err) {
      // Bei einem Abbruch durch den Client gibt es niemanden mehr, dem man antworten könnte.
      if (err instanceof ClientAbortedError) return;
      throw err;
    }
  }));

  return router;
}

module.exports = { mediaRoutes };
