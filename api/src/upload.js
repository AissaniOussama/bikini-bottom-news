'use strict';

const crypto = require('node:crypto');

/** Der Client hat die Verbindung beendet, bevor der Body vollständig da war. */
class ClientAbortedError extends Error {
  constructor() {
    super('Client hat die Übertragung abgebrochen');
    this.name = 'ClientAbortedError';
  }
}

/**
 * Liest einen Request-Body als Datenstrom.
 *
 * Jeder Block wird sofort gehasht und gezählt und danach verworfen. Im Speicher
 * liegt also nie mehr als ein Block des Netzwerkpuffers, egal wie groß die
 * Datei ist. Wird das Limit überschritten, endet das Hashen. Der Rest wird nur
 * noch verworfen, damit der Client eine saubere Antwort bekommt statt eines
 * Verbindungsabbruchs. Ab `hardCapBytes` wird auch das Verwerfen beendet.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {object} options
 * @param {number} options.maxBytes zulässige Größe
 * @param {number} [options.hardCapBytes] ab hier wird nicht weiter gelesen
 * @param {boolean} [options.hash] false verwirft den Body nur
 * @param {(bytes: number) => void} [options.onChunk] Rückruf je Block, für Metriken
 * @returns {Promise<{size: number, sha256: string|null, tooLarge: boolean, complete: boolean}>}
 */
function readBodyStream(req, { maxBytes, hardCapBytes = maxBytes * 2, hash = true, onChunk = () => {} }) {
  return new Promise((resolve, reject) => {
    const hasher = hash ? crypto.createHash('sha256') : null;
    let size = 0;
    let tooLarge = false;
    let settled = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
    };
    const finish = (complete) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        size,
        sha256: hasher && !tooLarge ? hasher.digest('hex') : null,
        tooLarge,
        complete,
      });
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    function onData(chunk) {
      size += chunk.length;
      onChunk(chunk.length);
      if (!tooLarge && size > maxBytes) tooLarge = true;
      if (!tooLarge && hasher) hasher.update(chunk);
      if (size > hardCapBytes) {
        req.pause();
        finish(false);
      }
    }
    function onEnd() {
      finish(true);
    }
    function onError() {
      fail(new ClientAbortedError());
    }
    function onClose() {
      if (!req.complete) fail(new ClientAbortedError());
    }

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('close', onClose);
  });
}

module.exports = { readBodyStream, ClientAbortedError };
