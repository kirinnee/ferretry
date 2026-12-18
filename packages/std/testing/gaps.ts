/**
 * The one way a perf test measures "how long does this work hold the event loop": every gap between two 1 ms timer
 * ticks while the work runs is kept (not just the longest), and the test judges the DISTRIBUTION. Owner rule: a perf
 * test never asserts a max alone, because one interruption (a neighbouring process, a GC slice, a runner stealing the
 * CPU) is not a regression - the four receipts-caps reds were one 224-545 ms slice out of ~28k. A real regression (the
 * work holds the loop for a long time, over and over) still shows in the p99, and a lone stall that is truly a bug
 * (one ~1 s slice) still fails the loose ceiling.
 *
 * The verdict (`holdProblems`) has three parts, all of which must hold:
 *   1. **at least 101 gaps**: `sorted[floor(n * 0.99)]` is the max at n <= 100 and drops one slow gap only from n = 101,
 *      so fewer gaps is not a percentile. `gapsOfRepeated` repeats the work until there are enough.
 *   2. **the p99 gap is under the budget** (the test's own, unchanged).
 *   3. **at most 2 gaps over the budget, and none over 10x the budget** (the approved loose ceiling).
 */

/** A p99 needs this many samples before it ignores even one slow one. */
export const MIN_GAPS_FOR_P99 = 101;
/** Gaps a test may spend over its budget (an interruption), not counting the 10x ceiling. */
export const GAPS_OVER_BUDGET_ALLOWED = 2;
/** No gap may reach this many times the budget: a real stall is caught here whatever the p99 says. */
export const CEILING_TIMES_BUDGET = 10;
/** A run that cannot reach the gaps it needs in this many repeats is reported by `holdProblems`, never looped on. */
const DEFAULT_MAX_RUNS = 120;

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
}

/** Every gap between 1 ms ticks while `work` runs once, with the final gap (the last tick to the end) counted. */
export const gapsOf = async (work: () => Promise<unknown>): Promise<GapRun> => {
  const gaps: number[] = [];
  const started = performance.now();
  let last = started;
  const timer = setInterval(() => {
    const now = performance.now();
    gaps.push(now - last);
    last = now;
  }, 1);
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  const end = performance.now();
  const ticks = gaps.length;
  gaps.push(end - last);
  return { gaps, total: end - started, ticks, runs: 1 };
};

/** Options for `gapsOfRepeated`. */
export interface RepeatOptions {
  /** Gaps to collect before stopping (default 101: a p99). */
  readonly minGaps?: number;
  /** The most times the work may run (default 120). */
  readonly maxRuns?: number;
}

/** `gapsOf`, repeated until `minGaps` gaps are in hand (or `maxRuns` is reached): the samples a percentile needs. */
export const gapsOfRepeated = async (work: () => Promise<unknown>, options: RepeatOptions = {}): Promise<GapRun> => {
  const minGaps = options.minGaps ?? MIN_GAPS_FOR_P99;
  const maxRuns = options.maxRuns ?? DEFAULT_MAX_RUNS;
  const gaps: number[] = [];
  let total = 0;
  let ticks = 0;
  let runs = 0;
  while (gaps.length < minGaps && runs < maxRuns) {
    const one = await gapsOf(work);
    gaps.push(...one.gaps);
    total += one.total;
    ticks += one.ticks;
    runs += 1;
  }
  return { gaps, total, ticks, runs };
};

/** The repo's percentile: `sorted[floor(n * q)]`, so a p99 is the max until there are 101 samples. */
export const percentileOf = (values: readonly number[], q: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] as number;
};

/**
 * Samples that arrive by the million (a loop-turn sampler spins ~500k turns a second) cannot all be kept. A tally keeps
 * the ones at or over `floorMs` exactly and only COUNTS the faster ones, which is enough for every question the verdict
 * asks as long as the floor is under the budget: the p99 is found by rank (a rank inside the counted ones reads as
 * under the floor), the over-budget count and the worst are among the kept ones.
 */
export class GapTally {
  private readonly kept: number[] = [];
  private fast = 0;

  constructor(private readonly floorMs: number) {}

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

  /** The gaps at or over `ms`: exact, as long as `ms` is not under the floor. */
  overCount(ms: number): number {
    return this.kept.filter(gap => gap >= ms).length;
  }

  /** The longest sample. */
  worst(): number {
    return this.kept.reduce((most, gap) => Math.max(most, gap), 0);
  }

  /** What is wrong against `budgetMs` (see `holdProblems`); an empty list means it holds. */
  problems(budgetMs: number, minGaps: number = MIN_GAPS_FOR_P99): string[] {
    const problems: string[] = [];
    if (this.count < minGaps) {
      problems.push(`only ${this.count} gaps, a p99 needs ${minGaps}: repeat the work until there are enough`);
    }
    const p99 = this.percentile(0.99);
    if (!(p99 < budgetMs)) problems.push(`p99 gap ${p99.toFixed(1)} ms is not under ${budgetMs} ms`);
    const over = this.overCount(budgetMs);
    if (over > GAPS_OVER_BUDGET_ALLOWED) {
      problems.push(`${over} gaps are over ${budgetMs} ms, at most ${GAPS_OVER_BUDGET_ALLOWED} may be`);
    }
    const ceiling = budgetMs * CEILING_TIMES_BUDGET;
    const worst = this.worst();
    if (worst >= ceiling) {
      problems.push(`the worst gap ${worst.toFixed(1)} ms reaches ${ceiling} ms (${CEILING_TIMES_BUDGET}x the budget)`);
    }
    return problems;
  }

  /** A readable summary for the test's log line. */
  describe(budgetMs: number): string {
    return `${this.count} gaps, p99 ${this.percentile(0.99).toFixed(1)} ms, ${this.overCount(budgetMs)} over ${budgetMs} ms, worst ${this.worst().toFixed(1)} ms`;
  }
}

/** What is wrong with a set of gaps against a budget: an empty list means it holds. Each problem is a sentence. */
export const holdProblems = (
  gaps: readonly number[],
  budgetMs: number,
  minGaps: number = MIN_GAPS_FOR_P99,
): string[] => {
  const tally = new GapTally(0);
  for (const gap of gaps) tally.add(gap);
  return tally.problems(budgetMs, minGaps);
};

/** A readable summary for the test's log line. */
export const describeGaps = (gaps: readonly number[], budgetMs: number): string => {
  const tally = new GapTally(0);
  for (const gap of gaps) tally.add(gap);
  return tally.describe(budgetMs);
};

// ---------------------------------------------------------------------------------------------------------------------
// ONE-SAMPLE TESTS. A perf test that times one call against a budget is a max of one sample. The same rule applies:
// time the call many times and judge the distribution. 101 calls make a real p99 (the repo's percentile is the max at
// n <= 100); where one call is slow, 11 calls make a p90 (`sorted[floor(11 * 0.9)]` drops the worst one). The verdict is
// the gap verdict's: percentile under the budget, at most 2 calls over it, none over 10x it. Budgets are the tests' own.

/** The calls that make a p99. */
export const P99_CALLS = 101;
/** The calls that make a p90, for a call too slow to run 101 times. */
export const P90_CALLS = 11;

/** What a series of timed calls saw, and the last answer, so the test can still check the answer. */
export interface TimedCalls<T> {
  /** The wall time of every call, in milliseconds, in order. */
  readonly durations: readonly number[];
  /** What the last call returned. */
  readonly last: T;
}

/** Runs `call` `calls` times (an async call is awaited) and times each one. `call` gets its index. */
export const timeCalls = async <T>(
  call: (index: number) => T | Promise<T>,
  calls: number = P99_CALLS,
): Promise<TimedCalls<T>> => {
  const durations: number[] = [];
  let last: T | undefined;
  for (let index = 0; index < calls; index += 1) {
    const started = performance.now();
    last = await call(index);
    durations.push(performance.now() - started);
  }
  return { durations, last: last as T };
};

/** `timeCalls` for a synchronous call: nothing between the clock reads but the call. */
export const timeCallsSync = <T>(call: (index: number) => T, calls: number = P99_CALLS): TimedCalls<T> => {
  const durations: number[] = [];
  let last: T | undefined;
  for (let index = 0; index < calls; index += 1) {
    const started = performance.now();
    last = call(index);
    durations.push(performance.now() - started);
  }
  return { durations, last: last as T };
};

/** The statistic a series of this many calls earns: a p99 from 101, a p90 from 11, none below. */
export const quantileForCalls = (calls: number): number | undefined =>
  calls >= P99_CALLS ? 0.99 : calls >= P90_CALLS ? 0.9 : undefined;

/** What is wrong with timed calls against a budget: an empty list means it holds. Each problem is a sentence. */
export const callProblems = (durations: readonly number[], budgetMs: number): string[] => {
  const quantile = quantileForCalls(durations.length);
  if (quantile === undefined) {
    return [`only ${durations.length} calls, a p90 needs ${P90_CALLS} and a p99 needs ${P99_CALLS}`];
  }
  const label = quantile === 0.99 ? 'p99' : 'p90';
  const problems: string[] = [];
  const at = percentileOf(durations, quantile);
  if (!(at < budgetMs)) problems.push(`${label} call ${at.toFixed(1)} ms is not under ${budgetMs} ms`);
  const over = durations.filter(ms => ms >= budgetMs).length;
  if (over > GAPS_OVER_BUDGET_ALLOWED) {
    problems.push(`${over} calls are over ${budgetMs} ms, at most ${GAPS_OVER_BUDGET_ALLOWED} may be`);
  }
  const ceiling = budgetMs * CEILING_TIMES_BUDGET;
  const worst = Math.max(...durations);
  if (worst >= ceiling) {
    problems.push(
      `the slowest call ${worst.toFixed(1)} ms reaches ${ceiling} ms (${CEILING_TIMES_BUDGET}x the budget)`,
    );
  }
  return problems;
};

/** A readable summary of timed calls for the test's log line. */
export const describeCalls = (durations: readonly number[], budgetMs: number): string => {
  const quantile = quantileForCalls(durations.length) ?? 0.99;
  const label = quantile === 0.99 ? 'p99' : 'p90';
  const over = durations.filter(ms => ms >= budgetMs).length;
  return `${durations.length} calls, ${label} ${percentileOf(durations, quantile).toFixed(1)} ms, ${over} over ${budgetMs} ms, slowest ${Math.max(...durations).toFixed(1)} ms`;
};
