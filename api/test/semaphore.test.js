'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Semaphore, AbortedError } = require('../src/semaphore');

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('vergibt höchstens so viele Plätze wie konfiguriert', async () => {
  const semaphore = new Semaphore(2);
  const first = await semaphore.acquire();
  await semaphore.acquire();
  let thirdGranted = false;
  const third = semaphore.acquire().then((release) => { thirdGranted = true; return release; });
  await tick();
  assert.equal(thirdGranted, false);
  assert.equal(semaphore.inUse, 2);
  assert.equal(semaphore.queued, 1);

  first();
  await third;
  assert.equal(thirdGranted, true);
  assert.equal(semaphore.inUse, 2);
  assert.equal(semaphore.queued, 0);
});

test('bedient Wartende in der Reihenfolge des Eintreffens', async () => {
  const semaphore = new Semaphore(1);
  const release = await semaphore.acquire();
  const order = [];
  const waiters = [1, 2, 3, 4].map((n) => semaphore.acquire().then((free) => { order.push(n); free(); }));
  release();
  await Promise.all(waiters);
  assert.deepEqual(order, [1, 2, 3, 4]);
  assert.equal(semaphore.inUse, 0);
});

test('mehrfaches Freigeben gibt keinen zweiten Platz frei', async () => {
  const semaphore = new Semaphore(1);
  const release = await semaphore.acquire();
  release();
  release();
  assert.equal(semaphore.inUse, 0);
  await semaphore.acquire();
  assert.equal(semaphore.inUse, 1);
});

test('abgebrochene Wartende verlassen die Warteschlange', async () => {
  const semaphore = new Semaphore(1);
  const release = await semaphore.acquire();
  const controller = new AbortController();
  const aborted = semaphore.acquire(controller.signal);
  const patient = semaphore.acquire();
  assert.equal(semaphore.queued, 2);

  controller.abort();
  await assert.rejects(aborted, AbortedError);
  assert.equal(semaphore.queued, 1);

  release();
  const releasePatient = await patient;
  assert.equal(semaphore.inUse, 1);
  releasePatient();
  assert.equal(semaphore.inUse, 0);
});

test('ein bereits abgebrochenes Signal belegt keinen Platz', async () => {
  const semaphore = new Semaphore(1);
  await assert.rejects(semaphore.acquire(AbortSignal.abort()), AbortedError);
  assert.equal(semaphore.inUse, 0);
});

test('meldet jede Änderung an den Rückruf für die Metriken', async () => {
  const states = [];
  const semaphore = new Semaphore(1, (state) => states.push(state));
  const release = await semaphore.acquire();
  const second = semaphore.acquire();
  release();
  (await second)();
  assert.deepEqual(states, [
    { inUse: 0, queued: 0 },
    { inUse: 1, queued: 0 },
    { inUse: 1, queued: 1 },
    { inUse: 1, queued: 0 },
    { inUse: 0, queued: 0 },
  ]);
});

test('lehnt eine Semaphore ohne Plätze ab', () => {
  assert.throws(() => new Semaphore(0), RangeError);
});
