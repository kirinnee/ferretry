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
export function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T | undefined> {
  let running = false;
  return async work => {
    if (running) return undefined;
    running = true;
    try {
      return await work();
    } finally {
      running = false;
    }
  };
}
