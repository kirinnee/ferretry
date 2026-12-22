import type { FerretChangedPayload } from '@ferretry/core-ferrets/contract';

/**
 * WHEN A FERRET'S BROWSER ENDS. Nothing listened to `ferret.changed` here, so the Chrome of a ferret that was stopped, archived or
 * removed ran until the daemon did (and, killed, after it). A ferret that ENDED keeps no page open: its pages close, and the
 * last one takes the running Chrome with it. The profile folder on disk is never touched, so a signed-in identity is still
 * signed in the next time any ferret opens it.
 *
 * WHAT IS AN END, and what is not:
 * - `removed`, `archived`: the ferret is gone from memory. Its pages close at once.
 * - `stopped`: a stop is not yet an end, because a restart, a revive and a move all stop a ferret and bring the same one back
 *   straight after. A `stopped` that says `replacing` (a live move) is never one. Any other `stopped` is judged after
 *   {@link STOP_SETTLE_MS}, and only if the ferret is STILL stopped then: one that is working or idle again keeps its pages.
 * - an idle, working or renamed ferret is never one.
 *
 * NEVER CLOSED UNDER A PERSON. A page a person took over (a take-over on the journal) or that a screen is watching right now
 * stays open. The base cannot tell more than that a screen is attached (`viewers`), so that is the look it keeps; a person who
 * only used the toolbar with no screen on it is not seen. The ferret is asked again every {@link PERSON_RETRY_MS}, and the page
 * closes once the person has left it.
 */
export const STOP_SETTLE_MS = 60_000;
export const PERSON_RETRY_MS = 30_000;

/** Whether a ferret that changed has left for good (`removed`, `archived`), or has stopped and may yet come back. */
export const endOf = ({
  change,
  replacing,
}: Pick<FerretChangedPayload, 'change' | 'replacing'>): 'now' | 'if-still-stopped' | 'not' => {
  if (change === 'removed' || change === 'archived') return 'now';
  if (change === 'stopped' && replacing !== true) return 'if-still-stopped';
  return 'not';
};

export interface EndedPorts {
  /** Closes the ferret's pages that nobody holds or watches; answers how many are left open. */
  release(ferret: string): Promise<number>;
  /** The ferret's state now, or undefined when it is gone from memory. */
  stateOf(ferret: string): Promise<string | undefined>;
  /** Runs `action` after `ms`; the returned function cancels it. */
  after(ms: number, action: () => void): () => void;
}

/** The ferrets whose browser is ending, and the clock that comes back for the ones a person still holds. */
export class EndedBrowsers {
  private readonly settling = new Map<string, () => void>();
  private readonly waiting = new Set<string>();
  /** How many times each ferret has come back: an end that began before the last one is stale. */
  private readonly came = new Map<string, number>();
  /** The ferrets that are gone for good (removed, archived): their state is not read again. */
  private readonly final = new Set<string>();
  private retry: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly ports: EndedPorts) {}

  changed(payload: Pick<FerretChangedPayload, 'ferret' | 'state' | 'change' | 'replacing'>): void {
    const ferret = String(payload.ferret);
    const end = endOf(payload);
    if (end === 'not') {
      // The same ferret is working again: a stop in flight is called off, and a page a person held is no longer owed a close.
      if (payload.state !== 'stopped') this.back(ferret);
      return;
    }
    this.cancelSettle(ferret);
    if (end === 'now') {
      this.final.add(ferret);
      void this.end(ferret);
      return;
    }
    this.settling.set(
      ferret,
      this.ports.after(STOP_SETTLE_MS, () => {
        this.settling.delete(ferret);
        void this.ports.stateOf(ferret).then(
          state => (state === undefined || state === 'stopped' ? this.end(ferret) : undefined),
          () => undefined,
        );
      }),
    );
  }

  stop(): void {
    this.stopped = true;
    for (const cancel of this.settling.values()) cancel();
    this.settling.clear();
    this.retry?.();
    this.retry = undefined;
    this.waiting.clear();
  }

  private cancelSettle(ferret: string): void {
    this.settling.get(ferret)?.();
    this.settling.delete(ferret);
  }

  private back(ferret: string): void {
    this.cancelSettle(ferret);
    this.waiting.delete(ferret);
    this.final.delete(ferret);
    this.came.set(ferret, (this.came.get(ferret) ?? 0) + 1);
  }

  private async end(ferret: string): Promise<void> {
    if (this.stopped) return;
    // A ferret that came back while this was in flight owes nothing: it is read again before and after, never taken on trust.
    const came = this.came.get(ferret) ?? 0;
    // A removed or archived ferret is gone whatever its last state says; a stopped one must still be stopped.
    const state = this.final.has(ferret) ? undefined : await this.ports.stateOf(ferret).catch(() => 'unknown');
    if ((state !== undefined && state !== 'stopped') || (this.came.get(ferret) ?? 0) !== came) return this.back(ferret);
    const left = await this.ports.release(ferret).catch(() => 0);
    if ((this.came.get(ferret) ?? 0) !== came) return;
    if (left > 0) this.waiting.add(ferret);
    else this.waiting.delete(ferret);
    this.rearm();
  }

  private rearm(): void {
    if (this.stopped || this.retry !== undefined || this.waiting.size === 0) return;
    this.retry = this.ports.after(PERSON_RETRY_MS, () => {
      this.retry = undefined;
      void Promise.all([...this.waiting].map(async ferret => await this.end(ferret)));
    });
  }
}
