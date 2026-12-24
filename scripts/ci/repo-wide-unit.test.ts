import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseList, reachesEveryFile, readList, readsEveryFile } from './repo-wide-unit.ts';

const read = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
};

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
    .filter(file => reachesEveryFile(file, read))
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

test('reachesEveryFile: a sweep in a helper counts, one or two imports away; a helper outside tests/testing/scripts, or three away, does not', () => {
  const files = new Map<string, string>([
    ['packages/p/tests/unit/a.test.ts', "import { x } from '../support/walk.ts';"],
    ['packages/p/tests/support/walk.ts', "const root = join(import.meta.dir, '../../../..'); readdirSync(root);"],
    ['packages/p/tests/unit/b.test.ts', "import { y } from '../support/mid.ts';"],
    ['packages/p/tests/support/mid.ts', "import { z } from './deep.ts';"],
    ['packages/p/tests/support/deep.ts', "new Bun.Glob('packages/**/*.ts')"],
    ['packages/p/tests/unit/c.test.ts', "import { y } from '../support/m1.ts';"],
    ['packages/p/tests/support/m1.ts', "import { y } from './m2.ts';"],
    ['packages/p/tests/support/m2.ts', "import { y } from './m3.ts';"],
    ['packages/p/tests/support/m3.ts', "new Bun.Glob('packages/**/*.ts')"],
    ['packages/p/tests/unit/d.test.ts', "import { y } from '../../daemon/lib/walk.ts';"],
    ['packages/p/daemon/lib/walk.ts', "new Bun.Glob('packages/**/*.ts')"],
    ['packages/p/tests/unit/e.test.ts', "import { w } from '../../../../scripts/gen/lib/workspace.ts';"],
    ['scripts/gen/lib/workspace.ts', 'new Bun.Glob(`${pattern}/package.json`)'],
  ]);
  const get = (path: string): string | undefined => files.get(path);
  expect(reachesEveryFile('packages/p/tests/unit/a.test.ts', get)).toBe(true);
  expect(reachesEveryFile('packages/p/tests/unit/b.test.ts', get)).toBe(true);
  expect(reachesEveryFile('packages/p/tests/unit/c.test.ts', get)).toBe(false);
  expect(reachesEveryFile('packages/p/tests/unit/d.test.ts', get)).toBe(false);
  expect(reachesEveryFile('packages/p/tests/unit/e.test.ts', get)).toBe(true);
  expect(reachesEveryFile('packages/p/tests/unit/missing.test.ts', get)).toBe(false);
});
