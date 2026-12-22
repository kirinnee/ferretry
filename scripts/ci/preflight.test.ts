import { expect, test } from 'bun:test';
import { type Finder, groupsOf, isManifest, kindOf, packageRoot, plan, render } from './preflight.ts';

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

const finder = (tests: readonly string[], visual: readonly string[] = []): Finder => ({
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
  const p = plan(['packages/plugins/x/daemon/adapters/a.ts'], finder([]), groups);
  expect(p.gaps).toHaveLength(1);
  expect(p.gaps[0]).toContain('packages/plugins/x/daemon/adapters/a.ts: no int test');
});

test('plan: a manifest adds the app and usage unit groups; a docs-only diff runs nothing', () => {
  const p = plan(['packages/plugins/x/manifest.ts'], finder([]), groups);
  expect(groupsOf(p, 'unit')).toEqual(['u-app', 'u-usage']);
  expect(p.manifests).toEqual(['packages/plugins/x/manifest.ts']);
  const docs = plan(['docs/standards/ci-cd/index.md'], finder([]), groups);
  expect(docs.checks).toBe(false);
  expect(docs.picks).toEqual([]);
});

test('plan: a change under the app kit runs every visual test through the int groups that own them; elsewhere in app it does not', () => {
  const visual = [
    'packages/plugins/x/tests/integration/a.visual.test.ts',
    'packages/plugins/y/tests/integration/b.visual.test.ts',
  ];
  const kit = plan(['packages/app/src/ui/barrel.ts'], finder([], visual), groups);
  expect([...kit.visualGroups.keys()].sort()).toEqual(['i-x', 'i-y']);
  expect(groupsOf(kit, 'int')).toEqual(['i-x', 'i-y']);
  expect(render(kit)).toContain('app kit changed: every visual test, 2 file(s)');
  const other = plan(['packages/app/src/pages/home.ts'], finder([], visual), groups);
  expect(other.visualGroups.size).toBe(0);
});
