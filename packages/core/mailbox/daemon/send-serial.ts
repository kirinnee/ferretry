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
