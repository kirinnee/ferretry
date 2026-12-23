/**
 * A daemon that stops leaves no fleet apply cut in the middle.
 *
 * Most publishes are begun by nobody who waits for them (a file moved, a login changed), so a stop ended the process while
 * one was writing: its claim stayed beside the manifest, a new runtime had no row, and the next daemon refused that
 * runtime's starts until it may take the claim over, 30 s after its own start (`adapters/apply-claim.ts`).
 *
 * Every writer takes the one claim (the daemon's own publishes, a person's apply, the clone record), so it is watched there:
 * on stop, one that HOLDS the claim is waited for, one that waits for it gives up at once, and no other begins. What was not
 * begun is lost to nobody: a daemon publishes from its files each time it starts. `fyd` bounds the whole stop.
 */

/** The claim an apply is written under, as far as it is watched here (`ApplyLock` in `adapters/ports.ts`). */
export interface WatchedClaim {
  readonly path: string;
  acquire(): Promise<string>;
  release(token: string): Promise<string | undefined>;
}

const stopping = (): Error =>
  new Error('Ferretry is stopping, so the runtimes were not published now; they are when it starts again');

export class ApplyStop {
  #closed = false;
  /** Aborted while the daemon's jobs are being stopped, which is before any `onStop` runs ({@link heed}). */
  #running: AbortSignal | undefined;
  /** Writers between asking for the claim and having it, and the claims that are held. */
  #asking = 0;
  readonly #held = new Set<string>();
  /** Ends the waits for a claim. */
  readonly #sleepers = new Set<() => void>();
  readonly #ended: (() => void)[] = [];

  /**
   * The signal of the job that publishes after start. The jobs are stopped first and waited for, so a publish waiting for a
   * claim would hold the stop up. It is aborted for a paused plugin too, therefore it ends a WAIT and refuses no free claim.
   */
  heed(signal: AbortSignal): void {
    if (this.#running === signal) return;
    this.#running = signal;
    signal.addEventListener('abort', () => this.#wake(), { once: true });
  }

  /** What a claim waits with between two looks: `after` is the kernel's timer, which answers what cancels it. */
  async sleep(ms: number, after: (ms: number, then: () => void) => () => void): Promise<void> {
    if (this.#closed || this.#running?.aborted === true) throw stopping();
    await new Promise<void>((resolve, reject) => {
      const wake = (): void => {
        cancel();
        reject(stopping());
      };
      const cancel = after(ms, () => {
        this.#sleepers.delete(wake);
        resolve();
      });
      this.#sleepers.add(wake);
    });
  }

  /** The claim, seen by the stop. */
  watched(lock: WatchedClaim): WatchedClaim {
    return {
      path: lock.path,
      acquire: async () => {
        if (this.#closed) throw stopping();
        this.#asking += 1;
        try {
          const token = await lock.acquire();
          // Taken while the stop began: nothing is written yet, so it is given back.
          if (this.#closed) {
            await lock.release(token);
            throw stopping();
          }
          this.#held.add(token);
          return token;
        } finally {
          this.#asking -= 1;
          this.#settle();
        }
      },
      release: async token => {
        try {
          return await lock.release(token);
        } finally {
          this.#held.delete(token);
          this.#settle();
        }
      },
    };
  }

  /** No apply begins from now on. Resolves once none is being written: at once when none is. */
  async end(): Promise<void> {
    this.#closed = true;
    this.#wake();
    if (this.#idle()) return;
    await new Promise<void>(resolve => this.#ended.push(resolve));
  }

  #idle(): boolean {
    return this.#asking === 0 && this.#held.size === 0;
  }

  #settle(): void {
    if (this.#closed && this.#idle()) for (const resolve of this.#ended.splice(0)) resolve();
  }

  #wake(): void {
    const sleepers = [...this.#sleepers];
    this.#sleepers.clear();
    for (const wake of sleepers) wake();
  }
}
