/**
 * NO SINGLE KIND OF READ FILLS THE LINE. One session runs sixteen requests at once and answers the rest in the order they came. A page
 * that asked one question for each of a hundred repositories took all sixteen places, and every other read and press of the app stood
 * behind it: a chat could not be sent from for 36 s and more (measured Dec 27, 2026). So the reads of ONE ROUTE have a bound of their
 * own, below the session's: whatever page sends a herd, some places stay free for what a person does next.
 *
 * Only reads wait here, each route in the order it was asked. A press (any write, and a read a person pressed for) never does.
 */

/** Of the sixteen a session runs at once (`MAX_CONCURRENT_REQUESTS` in the kernel), what one route may hold. */
export const PLACES_PER_ROUTE = 10;

export class RoutePlaces {
  readonly #lines = new Map<string, { running: number; readonly waiting: (() => void)[] }>();
  constructor(private readonly places: number = PLACES_PER_ROUTE) {}

  /** Runs `send` when `route` has a place. A `signal` that ends while it waits rejects with its reason, and nothing is sent. */
  async run<T>(route: string, send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const line = this.#lines.get(route) ?? { running: 0, waiting: [] };
    this.#lines.set(route, line);
    if (line.running < this.places) line.running += 1;
    // The one that ends hands its place on, so `running` stays as it is.
    else await turn(line.waiting, signal);
    try {
      return await send();
    } finally {
      const next = line.waiting.shift();
      if (next !== undefined) next();
      else {
        line.running -= 1;
        if (line.running === 0) this.#lines.delete(route);
      }
    }
  }
}

const turn = (waiting: (() => void)[], signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    const leave = (): void => {
      waiting.splice(waiting.indexOf(go), 1);
      reject(signal?.reason);
    };
    const go = (): void => {
      signal?.removeEventListener('abort', leave);
      resolve();
    };
    waiting.push(go);
    signal?.addEventListener('abort', leave, { once: true });
  });
