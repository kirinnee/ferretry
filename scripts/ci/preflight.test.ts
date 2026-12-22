import { expect, test } from 'bun:test';
import { type Finder, groupsOf, isManifest, kindOf, packageRoot, plan, readDiff, render } from './preflight.ts';

const groups = {
  unit: [
    { name: 'u-x', prefixes: ['packages/plugins/x/'], job: 'a' },
    { name: 'u-app', prefixes: ['packages/app/'], job: 'a' },
    { name: 'u-usage', prefixes: ['packages/plugins/usage/'], job: 'b' },
    { name: 'u-rest', prefixes: ['packages/'], job: 'b' },
  ],
  int: [
    { name: 'i-x', prefixes: ['packages/plugins/x/'] },
    { name: 'i-y', prefixes: ['packages/plugins/y/'] },
  ],
} as never;

const finder = (
  tests: readonly string[],
  visual: readonly string[] = [],
  existing: readonly string[] = [],
): Finder => ({
  exists: file => existing.includes(file),
  visual: () => visual,
  inPackage: (root, tier) =>
    tests.filter(t => t.startsWith(`${root}/tests/${tier === 'int' ? 'integration' : 'unit'}/`)),
  byName: (file, tier) =>
    tests.filter(
      t =>
        t.includes(`/${tier === 'int' ? 'integration' : 'unit'}/`) &&
        t.includes(file.replace(/^.*\//u, '').replace(/\.[^.]+$/u, '')),
    ),
});

test('kindOf: adapters are the int ledger, lib the unit ledger, tests and other files are neither', () => {
  expect(kindOf('packages/plugins/x/daemon/adapters/a.ts')).toBe('adapter');
  expect(kindOf('packages/plugins/x/daemon/lib/a.ts')).toBe('lib');
  expect(kindOf('packages/plugins/x/daemon/lib/a.test.ts')).toBeUndefined();
  expect(kindOf('packages/plugins/x/tests/unit/lib/a.ts')).toBeUndefined();
  expect(kindOf('packages/plugins/x/daemon/adapters/types.d.ts')).toBeUndefined();
  expect(kindOf('scripts/ci/lib/a.ts')).toBeUndefined();
  expect(isManifest('packages/plugins/x/manifest.ts')).toBe(true);
  expect(packageRoot('packages/plugins/x/daemon/lib/a.ts')).toBe('packages/plugins/x');
  expect(packageRoot('packages/app/src/lib/a.ts')).toBe('packages/app');
});

test('plan: a changed adapter picks the int groups of its package tests and of tests naming it; a lib file the unit groups', () => {
  const tests = [
    'packages/plugins/x/tests/integration/one.test.ts',
    'packages/plugins/y/tests/integration/names-a.test.ts',
    'packages/plugins/x/tests/unit/two.test.ts',
  ];
  const p = plan(
    ['packages/plugins/x/daemon/adapters/a.ts', 'packages/plugins/x/daemon/lib/l.ts', 'docs/x.md'],
    [],
    finder(tests),
    groups,
  );
  expect(p.gaps).toEqual([]);
  expect(groupsOf(p, 'int')).toEqual(['i-x', 'i-y']);
  expect(groupsOf(p, 'unit')).toEqual(['u-x']);
  expect(p.checks).toBe(true);
  expect(render(p)).toContain('int ledger: packages/plugins/x/daemon/adapters/a.ts <- groups i-x, i-y');
});

test('plan: a changed file with no test that can reach it is a gap, named', () => {
  const p = plan(['packages/plugins/x/daemon/adapters/a.ts'], [], finder([]), groups);
  expect(p.gaps).toHaveLength(1);
  expect(p.gaps[0]).toContain('packages/plugins/x/daemon/adapters/a.ts: no int test');
});

test('plan: a manifest adds the app and usage unit groups; a docs-only diff runs nothing', () => {
  const p = plan(['packages/plugins/x/manifest.ts'], [], finder([]), groups);
  expect(groupsOf(p, 'unit')).toEqual(['u-app', 'u-usage', 'u-x']);
  expect(p.manifests).toEqual(['packages/plugins/x/manifest.ts']);
  const docs = plan(['docs/standards/ci-cd/index.md'], [], finder([]), groups);
  expect(docs.checks).toBe(false);
  expect(docs.picks).toEqual([]);
});

test('plan: a change under the app kit runs every visual test through the int groups that own them; elsewhere in app it does not', () => {
  const visual = [
    'packages/plugins/x/tests/integration/a.visual.test.ts',
    'packages/plugins/y/tests/integration/b.visual.test.ts',
  ];
  const kit = plan(['packages/app/src/ui/barrel.ts'], [], finder([], visual), groups);
  expect([...kit.visualGroups.keys()].sort()).toEqual(['i-x', 'i-y']);
  expect(groupsOf(kit, 'int')).toEqual(['i-x', 'i-y']);
  expect(render(kit)).toContain('app kit changed: every visual test, 2 file(s)');
  const other = plan(['packages/app/src/pages/home.ts'], [], finder([], visual), groups);
  expect(other.visualGroups.size).toBe(0);
});

test('plan: a deleted file still moves the checks, the manifests and the app kit; a changed or deleted test runs its owner group and says its ledger is not judged', () => {
  const visual = ['packages/plugins/x/tests/integration/a.visual.test.ts'];
  const gone = plan(
    [],
    ['packages/plugins/x/daemon/lib/old.ts', 'packages/plugins/x/manifest.ts', 'packages/app/src/ui/old.tsx'],
    finder([], visual),
    groups,
  );
  expect(gone.checks).toBe(true);
  expect(gone.manifests).toEqual(['packages/plugins/x/manifest.ts']);
  expect([...gone.visualGroups.keys()]).toEqual(['i-x']);
  const tests = plan(
    ['packages/plugins/x/tests/unit/two.test.ts'],
    ['packages/plugins/y/tests/integration/old.test.ts'],
    finder([]),
    groups,
  );
  expect(groupsOf(tests, 'unit')).toEqual(['u-x']);
  expect(groupsOf(tests, 'int')).toEqual(['i-y']);
  expect(render(tests)).toContain('note: changed test packages/plugins/x/tests/unit/two.test.ts');
  expect(render(tests)).toContain('note: deleted test packages/plugins/y/tests/integration/old.test.ts');
});

const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(['git', '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
};

test('readDiff: an unresolvable base is an error, never a "changed file"; a diff of only deletions lists them as deleted', async () => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'preflight-diff-'));
  const original = process.cwd();
  try {
    git(dir, 'init', '-q', '-b', 'main');
    mkdirSync(join(dir, 'packages/p/lib'), { recursive: true });
    writeFileSync(join(dir, 'packages/p/lib/old.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'keep.txt'), 'k\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'one');
    git(dir, 'checkout', '-q', '-b', 'work');
    git(dir, 'rm', '-q', 'packages/p/lib/old.ts');
    git(dir, 'commit', '-q', '-m', 'delete');
    process.chdir(dir);
    expect(readDiff('nope-not-a-ref')).toMatchObject({ ok: false });
    const diff = readDiff('main');
    expect(diff).toMatchObject({ ok: true, changed: [], deleted: ['packages/p/lib/old.ts'] });
  } finally {
    process.chdir(original);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('plan: a deleted source, a helper, contract code and a package file with no ledger rule run the package groups; none of them is silent', () => {
  const deletedSource = plan([], ['packages/plugins/usage/daemon/lib/x.ts'], finder([]), groups);
  expect(groupsOf(deletedSource, 'unit')).toEqual(['u-usage']);
  const helper = plan(
    ['packages/plugins/x/tests/support/helper.ts', 'packages/plugins/x/contract/types.ts'],
    [],
    finder([]),
    groups,
  );
  expect(groupsOf(helper, 'unit')).toEqual(['u-x']);
  expect(groupsOf(helper, 'int')).toEqual(['i-x']);
  const docsOnly = plan(['packages/plugins/x/README.md'], [], finder([]), groups);
  expect(groupsOf(docsOnly, 'unit')).toEqual([]);
});

test('plan: tooling tests run (a changed one, and the one beside a changed script); config and an untested script are named as not judged', () => {
  const p = plan(
    [
      'scripts/ci/a.test.ts',
      'scripts/ci/b.ts',
      'scripts/ci/c.ts',
      'config/test-groups.json',
      '.github/workflows/ci.yaml',
    ],
    ['scripts/ci/gone.ts'],
    finder([], [], ['scripts/ci/b.test.ts']),
    groups,
  );
  expect(p.scriptTests).toEqual(['scripts/ci/a.test.ts', 'scripts/ci/b.test.ts']);
  // The tiers gate reads test-groups.json and ci.yaml but judges neither completely (the ledger's one-group rule, action pins and job ceilings are other gates).
  expect(p.tiers).toBe(true);
  expect(p.unjudged).toEqual([
    '.github/workflows/ci.yaml',
    'config/test-groups.json',
    'scripts/ci/c.ts',
    'scripts/ci/gone.ts (deleted)',
  ]);
  expect(render(p)).toContain('NOT JUDGED');
});

test('plan: a changed test with no owner group is a gap, not a skip', () => {
  const bare = [{ name: 'only', prefixes: ['packages/plugins/other/'], job: 'a' }];
  const p = plan(['packages/plugins/x/tests/unit/a.test.ts'], [], finder([]), { unit: bare, int: [] } as never);
  expect(p.gaps.join('\n')).toContain('no unit test group owns this path');
});

test('plan: any non-doc change, a deleted file or a config edit runs the test tiers gate; a docs-only diff does not; the line says so', () => {
  const config = plan(['config/test-seconds.tsv'], [], finder([]), groups);
  expect(config.tiers).toBe(true);
  expect(render(config)).toContain('test tiers gate (scripts/validate/test-tiers.sh): yes');
  expect(plan(['packages/plugins/x/tests/unit/a.test.ts'], [], finder([]), groups).tiers).toBe(true);
  expect(plan([], ['packages/plugins/x/daemon/lib/old.ts'], finder([]), groups).tiers).toBe(true);
  const docs = plan(['docs/standards/ci-cd/index.md', 'README.md'], [], finder([]), groups);
  expect(docs.tiers).toBe(false);
  expect(render(docs)).toContain(
    'test tiers gate (scripts/validate/test-tiers.sh): no (docs only, or nothing changed)',
  );
  // The gate scans every file under packages/ and scripts/ (a README there is read for a probe-port helper): only docs/ and a root *.md are exempt.
  expect(plan(['packages/plugins/board/tests/unit/README.md'], [], finder([]), groups).tiers).toBe(true);
  expect(plan(['scripts/local/try/README.md'], [], finder([]), groups).tiers).toBe(true);
  // A table or budget the gate checks end to end is judged by it when it runs; a workflow, a quarantine list or a file it only reads is still named.
  const read = plan(
    [
      'config/test-seconds.tsv',
      'config/browser-tests.tsv',
      '.github/workflows/int-after.yaml',
      'config/test-quarantine.json',
    ],
    [],
    finder([]),
    groups,
  );
  expect(read.unjudged).toEqual(['.github/workflows/int-after.yaml', 'config/test-quarantine.json']);
  expect(plan(['config/test-seconds.tsv'], [], finder([]), groups).unjudged).toEqual([]);
});
