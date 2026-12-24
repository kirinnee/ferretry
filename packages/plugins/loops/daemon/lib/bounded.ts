/**
 * A call to another plugin (or to a slow reader) must never end a look for ever. `bounded` gives up after `ms` the way a throw would:
 * the caller reads "no answer" for THAT call only. The work itself is not cancelled; its late result is dropped.
 */
export type After = (ms: number, fire: () => void) => () => void;

export function bounded<T>(after: After, ms: number, what: string, work: () => Promise<T>): Promise<T> {
  let cancel = () => {};
  const late = new Promise<never>((_resolve, reject) => {
    cancel = after(ms, () => reject(new Error(`${what} did not answer within ${String(ms / 1000)} seconds`)));
  });
  return Promise.race([work(), late]).finally(() => cancel());
}

/** Runs `work` only when the last run of it has ENDED: `bounded` lets go of a hung step but cannot stop it, so a new one each tick would pile up. */
export function oneAtATime(options: {
  readonly nowMs: () => number;
  readonly warn: (what: string) => void;
  /** After this long a hung one no longer shuts the door: a new one may start (at most one stuck copy per period). */
  readonly stuckMs?: number;
}): <T>(work: () => Promise<T>) => Promise<T | undefined> {
  const stuckMs = options.stuckMs ?? 5 * 60_000;
  let current: { readonly at: number } | undefined;
  let warnedAt = Number.NEGATIVE_INFINITY;
  return async work => {
    const now = options.nowMs();
    if (current !== undefined) {
      if (now - current.at < stuckMs) {
        if (now - warnedAt >= 60_000) {
          warnedAt = now;
          options.warn('the last run of this step has not ended yet; another was not started');
        }
        return undefined;
      }
      options.warn('the last run of this step hung for five minutes; a new one was started');
    }
    const mine = { at: now };
    current = mine;
    try {
      return await work();
    } finally {
      if (current === mine) current = undefined;
    }
  };
}
