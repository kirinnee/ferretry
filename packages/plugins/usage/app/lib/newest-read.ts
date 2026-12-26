/**
 * The reads of one panel, one rule for the first read and every later one (a press, an event, the computer coming back): a read
 * counts when it LANDS WELL, not when it starts (`readTickets`, the same rule every screen that reads its list again follows).
 *
 * - Each read takes a number at its start; its result is applied when its number is higher than the last one applied. A first
 *   read that lands before a newer read has applied is therefore applied; one that lands after is dropped.
 * - A BACKGROUND read that fails changes nothing and takes no part: the read still on its way (the first one) is not thrown away
 *   for it, and the panel keeps what it shows.
 * - A read that STARTS OVER (another machine) retires every read numbered below it.
 * - A read that no longer matters (`signal` aborted: the machine was left) applies nothing.
 */
import { readTickets } from '@ferretry/app';

export interface RunOptions {
  /** The first read of a new machine: every read begun before it is of the old one and never applies. */
  readonly restart?: boolean;
  /** A read nobody asked for: it never opens a prompt, and when it fails it changes nothing at all. */
  readonly background?: boolean;
  /** Ends the read when the machine is left: its result is not applied. */
  readonly signal?: AbortSignal;
}

export interface NewestReads<R> {
  /**
   * Runs `read`. `apply` gets the result when this read lands well (see above). The answer is whether this read succeeded, or, when a
   * newer read applied first, whether that newer one did: an old answer is never called current.
   */
  readonly run: (read: () => Promise<R>, apply: (result: R) => void, options?: RunOptions) => Promise<boolean>;
}

export function newestReads<R>(succeeded: (result: R) => boolean): NewestReads<R> {
  const tickets = readTickets();
  let newest = 0;
  let latest: Promise<boolean> = Promise.resolve(true);
  /** Whether the last result applied was a success. */
  let lastApplied = true;
  return {
    run: (read, apply, options) => {
      const mine = tickets.start(options);
      newest = mine;
      const run = (async (): Promise<boolean> => {
        const result = await read();
        const ok = succeeded(result);
        const gone = options?.signal?.aborted === true;
        // A background read that failed took no part: it says so, and nothing else moves.
        if (!gone && options?.background === true && !ok) return false;
        if (!gone && tickets.land(mine)) {
          apply(result);
          lastApplied = ok;
          return ok;
        }
        // Dropped: what the read still on its way (or the one already applied) says is the answer.
        return mine < newest ? await latest : lastApplied;
      })();
      latest = run;
      return run;
    },
  };
}
