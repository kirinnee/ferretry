/**
 * HOW LONG ONE MACHINE MAY KEEP EVERYONE WAITING.
 *
 * A machine that never answers is the one failure a per-machine fan-out cannot see by itself: a rejected
 * read settles and is reported, but a read that hangs — a sleeping daemon behind a relay edge that still
 * answers keepalives, a request parked behind another machine's unlock — never settles at all. Anything
 * that waits for every machine (a merged answer, a loop over machines, a "loading" that clears when the
 * last read lands) then waits for that one forever, and the healthy machines wait with it.
 *
 * So every multi-machine read bounds each machine on its own: past the deadline that machine's read is
 * a failure like any other — "did not answer within 20s" — and the rest carry on. A caller that hands
 * `withDeadline` the `AbortController` its request was made with has that request ABORTED when the deadline fires,
 * so a read the person has been told failed stops costing the link (a board of megabytes that was still arriving
 * would otherwise land anyway, and be asked for again by the retry). A caller that passes none keeps the old
 * behaviour: the read is not cancelled (its owner may still use a late answer); only the waiting stops.
 */

import { currentLinkBudget } from './link-class.ts';

/** The timer, injected so no suite waits on a real clock. Returns how to cancel the run. */
export type DeadlineSchedule = (run: () => void, delayMs: number) => () => void;

export const realSchedule: DeadlineSchedule = (run, delayMs) => {
  const handle = setTimeout(run, delayMs);
  return () => clearTimeout(handle);
};

/** The bound for a caller that fixes its own (no link class): long enough for a cold relay dial, short enough that nobody waits on a corpse. */
export const MACHINE_READ_DEADLINE_MS = 20_000;

/** The reason a read gave up waiting. Its message is the plain one a status line can show. */
export class MachineDeadlineError extends Error {
  readonly deadlineMs: number;
  constructor(deadlineMs: number, sentence = `did not answer within ${Math.round(deadlineMs / 1000)}s`) {
    super(sentence);
    this.name = 'MachineDeadlineError';
    this.deadlineMs = deadlineMs;
  }
}

/**
 * `read`, or a {@link MachineDeadlineError} once `deadlineMs` has passed — whichever comes first. A late
 * settlement of `read` is swallowed here so it is never an unhandled rejection.
 *
 * `request`, when given, is aborted with the {@link MachineDeadlineError} the moment the deadline fires (never after
 * the read settled).
 *
 * The deadline's own rejection is also marked handled as it is made. It fires from a timer, and a CI run
 * under fake timers reported it as unhandled though every caller catches it; the caller still receives it.
 */
export const withDeadline = <T>(
  read: Promise<T>,
  deadlineMs: number = currentLinkBudget().deadlineMs, // the link class's deadline (link-class.ts)
  schedule: DeadlineSchedule = realSchedule,
  request?: AbortController,
): Promise<T> => {
  const bounded = new Promise<T>((resolve, reject) => {
    const cancel = schedule(() => {
      const late = new MachineDeadlineError(deadlineMs);
      reject(late);
      request?.abort(late);
    }, deadlineMs);
    read.then(
      value => {
        cancel();
        resolve(value);
      },
      (cause: unknown) => {
        cancel();
        reject(cause);
      },
    );
  });
  bounded.catch(() => undefined);
  return bounded;
};

/**
 * `wait`, or `fallback` as soon as `signal` aborts — whichever comes first. For a wait the caller does
 * not own (an unlock prompt for a machine not on screen): a caller that stopped waiting gets its answer
 * back instead of staying parked behind it. A failure of `wait` itself still reaches the caller.
 */
export const untilAborted = <T>(wait: Promise<T>, signal: AbortSignal | null | undefined, fallback: T): Promise<T> => {
  if (signal == null) return wait;
  if (signal.aborted) return Promise.resolve(fallback);
  return new Promise<T>((resolve, reject) => {
    const abandon = (): void => resolve(fallback);
    signal.addEventListener('abort', abandon, { once: true });
    wait.then(
      value => {
        signal.removeEventListener('abort', abandon);
        resolve(value);
      },
      (cause: unknown) => {
        signal.removeEventListener('abort', abandon);
        reject(cause);
      },
    );
  });
};
