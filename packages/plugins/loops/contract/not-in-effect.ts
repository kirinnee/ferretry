/**
 * THE LOOP LIMITS THAT STILL DO NOTHING, IN WORDS (24 Dec 2026). The money limits made dollars and runs a day work (rounds/money.ts, read
 * through `effectiveLimits` in contract/effective.ts): `usdPerDay` and `runsPerDay` (machine, project, per loop), `run.usd`, and with them
 * `run.minutes` and `concurrentRuns` (adapters.ts `limitsAdapter`). These six are saved, shown and held, and nothing reads them yet:
 * `startsPerMinute`, `queueMax`, `perLoop.maxRuns`, `perLoop.concurrent`, `haltAfter`, `selfHalt`. The proof is
 * `tests/unit/limits-not-in-effect.test.ts`; the guard that says when a start by itself appears is `tests/unit/round-starts-guard.test.ts`.
 *
 * WHEN A LIMIT STARTS TO WORK (the starts a minute, the queue and the halts): its builder takes it OUT of the lists below, deletes its row in
 * limits-not-in-effect.test.ts and shortens the words in docs/config-files.md; when a list is empty, delete the notes and this file.
 *
 * One source for the words, so the file check and `fy loop settings` say the same thing. Each limit is named the way a person would say it,
 * its key behind it.
 */
import { notInEffectYet } from '@ferretry/kernel/contract';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from './limits.ts';

/** What stops a round today and what does not: three plain sentences, in the words of docs/loops-money.md. */
export const LOOP_LIMITS_WHAT_HOLDS =
  'Today a round is stopped by the money per run, per task, per project and across all loops on this machine a day, by the runs a day, by the minutes a run may take and by the runs alive at once. A login that is over its limit in usage.yaml also stops its ferrets. The daily limit of work.yaml does not stop a round; it only holds back what the Board starts itself.';

type Dotted = readonly [path: string, words: string];

export const MACHINE_LIMITS_NOT_IN_EFFECT: readonly Dotted[] = [
  ['startsPerMinute', 'how many ferrets loops may start in a minute (startsPerMinute)'],
  ['queueMax', 'how many runs one loop may keep waiting (queueMax)'],
];

export const PROJECT_LIMITS_NOT_IN_EFFECT: readonly Dotted[] = [
  ['perLoop.maxRuns', 'how many rounds one trigger may open (perLoop.maxRuns)'],
  ['perLoop.concurrent', 'how many runs of one loop may be alive at once (perLoop.concurrent)'],
  ['haltAfter', 'how many equal failures in a row halt a loop (haltAfter)'],
  ['selfHalt', 'how many halts in an hour pause the whole project (selfHalt)'],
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
