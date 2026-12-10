/**
 * THE BOOT'S ANNOUNCEMENTS, PACED (CORE-70b). Filling the registry from disk changes it once per ferret, and every change is
 * a `ferrets.changed` that seven plugins hear: 10,000 ferrets made ~70,000 handler turns in one burst, which starved the event
 * loop and held back the other plugins' boot hooks, the listener and the Gate. The announcements are not dropped (Vault, Create,
 * Codex and Accounts end what a stopped ferret held when they hear one): they wait until the daemon is listening, and then go
 * out `slice` at a time with a turn for the loop between slices, in the order the changes were made.
 *
 * The first `immediate` announcements are not held (a small boot, and a plugin test host that never runs the drain job, behave as
 * they always did); the rest wait. A change made while the backlog is still going out joins its end, so the order every
 * subscriber sees is the order the registry changed in. Once the backlog is empty a change is announced at once, as before.
 */
export class BootAnnouncements<Event> {
  #queue: Event[] = [];
  #held = true;
  #sent = 0;

  constructor(
    private readonly announce: (event: Event) => void,
    private readonly immediate: number,
  ) {}

  /** Announces now, or queues behind the backlog while there is one. */
  push(event: Event): void {
    if (this.#held && this.#sent >= this.immediate) this.#queue.push(event);
    else {
      this.#sent++;
      this.announce(event);
    }
  }

  /** How many announcements are waiting. */
  get waiting(): number {
    return this.#queue.length;
  }

  /**
   * Sends the backlog `slice` at a time, giving the loop a turn between slices, and then lets later changes go out at once.
   * A failing announcement still releases the hold (the rest go out unpaced): a lost wake-up is worse than a late one.
   * A STOP (`signal`, checked before every slice) ends the drain at once and DROPS the backlog: the subscribers are shutting
   * down, and the next boot's hydrate announces every ferret again (the bus contract is "at most once").
   */
  async drain(slice: number, yieldToLoop: () => Promise<void>, signal?: AbortSignal): Promise<void> {
    try {
      for (;;) {
        if (signal?.aborted === true) {
          this.#queue.length = 0;
          return;
        }
        const batch = this.#queue.splice(0, slice);
        if (batch.length === 0) return;
        let at = 0;
        try {
          for (; at < batch.length; at++) this.announce(batch[at] as Event);
        } catch (cause) {
          // The rest of the slice goes back to the front: it is announced by the release below, not lost.
          this.#queue.unshift(...batch.slice(at + 1));
          throw cause;
        }
        await yieldToLoop();
      }
    } finally {
      // Same turn as the last (empty) splice, the throw or the stop: no change can slip between the backlog and the release.
      const rest = this.#queue.splice(0);
      this.#held = false;
      for (const event of rest) this.announce(event);
    }
  }
}
