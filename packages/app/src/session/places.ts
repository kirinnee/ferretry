/**
 * THE PLACES OF ONE PAGE. The relay gives a machine eight sessions, and a page with a chat open wants five: its requests, the
 * machine's news, the rows, and two EXTRAS a chat can do without for a while (the reply as it is typed, the shared message box).
 * Two pages want ten. Taken in any order, the second page was left without its rows: the chat stood still and said nothing.
 *
 * So the page orders its own dials. Pure bookkeeping, no dial and no knowledge of a carrier:
 * - an ESSENTIAL session is WANTED from its dial until it opens or its owner lets go, and for {@link PLACE_WAIT_MS} after the
 *   carrier dropped it (its owner dials again);
 * - an extra is not dialled while one is wanted, so after an outage or a reload every page takes its essentials first;
 * - an essential one the relay had no place for takes the place of an extra of THIS page. With none left to give, the page is
 *   CROWDED once that stood for {@link CROWDED_AFTER_MS}, and says so;
 * - an extra that found no place, or gave its own up, keeps every extra away for a pause, and then one asks at a time: the
 *   relay admits thirty dials a minute for one machine.
 */

/** How long a dropped essential session counts as wanted: above the longest wait of its owner between two dials (15 s). */
export const PLACE_WAIT_MS = 20_000;
/** How long the first extra of a page that just loaded waits for an essential session nobody has asked for yet. */
export const FIRST_ASK_MS = 3_000;
/** How long an essential session must be without a place before the page says that too many are open (the dials took 6 s). */
export const CROWDED_AFTER_MS = 4_000;
/** How long the extras stay away after the relay had no place for one, doubled each time up to the second number. */
export const EXTRAS_PAUSE_MS = 30_000;
export const EXTRAS_PAUSE_MAX_MS = 60_000;
/** How long a page whose requests found no place waits before a read asks again. */
export const READS_PAUSE_MS = 10_000;
const LOOK_MS = 1_000;

/** An extra stream's own place in the order. */
export interface ExtraPlace {
  /** The relay had no place for it. */
  refused(): void;
  opened(): void;
  /** It ended, or stopped waiting. */
  done(): void;
}

export interface ExtraRequest {
  /** Dial now. */
  readonly run: () => void;
  /** End: another session needs the place. */
  readonly give: () => void;
  /** Not now. Absent, the extra waits for its turn instead. */
  readonly deny?: () => void;
}

export class Places {
  /** Essential sessions that are not open, each with the time until which that counts. */
  readonly #wanted = new Map<string, number>();
  readonly #unasked: Set<string>;
  /** The ones the relay refused for want of a place, each with when. */
  readonly #refused = new Map<string, number>();
  /** The extras that were let through, oldest first. */
  readonly #extras = new Set<ExtraRequest>();
  readonly #waiting = new Set<ExtraRequest>();
  readonly #listeners = new Set<() => void>();
  #crowded = false;
  #short = false;
  #refusedSince: number | undefined;
  #pauseMs = 0;
  #pausedUntil = 0;
  /** The one extra that asks after a pause. */
  #trying: ExtraRequest | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** @param unasked - the essential sessions a page asks for by itself, but perhaps later than for its first extra. */
  constructor(
    unasked: readonly string[],
    private readonly now: () => number = Date.now,
  ) {
    this.#unasked = new Set(unasked);
  }

  /** Too many pages of this machine are open for this one to have what it needs. */
  get crowded(): boolean {
    return this.#crowded;
  }

  /** An essential session was refused for want of a place: the machine answers, whatever this page can not reach. */
  get short(): boolean {
    return this.#short;
  }

  /** Told when {@link crowded} or {@link short} changes. */
  onCrowded(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** An essential session is being dialled, or the carrier just dropped it. */
  want(key: string): void {
    this.#unasked.delete(key);
    this.#wanted.set(key, this.now() + PLACE_WAIT_MS);
    this.#look();
  }

  /** It opened, or nobody wants it any more. */
  settled(key: string): void {
    this.#wanted.delete(key);
    this.#look();
  }

  /** The carrier dropped an essential session, or could not reach the machine: what the relay said about places is over. */
  dropped(key: string): void {
    this.#refused.delete(key);
    this.want(key);
  }

  /** The relay had no place for an essential session: `true` when an extra gave its own up, so a dial now can find one. */
  refused(key: string): boolean {
    this.#wanted.set(key, this.now() + PLACE_WAIT_MS);
    if (this.give()) return true;
    this.#refused.set(key, this.now());
    this.#look();
    return false;
  }

  /** Whether the relay had no place for `key` so short ago that asking again is only one more dial. */
  justRefused(key: string): boolean {
    const at = this.#refused.get(key);
    return at !== undefined && this.now() - at < READS_PAUSE_MS;
  }

  /** One extra gives its place up, for any session that found none; `false` when no extra holds one. */
  give(): boolean {
    const [extra] = this.#extras;
    if (extra === undefined) return false;
    this.#done(extra);
    this.#pause();
    extra.give();
    return true;
  }

  extra(request: ExtraRequest): ExtraPlace {
    for (const key of this.#unasked) this.#wanted.set(key, this.now() + FIRST_ASK_MS);
    this.#unasked.clear();
    // Those that wait go first: one that may not wait is never let in beside them.
    this.#look();
    if (request.deny !== undefined && !this.#open()) request.deny();
    else {
      this.#waiting.add(request);
      this.#look();
    }
    return {
      refused: () => {
        this.#done(request);
        this.#pause();
        this.#look();
      },
      opened: () => {
        this.#pauseMs = 0;
        this.#trying = undefined;
        this.#look();
      },
      done: () => {
        this.#done(request);
        this.#look();
      },
    };
  }

  stop(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#waiting.clear();
    this.#wanted.clear();
    this.#refused.clear();
  }

  #done(request: ExtraRequest): void {
    this.#extras.delete(request);
    this.#waiting.delete(request);
    if (this.#trying === request) this.#trying = undefined;
  }

  /** Two extras refused together are one refusal: the pause that runs is not made longer. */
  #pause(): void {
    if (this.now() < this.#pausedUntil) return;
    this.#pauseMs = Math.min(EXTRAS_PAUSE_MAX_MS, Math.max(EXTRAS_PAUSE_MS, this.#pauseMs * 2));
    this.#pausedUntil = this.now() + this.#pauseMs;
  }

  /** Whether an extra may dial now. */
  #open(): boolean {
    return this.#wanted.size === 0 && this.now() >= this.#pausedUntil && this.#trying === undefined;
  }

  #look(): void {
    const now = this.now();
    for (const [key, until] of this.#wanted) if (until <= now) this.#wanted.delete(key);
    for (const key of this.#refused.keys()) if (!this.#wanted.has(key)) this.#refused.delete(key);
    this.#refusedSince = this.#refused.size === 0 ? undefined : (this.#refusedSince ?? now);
    const crowded = this.#refusedSince !== undefined && now - this.#refusedSince >= CROWDED_AFTER_MS;
    for (const request of [...this.#waiting]) {
      if (!this.#open()) break;
      this.#waiting.delete(request);
      this.#extras.add(request);
      if (this.#pauseMs > 0) this.#trying = request;
      request.run();
    }
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    // Only what time alone can change needs a clock: a wait that nobody ends, and how long the page has been crowded.
    this.#timer =
      this.#refused.size > 0 || (this.#waiting.size > 0 && this.#trying === undefined)
        ? setTimeout(() => this.#look(), LOOK_MS)
        : undefined;
    const short = this.#refused.size > 0;
    if (crowded === this.#crowded && short === this.#short) return;
    this.#crowded = crowded;
    this.#short = short;
    for (const listener of [...this.#listeners]) listener();
  }
}
