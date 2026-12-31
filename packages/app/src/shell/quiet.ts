/**
 * SINCE WHEN A COMPUTER HAS NOT ANSWERED (the dead-computer rule: the app is never stuck behind a computer that does not
 * answer). One small ledger, pure over a clock: the runtime tells it, on every change, whether each computer answers right
 * now, and it remembers the instant the silence began. A computer that answers again forgets its silence; one that was never
 * asked is not quiet.
 *
 * TIME THE PAGE WAS AWAY IS NO SILENCE. A page that was hidden, frozen or asleep (a phone in a pocket) has not been listening, so
 * it cannot call the computer quiet for that time: when it is in sight again it assumes the computer answers, shows what it holds, and the
 * grace begins only then (`resume`). A connection that is back inside the grace is never seen to have gone.
 *
 * "Quiet" is a fact about THIS page's dealings with one computer. It says nothing about why (stopped, no network, hung): the
 * words for each cause are `machine-stop.ts`'s. It never reads a plugin's state and never touches the pairing.
 */

/**
 * How long a computer may take to answer before the page stops waiting for it and says so. A computer is taken to be connected until it has
 * been silent this long (a slow relay or a phone that just woke up answers well inside it): 8 s, the time to find a held road dead (4 s) and
 * dial a new one (4 s).
 */
const QUIET_GRACE_MS = 8_000;

export interface Quiet {
  /** When the silence began (epoch ms): the page was opened on it, or it stopped answering. */
  readonly since: number;
  /** Whether it has lasted past the grace: from here the page says so and offers the three ways on. */
  readonly long: boolean;
}

export class QuietBook {
  readonly #since = new Map<string, number>();
  /** From when the grace counts, for each silence: when it began, or when the page last came back into sight (the later). */
  readonly #from = new Map<string, number>();
  readonly #now: () => number;
  readonly #graceMs: number;

  constructor(now: () => number, graceMs: number = QUIET_GRACE_MS) {
    this.#now = now;
    this.#graceMs = graceMs;
  }

  /**
   * Records one reading: `answers` true ends any silence, false starts one when none is running. Returns whether a silence
   * has just begun, so the caller can arm a timer for the grace.
   */
  note(daemon: string, answers: boolean): boolean {
    if (answers) {
      this.#since.delete(daemon);
      this.#from.delete(daemon);
      return false;
    }
    if (this.#since.has(daemon)) return false;
    const at = this.#now();
    this.#since.set(daemon, at);
    this.#from.set(daemon, at);
    return true;
  }

  /** The silence of one computer, or `undefined` when it answers (or was never read). */
  of(daemon: string): Quiet | undefined {
    const since = this.#since.get(daemon);
    return since === undefined
      ? undefined
      : { since, long: this.#now() - (this.#from.get(daemon) ?? since) >= this.#graceMs };
  }

  /**
   * The page is in sight again after being away: every silence in progress starts its grace over from now (the page assumes the computer
   * answers until it has itself waited the whole grace). Returns the computers whose grace was restarted, so the caller can arm their timers.
   */
  resume(): readonly string[] {
    const at = this.#now();
    for (const daemon of this.#since.keys()) this.#from.set(daemon, at);
    return [...this.#since.keys()];
  }

  /** The milliseconds left of the grace for a silence that has begun (0 once long); `undefined` for none. */
  graceLeft(daemon: string): number | undefined {
    const since = this.#since.get(daemon);
    return since === undefined
      ? undefined
      : Math.max(0, this.#graceMs - (this.#now() - (this.#from.get(daemon) ?? since)));
  }

  /** A computer unpaired or replaced: its silence goes with it. */
  forget(daemon: string): void {
    this.#since.delete(daemon);
    this.#from.delete(daemon);
  }
}

/** The words for a moment: `5:41 PM` for today, with the day when it is another one. Local time of the reader. */
export function sinceWords(since: number, now: number): string {
  const at = new Date(since);
  const clock = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const today = new Date(now);
  const sameDay =
    at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate();
  return sameDay ? clock : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock}`;
}
