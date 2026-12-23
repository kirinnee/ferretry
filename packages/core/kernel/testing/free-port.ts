/** The most starts a test makes, each on a fresh port, before it gives up. */
export const FREE_PORT_TRIES = 5;

/** A loopback port the system picks (port 0). It is released at once, so it is only a guess about the next bind. */
export async function pickFreePort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port as number;
  await probe.stop(true);
  return port;
}

/** Whether a start failed because its port was taken: Bun's "Is port N in use?", node's `EADDRINUSE`, or an errno `code`. */
export function isAddressInUse(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  const text = error instanceof Error ? error.message : String(error);
  return /EADDRINUSE|address already in use|Is port \d+ in use/i.test(`${code} ${text}`);
}

export interface FreePortOptions {
  /** Where a port comes from; a test swaps it to take the port between the pick and the bind. */
  readonly pick?: () => Promise<number> | number;
}

/**
 * Starts something on a port picked just before, for a start that must be TOLD its port (a daemon's `FY_PORT`, a config
 * file) and so cannot bind port 0 and read it back.
 *
 * WHY. A picked port is released before the start binds it, so another test (another shard, another file) can take it in
 * between: "Failed to start server. Is port 35059 in use?". The cure that needs no luck is to bind port 0 and read the
 * port back; where that is impossible this asks again. A start that fails because the port is taken is repeated on a fresh
 * port, at most {@link FREE_PORT_TRIES} times in all; any other failure ends it at once, and running out of tries says
 * how many and which ports.
 */
export async function startOnFreePort<T>(
  start: (port: number) => Promise<T> | T,
  options: FreePortOptions = {},
): Promise<T> {
  const pick = options.pick ?? pickFreePort;
  const tried: number[] = [];
  let last: unknown;
  for (let attempt = 0; attempt < FREE_PORT_TRIES; attempt++) {
    const port = await pick();
    tried.push(port);
    try {
      return await start(port);
    } catch (error) {
      if (!isAddressInUse(error)) throw error;
      last = error;
    }
  }
  throw new Error(
    `no free port after ${FREE_PORT_TRIES} tries (ports ${tried.join(', ')}); the last start said: ${
      last instanceof Error ? last.message : String(last)
    }`,
    { cause: last },
  );
}
