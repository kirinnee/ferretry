import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exitCodeOf, judge, MAX_FILES, plan, summarise, type PlanEntry } from './train-bisect.ts';

// The pure half of the targeted re-run workflow: what a dispatch may name, and what became of each file.
const REPO = join(import.meta.dir, '..', '..');
const UNIT = 'packages/core/kernel/tests/unit/a.test.ts';
const INT = 'packages/plugins/board/tests/integration/deep/b.test.tsx';
const tracked = new Set([UNIT, INT, 'packages/std/tests/unit/c.test.ts']);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('a well formed list becomes run lines, deduplicated, order kept, ./ and blank lines dropped', () => {
  const planned = plan('unit', `./${UNIT}\n\n  packages/std/tests/unit/c.test.ts \r\n${UNIT}\n`, tracked);
  expect(planned).toEqual({
    ok: true,
    entries: [
      { kind: 'run', path: UNIT },
      { kind: 'run', path: 'packages/std/tests/unit/c.test.ts' },
    ],
  });
});

test('a file this tree does not have is absent, never run and never dropped', () => {
  const planned = plan('unit', `${UNIT}\npackages/std/tests/unit/added-by-a-pr.test.ts`, tracked);
  expect(planned.ok && planned.entries.map(e => e.kind)).toEqual(['run', 'absent']);
});

test('the int tier names tests/integration, the unit tier tests/unit, and neither accepts the other', () => {
  expect(plan('int', INT, tracked).ok).toBe(true);
  expect(plan('unit', INT, tracked).ok).toBe(false);
  expect(plan('int', UNIT, tracked).ok).toBe(false);
});

test('an empty list is refused: it would run the whole tier', () => {
  for (const text of ['', '\n\n', '   \n\t']) {
    const planned = plan('unit', text, tracked);
    expect(planned.ok).toBe(false);
    expect(!planned.ok && planned.reason).toContain('empty');
  }
});

test('anything that is not one literal test file path is refused, and nothing before it is kept', () => {
  const hostile = [
    '--coverage',
    '-t',
    '/etc/passwd',
    '../outside/tests/unit/x.test.ts',
    'packages/../scripts/tests/unit/x.test.ts',
    'packages/core/tests/unit/*.test.ts',
    'packages/core/tests/unit/a.test.ts; rm -rf /',
    'packages/core/tests/unit/a b.test.ts',
    'packages/core/tests/unit/$(id).test.ts',
    'packages/core/tests/unit/a.ts',
    'packages/core/src/a.test.ts',
    'packages/core/tests/unit/',
    'packages/tests/unit/a.test.ts',
    'scripts/ci/train-bisect.test.ts',
  ];
  for (const line of hostile) {
    const planned = plan('unit', `${UNIT}\n${line}`, tracked);
    expect(planned.ok).toBe(false);
  }
});

test('more than MAX_FILES files is refused', () => {
  const many = Array.from({ length: MAX_FILES + 1 }, (_, index) => `packages/core/tests/unit/f${index}.test.ts`).join(
    '\n',
  );
  expect(plan('unit', many, tracked).ok).toBe(false);
  expect(plan('unit', many.split('\n').slice(0, MAX_FILES).join('\n'), tracked).ok).toBe(true);
});

const entries = (...files: [PlanEntry['kind'], string][]): PlanEntry[] => files.map(([kind, path]) => ({ kind, path }));
const report = (...cases: [string, 'pass' | 'fail' | 'skip'][]): string =>
  `<testsuites>${cases
    .map(([file, verdict]) => {
      const body = verdict === 'fail' ? '<failure type="AssertionError"/>' : verdict === 'skip' ? '<skipped/>' : '';
      return `<testcase name="t" classname="s" time="0.1" file="${file}" line="1">${body}</testcase>`;
    })
    .join('')}</testsuites>`;

test('every file passing is a pass, even when bun writes the path relative to its root', () => {
  const result = judge(
    'unit',
    'abc',
    entries(['run', UNIT], ['run', INT]),
    report([UNIT, 'pass'], [`./${INT}`, 'pass'], [UNIT, 'pass']),
    0,
  );
  expect(result.outcome).toBe('pass');
  expect(result.files).toEqual([
    { path: UNIT, status: 'pass', tests: 2, failed: 0 },
    { path: INT, status: 'pass', tests: 1, failed: 0 },
  ]);
  expect(exitCodeOf(result.outcome)).toBe(0);
  const relative = judge(
    'unit',
    'abc',
    entries(['run', UNIT]),
    report(['core/kernel/tests/unit/a.test.ts', 'pass']),
    0,
  );
  expect(relative.files[0]?.status).toBe('pass');
});

test('one failing test fails its file and the run; the other file still reads pass', () => {
  const result = judge(
    'unit',
    'abc',
    entries(['run', UNIT], ['run', INT]),
    report([UNIT, 'pass'], [UNIT, 'fail'], [INT, 'pass']),
    1,
  );
  expect(result.outcome).toBe('fail');
  expect(result.files.map(f => f.status)).toEqual(['fail', 'pass']);
  expect(exitCodeOf(result.outcome)).toBe(1);
});

test('a file with no report beside a failed process is red (did not load), never a pass by omission', () => {
  const result = judge('unit', 'abc', entries(['run', UNIT], ['run', INT]), report([UNIT, 'pass']), 1);
  expect(result.files.map(f => f.status)).toEqual(['pass', 'fail']);
  expect(result.outcome).toBe('fail');
  // A process that died before writing any report: every file that was meant to run is red.
  const none = judge('unit', 'abc', entries(['run', UNIT]), '', 137);
  expect(none.files[0]?.status).toBe('fail');
  expect(none.outcome).toBe('fail');
});

test('a failed process with every file passing is still a failed run', () => {
  const result = judge('int', 'abc', entries(['run', INT]), report([INT, 'pass']), 1);
  expect(result.files[0]?.status).toBe('pass');
  expect(result.outcome).toBe('fail');
  expect(result.processStatus).toBe(1);
});

test('a file whose tests all skipped proves nothing: skipped, not pass, and the run is not red', () => {
  const result = judge('int', 'abc', entries(['run', INT]), report([INT, 'skip']), 0);
  expect(result.files[0]?.status).toBe('skipped');
  expect(result.outcome).toBe('pass');
  expect(summarise(result)).toContain('proves nothing');
});

test('absent files are reported; a list with nothing present is nothing-ran (exit 3), not a pass', () => {
  const mixed = judge(
    'unit',
    'abc',
    entries(['absent', 'packages/std/tests/unit/new.test.ts'], ['run', UNIT]),
    report([UNIT, 'pass']),
    0,
  );
  expect(mixed.files.map(f => f.status)).toEqual(['absent', 'pass']);
  expect(mixed.outcome).toBe('pass');
  const nothing = judge('unit', 'abc', entries(['absent', UNIT]), '', 0);
  expect(nothing.outcome).toBe('nothing-ran');
  expect(exitCodeOf(nothing.outcome)).toBe(3);
  expect(summarise(nothing)).toContain('nothing ran');
});

// The CLI and the shell script, over a throwaway git repository, so the real `git ls-files` is what is asked.
const run = (cmd: string[], cwd: string, env: Record<string, string> = {}) =>
  Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'train-bisect-'));
  dirs.push(dir);
  return dir;
};

test('the plan command reads git ls-files and writes the tsv; a refusal writes nothing and exits 2', () => {
  const repo = scratch();
  const file = 'packages/core/tests/unit/a.test.ts';
  run(['mkdir', '-p', join(repo, 'packages/core/tests/unit')], repo);
  writeFileSync(join(repo, file), '');
  for (const args of [
    ['init', '-q'],
    ['add', '-A'],
    ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x'],
  ])
    run(['git', ...args], repo);
  const script = join(REPO, 'scripts/ci/train-bisect.ts');
  writeFileSync(join(repo, 'req.txt'), `${file}\npackages/core/tests/unit/missing.test.ts\n`);
  const ok = run(['bun', script, 'plan', 'unit', 'req.txt', 'plan.tsv'], repo);
  expect(ok.exitCode).toBe(0);
  expect(readFileSync(join(repo, 'plan.tsv'), 'utf8')).toBe(
    `run\t${file}\nabsent\tpackages/core/tests/unit/missing.test.ts\n`,
  );
  writeFileSync(join(repo, 'req.txt'), '--coverage\n');
  const refused = run(['bun', script, 'plan', 'unit', 'req.txt', 'plan2.tsv'], repo);
  expect(refused.exitCode).toBe(2);
  expect(refused.stderr.toString()).toContain('refused');
  expect(() => readFileSync(join(repo, 'plan2.tsv'))).toThrow();
});

test('the verdict command writes result.json and exits with the outcome', () => {
  const dir = scratch();
  writeFileSync(join(dir, 'plan.tsv'), `run\t${UNIT}\nabsent\t${INT}\n`);
  writeFileSync(join(dir, 'junit.xml'), report([UNIT, 'fail']));
  const script = join(REPO, 'scripts/ci/train-bisect.ts');
  const failed = run(['bun', script, 'verdict', 'unit', 'plan.tsv', 'junit.xml', '1', 'result.json', 'deadbeef'], dir);
  expect(failed.exitCode).toBe(1);
  expect(JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))).toMatchObject({
    tier: 'unit',
    sha: 'deadbeef',
    outcome: 'fail',
  });
  // A missing report is an empty one.
  const missing = run(['bun', script, 'verdict', 'unit', 'plan.tsv', 'nope.xml', '1', 'result2.json'], dir);
  expect(missing.exitCode).toBe(1);
});

test('train-bisect.sh refuses an empty list, an option and a bad tier before it installs or runs anything', () => {
  const out = scratch();
  const script = join(REPO, 'scripts/ci/train-bisect.sh');
  const env = (files: string) => ({
    FY_BISECT_FILES: files,
    FY_BISECT_OUT: join(out, 'o'),
    GITHUB_STEP_SUMMARY: join(out, 'summary.md'),
  });
  expect(run([script, 'unit'], REPO, env('')).exitCode).toBe(2);
  expect(run([script, 'unit'], REPO, env('--coverage')).exitCode).toBe(2);
  expect(run([script, 'unit'], REPO, env('packages/core/tests/integration/a.test.ts')).exitCode).toBe(2);
  expect(run([script, 'perf'], REPO, env('x')).exitCode).toBe(2);
  expect(run([script], REPO, env('x')).exitCode).toBe(2);
});

test('train-bisect.sh with a well formed list of files this tree lacks installs nothing, runs nothing and exits 3', () => {
  const out = scratch();
  const result = run([join(REPO, 'scripts/ci/train-bisect.sh'), 'unit'], REPO, {
    FY_BISECT_FILES: 'packages/core/tests/unit/not-in-this-tree.test.ts',
    FY_BISECT_OUT: join(out, 'o'),
    GITHUB_STEP_SUMMARY: join(out, 'summary.md'),
  });
  expect(result.exitCode).toBe(3);
  expect(JSON.parse(readFileSync(join(out, 'o', 'result.json'), 'utf8'))).toMatchObject({ outcome: 'nothing-ran' });
  expect(readFileSync(join(out, 'summary.md'), 'utf8')).toContain('nothing ran');
});
