import type { CallMeterRow } from '@ferretry/plugin-terminals/contract';
import type { CallRow, CommandGroup, ToolRow } from '../../../contract/index.ts';
import { TIME_CALLS_LIMITS } from '../../../contract/index.ts';
import { isShellTool } from '../context/tool-kind.ts';

/**
 * THE RUNS OF ONE FERRET that did work, kept by Time's own fold in ONE pass and in bounded memory (docs/time.md, "Calls"). A run
 * that only waited (a sleep, watching CI, waiting for a ferret) is in none of it: those are under "This ferret".
 *
 * A run is what Command cost counts (a command left running is ONE run however many handles it holds; a poll is none): the fold
 * calls {@link recordRun} where it closes a run, and `command-agree.test.ts` holds the two folds to the same rule.
 *
 * BOUNDED: the {@link TIME_CALLS_LIMITS}.calls slowest runs, the {@link LONG_SHELL} longest SHELL runs (the only ones a meter
 * reading can exist for), at most {@link MAX_TOOLS} tools (a run of a tool past that is counted in `other`), and per tool its
 * times in FIXED BUCKETS 1.2 times apart, answered by the bucket's middle: the median is off by 9.1% at most.
 */

/** A finished run, as the fold keeps it: epoch ms, and nothing that names what it ran. */
export interface RunRecord {
  readonly tool: string;
  readonly group: CommandGroup;
  readonly from: number;
  readonly ms: number;
  readonly failed: boolean;
  readonly offset: number;
}

/** What one tool's runs add up to. */
interface ToolStat {
  calls: number;
  failed: number;
  endUnknown: number;
  /** Of the runs with a known end: how many, their total and the slowest. */
  known: number;
  sumMs: number;
  slowestMs: number;
  /** Runs per bucket of time; a bucket that holds none is absent. */
  buckets: Record<number, number>;
}

export interface RunsFold {
  /** The slowest runs, longest first. */
  slow: RunRecord[];
  /** The longest shell runs, in no order (cut to {@link LONG_SHELL} when it passes twice that); `floor` is the time the last cut left. */
  long: RunRecord[];
  floor: number;
  /** Keyed by a name a transcript chose, so a Map: `constructor` and `__proto__` are names like any other. */
  tools: Map<string, ToolStat>;
  /** Runs of tools that did not fit the table. */
  other: number;
  /** Runs that only waited: counted, never kept. */
  waited: number;
}

export const emptyRuns = (): RunsFold => ({ slow: [], long: [], floor: 0, tools: new Map(), other: 0, waited: 0 });

/** A copy that `recordRun` may write to without touching `runs`: a record is never changed, so the lists are copied and the tool stats one level down. */
export const copyRuns = (runs: RunsFold): RunsFold => ({
  ...runs,
  slow: [...runs.slow],
  long: [...runs.long],
  tools: new Map([...runs.tools].map(([tool, stat]) => [tool, { ...stat, buckets: { ...stat.buckets } }])),
});

export const MAX_TOOLS = 120;
const LONG_SHELL = 1_000;
const BUCKET_RATIO = 1.2;
const LOG_RATIO = Math.log(BUCKET_RATIO);
const HEAVIEST_EACH = 25;

const bucketOf = (ms: number): number => (ms < 1 ? 0 : Math.floor(Math.log(ms) / LOG_RATIO) + 1);
const middleOf = (at: number): number => (at === 0 ? 0 : (BUCKET_RATIO ** (at - 1) * (1 + BUCKET_RATIO)) / 2);

/** How many rows of memory a runs fold holds, for the cache's estimate. */
export const runRows = (runs: RunsFold): number =>
  runs.slow.length +
  runs.long.length / 2 +
  [...runs.tools.values()].reduce((sum, tool) => sum + 1 + Object.keys(tool.buckets).length / 4, 0);

/** Every run counted, those past the tool table included. */
export const callsTotal = (runs: RunsFold): number =>
  runs.other + [...runs.tools.values()].reduce((sum, tool) => sum + tool.calls, 0);

/** Puts `item` in the sorted `list` when it is among the `limit` first. */
function keepLongest<T>(list: T[], item: T, limit: number, order: (a: T, b: T) => number): void {
  const last = list.at(-1);
  if (list.length >= limit && last !== undefined && order(item, last) >= 0) return;
  list.push(item);
  list.sort(order);
  if (list.length > limit) list.length = limit;
}

const longestFirst = (a: RunRecord, b: RunRecord): number => b.ms - a.ms || a.from - b.from;

/**
 * One run ended, with its end known (`ms` set) or not (`ms` undefined: counted, never timed). A run that only waited is
 * not recorded at all.
 */
export function recordRun(
  runs: RunsFold,
  run: Omit<RunRecord, 'ms'> & { readonly ms: number | undefined; readonly waiting: boolean },
): void {
  if (run.waiting) {
    runs.waited += 1;
    return;
  }
  const found = runs.tools.get(run.tool);
  if (found === undefined && runs.tools.size >= MAX_TOOLS) {
    runs.other += 1;
    return;
  }
  const stat = found ?? { calls: 0, failed: 0, endUnknown: 0, known: 0, sumMs: 0, slowestMs: 0, buckets: {} };
  runs.tools.set(run.tool, stat);
  stat.calls += 1;
  if (run.failed) stat.failed += 1;
  if (run.ms === undefined) {
    stat.endUnknown += 1;
    return;
  }
  const record = {
    tool: run.tool,
    group: run.group,
    from: run.from,
    ms: run.ms,
    failed: run.failed,
    offset: run.offset,
  };
  stat.known += 1;
  stat.sumMs += run.ms;
  stat.slowestMs = Math.max(stat.slowestMs, run.ms);
  const bucket = bucketOf(run.ms);
  stat.buckets[bucket] = (stat.buckets[bucket] ?? 0) + 1;
  keepLongest(runs.slow, record, TIME_CALLS_LIMITS.calls, longestFirst);
  if (isShellTool(run.tool) && run.ms >= runs.floor) {
    runs.long.push(record);
    if (runs.long.length >= 2 * LONG_SHELL) {
      runs.long.sort(longestFirst);
      runs.long.length = LONG_SHELL;
      runs.floor = runs.long.at(-1)?.ms ?? 0;
    }
  }
}

/** The middle of the bucket the median falls in, never above the slowest. */
function medianOf(stat: ToolStat): number | null {
  if (stat.known === 0) return null;
  const rank = Math.ceil(stat.known / 2);
  let seen = 0;
  let at = 0;
  for (const bucket of Object.keys(stat.buckets)
    .map(Number)
    .sort((a, b) => a - b)) {
    at = bucket;
    seen += stat.buckets[bucket] ?? 0;
    if (seen >= rank) break;
  }
  return Math.min(Math.round(middleOf(at)), stat.slowestMs);
}

/** What the meter said of each call, by its place in the transcript. */
export type Readings = ReadonlyMap<number, CallMeterRow> | undefined;

const seenNumbers = (
  reading: CallMeterRow | undefined,
): reading is CallMeterRow & { cpuMs: number; peakBytes: number } =>
  reading?.how === 'seen' && reading.cpuMs !== null && reading.peakBytes !== null;

const rowOf = (run: RunRecord, startedAt: number, readings: Readings): CallRow => {
  const found = readings?.get(run.offset);
  const from = Math.max(0, run.from - startedAt);
  return {
    tool: run.tool,
    group: run.group,
    from,
    to: from + run.ms,
    ms: run.ms,
    failed: run.failed,
    offset: run.offset,
    reading:
      found === undefined ? null : { how: found.how, cpuMs: found.cpuMs, peakBytes: found.peakBytes, why: found.why },
  };
};

export const slowestRows = (runs: RunsFold, startedAt: number, readings: Readings): CallRow[] =>
  runs.slow.map(run => rowOf(run, startedAt, readings));

/** The kept shell runs the meter put numbers on: the top 25 by CPU and the top 25 by memory, without doubles, most CPU first. */
export function heaviestRows(runs: RunsFold, startedAt: number, readings: Readings): CallRow[] {
  const read = runs.long.flatMap(run => {
    const reading = readings?.get(run.offset);
    return seenNumbers(reading) ? [{ run, cpu: reading.cpuMs, peak: reading.peakBytes }] : [];
  });
  const picked = new Set([
    ...[...read].sort((a, b) => b.cpu - a.cpu).slice(0, HEAVIEST_EACH),
    ...[...read].sort((a, b) => b.peak - a.peak).slice(0, HEAVIEST_EACH),
  ]);
  return [...picked].sort((a, b) => b.cpu - a.cpu || b.peak - a.peak).map(item => rowOf(item.run, startedAt, readings));
}

/**
 * The tools, the one that took most time first. CPU is added up and the peak is the largest over the tool's kept shell runs that
 * have a number: at least, and `runsLeftOut` says how many timed runs were not among the kept ones.
 */
export function toolRows(runs: RunsFold, readings: Readings): { rows: ToolRow[]; total: number } {
  const entries = [...runs.tools.entries()].sort(
    ([nameA, a], [nameB, b]) => b.sumMs - a.sumMs || b.calls - a.calls || nameA.localeCompare(nameB),
  );
  const kept = new Map<string, number>();
  for (const run of runs.long) kept.set(run.tool, (kept.get(run.tool) ?? 0) + 1);
  const rows = entries.slice(0, TIME_CALLS_LIMITS.tools).map(([tool, stat]): ToolRow => {
    const seen = runs.long.flatMap(run => {
      const reading = readings?.get(run.offset);
      return run.tool === tool && seenNumbers(reading) ? [reading] : [];
    });
    const shell = isShellTool(tool);
    return {
      tool,
      shell,
      calls: stat.calls,
      failed: stat.failed,
      endUnknown: stat.endUnknown,
      totalMs: stat.sumMs,
      medianMs: medianOf(stat),
      slowestMs: stat.known === 0 ? null : stat.slowestMs,
      cpuMs: seen.length === 0 ? null : seen.reduce((sum, row) => sum + row.cpuMs, 0),
      peakBytes: seen.length === 0 ? null : Math.max(...seen.map(row => row.peakBytes)),
      read: seen.length,
      runsLeftOut: shell ? stat.known - (kept.get(tool) ?? 0) : 0,
    };
  });
  return { rows, total: entries.length };
}
