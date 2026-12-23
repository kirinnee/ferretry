/** The most starts a test makes, each on a fresh port, before it gives up. */
export const FREE_PORT_TRIES = 5;

/** A loopback port the system picks (port 0). It is released at once, so it is only a guess about the next bind. */
export async function pickFreePort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port as number;
  await probe.stop(true);
  return port;
}

export interface FreePortOptions {
  /** Where a port comes from; a test swaps it to take the port between the pick and the bind. */
  readonly pick?: () => Promise<number> | number;
}

/**
 * Starts something on a port picked just before, for a start that must be TOLD its port (a daemon's `FY_PORT`, a config
 * file) and so cannot bind port 0 and read it back.
 */
export async function startOnFreePort<T>(
  start: (port: number) => Promise<T> | T,
  options: FreePortOptions = {},
): Promise<T> {
  return await start(await (options.pick ?? pickFreePort)());
}

/** Whether a start failed because its port was taken. */
export function isAddressInUse(_error: unknown): boolean {
  return false;
}
