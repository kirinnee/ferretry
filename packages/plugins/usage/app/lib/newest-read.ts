/**
 * The reads of one panel, of which only the NEWEST counts (two frames close together start two; a new machine starts a first
 * read over the old one). One place so the first read and every later one follow ONE rule: a read that a newer one overtook
 * applies nothing and answers what the NEWEST one says, so an old answer is never called current — and never waits for itself.
 */
export interface NewestReads<R> {
  /**
   * Runs `read`. `apply` gets the result only when no newer read began meanwhile. The answer is whether this read succeeded,
   * or, when a newer one overtook it, whether the newest one did.
   */
  readonly run: (read: () => Promise<R>, apply: (result: R) => void) => Promise<boolean>;
}

export function newestReads<R>(succeeded: (result: R) => boolean): NewestReads<R> {
  let newest = 0;
  let latest: Promise<boolean> = Promise.resolve(true);
  return {
    run: (read, apply) => {
      newest += 1;
      const mine = newest;
      const run = (async (): Promise<boolean> => {
        const result = await read();
        if (mine !== newest) return await latest;
        apply(result);
        return succeeded(result);
      })();
      latest = run;
      return run;
    },
  };
}
