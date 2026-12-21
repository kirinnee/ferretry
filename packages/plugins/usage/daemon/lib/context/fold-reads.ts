import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import type { Result } from '@ferretry/std';
import type { AnalyticsPricingRate, ContextMember } from '../../../contract/index.ts';
import {
  emptyFold,
  type FerretFold,
  type FoldSnapshot,
  hasIncompleteUsage,
  type LoginTimeline,
  snapshotFold,
} from './fold-state.ts';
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
  /**
   * Who the ferret ran on, and when it moved (`undefined`: the history could not be read). Absent means no attribution is
   * offered at all: every call is then booked to the unknown login.
   */
  readonly logins?: (ferret: FerretId) => Promise<LoginTimeline | undefined>;
  readonly nowMs: () => number;
  readonly yieldToLoop: () => Promise<void>;
  readonly pageBytes: number;
}

type Attribution = NonNullable<FerretFold['attributedWith']>;
const attributionOf = (timeline: LoginTimeline | undefined): Attribution => ({
  first: timeline?.first,
  moves: timeline?.moves.length ?? 0,
  known: timeline !== undefined,
});

/**
 * Whether what a fold already counted was booked to logins that the history now says are wrong: it was booked without a
 * history and there is one now (or the other way round), its first login changed, a move vanished, or a move it had not seen
 * falls at or before the newest call it holds. A move later than every call it holds changes nothing already counted.
 */
function bookedWrongly(fold: FerretFold, timeline: LoginTimeline | undefined): boolean {
  const before = fold.attributedWith;
  if (before === undefined) return false;
  const now = attributionOf(timeline);
  if (before.known !== now.known || before.first !== now.first || now.moves < before.moves) return true;
  return (timeline?.moves ?? []).slice(before.moves).some(move => move.at <= (fold.lastAt ?? Number.POSITIVE_INFINITY));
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

type MutableRead = Omit<Read, 'fold'> & { readonly fold: FerretFold };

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
/** Why a session is partial after its transcript was replaced: the one sentence every reader prints. */
export const EARLIER_NOT_COUNTED =
  'Figures are a floor: an earlier conversation of this ferret is not counted (its transcript was replaced).';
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
      .then(read => {
        if (read.status === 'unreadable') this.forget(ferret);
        if (read.stalled) {
          // A pause still inside its window keeps the ORIGINAL deadline: a validation-only poll that returns it must
          // never extend it, or a record completed meanwhile would not be parsed while the tab keeps polling.
          const prior = this.#stalled.get(ferret);
          const now = this.deps.nowMs();
          const at = prior !== undefined && now - prior.at < STALLED_RETRY_MS ? prior.at : now;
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
    const timeline = await this.deps.logins?.(ferret).catch(() => undefined);
    if (fold.offset > 0 && bookedWrongly(fold, timeline)) {
      // Its calls were booked to the wrong logins: read the transcript again from the start, with the history now known.
      this.deps.store.remove?.(ferret);
      fold = emptyFold();
    }
    const stalledAt = this.#stalled.get(ferret);
    const backoff = !fresh && stalledAt !== undefined && this.deps.nowMs() - stalledAt.at < STALLED_RETRY_MS;
    const exhausted = (): boolean => budget.bytes <= 0 || this.deps.nowMs() >= budget.deadline;
    let restarted = false;
    let progressed = false;
    // The transcript a discarded fold had counted calls from: if the next page is another file, the ferret has a new one.
    let discarded: { readonly file: string } | undefined;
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
          if (fold.totals.calls > 0) discarded = { file: fold.file };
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
        if (fold.totals.calls > 0) discarded = { file: fold.file };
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
      if (backoff && !restarted) return paused(fold, stalledAt?.note);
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
      fold.attributedWith = attributionOf(timeline);
      foldEvents(fold, read.events, catalog, timeline);
      const moved = read.end - read.from;
      budget.bytes -= moved;
      progressed ||= moved > 0;
      fold.offset = read.end;
      if (discarded !== undefined && discarded.file !== read.file) fold.earlierNotCounted = true;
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
          status: incompleteUsage || fold.earlierNotCounted ? 'partial' : 'read',
          limited: false,
          note: fold.earlierNotCounted
            ? EARLIER_NOT_COUNTED
            : incompleteUsage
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
