/**
 * A red test group that ran BESIDE others gets its red files run once more ALONE, as the old way (one thing after the other) would have run
 * them, and BOTH results are printed. The preflight calls it after every branch beside it has ended.
 *
 * ## WHY
 *
 * Side by side, the preflight is about 40 % faster, and under that load a test with a tight limit can turn a green change red (2026-12-23,
 * t23s: one test with the 5 s default limit timed out at a load of 107 on 32 cores; the same change was green with the groups one after the
 * other, capped, and on a second run). A READY that turns a green change red costs more than the faster run saves, and the old way has the same
 * false reds on every full server. So a red file is judged where the old way would have judged it.
 *
 * ## WHAT IT REFUSES, so that it is as strict as the old way (and nothing is excused for good)
 *
 * It is red at once, and nothing is run again, when ANY of these holds:
 *   1. the group left no JUnit report or no console log (a crash, a kill: nothing says what was red);
 *   2. the report names no failing test, or Bun counted errors outside any test, or Bun's `fail` count is not the report's (a file that failed
 *      to load, a crash between tests);
 *   3. more than 3 files are red (that is not one slow test, it is a broken change);
 * and once the red files ran alone it is red when
 *   4. the run alone did not end with exit 0, or left no report;
 *   5. FEWER tests ran in those files alone than in the first run (a file that stopped halfway cannot pass by running less);
 *   6. a test that was red the first time is not reported as passed, or any test of those files failed.
 * Green alone is therefore `green alone, red beside others: <file> › <test>` and the line says it; the lines are kept for the end of the run so
 * that a lead sees what load did.
 *
 * It is not a quarantine: no list, no age, nothing carried to the next run. The ledger of the group is the first run's merged with the rerun's
 * (`mergeLcov`, the same merge `quarantine.ts` uses), so a file only the red test reaches still counts as covered.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mergeLcov, parseJunit, summaryOf } from './test-report.ts';

/** More red files than this are red at once. */
export const MAX_RED_FILES = 3;

export type Tier = 'unit' | 'int';

export interface FirstRun {
  /** The JUnit report of the group's run, when there is one. */
  readonly junit: string | undefined;
  /** The console log of the group's run, when there is one. */
  readonly log: string | undefined;
}

export type Plan =
  | { readonly kind: 'red'; readonly why: string }
  | {
      readonly kind: 'rerun';
      /** The red files, as the report names them. */
      readonly files: readonly string[];
      /** `<file> › <describe > it>` of every test that was red the first time. */
      readonly cases: readonly string[];
      /** How many tests the first run reported in those files, red and green. */
      readonly testsInFiles: number;
    };

const caseOf = (file: string, name: string): string => `${file} › ${name}`;

/** Rules 1 to 3: whether the first run is something that can be run again, and which files. */
export const planRerun = (first: FirstRun): Plan => {
  if (first.junit === undefined || first.junit.trim() === '')
    return { kind: 'red', why: 'the group left no JUnit report (a crash or a kill)' };
  if (first.log === undefined) return { kind: 'red', why: 'the group left no console log' };
  const results = parseJunit(first.junit);
  const failures = results.filter(result => result.failed);
  const summary = summaryOf(first.log);
  if (failures.length === 0)
    return { kind: 'red', why: 'no failing test in the JUnit report, so the failure is not a test failure' };
  if (summary.errors > 0)
    return { kind: 'red', why: `Bun reported ${String(summary.errors)} error(s) outside any test` };
  if (summary.fail !== failures.length)
    return {
      kind: 'red',
      why: `Bun counted ${String(summary.fail)} failure(s) but the report names ${String(failures.length)}`,
    };
  const files = [...new Set(failures.map(result => result.file))];
  if (files.some(file => file === '')) return { kind: 'red', why: 'a failing test is attributed to no file' };
  if (files.length > MAX_RED_FILES)
    return {
      kind: 'red',
      why: `${String(files.length)} files are red (more than ${String(MAX_RED_FILES)}): that is not one slow test`,
    };
  return {
    kind: 'rerun',
    files,
    cases: failures.map(result => caseOf(result.file, result.name)),
    testsInFiles: results.filter(result => files.includes(result.file)).length,
  };
};

export interface Alone {
  /** The exit code of the run alone. */
  readonly exitCode: number;
  /** Its JUnit report, when it left one. */
  readonly junit: string | undefined;
}

export type Verdict =
  | { readonly kind: 'green-alone'; readonly cases: readonly string[]; readonly words: string }
  | { readonly kind: 'red'; readonly why: string; readonly words: string };

/** Rules 4 to 6, and the words of BOTH results. */
export const judgeRerun = (plan: Extract<Plan, { kind: 'rerun' }>, alone: Alone): Verdict => {
  const both = (aloneWords: string): string => `red beside others: ${plan.cases.join('; ')}\n   alone: ${aloneWords}`;
  if (alone.junit === undefined || alone.junit.trim() === '')
    return {
      kind: 'red',
      why: 'the run alone left no JUnit report',
      words: both(`no report (exit ${String(alone.exitCode)})`),
    };
  const results = parseJunit(alone.junit);
  const failedAlone = results.filter(result => result.failed);
  if (alone.exitCode !== 0 || failedAlone.length > 0)
    return {
      kind: 'red',
      why: `red alone too (exit ${String(alone.exitCode)}, ${String(failedAlone.length)} failing test(s))`,
      words: both(
        `RED too: ${failedAlone.map(result => caseOf(result.file, result.name)).join('; ') || `exit ${String(alone.exitCode)}`}`,
      ),
    };
  if (results.length < plan.testsInFiles)
    return {
      kind: 'red',
      why: `fewer tests ran alone (${String(results.length)}) than beside others (${String(plan.testsInFiles)})`,
      words: both(`only ${String(results.length)} of ${String(plan.testsInFiles)} tests ran`),
    };
  const passed = new Set(results.filter(result => !result.failed).map(result => caseOf(result.file, result.name)));
  const missing = plan.cases.filter(name => !passed.has(name));
  if (missing.length > 0)
    return {
      kind: 'red',
      why: `the run alone did not report as passed: ${missing.join('; ')}`,
      words: both(`not reported as passed: ${missing.join('; ')}`),
    };
  return {
    kind: 'green-alone',
    cases: plan.cases,
    words: `green alone, red beside others: ${plan.cases.join('; ')}\n   (first run: red; alone: ${String(results.length)} tests, all green)`,
  };
};

export interface Group {
  readonly tier: Tier;
  readonly group: string;
  /** The console log the preflight teed for the group (`coverage/preflight/<tier>-<group>.log`). */
  readonly consoleLog: string;
}

export interface Ran {
  readonly exitCode: number;
}

/** Starts `bun test`, writes everything it said to `logFile`, and says how it ended; replaced in the tests. */
export type RunBun = (args: readonly string[], logFile: string) => Ran;

const realBun: RunBun = (args, logFile) => {
  const done = Bun.spawnSync(['bun', ...args], { stdout: 'pipe', stderr: 'pipe' });
  writeFileSync(logFile, `${done.stdout.toString()}${done.stderr.toString()}`);
  return { exitCode: done.exitCode ?? 1 };
};

const readIf = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);

export interface Outcome {
  readonly verdict: Verdict;
  /** The group's ledger is the first run's merged with the rerun's only when the rerun left one. */
  readonly merged: boolean;
}

/**
 * Runs the red files of one group again, alone, and judges. `coverage/<tier>/groups/<group>/` holds what the group left (its own bunfig.toml
 * that names its coverage folder, junit.xml, lcov.info); the rerun writes junit.rerun.xml beside them and merges its ledger into lcov.info.
 */
export const rerunAlone = (g: Group, run: RunBun = realBun): Outcome => {
  const dir = `coverage/${g.tier}/groups/${g.group}`;
  const plan = planRerun({ junit: readIf(join(dir, 'junit.xml')), log: readIf(g.consoleLog) });
  if (plan.kind === 'red')
    return {
      verdict: { kind: 'red', why: plan.why, words: `red beside others, not run again: ${plan.why}` },
      merged: false,
    };
  const config = join(dir, 'bunfig.toml');
  if (!existsSync(config))
    return {
      verdict: {
        kind: 'red',
        why: `${config} is missing`,
        words: `red beside others, not run again: ${config} is missing`,
      },
      merged: false,
    };
  const lcov = join(dir, 'lcov.info');
  const first = join(dir, 'lcov.first.info');
  if (existsSync(lcov)) renameSync(lcov, first);
  const rerunReport = join(dir, 'junit.rerun.xml');
  const ran = run(
    [
      'test',
      `--config=${config}`,
      // The unit tier keeps Bun's own 5 s limit and the others get 120 s: scripts/ci/test.sh's `timeout_flag`, the same flags the group had.
      ...(g.tier === 'unit' ? [] : ['--timeout', '120000']),
      '--coverage',
      '--reporter=junit',
      `--reporter-outfile=${rerunReport}`,
      ...plan.files.map(file => `./${file}`),
    ],
    join(dir, 'again.log'),
  );
  let merged = false;
  if (existsSync(first) && existsSync(lcov)) {
    writeFileSync(lcov, mergeLcov(readFileSync(first, 'utf8'), readFileSync(lcov, 'utf8')));
    merged = true;
  } else if (existsSync(first)) renameSync(first, lcov);
  return { verdict: judgeRerun(plan, { exitCode: ran.exitCode, junit: readIf(rerunReport) }), merged };
};
