/**
 * ONE REQUEST IN FLIGHT, KEPT ACROSS A PANEL'S HIDE AND SHOW. The Pack panel stops reading when it is hidden, but a request
 * already sent cannot be taken back: showing it again must wait for that request to settle instead of starting another beside
 * it (a slow machine is never asked twice at once, whichever of the table or the log was the one still out).
 *
 * `ask` waits for whatever was last started, then — unless `abandoned()` says the run that asked has since been stopped — starts
 * `run` and records it. It never rejects: a request that fails settles as `{ ok: false }`.
 */
export type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: unknown };

export type OneAtATime = <T>(run: () => Promise<T>, abandoned: () => boolean) => Promise<Settled<T> | undefined>;

export function oneAtATime(): OneAtATime {
  let last: Promise<unknown> = Promise.resolve();
  return async (run, abandoned) => {
    await last;
    if (abandoned()) return undefined;
    const started = run().then(
      (value): Settled<never> | Settled<typeof value> => ({ ok: true, value }),
      (reason: unknown): Settled<never> => ({ ok: false, reason }),
    );
    last = started;
    return await started;
  };
}
