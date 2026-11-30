'use strict';

/** Wird geworfen, wenn eine wartende oder laufende Arbeit abgebrochen wurde. */
class AbortedError extends Error {
  constructor(message = 'Vorgang abgebrochen') {
    super(message);
    this.name = 'AbortedError';
  }
}

/**
 * Zählende Semaphore mit FIFO-Warteschlange.
 *
 * Sie begrenzt, wie viele Wochenrückblicke ein Pod gleichzeitig rendert. Wer
 * keinen Platz bekommt, wartet in der Reihenfolge des Eintreffens. Bricht ein
 * Client die Verbindung ab, verlässt seine Anfrage die Warteschlange wieder.
 */
class Semaphore {
  /**
   * @param {number} slots Anzahl der Plätze
   * @param {(state: {inUse: number, queued: number}) => void} [onChange] Rückruf für Metriken
   */
  constructor(slots, onChange = () => {}) {
    if (!Number.isInteger(slots) || slots < 1) {
      throw new RangeError('Die Semaphore braucht mindestens einen Platz.');
    }
    this.slots = slots;
    this.onChange = onChange;
    this.active = 0;
    this.waiting = [];
    this.notify();
  }

  get inUse() {
    return this.active;
  }

  get queued() {
    return this.waiting.length;
  }

  notify() {
    this.onChange({ inUse: this.active, queued: this.waiting.length });
  }

  /**
   * Belegt einen Platz. Das Ergebnis ist eine Funktion, die den Platz wieder
   * freigibt. Mehrfaches Freigeben ist harmlos.
   *
   * @param {AbortSignal} [signal] bricht das Warten ab
   * @returns {Promise<() => void>}
   */
  acquire(signal) {
    if (signal?.aborted) return Promise.reject(new AbortedError());

    if (this.active < this.slots) {
      this.active += 1;
      this.notify();
      return Promise.resolve(this.createRelease());
    }

    return new Promise((resolve, reject) => {
      const waiter = { resolve, onAbort: null };
      if (signal) {
        waiter.onAbort = () => {
          const index = this.waiting.indexOf(waiter);
          if (index === -1) return;
          this.waiting.splice(index, 1);
          this.notify();
          reject(new AbortedError());
        };
        waiter.signal = signal;
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.waiting.push(waiter);
      this.notify();
    });
  }

  createRelease() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  release() {
    const next = this.waiting.shift();
    if (next) {
      // Der Platz geht direkt an die älteste wartende Anfrage, die Zahl der
      // belegten Plätze bleibt dabei gleich.
      if (next.onAbort) next.signal.removeEventListener('abort', next.onAbort);
      next.resolve(this.createRelease());
    } else {
      this.active -= 1;
    }
    this.notify();
  }
}

module.exports = { Semaphore, AbortedError };
