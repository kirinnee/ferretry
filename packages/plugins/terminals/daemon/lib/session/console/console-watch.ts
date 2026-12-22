import { ApiError } from '@ferretry/kernel/contract';

/** How long after its last live read a Console still counts as open: three of its 3 s polls, so one slow or dropped poll never reads as "closed". */
export const CONSOLE_WATCH_MS = 10_000;

/** Fixed pre-commit budget. Expiry invalidates a stop BEFORE another Console can acquire its pane. */
export const PANE_STOP_CLAIM_MS = 5_000;

/**
 * WHETHER A PERSON HAS A FERRET'S OWN SCREEN OPEN IN THE APP'S CONSOLE.
 *
 * The Console is not a stream: while it is on screen it polls `GET /v1/ferrets/:id/snapshot?live=true` every 3 s (and stops
 * when the tab is hidden), so there is no connection to count. A live read of the pane is the only trace an open Console
 * leaves, and this keeps the time of the last one per ferret. It is a LEASE on the daemon's own clock, never a count: a
 * Console that stopped polling stops holding after {@link CONSOLE_WATCH_MS}, and nothing here is ever written to disk.
 *
 * A stop claim serializes pane replacement with Console acquisition. A Console arriving after the claim is told to
 * retry; a Console already resolving or using its pane refuses the claim, even if its polling lease expires meanwhile.
 */
export class ConsoleWatch {
  readonly #lastReadAt = new Map<string, number>();
  readonly #revisions = new Map<string, number>();
  readonly #using = new Map<string, number>();
  readonly #stopping = new Map<string, { valid(): boolean }>();

  constructor(private readonly nowMs: () => number) {}

  /** Take before the FIRST pane lookup, retaining ownership through the read/write/attach proof. */
  async use<T>(ferret: string, work: () => Promise<T>): Promise<T> {
    this.read(ferret);
    this.#using.set(ferret, (this.#using.get(ferret) ?? 0) + 1);
    try {
      return await work();
    } finally {
      // A slow acquisition may outlast its entry lease: the newly answered Console still holds the screen.
      this.read(ferret);
      const left = this.#using.get(ferret)! - 1;
      if (left === 0) this.#using.delete(ferret);
      else this.#using.set(ferret, left);
    }
  }

  /** Synchronous general stop fence. Keep it through discovery, kill and replacement; release however they end. */
  claimForStop(ferret: string): { valid(): boolean; release(): void } | undefined {
    if (this.#stopping.get(ferret)?.valid() || this.#using.has(ferret) || this.open(ferret)) return undefined;
    const started = this.nowMs();
    const deadline = started + PANE_STOP_CLAIM_MS;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.#stopping.delete(ferret);
    };
    const claim = {
      valid: (): boolean => {
        const now = this.nowMs();
        if (!released && (now < started || now >= deadline)) release();
        return !released;
      },
      release,
    };
    this.#stopping.set(ferret, claim);
    return claim;
  }

  /** A person's Console just read this ferret's live pane. */
  read(ferret: string): void {
    if (this.#stopping.get(ferret)?.valid())
      throw new ApiError(409, 'the ferret is restarting; try again', 'pane_restarting');
    const now = this.nowMs();
    this.#lastReadAt.set(ferret, now);
    this.#changed(ferret);
    // A ferret nobody reads any more is forgotten: the map holds only leases that can still stand.
    for (const id of this.#lastReadAt.keys()) this.open(id);
  }

  /** Whether a Console read this ferret's live pane within {@link CONSOLE_WATCH_MS}. A clock that ran backwards holds (fail closed). */
  open(ferret: string): boolean {
    const at = this.#lastReadAt.get(ferret);
    if (at === undefined) return false;
    const age = this.nowMs() - at;
    if (age < CONSOLE_WATCH_MS) return true;
    this.#lastReadAt.delete(ferret);
    this.#changed(ferret);
    return false;
  }

  /** Kept after expiry: opening and closing a Console during a read must never look unchanged. */
  revision(ferret: string): number {
    this.open(ferret);
    return this.#revisions.get(ferret) ?? 0;
  }

  #changed(ferret: string): void {
    this.#revisions.set(ferret, (this.#revisions.get(ferret) ?? 0) + 1);
  }
}
