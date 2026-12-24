/**
 * THE LOOP LIMITS THAT DO NOTHING YET, IN WORDS (24 Dec 2026). Nothing enforces these: `effectiveLimits` (effective.ts) has no caller
 * and the runner is told only `concurrentRuns` and `run.minutes` (daemon/lib/rounds/adapters.ts `limitsAdapter`). The proof is
 * `tests/unit/limits-not-in-effect.test.ts`; the guard that says when it stops being true is `tests/unit/round-starts-guard.test.ts`.
 *
 * One source for the words, so the file check, `fy loop settings` and the held change say the same thing. Each limit is named the way
 * a person would say it, its key behind it.
 */
import { notInEffectYet } from '@ferretry/kernel/contract';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from './limits.ts';

/** What a round started by hand IS stopped by today, and what it is not. Said once, after the list. */
export const LOOP_LIMITS_WHAT_HOLDS =
  'A round you start by hand is stopped today by: a login that is switched off or over its limit in usage.yaml (a new ferret is refused past its soft limit, a running one is stopped past its hard limit), the minutes a run may take (run.minutes), how many loop ferrets may be alive at once (concurrentRuns) and the round breaker. It is NOT stopped by these dollar and run limits, and not by the daily limit of work.yaml, which only holds back what the Board starts itself.';

type Dotted = readonly [path: string, words: string];

export const MACHINE_LIMITS_NOT_IN_EFFECT: readonly Dotted[] = [
  ['usdPerDay', 'the dollars all loops together may spend in a day (usdPerDay)'],
  ['runsPerDay', 'how many runs all loops together may start in a day (runsPerDay)'],
  ['startsPerMinute', 'how many ferrets loops may start in a minute (startsPerMinute)'],
  ['queueMax', 'how many runs one loop may keep waiting (queueMax)'],
];

export const PROJECT_LIMITS_NOT_IN_EFFECT: readonly Dotted[] = [
  ['run.usd', 'the dollars one run may spend (run.usd)'],
  ['perLoop.usdPerDay', 'the dollars one loop may spend in a day (perLoop.usdPerDay)'],
  ['perLoop.runsPerDay', 'how many runs one loop may start in a day (perLoop.runsPerDay)'],
  ['perLoop.maxRuns', 'how many rounds one trigger may open (perLoop.maxRuns)'],
  ['perLoop.concurrent', 'how many runs of one loop may be alive at once (perLoop.concurrent)'],
  ['haltAfter', 'how many equal failures in a row halt a loop (haltAfter)'],
  ['selfHalt', 'how many halts in an hour pause the whole project (selfHalt)'],
  ['usdPerDay', 'the dollars the whole project may spend in a day (usdPerDay)'],
  ['runsPerDay', 'how many runs the whole project may start in a day (runsPerDay)'],
];

const valueAt = (document: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (at, part) => (typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[part] : undefined),
      document,
    );

/** The words of the limits in `written` that are named and not at their default (what the file check warns about). */
const changedWords = (written: unknown, defaults: unknown, table: readonly Dotted[]): string[] =>
  table
    .filter(([path]) => {
      const now = valueAt(written, path);
      return now !== undefined && now !== valueAt(defaults, path);
    })
    .map(([, words]) => words);

/** The ONE warning of `config/loops.yaml` (`notes` of the def). */
export const machineLimitNotes = (written: unknown) =>
  notInEffectYet(
    changedWords(written, DEFAULT_MACHINE_LOOP_CEILING, MACHINE_LIMITS_NOT_IN_EFFECT),
    LOOP_LIMITS_WHAT_HOLDS,
  );

/** The ONE warning of `config/loop-projects/<project>.yaml`. */
export const projectLimitNotes = (written: unknown) =>
  notInEffectYet(
    changedWords(written, DEFAULT_PROJECT_LOOP_SETTINGS, PROJECT_LIMITS_NOT_IN_EFFECT),
    LOOP_LIMITS_WHAT_HOLDS,
  );

/** What `fy loop settings` adds under the numbers: the same limits, always (they are shown, so they are said), as plain lines. */
export const settingsNotInEffectLines = (scope: string): readonly string[] => [
  '',
  `Not in effect yet, so a change does nothing: ${(scope === 'machine' ? MACHINE_LIMITS_NOT_IN_EFFECT : PROJECT_LIMITS_NOT_IN_EFFECT).map(([path]) => path).join(', ')}.`,
  LOOP_LIMITS_WHAT_HOLDS,
];
