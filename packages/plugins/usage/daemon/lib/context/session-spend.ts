import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { AnalyticsPricingRate, SessionSpend } from '../../../contract/index.ts';
import type { WholeSpend } from '../analytics/spend-fold.ts';
import { costOfFolds } from './figures.ts';
import { type Budget, type FoldReads, HISTORY_NOT_KNOWN } from './fold-reads.ts';
import type { FerretFold } from './fold-state.ts';

/**
 * THE LIMITS OF SESSION SPEND. A list can ask for 300+ sessions whose transcripts are hundreds of MB, so the answer never
 * waits for one: it is read from memory, and the transcripts are read afterwards by ONE background reader that takes a bounded
 * bite of one ferret at a time. Set here and nowhere else.
 */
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
  /** A ferret the figures watch says moved is read again after this long at the soonest (the daemon says so at most every 2.5 s), in ms. */
  movedRecheckMs: 2_500,
  /** How long before a stopped ferret is looked at again, in ms (it may have been resumed). */
  recheckStoppedMs: 5 * 60_000,
  /** How long a ferret whose transcript could not be read is left alone, in ms. */
  retryMs: 60_000,
  /** Bites {@link SessionSpendReader.readWhole} takes at one ferret before it says the transcript is not read to its end. */
  wholeRounds: 128,
} as const;

export interface SessionSpendDeps {
  readonly reads: FoldReads;
  readonly list: () => Promise<readonly FerretSummary[]>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly nowMs: () => number;
  readonly yieldToLoop: () => Promise<void>;
  /** Whether a ferret's figures come from its tool's usage report (which counts no prompts). */
  readonly toolReport?: (session: string) => boolean;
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
  /** The one model every request ran on, when the cells still on record account for every request (`undefined` otherwise). */
  readonly model?: string;
  readonly spend: SessionSpend;
  readonly checkedAt: number;
  readonly recheckMs: number;
  /** Read to the END of what there is to read (whatever else makes the figures a floor): a finished ferret is then not read again. */
  readonly toEnd?: boolean;
  /** The fold is a tool's usage report (its prompts are not counted: the fold opens one turn for the whole report). */
  readonly toolReport?: boolean;
  /** The read paused at a record that is not whole (a last line still being written, or too large): what came before is counted. */
  readonly paused?: boolean;
}

/**
 * What every session has spent, for a list. {@link SessionSpendReader.spend} is memory only and returns at once with one entry
 * per session asked: the figures of the last background read, or `pending` for a session not read yet. It queues what is
 * missing or may have grown; the background reader reads it through the SAME {@link FoldReads} and the SAME arithmetic
 * ({@link costOfFolds}) as the Context view, so both show one number.
 */
/** The one model the cost cells name, when the cells hold every call of the fold; else `{}`. */
function modelOn(fold: Pick<FerretFold, 'windows' | 'totals'>): { readonly model?: string } {
  const models = new Set<string>();
  let calls = 0;
  for (const [key, cell] of Object.entries(fold.windows)) {
    models.add(key.split('|').slice(2).join('|'));
    calls += cell.calls;
  }
  const [only] = models;
  return models.size === 1 && only !== undefined && only !== '' && calls === fold.totals.calls ? { model: only } : {};
}

export class SessionSpendReader {
  readonly #entries = new Map<string, Entry>();
  readonly #queue = new Set<string>();
  #draining = false;
  readonly #reading = new Set<{ readonly session: string; invalidated: boolean }>();

  constructor(private readonly deps: SessionSpendDeps) {
    deps.reads.onInvalidated?.(session => {
      this.#entries.delete(session);
      for (const reading of this.#reading) if (reading.session === session) reading.invalidated = true;
    });
  }

  /**
   * `generations` is the generation of each session's launch evidence NOW (the cost route reads it from Ferrets with every
   * ask). A cached entry read under another generation is dropped on the spot and a read is queued at once, and until it lands
   * the session is `pending`: figures read before a fresh relaunch are never served as complete, whatever the old recheck
   * deadline said. Left out, entries are served as read.
   */
  spend(sessions: readonly string[], generations?: ReadonlyMap<string, string>): ReadonlyMap<string, SessionSpend> {
    const now = this.deps.nowMs();
    const out = new Map<string, SessionSpend>();
    for (const session of sessions) {
      if (out.has(session)) continue;
      let entry = this.#entries.get(session);
      const generation = generations?.get(session);
      const changed = entry?.generation !== undefined && generation !== undefined && entry.generation !== generation;
      if (changed) {
        this.#entries.delete(session);
        for (const reading of this.#reading) if (reading.session === session) reading.invalidated = true;
        entry = undefined;
      }
      if (entry === undefined) {
        const queued = this.#enqueue(session);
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
      const wait = entry.spend.status === 'unreadable' ? SPEND_LIMITS.retryMs : entry.recheckMs;
      if (now - entry.checkedAt >= wait) this.#enqueue(session);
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

  /**
   * {@link SessionSpendReader.peek}, with what {@link SessionSpendReader.readWhole} also tells of a finished read: the one model, whether the
   * read went to the END of what there is (a floor, not an unfinished read), a pause at a record that is not whole, and a tool's usage
   * report. Memory only, like `peek`: a running ferret and an ended one are then made into a row by the SAME rule.
   */
  peekWhole(sessions: readonly string[], generations?: ReadonlyMap<string, string>): ReadonlyMap<string, WholeSpend> {
    const out = new Map<string, WholeSpend>();
    for (const [session, spend] of this.peek(sessions, generations)) {
      const entry = this.#entries.get(session);
      // Only the entry's own figures carry its extras; a placeholder ('not read yet') carries none.
      if (entry === undefined || entry.spend !== spend) {
        out.set(session, { spend, model: undefined });
        continue;
      }
      out.set(session, {
        spend,
        model: entry.model,
        ...(entry.toEnd === true || entry.paused === true ? { toEnd: true } : {}),
        ...(entry.paused === true ? { again: true } : {}),
        ...(entry.toolReport === true ? { toolReport: true } : {}),
      });
    }
    return out;
  }

  /** The cost cells of a session as last read (memory only, nothing is queued); `undefined` when it has not been read. */
  windowsOf(session: string): SessionWindows | undefined {
    return this.#entries.get(session)?.windows;
  }

  /**
   * What a session spent, read to its END now and not by the background reader's queue: the Insights index asks this of a finished
   * ferret, once, and wants a figure or a refusal, never a 'not read yet'. It takes the same bites with the same fold as the
   * background reader and so counts the same number; a transcript that cannot be read to its end in {@link SPEND_LIMITS}.wholeRounds
   * bites is `partial`, which the index refuses to store as a total. `catalog` is the price list the row is signed with, so its
   * dollars are made with that very list: a fold held in memory that was priced with another one is read again from its start.
   */
  async readWhole(session: string, catalog: readonly AnalyticsPricingRate[]): Promise<WholeSpend> {
    const otherwise = async (): Promise<boolean> => await this.deps.reads.pricedOtherwise(session as FerretId, catalog);
    if (await otherwise()) this.deps.reads.forget(session);
    const read = await this.#toItsEnd(session, catalog);
    // Another reader was in the middle of this ferret with another list: no figure this time, never one signed with the wrong list.
    return (await otherwise())
      ? { spend: { status: 'unreadable', note: 'The price list changed while it was read.' }, model: undefined }
      : read;
  }

  async #toItsEnd(session: string, catalog: readonly AnalyticsPricingRate[]): Promise<WholeSpend> {
    let last = -1;
    for (let round = 0; round < SPEND_LIMITS.wholeRounds; round += 1) {
      await this.#one(session, catalog, false, false);
      const entry = this.#entries.get(session);
      if (entry === undefined)
        return {
          spend: { status: 'unreadable', note: 'Its transcript was changed while it was read.' },
          model: undefined,
        };
      if (entry.spend.status !== 'partial')
        return { spend: entry.spend, model: entry.model, ...(entry.toolReport === true ? { toolReport: true } : {}) };
      // Read to its end, though a floor: no more bites make it exact.
      if (entry.toEnd === true)
        return {
          spend: entry.spend,
          model: entry.model,
          toEnd: true,
          ...(entry.toolReport === true ? { toolReport: true } : {}),
        };
      // A pause at a record that is not whole (the last line may arrive a moment later): what was read is a floor, and it is read again.
      if (entry.paused === true)
        return {
          spend: entry.spend,
          model: entry.model,
          toEnd: true,
          again: true,
          ...(entry.toolReport === true ? { toolReport: true } : {}),
        };
      const at = entry.offset ?? 0;
      if (at <= last) return { spend: entry.spend, model: entry.model };
      last = at;
    }
    const entry = this.#entries.get(session);
    return { spend: entry?.spend ?? { status: 'unreadable', note: 'Not read to its end.' }, model: undefined };
  }

  /**
   * A page was told this ferret MOVED (its transcript grew, or its state changed): the figure held for it is older than the news, so
   * the next ask reads it again once 2.5 s have passed since the last read (one read per ferret per 2.5 s at most, however
   * many pages ask), not after the running ferret's own re-check time. Nothing is read here.
   */
  stale(session: string): void {
    const entry = this.#entries.get(session);
    if (entry !== undefined)
      this.#entries.set(session, { ...entry, recheckMs: Math.min(entry.recheckMs, SPEND_LIMITS.movedRecheckMs) });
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

  #enqueue(session: string): boolean {
    if (this.#queue.has(session)) return true;
    if (this.#queue.size >= SPEND_LIMITS.queued) return false;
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

  /** Whether the queue was worked to its end; `false` when something unexpected stopped it. */
  async #drain(): Promise<boolean> {
    try {
      await this.deps.yieldToLoop();
      while (this.#queue.size > 0) {
        const batch = [...this.#queue];
        this.#queue.clear();
        const states = new Map((await this.deps.list().catch(() => [])).map(f => [f.id as string, f.state]));
        // Ferrets still running first: their figures are the ones changing.
        const ordered = [...batch].sort(
          (a, b) =>
            Number(states.get(a) === undefined || states.get(a) === 'stopped') -
            Number(states.get(b) === undefined || states.get(b) === 'stopped'),
        );
        const catalog = await this.deps.rates().catch(() => undefined);
        {
          for (const session of ordered) {
            const running = states.get(session) !== undefined && states.get(session) !== 'stopped';
            await this.#one(session, catalog, running);
            await this.deps.yieldToLoop();
          }
        }
      }
      return true;
    } catch {
      // A reader that cannot read leaves every session as it was: they stay pending or as last read, never a wrong number.
      return false;
    }
  }

  async #one(
    session: string,
    catalog: readonly AnalyticsPricingRate[] | undefined,
    running: boolean,
    again = true,
  ): Promise<void> {
    const checkedAt = this.deps.nowMs();
    let recheckMs = running ? SPEND_LIMITS.recheckRunningMs : SPEND_LIMITS.recheckStoppedMs;
    if (catalog === undefined) {
      if (!this.#entries.has(session))
        this.#remember(session, {
          spend: { status: 'pending', note: 'Not read yet: the price list could not be read; it is asked again.' },
          checkedAt,
          recheckMs: 0,
        });
      return;
    }
    const budget: Budget = { bytes: SPEND_LIMITS.passBytes, deadline: checkedAt + SPEND_LIMITS.passMs };
    const reading = { session, invalidated: false };
    this.#reading.add(reading);
    const read = await this.deps.reads.read(session as FerretId, catalog, false, budget).catch(() => undefined);
    this.#reading.delete(reading);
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
    this.#remember(session, {
      ...(read.generation === undefined ? {} : { generation: read.generation }),
      offset: fold.offset,
      ...modelOn(fold),
      windows: {
        windows: fold.windows,
        ...(fold.windowsEvictedThrough === undefined ? {} : { evictedThrough: fold.windowsEvictedThrough }),
      },
      spend: {
        status: whole ? 'read' : 'partial',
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
      ...(this.deps.toolReport?.(session) === true ? { toolReport: true } : {}),
      ...(read.stalled === true && fold.offset > 0 ? { paused: true } : {}),
      // READ TO ITS END, though a floor, but never while the launch history was not known: that read must be made again.
      toEnd:
        whole ||
        (!read.limited &&
          !read.stalled &&
          !lostProgress &&
          fold.offset >= fold.size &&
          !HISTORY_NOT_KNOWN.has(fold.launchesWhy ?? '')),
    });
    // A bite that stopped short continues behind everything else asked for.
    if (again && !whole && read.limited && !read.stalled && progressed) this.#enqueue(session);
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
