import type { FerretId, FerretSummary, LaunchRecord } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { AnalyticsPricingRate, ContextAnalysis, ContextScope } from '../../../contract/index.ts';
import { assembleContext, type Folded } from './assemble.ts';
import { ratesStamp, tagOf } from './answer-tag.ts';
import { emptyFold } from './fold-state.ts';
import { fixedLoadOf } from './fixed-load.ts';
import type { PackFigures } from './median-pack.ts';
import { SUB_FERRETS_SHOWN } from './sub-ferrets.ts';
import { type Budget, FoldReads, type FoldReadsDeps, type Read } from './fold-reads.ts';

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
  pageBytes: 1024 * 1024,
} as const;

export interface ContextAnalyzerDeps extends Omit<FoldReadsDeps, 'pageBytes'> {
  readonly get: (ferret: FerretId) => Promise<FerretSummary | undefined>;
  readonly list: () => Promise<readonly FerretSummary[]>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  /** What the ferret's last launch loaded; absent where Ferrets keeps none. */
  readonly launchRecord?: (ferret: FerretId) => Promise<LaunchRecord | undefined>;
  /** The bytes of what a finished helper handed back (`signal done`), or none. */
  readonly resultBytes?: (ferret: FerretId) => Promise<number | undefined>;
  /** The machine's last ended packs (the one holding `ferret` left out), as per-turn figures; none where it keeps no index. */
  readonly packs?: (ferret: FerretId) => readonly PackFigures[];
}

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

/**
 * Reads transcripts into folds and assembles the Context answer. The only code here that touches the world is behind
 * the deps: one page at a time from Conversation, a store for the fold, a clock and a yield.
 */
export class ContextAnalyzer {
  #running = 0;
  readonly #reads: FoldReads;

  /** `reads` is the daemon's one reader of folds; without one the analyzer makes its own over its deps. */
  constructor(
    private readonly deps: ContextAnalyzerDeps,
    reads?: FoldReads,
  ) {
    this.#reads = reads ?? new FoldReads({ ...deps, pageBytes: CONTEXT_LIMITS.pageBytes });
  }

  /**
   * One answer, for ONE caller: `mayRead` is that caller's reach and decides which ferrets are in it. What callers share
   * is only the per-ferret work of folding a transcript ({@link FoldReads}); an answer is assembled for each caller from
   * the folds it may read, so a caller with less reach can never be handed another's pack. More than
   * {@link CONTEXT_LIMITS}.analyses answers at once are told to wait (429), so a busy pack can never stack up reads of the daemon.
   */
  async analyze(
    root: FerretId,
    scope: ContextScope,
    options: { readonly fresh: boolean; readonly mayRead: (ferret: string) => boolean },
  ): Promise<ContextAnalysis> {
    if (this.#running >= CONTEXT_LIMITS.analyses)
      throw new ApiError(
        429,
        `${String(CONTEXT_LIMITS.analyses)} context analyses are already running on this daemon; try again in a moment.`,
        'context_busy',
      );
    this.#running += 1;
    try {
      return await this.#analyze(root, scope, options);
    } finally {
      this.#running -= 1;
    }
  }

  /**
   * The tag of the answer `analyze` would give this caller, made from a look at the files and what Ferrets says, folding and
   * assembling nothing; `undefined` when it cannot be said (a fresh read, a ferret not at rest: see {@link FoldReads.stamp}).
   * Everything the answer says goes in but the clock: each ferret of the caller's reach with its fold, its sign-in history and
   * its name, the prices, the lead's launch record, what the helpers handed back, the comparison packs, the scope and the limits.
   */
  async tag(
    root: FerretId,
    scope: ContextScope,
    options: { readonly fresh: boolean; readonly mayRead: (ferret: string) => boolean },
  ): Promise<string | undefined> {
    if (options.fresh) return undefined;
    const summary = await this.deps.get(root);
    if (summary === undefined) return undefined;
    const members = (scope === 'self' ? [summary] : packOf(summary, await this.deps.list())).filter(member =>
      options.mayRead(member.id),
    );
    const stamps = await Promise.all(members.map(async member => await this.#reads.stamp(member.id)));
    if (stamps.some(stamp => stamp === undefined)) return undefined;
    const handed = members
      .filter(member => member.parent !== undefined && member.id !== root)
      .slice(0, SUB_FERRETS_SHOWN);
    const resultBytes = await Promise.all(
      handed.map(async member => await this.deps.resultBytes?.(member.id).catch(() => undefined)),
    );
    const launch = await this.deps.launchRecord?.(root).catch(() => undefined);
    return tagOf([
      'context',
      root,
      scope,
      summary.harness,
      members.map((member, at) => [member.id, member.parent, member.name, member.harness, stamps[at]]),
      resultBytes,
      launch,
      this.deps.packs?.(root) ?? [],
      ratesStamp(await this.deps.rates()),
      CONTEXT_LIMITS,
    ]);
  }

  async #analyze(
    root: FerretId,
    scope: ContextScope,
    options: { readonly fresh: boolean; readonly mayRead: (ferret: string) => boolean },
  ): Promise<ContextAnalysis> {
    const summary = await this.deps.get(root);
    if (summary === undefined) {
      this.#reads.forget(root);
      throw new ApiError(404, `no ferret ${root}`, 'not_found');
    }
    const members = (scope === 'self' ? [summary] : packOf(summary, await this.deps.list())).filter(member =>
      options.mayRead(member.id),
    );
    {
      const catalog = await this.deps.rates();
      const budget: Budget = {
        bytes: CONTEXT_LIMITS.readBytes,
        deadline: this.deps.nowMs() + CONTEXT_LIMITS.elapsedMs,
      };
      const reads: Read[] = new Array<Read>(members.length);
      let next = 0;
      const worker = async (): Promise<void> => {
        for (let at = next++; at < members.length; at = next++) {
          const member = members[at] as FerretSummary;
          try {
            reads[at] = await this.#reads.read(member.id, catalog, options.fresh, budget);
          } catch (error) {
            if (error instanceof ApiError && error.code === 'plugin_unavailable') throw error;
            this.#reads.forget(member.id);
            reads[at] = {
              fold: emptyFold(),
              status: 'unreadable',
              limited: false,
              note: 'Its transcript could not be read; its figures are omitted.',
            };
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONTEXT_LIMITS.ferrets, members.length) }, worker));
      if (reads.length > 0 && reads.every(read => read.status === 'unreadable'))
        throw new ApiError(503, reads[0]?.note ?? 'No transcript can supply usage figures.', 'context_unavailable');

      const folded: Folded[] = members.map((member, index) => {
        const read = reads[index] as Read;
        return {
          fold: read.fold,
          member: {
            id: member.id,
            ...(member.parent === undefined || member.id === root ? {} : { parent: member.parent }),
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
      const uncertain = reads.filter(read => read.status === 'unreadable').length;
      const stalled = reads.filter(read => read.stalled && !read.limited).length;
      const incomplete = reads.some(read => read.fold.incompleteUsage);
      const resultBytes = new Map<string, number>();
      for (const entry of folded.filter(item => item.member.parent !== undefined).slice(0, SUB_FERRETS_SHOWN)) {
        const bytes = await this.deps.resultBytes?.(entry.member.id).catch(() => undefined);
        if (bytes !== undefined) resultBytes.set(entry.member.id, bytes);
      }
      const launch = await this.deps.launchRecord?.(root).catch(() => undefined);
      const own = folded.find(entry => entry.member.id === root);
      const fixedLoad = fixedLoadOf({
        status: own?.member.status ?? 'unreadable',
        ferret: root,
        harness: summary.harness,
        fold: own?.fold,
        launch,
        why:
          this.deps.launchRecord === undefined ? 'Ferrets keeps no launch record on this daemon.' : 'No launch record',
      });
      const launchesWhy = reads.map(read => read.fold.launchesWhy).find(why => why !== undefined);
      return assembleContext({
        ferret: root,
        scope,
        now: this.deps.nowMs(),
        folded,
        fixedLoad,
        resultBytes,
        packs: this.deps.packs?.(root) ?? [],
        partial:
          limited === 0 && uncertain === 0 && stalled === 0 && !incomplete && launchesWhy === undefined
            ? null
            : {
                why:
                  launchesWhy !== undefined
                    ? launchesWhy
                    : incomplete
                      ? 'Some requests have incomplete usage records. Figures are a floor for complete requests.'
                      : uncertain > 0
                        ? `${String(uncertain)} of ${String(members.length)} ferrets have unknown usage figures; their financial figures are omitted. Other readable ferrets are counted.${limited > 0 ? ' A read limit also left some transcripts unfinished.' : ''}${stalled > 0 ? ' Some readers are paused at an incomplete or oversized record.' : ''}`
                        : stalled > 0
                          ? 'Reading is paused at an incomplete or oversized record. Figures cover only the validated prefixes; a later request retries after a minute.'
                          : `A read limit was reached (${String(CONTEXT_LIMITS.readBytes / 1024 / 1024)} MB or ${String(CONTEXT_LIMITS.elapsedMs / 1000)} seconds), so ${String(limited)} of ${String(members.length)} ferrets were not read to their end. What was read is kept: open Context again to read on.`,
                readFerrets: reads.filter(read => read.status === 'read').length,
                ofFerrets: members.length,
              },
      });
    }
  }
}
