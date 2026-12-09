import type { Duration } from '@ferretry/std';

/**
 * The Pacer (CORE-2): background jobs ask it before each slice, so a job holds at most its share of the daemon's main
 * thread. TYPES ONLY: no kernel implements it yet.
 */

/** The share of the main thread one background job may take, 0 < share ≤ 1 (the plan's default is 0.2). */
export type PacerShare = number;

/** What a job tells the Pacer when it asks. */
export interface PacerRequest {
  /** The job's id, as the slice log names it. */
  readonly job: string;
  /** What the job expects the next slice to take (a guess; the Pacer measures the real one). */
  readonly expected?: Duration;
}

/** The answer: run now, or wait this long and ask again. */
export type PacerGrant = { readonly run: true } | { readonly run: false; readonly wait: Duration };

/** One slice that ran, as the slice log records it. `route` is set for a route handler's sync prologue. */
export interface SliceRecord {
  readonly job?: string;
  readonly route?: string;
  readonly took: Duration;
  /** A slice no job or route owns is logged `unattributed`. */
  readonly attribution: 'job' | 'route' | 'unattributed';
}

export interface Pacer {
  /** Ask before a slice. A job that ignores `wait` is a bug the slice log shows. */
  ask(request: PacerRequest): PacerGrant;
  /** Tell the Pacer a slice ended and how long it took. */
  done(record: SliceRecord): void;
}
