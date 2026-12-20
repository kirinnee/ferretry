/**
 * The fence between a page open and the end of the session that asked for it.
 *
 * A ferret that stops may close its whole browser (never one page of it); an open that was asked for before may still be
 * waiting for its turn, launching Chrome or waiting for its page, and would register a page for a session that has ended —
 * a page nobody would ever close. So a request is ADMITTED when it arrives ({@link OpenFence.admit}) and asked again when it is about to make its
 * page: a session that ended in between refuses it, however long it waited. An open already past that point registers
 * here ({@link OpenFence.begin}), and an end waits for it before it judges the browser. A request admitted after the end is
 * over is judged by the session itself (a stopped ferret opens nothing until it is brought back).
 */

/** Admission to one session as it was when a request arrived: throws once that session has ended since, or is ending. */
export type PageAdmission = () => void;

export class OpenFence {
  /** The ends being applied, one per session: a second end that arrives meanwhile joins the one already running. */
  private readonly ends = new Map<string, Promise<void>>();
  /** How many times each session has ended: an admission from before the latest one is spent. */
  private readonly ended = new Map<string, number>();
  private readonly pending = new Map<string, Set<Promise<void>>>();

  /** `refused` is the error an open gets once its session's end has begun. */
  constructor(private readonly refused: () => Error) {}

  /** Refuses while the session's end is applied. */
  assertOpen(sessionId: string): void {
    if (this.ends.has(sessionId)) throw this.refused();
  }

  /** Taken as a request arrives, before anything it waits for. */
  admit(sessionId: string): PageAdmission {
    const before = this.ended.get(sessionId) ?? 0;
    return () => {
      this.assertOpen(sessionId);
      if ((this.ended.get(sessionId) ?? 0) !== before) throw this.refused();
    };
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

  /**
   * Applies a session's end: nothing new opens, what was asked for settles, then `close` runs, then the session may open
   * again. Ends that overlap are ONE end: each caller gets the running one's outcome, and the fence stays up until it is over.
   */
  end(sessionId: string, close: () => Promise<void>): Promise<void> {
    const running = this.ends.get(sessionId);
    if (running !== undefined) return running;
    this.ended.set(sessionId, (this.ended.get(sessionId) ?? 0) + 1);
    // Started a tick on, so the end is on record before anything of it runs.
    const ending = Promise.resolve()
      .then(async () => {
        // Asked again after each wait: an open that settled while the others waited is covered by the same loop.
        for (let waiting = this.waiting(sessionId); waiting.length > 0; waiting = this.waiting(sessionId))
          await Promise.allSettled(waiting);
        await close();
      })
      .finally(() => {
        this.ends.delete(sessionId);
      });
    this.ends.set(sessionId, ending);
    return ending;
  }

  private waiting(sessionId: string): Promise<void>[] {
    return [...(this.pending.get(sessionId) ?? [])];
  }
}
