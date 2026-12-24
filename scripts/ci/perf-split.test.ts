import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { parsePart, parseWeights, partFiles, splitByWeight, weightsFromReports } from './perf-split.ts';

const REPO = join(import.meta.dir, '..', '..');

const weightsOf = (rows: Record<string, number>) => new Map(Object.entries(rows));
const load = (shares: string[][], weights: ReadonlyMap<string, number>, fallback = 0) =>
  shares.map(share => share.reduce((sum, file) => sum + (weights.get(file) ?? fallback), 0));

test('the heaviest files are spread: the longest-first split ends the processes together', () => {
  const weights = weightsOf({ a: 120, b: 90, c: 60, d: 30, e: 20, f: 10 });
  const shares = splitByWeight(['a', 'b', 'c', 'd', 'e', 'f'], weights, 2);
  const [first, second] = load(shares, weights) as [number, number];
  expect(Math.abs(first - second)).toBeLessThanOrEqual(10);
  expect(shares.flat().sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
});

test('the real run that was 708 s against 354 s by file count would be even', () => {
  const weights = weightsOf({ big1: 354, big2: 300, s1: 100, s2: 100, s3: 100, s4: 108 });
  const [first, second] = load(splitByWeight(Object.keys(weights), weights, 2), weights) as [number, number];
  expect(Math.max(first, second) - Math.min(first, second)).toBeLessThan(60);
});

test('a file with no row weighs the median row, and with no rows at all the files alternate', () => {
  const shares = splitByWeight(['x', 'y', 'z', 'w'], new Map(), 2);
  expect(shares.map(share => share.length)).toEqual([2, 2]);
  const withNew = splitByWeight(['a', 'b', 'new'], weightsOf({ a: 10, b: 10 }), 2);
  expect(withNew.flat().sort()).toEqual(['a', 'b', 'new']);
});

test('every process gets a file when there are as many files as processes, even at weight 0', () => {
  const shares = splitByWeight(['a', 'b', 'c'], weightsOf({ a: 0, b: 0, c: 0 }), 3);
  expect(shares.map(share => share.length)).toEqual([1, 1, 1]);
});

test('the same files split the same way every time', () => {
  const weights = weightsOf({ a: 5, b: 5, c: 5, d: 5 });
  expect(splitByWeight(['d', 'c', 'b', 'a'], weights, 2)).toEqual(splitByWeight(['a', 'b', 'c', 'd'], weights, 2));
});

test('a malformed or repeated weights row throws, never skips', () => {
  expect(parseWeights('# comment\n\na/b.test.ts\t1.5\n').get('a/b.test.ts')).toBe(1.5);
  expect(() => parseWeights('a\tnot-a-number\n')).toThrow('line 1');
  expect(() => parseWeights('only-a-path\n')).toThrow('line 1');
  expect(() => parseWeights('a\t1\na\t2\n')).toThrow('twice');
});

test('refresh sums each file`s test seconds from JUnit reports, sorted', () => {
  const xml = `<testsuites>
  <testcase name="one" time="1.25" file="./packages/b/tests/perf/b.test.ts" />
  <testcase name="two" time="0.75" file="./packages/b/tests/perf/b.test.ts" />
  <testcase name="three" time="3" file="./packages/a/tests/perf/a.test.ts" />
</testsuites>`;
  const table = weightsFromReports([xml]);
  expect(table).toContain('packages/a/tests/perf/a.test.ts\t3.0\npackages/b/tests/perf/b.test.ts\t2.0\n');
  expect(parseWeights(table).size).toBe(2);
});

// The runner compares a row letter by letter, so a row that only MEANS a perf file (`./`, `..`, `//`) would send that file to the memory disk.
test('every file of config/perf-disk.txt is a perf file that exists, spelled as the runner names it', () => {
  const rows = readFileSync(join(REPO, 'config/perf-disk.txt'), 'utf8')
    .split('\n')
    .filter(row => row !== '' && !row.startsWith('#'));
  expect(rows.length).toBeGreaterThan(0);
  expect(
    rows.filter(
      row =>
        row !== normalize(row) ||
        !/^packages\/.+\/tests\/perf\/.+\.test\.tsx?$/u.test(row) ||
        !existsSync(join(REPO, row)),
    ),
  ).toEqual([]);
});

test('every row of config/perf-seconds.tsv names a perf file that exists', () => {
  const path = join(REPO, 'config/perf-seconds.tsv');
  expect(existsSync(path)).toBe(true);
  const weights = parseWeights(readFileSync(path, 'utf8'));
  expect(weights.size).toBeGreaterThan(50);
  const missing = [...weights.keys()].filter(file => !existsSync(join(REPO, file)) || !file.includes('/tests/perf/'));
  expect(missing).toEqual([]);
});

test('refresh averages the seconds over the runs it was given', () => {
  const run = (a: number) =>
    `<testsuites><testcase name="x" time="${a}" file="./packages/a/tests/perf/a.test.ts" /></testsuites>`;
  const table = weightsFromReports([run(10), run(30)], 2);
  expect(parseWeights(table).get('packages/a/tests/perf/a.test.ts')).toBe(20);
});

test('a part is <i>/<n>, 1-based, and anything else is refused', () => {
  expect(parsePart('2/4')).toEqual({ index: 2, count: 4 });
  expect(parsePart('1/1')).toEqual({ index: 1, count: 1 });
  for (const bad of ['', '0/4', '5/4', '1/0', '1', '1/', '/4', 'a/b', '1/4 ', '01/4x', '-1/4', '1.5/4']) {
    expect(parsePart(bad), bad).toBeUndefined();
  }
});

test('the parts of a run are every file exactly once, and the heavy files sit in different parts', () => {
  const rows: Record<string, number> = {};
  for (let n = 0; n < 40; n++) rows[`f${String(n).padStart(2, '0')}`] = 1 + ((n * 7) % 13) * 9;
  const weights = weightsOf(rows);
  const files = Object.keys(rows);
  for (const count of [1, 2, 3, 4, 5, 6]) {
    const parts = Array.from({ length: count }, (_, index) => partFiles(files, weights, index + 1, count));
    expect(parts.flat().sort(), `${count} parts`).toEqual([...files].sort());
    const loads = load(parts, weights);
    expect(Math.max(...loads) - Math.min(...loads), `${count} parts`).toBeLessThanOrEqual(
      Math.max(...Object.values(rows)),
    );
  }
  expect(partFiles(files, weights, 1, 4)).toEqual(partFiles([...files].reverse(), weights, 1, 4));
});

test('the nightly perf matrix lists parts 1..n and says n once: no part is left unrun by a list that and a count that disagree', () => {
  const workflow = readFileSync(join(REPO, '.github/workflows/int-after.yaml'), 'utf8');
  const job = workflow.slice(workflow.indexOf('\n  perf:\n'), workflow.indexOf('\n  full-counts:'));
  const listed = /^\s+part: \[([0-9, ]+)\]\s*$/mu
    .exec(job)?.[1]
    ?.split(',')
    .map(value => Number(value.trim()));
  const count = Number(/^\s+parts: \[([0-9]+)\]\s*$/mu.exec(job)?.[1]);
  expect(listed, 'the perf job has a `part: [...]` matrix list').toBeDefined();
  expect(Number.isInteger(count) && count >= 1, 'the perf job has `parts: [n]`').toBe(true);
  expect(listed).toEqual(Array.from({ length: count }, (_, index) => index + 1));
  expect(job).toContain('FY_PERF_PART: ${{ matrix.part }}/${{ matrix.parts }}');
});
