import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseList, readList, readsEveryFile } from './repo-wide-unit.ts';

const tracked = (): string[] => {
  const run = Bun.spawnSync(['git', 'ls-files', 'packages'], { stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ls-files failed: ${run.stderr.toString()}`);
  return run.stdout
    .toString()
    .split('\n')
    .filter(file => /\/tests\/unit\/.*\.test\.tsx?$/u.test(file));
};

test('readsEveryFile: a packages glob, or a directory walk from four or more folders up; nothing else', () => {
  expect(readsEveryFile("const files = new Bun.Glob('packages/**/*.ts')")).toBe(true);
  expect(readsEveryFile("const PACKAGES = join(import.meta.dir, '../../../..'); readdirSync(PACKAGES)")).toBe(true);
  expect(readsEveryFile("join(here, '../../../../x'); execSync('git ls-files')")).toBe(true);
  expect(readsEveryFile("readdirSync(join(import.meta.dir, '../..'))")).toBe(false);
  expect(readsEveryFile("readFileSync(join(import.meta.dir, '../../../../package.json'))")).toBe(false);
  expect(readsEveryFile("it('names the folder packages', () => {})")).toBe(false);
});

test('parseList: comments and blank lines are dropped, the rest is sorted', () => {
  expect(parseList('# why\nb.test.ts\n\n a.test.ts # sweeps\n')).toEqual(['a.test.ts', 'b.test.ts']);
});

test('readList refuses an empty or a missing list: a preflight must never run no sweep by accident', () => {
  const dir = mkdtempSync(join(tmpdir(), 'repo-wide-'));
  const empty = join(dir, 'empty.txt');
  writeFileSync(empty, '# only a comment\n\n');
  expect(() => readList(empty)).toThrow('lists no test');
  expect(() => readList(join(dir, 'missing.txt'))).toThrow();
  writeFileSync(join(dir, 'one.txt'), 'a.test.ts\n');
  expect(readList(join(dir, 'one.txt'))).toEqual(['a.test.ts']);
});

test('THE LIST IS TRUE: config/repo-wide-unit-tests.txt holds exactly the unit tests that read every file of the repository', () => {
  const found = tracked()
    .filter(file => readsEveryFile(readFileSync(file, 'utf8')))
    .sort();
  const listed = readList();
  const missing = found.filter(file => !listed.includes(file));
  const stale = listed.filter(file => !found.includes(file));
  expect({
    'sweeps that are not listed (add them to config/repo-wide-unit-tests.txt)': missing,
    'listed files that no longer sweep, or are gone (take them off)': stale,
  }).toEqual({
    'sweeps that are not listed (add them to config/repo-wide-unit-tests.txt)': [],
    'listed files that no longer sweep, or are gone (take them off)': [],
  });
});
