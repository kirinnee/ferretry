import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import type { Result } from '@ferretry/std';
import type { AnalyticsPricingRate, ContextMember } from '../../../contract/index.ts';
import { emptyFold, type FerretFold } from './fold-state.ts';
import { foldEvents } from './turn-fold.ts';

/** Where a ferret's fold is kept between answers. */
export interface FoldStore {
  read(ferret: string): Promise<FerretFold | undefined>;
  write(ferret: string, fold: FerretFold): Promise<void>;
}

export type ConversationRefusal = { readonly code: string; readonly message: string };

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
}

/** The sentence for a refusal of the transcript read: why this ferret has no per-turn numbers. */
export const refusalSentence = (refusal: ConversationRefusal): string => {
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
}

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

  constructor(private readonly deps: FoldReadsDeps) {}

  /** The same ferret read asked for while it is being read joins that read (and its budget), so a transcript is folded once at a time. */
  async read(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
  ): Promise<Read> {
    const key = `${ferret}:${String(fresh)}`;
    const joined = this.#inflight.get(key);
    if (joined !== undefined) return await joined;
    const work = this.#read(ferret, catalog, fresh, budget).finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, work);
    return await work;
  }

  /** One ferret: its cached fold, read on from where it stopped until its transcript's end or a limit. */
  async #read(
    ferret: FerretId,
    catalog: readonly AnalyticsPricingRate[],
    fresh: boolean,
    budget: Budget,
  ): Promise<Read> {
    let fold = (fresh ? undefined : await this.deps.store.read(ferret)) ?? emptyFold();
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
        });
        if (!page.ok) {
          // Another file than the cached offsets came from: read it from the start, once.
          if (page.error.code === 'log_cursor_stale' && !restarted) {
            restarted = true;
            fold = emptyFold();
            continue;
          }
          return { fold, status: 'unreadable', note: refusalSentence(page.error), limited: false };
        }
        const read = page.value;
        foldEvents(fold, read.events, catalog);
        const moved = read.end - read.from;
        budget.bytes -= moved;
        fold.offset = read.end;
        fold.file = read.file;
        fold.size = read.size;
        progressed = progressed || moved > 0;
        if (read.end >= read.size) return { fold, status: 'read', note: undefined, limited: false };
        if (moved === 0)
          return {
            fold,
            status: 'partial',
            note: 'Not read to its end: a record in its transcript is bigger than one read may take.',
            limited: false,
          };
        await this.deps.yieldToLoop();
      }
    } finally {
      if (progressed) await this.deps.store.write(ferret, fold);
    }
  }
}
