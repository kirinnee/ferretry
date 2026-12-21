/** How long after its last live read a Console still counts as open: three of its 3 s polls, so one slow or dropped poll never reads as "closed". */
export const CONSOLE_WATCH_MS = 10_000;

/**
 * WHETHER A PERSON HAS A FERRET'S OWN SCREEN OPEN IN THE APP'S CONSOLE.
 *
 * The Console is not a stream: while it is on screen it polls `GET /v1/ferrets/:id/snapshot?live=true` every 3 s (and stops
 * when the tab is hidden), so there is no connection to count. A live read of the pane is the only trace an open Console
 * leaves, and this keeps the time of the last one per ferret. It is a LEASE on the daemon's own clock, never a count: a
 * Console that stopped polling stops holding after {@link CONSOLE_WATCH_MS}, and nothing here is ever written to disk.
 *
 * It only ever makes the Warden wait (`interactive-gate.ts`): nothing sits on the path of a person's read.
 */
export class ConsoleWatch {
  readonly #lastReadAt = new Map<string, number>();
  readonly #revisions = new Map<string, number>();

  constructor(private readonly nowMs: () => number) {}

  /** A person's Console just read this ferret's live pane. */
  read(ferret: string): void {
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
