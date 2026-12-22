#!/usr/bin/env bun
/**
 * THE PER-SEGMENT MINUTES BUDGET. Predicts, from the measured seconds in config/test-seconds.tsv and the groups in
 * config/test-groups.json, how long each CI segment's slowest job runs, and FAILS Static when one is over its budget in
 * config/ci-budget.json. A slow test, or a group that outgrew its part, then turns red in the pull request that added it instead
 * of showing up weeks later as a 40-minute train (owner order, 2026-12-21: each segment under 10 minutes, the total under 10).
 *
 * A job's predicted wall time is the longest-first fit of its groups onto the `slots` the runner runs side by side, plus the
 * segment's fixed `setupSeconds` (checkout, nix, Chrome warm-up: measured on CI). The total is the slowest segment plus the judge
 * (`judgeSeconds`), because the segments run beside each other. `targetMinutes` is the owner's number: a segment over it prints a
 * warning (and the gap) so the cuts are visible; only `minutes` (the ratchet, lowered with every cut) fails.
 *
 *   bun scripts/ci/segment-budget.ts            print the table; exit 1 when a segment is over its `minutes`
 */
import { existsSync, readFileSync } from 'node:fs';
import { loadTable, tierSums } from './test-seconds.ts';

export interface Segment {
  /** The runner's side-by-side slots (unit: 3 groups at a time on an 8x16; int: 6 streams). */
  readonly slots: number;
  readonly setupSeconds: number;
  /** The ratchet: the most predicted minutes this segment may take. Lowered with every cut; never raised without a stated reason. */
  readonly minutes: number;
}

export interface Budget {
  readonly targetMinutes: number;
  readonly judgeSeconds: number;
  readonly segments: Readonly<Record<string, Segment>>;
}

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
  let worst: Predicted = { segment, seconds: spec.setupSeconds, job: '-' };
  for (const job of new Set(groups.map(g => g.job))) {
    const wall =
      spec.setupSeconds +
      makespan(
        groups.filter(g => g.job === job).map(g => g.seconds),
        spec.slots,
      );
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
    else if (minutes > budget.targetMinutes)
      warnings.push(
        `${p.segment} job ${p.job} is ${minutes.toFixed(1)} min, ${(minutes - budget.targetMinutes).toFixed(1)} over the ${budget.targetMinutes} min target`,
      );
  }
  const totalSeconds = Math.max(0, ...predicted.map(p => p.seconds)) + budget.judgeSeconds;
  return { failures, warnings, totalSeconds };
};

const SEGMENT_TIERS: Readonly<Record<string, readonly string[]>> = { quick: ['unit', 'scripts'], int: ['int'] };

const main = (): number => {
  if (!existsSync(BUDGET_PATH)) {
    console.error(`❌ ${BUDGET_PATH} is missing`);
    return 1;
  }
  const budget = JSON.parse(readFileSync(BUDGET_PATH, 'utf8')) as Budget;
  const table = loadTable();
  const predicted: Predicted[] = [];
  for (const [segment, spec] of Object.entries(budget.segments)) {
    const groups = (SEGMENT_TIERS[segment] ?? []).flatMap(tier => [...tierSums(tier, table).values()]);
    predicted.push(predict(segment, spec, groups));
  }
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

if (import.meta.main) process.exit(main());
