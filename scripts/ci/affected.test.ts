import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { type Fixture, fixture } from '../gen/tests/fixture.ts';
import { loadWorkspace } from '../gen/lib/workspace.ts';
import {
  describeAffected,
  isInertPath,
  readTestFacts,
  selectAffected,
  tierOf,
  type Tier,
  type TestFacts,
} from './affected.ts';

const fixtures: Fixture[] = [];
afterEach(() => {
  for (const fx of fixtures.splice(0)) fx.dispose();
});

const test1 = (file: string, tier: Tier, visited: string[] = [], over: Partial<TestFacts> = {}): TestFacts => ({
  file,
  tier,
  visited: new Set([file, ...visited]),
  declaredFiles: new Set(),
  declaredFolders: new Set(),
  ...over,
});
const TESTS: TestFacts[] = [
  test1('packages/plugins/a/tests/unit/a.test.ts', 'unit', ['packages/plugins/a/daemon/x.ts']),
  test1('packages/plugins/b/tests/unit/b.test.ts', 'unit', [
    'packages/plugins/b/daemon/x.ts',
    'packages/plugins/a/daemon/x.ts',
  ]),
  test1('packages/plugins/c/tests/unit/c.test.ts', 'unit', ['packages/plugins/c/daemon/x.ts']),
  test1('packages/plugins/a/tests/integration/a.test.ts', 'int', [
    'packages/plugins/a/daemon/x.ts',
    'packages/plugins/a/app/y.ts',
  ]),
  test1('packages/plugins/c/tests/integration/c.test.ts', 'int', ['packages/plugins/c/daemon/x.ts']),
  test1('packages/plugins/c/tests/sit/c.test.ts', 'sit', ['packages/plugins/c/daemon/x.ts']),
  test1('scripts/ci/tool.test.ts', 'scripts'),
];
const choose = (changed: string[] | undefined, tests: TestFacts[] = TESTS) => selectAffected({ changed, tests });
const ran = (decision: ReturnType<typeof choose>): string[] => {
  if (decision.mode !== 'scoped') throw new Error(`expected scoped, got ${decision.reason}`);
  return decision.run.map(item => item.file).sort();
};
const full = (decision: ReturnType<typeof choose>): string => {
  if (decision.mode !== 'full') throw new Error('expected full');
  return decision.reason;
};

test('a changed file selects unit closures and keeps the unmodeled runtime tiers full', () => {
  const decision = choose(['packages/plugins/a/daemon/x.ts']);
  expect(ran(decision)).toEqual([
    'packages/plugins/a/tests/integration/a.test.ts',
    'packages/plugins/a/tests/unit/a.test.ts',
    'packages/plugins/b/tests/unit/b.test.ts',
    'packages/plugins/c/tests/integration/c.test.ts',
    'packages/plugins/c/tests/sit/c.test.ts',
    'scripts/ci/tool.test.ts',
  ]);
  // Only c's unit test has enough information to prove it unaffected.
  expect(decision.mode === 'scoped' && decision.skip.map(item => item.tier)).toEqual(['unit']);
});

test('a changed test file selects itself', () => {
  expect(ran(choose(['packages/plugins/c/tests/sit/c.test.ts']))).toContain('packages/plugins/c/tests/sit/c.test.ts');
});

test('the script tests always run: the repository tools read the whole tree', () => {
  const decision = choose(['packages/plugins/c/daemon/x.ts']);
  expect(ran(decision)).toContain('scripts/ci/tool.test.ts');
});

test('every doubt is FULL: nothing known, empty, not a plain path, a package.json, a ports-pending record, an unknown root file', () => {
  expect(full(choose(undefined))).toContain('could not be computed');
  expect(full(selectAffected({ changed: undefined, changedError: 'no merge-base', tests: TESTS }))).toContain(
    'no merge-base',
  );
  expect(full(choose([]))).toContain('empty');
  expect(full(choose(['packages/plugins/a/../b/x.ts']))).toContain('not a plain repository path');
  expect(full(choose(['/etc/passwd']))).toContain('not a plain repository path');
  expect(full(choose(['packages/plugins/a/package.json']))).toContain('dependency declaration');
  expect(full(choose(['packages/plugins/a/ports-pending.json']))).toContain('ports-pending');
  for (const path of [
    'bun.lock',
    'bunfig.int.toml',
    'Taskfile.yaml',
    'tsconfig.json',
    'nix/bun-deps.hashes.d',
    'flake.lock',
  ])
    expect(full(choose([path]))).toContain('is not known to be inert');
  expect(full(choose(['packages/plugins/a/daemon/x.ts'], []))).toContain('no test file was found');
});

test('a change that reaches every test says FULL, naming why nothing could be skipped', () => {
  const all = choose([
    'packages/plugins/a/daemon/x.ts',
    'packages/plugins/c/daemon/x.ts',
    'packages/plugins/b/daemon/x.ts',
  ]);
  expect(full(all)).toContain('nothing could be skipped');
});

test('an inert path still reaches every reader, opaque import and unmodeled runtime tier', () => {
  const tests = [
    ...TESTS,
    test1('packages/plugins/d/tests/unit/d.test.ts', 'unit', ['docs/notes.md']),
    test1('packages/plugins/e/tests/unit/e.test.ts', 'unit', [], { always: 'a computed import' }),
    test1('packages/plugins/f/tests/unit/f.test.ts', 'unit', [], { reader: 'reads the source tree' }),
  ];
  expect(ran(choose(['docs/notes.md'], tests))).toEqual([
    'packages/plugins/a/tests/integration/a.test.ts',
    'packages/plugins/c/tests/integration/c.test.ts',
    'packages/plugins/c/tests/sit/c.test.ts',
    'packages/plugins/d/tests/unit/d.test.ts',
    'packages/plugins/e/tests/unit/e.test.ts',
    'packages/plugins/f/tests/unit/f.test.ts',
    'scripts/ci/tool.test.ts',
  ]);
  // The same doubts DO run when source changed.
  expect(ran(choose(['packages/plugins/a/daemon/x.ts'], tests))).toEqual(
    expect.arrayContaining(['packages/plugins/e/tests/unit/e.test.ts', 'packages/plugins/f/tests/unit/f.test.ts']),
  );
});

test('a doubt always runs, a reader runs in the unit tier, and a declaration names what it reads', () => {
  const tests = [
    test1('packages/plugins/a/tests/unit/a.test.ts', 'unit', [], { always: 'import(x) has no literal specifier' }),
    test1('packages/plugins/b/tests/unit/b.test.ts', 'unit', [], { reader: 'reads a path' }),
    test1('packages/plugins/c/tests/unit/c.test.ts', 'unit', [], {
      declaredFiles: new Set(['packages/plugins/z/app/index.ts']),
    }),
    test1('packages/plugins/d/tests/unit/d.test.ts', 'unit', [], { declaredFolders: new Set(['packages/plugins/y']) }),
    test1('packages/plugins/e/tests/unit/e.test.ts', 'unit'),
  ];
  expect(ran(choose(['packages/plugins/q/x.ts'], tests))).toEqual([
    'packages/plugins/a/tests/unit/a.test.ts',
    'packages/plugins/b/tests/unit/b.test.ts',
  ]);
  expect(ran(choose(['packages/plugins/z/app/index.ts'], tests))).toContain('packages/plugins/c/tests/unit/c.test.ts');
  expect(ran(choose(['packages/plugins/y/daemon/x.ts'], tests))).toContain('packages/plugins/d/tests/unit/d.test.ts');
  expect(ran(choose(['packages/plugins/y/daemon/x.ts'], tests))).not.toContain(
    'packages/plugins/c/tests/unit/c.test.ts',
  );
});

test('a changed manifest counts as a change of every generated file a test reaches', () => {
  const tests = [
    test1('packages/core/kernel/tests/unit/k.test.ts', 'unit', ['packages/core/kernel/generated/registry.ts']),
    test1('packages/plugins/a/tests/unit/a.test.ts', 'unit', ['packages/plugins/a/daemon/x.ts']),
    test1('packages/plugins/b/tests/unit/b.test.ts', 'unit', ['packages/plugins/b/daemon/x.ts']),
  ];
  const decision = choose(['packages/plugins/a/manifest.ts'], tests);
  expect(ran(decision)).toEqual(['packages/core/kernel/tests/unit/k.test.ts']);
  // A fragment under manifest/ is a manifest too.
  expect(ran(choose(['packages/plugins/b/manifest/needs.ts'], tests))).toContain(
    'packages/core/kernel/tests/unit/k.test.ts',
  );
});

test('tierOf places each file in the tier its runner owns', () => {
  expect(tierOf('packages/plugins/a/tests/unit/x.test.ts')).toBe('unit');
  expect(tierOf('packages/plugins/a/tests/x.test.tsx')).toBe('unit');
  expect(tierOf('packages/plugins/a/tests/integration/x.test.ts')).toBe('int');
  expect(tierOf('packages/plugins/a/tests/sit/x.test.ts')).toBe('sit');
  expect(tierOf('scripts/ci/x.test.ts')).toBe('scripts');
  expect(tierOf('packages/plugins/a/tests/perf/x.test.ts')).toBeUndefined();
  expect(tierOf('packages/plugins/a/tests/realworld/x.test.ts')).toBeUndefined();
  expect(tierOf('packages/plugins/a/tests/support/x.ts')).toBeUndefined();
  expect(tierOf('packages/plugins/a/node_modules/x/y.test.ts')).toBeUndefined();
  expect(isInertPath('docs/a/b.md')).toBe(true);
  expect(isInertPath('bun.lock')).toBe(false);
});

test('describeAffected says the counts per tier, and FULL says every test runs', () => {
  const lines = describeAffected(choose(['packages/plugins/a/daemon/x.ts']), TESTS.length);
  expect(lines[0]).toContain('SCOPED - 6 of 7');
  expect(lines.join('\n')).toContain('int     2 run, 0 skipped');
  expect(describeAffected(choose([]), 7)[0]).toContain('FULL');
});

// ─── facts read from a real (fixture) workspace ───────────────────────────────────────────────────────────────────

test('facts: closure through a package import, a declaration, the unit-tier reader rule and a computed import', async () => {
  const fx = fixture([
    { id: 'lib', files: { 'daemon/x.ts': 'export const x = 1;\n' } },
    {
      id: 'user',
      files: {
        'tests/unit/uses.test.ts': "import { x } from '../../../lib/daemon/x.ts';\nexport const y = x;\n",
        'tests/unit/alone.test.ts': 'export const alone = 1;\n',
        'tests/unit/reads.test.ts':
          "import { readFileSync } from 'node:fs';\nreadFileSync(import.meta.dir + '/../../../lib/daemon/x.ts', 'utf8');\n",
        'tests/unit/declared.test.ts':
          "// scope-deps: packages/plugins/lib/daemon\nimport { readFileSync } from 'node:fs';\nreadFileSync(import.meta.dir + '/../../../lib/daemon/x.ts', 'utf8');\n",
        'tests/unit/computed.test.ts': 'export const load = (m: string) => import(m);\n',
        'tests/integration/int.test.ts': "import '../../daemon/own.ts';\n",
        'daemon/own.ts': 'export const own = 1;\n',
      },
    },
  ]);
  fixtures.push(fx);
  const facts = new Map(
    readTestFacts(loadWorkspace(fx.root), fx.root).map(t => [t.file.replace(/.*\//, ''), t] as const),
  );
  const lib = 'packages/plugins/lib/daemon/x.ts';
  expect(facts.get('uses.test.ts')?.visited.has(lib)).toBe(true);
  expect(facts.get('alone.test.ts')?.visited.has(lib)).toBe(false);
  expect(facts.get('alone.test.ts')?.always).toBeUndefined();
  expect(facts.get('alone.test.ts')?.reader).toBeUndefined();
  expect(facts.get('reads.test.ts')?.reader).toContain('reads a path not provably under a temp folder');
  expect(facts.get('declared.test.ts')?.reader).toContain('reads a path not provably under a temp folder');
  expect([...(facts.get('declared.test.ts')?.declaredFiles ?? [])]).toContain(lib);
  expect(facts.get('computed.test.ts')?.always).toContain('has no literal specifier');
  expect(facts.get('int.test.ts')?.tier).toBe('int');
  // No graph walk is needed for a tier selected unconditionally.
  expect(facts.get('int.test.ts')?.visited.size).toBe(1);
  expect(facts.get('int.test.ts')?.reader).toBeUndefined();
  expect(join(fx.root, lib).length).toBeGreaterThan(0);
});
