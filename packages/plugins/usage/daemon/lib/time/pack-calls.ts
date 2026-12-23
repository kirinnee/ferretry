import { type FerretId, type FerretSummary, transcriptSourceIdentity } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { CallMeterApi } from '@ferretry/plugin-terminals/contract';
import { TIME_PACK_LIMITS, type TimeCalls, type TimePackCalls } from '../../../contract/index.ts';
import { CONTEXT_LIMITS, packOf } from '../context/analyzer.ts';
import type { Budget } from '../context/fold-reads.ts';
import type { TimeAnalyzer } from './analyzer.ts';
import { copyRuns } from './calls.ts';
import { NO_METER, NO_READINGS, readMeter } from './calls-analyzer.ts';
import { emptyTreeSum, finishTree, foldTree, mergeTrees, type TreeSum } from './calls-tree.ts';
import { finishedTime } from './fold.ts';
import { chooseLanes, readLeadFirst, treeOrder } from './pack.ts';

/**
 * THE COMMAND TREE OVER A WHOLE PACK: a lead and everything under it, what ran inside their shell commands added up
 * (docs/time.md, "The command tree over a pack"). The same read as the pack timeline: the lead first, then three ferrets at a time,
 * ONE budget for the whole answer (Context's 256 MB and 20 s), at most 40 ferrets (the lead, the ones running, the longest alive), all
 * inside the one gate Time shares. What a limit left out is `unread` or `partial` and said, never guessed.
 *
 * Each ferret is folded into an exact sum ({@link foldTree}), the sums are merged into one ({@link mergeTrees}) and only then is
 * that cut ({@link finishTree}): a tree that was cut once is never merged again.
 */

/** A stopped ferret's sum, kept in memory so a poll does not read its transcript again. */
interface KeptSum {
  readonly key: string;
  readonly sum: TreeSum;
  /** Where its transcript ended when it was read: the sum is used only while the file still ends there. */
  readonly file: string;
  readonly size: number;
  readonly checkpoint: string | undefined;
  /** The meter answered, with no rows for it: asked again before this is used (cheap), and dropped when it has rows now. */
  readonly noReadings: boolean;
  readonly identity: string | undefined;
  readonly bytes: number;
}

/** Memory only, least recently asked for first out, at most 16 MB (an estimate: a stack is a few hundred bytes). */
export const SUM_CACHE_LIMITS = { bytes: 16 * 1024 * 1024 } as const;
const BASE_BYTES = 1_024;
const STACK_BYTES = 220;
const WORD_BYTES = 40;

export const sumBytes = (sum: TreeSum): number => {
  let bytes = BASE_BYTES;
  for (const group of sum.groups.values()) bytes += STACK_BYTES * group.nodes.size + WORD_BYTES * group.alone.size;
  return bytes;
};

export class TreeSumCache {
  readonly #entries = new Map<string, KeptSum>();
  #bytes = 0;

  get(ferret: string, key: string): KeptSum | undefined {
    const entry = this.#entries.get(ferret);
    if (entry?.key !== key) return undefined;
    this.#entries.delete(ferret);
    this.#entries.set(ferret, entry);
    return entry;
  }

  set(ferret: string, entry: Omit<KeptSum, 'bytes'>): void {
    this.delete(ferret);
    const bytes = sumBytes(entry.sum);
    if (bytes > SUM_CACHE_LIMITS.bytes) return; // one that alone would not fit is never kept
    for (const [other, old] of this.#entries) {
      if (this.#bytes + bytes <= SUM_CACHE_LIMITS.bytes) break;
      this.#bytes -= old.bytes;
      this.#entries.delete(other);
    }
    this.#entries.set(ferret, { ...entry, bytes });
    this.#bytes += bytes;
  }

  delete(ferret: string): void {
    const entry = this.#entries.get(ferret);
    if (entry !== undefined) this.#bytes -= entry.bytes;
    this.#entries.delete(ferret);
  }
}

/** A ferret stopped for less than this may still be given readings by the meter; it is read again, not kept. */
const SETTLED_MS = 60_000;

export interface TimePackCallsDeps {
  readonly analyzer: Pick<TimeAnalyzer, 'gated' | 'advance' | 'fileState'>;
  readonly get: (ferret: FerretId) => Promise<FerretSummary | undefined>;
  readonly list: () => Promise<readonly FerretSummary[]>;
  /** The meter, when this daemon has one. It does NOT check who asks: the route has checked the caller's reach before this runs. */
  readonly meter: () => CallMeterApi | undefined;
  readonly nowMs: () => number;
  /** Given the loop back between two ferrets, so a pack of 40 is never one long hold of it. */
  readonly yieldToLoop?: () => Promise<void>;
  readonly cache?: TreeSumCache;
}

/** What one ferret's read gave. */
interface Part {
  readonly status: 'read' | 'partial' | 'unread' | 'unreadable';
  readonly live: boolean;
  readonly sum: TreeSum | undefined;
  /** The meter's answer for this ferret; undefined when it was never asked. */
  readonly meter: TimeCalls['meter'] | undefined;
  /** Shell runs that the meter has no numbers for. */
  readonly noReadings: boolean;
}

const SHOWING = (shown: number, total: number): string =>
  `Showing ${String(shown)} of ${String(total)} ferrets: the lead, the ones still running and the longest alive.`;

const UNREAD: Part = { status: 'unread', live: false, sum: undefined, meter: undefined, noReadings: false };

export class TimePackCallsAnalyzer {
  readonly #cache: TreeSumCache;
  constructor(private readonly deps: TimePackCallsDeps) {
    this.#cache = deps.cache ?? new TreeSumCache();
  }

  /** One answer for ONE caller: `mayRead` is that caller's reach, so a ferret never gets its lead, a sibling or a count of them. */
  async analyze(root: FerretId, mayRead: (ferret: string) => boolean): Promise<TimePackCalls> {
    return await this.deps.analyzer.gated(async () => await this.#analyze(root, mayRead));
  }

  async #analyze(rootId: FerretId, mayRead: (ferret: string) => boolean): Promise<TimePackCalls> {
    const { deps } = this;
    const summary = await deps.get(rootId);
    if (summary === undefined) throw new ApiError(404, `no ferret ${rootId}`, 'not_found');
    const readable = packOf(summary, await deps.list()).filter(member => mayRead(member.id));
    const { order } = treeOrder(summary, readable);
    const now = deps.nowMs();
    const shown = chooseLanes(order, now, TIME_PACK_LIMITS.lanes);
    const members = order.filter(member => shown.has(member.id));
    // A daemon with no meter (this computer measures nothing) can have no tree: answered at once, no transcript is read.
    if (deps.meter() === undefined)
      return {
        v: 1,
        ferret: rootId,
        computedAt: new Date(deps.nowMs()).toISOString() as TimePackCalls['computedAt'],
        live: false,
        tree: finishTree(emptyTreeSum()),
        ferrets: {
          total: order.length,
          shown: members.length,
          read: 0,
          partial: 0,
          unread: 0,
          unreadable: 0,
          noReadings: 0,
        },
        meter: { state: 'off', why: NO_METER },
        ...(order.length > members.length ? { note: SHOWING(members.length, order.length) } : {}),
      };
    const budget: Budget = { bytes: CONTEXT_LIMITS.readBytes, deadline: now + CONTEXT_LIMITS.elapsedMs };
    const parts = new Map<string, Part>();
    await readLeadFirst(summary, members, async member => {
      parts.set(member.id, await this.#read(member, budget, now));
      await deps.yieldToLoop?.();
    });
    const all = members.map(member => parts.get(member.id) ?? UNREAD);
    const count = (status: Part['status']): number => all.filter(part => part.status === status).length;
    const ferrets = {
      total: order.length,
      shown: members.length,
      read: count('read'),
      partial: count('partial'),
      unread: count('unread'),
      unreadable: count('unreadable'),
      noReadings: all.filter(part => part.noReadings).length,
    };
    const answered = all.flatMap(part => (part.meter === undefined ? [] : [part.meter]));
    const meter: TimeCalls['meter'] = answered.some(each => each.state === 'on')
      ? { state: 'on' }
      : (answered[0] ?? { state: 'on' });
    const notes = [
      order.length > members.length ? SHOWING(members.length, order.length) : undefined,
      ferrets.partial + ferrets.unread > 0
        ? `Read so far: ${String(ferrets.read)} of ${String(members.length)} ferrets.`
        : undefined,
    ].filter((note): note is string => note !== undefined);
    return {
      v: 1,
      ferret: rootId,
      computedAt: new Date(deps.nowMs()).toISOString() as TimePackCalls['computedAt'],
      live: all.some(part => part.live),
      tree: finishTree(mergeTrees(all.flatMap(part => (part.sum === undefined ? [] : [part.sum])))),
      ferrets,
      meter,
      ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
    };
  }

  /** One ferret: its sum from memory when nothing of it can have changed, else the shared read and the meter's rows. */
  async #read(member: FerretSummary, budget: Budget, now: number): Promise<Part> {
    const { analyzer } = this.deps;
    const stopped = member.state === 'stopped';
    const key = `${member.createdAt}|${member.stateAt}|${member.finishedAt ?? ''}`;
    const kept = stopped ? this.#cache.get(member.id, key) : undefined;
    // A kept sum is used only while its file still ends where it did (a probe folds nothing): one that grew after the stop is read again.
    if (kept !== undefined) {
      const state = await analyzer
        .fileState(member.id, { from: kept.size, file: kept.file, checkpoint: kept.checkpoint })
        .catch(() => undefined);
      if (state?.file === kept.file && state.size === kept.size) {
        if (!kept.noReadings)
          return { status: 'read', live: false, sum: kept.sum, meter: { state: 'on' }, noReadings: false };
        // Kept with no readings: only the meter is asked again. Still nothing (or it fails): the kept sum stands. Rows now: read it again.
        const again = await readMeter(this.deps.meter(), member.id, kept.identity, true);
        if (again.meter.state !== 'on')
          return {
            status: 'read',
            live: false,
            sum: kept.sum,
            meter: { state: 'off', why: NO_READINGS },
            noReadings: true,
          };
      }
      this.#cache.delete(member.id);
    }
    if (budget.bytes <= 0 || this.deps.nowMs() >= budget.deadline) return UNREAD;
    try {
      const advanced = await analyzer.advance(member.id, budget);
      if (advanced.status === 'unreadable')
        return { status: 'unreadable', live: false, sum: undefined, meter: undefined, noReadings: false };
      const whole = advanced.status === 'read';
      const live = !stopped && whole;
      if (advanced.fold.startedAt === undefined)
        return { status: whole ? 'read' : 'partial', live, sum: undefined, meter: undefined, noReadings: false };
      const fold = finishedTime(advanced.fold, undefined, false);
      // The runs are the fold's own while the meter is asked: a run that ends meanwhile must not be counted without a reading.
      const runs = copyRuns(fold.runs);
      const shellRuns = runs.long.length > 0;
      const identity = transcriptSourceIdentity(fold.file);
      const found = await readMeter(this.deps.meter(), member.id, identity, shellRuns);
      const sum = foldTree(runs, found.readings);
      // "no readings" is the meter's own answer of none for this ferret; a meter that failed or is missing says so in its own words instead
      const noReadings = found.meter.state === 'off' && found.meter.why === NO_READINGS && shellRuns;
      // A finished ferret is kept when it was read to its end, it stopped long enough ago that late readings are in, and the meter ANSWERED
      // (with rows, or with none for it). A meter that failed is not an answer: nothing is kept then.
      if (
        stopped &&
        whole &&
        (found.meter.state === 'on' || found.meter.why === NO_READINGS) &&
        now - Date.parse(member.finishedAt ?? member.stateAt) > SETTLED_MS
      )
        this.#cache.set(member.id, {
          key,
          sum,
          file: fold.file,
          size: fold.size,
          checkpoint: fold.checkpoint,
          noReadings,
          identity,
        });
      return {
        status: whole ? 'read' : 'partial',
        live,
        sum,
        meter: found.meter,
        noReadings,
      };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'plugin_unavailable') throw error;
      return { status: 'unreadable', live: false, sum: undefined, meter: undefined, noReadings: false };
    }
  }
}
