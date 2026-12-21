import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import type { Result } from '@ferretry/std';
import type { AnalyticsPricingRate, ContextMember } from '../../../contract/index.ts';
import { emptyFold, type FerretFold, type FoldSnapshot, hasIncompleteUsage, snapshotFold } from './fold-state.ts';
import { foldEvents } from './turn-fold.ts';

/** The one bounded, disposable in-memory cache shared by both consumers. */
export interface FoldStore {
  read(ferret: string): Promise<FerretFold | undefined>;
  write(ferret: string, fold: FerretFold): Promise<void | boolean>;
  remove?(ferret: string): void;
  pin?(ferret: string): () => void;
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
  readonly pageBytes: number;
}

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

export interface Budget {
  bytes: number;
  readonly deadline: number;
}
export interface Read {
  readonly fold: FoldSnapshot;
  readonly status: ContextMember['status'];
  readonly note: string | undefined;
  readonly limited: boolean;
  /** The worker must not requeue without progress. */
  readonly stalled?: boolean;
}

type MutableRead = Omit<Read, 'fold'> & {
  readonly fold: FerretFold;
  /** This answer IS the pause already in force, served from a validation-only read. */
  readonly existingPause?: true;
};

export const STALLED_RETRY_MS = 60_000;
const paused = (
  fold: FerretFold,
  note = 'Reading paused: the next transcript record is incomplete or too large. A later request retries after a minute.',
): MutableRead => ({
  fold,
  status: 'partial',
  limited: false,
  stalled: true,
  note,
});
const capacityNote =
  'Reading paused: this fold reached its bounded memory share. Figures are a floor for the validated prefix.';

/** One serialized read per ferret, regardless of caller or fresh flag. Answers are assembled separately per caller. */
export class FoldReads {
  readonly #inflight = new Map<string, Promise<Read>>();
  readonly #stalled = new Map<string, { at: number; note: string | undefined }>();
  readonly #invalidated = new Set<(ferret: string) => void>();
  onInvalidated(listener: (ferret: string) => void): void {
    this.#invalidated.add(listener);
  }
  constructor(private readonly deps: FoldReadsDeps) {}

  forget(ferret: string): void {
    this.#stalled.delete(ferret);
    this.deps.store.remove?.(ferret);
    for (const listener of this.#invalidated) listener(ferret);
  }

  async read(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
  ): Promise<Read> {
    const joined = this.#inflight.get(ferret);
    if (joined !== undefined) {
      const read = await joined;
      return fresh ? await this.read(ferret, catalog, true, budget) : read;
    }
    const release = this.deps.store.pin?.(ferret);
    const work = this.#read(ferret, catalog, fresh, budget)
      .then(({ existingPause, ...read }) => {
        if (read.status === 'unreadable') this.forget(ferret);
        if (read.stalled) {
          // A pause still in force keeps the ORIGINAL deadline: a validation-only poll that returns it must never extend
          // it, or a record completed meanwhile would not be parsed while the tab keeps polling. That holds even when the
          // poll STARTED inside the window and finished at or after it, so the answer says which pause it came from.
          const prior = this.#stalled.get(ferret);
          const now = this.deps.nowMs();
          const at =
            prior !== undefined && (existingPause === true || now - prior.at < STALLED_RETRY_MS) ? prior.at : now;
          this.#stalled.delete(ferret);
          this.#stalled.set(ferret, { at, note: read.note });
          if (this.#stalled.size > 2_000) this.#stalled.delete(this.#stalled.keys().next().value as string);
        } else this.#stalled.delete(ferret);
        return { ...read, fold: snapshotFold(read.fold) };
      })
      .finally(() => {
        release?.();
        this.#inflight.delete(ferret);
      });
    this.#inflight.set(ferret, work);
    return await work;
  }

  async #read(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
  ): Promise<MutableRead> {
    if (fresh) this.forget(ferret);
    let fold = (fresh ? undefined : await this.deps.store.read(ferret)) ?? emptyFold();
    const stalledAt = this.#stalled.get(ferret);
    const backoff = !fresh && stalledAt !== undefined && this.deps.nowMs() - stalledAt.at < STALLED_RETRY_MS;
    const exhausted = (): boolean => budget.bytes <= 0 || this.deps.nowMs() >= budget.deadline;
    let restarted = false;
    let progressed = false;
    for (;;) {
      // Validate even paused/exhausted warm folds before serving any old figures.
      const probe = exhausted() || (backoff && !restarted) || fold.accountingOverflow;
      const page = await this.deps.events(ferret, {
        from: fold.offset,
        maxBytes: probe ? 1 : this.deps.pageBytes,
        ...(probe ? { validateOnly: true } : {}),
        ...(fold.file === '' ? {} : { file: fold.file }),
        ...(fold.checkpoint === undefined ? {} : { checkpoint: fold.checkpoint }),
      });
      if (!page.ok) {
        this.forget(ferret);
        if (page.error.code === 'log_cursor_stale' && !restarted) {
          restarted = true;
          fold = emptyFold();
          continue;
        }
        return { fold: emptyFold(), status: 'unreadable', note: refusalSentence(page.error), limited: false };
      }
      const read = page.value;
      if (
        fold.offset > 0 &&
        (read.spendFromOffset !== fold.spendFromOffset || read.ownerCreatedAt !== fold.ownerCreatedAt) &&
        !restarted
      ) {
        restarted = true;
        this.deps.store.remove?.(ferret);
        fold = emptyFold();
        continue;
      }
      // A validation-only answer moves no parsed offset, but it saw the file's newest size and mtime. Keep them: a
      // later same-size rewrite must be compared with what was OBSERVED, never with the older saved pair.
      if (probe && fold.offset > 0) {
        fold.file = read.file;
        fold.checkpoint = read.checkpoint;
        fold.size = read.size;
        await this.deps.store.write(ferret, fold);
      }
      if (fold.accountingOverflow) return paused(fold, capacityNote);
      if (backoff && !restarted) return { ...paused(fold, stalledAt?.note), existingPause: true };
      if (probe && exhausted())
        return {
          fold,
          status: 'partial',
          limited: true,
          stalled: !progressed,
          note: 'Not read to its end: the read limit was reached. Open Context again to read on.',
        };
      fold.spendFromOffset = read.spendFromOffset;
      fold.ownerCreatedAt = read.ownerCreatedAt;
      fold.incompleteUsage ||= read.incompleteUsage === true;
      foldEvents(fold, read.events, catalog);
      const moved = read.end - read.from;
      budget.bytes -= moved;
      progressed ||= moved > 0;
      fold.offset = read.end;
      fold.file = read.file;
      fold.checkpoint = read.checkpoint;
      fold.size = read.size;
      if (fold.accountingDoubt !== undefined)
        return {
          fold: emptyFold(),
          status: 'unreadable',
          limited: false,
          note: `${fold.accountingDoubt} Its financial figures are omitted.`,
        };
      // Re-account the memory cap after each page, before yielding with a growing fold.
      if ((await this.deps.store.write(ferret, fold)) === false) return paused(fold, capacityNote);
      if (fold.accountingOverflow) return paused(fold, capacityNote);
      const incompleteUsage = hasIncompleteUsage(fold);
      if (read.end >= read.size)
        return {
          fold,
          status: incompleteUsage ? 'partial' : 'read',
          limited: false,
          note: incompleteUsage
            ? 'Some requests have incomplete usage records. Figures are a floor for complete requests.'
            : fold.carriedCalls === 0
              ? undefined
              : `${String(fold.carriedCalls)} earlier call${fold.carriedCalls === 1 ? '' : 's'} came with this conversation and ${fold.carriedCalls === 1 ? 'is' : 'are'} not counted as tokens or cost spent by this ferret.`,
        };
      if (moved === 0) return paused(fold);
      await this.deps.yieldToLoop();
    }
  }
}
