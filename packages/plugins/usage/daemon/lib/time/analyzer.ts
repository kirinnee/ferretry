import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { AnalyticsPricingRate, TimeAnalysis } from '../../../contract/index.ts';
import { CONTEXT_LIMITS, packOf } from '../context/analyzer.ts';
import type { Budget, FoldReads, FoldReadsDeps } from '../context/fold-reads.ts';
import { assembleTime, type CostRead, type TimeWindow } from './assemble.ts';
import type { TimeFoldCache } from './cache.ts';
import { emptyTime, finishedTime, foldTime, type TimeFold } from './fold.ts';

export interface TimeAnalyzerDeps {
  readonly events: FoldReadsDeps['events'];
  /** Context's reader of folds: the cost is taken from the very fold the Context page shows, so both pages agree to the micro. */
  readonly costs: Pick<FoldReads, 'read'> & Partial<Pick<FoldReads, 'stamp'>>;
  readonly cache: TimeFoldCache;
  readonly get: (ferret: FerretId) => Promise<FerretSummary | undefined>;
  /** Every ferret, to count the helpers of the one asked for; without it the answer says none. */
  readonly list?: () => Promise<readonly FerretSummary[]>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly nowMs: () => number;
  readonly yieldToLoop: () => Promise<void>;
}

export interface Advanced {
  readonly fold: TimeFold;
  readonly status: TimeAnalysis['status'];
  readonly note: string | undefined;
}

const NOT_FOUND = 'It has no transcript yet that this daemon can prove is its own, so it has no timeline.';
const UNSUPPORTED = 'Its harness keeps no transcript bytes to read, so it has no timeline.';
const UNREADABLE = 'Its transcript could not be read, so it has no timeline.';
const LIMIT = 'Not read to its end: the read limit was reached. Open Time again to read on.';
const PAUSED = 'Reading paused: the next transcript record is incomplete or too large. A later request retries.';

const refusal = (code: string): string =>
  code === 'not_found' ? NOT_FOUND : code === 'unsupported' ? UNSUPPORTED : UNREADABLE;

/**
 * THE LIMITS are Context's own (`CONTEXT_LIMITS`): analyses that may run at once, bytes and seconds one answer may read, and the
 * bytes of one page. A caller cannot widen one, and what a limit cut is said in the answer's note.
 *
 * Reads transcripts into time folds and answers for one ferret. One read per ferret at a time (a second request for the same
 * ferret joins the first), and at most {@link CONTEXT_LIMITS}.analyses answers at once on the whole daemon: one more is told
 * it is busy, so a screen that polls can never stack reads of the daemon.
 */
export class TimeAnalyzer {
  #running = 0;
  readonly #inflight = new Map<string, Promise<Advanced>>();

  constructor(private readonly deps: TimeAnalyzerDeps) {}

  async analyze(
    root: FerretId,
    window: TimeWindow,
    options: { readonly breakdown?: boolean } = {},
  ): Promise<TimeAnalysis> {
    return await this.gated(async () => await this.#analyze(root, window, options.breakdown === true));
  }

  /** The one gate Time and Pack share: at most {@link CONTEXT_LIMITS}.analyses answers of either at once, one more is told it is busy. */
  async gated<T>(work: () => Promise<T>): Promise<T> {
    if (this.#running >= CONTEXT_LIMITS.analyses)
      throw new ApiError(
        429,
        `${String(CONTEXT_LIMITS.analyses)} time analyses are already running on this daemon; try again in a moment.`,
        'time_busy',
      );
    this.#running += 1;
    try {
      return await work();
    } finally {
      this.#running -= 1;
    }
  }

  async #analyze(root: FerretId, window: TimeWindow, breakdown: boolean): Promise<TimeAnalysis> {
    const summary = await this.deps.get(root);
    if (summary === undefined) {
      this.deps.cache.remove(root);
      throw new ApiError(404, `no ferret ${root}`, 'not_found');
    }
    const deadline = this.deps.nowMs() + CONTEXT_LIMITS.elapsedMs;
    const advanced = await this.advance(root, { bytes: CONTEXT_LIMITS.readBytes, deadline });
    const cost = await this.cost(root, { bytes: CONTEXT_LIMITS.readBytes, deadline });
    // A read the limit stopped has seen the transcript only to where it stopped: it ends at the last event it read, and
    // time it did not read is never counted as any kind.
    const helpers = this.deps.list === undefined ? 0 : packOf(summary, await this.deps.list()).length - 1;
    const live = summary.state !== 'stopped' && advanced.status === 'read';
    const now = this.deps.nowMs();
    return assembleTime({
      ferret: root,
      fold: finishedTime(
        advanced.fold,
        live ? now : undefined,
        summary.state === 'working' || summary.state === 'starting',
      ),
      live,
      helpers,
      now,
      window,
      breakdown,
      status: advanced.status,
      note: advanced.note,
      cost,
      computedAt: new Date(now).toISOString() as TimeAnalysis['computedAt'],
    });
  }

  async cost(ferret: FerretId, budget: Budget): Promise<CostRead | undefined> {
    try {
      const read = await this.deps.costs.read(ferret, await this.deps.rates(), false, budget);
      return {
        fold: read.fold,
        status: read.status,
        note: read.note,
        transient: read.limited || read.stalled === true,
      };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'plugin_unavailable') throw error;
      return undefined;
    }
  }

  /**
   * What this ferret's timeline AND its cost stand on, from a look at the files: `undefined` unless both folds are held, no read is
   * in flight, and each ends exactly where its file does (see {@link FoldReads.stamp}). Nothing is folded or copied.
   */
  async stamp(ferret: FerretId): Promise<string | undefined> {
    const fold = this.deps.cache.peek(ferret);
    if (fold === undefined || this.#inflight.has(ferret)) return undefined;
    const now = await this.fileState(ferret, { from: fold.offset, file: fold.file, checkpoint: fold.checkpoint }).catch(
      () => undefined,
    );
    if (now === undefined || now.file !== fold.file || now.size !== fold.size || fold.offset !== fold.size)
      return undefined;
    const cost = await this.deps.costs.stamp?.(ferret);
    return cost === undefined
      ? undefined
      : JSON.stringify([fold.file, fold.offset, fold.checkpoint, fold.spendFromOffset, fold.ownerCreatedAt, cost]);
  }

  /** Where the transcript ends now, by a probe that folds nothing: its file and size, or undefined when that cannot be proved. */
  async fileState(
    ferret: FerretId,
    at: { readonly from: number; readonly file: string; readonly checkpoint: string | undefined },
  ): Promise<{ readonly file: string; readonly size: number } | undefined> {
    const page = await this.deps.events(ferret, {
      from: at.from,
      maxBytes: 1,
      validateOnly: true,
      file: at.file,
      ...(at.checkpoint === undefined ? {} : { checkpoint: at.checkpoint }),
    });
    return page.ok ? { file: page.value.file, size: page.value.size } : undefined;
  }

  /** One read per ferret at a time: a second request (Time or Pack) joins the one in flight. */
  async advance(ferret: FerretId, budget: Budget): Promise<Advanced> {
    const joined = this.#inflight.get(ferret);
    if (joined !== undefined) return await joined;
    const work = this.#read(ferret, budget).finally(() => this.#inflight.delete(ferret));
    this.#inflight.set(ferret, work);
    return await work;
  }

  /** Reads the transcript on from where the cached fold stopped, one page at a time, until its end or a limit. */
  async #read(ferret: FerretId, budget: Budget): Promise<Advanced> {
    const { cache } = this.deps;
    let fold = cache.get(ferret) ?? emptyTime();
    let restarted = false;
    const exhausted = (): boolean => budget.bytes <= 0 || this.deps.nowMs() >= budget.deadline;
    for (;;) {
      const probe = exhausted();
      const page = await this.deps.events(ferret, {
        from: fold.offset,
        maxBytes: probe ? 1 : CONTEXT_LIMITS.pageBytes,
        ...(probe ? { validateOnly: true } : {}),
        ...(fold.file === '' ? {} : { file: fold.file }),
        ...(fold.checkpoint === undefined ? {} : { checkpoint: fold.checkpoint }),
      });
      if (!page.ok) {
        cache.remove(ferret);
        if (page.error.code === 'log_cursor_stale' && !restarted) {
          restarted = true;
          fold = emptyTime();
          continue;
        }
        return { fold: emptyTime(), status: 'unreadable', note: refusal(page.error.code) };
      }
      const read = page.value;
      if (
        fold.offset > 0 &&
        (read.spendFromOffset !== fold.spendFromOffset || read.ownerCreatedAt !== fold.ownerCreatedAt) &&
        !restarted
      ) {
        restarted = true;
        cache.remove(ferret);
        fold = emptyTime();
        continue;
      }
      if (probe) {
        fold.file = read.file;
        fold.checkpoint = read.checkpoint;
        fold.size = read.size;
        cache.set(ferret, fold);
        return { fold, status: 'partial', note: LIMIT };
      }
      fold.spendFromOffset = read.spendFromOffset;
      fold.ownerCreatedAt = read.ownerCreatedAt;
      foldTime(fold, read.events);
      const moved = read.end - read.from;
      budget.bytes -= moved;
      fold.offset = read.end;
      fold.file = read.file;
      fold.checkpoint = read.checkpoint;
      fold.size = read.size;
      // A fold too large to keep is still answered from; the next read starts over.
      cache.set(ferret, fold);
      if (read.end >= read.size) return { fold, status: 'read', note: undefined };
      if (moved === 0) return { fold, status: 'partial', note: PAUSED };
      await this.deps.yieldToLoop();
    }
  }
}
