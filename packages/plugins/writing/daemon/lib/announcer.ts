/** The ferrets that are running and a way to hand each a message; the adapter owns how. */
export interface PromptAnnouncerPort {
  /** The ids of the ferrets running now. */
  running(): Promise<readonly string[]>;
  /** Queues `message` for one ferret without interrupting it. */
  tell(ferretId: string, message: string): Promise<void>;
}

/** How a telling went: how many ferrets were told, and who could not be (a ferret that failed never fails a save). */
export interface Announced {
  readonly told: number;
  readonly failed: readonly { readonly ferretId: string; readonly reason: string }[];
}

/**
 * Tells every running ferret that the prompt in effect changed, so an edit is live on its NEXT write instead of
 * waiting for its next launch. It is driven by the FILE (the config watcher), never by one route, so a Settings save,
 * `fy writing set`, a hand edit, `fy config` and a confirmed held edit all reach a running ferret the same way.
 *
 * - **Only a change in effect is told.** It remembers the prompt it last told (or the one it started with) and says
 *   nothing when the prompt in effect is the same: a no-op rewrite, a repeated save and a HELD save (the old prompt
 *   is still in effect) tell nobody, and the confirm of that held edit tells everybody once.
 * - **One telling at a time, newest words.** Tellings run in turn, and each reads the prompt in effect at the moment
 *   it sends and compares THAT with the last told, so an older save can never land after a newer one and a burst of
 *   saves ends with one message, not several that contradict each other.
 * - **The message carries no prompt text** (the caller builds it): it names where to read the prompt, so it is never
 *   kept as something the owner said.
 *
 * Best effort per ferret: the prompt is already saved, so one ferret that cannot be reached is reported and the rest
 * are still told.
 */
export class PromptAnnouncer {
  private told: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly port: PromptAnnouncerPort,
    /** The prompt in effect now. */
    private readonly current: () => string,
    /** The notice every running ferret is sent. */
    private readonly notice: string,
  ) {
    this.told = current();
  }

  /**
   * Tells the running ferrets if the prompt in effect differs from the one last told. Resolves when this call's turn
   * is done. Never rejects: a roster that cannot be read is an empty telling with the prompt still untold, so the
   * next change tries again.
   */
  announce(): Promise<Announced> {
    const turn = this.queue.then(async () => await this.run());
    this.queue = turn;
    return turn;
  }

  private async run(): Promise<Announced> {
    const nothing: Announced = { told: 0, failed: [] };
    if (this.current() === this.told) return nothing;
    let ids: readonly string[];
    try {
      ids = await this.port.running();
    } catch (error) {
      return { told: 0, failed: [{ ferretId: '*', reason: error instanceof Error ? error.message : String(error) }] };
    }
    // Read again NOW: the roster read awaited, and a newer save may have landed meanwhile. What is told is what is
    // in effect at the moment of sending.
    const prompt = this.current();
    if (prompt === this.told) return nothing;
    this.told = prompt;
    const settled = await Promise.allSettled(ids.map(async id => await this.port.tell(id, this.notice)));
    const failed = settled.flatMap((result, at) =>
      result.status === 'rejected'
        ? [
            {
              ferretId: ids[at] as string,
              reason: result.reason instanceof Error ? result.reason.message : String(result.reason),
            },
          ]
        : [],
    );
    return { told: ids.length - failed.length, failed };
  }
}
