/**
 * Hand-run timers for a CLI unit that waits on a product timer (a retry pause, a read deadline): `holdTimers()` takes over
 * `setTimeout`/`clearTimeout`, `runUntilSettled(work)` moves the clock until `work` settles (with a real turn of the event
 * loop, `setImmediate`, between steps so what a timer releases settles), and `release()` gives the real ones back.
 * Nothing really waits.
 */

interface Pending {
  readonly id: number;
  readonly at: number;
  readonly run: () => void;
}

export interface HandTimers {
  /** Moves the clock by `ms`, running every timer that falls due on the way, in order. */
  readonly advance: (ms: number) => void;
  /** Moves the clock `stepMs` at a time until `work` settles, and returns what it returned (or throws what it threw). */
  readonly runUntilSettled: <T>(work: Promise<T>, stepMs?: number) => Promise<T>;
  /** How far the clock has moved. */
  readonly elapsed: () => number;
  readonly release: () => void;
}

export function holdTimers(): HandTimers {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  let now = 0;
  let next = 1;
  let pending: Pending[] = [];
  globalThis.setTimeout = ((run: () => void, ms = 0) => {
    const id = next++;
    pending.push({ id, at: now + Number(ms), run });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    pending = pending.filter(timer => timer.id !== id);
  }) as unknown as typeof clearTimeout;
  const advance = (ms: number): void => {
    const until = now + ms;
    for (;;) {
      const due = pending.filter(timer => timer.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (due === undefined) break;
      pending = pending.filter(timer => timer !== due);
      now = due.at;
      due.run();
    }
    now = until;
  };
  return {
    advance,
    elapsed: () => now,
    runUntilSettled: async (work, stepMs = 100) => {
      let settled = false;
      const watched = work.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      for (let turns = 0; !settled; turns += 1) {
        if (turns > 100_000) throw new Error('the work never settled on the hand-run clock');
        advance(stepMs);
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      await watched;
      return work;
    },
    release: () => {
      pending = [];
      globalThis.setTimeout = real.setTimeout;
      globalThis.clearTimeout = real.clearTimeout;
    },
  };
}
