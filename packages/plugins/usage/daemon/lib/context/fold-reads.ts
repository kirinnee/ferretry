import { randomUUID } from 'node:crypto';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import type { Result } from '@ferretry/std';
import type { AnalyticsPricingRate, ContextMember } from '../../../contract/index.ts';
import {
  emptyFold,
  type FerretFold,
  type FoldSnapshot,
  hasIncompleteUsage,
  INCOMPLETE_USAGE_NOTE,
  type LoginTimeline,
  snapshotFold,
} from './fold-state.ts';
import { analyticsPricingCatalogFingerprint } from '../analytics/store.ts';
import { foldEvents } from './turn-fold.ts';

/** The one bounded, disposable in-memory cache shared by both consumers. */
export interface FoldStore {
  read(ferret: string): Promise<FerretFold | undefined>;
  /** `folded`: a page was folded into the fold since its last write (omitted: assume so), so only then is it weighed whole again. */
  write(ferret: string, fold: FerretFold, folded?: boolean): Promise<boolean | undefined>;
  remove?(ferret: string): void;
  pin?(ferret: string): () => void;
  /** The snapshot a store holds of this fold in the state `key` names, and where it keeps one it has been given. Optional: none held, each read makes its own. */
  snapshot?(ferret: string, fold: FerretFold, key: string): FoldSnapshot | undefined;
  keepSnapshot?(ferret: string, fold: FerretFold, key: string, snapshot: FoldSnapshot): void;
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

/**
 * The whole login history as one value (the GENERATION of a ferret's launch evidence): two histories are the same only when
 * this is. A fold is booked under one, a cached cost is keyed on one, and any difference invalidates what was built on it.
 */
const historyKey = (timeline: LoginTimeline | undefined): string =>
  timeline === undefined ? 'unreadable' : JSON.stringify([timeline.first, timeline.moves, timeline.transcripts ?? 1]);
const attributionOf = historyKey;
/**
 * What a CACHED COST is read under: the history above plus how many launches have succeeded, so an ordinary same-login resume
 * (which changes no attribution, and so keeps a fold) still invalidates a cost cached before it.
 */
export const generationKey = (timeline: LoginTimeline | undefined): string =>
  `${historyKey(timeline)}#${String(timeline?.launches ?? 0)}`;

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
  /** What a cost cached from this read must be checked against (see {@link generationKey}). */
  readonly generation?: string;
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
/** Why a session is partial after the ferret opened another conversation: the one sentence every reader prints. */
const EARLIER_NOT_COUNTED =
  'Figures are a floor: an earlier conversation of this ferret is not counted (its transcript was replaced).';
/** Why a session is partial when its launch history cannot be read: the transcript alone cannot say what else it spent. */
const LAUNCHES_UNREADABLE =
  'Figures are a floor: this ferret’s launch history could not be read, so whether an earlier conversation is missing, and which sign-in each call ran on, is not known.';
/** Why a session is partial when its launches kept changing while it was read: the transcript and the history may not agree. */
const LAUNCHES_CHANGED =
  'Figures are a floor: the ferret’s launches changed while it was being read, so the transcript read and its launch history may not agree.';
/**
 * The reasons that mean the HISTORY was not known when a ferret was read (not that something is missing for good): such a read is
 * not the end of the matter, whatever its transcript says, because the money it counted may sit on the wrong login and a read after
 * the history can be read puts it right. `EARLIER_NOT_COUNTED` is not one of them: that is settled, a floor for good.
 */
export const HISTORY_NOT_KNOWN: ReadonlySet<string> = new Set([LAUNCHES_UNREADABLE, LAUNCHES_CHANGED]);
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
  /**
   * THE STATE OF A FOLD, by an id of its own (this reader's boot and a counter): every page folded makes a new state, and so does a
   * fold made again from the same bytes (a fresh read, a restart, other prices). Never a count: two folds of one file are two states.
   */
  readonly #boot = randomUUID();
  #states = 0;
  readonly #state = new WeakMap<FerretFold, string>();
  #stateOf(fold: FerretFold): string {
    const known = this.#state.get(fold);
    if (known !== undefined) return known;
    return this.#newState(fold);
  }
  #newState(fold: FerretFold): string {
    this.#states += 1;
    const id = `${this.#boot}.${String(this.#states)}`;
    this.#state.set(fold, id);
    return id;
  }
  constructor(private readonly deps: FoldReadsDeps) {}

  /**
   * THE ONE SNAPSHOT OF A FOLD'S STATE, handed to every reader until the fold changes. It is shared, so NOBODY MAY CHANGE IT (the
   * readers only read it or sort a copy; tests freeze it). Made again only when a page was folded or the fold's place moved.
   */
  #snapshotOf(ferret: string, fold: FerretFold): FoldSnapshot {
    const key = JSON.stringify([
      this.#stateOf(fold),
      fold.offset,
      fold.size,
      fold.launchesWhy,
      fold.attributedWith,
      fold.incompleteUsage,
    ]);
    const held = this.deps.store.snapshot?.(ferret, fold, key);
    if (held !== undefined) return held;
    const made = snapshotFold(fold);
    this.deps.store.keepSnapshot?.(ferret, fold, key, made);
    return made;
  }

  /**
   * WHAT THE ANSWER BUILT FROM THIS FERRET'S FOLD STANDS ON, from a look at the file and nothing else: the fold's place and the
   * file's, the history the fold was booked under. `undefined` unless the ferret is AT REST: a fold held, no read or pause in
   * force, and the file ends exactly where the fold does and is the file the fold read. Nothing is folded, written or cloned.
   */
  async stamp(ferret: FerretId): Promise<string | undefined> {
    const fold = await this.deps.store.read(ferret);
    if (fold === undefined || fold.accountingOverflow || this.#inflight.has(ferret) || this.#stalled.has(ferret))
      return undefined;
    const page = await this.deps.events(ferret, {
      from: fold.offset,
      maxBytes: 1,
      validateOnly: true,
      ...(fold.file === '' ? {} : { file: fold.file }),
      ...(fold.checkpoint === undefined ? {} : { checkpoint: fold.checkpoint }),
    });
    if (!page.ok) return undefined;
    const now = page.value;
    const rest =
      fold.offset === fold.size &&
      now.size === fold.size &&
      now.file === fold.file &&
      now.checkpoint === fold.checkpoint &&
      now.spendFromOffset === fold.spendFromOffset &&
      now.ownerCreatedAt === fold.ownerCreatedAt;
    if (!rest) return undefined;
    const timeline = await this.deps.logins?.(ferret).catch(() => undefined);
    return JSON.stringify([
      fold.file,
      fold.offset,
      fold.checkpoint,
      fold.attributedWith,
      this.#stateOf(fold),
      generationKey(timeline),
    ]);
  }

  /**
   * Whether the fold held of this ferret has a page that was priced with another list than `catalog`: a reader that must state
   * dollars at this list (the Insights index signs its row with it) then asks for a fresh read.
   */
  async pricedOtherwise(ferret: FerretId, catalog: readonly AnalyticsPricingRate[]): Promise<boolean> {
    const fold = await this.deps.store.read(ferret);
    return fold !== undefined && fold.offset > 0 && fold.pricedWith !== analyticsPricingCatalogFingerprint(catalog);
  }

  /**
   * WHERE A FERRET'S TRANSCRIPT IS, from one look at the file and nothing else: its name and its size. No fold is needed or
   * built, so it says "the file grew" for a ferret nobody has read. `undefined` when the file cannot be read (none yet, or it
   * was replaced mid-look): that is "unknown", and the caller counts it as a move only when it BECOMES unknown.
   */
  async mark(ferret: FerretId): Promise<string | undefined> {
    const page = await this.deps.events(ferret, { from: 0, maxBytes: 1, validateOnly: true });
    if (!page.ok) return undefined;
    return JSON.stringify([page.value.file, page.value.size]);
  }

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
        return { ...read, fold: this.#snapshotOf(ferret, read.fold) };
      })
      .finally(() => {
        release?.();
        this.#inflight.delete(ferret);
      });
    this.#inflight.set(ferret, work);
    return await work;
  }

  /**
   * One read of a ferret, checked against its launch history on both sides: the history is sampled before and after, and a
   * launch that landed meanwhile means the transcript and the history may disagree, so it is read once more against the
   * history as it stands; if that one is overtaken too, the answer is partial and says so.
   */
  async #read(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
  ): Promise<MutableRead> {
    const sample = async (): Promise<LoginTimeline | undefined> =>
      await this.deps.logins?.(ferret).catch(() => undefined);
    const same = (a: LoginTimeline | undefined, b: LoginTimeline | undefined): boolean =>
      attributionOf(a) === attributionOf(b);
    let timeline = await sample();
    let read = await this.#readWith(ferret, catalog, fresh, budget, timeline);
    if (read.status === 'unreadable') return read;
    const after = await sample();
    if (same(timeline, after)) return { ...read, generation: generationKey(after) };
    // A history that changed AT ALL means the calls already counted may sit under the wrong logins: the fold is discarded (it
    // carries the history it was booked with, which no longer matches) and the transcript read again from its start.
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
  ): Promise<MutableRead> {
    if (fresh) this.forget(ferret);
    let fold = (fresh ? undefined : await this.deps.store.read(ferret)) ?? emptyFold();
    if (fold.offset > 0 && fold.attributedWith !== undefined && fold.attributedWith !== attributionOf(timeline)) {
      // Its calls were booked under another history: never reuse a fold across a change, read the transcript from its start.
      this.deps.store.remove?.(ferret);
      fold = emptyFold();
    }
    const priceList = analyticsPricingCatalogFingerprint(catalog);
    const stalledAt = this.#stalled.get(ferret);
    const backoff = !fresh && stalledAt !== undefined && this.deps.nowMs() - stalledAt.at < STALLED_RETRY_MS;
    const exhausted = (): boolean => budget.bytes <= 0 || this.deps.nowMs() >= budget.deadline;
    let restarted = false;
    let progressed = false;
    // Ferrets' launch records say whether the ferret ever opened another conversation (its current transcript then does not
    // hold what it spent before) and an unreadable history says nothing at all: either way the figures are a floor, whatever
    // this cache held (cold, rebuilt, or a fresh recompute). A reader with no history to ask (`logins` unset) is not told so.
    const launchesWhy =
      this.deps.logins === undefined
        ? undefined
        : timeline === undefined
          ? LAUNCHES_UNREADABLE
          : (timeline.transcripts ?? 1) > 1
            ? EARLIER_NOT_COUNTED
            : undefined;
    for (;;) {
      fold.launchesWhy = launchesWhy;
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
        await this.deps.store.write(ferret, fold, false);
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
      fold.attributedWith = attributionOf(timeline);
      fold.pricedWith = fold.offset === 0 || fold.pricedWith === priceList ? priceList : 'several';
      if (read.events.length > 0) this.#newState(fold);
      foldEvents(fold, read.events, catalog, timeline, this.deps.nowMs());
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
      if ((await this.deps.store.write(ferret, fold, read.events.length > 0)) === false)
        return paused(fold, capacityNote);
      if (fold.accountingOverflow) return paused(fold, capacityNote);
      const incompleteUsage = hasIncompleteUsage(fold);
      if (read.end >= read.size)
        return {
          fold,
          status: incompleteUsage || fold.launchesWhy !== undefined ? 'partial' : 'read',
          limited: false,
          note:
            fold.launchesWhy !== undefined
              ? fold.launchesWhy
              : incompleteUsage
                ? INCOMPLETE_USAGE_NOTE
                : fold.carriedCalls === 0
                  ? undefined
                  : `${String(fold.carriedCalls)} earlier call${fold.carriedCalls === 1 ? '' : 's'} came with this conversation and ${fold.carriedCalls === 1 ? 'is' : 'are'} not counted as tokens or cost spent by this ferret.`,
        };
      if (moved === 0) return paused(fold);
      await this.deps.yieldToLoop();
    }
  }
}
