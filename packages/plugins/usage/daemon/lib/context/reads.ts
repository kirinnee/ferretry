import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import type { Result } from '@ferretry/std';
import type { AnalyticsPricingRate, ContextMember } from '../../../contract/index.ts';
import {
  emptyFold,
  type Fold,
  foldEvents,
  hasIncompleteUsage,
  type LoginTimeline,
  type Snapshot,
  snapshot,
} from './fold.ts';
import { callPricer } from './price.ts';

/** Estimated JS heap, conservatively four times JSON characters (UTF-16 plus object/index overhead). */
const CACHE = { count: 2_000, bytes: 64 * 1024 * 1024, perFold: 4 * 1024 * 1024 } as const;

/** One disposable LRU of folds, shared by the Context view and the session spend: no disk, no roster scan. */
export class MemoryFoldCache {
  readonly #entries = new Map<string, { fold: Fold; bytes: number }>();
  readonly #reading = new Set<string>();
  #bytes = 0;

  /** A ferret being read is never evicted to make room; returns what lets it go. */
  pin(ferret: string): () => void {
    this.#reading.add(ferret);
    return () => this.#reading.delete(ferret);
  }

  async read(ferret: string): Promise<Fold | undefined> {
    const entry = this.#entries.get(ferret);
    if (entry === undefined) return undefined;
    this.#entries.delete(ferret);
    this.#entries.set(ferret, entry);
    return entry.fold;
  }

  remove(ferret: string): void {
    const entry = this.#entries.get(ferret);
    if (entry !== undefined) this.#bytes -= entry.bytes;
    this.#entries.delete(ferret);
  }

  /** False when the fold does not fit its share: it is then not kept. */
  async write(ferret: string, fold: Fold): Promise<boolean> {
    const bytes = 4 * JSON.stringify(fold).length;
    this.remove(ferret);
    if (bytes > CACHE.perFold) return false;
    for (const [key] of this.#entries) {
      if (this.#entries.size < CACHE.count && this.#bytes + bytes <= CACHE.bytes) break;
      if (!this.#reading.has(key)) this.remove(key);
    }
    if (this.#entries.size >= CACHE.count || this.#bytes + bytes > CACHE.bytes) return false;
    this.#entries.set(ferret, { fold, bytes });
    this.#bytes += bytes;
    return true;
  }
}

type Refusal = { readonly code: string; readonly message: string };
export interface FoldReadsDeps {
  readonly events: (ferret: FerretId, options: ContextEventsOptions) => Promise<Result<ContextEventPage, Refusal>>;
  readonly store: MemoryFoldCache;
  /** Who the ferret ran on and when it moved (`undefined`: unreadable). Absent: no attribution is offered at all. */
  readonly logins?: (ferret: FerretId) => Promise<LoginTimeline | undefined>;
  readonly nowMs: () => number;
  readonly yieldToLoop: () => Promise<void>;
  readonly pageBytes: number;
}

/** The whole login history as one value: two histories are the same only when this is. */
const historyKey = (timeline: LoginTimeline | undefined): string =>
  timeline === undefined ? 'unreadable' : JSON.stringify([timeline.first, timeline.moves, timeline.transcripts ?? 1]);
/** What a CACHED COST is read under: the history plus the launches, so a same-login resume still invalidates it. */
export const generationKey = (timeline: LoginTimeline | undefined): string =>
  `${historyKey(timeline)}#${String(timeline?.launches ?? 0)}`;

const REFUSALS: Readonly<Record<string, string>> = {
  not_found: 'It has no transcript yet that this daemon can prove is its own, so it has no per-turn numbers.',
  unsupported: 'Its harness keeps no transcript bytes to read per turn, so it has no per-turn numbers.',
};
const refusalSentence = (refusal: Refusal): string =>
  REFUSALS[refusal.code] ?? 'Its transcript could not be read, so it has no per-turn numbers.';

export interface Budget {
  bytes: number;
  readonly deadline: number;
}
export interface Read {
  readonly fold: Snapshot;
  readonly status: ContextMember['status'];
  readonly note: string | undefined;
  readonly limited: boolean;
  /** The worker must not requeue without progress. */
  readonly stalled?: boolean;
  /** What a cost cached from this read must be checked against (see {@link generationKey}). */
  readonly generation?: string;
}
type Raw = Omit<Read, 'fold'> & { readonly fold: Fold; readonly existingPause?: true };

export const STALLED_RETRY_MS = 60_000;
const CAPACITY =
  'Reading paused: this fold reached its bounded memory share. Figures are a floor for the validated prefix.';
const INCOMPLETE_RECORD =
  'Reading paused: the next transcript record is incomplete or too large. A later request retries after a minute.';
const EARLIER_NOT_COUNTED =
  'Figures are a floor: an earlier conversation of this ferret is not counted (its transcript was replaced).';
const LAUNCHES_UNREADABLE =
  'Figures are a floor: this ferret’s launch history could not be read, so whether an earlier conversation is missing, and which sign-in each call ran on, is not known.';
const LAUNCHES_CHANGED =
  'Figures are a floor: the ferret’s launches changed while it was being read, so the transcript read and its launch history may not agree.';

const paused = (fold: Fold, note = INCOMPLETE_RECORD): Raw => ({
  fold,
  status: 'partial',
  limited: false,
  stalled: true,
  note,
});

/** One serialized read per ferret, whoever asks and fresh or not; each caller assembles its own answer from the result. */
export class FoldReads {
  readonly #inflight = new Map<string, Promise<Read>>();
  readonly #stalled = new Map<string, { at: number; note: string | undefined }>();
  readonly #invalidated = new Set<(ferret: string) => void>();

  constructor(private readonly deps: FoldReadsDeps) {}

  onInvalidated(listener: (ferret: string) => void): void {
    this.#invalidated.add(listener);
  }

  forget(ferret: string): void {
    this.#stalled.delete(ferret);
    this.deps.store.remove(ferret);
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
    const release = this.deps.store.pin(ferret);
    const work = this.#read(ferret, catalog, fresh, budget)
      .then(({ existingPause, ...read }) => {
        if (read.status === 'unreadable') this.forget(ferret);
        if (read.stalled) {
          // A pause still in force keeps its ORIGINAL deadline: a validation-only poll that returns it must never extend it.
          const prior = this.#stalled.get(ferret);
          const now = this.deps.nowMs();
          const at =
            prior !== undefined && (existingPause === true || now - prior.at < STALLED_RETRY_MS) ? prior.at : now;
          this.#stalled.delete(ferret);
          this.#stalled.set(ferret, { at, note: read.note });
          if (this.#stalled.size > 2_000) this.#stalled.delete(this.#stalled.keys().next().value as string);
        } else this.#stalled.delete(ferret);
        return { ...read, fold: snapshot(read.fold) };
      })
      .finally(() => {
        release();
        this.#inflight.delete(ferret);
      });
    this.#inflight.set(ferret, work);
    return await work;
  }

  /**
   * One read, checked against the launch history on both sides: a launch that landed meanwhile means the transcript and the
   * history may disagree, so it is read once more from its start; if that one is overtaken too, the answer is partial and says so.
   */
  async #read(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
  ): Promise<Raw> {
    const sample = async (): Promise<LoginTimeline | undefined> =>
      await this.deps.logins?.(ferret).catch(() => undefined);
    const same = (a: LoginTimeline | undefined, b: LoginTimeline | undefined): boolean =>
      historyKey(a) === historyKey(b);
    let timeline = await sample();
    let read = await this.#readWith(ferret, catalog, fresh, budget, timeline);
    if (read.status === 'unreadable') return read;
    const after = await sample();
    if (same(timeline, after)) return { ...read, generation: generationKey(after) };
    timeline = after;
    read = await this.#readWith(ferret, catalog, false, budget, timeline);
    if (read.status === 'unreadable') return read;
    const last = await sample();
    if (same(timeline, last)) return { ...read, generation: generationKey(last) };
    read.fold.launchesWhy = LAUNCHES_CHANGED;
    return { ...read, status: 'partial', note: LAUNCHES_CHANGED, generation: generationKey(last) };
  }

  async #readWith(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
    timeline: LoginTimeline | undefined,
  ): Promise<Raw> {
    const { store, events, nowMs } = this.deps;
    const price = callPricer(catalog);
    if (fresh) this.forget(ferret);
    let fold = (fresh ? undefined : await store.read(ferret)) ?? emptyFold();
    if (fold.offset > 0 && fold.attributedWith !== undefined && fold.attributedWith !== historyKey(timeline)) {
      // Its calls were booked under another history: never reuse a fold across a change.
      store.remove(ferret);
      fold = emptyFold();
    }
    const stalledAt = this.#stalled.get(ferret);
    const backoff = !fresh && stalledAt !== undefined && nowMs() - stalledAt.at < STALLED_RETRY_MS;
    const exhausted = (): boolean => budget.bytes <= 0 || nowMs() >= budget.deadline;
    let restarted = false;
    let progressed = false;
    // The launch records say whether the ferret ever opened another conversation, and an unreadable history says nothing:
    // either way the figures are a floor, whatever this cache held.
    const launchesWhy =
      this.deps.logins === undefined
        ? undefined
        : timeline === undefined
          ? LAUNCHES_UNREADABLE
          : (timeline.transcripts ?? 1) > 1
            ? EARLIER_NOT_COUNTED
            : undefined;
    const restart = (): void => {
      restarted = true;
      fold = emptyFold();
    };
    for (;;) {
      fold.launchesWhy = launchesWhy;
      // Even a paused or exhausted warm fold is validated against the file before any old figure is served.
      const probe = exhausted() || (backoff && !restarted) || fold.accountingOverflow;
      const page = await events(ferret, {
        from: fold.offset,
        maxBytes: probe ? 1 : this.deps.pageBytes,
        ...(probe ? { validateOnly: true } : {}),
        ...(fold.file === '' ? {} : { file: fold.file }),
        ...(fold.checkpoint === undefined ? {} : { checkpoint: fold.checkpoint }),
      });
      if (!page.ok) {
        this.forget(ferret);
        if (page.error.code === 'log_cursor_stale' && !restarted) {
          restart();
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
        store.remove(ferret);
        restart();
        continue;
      }
      // A validation-only answer moves no offset but saw the file's newest size and mtime: a later same-size rewrite is
      // compared with what was OBSERVED, never with the older saved pair.
      if (probe && fold.offset > 0) {
        fold.file = read.file;
        fold.checkpoint = read.checkpoint;
        fold.size = read.size;
        await store.write(ferret, fold);
      }
      if (fold.accountingOverflow) return paused(fold, CAPACITY);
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
      fold.attributedWith = historyKey(timeline);
      foldEvents(fold, read.events, price, timeline);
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
      // The memory cap is accounted after each page, before yielding with a growing fold.
      if ((await store.write(ferret, fold)) === false || fold.accountingOverflow) return paused(fold, CAPACITY);
      if (read.end >= read.size) {
        const carried = fold.carriedCalls;
        const incomplete = hasIncompleteUsage(fold);
        return {
          fold,
          status: incomplete || fold.launchesWhy !== undefined ? 'partial' : 'read',
          limited: false,
          note:
            fold.launchesWhy ??
            (incomplete
              ? 'Some requests have incomplete usage records. Figures are a floor for complete requests.'
              : carried === 0
                ? undefined
                : `${String(carried)} earlier call${carried === 1 ? '' : 's'} came with this conversation and ${carried === 1 ? 'is' : 'are'} not counted as tokens or cost spent by this ferret.`),
        };
      }
      if (moved === 0) return paused(fold);
      await this.deps.yieldToLoop();
    }
  }
}
