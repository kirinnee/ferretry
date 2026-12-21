import type { FerretId } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';

// ─── sitrep ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** One line of a ferret's sitrep from a plugin (`sitrep.lines`). Blockers come from the Asks port, not from here. */
export interface SitrepLine {
  /** `card` is the former name of `task`: a source may still say it, and both are read. */
  readonly kind: 'doing' | 'task' | 'card' | 'turn' | 'note';
  readonly text: string;
  /** A reference the app renders (`&F12`, `!A3`). */
  readonly ref?: string;
  readonly at?: Instant;
  /** A `task` line only: the name of the lane the task sits in. */
  readonly lane?: string;
  /** A `task` line only: the task's PR as its board last read it (the open one when there are several, else the newest). */
  readonly pr?: SitrepPr;
}

/** A pull request as a sitrep line shows it (a `task` line's `pr`): GitHub's state and checks as the board cached them. */
export interface SitrepPr {
  readonly number: number;
  readonly url: string;
  readonly state: 'unknown' | 'open' | 'closed' | 'merged';
  readonly draft: boolean;
  readonly checks: 'none' | 'pending' | 'passing' | 'failing';
  /** When GitHub says the PR was opened; absent when the board's cache does not hold it (a link cached before it was kept). */
  readonly openedAt?: Instant;
  /** When GitHub says the PR merged; present exactly on a merged PR the board cached. */
  readonly mergedAt?: Instant;
}

export interface SitrepLineSource {
  lines(ferret: FerretId): Promise<readonly SitrepLine[]>;
}
