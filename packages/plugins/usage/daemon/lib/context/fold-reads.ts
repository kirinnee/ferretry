import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import type { Result } from '@ferretry/std';
import type { AnalyticsPricingRate, ContextMember } from '../../../contract/index.ts';
import { emptyFold, type FerretFold } from './fold-state.ts';
import { foldEvents } from './turn-fold.ts';
import type { RetentionStanding } from './retention.ts';

/** Where a ferret's fold is kept between answers. */
export interface FoldStore {
  read(ferret: string): Promise<FerretFold | undefined>;
  write(ferret: string, fold: FerretFold): Promise<void>;
}

type ConversationRefusal = { readonly code: string; readonly message: string };

export interface FoldReadsDeps {
  readonly events: (
    ferret: FerretId,
    options: ContextEventsOptions,
  ) => Promise<Result<ContextEventPage, ConversationRefusal>>;
  readonly store: FoldStore;
  readonly nowMs: () => number;
  readonly yieldToLoop: () => Promise<void>;
  /** The bytes one page of the Conversation read covers. */
  readonly pageBytes: number;
  readonly standing?: (ferret: string) => Promise<RetentionStanding>;
  readonly duringRead?: (ferret: string, work: () => Promise<Read>) => Promise<Read>;
}

/** The sentence for a refusal of the transcript read: why this ferret has no per-turn numbers. */
const refusalSentence = (refusal: ConversationRefusal): string => {
  switch (refusal.code) {
    case 'not_found':
      return 'It has no transcript yet that this daemon can prove is its own, so it has no per-turn numbers.';
    case 'unsupported':
      return 'Its harness keeps no transcript bytes to read per turn, so it has no per-turn numbers.';
    default:
      return 'Its transcript could not be read, so it has no per-turn numbers.';
  }
};

/** What one read may spend: bytes of transcript, and the clock time it must answer by. */
export interface Budget {
  bytes: number;
  readonly deadline: number;
}

/** What one ferret's read made of it. */
export interface Read {
  readonly fold: FerretFold;
  readonly status: ContextMember['status'];
  readonly note: string | undefined;
  /** Whether a limit (bytes or time) is why it is not whole. */
  readonly limited: boolean;
  /** No whole record advanced the cursor. Demand may retry after backoff; a worker must not requeue it. */
  readonly stalled?: boolean;
  /** Financial figures could not be computed exactly within the accounting bound; never serve the partial amounts. */
  readonly unavailable?: boolean;
  /** This ferret's inherited usage cannot be separated from its own; other members may still be read. */
  readonly ownershipUnknown?: boolean;
}

/** No self-scheduled retry: a later demand may try a stalled record again after this interval. */
export const STALLED_RETRY_MS = 60_000;
const KEPT_STALLS = 2_000;
const paused = (fold: FerretFold): Read => ({
  fold,
  status: 'partial',
  limited: false,
  stalled: true,
  note: 'Reading paused: the next transcript record is incomplete or too large. A later request retries after a minute.',
});

/**
 * THE ONE READER OF A FERRET'S FOLD: its cached fold, read on from where it stopped until the end of its transcript or a
 * limit. Everything that reads a transcript (the Context answer for any caller, the background reader of session spend)
 * comes through here, so there is one fold per ferret and one number.
 *
 * The work shared between callers is PER FERRET and carries nothing of any caller: who may see which ferret is decided by
 * each caller, on its own, when it assembles an answer from these folds. An answer is never shared.
 */
export class FoldReads {
  readonly #inflight = new Map<string, Promise<Read>>();
  readonly #stalled = new Map<string, { readonly at: number }>();

  constructor(private readonly deps: FoldReadsDeps) {}

  forget(ferret: string): void {
    this.#stalled.delete(ferret);
  }

  /** The same ferret read asked for while it is being read joins that read (and its budget), so a transcript is folded once at a time. */
  async read(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
  ): Promise<Read> {
    const work = () => this.#sharedRead(ferret, catalog, fresh, budget);
    return this.deps.duringRead === undefined ? await work() : await this.deps.duringRead(ferret, work);
  }

  async #sharedRead(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
  ): Promise<Read> {
    const absent = (): Read => ({
      fold: emptyFold(),
      status: 'unreadable',
      limited: false,
      unavailable: true,
      note: 'Usage is unavailable: the ferret was deleted or its committed retention standing cannot be read.',
    });
    if (this.deps.standing !== undefined && (await this.deps.standing(ferret)) !== 'present') return absent();
    const stalled = this.#stalled.get(ferret);
    if (!fresh && stalled !== undefined && this.deps.nowMs() - stalled.at < STALLED_RETRY_MS) {
      const read = paused((await this.deps.store.read(ferret)) ?? emptyFold());
      return this.deps.standing !== undefined && (await this.deps.standing(ferret)) !== 'present' ? absent() : read;
    }
    const key = `${ferret}:${String(fresh)}`;
    const joined = this.#inflight.get(key);
    if (joined !== undefined) {
      const read = await joined;
      return this.deps.standing !== undefined && (await this.deps.standing(ferret)) !== 'present' ? absent() : read;
    }
    const work = this.#read(ferret, catalog, fresh, budget)
      .then(read => {
        if (read.stalled) {
          this.#stalled.delete(ferret);
          this.#stalled.set(ferret, { at: this.deps.nowMs() });
          if (this.#stalled.size > KEPT_STALLS) this.#stalled.delete(this.#stalled.keys().next().value as string);
        } else this.#stalled.delete(ferret);
        return read;
      })
      .finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, work);
    const read = await work;
    if (this.deps.standing !== undefined && (await this.deps.standing(ferret)) !== 'present') return absent();
    return read;
  }

  /** One ferret: its cached fold, read on from where it stopped until its transcript's end or a limit. */
  async #read(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
  ): Promise<Read> {
    let fold = (fresh ? undefined : await this.deps.store.read(ferret)) ?? emptyFold();
    const unavailable = (): Read => ({
      fold,
      status: 'unreadable',
      limited: false,
      unavailable: true,
      note: 'Usage is unknown: an exact request identity or the bounded accounting index is unavailable. No partial financial figures are shown.',
    });
    if (fold.accountingOverflow) return unavailable();
    const unknown = (): Read => ({
      fold: emptyFold(),
      status: 'unreadable',
      limited: false,
      ownershipUnknown: true,
      note: `${fold.accountingDoubt ?? 'Usage ownership is unknown.'} Its financial figures are omitted.`,
    });
    if (fold.accountingDoubt !== undefined) return unknown();
    const exhausted = (): boolean => budget.bytes <= 0 || this.deps.nowMs() >= budget.deadline;
    let restarted = false;
    let progressed = false;
    try {
      for (;;) {
        if (exhausted())
          return {
            fold,
            status: 'partial',
            note: 'Not read to its end: the read limit was reached. Open Context again to read on.',
            limited: true,
          };
        const page = await this.deps.events(ferret, {
          from: fold.offset,
          maxBytes: this.deps.pageBytes,
          ...(fold.file === '' ? {} : { file: fold.file }),
          ...(fold.checkpoint === undefined ? {} : { checkpoint: fold.checkpoint }),
        });
        if (!page.ok) {
          // Another file than the cached offsets came from: read it from the start, once.
          if (page.error.code === 'log_cursor_stale' && !restarted) {
            restarted = true;
            fold = emptyFold();
            continue;
          }
          return { fold: emptyFold(), status: 'unreadable', note: refusalSentence(page.error), limited: false };
        }
        const read = page.value;
        const spendFromOffset = read.spendFromOffset;
        if (
          fold.offset > 0 &&
          (spendFromOffset !== fold.spendFromOffset || read.ownerCreatedAt !== fold.ownerCreatedAt) &&
          !restarted
        ) {
          restarted = true;
          fold = emptyFold();
          continue;
        }
        fold.spendFromOffset = spendFromOffset;
        fold.ownerCreatedAt = read.ownerCreatedAt;
        foldEvents(fold, read.events, catalog);
        const moved = read.end - read.from;
        budget.bytes -= moved;
        fold.offset = read.end;
        fold.file = read.file;
        fold.checkpoint = read.checkpoint;
        fold.size = read.size;
        progressed = progressed || moved > 0;
        if (fold.accountingOverflow) return unavailable();
        if (fold.accountingDoubt !== undefined) return unknown();
        if (read.end >= read.size)
          return {
            fold,
            status: 'read',
            limited: false,
            note:
              fold.carriedCalls === 0
                ? undefined
                : `${String(fold.carriedCalls)} earlier call${fold.carriedCalls === 1 ? '' : 's'} came with this conversation and ${fold.carriedCalls === 1 ? 'is' : 'are'} not counted as tokens or cost spent by this ferret.`,
          };
        if (moved === 0) return paused(fold);
        await this.deps.yieldToLoop();
      }
    } finally {
      if (progressed && !fold.accountingOverflow && fold.accountingDoubt === undefined)
        await this.deps.store.write(ferret, fold);
    }
  }
}
