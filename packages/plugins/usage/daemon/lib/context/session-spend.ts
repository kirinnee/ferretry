import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { AnalyticsPricingRate, SessionSpend, SessionSpendOptions } from '../../../contract/index.ts';
import { costOfFolds } from './figures.ts';
import { type Budget, type FoldReads, HISTORY_NOT_KNOWN, isSettledFloor } from './fold-reads.ts';
import type { FerretFold } from './fold-state.ts';

/**
 * THE LIMITS OF SESSION SPEND. A list can ask for 300+ sessions whose transcripts are hundreds of MB, so the answer never
 * waits for one: it is read from memory, and the transcripts are read afterwards by ONE background reader that takes a bounded
 * bite of one ferret at a time. Set here and nowhere else.
 */
/** How many reads pass before the roster and the price list are asked again. */
const DRAIN_REFRESH = 10;
/** A figure asked for FIRST goes ahead of the others only when it is older than this (see {@link SessionSpendOptions}). */
const FIRST_AFTER_MS = 30_000;
/** How long after the money look last asked for a session it still counts as running. */
const MONEY_LOOK_MS = 60_000;
export const SPEND_LIMITS = {
  /** Sessions whose figures are kept in memory (the oldest asked for goes first). */
  kept: 2_000,
  /** Sessions waiting for the background reader; one more is told so and asked again on the next call. */
  queued: 2_048,
  /** Bytes of ONE ferret the reader folds before it moves on to the next (it comes back to it). */
  passBytes: 32 * 1024 * 1024,
  /** Milliseconds the reader spends on ONE ferret before it moves on. */
  passMs: 3_000,
  /** How long before a ferret that is running is looked at again for growth, in ms. */
  recheckRunningMs: 10_000,
  /** How long before a stopped ferret is looked at again, in ms (it may have been resumed). */
  recheckStoppedMs: 5 * 60_000,
  /** How long a ferret whose transcript could not be read is left alone, in ms. */
  retryMs: 60_000,
} as const;

export interface SessionSpendDeps {
  readonly reads: FoldReads;
  readonly list: () => Promise<readonly FerretSummary[]>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly nowMs: () => number;
  readonly yieldToLoop: () => Promise<void>;
}

/** What one session spent, by 15-minute bucket and model (see `FerretFold.windows`), as last read. */
export interface SessionWindows {
  readonly windows: FerretFold['windows'];
  /** The newest bucket whose cells were dropped at the cell cap (see `FerretFold.windowsEvictedThrough`). */
  readonly evictedThrough?: number;
}

interface Entry {
  /** The generation of the launch evidence the figures were read under (see `generationKey`). */
  readonly generation?: string;
  readonly offset?: number;
  readonly windows?: SessionWindows;
  readonly spend: SessionSpend;
  readonly checkedAt: number;
  readonly recheckMs: number;
  /** Read to the END of what there is to read (whatever else makes the figures a floor): a finished ferret is then not read again. */
  readonly toEnd?: boolean;
}

/**
 * What every session has spent, for a list. {@link SessionSpendReader.spend} is memory only and returns at once with one entry
 * per session asked: the figures of the last background read, or `pending` for a session not read yet. It queues what is
 * missing or may have grown; the background reader reads it through the SAME {@link FoldReads} and the SAME arithmetic
 * ({@link costOfFolds}) as the Context view, so both show one number.
 */
export class SessionSpendReader {
  readonly #entries = new Map<string, Entry>();
  readonly #queue = new Set<string>();
  /** Queued sessions that a caller asked for FIRST (see {@link SessionSpendOptions}); read before every other one. */
  readonly #first = new Set<string>();
  /** When a caller last asked for a session FIRST: such a session counts as RUNNING whatever the roster says (see `#next`). */
  readonly #moneyLook = new Map<string, number>();
  #draining = false;
  #reading: { readonly session: string; invalidated: boolean } | undefined;

  constructor(private readonly deps: SessionSpendDeps) {
    deps.reads.onInvalidated?.(session => {
      this.#entries.delete(session);
      if (this.#reading?.session === session) this.#reading.invalidated = true;
    });
  }

  /**
   * `generations` is the generation of each session's launch evidence NOW (the cost route reads it from Ferrets with every
   * ask). A cached entry read under another generation is dropped on the spot and a read is queued at once, and until it lands
   * the session is `pending`: figures read before a fresh relaunch are never served as complete, whatever the old recheck
   * deadline said. Left out, entries are served as read.
   */
  spend(
    sessions: readonly string[],
    generations?: ReadonlyMap<string, string>,
    options?: SessionSpendOptions,
  ): ReadonlyMap<string, SessionSpend> {
    const now = this.deps.nowMs();
    const asked = options?.first === true;
    if (asked) for (const session of sessions) this.#moneyLook.set(session, now);
    if (this.#moneyLook.size > SPEND_LIMITS.kept)
      for (const [session, at] of this.#moneyLook) if (now - at > MONEY_LOOK_MS) this.#moneyLook.delete(session);
    const out = new Map<string, SessionSpend>();
    for (const session of sessions) {
      if (out.has(session)) continue;
      let entry = this.#entries.get(session);
      const generation = generations?.get(session);
      const changed = entry?.generation !== undefined && generation !== undefined && entry.generation !== generation;
      if (changed) {
        this.#entries.delete(session);
        if (this.#reading?.session === session) this.#reading.invalidated = true;
        entry = undefined;
      }
      if (entry === undefined) {
        const queued = this.#enqueue(session, asked);
        out.set(session, {
          status: 'pending',
          note: changed
            ? 'Not read yet: this ferret was launched again, so its figures are being read again.'
            : queued
              ? 'Not read yet: its transcript is queued for the background reader.'
              : 'Not read yet: the background reader is full; it is asked again on the next call.',
        });
        continue;
      }
      // Most recently asked last, so the ones nobody asks for any more are the ones forgotten.
      this.#entries.delete(session);
      this.#entries.set(session, entry);
      out.set(session, entry.spend);
      const wait =
        entry.spend.status === 'unreadable'
          ? SPEND_LIMITS.retryMs
          : asked
            ? Math.min(entry.recheckMs, SPEND_LIMITS.recheckRunningMs)
            : entry.recheckMs;
      // First only when the figure is already older than `FIRST_AFTER_MS`: a fresh one stands in the ordinary order, so lists, pages and the
      // login budgets do not pay for a figure that is still good.
      // A time that lies in the FUTURE is old: a clock set back must not freeze a figure until it has caught up.
      const ageMs = now < entry.checkedAt ? Number.POSITIVE_INFINITY : now - entry.checkedAt;
      if (ageMs >= wait) this.#enqueue(session, asked && ageMs > FIRST_AFTER_MS);
    }
    this.#kick();
    return out;
  }

  /**
   * What each session has spent as LAST READ, and nothing more: no read is queued, no entry is touched, no clock is read. This is
   * what a poll that must never cause a transcript read asks (Insights' running ferrets). A session not read yet, or read under
   * another launch than `generations` names, is `pending` with its sentence: never a figure from before a relaunch, never a 0.
   */
  peek(sessions: readonly string[], generations?: ReadonlyMap<string, string>): ReadonlyMap<string, SessionSpend> {
    const out = new Map<string, SessionSpend>();
    for (const session of sessions) {
      if (out.has(session)) continue;
      const entry = this.#entries.get(session);
      const generation = generations?.get(session);
      if (entry === undefined)
        out.set(session, { status: 'pending', note: 'Not read yet: nothing has asked for its transcript.' });
      else if (entry.generation !== undefined && generation !== undefined && entry.generation !== generation)
        out.set(session, {
          status: 'pending',
          note: 'Not read yet: this ferret was launched again, so its figures are being read again.',
        });
      else out.set(session, entry.spend);
    }
    return out;
  }

  /** The cost cells of a session as last read (memory only, nothing is queued); `undefined` when it has not been read. */
  windowsOf(session: string): SessionWindows | undefined {
    return this.#entries.get(session)?.windows;
  }

  /** When the read the cells of a session come from BEGAN (epoch ms); `undefined` when it has not been read. */
  readAtOf(session: string): number | undefined {
    return this.#entries.get(session)?.checkedAt;
  }

  /**
   * Whether the last read went to the END of what there is to read. Two different things: READ TO ITS END, and EXACT. A cache write
   * with no split by lifetime, or a record that could not be read, makes the figures a floor for good; it does not make the read
   * unfinished.
   */
  reachedEndOf(session: string): boolean {
    return this.#entries.get(session)?.toEnd === true;
  }

  /** Whether a session is waiting for, or being read by, the background reader. */
  get busy(): boolean {
    return this.#draining || this.#queue.size > 0;
  }

  #enqueue(session: string, first = false): boolean {
    // Asked for FIRST while it already waits: it moves up, never is lost or queued twice.
    if (first && this.#queue.has(session)) this.#first.add(session);
    if (this.#queue.has(session)) return true;
    if (this.#queue.size >= SPEND_LIMITS.queued) {
      // A full queue of lists turns a loop's member away like any other, and its figure then goes old: asked for FIRST it pushes out the
      // LAST one that is not (that one is asked for again by the next call that wants it).
      let last: string | undefined;
      if (first) for (const waiting of this.#queue) if (!this.#first.has(waiting)) last = waiting;
      if (last === undefined) return false;
      this.#queue.delete(last);
    }
    if (first) this.#first.add(session);
    this.#queue.add(session);
    return true;
  }

  #kick(): void {
    if (this.#draining || this.#queue.size === 0) return;
    this.#draining = true;
    // The first thing the reader does is give way, so the call that woke it has returned before it reads anything.
    void this.#drain().then(ended => {
      this.#draining = false;
      // A drain that failed does not start itself again (a loop that cannot give way would spin): the next call does.
      if (ended && this.#queue.size > 0) this.#kick();
    });
  }

  /**
   * Who is read next: ferrets that RUN first (their figures are the ones changing), the one read longest ago first; but every fourth pick
   * is the oldest of everybody, so a steady stream of running ferrets never starves the rest.
   */
  #next(running: (session: string) => boolean, picks: number): string {
    const readAt = (session: string): number => this.#entries.get(session)?.checkedAt ?? Number.NEGATIVE_INFINITY;
    const oldest = (list: readonly string[]): string =>
      list.reduce((best, each) => (readAt(each) < readAt(best) ? each : best));
    const queued = [...this.#queue];
    // Every fourth pick is for everybody, so what is asked for first never starves the rest (nor the running ones the stopped).
    if (picks % 4 === 3) return oldest(queued);
    const asked = queued.filter(session => this.#first.has(session));
    const live = queued.filter(running);
    return asked.length > 0 ? oldest(asked) : live.length === 0 ? oldest(queued) : oldest(live);
  }

  /** Whether the queue was worked to its end; `false` when something unexpected stopped it. */
  async #drain(): Promise<boolean> {
    try {
      await this.deps.yieldToLoop();
      // The NEXT ferret is picked anew each time, never from a batch taken at the start: a ferret that runs and is asked for while three
      // hundred stopped ones are queued is read within a few picks, not after all of them (a figure of a running ferret must not age).
      let picks = 0;
      let states = new Map<string, string>();
      let catalog: readonly AnalyticsPricingRate[] | undefined;
      while (this.#queue.size > 0) {
        if (picks % DRAIN_REFRESH === 0) {
          states = new Map((await this.deps.list().catch(() => [])).map(f => [f.id as string, f.state]));
          catalog = await this.deps.rates().catch(() => undefined);
        }
        const running = (session: string): boolean =>
          states.get(session) !== undefined && states.get(session) !== 'stopped';
        const session = this.#next(running, picks);
        // What the money look asks for counts as RUNNING whatever the roster (read only every few picks) says: a member that started
        // since is never taken for a stopped ferret and left for minutes.
        const live =
          running(session) ||
          this.#first.has(session) ||
          this.deps.nowMs() - (this.#moneyLook.get(session) ?? Number.NEGATIVE_INFINITY) <= MONEY_LOOK_MS;
        this.#queue.delete(session);
        this.#first.delete(session);
        picks += 1;
        await this.#one(session, catalog, live);
        await this.deps.yieldToLoop();
      }
      return true;
    } catch {
      // A reader that cannot read leaves every session as it was: they stay pending or as last read, never a wrong number.
      return false;
    }
  }

  async #one(session: string, catalog: readonly AnalyticsPricingRate[] | undefined, running: boolean): Promise<void> {
    const checkedAt = this.deps.nowMs();
    let recheckMs = running ? SPEND_LIMITS.recheckRunningMs : SPEND_LIMITS.recheckStoppedMs;
    if (catalog === undefined) {
      const known = this.#entries.get(session);
      if (known === undefined)
        this.#remember(session, {
          spend: {
            status: 'pending',
            note: 'Not read yet: the price list could not be read; it is asked again.',
            incompleteBecause: 'price-list',
          },
          checkedAt,
          recheckMs: 0,
        });
      // A figure already read stays as it was, with its OWN old time (never made to look fresh, never changed): it says only why it is old,
      // so whoever limits money by it can say so. It is asked again at the next call.
      else if ('cost' in known.spend && known.spend.incompleteBecause === undefined)
        this.#remember(session, { ...known, spend: { ...known.spend, incompleteBecause: 'price-list' } });
      return;
    }
    const budget: Budget = { bytes: SPEND_LIMITS.passBytes, deadline: checkedAt + SPEND_LIMITS.passMs };
    const reading = { session, invalidated: false };
    this.#reading = reading;
    const read = await this.deps.reads.read(session as FerretId, catalog, false, budget).catch(() => undefined);
    this.#reading = undefined;
    if (read === undefined) {
      this.#entries.delete(session);
      return;
    }
    if (read.status === 'unreadable') {
      this.#remember(session, {
        spend: { status: 'unreadable', note: read.note ?? 'Its transcript could not be read.' },
        checkedAt,
        recheckMs,
      });
      return;
    }
    // A late result from before an observed rewrite must never repopulate the old financial snapshot.
    if (reading.invalidated) return;
    const { fold } = read;
    const whole = read.status === 'read';
    const progressed = fold.offset > (this.#entries.get(session)?.offset ?? 0);
    const lostProgress = !whole && read.limited && !progressed;
    if (read.stalled || lostProgress) recheckMs = SPEND_LIMITS.retryMs;
    // READ TO ITS END, though a floor, but never while the launch history was not known: that read must be made again.
    const toEnd =
      whole ||
      (!read.limited &&
        !read.stalled &&
        !lostProgress &&
        fold.offset >= fold.size &&
        !HISTORY_NOT_KNOWN.has(fold.launchesWhy ?? ''));
    this.#remember(session, {
      ...(read.generation === undefined ? {} : { generation: read.generation }),
      offset: fold.offset,
      windows: {
        windows: fold.windows,
        ...(fold.windowsEvictedThrough === undefined ? {} : { evictedThrough: fold.windowsEvictedThrough }),
      },
      spend: {
        status: whole ? 'read' : 'partial',
        readAtMs: checkedAt,
        ...(!whole && toEnd && isSettledFloor(fold.launchesWhy)
          ? { incompleteBecause: 'earlier-conversation' as const }
          : {}),
        ...(whole
          ? {}
          : {
              note: lostProgress
                ? 'Reading paused: the bounded cache could not retain forward progress. Figures are a floor; later demand may retry.'
                : read.stalled || fold.incompleteUsage || fold.launchesWhy !== undefined
                  ? (read.note ?? 'Reading paused at an incomplete or oversized record.')
                  : `Read ${String(Math.min(99, Math.floor((fold.offset / Math.max(1, fold.size)) * 100)))}% of its transcript so far; the rest is being read.`,
            }),
        turns: fold.totals.turns,
        calls: fold.totals.calls,
        inputTokens: fold.totals.inCache + fold.totals.inNew,
        cachedInputTokens: fold.totals.inCache,
        ...(fold.totals.inWrite === undefined ? {} : { cacheWriteInputTokens: fold.totals.inWrite }),
        outputTokens: fold.totals.out,
        cost: costOfFolds([fold]),
      },
      checkedAt,
      recheckMs,
      // READ TO ITS END, though a floor, but never while the launch history was not known: that read must be made again.
      toEnd:
        whole ||
        (!read.limited &&
          !read.stalled &&
          !lostProgress &&
          fold.offset >= fold.size &&
          !HISTORY_NOT_KNOWN.has(fold.launchesWhy ?? '')),
    });
    // A member the money look asks for stays FIRST until its reading is finished: behind the others each bite of a long conversation would
    // wait again and the figure would be old (and the loop stopped) before the last bite.
    if (!whole && read.limited && !read.stalled && progressed)
      this.#enqueue(
        session,
        this.deps.nowMs() - (this.#moneyLook.get(session) ?? Number.NEGATIVE_INFINITY) <= MONEY_LOOK_MS,
      );
  }

  #remember(session: string, entry: Entry): void {
    this.#entries.delete(session);
    this.#entries.set(session, entry);
    while (this.#entries.size > SPEND_LIMITS.kept) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }
}
