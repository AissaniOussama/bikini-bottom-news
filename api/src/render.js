'use strict';

const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { AbortedError } = require('./semaphore');

// Zeitbudget einer Rechenscheibe. Es liegt bewusst unter der Obergrenze von
// 10 ms, damit auch mit Messungenauigkeit keine Scheibe länger dauert.
const DEFAULT_SLICE_MS = 5;
const MAX_SLICE_MS = 10;
// So viele Hash-Runden laufen zwischen zwei Blicken auf die Uhr.
const ROUNDS_PER_CHECK = 32;

// Alle laufenden Berichte eines Pods teilen sich diese Kette. Jede Scheibe
// wartet auf die Scheibe davor und danach auf einen vollen Umlauf der
// Event-Loop. So läuft je Umlauf höchstens eine Scheibe, auch wenn mehrere
// Render-Plätze gleichzeitig rechnen. Ohne die Kette würden die Scheiben aller
// Plätze direkt hintereinander laufen und die Event-Loop entsprechend länger halten.
let lastTurn = Promise.resolve();

function yieldToEventLoop() {
  const turn = lastTurn.then(() => new Promise((resolve) => setImmediate(resolve)));
  lastTurn = turn;
  return turn;
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  // Ein bereits abgebrochenes Signal löst kein Ereignis mehr aus.
  if (signal?.aborted) return Promise.reject(new AbortedError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Verbraucht gezielt Rechenzeit, ohne die Event-Loop zu blockieren.
 *
 * Die Arbeit (SHA-256 in einer Kette) läuft in kurzen Scheiben. Nach jeder
 * Scheibe kommt per setImmediate die Event-Loop an die Reihe, damit Health
 * Checks, Metriken und andere Anfragen weiter sofort beantwortet werden.
 */
async function burnCpu(cpuMs, { sliceMs = DEFAULT_SLICE_MS, signal } = {}) {
  const budget = Math.min(Math.max(sliceMs, 0.5), MAX_SLICE_MS);
  let digest = crypto.randomBytes(32);
  let usedMs = 0;
  let slices = 0;
  let longestSliceMs = 0;

  while (usedMs < cpuMs) {
    if (signal?.aborted) throw new AbortedError();
    const sliceBudget = Math.min(budget, cpuMs - usedMs);
    const start = performance.now();
    let elapsed = 0;
    do {
      for (let i = 0; i < ROUNDS_PER_CHECK; i += 1) {
        digest = crypto.createHash('sha256').update(digest).digest();
      }
      elapsed = performance.now() - start;
    } while (elapsed < sliceBudget);
    usedMs += elapsed;
    slices += 1;
    if (elapsed > longestSliceMs) longestSliceMs = elapsed;
    await yieldToEventLoop();
  }

  return { cpuMs: usedMs, slices, longestSliceMs };
}

/**
 * Simuliert das Rendern eines Berichts: zuerst echte Rechenarbeit, danach
 * Warten per Timer, bis die Gesamtlaufzeit erreicht ist.
 */
async function renderReport({ durationMs, cpuMs, sliceMs, signal }) {
  const start = performance.now();
  const cpu = await burnCpu(Math.min(cpuMs, durationMs), { sliceMs, signal });
  await sleep(durationMs - (performance.now() - start), signal);
  return { ...cpu, renderMs: performance.now() - start };
}

module.exports = { burnCpu, renderReport, sleep, DEFAULT_SLICE_MS, MAX_SLICE_MS };
