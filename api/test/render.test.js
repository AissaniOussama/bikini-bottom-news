'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { burnCpu, renderReport } = require('../src/render');
const { AbortedError } = require('../src/semaphore');

test('burnCpu rechnet in kurzen Scheiben und gibt die Event-Loop frei', async () => {
  let loopTurns = 0;
  let running = true;
  const spin = () => { loopTurns += 1; if (running) setImmediate(spin); };
  setImmediate(spin);

  const result = await burnCpu(60);
  running = false;

  assert.ok(result.cpuMs >= 60, `verbrauchte Rechenzeit ${result.cpuMs}`);
  assert.ok(result.slices >= 6, `Scheiben ${result.slices}`);
  // Großzügige Grenze, damit der Test auf einem ausgelasteten Rechner nicht wackelt.
  assert.ok(result.longestSliceMs < 25, `längste Scheibe ${result.longestSliceMs} ms`);
  assert.ok(loopTurns >= result.slices, 'zwischen den Scheiben lief die Event-Loop');
});

test('renderReport hält die Gesamtlaufzeit ein', async () => {
  const start = performance.now();
  const result = await renderReport({ durationMs: 120, cpuMs: 20 });
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 115 && elapsed < 400, `Laufzeit ${elapsed} ms`);
  assert.ok(result.cpuMs >= 20 && result.cpuMs < 60, `Rechenzeit ${result.cpuMs} ms`);
});

test('renderReport lässt sich abbrechen', async () => {
  const controller = new AbortController();
  const pending = renderReport({ durationMs: 5000, cpuMs: 5, signal: controller.signal });
  setTimeout(() => controller.abort(), 30);
  const start = performance.now();
  await assert.rejects(pending, AbortedError);
  assert.ok(performance.now() - start < 1000);
});
