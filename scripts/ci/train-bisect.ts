/**
 * The pure half of the targeted re-run workflow (`.github/workflows/train-bisect.yaml`, run by
 * `scripts/ci/train-bisect.sh`): which test files a dispatch may run, and what became of each.
 *
 *   plan    <unit|int> <requested.txt> <plan.tsv>
 *             Reads the dispatcher's list (one path a line), checks it against `git ls-files`, writes one
 *             `run<TAB>path` or `absent<TAB>path` line per file. A list that is empty, too long, or names
 *             anything but a tracked test file of the tier is REFUSED (exit 2) and nothing is written.
 *   verdict <unit|int> <plan.tsv> <junit.xml> <process-status> <result.json> [<sha>]
 *             Reads bun's JUnit report and writes the per-file result. Exit 0 = every file that ran passed,
 *             1 = a file failed (or the process failed), 3 = no file of the list exists in this tree.
 *
 * It exists because a dispatch is the one place a path comes from outside the repository (a cutter, a lead):
 * the list reaches `bun test` as arguments, so it is parsed here, strictly, never interpolated by a shell.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseCases } from './perf-junit.ts';

export type Tier = 'unit' | 'int';
export type FileStatus = 'pass' | 'fail' | 'skipped' | 'absent';
export type Outcome = 'pass' | 'fail' | 'nothing-ran';

/** The directory a tier's files live in, under any package (the same split `scripts/ci/test.sh` uses). */
const TIER_DIRECTORY: Record<Tier, string> = { unit: 'unit', int: 'integration' };
/** More than this is not a re-run of the failing files: it is the tier. One dispatch carries a handful. */
export const MAX_FILES = 200;

export const isTier = (value: string): value is Tier => value === 'unit' || value === 'int';

const testFilePattern = (tier: Tier): RegExp =>
  new RegExp(
    `^packages/(?:[A-Za-z0-9._-]+/)+tests/${TIER_DIRECTORY[tier]}/(?:[A-Za-z0-9._-]+/)*[A-Za-z0-9._-]+\\.test\\.tsx?$`,
  );

export type PlanEntry = { readonly kind: 'run' | 'absent'; readonly path: string };
export type Plan =
  | { readonly ok: true; readonly entries: readonly PlanEntry[] }
  | { readonly ok: false; readonly reason: string };

/**
 * A dispatcher's list, checked against what this tree tracks. Pure and total: every input is either a plan or a
 * reason. A path that is well formed but not tracked here is `absent` (a file a pull request ADDED does not exist
 * on the base, which is itself the answer a base check wants), never run and never silently dropped.
 */
export const plan = (tier: Tier, requested: string, tracked: ReadonlySet<string>): Plan => {
  const pattern = testFilePattern(tier);
  const seen = new Set<string>();
  const entries: PlanEntry[] = [];
  for (const raw of requested.split('\n')) {
    const path = raw.replace(/\r$/, '').trim().replace(/^\.\//, '');
    if (path === '' || seen.has(path)) continue;
    // Nothing a shell, a glob or `bun test` could read as anything but one literal path (an option, a filter, a range).
    if (!pattern.test(path) || path.split('/').includes('..')) {
      return {
        ok: false,
        reason: `refused '${raw.trim()}': not a ${tier} test file (packages/**/tests/${TIER_DIRECTORY[tier]}/**/*.test.ts[x])`,
      };
    }
    seen.add(path);
    entries.push({ kind: tracked.has(path) ? 'run' : 'absent', path });
    if (entries.length > MAX_FILES)
      return { ok: false, reason: `refused: more than ${MAX_FILES} files; a re-run names the failing files only` };
  }
  if (entries.length === 0)
    return { ok: false, reason: 'refused: the file list is empty (an empty list would run the whole tier)' };
  return { ok: true, entries };
};

export type FileResult = {
  readonly path: string;
  readonly status: FileStatus;
  readonly tests: number;
  readonly failed: number;
};
export type Result = {
  readonly tier: Tier;
  readonly sha: string;
  readonly outcome: Outcome;
  /** bun's own exit status; non-zero with every file passing means the PROCESS failed (leak sweep, hook, crash). */
  readonly processStatus: number;
  readonly files: readonly FileResult[];
};

const normalise = (file: string): string => file.replace(/^\.\//, '');

/**
 * One result per planned file. A file that RAN and has no report cannot be told from one that never loaded, and the
 * process's failure says which: with a failed process it is red, never a pass by omission.
 */
export const judge = (
  tier: Tier,
  sha: string,
  entries: readonly PlanEntry[],
  junit: string,
  processStatus: number,
): Result => {
  const cases = parseCases(junit).map(c => ({ ...c, file: normalise(c.file) }));
  const files: FileResult[] = entries.map(({ kind, path }) => {
    if (kind === 'absent') return { path, status: 'absent', tests: 0, failed: 0 };
    // bun writes the path relative to the working directory (or to `root`): either end may be the shorter one.
    const own = cases.filter(
      c => c.file !== '' && (c.file === path || c.file.endsWith(`/${path}`) || path.endsWith(`/${c.file}`)),
    );
    const failed = own.filter(c => c.verdict === 'FAIL').length;
    const ran = own.filter(c => c.verdict !== 'skip').length;
    const status: FileStatus =
      failed > 0
        ? 'fail'
        : own.length === 0
          ? processStatus === 0
            ? 'skipped'
            : 'fail'
          : ran === 0
            ? 'skipped'
            : 'pass';
    return { path, status, tests: own.length, failed };
  });
  const ranAny = files.some(file => file.status !== 'absent');
  const outcome: Outcome = !ranAny
    ? 'nothing-ran'
    : processStatus !== 0 || files.some(file => file.status === 'fail')
      ? 'fail'
      : 'pass';
  return { tier, sha, outcome, processStatus, files };
};

export const exitCodeOf = (outcome: Outcome): number => (outcome === 'pass' ? 0 : outcome === 'fail' ? 1 : 3);

const ICON: Record<FileStatus, string> = { pass: '✅', fail: '❌', skipped: '⚠️', absent: '⚠️' };
const NOTE: Record<FileStatus, string> = {
  pass: 'passed',
  fail: 'FAILED (or did not load)',
  skipped: 'ran no test (all skipped or none declared): proves nothing',
  absent: 'not in this tree',
};

/** The job summary a person reads; `result.json` is what a machine reads. */
export const summarise = (result: Result): string =>
  [
    `### train-bisect: ${result.outcome} (${result.tier} tier, ${result.sha.slice(0, 12)})`,
    '',
    ...result.files.map(
      file =>
        `- ${ICON[file.status]} \`${file.path}\`: ${NOTE[file.status]}${file.tests > 0 ? ` (${file.tests} tests, ${file.failed} failed)` : ''}`,
    ),
    ...(result.processStatus !== 0 ? ['', `bun exited ${result.processStatus}`] : []),
    ...(result.outcome === 'nothing-ran' ? ['', 'None of the listed files exists in this tree, so nothing ran.'] : []),
  ].join('\n');

const trackedFiles = (): ReadonlySet<string> => {
  const listed = spawnSync('git', ['ls-files', '-z', '--', 'packages'], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  return new Set(listed.stdout.split('\0').filter(path => path !== ''));
};

if (import.meta.main) {
  const [command, tier, ...rest] = process.argv.slice(2);
  if (tier === undefined || !isTier(tier)) {
    console.error(
      'usage: train-bisect.ts plan <unit|int> <requested.txt> <plan.tsv> | verdict <unit|int> <plan.tsv> <junit.xml> <process-status> <result.json> [<sha>]',
    );
    process.exit(2);
  }
  if (command === 'plan') {
    const [requestedPath, planPath] = rest;
    if (requestedPath === undefined || planPath === undefined) throw new Error('plan needs <requested.txt> <plan.tsv>');
    const planned = plan(tier, readFileSync(requestedPath, 'utf8'), trackedFiles());
    if (!planned.ok) {
      console.error(`❌ ${planned.reason}`);
      process.exit(2);
    }
    writeFileSync(planPath, planned.entries.map(entry => `${entry.kind}\t${entry.path}`).join('\n') + '\n');
  } else if (command === 'verdict') {
    const [planPath, junitPath, status, resultPath, sha = ''] = rest;
    if (planPath === undefined || junitPath === undefined || status === undefined || resultPath === undefined) {
      throw new Error('verdict needs <plan.tsv> <junit.xml> <process-status> <result.json>');
    }
    const processStatus = Number(status);
    if (!Number.isInteger(processStatus)) throw new Error(`process status '${status}' is not a number`);
    const entries: PlanEntry[] = readFileSync(planPath, 'utf8')
      .split('\n')
      .filter(line => line !== '')
      .map(line => {
        const [kind, path] = line.split('\t');
        if ((kind !== 'run' && kind !== 'absent') || path === undefined) throw new Error(`bad plan line '${line}'`);
        return { kind, path };
      });
    // A report that is missing or unreadable is an empty one: every file that ran then reads as not reported.
    const junit = existsSync(junitPath) ? readFileSync(junitPath, 'utf8') : '';
    const result = judge(tier, sha, entries, junit, processStatus);
    writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
    console.log(summarise(result));
    process.exit(exitCodeOf(result.outcome));
  } else {
    console.error(`unknown command '${command}'`);
    process.exit(2);
  }
}
