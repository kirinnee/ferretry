import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { AnalyticsPricingRate, ContextAnalysis, ContextMember, ContextScope } from '../../../contract/index.ts';
import { assembleContext, type Folded } from './assemble.ts';
import { emptyFold, type FerretFold } from './fold-state.ts';
import { foldEvents } from './turn-fold.ts';

/**
 * THE LIMITS. A transcript reaches hundreds of MB and a pack 300+ ferrets, so one answer reads a bounded amount, says so
 * when a limit cut it, and picks up at the byte it stopped at the next time (the fold is cached). They are set here and
 * nowhere else; a caller cannot widen one.
 */
export const CONTEXT_LIMITS = {
  /** Analyses that may run at once on this daemon; one more is told to wait. */
  analyses: 2,
  /** Ferrets of one pack read at once. */
  ferrets: 3,
  /** Bytes of transcript one answer reads, across the whole pack. */
  readBytes: 256 * 1024 * 1024,
  /** How long one answer reads before it answers with what it has, in ms. */
  elapsedMs: 20_000,
  /** The bytes one page of the Conversation read covers. */
  pageBytes: 4 * 1024 * 1024,
} as const;

/** Where a ferret's fold is kept between answers. */
export interface FoldStore {
  read(ferret: string): Promise<FerretFold | undefined>;
  write(ferret: string, fold: FerretFold): Promise<void>;
}

type ConversationRefusal = { readonly code: string; readonly message: string };

export interface ContextAnalyzerDeps {
  readonly events: (
    ferret: FerretId,
    options: ContextEventsOptions,
  ) => Promise<Result<ContextEventPage, ConversationRefusal>>;
  readonly get: (ferret: FerretId) => Promise<FerretSummary | undefined>;
  readonly list: () => Promise<readonly FerretSummary[]>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly store: FoldStore;
  readonly nowMs: () => number;
  readonly yieldToLoop: () => Promise<void>;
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

/** The ferrets of a pack: the root, then everything under it, the newest first. A ferret of no list is the root alone. */
export function packOf(root: FerretSummary, all: readonly FerretSummary[]): readonly FerretSummary[] {
  const byParent = new Map<string, FerretSummary[]>();
  for (const ferret of all) {
    if (ferret.parent === undefined) continue;
    byParent.set(ferret.parent, [...(byParent.get(ferret.parent) ?? []), ferret]);
  }
  const members: FerretSummary[] = [];
  const seen = new Set<string>([root.id]);
  const queue: FerretSummary[] = [root];
  for (let head = queue.shift(); head !== undefined; head = queue.shift()) {
    for (const child of byParent.get(head.id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      queue.push(child);
      members.push(child);
    }
  }
  return [root, ...members.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))];
}

interface Budget {
  bytes: number;
  readonly deadline: number;
}

/** What one ferret's read made of it. */
interface Read {
  readonly fold: FerretFold;
  readonly status: ContextMember['status'];
  readonly note: string | undefined;
  /** Whether a limit (bytes or time) is why it is not whole. */
  readonly limited: boolean;
}

/**
 * Reads transcripts into folds and assembles the Context answer. The only code here that touches the world is behind
 * the deps: one page at a time from Conversation, a store for the fold, a clock and a yield.
 */
export class ContextAnalyzer {
  #running = 0;
  readonly #inflight = new Map<string, Promise<ContextAnalysis>>();

  constructor(private readonly deps: ContextAnalyzerDeps) {}

  /**
   * One answer. The same question asked while it is being worked on joins it; more than {@link CONTEXT_LIMITS}.analyses
   * different ones at once are told to wait (429), so a busy pack can never stack up reads of the daemon.
   */
  async analyze(
    root: FerretId,
    scope: ContextScope,
    options: { readonly fresh: boolean; readonly mayRead: (ferret: string) => boolean },
  ): Promise<ContextAnalysis> {
    const key = `${root}:${scope}:${String(options.fresh)}`;
    const joined = this.#inflight.get(key);
    if (joined !== undefined) return await joined;
    if (this.#running >= CONTEXT_LIMITS.analyses)
      throw new ApiError(
        429,
        `${String(CONTEXT_LIMITS.analyses)} context analyses are already running on this daemon; try again in a moment.`,
        'context_busy',
      );
    this.#running += 1;
    const work = this.#analyze(root, scope, options).finally(() => {
      this.#running -= 1;
      this.#inflight.delete(key);
    });
    this.#inflight.set(key, work);
    return await work;
  }

  async #analyze(
    root: FerretId,
    scope: ContextScope,
    options: { readonly fresh: boolean; readonly mayRead: (ferret: string) => boolean },
  ): Promise<ContextAnalysis> {
    const summary = await this.deps.get(root);
    if (summary === undefined) throw new ApiError(404, `no ferret ${root}`, 'not_found');
    const members = (scope === 'self' ? [summary] : packOf(summary, await this.deps.list())).filter(member =>
      options.mayRead(member.id),
    );
    const catalog = await this.deps.rates();
    const budget: Budget = { bytes: CONTEXT_LIMITS.readBytes, deadline: this.deps.nowMs() + CONTEXT_LIMITS.elapsedMs };
    const reads: Read[] = new Array<Read>(members.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let at = next++; at < members.length; at = next++) {
        const member = members[at] as FerretSummary;
        reads[at] = await this.#read(member.id, catalog, options.fresh, budget);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONTEXT_LIMITS.ferrets, members.length) }, worker));

    const folded: Folded[] = members.map((member, index) => {
      const read = reads[index] as Read;
      return {
        fold: read.fold,
        member: {
          id: member.id,
          name: member.name,
          harness: member.harness,
          status: read.status,
          ...(read.note === undefined ? {} : { note: read.note }),
          turns: read.fold.totals.turns,
          calls: read.fold.totals.calls,
        },
      };
    });
    const limited = reads.filter(read => read.limited).length;
    return assembleContext({
      ferret: root,
      scope,
      now: this.deps.nowMs(),
      folded,
      partial:
        limited === 0
          ? null
          : {
              why: `A read limit was reached (${String(CONTEXT_LIMITS.readBytes / 1024 / 1024)} MB or ${String(CONTEXT_LIMITS.elapsedMs / 1000)} seconds), so ${String(limited)} of ${String(members.length)} ferrets were not read to their end. What was read is kept: open Context again to read on.`,
              readFerrets: members.length - limited,
              ofFerrets: members.length,
            },
    });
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
          maxBytes: CONTEXT_LIMITS.pageBytes,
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
