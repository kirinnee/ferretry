/**
 * ONE SEND AT A TIME PER `sendId`. The id is the message's identity: two submits that carry it must never be inside the
 * send path together, because the path keeps per-id working state (what is awaited, the answers and failures handed
 * back) and reads "has this id been kept?" before it writes. The second one waits, then finds the first one's row and is
 * answered as the repeat it is: ONE message, one answer.
 *
 * The key is the ferret AND the id (an id is only meaningful per ferret). Sends of different ids never wait on each other.
 * Lives here, not in `send-half.ts`, which is at its size cap.
 */
export function oneSendAtATime<Ferret extends string, Request extends { readonly sendId: string }, Result>(
  send: (ferret: Ferret, request: Request) => Promise<Result>,
): (ferret: Ferret, request: Request) => Promise<Result> {
  const tails = new Map<string, Promise<unknown>>();
  return async (ferret, request) => {
    const key = `${ferret}\u0000${request.sendId}`;
    const previous = tails.get(key) ?? Promise.resolve();
    const result = previous.then(
      () => send(ferret, request),
      () => send(ferret, request),
    );
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    tails.set(key, settled);
    try {
      return await result;
    } finally {
      if (tails.get(key) === settled) tails.delete(key);
    }
  };
}

/**
 * THE SENDS THAT HAVE ARRIVED AND ARE NOT ANSWERED YET. Between a send's arrival and its first line in the queue or the
 * ledger its files are copied, its text is prepared and the ferret's terminal is opened: a look at the two in that moment
 * finds nothing, and "no such message" would be said of one that is typed a second later. Whoever is about to say it waits
 * here first ({@link SendsUnderWay.settled}).
 */
export class SendsUnderWay {
  readonly #under = new Map<string, Set<Promise<unknown>>>();

  async during<Result>(ferret: string, sendId: string, work: () => Promise<Result>): Promise<Result> {
    const key = `${ferret}\u0000${sendId}`;
    const running = work();
    const all = this.#under.get(key) ?? new Set<Promise<unknown>>();
    all.add(running);
    this.#under.set(key, all);
    try {
      return await running;
    } finally {
      all.delete(running);
      if (all.size === 0) this.#under.delete(key);
    }
  }

  /** `none`: no send of this id is under way. `ended`: there was one, and it is answered. `still`: it outlasted `limit`. */
  async settled(ferret: string, sendId: string, limit: () => Promise<void>): Promise<'none' | 'ended' | 'still'> {
    const all = this.#under.get(`${ferret}\u0000${sendId}`);
    if (all === undefined) return 'none';
    return await Promise.race([
      Promise.allSettled([...all]).then(() => 'ended' as const),
      limit().then(() => 'still' as const),
    ]);
  }
}
