/**
 * The fence between a page open that is still in flight and the end of the session that asked for it.
 *
 * A ferret that stops snapshots its pages and closes them; an open that was asked for a moment before may still be
 * launching Chrome or waiting for its page, and would register a page for a session that has ended — a page nobody
 * would ever close. So every open registers here first, and an end (1) refuses any open that starts after it, (2) waits
 * for every open that started before it to settle, and only then (3) closes the pages. A session that is later brought
 * back (a stopped ferret resumed) opens again as normal: the fence holds only while an end is being applied.
 */
export class OpenFence {
  private readonly ending = new Set<string>();

  /** `refused` is the error an open gets while its session's end is being applied. */
  constructor(private readonly refused: () => Error) {}

  private readonly pending = new Map<string, Set<Promise<void>>>();

  /** Whether this session's end is being applied. */
  isEnding(sessionId: string): boolean {
    return this.ending.has(sessionId);
  }

  /** Refuses while the session's end is applied. */
  assertOpen(sessionId: string): void {
    if (this.ending.has(sessionId)) throw this.refused();
  }

  /** Registers an open for this session and answers the function that says it settled. */
  begin(sessionId: string): () => void {
    this.assertOpen(sessionId);
    let settle!: () => void;
    const promise = new Promise<void>(resolve => {
      settle = resolve;
    });
    const set = this.pending.get(sessionId) ?? new Set<Promise<void>>();
    set.add(promise);
    this.pending.set(sessionId, set);
    return () => {
      settle();
      set.delete(promise);
      if (set.size === 0 && this.pending.get(sessionId) === set) this.pending.delete(sessionId);
    };
  }

  /** Applies a session's end: nothing new opens, what was asked for settles, then `close` runs, then the session may open again. */
  async end(sessionId: string, close: () => Promise<void>): Promise<void> {
    this.ending.add(sessionId);
    try {
      // Asked again after each wait: an open that settled while the others waited is covered by the same loop.
      for (let waiting = this.waiting(sessionId); waiting.length > 0; waiting = this.waiting(sessionId))
        await Promise.allSettled(waiting);
      await close();
    } finally {
      this.ending.delete(sessionId);
    }
  }

  private waiting(sessionId: string): Promise<void>[] {
    return [...(this.pending.get(sessionId) ?? [])];
  }
}
