import { afterEach, beforeEach } from 'bun:test';

/** The longest real wait a unit row may spend (`scripts/test/unit-real-guard.ts`). */
const LONGEST_REAL_MS = 50;

/**
 * For a file whose rows fill a kept field: a wait longer than a row may spend never ends by itself. The words of a kept field are
 * written 400 ms after the last key (`hooks/use-kept.ts`); on a loaded server a row lasts longer than that, and the guard then
 * refuses the row for a wait it never asked for. Nothing a row expects can hang on such a wait, for the same guard would refuse it.
 * What a row wants written it writes itself (`flushKept`). Call it once at the top of a file, right after `ensureDom()`.
 */
export const parkLongWaits = (): void => {
  let real = globalThis.setTimeout;
  beforeEach(() => {
    real = globalThis.setTimeout;
    const before = real;
    // A parked wait is still a handle that can be cleared.
    globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) =>
      Number(ms) > LONGEST_REAL_MS
        ? before(() => undefined, 0)
        : before(run, ms, ...(rest as []))) as unknown as typeof setTimeout;
  });
  afterEach(() => {
    globalThis.setTimeout = real;
  });
};
