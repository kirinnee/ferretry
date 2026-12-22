import {
  CRASH_BUDGET,
  type CrashBudgetState,
  type ProcessExit,
  type ProcessState,
} from '../../../contract/bus/index.ts';
import { CrashBudget } from '../../../bus/index.ts';

/** Why one run of a hosted process ended, as the supervisor saw it. */
export type RunEnd =
  /** The host asked: an owner stop or a drain. Never counted. */
  | { readonly cause: 'asked' }
  /** The process exited, or the bus closed, and nobody asked. */
  | { readonly cause: 'exit'; readonly code: number | string }
  /** The beats stopped (or the hello never came). */
  | { readonly cause: 'missed-beats' }
  /** The process said it is broken (`unwell`). */
  | { readonly cause: 'unwell' }
  /** The host closed the bus because the process stopped reading (`overflow`). */
  | { readonly cause: 'overflow' }
  /** The host refused the hello. */
  | { readonly cause: 'refused' }
  /** The host independently refused the executable before it was spawned. */
  | { readonly cause: 'build-refused'; readonly sentence: string }
  /** The process broke the wire (`malformed`, `too-large`). */
  | { readonly cause: 'broke-the-wire' };

/** The host's own sentence for an end (docs/process-bus.md rule 5: never the process's output). */
export function exitSentence(end: RunEnd): string {
  switch (end.cause) {
    case 'asked':
      return 'The process was stopped on request.';
    case 'exit':
      // The child's own code for "not started" (`CHILD_EXIT.notStarted`): the program refused, it did not crash.
      if (end.code === 64)
        return 'The process refused to start (64): it could not open what it needs, such as its own saved state.';
      return `The process exited (${end.code}) without being asked to.`;
    case 'missed-beats':
      return 'The process stopped answering and was ended.';
    case 'unwell':
      return 'The process said it was broken and asked to be restarted.';
    case 'overflow':
      return 'The process stopped reading what the host sent it and was ended.';
    case 'build-refused':
      return end.sentence;
    case 'refused':
      return 'The process was refused at its hello and ended.';
    case 'broke-the-wire':
      return 'The process sent a message the bus could not accept and was ended.';
  }
}

/**
 * Whether an end counts against the crash budget: EVERY end the host did not ask for does. `overflow` counts on purpose
 * (docs/process-bus.md "Crashes"): on the host's side it means the process stopped reading, so a restart would meet the
 * same wall, and an uncounted `overflow` would restart for ever without reaching the park. A refused hello counts for
 * the same reason (a build the daemon will always refuse).
 */
export const counts = (end: RunEnd): boolean => end.cause !== 'asked';

/** How long to wait before the next start: 1 s, then doubling, never past 30 s. Waiting for the old process to exit comes first. */
const BACKOFF = { firstMs: 1_000, maxMs: 30_000 } as const;

/** How long a parked process rests before the host tries it again by itself, with a clean slate: slow, and never for good. */
export const PARKED_RETRY_MS = 5 * 60_000;

export const backoffMs = (crashes: number): number =>
  Math.min(BACKOFF.maxMs, BACKOFF.firstMs * 2 ** Math.max(0, crashes - 1));

/** What the host knows of one process's budget and its last exit. */
export class HostedBudget {
  private readonly crashes: CrashBudget;
  private last: ProcessExit | undefined;

  constructor(nowMs: () => number, budget: { readonly crashes: number; readonly windowMs: number } = CRASH_BUDGET) {
    this.crashes = new CrashBudget(nowMs, budget);
  }

  /** Records an end; the state to move to is `parked` once the budget is spent, `restarting` otherwise (never for `asked`). */
  record(end: RunEnd): { readonly next: ProcessState; readonly exit: ProcessExit } {
    const counted = counts(end);
    const exit: ProcessExit = {
      code: end.cause === 'exit' ? end.code : end.cause,
      counted,
      sentence: exitSentence(end),
    };
    this.last = exit;
    if (!counted) return { next: 'stopped', exit };
    this.crashes.record();
    return { next: this.crashes.parked ? 'parked' : 'restarting', exit };
  }

  get state(): CrashBudgetState {
    return this.crashes.state();
  }

  get lastExit(): ProcessExit | undefined {
    return this.last;
  }

  get parked(): boolean {
    return this.crashes.parked;
  }

  /** The owner started it again: the slate is clean. */
  reset(): void {
    this.crashes.reset();
  }
}
