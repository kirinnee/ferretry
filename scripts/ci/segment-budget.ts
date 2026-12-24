#!/usr/bin/env bun
/**
 * THE PER-SEGMENT MINUTES BUDGET. Predicts, from the measured seconds in config/test-seconds.tsv and the groups in
 * config/test-groups.json, how long each CI segment's slowest job runs, and FAILS Static when one is over its budget in
 * config/ci-budget.json. A slow test, or a group that outgrew its part, then turns red in the pull request that added it instead
 * of showing up weeks later as a 40-minute train (owner order, 2026-12-21: each segment under 10 minutes, the total under 10).
 *
 * A job's predicted wall time is the longest-first fit of its groups onto the `slots` the runner runs side by side, plus FOUR MEASURED
 * PARTS (each a median over the recorded green rounds in config/ci-real-times.tsv, never typed here): the setup before the main step
 * (checkout, nix, Chrome pin), the time the step takes after its slowest group (summary, coverage writing: measured, cause not known),
 * the tail (artifact upload, post steps) and, in the total, the judge job. A group's seconds are its files' rows in config/test-seconds.tsv
 * plus its own EXTRA, the median over at least 4 recorded rounds of (the group's real wall minus its files' own seconds): measured, cause
 * not known, named in the output. `bun scripts/ci/real-times.ts refresh` re-measures all of it. The total is the slowest segment plus
 * the judge, because the segments run beside each other. `warnMinutes` warns, `minutes` (the cap) fails; `targetMinutes` is the
 * owner's number. WHY: on 2026-12-23 a stale table made int job a 7.7 min when GitHub measured 4.9 to 5.4.
 *
 *   bun scripts/ci/segment-budget.ts            print the table; exit 1 when a segment is over its `minutes`
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import {
  groupExtras,
  jobRows,
  type Measured,
  MIN_ROUNDS,
  measuredFor,
  median,
  parseReal,
  REAL_PATH,
  type Real,
  SEGMENT_TIERS,
  staleNote,
} from './real-times.ts';
import { loadTable, tierSums } from './test-seconds.ts';

export interface Segment {
  /** The runner's side-by-side slots (unit: 3 groups at a time on an 8x16; int: 6 streams). */
  readonly slots: number;
  /** Measured parts (config/ci-real-times.tsv medians): job start to the main step; the step's end after its slowest group; the tail. */
  readonly setupSeconds: number;
  readonly afterSeconds: number;
  readonly tailSeconds: number;
  /** The ratchet: the most predicted minutes this segment may take; over it is red. Never raised without a stated reason. */
  readonly minutes: number;
  /** From here a segment only warns. */
  readonly warnMinutes?: number;
}

export interface Budget {
  readonly targetMinutes: number;
  /** The judge job's measured seconds (median of the recorded rounds). */
  readonly judgeSeconds: number;
  readonly segments: Readonly<Record<string, Segment>>;
}

/** What config/ci-budget.json holds: only the caps and the slots. Every time in it comes from the recorded rounds. */
export interface BudgetFile {
  readonly targetMinutes: number;
  readonly segments: Readonly<
    Record<string, { readonly slots: number; readonly minutes: number; readonly warnMinutes?: number }>
  >;
}

/** The file's caps plus the measured parts; a segment with no recorded rounds throws (nothing to predict from). */
export const withMeasured = (file: BudgetFile, real: Real): Budget => {
  const segments: Record<string, Segment> = {};
  let judgeSeconds = 0;
  for (const [name, cap] of Object.entries(file.segments)) {
    const m: Measured | undefined = measuredFor(real, name, cap.slots);
    if (m === undefined)
      throw new Error(`${REAL_PATH} records no ${name} job: run bun scripts/ci/real-times.ts refresh`);
    segments[name] = { ...cap, setupSeconds: m.setup, afterSeconds: m.after, tailSeconds: m.tail };
    judgeSeconds = Math.max(judgeSeconds, m.judge);
  }
  return { targetMinutes: file.targetMinutes, judgeSeconds, segments };
};

export const BUDGET_PATH = 'config/ci-budget.json';

/** Longest-first fit of `seconds` onto `slots` slots: the busiest slot's total is the job's wall time. */
export const makespan = (seconds: readonly number[], slots: number): number => {
  const load = new Array<number>(Math.max(1, slots)).fill(0);
  for (const s of [...seconds].sort((a, b) => b - a)) {
    let lightest = 0;
    for (let i = 1; i < load.length; i++) if ((load[i] ?? 0) < (load[lightest] ?? 0)) lightest = i;
    load[lightest] = (load[lightest] ?? 0) + s;
  }
  return Math.max(...load);
};

export interface Predicted {
  readonly segment: string;
  /** Predicted wall seconds of the slowest job, and which job. */
  readonly seconds: number;
  readonly job: string;
}

/** `groups`: every group of a segment with its job and measured seconds. */
export const predict = (
  segment: string,
  spec: Segment,
  groups: readonly { job: string; seconds: number }[],
): Predicted => {
  let worst: Predicted = { segment, seconds: spec.setupSeconds + spec.afterSeconds + spec.tailSeconds, job: '-' };
  for (const job of new Set(groups.map(g => g.job))) {
    const wall =
      spec.setupSeconds +
      makespan(
        groups.filter(g => g.job === job).map(g => g.seconds),
        spec.slots,
      ) +
      spec.afterSeconds +
      spec.tailSeconds;
    if (wall > worst.seconds) worst = { segment, seconds: wall, job };
  }
  return worst;
};

export const verdict = (
  budget: Budget,
  predicted: readonly Predicted[],
): { failures: string[]; warnings: string[]; totalSeconds: number } => {
  const failures: string[] = [];
  const warnings: string[] = [];
  for (const p of predicted) {
    const spec = budget.segments[p.segment]!;
    const minutes = p.seconds / 60;
    if (minutes > spec.minutes)
      failures.push(
        `${p.segment} job ${p.job} is predicted at ${minutes.toFixed(1)} min, over its ${spec.minutes} min budget in ${BUDGET_PATH}: cut or split the slowest groups' tests, or re-deal config/test-groups.json`,
      );
    else if (spec.warnMinutes !== undefined && minutes > spec.warnMinutes)
      warnings.push(
        `${p.segment} job ${p.job} is predicted at ${minutes.toFixed(1)} min, over its ${spec.warnMinutes} min warning line: the cap is ${spec.minutes} min`,
      );
    else if (minutes > budget.targetMinutes)
      warnings.push(
        `${p.segment} job ${p.job} is ${minutes.toFixed(1)} min, ${(minutes - budget.targetMinutes).toFixed(1)} over the ${budget.targetMinutes} min target`,
      );
  }
  const totalSeconds = Math.max(0, ...predicted.map(p => p.seconds)) + budget.judgeSeconds;
  return { failures, warnings, totalSeconds };
};

export interface PredictedGroup {
  readonly job: string;
  readonly seconds: number;
}

/**
 * A segment's groups with their predicted seconds: the files' rows (`tierSums`) plus the group's own extra from the recorded rounds. A
 * A group with fewer than MIN_ROUNDS recorded rounds (a new or renamed one) gets the MEDIAN extra of the groups of its tier that have enough
 * (real extras run up to 68 s, and 0 would be the lowest guess), and is named in `unmeasured`: its prediction is a guess.
 */
export const groupsOf = (
  segment: string,
  sums: ReadonlyMap<string, ReadonlyMap<string, { seconds: number; job: string }>>,
  extras: ReadonlyMap<string, { seconds: number; rounds: number }>,
): { groups: PredictedGroup[]; unmeasured: string[] } => {
  const groups: PredictedGroup[] = [];
  const unmeasured: string[] = [];
  for (const tier of SEGMENT_TIERS[segment] ?? []) {
    const measured = [...extras]
      .filter(([key, extra]) => key.startsWith(`${tier}:`) && extra.rounds >= MIN_ROUNDS)
      .map(([, extra]) => extra.seconds);
    const guess = measured.length > 0 ? median(measured) : 0;
    for (const [name, row] of sums.get(tier) ?? []) {
      const extra = extras.get(`${tier}:${name}`);
      const known = extra !== undefined && extra.rounds >= MIN_ROUNDS;
      if (!known) unmeasured.push(`${tier}:${name}`);
      groups.push({ job: row.job, seconds: row.seconds + (known ? extra.seconds : guess) });
    }
  }
  return { groups, unmeasured };
};

/** Every job of a segment: predicted seconds (what `predict` takes the worst of). */
export const predictJobs = (spec: Segment, groups: readonly PredictedGroup[]): Map<string, number> =>
  new Map(
    [...new Set(groups.map(g => g.job))].sort().map(job => [
      job,
      spec.setupSeconds +
        makespan(
          groups.filter(g => g.job === job).map(g => g.seconds),
          spec.slots,
        ) +
        spec.afterSeconds +
        spec.tailSeconds,
    ]),
  );

const main = (): number => {
  if (!existsSync(BUDGET_PATH)) {
    console.error(`❌ ${BUDGET_PATH} is missing`);
    return 1;
  }
  if (!existsSync(REAL_PATH)) {
    console.error(`❌ ${REAL_PATH} is missing: bun scripts/ci/real-times.ts refresh`);
    return 1;
  }
  const real = parseReal(readFileSync(REAL_PATH, 'utf8'));
  const budget = withMeasured(JSON.parse(readFileSync(BUDGET_PATH, 'utf8')) as BudgetFile, real);
  const table = loadTable();
  const extras = groupExtras(real);
  const sums = new Map(
    [...new Set(Object.keys(budget.segments).flatMap(s => SEGMENT_TIERS[s] ?? []))].map(t => [t, tierSums(t, table)]),
  );
  const predicted: Predicted[] = [];
  for (const [segment, spec] of Object.entries(budget.segments)) {
    const { groups, unmeasured } = groupsOf(segment, sums, extras);
    predicted.push(predict(segment, spec, groups));
    for (const [job, seconds] of predictJobs(spec, groups))
      console.log(`  ${segment.padEnd(5)} job ${job}: ${(seconds / 60).toFixed(1)} min (${Math.round(seconds)} s)`);
    if (unmeasured.length > 0)
      console.warn(
        `⚠️  ${segment}: ${unmeasured.length} group(s) have no extra from ${MIN_ROUNDS}+ recorded rounds (${unmeasured.slice(0, 4).join(', ')}): they take the tier's median extra, a guess; bun scripts/ci/real-times.ts refresh`,
      );
  }
  const stale = staleNote(real, Date.now());
  if (stale !== null) console.warn(`⚠️  ${stale}`);
  const { failures, warnings, totalSeconds } = verdict(budget, predicted);
  for (const p of predicted)
    console.log(`${p.segment.padEnd(6)} job ${p.job}: ${(p.seconds / 60).toFixed(1)} min predicted`);
  console.log(
    `total (slowest segment + judge): ${(totalSeconds / 60).toFixed(1)} min; target ${budget.targetMinutes} min`,
  );
  for (const w of warnings) console.warn(`⚠️  ${w}`);
  for (const f of failures) console.error(`❌ ${f}`);
  if (totalSeconds / 60 > budget.targetMinutes)
    console.warn(
      `⚠️  the total is ${(totalSeconds / 60 - budget.targetMinutes).toFixed(1)} min over the ${budget.targetMinutes} min target`,
    );
  return failures.length === 0 ? 0 : 1;
};

/** One line per job: predicted beside real. A job with no real time (not finished, API refused) says so; nothing here can fail a run. */
export const sideBySide = (
  segment: string,
  predicted: ReadonlyMap<string, number>,
  realByJobName: ReadonlyMap<string, number>,
  prefix: string,
): string[] =>
  [...predicted].map(([job, seconds]) => {
    const real = realByJobName.get(`${prefix} (${job})`);
    return real === undefined
      ? `${segment} job ${job}: predicted ${(seconds / 60).toFixed(1)} min, real: not available`
      : `${segment} job ${job}: predicted ${(seconds / 60).toFixed(1)} min, real ${(real / 60).toFixed(1)} min (real minus predicted ${real - seconds >= 0 ? '+' : ''}${((real - seconds) / 60).toFixed(1)} min)`;
  });

const SHARD_PREFIX: Readonly<Record<string, string>> = { int: 'Integration Shards', quick: 'Quick Shards' };

/** `report <segment>` at a judge: this run's real shard jobs from GitHub next to the prediction. Always exits 0. */
const report = async (segment: string): Promise<number> => {
  try {
    const real = parseReal(readFileSync(REAL_PATH, 'utf8'));
    const budget = withMeasured(JSON.parse(readFileSync(BUDGET_PATH, 'utf8')) as BudgetFile, real);
    const spec = budget.segments[segment];
    if (spec === undefined) throw new Error(`no segment ${segment}`);
    const sums = new Map((SEGMENT_TIERS[segment] ?? []).map(t => [t, tierSums(t, loadTable())]));
    const predicted = predictJobs(spec, groupsOf(segment, sums, groupExtras(real)).groups);
    const run = process.env.GITHUB_RUN_ID;
    if (!run) throw new Error('GITHUB_RUN_ID is not set (not a CI run)');
    const api = Bun.spawnSync(
      [
        'gh',
        'api',
        '--paginate',
        `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${run}/attempts/${process.env.GITHUB_RUN_ATTEMPT ?? '1'}/jobs?per_page=100`,
        '--jq',
        '.jobs[]',
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (api.exitCode !== 0)
      throw new Error(`GitHub refused the jobs list: ${api.stderr.toString().trim().split('\n').pop()}`);
    const jobs = api.stdout
      .toString()
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l));
    const byName = new Map(jobRows(run, jobs).map(j => [j.name, j.total] as const));
    const lines = sideBySide(segment, predicted, byName, SHARD_PREFIX[segment] ?? segment);
    for (const line of lines) console.log(`📏 ${line}`);
    const out = process.env.GITHUB_STEP_SUMMARY;
    if (out)
      appendFileSync(
        out,
        `\n**Predicted against real, ${segment}** (job seconds, config/ci-real-times.tsv):\n${lines.map(l => `- ${l}`).join('\n')}\n`,
      );
  } catch (error) {
    console.log(
      `📏 predicted against real is not available: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return 0;
};

if (import.meta.main) process.exit(process.argv[2] === 'report' ? await report(process.argv[3] ?? '') : main());
