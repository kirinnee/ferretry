import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isProse, violates } from './no-owner-dates';

const temporary: string[] = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const HEADER = '# still to rewrite\n';

/** A throwaway git repository holding the real gate and the given tracked files and allowlist. */
function repo(files: Readonly<Record<string, string>>, allowlist = HEADER) {
  const directory = mkdtempSync(join(tmpdir(), 'fy-no-owner-dates-'));
  temporary.push(directory);
  mkdirSync(join(directory, 'scripts/validate'), { recursive: true });
  for (const name of ['no-owner-dates.sh', 'no-owner-dates.ts'])
    copyFileSync(join(import.meta.dir, name), join(directory, 'scripts/validate', name));
  const put = (file: string, content: string) => {
    const path = join(directory, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  put('scripts/validate/no-owner-dates-allowlist.txt', allowlist);
  for (const [file, content] of Object.entries(files)) put(file, content);
  spawnSync('git', ['init', '-q'], { cwd: directory });
  spawnSync('git', ['add', '-A'], { cwd: directory });
  return {
    run: () => {
      const result = spawnSync('bash', ['scripts/validate/no-owner-dates.sh'], { cwd: directory, encoding: 'utf8' });
      return { code: result.status, out: `${result.stdout}${result.stderr}` };
    },
  };
}

test('a comment that ties the owner to a date is refused, in any date shape', () => {
  for (const line of [
    '// the owner, 2026-12-26: keep it short',
    '/** Owner ruling 17 Dec 2026 */',
    ' * (owner, Dec 25) the box stays',
    '# 25 Dec: owner order',
    'const x = 1; // owner decision 2026-10-14',
  ])
    expect([line, violates('a.ts', line)]).toEqual([line, true]);
});

test('a document line that ties the owner to a date is refused', () => {
  const { code, out } = repo({ 'docs/a.md': 'Plain.\nA rule (owner decision, 2026-10-14) holds.\n' }).run();
  expect(code).toBe(1);
  expect(out).toContain('docs/a.md:2:');
  expect(out).toContain('Give the reason, not who said it and when.');
});

test('the word owner alone, a date alone, program text and clock data all pass', () => {
  expect(violates('a.ts', '// asks the owner before it opens the page')).toBe(false);
  expect(violates('a.ts', '// the cache lives until 2026-12-26')).toBe(false);
  expect(violates('a.ts', "const at = { actor: 'owner', at: '2026-11-01' };")).toBe(false);
  expect(violates('a.ts', "// { actor: 'owner', at: '2026-11-01T12:00:00.000Z' }")).toBe(false);
  expect(isProse('a.ts', "const at = { actor: 'owner' };")).toBe(false);
  expect(isProse('a.md', 'any line of a document')).toBe(true);
  expect(isProse('a.test.ts', "  it('says why', () => {")).toBe(true);
});

test('a clean tree passes', () => {
  const { code, out } = repo({ 'a.ts': '// asks the owner first\n', 'docs/a.md': 'Plain.\n' }).run();
  expect(code).toBe(0);
  expect(out).toContain('0 files still to rewrite');
});

test('a file named in the allowlist answers for itself and for nothing else', () => {
  const dirty = '// owner, 2026-12-26: keep it\n';
  const listed = repo({ 'a.ts': dirty }, `${HEADER}a.ts  # still to rewrite\n`).run();
  expect(listed.code).toBe(0);
  const neighbour = repo({ 'a.ts': dirty, 'b.ts': dirty }, `${HEADER}a.ts  # still to rewrite\n`).run();
  expect(neighbour.code).toBe(1);
  expect(neighbour.out).toContain('b.ts:1:');
  expect(neighbour.out).not.toContain('a.ts:1:');
});

test('a listed file that is clean now must leave the list, so the list only shrinks', () => {
  const { code, out } = repo({ 'a.ts': '// asks the owner first\n' }, `${HEADER}a.ts  # still to rewrite\n`).run();
  expect(code).toBe(1);
  expect(out).toContain('delete these lines');
  expect(out).toContain('a.ts');
});

test('a broken allowlist is a broken gate, exit 2', () => {
  for (const allowlist of [
    `${HEADER}a.ts\n`,
    `${HEADER}docs/*.md  # glob\n`,
    `${HEADER}docs/  # folder\n`,
    `${HEADER}a.ts  # one\na.ts  # two\n`,
    `${HEADER}a b.ts  # space\n`,
  ])
    expect([allowlist, repo({ 'a.ts': '// x\n' }, allowlist).run().code]).toEqual([allowlist, 2]);
});
