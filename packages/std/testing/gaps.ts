/**
 * The one way a perf test measures "how long does this work hold the event loop": every gap between two 1 ms timer
 * ticks while the work runs is kept (not just the longest), and the test judges the DISTRIBUTION. Owner rule: a perf
 * test never asserts a max alone, because one interruption (a neighbouring process, a GC slice, a runner stealing the
 * CPU) is not a regression - the four receipts-caps reds were one 224-545 ms slice out of ~28k.
 *
 * WHAT BLOCKS (owner, 2026-12-17/18; the rule is owned by docs/standards/testing/index.md, "What blocks, on a train" -
 * this comment says where it is computed, not what it is for). Every verdict in this file - `holdProblems`,
 * `GapTally.problems`, `callProblems` - is the same two-part rule, so the ~80 perf files follow it from one place:
 *   1. **p90 is at or under the budget** (the test's own, unchanged), judged on at least 11 samples (`sorted[floor(n *
 *      0.9)]` is the max at n <= 10 and drops one slow sample from n = 11);
 *   2. **no sample exceeds 10x the budget** (the loose ceiling: a real ~1 s stall still fails whatever the percentile says).
 * **p99 is reported, never blocking**: when it is over the budget, one `perf-warn:` line says so (with the p90, how
 * many samples were over, and the sample count), for CI to grep and trend. The old "at most 2 over budget" is not a
 * blocker any more; the count rides on the same line.
 */

import { sliceClock } from './slice-clock.ts';

/** A p90 needs this many samples before it ignores even one slow one (the calls that make a blocking p90). */
export const P90_CALLS = 11;
/** A p99 needs this many samples before it ignores even one slow one (below it the p99 IS the max). */
export const P99_CALLS = 101;
/** The statistic that blocks. */
const BLOCKING_QUANTILE = 0.9;
/** The statistic that is only reported. */
const REPORTED_QUANTILE = 0.99;
/** No sample may exceed this many times the budget: a real stall is caught here whatever the p90 says. */
export const CEILING_TIMES_BUDGET = 10;
/** A run that cannot reach the gaps it needs in this many repeats is reported by `holdProblems`, never looped on. */
const DEFAULT_MAX_RUNS = 120;
/** The gaps `gapsOfRepeated` collects by default: 101, so the p99 it reports is a real p99 and not the max. */
const DEFAULT_GAPS = P99_CALLS;

/** What one measured stretch of work saw. `gaps` includes the final gap between the last tick and the end. */
export interface GapRun {
  /** Every gap, in milliseconds, in the order seen. */
  readonly gaps: readonly number[];
  /** Wall time of all runs, in milliseconds. */
  readonly total: number;
  /** Timer ticks that fired over all runs. */
  readonly ticks: number;
  /** How many times the work ran. */
  readonly runs: number;
  /**
   * How many gaps were STARVED: the host throttled the process's CPU quota or stole the vCPU while they were measured
   * (see `slice-clock.ts`). Quota throttling is already taken off those gaps; steal is not (it cannot be attributed to
   * one thread), so a starved gap is a gap the report says was not measured on a calm host.
   */
  readonly starved: number;
}

/**
 * Every gap between 1 ms ticks while `work` runs once, with the final gap (the last tick to the end) counted. A gap is
 * measured on the shared slice clock (`slice-clock.ts`): wall time minus the time the main thread was runnable but
 * waiting for a core and minus CPU-quota throttling, so a busy or capped runner is not charged to the code, while a
 * thread that is blocked, spinning or working counts in full. `total` stays plain wall time.
 */
export const gapsOf = async (work: () => Promise<unknown>): Promise<GapRun> => {
  const gaps: number[] = [];
  const wallStarted = performance.now();
  const starvedBefore = sliceClock.starvation().starvedSamples;
  const started = sliceClock.now();
  let last = started;
  const timer = setInterval(() => {
    const now = sliceClock.now();
    gaps.push(now - last);
    last = now;
  }, 1);
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  const end = sliceClock.now();
  const ticks = gaps.length;
  gaps.push(end - last);
  const starved = sliceClock.starvation().starvedSamples - starvedBefore;
  return { gaps, total: performance.now() - wallStarted, ticks, runs: 1, starved };
};

/** Options for `gapsOfRepeated`. */
export interface RepeatOptions {
  /** Gaps to collect before stopping (default 101: enough for the reported p99). */
  readonly minGaps?: number;
  /** The most times the work may run (default 120). */
  readonly maxRuns?: number;
}

/** The one report line for starved gaps (nothing when none): greppable like `perf-warn:`, never blocking. */
export const starvedNote = (run: GapRun, where: string = askedFrom()): string | undefined => {
  if (run.starved === 0) return undefined;
  const taken = sliceClock.starvation();
  return `perf-note: ${where}: ${run.starved} of ${run.gaps.length} gaps were starved by the host (quota throttling ${taken.throttledMs.toFixed(0)} ms taken off in this process, hypervisor steal ${taken.stealMs.toFixed(0)} ms seen and NOT taken off)`;
};

/** `gapsOf`, repeated until `minGaps` gaps are in hand (or `maxRuns` is reached): the samples a percentile needs. */
export const gapsOfRepeated = async (work: () => Promise<unknown>, options: RepeatOptions = {}): Promise<GapRun> => {
  const minGaps = options.minGaps ?? DEFAULT_GAPS;
  const maxRuns = options.maxRuns ?? DEFAULT_MAX_RUNS;
  const gaps: number[] = [];
  let total = 0;
  let ticks = 0;
  let runs = 0;
  let starved = 0;
  while (gaps.length < minGaps && runs < maxRuns) {
    const one = await gapsOf(work);
    gaps.push(...one.gaps);
    total += one.total;
    ticks += one.ticks;
    starved += one.starved;
    runs += 1;
  }
  const run = { gaps, total, ticks, runs, starved };
  const note = starvedNote(run, askedFrom());
  if (note !== undefined) printWarning(note);
  return run;
};

/** The repo's percentile: `sorted[floor(n * q)]`, so a p99 is the max until there are 101 samples. */
export const percentileOf = (values: readonly number[], q: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] as number;
};

/** What a verdict can say about the samples it was handed (a gap is a tick-to-tick time, a call is one timed call). */
type Unit = 'gap' | 'call';

/** Where a `perf-warn` line goes. The default prints it, which is how CI greps it. */
export type Warn = (line: string) => void;

const printWarning: Warn = line => {
  console.warn(line);
};

/** The test file and line that asked for the verdict (the first stack frame outside this file), repo-relative. */
const askedFrom = (): string => {
  const frames = (new Error().stack ?? '').split('\n').slice(1);
  for (const frame of frames) {
    const found = /\(?((?:file:\/\/)?[^\s()]+):(\d+):\d+\)?\s*$/.exec(frame);
    if (found === null || found[1]?.endsWith('testing/gaps.ts') === true) continue;
    const file = (found[1] ?? '').replace(/^file:\/\//, '');
    const root = `${process.cwd()}/`;
    return `${file.startsWith(root) ? file.slice(root.length) : file}:${found[2] ?? '?'}`;
  }
  return 'unknown-test';
};

/**
 * Samples that arrive by the million (a loop-turn sampler spins ~500k turns a second) cannot all be kept. A tally keeps
 * the ones at or over `floorMs` exactly and only COUNTS the faster ones, which is enough for every question the verdict
 * asks as long as the floor is under the budget: a percentile is found by rank (a rank inside the counted ones reads as
 * under the floor), the over-budget count and the worst are among the kept ones.
 */
export class GapTally {
  private readonly kept: number[] = [];
  private fast = 0;

  constructor(
    private readonly floorMs: number,
    private readonly unit: Unit = 'gap',
  ) {}

  /** Records one sample. */
  add(ms: number): void {
    if (ms >= this.floorMs) this.kept.push(ms);
    else this.fast += 1;
  }

  /** How many samples were recorded. */
  get count(): number {
    return this.kept.length + this.fast;
  }

  /** The `q` percentile (`sorted[floor(n * q)]`); a rank inside the counted ones reads as 0. */
  percentile(q: number): number {
    const n = this.count;
    if (n === 0) return 0;
    const rank = Math.min(n - 1, Math.floor(n * q));
    if (rank < this.fast) return 0;
    return [...this.kept].sort((a, b) => a - b)[rank - this.fast] as number;
  }

  /** The samples at or over `ms`: exact, as long as `ms` is not under the floor. */
  overCount(ms: number): number {
    return this.kept.filter(gap => gap >= ms).length;
  }

  /** The longest sample. */
  worst(): number {
    return this.kept.reduce((most, gap) => Math.max(most, gap), 0);
  }

  /**
   * What BLOCKS against `budgetMs`: an empty list means it holds. Two parts, nothing else: the p90 is at or under the
   * budget, and no sample exceeds 10x it. A p99 over the budget does not block; it prints one `perf-warn:` line through
   * `warn` (see `warning`), so a trend is visible without a flake.
   */
  problems(budgetMs: number, minSamples: number = P90_CALLS, warn: Warn = printWarning): string[] {
    const unit = this.unit;
    const problems: string[] = [];
    if (this.count < minSamples) {
      problems.push(
        `only ${this.count} ${unit}s, a p90 needs ${minSamples}: repeat the ${unit === 'gap' ? 'work' : 'call'} until there are enough`,
      );
    }
    const p90 = this.percentile(BLOCKING_QUANTILE);
    if (!(p90 <= budgetMs)) problems.push(`p90 ${unit} ${p90.toFixed(1)} ms is over ${budgetMs} ms`);
    const ceiling = budgetMs * CEILING_TIMES_BUDGET;
    const worst = this.worst();
    if (worst > ceiling) {
      const word = unit === 'gap' ? 'worst gap' : 'slowest call';
      problems.push(`the ${word} ${worst.toFixed(1)} ms exceeds ${ceiling} ms (${CEILING_TIMES_BUDGET}x the budget)`);
    }
    const line = this.warning(budgetMs);
    if (line !== undefined) warn(line);
    return problems;
  }

  /**
   * The report-only line: `perf-warn: <test file>:<line>: p99 X ms over budget Y ms (...)`, or nothing when the p99 is
   * within the budget. Below 101 samples a p99 is the max, and the line says so, so it is read for what it is.
   */
  warning(budgetMs: number, where?: string): string | undefined {
    const p99 = this.percentile(REPORTED_QUANTILE);
    if (!(p99 > budgetMs)) return undefined;
    const meaning = this.count >= P99_CALLS ? `n=${this.count}` : `n=${this.count}, so the p99 is the max`;
    return `perf-warn: ${where ?? askedFrom()}: p99 ${p99.toFixed(1)} ms over budget ${budgetMs} ms (${meaning}; p90 ${this.percentile(BLOCKING_QUANTILE).toFixed(1)} ms, ${this.overCount(budgetMs)} ${this.unit}s over)`;
  }

  /** A readable summary for the test's log line. */
  describe(budgetMs: number): string {
    const slowest = this.unit === 'gap' ? 'worst' : 'slowest';
    return `${this.count} ${this.unit}s, p90 ${this.percentile(BLOCKING_QUANTILE).toFixed(1)} ms, p99 ${this.percentile(REPORTED_QUANTILE).toFixed(1)} ms, ${this.overCount(budgetMs)} over ${budgetMs} ms, ${slowest} ${this.worst().toFixed(1)} ms`;
  }
}

const tallyOf = (samples: readonly number[], unit: Unit): GapTally => {
  const tally = new GapTally(0, unit);
  for (const sample of samples) tally.add(sample);
  return tally;
};

/** What is wrong with a set of gaps against a budget: an empty list means it holds. Each problem is a sentence. */
export const holdProblems = (
  gaps: readonly number[],
  budgetMs: number,
  minGaps: number = P90_CALLS,
  warn: Warn = printWarning,
): string[] => tallyOf(gaps, 'gap').problems(budgetMs, minGaps, warn);

/** A readable summary for the test's log line. */
export const describeGaps = (gaps: readonly number[], budgetMs: number): string =>
  tallyOf(gaps, 'gap').describe(budgetMs);

// ---------------------------------------------------------------------------------------------------------------------
// ONE-SAMPLE TESTS. A perf test that times one call against a budget is a max of one sample. The same rule applies:
// time the call many times and judge the distribution. The verdict is the gap verdict's (a p90 under the budget, none
// over 10x it, a p99 only reported). A p90 is real from 11 calls (`sorted[floor(11 * 0.9)]` drops the worst one); the
// reported p99 is real from 101, so a call under about 30 ms runs 101 times and a slower one 11 to 31. Budgets are the
// tests' own.

/** What a series of timed calls saw, and the last answer, so the test can still check the answer. */
export interface TimedCalls<T> {
  /** The time of every call on the shared slice clock (wall minus run-queue wait and quota throttling), in ms, in order. */
  readonly durations: readonly number[];
  /** What the last call returned. */
  readonly last: T;
}

/** Runs `call` `calls` times (an async call is awaited) and times each one on the slice clock. `call` gets its index. */
export const timeCalls = async <T>(
  call: (index: number) => T | Promise<T>,
  calls: number = P99_CALLS,
): Promise<TimedCalls<T>> => {
  const durations: number[] = [];
  let last: T | undefined;
  for (let index = 0; index < calls; index += 1) {
    const started = sliceClock.now();
    last = await call(index);
    durations.push(sliceClock.now() - started);
  }
  return { durations, last: last as T };
};

/** `timeCalls` for a synchronous call: nothing between the clock reads but the call. */
export const timeCallsSync = <T>(call: (index: number) => T, calls: number = P99_CALLS): TimedCalls<T> => {
  const durations: number[] = [];
  let last: T | undefined;
  for (let index = 0; index < calls; index += 1) {
    const started = sliceClock.now();
    last = call(index);
    durations.push(sliceClock.now() - started);
  }
  return { durations, last: last as T };
};

/** What is wrong with timed calls against a budget: an empty list means it holds. Each problem is a sentence. */
export const callProblems = (durations: readonly number[], budgetMs: number, warn: Warn = printWarning): string[] =>
  tallyOf(durations, 'call').problems(budgetMs, P90_CALLS, warn);

/** A readable summary of timed calls for the test's log line. */
export const describeCalls = (durations: readonly number[], budgetMs: number): string =>
  tallyOf(durations, 'call').describe(budgetMs);
