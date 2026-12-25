import type { BackgroundReport } from '../../../contract/index.ts';

/**
 * WHAT A HARNESS'S OWN END-OF-TURN REPORT SAID ABOUT THE BACKGROUND, while it is still true. The word belongs to ONE end of a
 * turn: a turn that began after it (a prompt submitted, the registry `working`) makes it old, and an old word is no word. The
 * harness itself answers whether anything runs (`Harness.backgroundWork`: one function per harness, absent = unknown); this is
 * only what the daemon hands it of what it has seen.
 */
export interface LastTurnWord {
  /** When the last turn end was reported (milliseconds). */
  readonly endedAtMs: number;
  /** What that report said about work inside the harness; absent when it said nothing (the lists were not in it). */
  readonly background?: BackgroundReport;
  /** When the latest sign of a later turn was seen; absent when none was. */
  readonly beganAtMs?: number;
}

/** The word of the last turn end if it still stands, else `undefined`. */
export const freshReport = (word: LastTurnWord | undefined): BackgroundReport | undefined =>
  word === undefined || (word.beganAtMs !== undefined && word.beganAtMs > word.endedAtMs) ? undefined : word.background;
