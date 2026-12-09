/**
 * The content-addressed per-file cache the commit hook uses (scripts/gen/lib/file-cache.ts). The property that matters:
 * a warm cache never lets a real violation through, so each test edits an input and sees the answer move.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check as bannedGlobals } from '../../validate/banned-globals.ts';
import { check as noCompat } from '../../validate/no-compat.ts';
import { check as oneFormat } from '../../validate/one-format.ts';
import { check as readScoped } from '../../validate/read-scoped.ts';
import { check as contextImports } from '../../validate/context-imports.ts';
import { check as pluginGraph } from '../../validate/plugin-graph.ts';
import { codeHash, codeHashOf, fileCacheFor } from '../lib/file-cache.ts';
import { contextFor } from '../lib/check.ts';
import type { Finding } from '../lib/graph.ts';
import { type Fixture, type FixturePackage, fixture } from './fixture.ts';

const roots: string[] = [];
const made: Fixture[] = [];
const savedCi = process.env.CI;
const savedOff = process.env.FY_CHECK_CACHE;
// The cache is off whenever CI is set (and CI sets it), so every test starts with both switches cleared and the
// ones that test the switches set them themselves.
beforeEach(() => {
  delete process.env.CI;
  delete process.env.FY_CHECK_CACHE;
});
afterEach(() => {
  if (savedCi === undefined) delete process.env.CI;
  else process.env.CI = savedCi;
  if (savedOff === undefined) delete process.env.FY_CHECK_CACHE;
  else process.env.FY_CHECK_CACHE = savedOff;
});
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  for (const f of made) f.dispose();
});

/** A root that opts in to the cache: it has a `node_modules` folder, like a worktree. */
const cachedRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'fy-file-cache-'));
  roots.push(root);
  mkdirSync(join(root, 'node_modules'));
  return root;
};
const put = (root: string, name: string, text: string): string => {
  const file = join(root, name);
  writeFileSync(file, text);
  return file;
};
const cacheFiles = (root: string): string[] => {
  const dir = join(root, 'node_modules', '.cache', 'fy-check');
  return existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.json')) : [];
};
/** A compute counter that answers `value` and records how often it ran. */
const counting = <T>(value: T) => {
  const calls = { n: 0 };
  return { calls, compute: (): T => (calls.n++, value) };
};

describe('fileCacheFor: the cache itself', () => {
  test('a second run over the same bytes answers from the cache and does not compute', () => {
    const root = cachedRoot();
    const file = put(root, 'a.ts', 'export const a = 1;\n');
    const first = counting([{ check: 'x', where: 'a.ts:1', message: 'm' }]);
    const one = fileCacheFor(root);
    expect(one.get('ns', file, 'a.ts', first.compute)).toEqual([{ check: 'x', where: 'a.ts:1', message: 'm' }]);
    one.flush();
    expect(cacheFiles(root)).toEqual(['ns.json']);
    const second = counting<unknown[]>([]);
    expect(fileCacheFor(root).get('ns', file, 'a.ts', second.compute)).toEqual([
      { check: 'x', where: 'a.ts:1', message: 'm' },
    ]);
    expect(first.calls.n).toBe(1);
    expect(second.calls.n).toBe(0);
  });

  test('editing the file recomputes, and the old answer is not served for the new bytes', () => {
    const root = cachedRoot();
    const file = put(root, 'a.ts', 'export const a = 1;\n');
    const cold = fileCacheFor(root);
    cold.get('ns', file, 'a.ts', () => ['clean']);
    cold.flush();
    writeFileSync(file, 'export const a = process.env.HOME;\n');
    const edited = counting(['violation']);
    const warm = fileCacheFor(root);
    expect(warm.get('ns', file, 'a.ts', edited.compute)).toEqual(['violation']);
    expect(edited.calls.n).toBe(1);
  });

  test('the same bytes under a different name, namespace or extra input are different entries', () => {
    const root = cachedRoot();
    const file = put(root, 'a.ts', 'same bytes\n');
    const cache = fileCacheFor(root);
    cache.get('ns', file, 'where-1', () => 1);
    cache.flush();
    const warm = fileCacheFor(root);
    expect(warm.get('ns', file, 'where-2', () => 2)).toBe(2);
    expect(warm.get('other', file, 'where-1', () => 3)).toBe(3);
    expect(warm.get('ns', file, 'where-1', () => 4)).toBe(1);
  });

  test('a different code hash (a check, a helper or the lockfile was edited) reaches nothing already stored', () => {
    const root = cachedRoot();
    const file = put(root, 'a.ts', 'x\n');
    const before = fileCacheFor(root, { codeHash: 'code-v1' });
    before.get('ns', file, 'w', () => 'old answer');
    before.flush();
    const after = counting('new answer');
    expect(fileCacheFor(root, { codeHash: 'code-v2' }).get('ns', file, 'w', after.compute)).toBe('new answer');
    expect(after.calls.n).toBe(1);
    expect(fileCacheFor(root, { codeHash: 'code-v1' }).get('ns', file, 'w', () => 'never')).toBe('old answer');
  });

  test('the code hash moves when a check, a generator helper or the lockfile moves, and not for a test file', () => {
    expect(codeHash()).toMatch(/^[0-9a-f]{64}$/);
    const root = mkdtempSync(join(tmpdir(), 'fy-code-hash-'));
    roots.push(root);
    const scripts = join(root, 'scripts');
    for (const dir of ['gen/lib', 'gen/tests', 'validate']) mkdirSync(join(scripts, dir), { recursive: true });
    writeFileSync(join(scripts, 'validate/check.ts'), 'export const a = 1;\n');
    writeFileSync(join(scripts, 'gen/lib/helper.ts'), 'export const b = 1;\n');
    writeFileSync(join(root, 'bun.lock'), 'lock v1\n');
    const base = codeHashOf(scripts);
    expect(codeHashOf(scripts)).toBe(base);
    writeFileSync(join(scripts, 'gen/tests/x.test.ts'), 'test file\n');
    writeFileSync(join(scripts, 'validate/check.test.ts'), 'test file\n');
    expect(codeHashOf(scripts)).toBe(base);
    writeFileSync(join(scripts, 'validate/check.ts'), 'export const a = 2;\n');
    const afterCheck = codeHashOf(scripts);
    expect(afterCheck).not.toBe(base);
    writeFileSync(join(scripts, 'gen/lib/helper.ts'), 'export const b = 2;\n');
    const afterHelper = codeHashOf(scripts);
    expect(afterHelper).not.toBe(afterCheck);
    writeFileSync(join(root, 'bun.lock'), 'lock v2\n');
    expect(codeHashOf(scripts)).not.toBe(afterHelper);
  });

  test('entries a run did not ask for are dropped, so the file never grows', () => {
    const root = cachedRoot();
    const a = put(root, 'a.ts', 'a\n');
    const b = put(root, 'b.ts', 'b\n');
    const both = fileCacheFor(root);
    both.get('ns', a, 'a', () => 'A');
    both.get('ns', b, 'b', () => 'B');
    both.flush();
    const path = join(root, 'node_modules', '.cache', 'fy-check', 'ns.json');
    expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')))).toHaveLength(2);
    const only = fileCacheFor(root);
    only.get('ns', a, 'a', () => 'A');
    only.flush();
    expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')))).toHaveLength(1);
  });

  test('a corrupt or hand-edited cache file is ignored, never trusted', () => {
    const root = cachedRoot();
    const file = put(root, 'a.ts', 'a\n');
    const cold = fileCacheFor(root);
    cold.get('ns', file, 'a', () => 'A');
    cold.flush();
    const path = join(root, 'node_modules', '.cache', 'fy-check', 'ns.json');
    writeFileSync(path, '{ not json');
    const recomputed = counting('A2');
    expect(fileCacheFor(root).get('ns', file, 'a', recomputed.compute)).toBe('A2');
    expect(recomputed.calls.n).toBe(1);
    writeFileSync(path, '[1,2,3]');
    expect(fileCacheFor(root).get('ns', file, 'a', () => 'A3')).toBe('A3');
  });

  test('off without a node_modules folder, when CI is set, and when FY_CHECK_CACHE=off: it only computes', () => {
    const bare = mkdtempSync(join(tmpdir(), 'fy-file-cache-bare-'));
    roots.push(bare);
    const file = put(bare, 'a.ts', 'a\n');
    const noModules = fileCacheFor(bare);
    noModules.get('ns', file, 'a', () => 1);
    noModules.flush();
    expect(existsSync(join(bare, 'node_modules'))).toBe(false);

    const root = cachedRoot();
    const f = put(root, 'a.ts', 'a\n');
    for (const [name, value] of [
      ['CI', '1'],
      ['FY_CHECK_CACHE', 'off'],
    ] as const) {
      process.env[name] = value;
      const cache = fileCacheFor(root);
      const counted = counting(1);
      cache.get('ns', f, 'a', counted.compute);
      cache.get('ns', f, 'a', counted.compute);
      cache.flush();
      expect(counted.calls.n).toBe(2);
      expect(cacheFiles(root)).toEqual([]);
      delete process.env[name];
    }
  });
});

/** A fixture root that opts in to the cache, so the real checks run through it. */
const cachedFixture = (packages: readonly FixturePackage[]): Fixture => {
  const f = fixture(packages);
  made.push(f);
  f.write('node_modules/.keep', '');
  return f;
};
const find = (check: { run: (ctx: ReturnType<typeof contextFor>) => Promise<readonly Finding[]> }, f: Fixture) =>
  check.run(contextFor(f.root, { base: 'file:/nonexistent/ports-pending.json' }));
const names = (found: readonly Finding[]): string => found.map(x => `${x.where} ${x.message}`).join('\n');

describe('through the real checks: a warm cache never lets a violation through', () => {
  test('banned-globals: a planted violation fires cold, fires from the warm cache, and a later edit moves it', async () => {
    const f = cachedFixture([{ id: 'plain', files: { 'daemon/clock.ts': 'export const now = new Date();\n' } }]);
    const cold = await find(bannedGlobals, f);
    expect(names(cold)).toContain('plain/daemon/clock.ts');
    expect(cacheFiles(f.root)).toContain('banned-globals.json');
    expect(names(await find(bannedGlobals, f))).toEqual(names(cold));

    f.write('packages/plugins/plain/daemon/clock.ts', 'export const now = 1;\n');
    expect(await find(bannedGlobals, f)).toEqual([]);

    f.write('packages/plugins/plain/daemon/clock.ts', 'export const now = process.env.HOME;\n');
    expect(names(await find(bannedGlobals, f))).toContain('plain/daemon/clock.ts');
  });

  test('a violation planted in a file added after the cache was warm is found', async () => {
    const f = cachedFixture([{ id: 'plain', files: { 'daemon/ok.ts': 'export const ok = 1;\n' } }]);
    expect(await find(bannedGlobals, f)).toEqual([]);
    f.write('packages/plugins/plain/daemon/later.ts', 'export const t = setTimeout(() => {}, 1);\n');
    expect(names(await find(bannedGlobals, f))).toContain('plain/daemon/later.ts');
  });

  test('no-compat, one-format and read-scoped each keep their per-file answer cached and correct', async () => {
    const f = cachedFixture([
      {
        id: 'plain',
        files: {
          'daemon/compat.ts': "export const legacyHome = 'run the migration first';\n",
          'daemon/format.ts': 'export const same = (format: number) => format === 1 || format === 2;\n',
          'daemon/read.ts':
            "export const read = (fs: { readFileSync(p: string): string }) => fs.readFileSync('/etc/hosts');\n",
        },
      },
    ]);
    for (const check of [noCompat, oneFormat, readScoped]) {
      const cold = await find(check, f);
      expect(await find(check, f)).toEqual(cold);
    }
    expect(names(await find(noCompat, f))).toContain('plain/daemon/compat.ts');
    f.write('packages/plugins/plain/daemon/compat.ts', "export const home = 'fine';\n");
    expect(names(await find(noCompat, f))).not.toContain('plain/daemon/compat.ts');
    expect(cacheFiles(f.root).sort()).toEqual(
      expect.arrayContaining(['no-compat.json', 'one-format.json', 'read-scoped.json']),
    );
  });

  test('whole-graph checks stay whole-tree: a cross-package violation is found with every cache warm', async () => {
    const f = cachedFixture([
      { id: 'a', files: { 'daemon/lib/inner.ts': 'export const inner = 1;\n' } },
      {
        id: 'b',
        files: { 'daemon/use.ts': "import { inner } from '../../a/daemon/lib/inner.ts';\nexport const x = inner;\n" },
      },
    ]);
    for (const check of [bannedGlobals, noCompat, oneFormat, readScoped]) await find(check, f);
    const violation = await find(contextImports, f);
    expect(violation.length).toBeGreaterThan(0);
    expect(names(await find(contextImports, f))).toEqual(names(violation));
    // and a graph check is unaffected by what is cached: edit the importing file so the edge disappears
    f.write('packages/plugins/b/daemon/use.ts', 'export const x = 1;\n');
    expect(await find(contextImports, f)).toEqual([]);
    expect(Array.isArray(await find(pluginGraph, f))).toBe(true);
  });
});

describe('vocabulary: the per-file scan and the allowlist token tally read the same warm as cold', () => {
  test('hits, token uses and an edit that adds a hit', async () => {
    const { scanTree } = await import('../../validate/vocabulary.ts');
    const f = cachedFixture([
      {
        id: 'plain',
        files: { 'daemon/words.ts': "export const a = 'a card on the board';\nexport const b = 'see KeepMe card';\n" },
      },
    ]);
    const allow = [{ token: 'KeepMe', reason: 'r', until: 'x' }] as never;
    const summary = (scan: ReturnType<typeof scanTree>) => ({
      count: scan.scopes.get('packages/plugins/plain')?.count,
      tokens: [...scan.tokenUses],
    });
    const cold = summary(scanTree(f.root, ['card'], allow, undefined, fileCacheFor(f.root)));
    expect(cold.count).toBeGreaterThan(0);
    expect(cold.tokens).toEqual([['KeepMe', 1]]);
    const warmCache = fileCacheFor(f.root);
    expect(summary(scanTree(f.root, ['card'], allow, undefined, warmCache))).toEqual(cold);
    warmCache.flush();
    expect(summary(scanTree(f.root, ['card'], allow, undefined, fileCacheFor(f.root)))).toEqual(cold);
    // an edit adds a hit and a token use; a different word list is a different answer too
    f.write(
      'packages/plugins/plain/daemon/words.ts',
      "export const a = 'a card card';\nexport const b = 'KeepMe KeepMe card';\n",
    );
    const edited = summary(scanTree(f.root, ['card'], allow, undefined, fileCacheFor(f.root)));
    expect(edited.count).toBeGreaterThan(cold.count as number);
    expect(edited.tokens).toEqual([['KeepMe', 2]]);
    expect(summary(scanTree(f.root, ['board'], allow, undefined, fileCacheFor(f.root))).count).not.toBe(edited.count);
  });
});
