/**
 * The listeners of {@link SocketDownstream.drained} for one session: one-shot, told when a record has left the queue.
 *
 * They are NEVER told inside the pull. A listener may close or revoke the session, and it must not do that before the pull
 * has returned its record and moved the channel's send sequence on (else the session end would be sealed under the nonce of
 * the record just returned). So they are told in a microtask, only while the session is live, each in its own `try`: a
 * listener that throws is its own failure, never the session's and never another listener's.
 */
export class DrainWaiters {
  readonly #waiters = new Set<() => void>();

  constructor(private readonly live: () => boolean) {}

  /** Wait for the next record to leave; with nothing queued (`idle`) the listener is told at once. Returns the cancel. */
  wait(listener: () => void, idle: boolean): () => void {
    if (idle) {
      this.#tell([listener]);
      return () => {};
    }
    this.#waiters.add(listener);
    return () => this.#waiters.delete(listener);
  }

  /** A record left the queue: tell everyone waiting. */
  fire(): void {
    const listeners = [...this.#waiters];
    this.#waiters.clear();
    if (listeners.length > 0) this.#tell(listeners);
  }

  /** The session ended: nobody is told. */
  clear(): void {
    this.#waiters.clear();
  }

  #tell(listeners: readonly (() => void)[]): void {
    queueMicrotask(() => {
      for (const listener of listeners) {
        if (!this.live()) return;
        try {
          listener();
        } catch {
          // A listener is application code: its failure is its own.
        }
      }
    });
  }
}
