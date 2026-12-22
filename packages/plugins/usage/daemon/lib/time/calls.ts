import type { CallRow, CommandGroup, ToolRow } from '../../../contract/index.ts';
import { TIME_CALLS_LIMITS } from '../../../contract/index.ts';
import { isShellTool } from '../context/tool-kind.ts';

/**
 * THE RUNS OF ONE FERRET, kept by Time's own fold in ONE pass and in bounded memory (docs/time.md, "Calls").
 *
 * A run is what Command cost counts (a command left running is ONE run however many handles it holds; a poll is none): the
 * fold calls {@link recordRun} where it closes a foreground call or a command beside, so the two folds share the one rule and
 * `command-agree.test.ts` holds them to it.
 *
 * BOUNDED: the 50 slowest runs that worked and the 50 slowest that only waited (their tool, group, place and time, nothing else),
 * the {@link LONG_SHELL} longest SHELL runs (the only ones a meter reading can exist for), at most {@link MAX_TOOLS} tools (a run of
 * a tool past that is counted in `other`), and per tool its time in FIXED BUCKETS: a bucket is 1.2 times as wide as the one
 * below, and a bucket is answered by its middle, so the median is off by under 10% (9.1% at most). A median needs no list of times.
 */

/** A finished run, as the fold keeps it: epoch ms, and nothing that names what it ran. */
export interface RunRecord {
  readonly tool: string;
  readonly group: CommandGroup;
  readonly from: number;
  readonly ms: number;
  readonly failed: boolean;
  readonly offset: number;
  /** Time's own word for it: a sleep, watching CI or waiting for a ferret waits; everything else works. */
  readonly waiting: boolean;
}

export interface ToolStat {
  calls: number;
  failed: number;
  endUnknown: number;
  /** Of the runs with a known end: how many, and the slowest. */
  known: number;
  sumMs: number;
  slowestMs: number;
  /** Runs per bucket of time; a bucket that holds none is absent. */
  buckets: Record<number, number>;
}

export interface RunsFold {
  /** The slowest runs that worked and the slowest that waited, longest first. */
  slow: RunRec[];
  waits: RunRec[];
  /** The longest shell runs, as the fold goes on in no order (cut to {@link LONG_SHELL} when it passes twice that), and the time the last cut left as the floor. */
  long: RunRec[];
  floor: number;
  tools: Record<string, ToolStat>;
  /** Runs of tools that did not fit the table. */
  other: number;
}
type RunRec = RunRecord;

export const emptyRuns = (): RunsFold => ({ slow: [], waits: [], long: [], floor: 0, tools: {}, other: 0 });

export const MAX_TOOLS = 120;
/** How many of a ferret's longest shell runs the fold keeps for the meter's numbers. */
export const LONG_SHELL = 1_000;
/** Each bucket is this much wider than the one below: the median is answered by the middle of its bucket, off by (RATIO-1)/(RATIO+1) = 9.1% at most. */
export const BUCKET_RATIO = 1.2;
const LOG_RATIO = Math.log(BUCKET_RATIO);

const bucketOf = (ms: number): number => (ms < 1 ? 0 : Math.floor(Math.log(ms) / LOG_RATIO) + 1);
/** The middle of bucket `at`: bucket 0 is under a millisecond. */
const middleOf = (at: number): number => (at === 0 ? 0 : (BUCKET_RATIO ** (at - 1) * (1 + BUCKET_RATIO)) / 2);

/** How many rows of memory a runs fold holds, for the cache's estimate. */
export const runRows = (runs: RunsFold): number =>
  runs.slow.length +
  runs.waits.length +
  runs.long.length / 2 +
  Object.values(runs.tools).reduce((sum, tool) => sum + 1 + Object.keys(tool.buckets).length / 4 + 0, 0);

/** One run ended, with its end known (`ms` set) or not (`ms` undefined: counted, never timed). */
export function recordRun(runs: RunsFold, run: Omit<RunRecord, 'ms'> & { readonly ms: number | undefined }): void {
  const found = runs.tools[run.tool];
  if (found === undefined && Object.keys(runs.tools).length >= MAX_TOOLS) {
    runs.other += 1;
    return;
  }
  const stat: ToolStat = found ?? { calls: 0, failed: 0, endUnknown: 0, known: 0, sumMs: 0, slowestMs: 0, buckets: {} };
  runs.tools[run.tool] = stat;
  stat.calls += 1;
  if (run.failed) stat.failed += 1;
  if (run.ms === undefined) {
    stat.endUnknown += 1;
    return;
  }
  const { ms } = run;
  stat.known += 1;
  stat.sumMs += ms;
  stat.slowestMs = Math.max(stat.slowestMs, ms);
  const bucket = bucketOf(ms);
  stat.buckets[bucket] = (stat.buckets[bucket] ?? 0) + 1;
  const record = { ...run, ms };
  keepLongest(
    record.waiting ? runs.waits : runs.slow,
    record,
    TIME_CALLS_LIMITS.calls,
    (a, b) => b.ms - a.ms || a.from - b.from,
  );
  if (isShellTool(run.tool) && ms >= runs.floor) {
    runs.long.push(record);
    if (runs.long.length >= 2 * LONG_SHELL) {
      runs.long.sort((a, b) => b.ms - a.ms || a.from - b.from);
      runs.long.length = LONG_SHELL;
      runs.floor = runs.long.at(-1)?.ms ?? 0;
    }
  }
}

/** Puts `item` in the sorted `list` when it is among the `limit` first. */
function keepLongest<T>(list: T[], item: T, limit: number, order: (a: T, b: T) => number): void {
  const last = list.at(-1);
  if (list.length >= limit && last !== undefined && order(item, last) >= 0) return;
  list.push(item);
  list.sort(order);
  if (list.length > limit) list.length = limit;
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

/** What the meter said of one call, by place: only the numbers. */
export interface Reading {
  readonly how: 'seen' | 'shared' | 'none';
  readonly cpuMs: number | null;
  readonly peakBytes: number | null;
  readonly why: 'together' | 'other' | 'running' | 'short' | null;
}
export type Readings = ReadonlyMap<number, Reading> | undefined;

const noReading = (readings: Readings, offset: number): CallRow['reading'] => {
  const found = readings?.get(offset);
  return found === undefined
    ? null
    : { how: found.how, cpuMs: found.cpuMs, peakBytes: found.peakBytes, why: found.why };
};

const rowOf = (run: RunRecord, startedAt: number, readings: Readings): CallRow => ({
  tool: run.tool,
  group: run.group,
  from: Math.max(0, run.from - startedAt),
  to: Math.max(0, run.from - startedAt) + run.ms,
  ms: run.ms,
  failed: run.failed,
  waiting: run.waiting,
  offset: run.offset,
  reading: noReading(readings, run.offset),
});

/** The slowest runs that worked and those that waited, longest first, as offsets from the ferret's start. */
export const slowestRows = (runs: RunsFold, startedAt: number, readings: Readings): CallRow[] =>
  [...runs.slow, ...runs.waits]
    .sort((a, b) => b.ms - a.ms || a.from - b.from)
    .map(run => rowOf(run, startedAt, readings));

const HEAVIEST_EACH = 25;
const seenNumbers = (reading: Reading | undefined): reading is Reading & { cpuMs: number; peakBytes: number } =>
  reading?.how === 'seen' && reading.cpuMs !== null && reading.peakBytes !== null;

/** The kept shell runs the meter put numbers on: the top 25 by CPU and the top 25 by memory, without doubles, most CPU first. */
export function heaviestRows(runs: RunsFold, startedAt: number, readings: Readings): CallRow[] {
  const read = runs.long.flatMap(run => {
    const reading = readings?.get(run.offset);
    return seenNumbers(reading) ? [{ run, cpu: reading.cpuMs, peak: reading.peakBytes }] : [];
  });
  const byCpu = [...read].sort((a, b) => b.cpu - a.cpu).slice(0, HEAVIEST_EACH);
  const byPeak = [...read].sort((a, b) => b.peak - a.peak).slice(0, HEAVIEST_EACH);
  const picked = new Set([...byCpu, ...byPeak]);
  return [...picked].sort((a, b) => b.cpu - a.cpu || b.peak - a.peak).map(item => rowOf(item.run, startedAt, readings));
}

/**
 * The tools, most time first. CPU is added up and the peak is the largest over the tool's kept shell runs that have a number: at
 * least, and `runsLeftOut` says how many of its timed runs were not among the kept ones.
 */
export function toolRows(runs: RunsFold, readings: Readings): { rows: ToolRow[]; total: number } {
  const entries = Object.entries(runs.tools).sort(
    ([nameA, a], [nameB, b]) => b.sumMs - a.sumMs || b.calls - a.calls || nameA.localeCompare(nameB),
  );
  const kept = new Map<string, number>();
  for (const run of runs.long) kept.set(run.tool, (kept.get(run.tool) ?? 0) + 1);
  const rows = entries.slice(0, TIME_CALLS_LIMITS.tools).map(([tool, stat]): ToolRow => {
    const seen = runs.long.flatMap(run => {
      const reading = readings?.get(run.offset);
      return run.tool === tool && seenNumbers(reading) ? [reading] : [];
    });
    return {
      tool,
      calls: stat.calls,
      failed: stat.failed,
      endUnknown: stat.endUnknown,
      medianMs: medianOf(stat),
      slowestMs: stat.known === 0 ? null : stat.slowestMs,
      cpuMs: seen.length === 0 ? null : seen.reduce((sum, row) => sum + row.cpuMs, 0),
      peakBytes: seen.length === 0 ? null : Math.max(...seen.map(row => row.peakBytes)),
      read: seen.length,
      runsLeftOut: isShellTool(tool) ? stat.known - (kept.get(tool) ?? 0) : 0,
    };
  });
  return { rows, total: entries.length };
}

/** Every run counted, those past the tool table included. */
export const callsTotal = (runs: RunsFold): number =>
  runs.other + Object.values(runs.tools).reduce((sum, tool) => sum + tool.calls, 0);
