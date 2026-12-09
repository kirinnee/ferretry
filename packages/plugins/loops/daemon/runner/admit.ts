/**
 * ADMIT (PLAN §5 step 4, §14b). Pure: may ONE more run of a loop start now? Every count is checked against its own field of
 * the effective limits (`EffectiveLimits`, each field says which count it meets), and a refusal names WHICH level set the
 * limit that said no ("your project's $3 a run" beats "a limit"). A refusal is a WAIT: the run stays queued, never dropped.
 *
 * FAIL TIGHT (§14 rule 2a): spend that is not known (`usd` null: Usage down, or a subscription login that reports none) counts as
 * the run budget, never as zero. `dayUnknown` is how many of today's runs have no known spend.
 */
import type { EffectiveLimits, Limit, LimitLevel } from '../../contract/index.ts';

/** What one scope (a loop, a project, the machine) has used. */
export interface Usage {
  /** Runs alive now (`starting` + `running`). */
  readonly alive: number;
  /** Runs started in the day. */
  readonly dayRuns: number;
  /** Dollars of the day's runs whose spend is known. */
  readonly dayUsdKnown: number;
  /** Runs of the day whose spend is not known. */
  readonly dayUnknown: number;
}

export const NO_USAGE: Usage = { alive: 0, dayRuns: 0, dayUsdKnown: 0, dayUnknown: 0 };

export interface AdmitCounts {
  readonly loop: Usage;
  readonly project: Usage;
  readonly machine: Usage;
  /** Ferret starts on the machine in the last minute. */
  readonly startsLastMinute: number;
}

interface Refusal {
  readonly level: LimitLevel;
  readonly field: string;
  readonly limit: number;
  /** Stable text of the refusal: a repeat of it is not journalled again (§14 rule 6). */
  readonly key: string;
  readonly text: string;
}

export type Admission = { readonly ok: true } | { readonly ok: false; readonly refusal: Refusal };

/** Money the day's runs may already have spent, unknown ones at the run budget. */
const spent = (usage: Usage, runUsd: number): number => usage.dayUsdKnown + usage.dayUnknown * runUsd;

const WORDS: Readonly<Record<LimitLevel, string>> = {
  loop: "this loop's",
  project: "this project's",
  machine: "the machine's",
};

type Check = readonly [field: string, what: string, limit: Limit, used: number, money: boolean];

/** Counts refuse when `used` has REACHED the limit (one more run would pass it); money refuses when `used` (spent, plus this run's budget) passes it. */
export const admit = (limits: EffectiveLimits, counts: AdmitCounts): Admission => {
  const runUsd = limits.runUsd.value;
  const money = (usage: Usage): number => spent(usage, runUsd) + runUsd;
  const checks: readonly Check[] = [
    ['loopConcurrent', 'runs alive at once', limits.loopConcurrent, counts.loop.alive, false],
    ['loopRunsPerDay', 'runs a day', limits.loopRunsPerDay, counts.loop.dayRuns, false],
    ['loopUsdPerDay', 'dollars a day', limits.loopUsdPerDay, money(counts.loop), true],
    ['projectConcurrentRuns', 'runs alive at once', limits.projectConcurrentRuns, counts.project.alive, false],
    ['projectRunsPerDay', 'runs a day', limits.projectRunsPerDay, counts.project.dayRuns, false],
    ['projectUsdPerDay', 'dollars a day', limits.projectUsdPerDay, money(counts.project), true],
    ['machineConcurrentRuns', 'runs alive at once', limits.machineConcurrentRuns, counts.machine.alive, false],
    ['machineRunsPerDay', 'runs a day', limits.machineRunsPerDay, counts.machine.dayRuns, false],
    ['machineUsdPerDay', 'dollars a day', limits.machineUsdPerDay, money(counts.machine), true],
    ['startsPerMinute', 'ferret starts a minute', limits.startsPerMinute, counts.startsLastMinute, false],
  ];
  for (const [field, what, limit, used, isMoney] of checks) {
    if (isMoney ? used > limit.value : used >= limit.value)
      return {
        ok: false,
        refusal: {
          level: limit.setBy,
          field,
          limit: limit.value,
          key: `${field}:${limit.setBy}:${String(limit.value)}`,
          text: `waiting: ${WORDS[limit.setBy]} limit of ${String(limit.value)} ${what} is reached (${String(Math.round(used * 100) / 100)} counted)`,
        },
      };
  }
  return { ok: true };
};
