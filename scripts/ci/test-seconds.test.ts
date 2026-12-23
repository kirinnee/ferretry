import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  groupSeconds,
  junitSeconds,
  LIMIT_SECONDS,
  overBudget,
  parseTable,
  partition,
  renderTable,
  weightOf,
} from './test-seconds.ts';

// A group's wall time is the sum of its files' measured seconds, and a group over 780 s fails by NAME in group-files.sh
// (config/test-seconds.tsv, scripts/ci/test-seconds.ts). These pin the arithmetic and the red a drifting group gets.
const SCRIPTS = join(import.meta.dir, '..');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const table = parseTable(
  ['# a comment', 'int\t10.0\ta/one.test.ts', 'int\t30.0\ta/two.test.ts', 'unit\t5.5\tb/u.test.ts'].join('\n'),
);

test('a file with no row weighs the tier mean, so a new file is counted and never free', () => {
  expect(weightOf(table, 'int', 'a/one.test.ts')).toBe(10);
  expect(weightOf(table, 'int', './a/two.test.ts')).toBe(30);
  expect(weightOf(table, 'int', 'a/new.test.ts')).toBe(20);
  expect(weightOf(table, 'scripts', 'x.test.ts')).toBe(0);
  expect(groupSeconds(table, 'int', ['a/one.test.ts', 'a/new.test.ts'])).toBe(30);
});

test('a bad table row names its line', () => {
  expect(() => parseTable('int\tfast\tfile.test.ts')).toThrow('config/test-seconds.tsv:1');
  expect(() => parseTable('perf\t1\tfile.test.ts')).toThrow('config/test-seconds.tsv:1');
});

test('the table survives a render and a parse', () => {
  const text = renderTable('# header', table);
  expect(text.startsWith('# header\n')).toBe(true);
  expect(parseTable(text)).toEqual(table);
});

test('JUnit seconds are summed per test file, whatever suite the case sits in', () => {
  const xml = `<testsuites><testsuite name="a.test.ts" file="a.test.ts">
    <testsuite name="d" file="a.test.ts"><testcase name="x" classname="d" time="0.25" file="a.test.ts" /></testsuite>
    <testcase name="y" classname="" time="1.5" file="./a.test.ts" />
    <testcase name="z" classname="" time="2" file="b &amp; c.test.ts"></testcase>
  </testsuite></testsuites>`;
  expect([...junitSeconds(xml, '/nowhere')]).toEqual([
    ['a.test.ts', 1.75],
    ['b & c.test.ts', 2],
  ]);
});

test('partition deals longest first to the lightest part, the same way every time', () => {
  const rows = new Map(
    Object.entries({ 'a.test.ts': 9, 'b.test.ts': 8, 'c.test.ts': 4, 'd.test.ts': 3, 'e.test.ts': 2 }),
  );
  const t = new Map([['scripts', rows]]);
  const files = ['e.test.ts', 'c.test.ts', 'a.test.ts', 'd.test.ts', 'b.test.ts'];
  const parts = partition(t, 'scripts', files, 2);
  expect(parts).toEqual([
    ['a.test.ts', 'd.test.ts', 'e.test.ts'],
    ['b.test.ts', 'c.test.ts'],
  ]);
  expect(partition(t, 'scripts', [...files].reverse(), 2)).toEqual(parts);
  expect(parts.flat().sort()).toEqual([...files].sort());
});

test('overBudget says the group, the seconds and the limit, and only past the limit', () => {
  expect(overBudget('int', 'shard-3', LIMIT_SECONDS)).toBeNull();
  const message = overBudget('int', 'shard-3', 781);
  expect(message).toContain('int test group shard-3');
  expect(message).toContain('781 s');
  expect(message).toContain('780 s');
});

/** A repository holding the real group-files.sh and its two helpers, a one-group config and the given seconds table. */
const fixture = (rows: string[]): string => {
  const root = mkdtempSync(join(tmpdir(), 'walltime-'));
  dirs.push(root);
  spawnSync('git', ['init', '--quiet'], { cwd: root });
  for (const path of ['scripts/ci/group-files.sh', 'scripts/ci/test-group-owners.ts', 'scripts/ci/test-seconds.ts']) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    copyFileSync(join(SCRIPTS, '..', path), join(root, path));
  }
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(
    join(root, 'config/test-groups.json'),
    JSON.stringify({ unit: [], int: [{ name: 'big', job: 'a', prefixes: ['packages/plugins/x/'] }] }),
  );
  writeFileSync(join(root, 'config/test-seconds.tsv'), `# fixture\n${rows.join('\n')}\n`);
  mkdirSync(join(root, 'packages/plugins/x/tests/integration'), { recursive: true });
  for (const file of ['a', 'b']) writeFileSync(join(root, `packages/plugins/x/tests/integration/${file}.test.ts`), '');
  return root;
};
const groupFiles = (root: string) => {
  const result = spawnSync('bash', ['scripts/ci/group-files.sh', 'int', 'big'], { cwd: root, encoding: 'utf8' });
  return { status: result.status, out: result.stdout, err: result.stderr };
};

test('RED FIRST: group-files.sh fails a group over 780 s and names it', () => {
  const root = fixture([
    'int\t400.0\tpackages/plugins/x/tests/integration/a.test.ts',
    'int\t381.0\tpackages/plugins/x/tests/integration/b.test.ts',
  ]);
  const result = groupFiles(root);
  expect(result.status).toBe(1);
  expect(result.err).toContain('int test group big holds 781 s');
  expect(result.err).toContain('over the 780 s');
  expect(result.out).toBe('');
});

test('group-files.sh lists a group at the limit, and counts a file with no row at the tier mean', () => {
  const at = fixture([
    'int\t400.0\tpackages/plugins/x/tests/integration/a.test.ts',
    'int\t380.0\tpackages/plugins/x/tests/integration/b.test.ts',
  ]);
  const ok = groupFiles(at);
  expect(ok.status).toBe(0);
  expect(ok.out.trim().split('\n')).toEqual([
    './packages/plugins/x/tests/integration/a.test.ts',
    './packages/plugins/x/tests/integration/b.test.ts',
  ]);
  // b has no row: it weighs the mean of the tier's one row (400), so the group is 800 s
  const unknown = fixture(['int\t400.0\tpackages/plugins/x/tests/integration/a.test.ts']);
  const red = groupFiles(unknown);
  expect(red.status).toBe(1);
  expect(red.err).toContain('int test group big holds 800 s');
});

test('the CLI checks a stdin list and deals the scripts parts', () => {
  const root = fixture([
    'scripts\t5.0\tscripts/a.test.ts',
    'scripts\t4.0\tscripts/b.test.ts',
    'scripts\t1.0\tscripts/c.test.ts',
  ]);
  const cli = (...args: string[]) =>
    spawnSync('bun', ['scripts/ci/test-seconds.ts', ...args], {
      cwd: root,
      encoding: 'utf8',
      input: 'scripts/a.test.ts\nscripts/b.test.ts\nscripts/c.test.ts\n',
    });
  expect(cli('check', 'scripts', 'scripts-1').status).toBe(0);
  expect(cli('partition', 'scripts', '2', '1').stdout).toBe('scripts/a.test.ts\n');
  expect(cli('partition', 'scripts', '2', '2').stdout).toBe('scripts/b.test.ts\nscripts/c.test.ts\n');
  expect(cli('partition', 'scripts', '2', '3').status).toBe(2);
  expect(cli('check', 'perf', 'x').status).toBe(2);
});

test('a negative row is refused: it would let a group pass its budget', () => {
  expect(() => parseTable('unit\t-50\ta.test.ts\n')).toThrow('expected');
});

test('a table with no rows for the tier fails the group: no row at all must never read as zero seconds', () => {
  const root = fixture(['unit\t5.0\tsome/other.test.ts']);
  const result = groupFiles(root);
  expect(result.status).toBe(1);
  expect(result.err).toContain('has no int rows');
});

test('a file that runs its tests concurrently counts its longest case, not the sum of overlapping times', () => {
  const xml = [
    '<testsuite>',
    '<testcase name="a" time="40" file="/w/c.test.ts" />',
    '<testcase name="b" time="38" file="/w/c.test.ts" />',
    '<testcase name="c" time="30" file="/w/s.test.ts" />',
    '<testcase name="d" time="30" file="/w/s.test.ts" />',
    '</testsuite>',
  ].join('\n');
  expect([...junitSeconds(xml, '/w', file => file === 'c.test.ts')]).toEqual([
    ['c.test.ts', 40],
    ['s.test.ts', 60],
  ]);
});

// A file that mixes serial and concurrent cases must not lose its serial ones (2026-12-23: 10.2 s of the 446 browser seconds were hidden
// in 6 of its 94 files because only the LONGEST case of any file with `.concurrent` was counted).
test('a concurrent file counts the time the FILE took (its own suite), never only its longest case', () => {
  const xml = [
    '<testsuites>',
    '<testsuite name="m.test.ts" file="m.test.ts" tests="4" time="7.2">',
    '<testsuite name="a describe" file="m.test.ts" time="99">',
    '<testcase name="serial 1" time="3" file="m.test.ts" />',
    '<testcase name="serial 2" time="2" file="m.test.ts" />',
    '<testcase name="beside 1" time="2" file="m.test.ts" />',
    '<testcase name="beside 2" time="1.5" file="m.test.ts" />',
    '</testsuite></testsuite>',
    '<testsuite name="c.test.ts" file="c.test.ts" tests="2" time="41.5">',
    '<testcase name="a" time="40" file="c.test.ts" />',
    '<testcase name="b" time="38" file="c.test.ts" />',
    '</testsuite>',
    '<testsuite name="h.test.ts" file="h.test.ts" tests="2" time="90">',
    '<testcase name="a" time="4" file="h.test.ts" />',
    '<testcase name="b" time="3" file="h.test.ts" />',
    '</testsuite>',
    '<testsuite name="s.test.ts" file="s.test.ts" tests="2" time="70">',
    '<testcase name="c" time="30" file="s.test.ts" />',
    '<testcase name="d" time="30" file="s.test.ts" />',
    '</testsuite>',
    '</testsuites>',
  ].join('\n');
  const seconds = junitSeconds(xml, '/w', file => file !== 's.test.ts');
  // serial 5 s + the longest concurrent 2 s: the old rule counted 2; the file's own elapsed time is 7.2 (the describe's 99 is not the file's)
  expect(seconds.get('m.test.ts')).toBe(7.2);
  // all cases beside each other: the file's elapsed time, a little over its longest case
  expect(seconds.get('c.test.ts')).toBe(41.5);
  // a file whose setup is long never counts more than its cases add up to
  expect(seconds.get('h.test.ts')).toBe(7);
  // a file that is not concurrent is the plain sum, whatever its suite says
  expect(seconds.get('s.test.ts')).toBe(60);
});

test('a hand-made report without a file-level time still counts the longest case of a concurrent file', () => {
  const xml =
    '<testsuite><testcase name="a" time="2" file="/w/x.test.ts" /><testcase name="b" time="1" file="/w/x.test.ts" /></testsuite>';
  const said: string[] = [];
  expect(
    junitSeconds(
      xml,
      '/w',
      () => true,
      line => said.push(line),
    ).get('x.test.ts'),
  ).toBe(2);
  // and says so, once, naming the file (the silent fallback was the low count)
  expect(said).toHaveLength(1);
  expect(said[0]).toContain('x.test.ts');
  // a file that has its file time says nothing
  const quiet: string[] = [];
  junitSeconds(
    '<testsuite name="y.test.ts" file="y.test.ts" time="3"><testcase name="a" time="2" file="y.test.ts" /></testsuite>',
    '/w',
    () => true,
    line => quiet.push(line),
  );
  expect(quiet).toEqual([]);
});
