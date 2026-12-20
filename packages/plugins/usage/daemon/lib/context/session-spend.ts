import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { AnalyticsPricingRate, SessionSpend } from '../../../contract/index.ts';
import { costOfFolds } from './figures.ts';
import type { Budget, FoldReads } from './fold-reads.ts';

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
  /** How long before a stopped ferret is looked at again, in ms (it may have been resumed). */
  recheckStoppedMs: 5 * 60_000,
  /** How long a ferret whose transcript could not be read is left alone, in ms. */
  retryMs: 60_000,
} as const;

export interface SessionSpendDeps {
  readonly pin?: (sessions: readonly string[]) => () => void;
  readonly reads: FoldReads;
  readonly list: () => Promise<readonly FerretSummary[]>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly nowMs: () => number;
  readonly yieldToLoop: () => Promise<void>;
}

interface Entry {
  readonly spend: SessionSpend;
  readonly checkedAt: number;
  readonly recheckMs: number;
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
  readonly #continuations = new Map<string, () => void>();
  #draining = false;
  #reading: { readonly session: string; cancelled: boolean } | undefined;

  constructor(private readonly deps: SessionSpendDeps) {}

  forget(session: string): void {
    this.#releaseContinuation(session);
    if (this.#reading?.session === session) this.#reading.cancelled = true;
    this.#entries.delete(session);
    this.#queue.delete(session);
  }

  spend(sessions: readonly string[]): ReadonlyMap<string, SessionSpend> {
    const now = this.deps.nowMs();
    const out = new Map<string, SessionSpend>();
    for (const session of sessions) {
      if (out.has(session)) continue;
      const entry = this.#entries.get(session);
      if (entry === undefined) {
        const queued = this.#enqueue(session);
        out.set(session, {
          status: 'pending',
          note: queued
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
      if (!ended) for (const session of this.#continuations.keys()) this.#releaseContinuation(session);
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
        const release = this.deps.pin?.(ordered);
        try {
          for (const session of ordered) {
            const running = states.get(session) !== undefined && states.get(session) !== 'stopped';
            await this.#one(session, catalog, running);
            await this.deps.yieldToLoop();
          }
        } finally {
          release?.();
        }
      }
      return true;
    } catch {
      // A reader that cannot read leaves every session as it was: they stay pending or as last read, never a wrong number.
      return false;
    }
  }

  async #one(session: string, catalog: readonly AnalyticsPricingRate[] | undefined, running: boolean): Promise<void> {
    this.#releaseContinuation(session);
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
    const reading = { session, cancelled: false };
    this.#reading = reading;
    const read = await this.deps.reads.read(session as FerretId, catalog, false, budget).catch(() => undefined);
    this.#reading = undefined;
    if (reading.cancelled || read === undefined) return;
    if (read.status === 'unreadable') {
      this.#remember(session, {
        spend: { status: 'unreadable', note: read.note ?? 'Its transcript could not be read.' },
        checkedAt,
        recheckMs,
      });
      return;
    }
    const { fold } = read;
    const whole = read.status === 'read';
    if (read.stalled) recheckMs = SPEND_LIMITS.retryMs;
    this.#remember(session, {
      spend: {
        status: whole ? 'read' : 'partial',
        ...(whole
          ? {}
          : {
              note: read.stalled
                ? (read.note ?? 'Reading paused at an incomplete or oversized record.')
                : `Read ${String(Math.min(99, Math.floor((fold.offset / Math.max(1, fold.size)) * 100)))}% of its transcript so far; the rest is being read.`,
            }),
        turns: fold.totals.turns,
        calls: fold.totals.calls,
        inputTokens: fold.totals.inCache + fold.totals.inNew,
        cachedInputTokens: fold.totals.inCache,
        outputTokens: fold.totals.out,
        cost: costOfFolds([fold]),
      },
      checkedAt,
      recheckMs,
    });
    // A bite that stopped short continues behind everything else asked for.
    if (!whole && read.limited && !read.stalled && this.#enqueue(session) && this.deps.pin !== undefined)
      this.#continuations.set(session, this.deps.pin([session]));
  }

  #releaseContinuation(session: string): void {
    const release = this.#continuations.get(session);
    this.#continuations.delete(session);
    release?.();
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
