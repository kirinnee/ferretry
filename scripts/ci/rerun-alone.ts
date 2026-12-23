/**
 * A red test group that ran BESIDE others is run once more, ALONE and WHOLE, and BOTH results are printed. The preflight calls it after every
 * branch beside it (and, under ready.sh, every other part of the check) has ended.
 *
 * ## WHY
 *
 * Side by side, the preflight is about 40 % faster, and under that load a test with a tight limit can turn a green change red (2026-12-23,
 * t23s: one test with the 5 s default limit timed out at a load of 107 on 32 cores; the same change was green with the groups one after the
 * other and on a second run). A READY that turns a green change red costs more than the faster run saves, and the old way has the same false
 * reds on every full server. So a red group is judged where the old way would have judged it.
 *
 * ## THE RERUN IS THE REAL RUN, NOT A SOFTER ONE
 *
 * It is `./scripts/ci/test.sh <tier> <group>`: the whole GROUP, through the same script CI and the first run use. So the sealed home
 * (`swept.sh`), the launch guard, the leak check, the stall watch, the chunks, the coverage ledger and the quarantine are the real ones. (A rerun
 * of single red files with a plain `bun test` was softer: files that spoil each other in one process came out green, a file that left a process
 * behind was not caught, a hung file held the check for ever, and the real HOME was used.) The cost is the group's own time, which the old way
 * pays anyway.
 *
 * ## WHAT IT REFUSES, so that it is as strict as the old way (and nothing is excused for good)
 *
 * It is red at once, and nothing is run again, when ANY of these holds:
 *   1. the group left no JUnit report or no console log (a crash or a kill: nothing says what was red); a chunked or multi-process group is
 *      read through the reports of its chunks and processes, and ONE of them missing is the same;
 *   2. the reports name no failing test, or Bun counted errors outside any test, or Bun's `fail` count is not the reports' (a file that failed
 *      to load, a crash between tests);
 *   3. more than MAX_RED_FILES files of the group are red (that is not one slow test, it is a broken change);
 *   4. more than MAX_RED_GROUPS groups of the whole run are red.
 * and once the whole group ran alone it is red when
 *   5. the run alone did not end with exit 0, or left no report;
 *   6. a test that was red the first time is not reported as PASSED (a skipped or todo test did not run: it is not passed);
 *   7. FEWER tests ran alone than in the first run (skipped and todo ones are not counted as run), or any test failed.
 * Green alone is therefore `green alone, red beside others: <file> › <test>`, and the line says it; the lines are kept for the end of the run so
 * that a lead sees what load did.
 *
 * It is not a quarantine: no list, no age, nothing carried to the next run.
 *
 * The first run's reports are kept beside the new ones under another name (`junit.first.xml`, in the chunk folders too) because test.sh writes
 * over them; its console log is the preflight's own, which the rerun never touches (the rerun's goes to `<tier>-<group>.again.log`).
 */

import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestResult, parseJunit, summaryOf } from './test-report.ts';

/** More red files than this in one group are red at once. */
export const MAX_RED_FILES = 3;
/** More red groups than this in the whole run are red at once. */
export const MAX_RED_GROUPS = 3;

export type Tier = 'unit' | 'int';

/** One report of a group's first run: the group's own, or one of its chunks' / processes'. */
export interface Report {
  /** Its JUnit report, when it left one. */
  readonly junit: string | undefined;
  /** Its console log, when it left one. */
  readonly log: string | undefined;
}

export type Plan =
  | { readonly kind: 'red'; readonly why: string }
  | {
      readonly kind: 'rerun';
      /** The red files, as the reports name them. */
      readonly files: readonly string[];
      /** `<file> › <describe > it>` of every test that was red the first time. */
      readonly cases: readonly string[];
      /** How many tests of the whole group the first run RAN (skipped and todo ones left out). */
      readonly ran: number;
    };

const caseOf = (file: string, name: string): string => `${file} › ${name}`;
const ranOf = (results: readonly TestResult[]): number => results.filter(result => !result.skipped).length;

/** Rules 1 to 3: whether the first run is something that can be run again, and which files were red. */
export const planRerun = (first: readonly Report[]): Plan => {
  if (first.length === 0)
    return {
      kind: 'red',
      why: 'the group left no JUnit report of its own and none of a chunk or a process (a crash or a kill)',
    };
  const results: TestResult[] = [];
  let fail = 0;
  let errors = 0;
  for (const report of first) {
    if (report.junit === undefined || report.junit.trim() === '')
      return { kind: 'red', why: 'a report of the group is missing or empty (a crash or a kill)' };
    if (report.log === undefined) return { kind: 'red', why: 'a console log of the group is missing' };
    results.push(...parseJunit(report.junit));
    const summary = summaryOf(report.log);
    fail += summary.fail;
    errors += summary.errors;
  }
  const failures = results.filter(result => result.failed);
  if (failures.length === 0)
    return { kind: 'red', why: 'no failing test in the JUnit reports, so the failure is not a test failure' };
  if (errors > 0) return { kind: 'red', why: `Bun reported ${String(errors)} error(s) outside any test` };
  if (fail !== failures.length)
    return {
      kind: 'red',
      why: `Bun counted ${String(fail)} failure(s) but the reports name ${String(failures.length)}`,
    };
  const files = [...new Set(failures.map(result => result.file))];
  if (files.some(file => file === '')) return { kind: 'red', why: 'a failing test is attributed to no file' };
  if (files.length > MAX_RED_FILES)
    return {
      kind: 'red',
      why: `${String(files.length)} files are red (more than ${String(MAX_RED_FILES)}): that is not one slow test`,
    };
  return { kind: 'rerun', files, cases: failures.map(result => caseOf(result.file, result.name)), ran: ranOf(results) };
};

export interface Alone {
  /** The exit code of the run alone. */
  readonly exitCode: number;
  /** Its reports (the group's own, or its chunks' / processes'). */
  readonly reports: readonly Report[];
}

export type Verdict =
  | { readonly kind: 'green-alone'; readonly cases: readonly string[]; readonly words: string }
  | { readonly kind: 'red'; readonly why: string; readonly words: string };

/** Rules 5 to 7, and the words of BOTH results. */
export const judgeRerun = (plan: Extract<Plan, { kind: 'rerun' }>, alone: Alone): Verdict => {
  const both = (aloneWords: string): string => `red beside others: ${plan.cases.join('; ')}\n   alone: ${aloneWords}`;
  const reports = alone.reports.filter(report => report.junit !== undefined && report.junit.trim() !== '');
  if (reports.length === 0 || reports.length !== alone.reports.length)
    return {
      kind: 'red',
      why: 'the run alone left no JUnit report (or not for every chunk)',
      words: both(`no report (exit ${String(alone.exitCode)})`),
    };
  const results = reports.flatMap(report => parseJunit(report.junit ?? ''));
  const failedAlone = results.filter(result => result.failed);
  if (alone.exitCode !== 0 || failedAlone.length > 0)
    return {
      kind: 'red',
      why: `red alone too (exit ${String(alone.exitCode)}, ${String(failedAlone.length)} failing test(s))`,
      words: both(
        `RED too: ${failedAlone.map(result => caseOf(result.file, result.name)).join('; ') || `exit ${String(alone.exitCode)}`}`,
      ),
    };
  const passed = new Set(
    results.filter(result => !result.failed && !result.skipped).map(result => caseOf(result.file, result.name)),
  );
  const missing = plan.cases.filter(name => !passed.has(name));
  if (missing.length > 0)
    return {
      kind: 'red',
      why: `the run alone did not report as passed (skipped or absent counts as not run): ${missing.join('; ')}`,
      words: both(`not reported as passed (skipped or absent): ${missing.join('; ')}`),
    };
  const ran = ranOf(results);
  if (ran < plan.ran)
    return {
      kind: 'red',
      why: `fewer tests ran alone (${String(ran)}) than beside others (${String(plan.ran)})`,
      words: both(`only ${String(ran)} of ${String(plan.ran)} tests ran`),
    };
  return {
    kind: 'green-alone',
    cases: plan.cases,
    words: `green alone, red beside others: ${plan.cases.join('; ')}\n   (first run: red; the whole group alone: ${String(ran)} tests ran, all green)`,
  };
};

export interface Group {
  readonly tier: Tier;
  readonly group: string;
  /** The console log the preflight teed for the group (`coverage/preflight/<tier>-<group>.log`). */
  readonly consoleLog: string;
  /** The environment every other spawn of the preflight passes (its `childEnv()`): the rerun gets the very same one. */
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Runs `./scripts/ci/test.sh <tier> <group>` alone, writes everything it said to `logFile`, and says how it ended; replaced in the tests. */
export type RunGroup = (
  tier: Tier,
  group: string,
  logFile: string,
  env: Readonly<Record<string, string | undefined>>,
) => { readonly exitCode: number };

const realRun: RunGroup = (tier, group, logFile, env) => {
  const done = Bun.spawnSync(['./scripts/ci/test.sh', tier, group], { env, stdout: 'pipe', stderr: 'pipe' });
  writeFileSync(logFile, `${done.stdout.toString()}${done.stderr.toString()}`);
  return { exitCode: done.exitCode ?? 1 };
};

const readIf = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);

/** The folders a group's run leaves its reports in: the group's own, and `chunk-N` / `process-N` for a group run in pieces. */
const reportFolders = (dir: string): readonly string[] => {
  if (!existsSync(dir)) return [];
  const pieces = readdirSync(dir)
    .filter(name => /^(?:chunk|process)-\d+$/u.test(name))
    .sort((a, b) => Number(a.replace(/\D/gu, '')) - Number(b.replace(/\D/gu, '')))
    .map(name => join(dir, name));
  return existsSync(join(dir, 'junit.xml')) ? [dir] : pieces;
};

/** What the group's run left: one report per folder. */
export const readReports = (dir: string, fallbackLog?: string): readonly Report[] =>
  reportFolders(dir).map(folder => ({
    junit: readIf(join(folder, 'junit.xml')),
    log:
      readIf(join(folder, 'console.log')) ??
      (folder === dir && fallbackLog !== undefined ? readIf(fallbackLog) : undefined),
  }));

/** The first run's reports are kept as `junit.first.xml`, because test.sh writes over `junit.xml`. */
const keepFirst = (dir: string): void => {
  for (const folder of reportFolders(dir)) {
    const junit = join(folder, 'junit.xml');
    if (existsSync(junit)) copyFileSync(junit, join(folder, 'junit.first.xml'));
  }
};

export interface Outcome {
  readonly verdict: Verdict;
}

const red = (why: string): Outcome => ({
  verdict: { kind: 'red', why, words: `red beside others, not run again: ${why}` },
});

/**
 * Runs one red group again, whole and alone, and judges. `coverage/<tier>/groups/<group>/` is where the group left its reports; test.sh writes the
 * new ones there (and the group's ledger, which is the real one now). `redGroups` is how many groups of the whole run are red: past
 * MAX_RED_GROUPS nothing is run again.
 */
export const rerunAlone = (g: Group, redGroups: number, run: RunGroup = realRun): Outcome => {
  const dir = `coverage/${g.tier}/groups/${g.group}`;
  const first = readReports(dir, g.consoleLog);
  const plan = planRerun(first);
  if (plan.kind === 'red') return red(plan.why);
  if (redGroups > MAX_RED_GROUPS)
    return red(
      `${String(redGroups)} groups of this run are red (more than ${String(MAX_RED_GROUPS)}): that is not load`,
    );
  keepFirst(dir);
  const ran = run(g.tier, g.group, `coverage/preflight/${g.tier}-${g.group}.again.log`, g.env);
  return { verdict: judgeRerun(plan, { exitCode: ran.exitCode, reports: readReports(dir) }) };
};
