import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Finder,
  gateGaps,
  keepRed,
  logIs,
  logWords,
  makeKeeper,
  groupsOf,
  isManifest,
  kindOf,
  packageRoot,
  plan,
  readDiff,
  groupsWords,
  render,
  sideBySide,
  waitUntilAlone,
} from './preflight.ts';
import { ownersOf } from './test-group-owners.ts';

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
  expect(render(p)).toContain('int ledger: packages/plugins/x/daemon/adapters/a.ts <- groups i-x, i-y');
});

test('plan: a changed file with no test that can reach it is a gap, named', () => {
  const p = plan(['packages/plugins/x/daemon/adapters/a.ts'], [], finder([]), groups);
  expect(p.gaps).toHaveLength(1);
  expect(p.gaps[0]).toContain('packages/plugins/x/daemon/adapters/a.ts: no int test');
});

test('plan: a manifest adds the app and usage unit groups; a docs-only diff picks no group but still runs the static gates', () => {
  const p = plan(['packages/plugins/x/manifest.ts'], [], finder(['packages/plugins/x/tests/unit/a.test.ts']), groups);
  expect(groupsOf(p, 'unit')).toEqual(['u-app', 'u-usage', 'u-x']);
  expect(p.manifests).toEqual(['packages/plugins/x/manifest.ts']);
  const docs = plan(['docs/standards/ci-cd/index.md'], [], finder([]), groups);
  expect(docs.picks).toEqual([]);
  expect(render(docs)).toContain(
    'static gates: every hook of scripts/ci/gate-hooks.ts quick (always, whatever the diff)',
  );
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

test('plan: a deleted file still moves the manifests and the app kit; a changed or deleted test runs its owner group and says its ledger is not judged', () => {
  const visual = ['packages/plugins/x/tests/integration/a.visual.test.ts'];
  const gone = plan(
    [],
    ['packages/plugins/x/daemon/lib/old.ts', 'packages/plugins/x/manifest.ts', 'packages/app/src/ui/old.tsx'],
    finder([], visual),
    groups,
  );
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
  const deletedSource = plan(
    [],
    ['packages/plugins/usage/daemon/lib/x.ts'],
    finder(['packages/plugins/usage/tests/unit/a.test.ts']),
    groups,
  );
  expect(groupsOf(deletedSource, 'unit')).toEqual(['u-usage']);
  const helper = plan(
    ['packages/plugins/x/tests/support/helper.ts', 'packages/plugins/x/contract/types.ts'],
    [],
    finder(['packages/plugins/x/tests/integration/one.test.ts', 'packages/plugins/x/tests/unit/a.test.ts']),
    groups,
  );
  expect(groupsOf(helper, 'unit')).toEqual(['u-x']);
  expect(groupsOf(helper, 'int')).toEqual(['i-x']);
  // A package with no test of a tier has no group of it to run (the probe path of an old rule named one that held none of its tests).
  const bare = plan(['packages/plugins/x/contract/types.ts'], [], finder([]), groups);
  expect(groupsOf(bare, 'int')).toEqual([]);
  expect(groupsOf(bare, 'unit')).toEqual([]);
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

test('plan: the static gates are in every plan, a docs-only diff included, and the line says so', () => {
  for (const changed of [
    ['config/test-seconds.tsv'],
    ['docs/standards/ci-cd/index.md', 'README.md'],
    ['packages/plugins/x/tests/unit/a.test.ts'],
  ])
    expect(render(plan(changed, [], finder([]), groups)).split('\n')[0]).toContain(
      'static gates: every hook of scripts/ci/gate-hooks.ts quick',
    );
  expect(render(plan([], [], finder([]), groups))).toContain('then scripts/ci/counter-gates.sh');
  // A table or budget the test tiers gate checks end to end is judged by it (it always runs now); a workflow, a quarantine list or a file it only reads is still named.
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

const noLog = (): string => 'tail of the log';
const script = (hook: string): string => `scripts/validate/${hook}.sh`;

test('gateGaps: every hook green is no gap', () => {
  expect(gateGaps(['a-one', 'a-two'], () => ({ exit: '0', seconds: '3' }), script, noLog)).toEqual([]);
});

test('gateGaps: a red hook is ONE gap that names the hook id, the script it runs and the end of its log', () => {
  const gaps = gateGaps(
    ['a-no-sync-io', 'a-biome', 'a-other'],
    hook => ({ exit: hook === 'a-no-sync-io' ? '1' : '0', seconds: '6' }),
    hook => (hook === 'a-no-sync-io' ? 'scripts/validate/no-sync-io.sh' : 'x'),
    () => '❌ readSync in packages/core/kernel/daemon/x.ts',
  );
  expect(gaps).toHaveLength(1);
  expect(gaps[0]).toContain('static gate a-no-sync-io FAILED (exit 1, 6 s)');
  expect(gaps[0]).toContain('script: scripts/validate/no-sync-io.sh');
  expect(gaps[0]).toContain('❌ readSync in packages/core/kernel/daemon/x.ts');
});

test('gateGaps: two red hooks are two gaps, each named', () => {
  const gaps = gateGaps(
    ['a-one', 'a-two', 'a-three'],
    hook => ({ exit: hook === 'a-three' ? '0' : '2', seconds: '1' }),
    script,
    noLog,
  );
  expect(gaps).toHaveLength(2);
  expect(gaps[0]).toContain('a-one');
  expect(gaps[1]).toContain('a-two');
});

test('gateGaps: a hook that left no result is a gap (fail closed), and so is an empty hook list', () => {
  const gaps = gateGaps(
    ['a-one', 'a-two'],
    hook => (hook === 'a-one' ? { exit: '0', seconds: '1' } : undefined),
    script,
    noLog,
  );
  expect(gaps).toHaveLength(1);
  expect(gaps[0]).toContain('static gate a-two: left no result');
  expect(gaps[0]).toContain('scripts/validate/a-two.sh');
  const empty = gateGaps([], () => ({ exit: '0', seconds: '1' }), script, noLog);
  expect(empty).toHaveLength(1);
  expect(empty[0]).toContain('hook list is empty');
});

test('gateGaps: parallel.sh records a part that did not finish as exit "missing": that is a gap, not a pass', () => {
  expect(gateGaps(['a-one'], () => ({ exit: 'missing', seconds: '?' }), script, noLog)).toHaveLength(1);
});

test('keepRed: copies the WHOLE log under the name given and returns where it went', () => {
  const work = mkdtempSync(join(tmpdir(), 'pf-keep-'));
  try {
    const log = join(work, 'int-g.log');
    const whole = Array.from({ length: 500 }, (_, i) => `line ${String(i)}`).join('\n');
    writeFileSync(log, whole);
    const said: string[] = [];
    const to = keepRed(join(work, 'kept', 'deeper'), log, 'int-g.log', line => said.push(line));
    expect(to).toBe(join(work, 'kept', 'deeper', 'int-g.log'));
    expect(readFileSync(to as string, 'utf8')).toBe(whole);
    expect(said).toEqual([]);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
});

test('makeKeeper: two red logs are two files and are counted; with no folder nothing is written', () => {
  const work = mkdtempSync(join(tmpdir(), 'pf-keep-'));
  try {
    const one = join(work, 'a.log');
    const two = join(work, 'b.log');
    writeFileSync(one, 'a');
    writeFileSync(two, 'b');
    const keeper = makeKeeper(join(work, 'kept'));
    keeper.keep(one, 'unit-a.log');
    keeper.keep(two, 'gate-b.log');
    expect(readdirSync(join(work, 'kept')).sort()).toEqual(['gate-b.log', 'unit-a.log']);
    expect(keeper.count()).toBe(2);
    const off = makeKeeper(undefined);
    expect(off.keep(one, 'x.log')).toBeUndefined();
    expect(off.count()).toBe(0);
    expect(existsSync(join(work, 'x.log'))).toBe(false);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
});

test('keepRed: a folder that cannot be made, or a log that is not there, is ONE sentence and never a throw', () => {
  const work = mkdtempSync(join(tmpdir(), 'pf-keep-'));
  try {
    const file = join(work, 'in-the-way');
    writeFileSync(file, 'x');
    const log = join(work, 'g.log');
    writeFileSync(log, 'x');
    const said: string[] = [];
    expect(keepRed(join(file, 'sub'), log, 'g.log', line => said.push(line))).toBeUndefined();
    expect(keepRed(join(work, 'ok'), join(work, 'missing.log'), 'm.log', line => said.push(line))).toBeUndefined();
    expect(said.length).toBe(2);
    expect(said.every(line => line.startsWith('⚠️  could not keep '))).toBe(true);
    const keeper = makeKeeper(join(file, 'sub'), () => undefined);
    expect(keeper.keep(log, 'g.log')).toBeUndefined();
    expect(keeper.count()).toBe(0);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
});

test('the gap names the kept file instead of the local path when there is one', () => {
  expect(logWords('coverage/preflight/int-g.log', undefined)).toBe('see coverage/preflight/int-g.log');
  expect(logWords('coverage/preflight/int-g.log', '/keep/int-g.log')).toBe('full log: /keep/int-g.log');
  const gaps = gateGaps(
    ['a-one'],
    () => ({ exit: '1', seconds: '2' }),
    () => 'scripts/x.sh',
    () => 'the end',
    () => '/keep/gate-a-one.log',
  );
  expect(gaps[0]).toContain('script: scripts/x.sh; full log: /keep/gate-a-one.log:');
  expect(gaps[0]).not.toContain('coverage/preflight/gates/');
});

test('nothing kept: the gap words are exactly what they were (the whole sentence, not a part)', () => {
  expect(
    gateGaps(
      ['a-one'],
      () => ({ exit: '1', seconds: '2' }),
      () => 'scripts/x.sh',
      () => 'the end',
    ),
  ).toEqual([
    'static gate a-one FAILED (exit 1, 2 s); script: scripts/x.sh; log coverage/preflight/gates/a-one.log:\nthe end',
  ]);
  expect(logIs('coverage/preflight/gates/part-format.log', undefined)).toBe(
    'log coverage/preflight/gates/part-format.log',
  );
  expect(logIs('coverage/preflight/gates/part-format.log', '/keep/gate-part-format.log')).toBe(
    'full log: /keep/gate-part-format.log',
  );
  expect(logWords('coverage/preflight/int-g.log', undefined)).toBe('see coverage/preflight/int-g.log');
});

test('makeKeeper counts logs only, not the junit files beside them', () => {
  const work = mkdtempSync(join(tmpdir(), 'pf-keep-'));
  try {
    const log = join(work, 'g.log');
    const junit = join(work, 'junit.xml');
    writeFileSync(log, 'x');
    writeFileSync(junit, '<x/>');
    const keeper = makeKeeper(join(work, 'kept'));
    keeper.keep(log, 'unit-g.log');
    keeper.keep(junit, 'unit-g.junit.xml');
    expect(readdirSync(join(work, 'kept')).sort()).toEqual(['unit-g.junit.xml', 'unit-g.log']);
    expect(keeper.count()).toBe(1);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
});

test('a grandchild started with childEnv() never sees a variable that the child deleted from its environment', () => {
  // The variable must be in the environment the child STARTED with (that is where Bun's fault is): so the child is started with it set.
  const preflight = new URL('./preflight.ts', import.meta.url).pathname;
  const script = [
    `import { childEnv } from ${JSON.stringify(preflight)};`,
    'delete process.env.FY_PREFLIGHT_KEEP_TEST;',
    "const run = Bun.spawnSync(['sh', '-c', 'echo \"${FY_PREFLIGHT_KEEP_TEST:-unset}\"'], { env: childEnv() });",
    'console.log(run.stdout.toString().trim());',
  ].join('\n');
  const child = Bun.spawnSync([process.execPath, '-e', script], {
    env: { ...process.env, FY_PREFLIGHT_KEEP_TEST: '/tmp/nowhere' },
  });
  expect(child.stderr.toString()).toBe('');
  expect(child.stdout.toString().trim()).toBe('unset');
});

test('the groups run side by side unless FY_PREFLIGHT_SIDE_BY_SIDE is exactly 0, and the line says which', () => {
  expect(sideBySide({})).toBe(true);
  expect(sideBySide({ FY_PREFLIGHT_SIDE_BY_SIDE: '1' })).toBe(true);
  expect(sideBySide({ FY_PREFLIGHT_SIDE_BY_SIDE: '0' })).toBe(false);
  expect(sideBySide({ FY_PREFLIGHT_SIDE_BY_SIDE: '' })).toBe(true);
  expect(groupsWords({})).toContain('groups: side by side');
  expect(groupsWords({ FY_PREFLIGHT_SIDE_BY_SIDE: '0' })).toBe(
    'groups: one after the other (FY_PREFLIGHT_SIDE_BY_SIDE=0)',
  );
});

test('waitUntilAlone: no READY check around it, nothing to wait for', async () => {
  expect(await waitUntilAlone({})).toBeUndefined();
  expect(await waitUntilAlone({ FY_READY_QUIET_DIR: '' })).toBeUndefined();
});

test('waitUntilAlone says it waits (a file) and returns when the quiet file is there', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'alone-'));
  setTimeout(() => writeFileSync(join(dir, 'quiet'), ''), 60);
  expect(await waitUntilAlone({ FY_READY_QUIET_DIR: dir }, 10)).toBeUndefined();
  expect(existsSync(join(dir, 'preflight-waits'))).toBe(true);
});

test('waitUntilAlone past its limit says NOT alone instead of hanging', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'alone-'));
  expect(await waitUntilAlone({ FY_READY_QUIET_DIR: dir }, 10, 80)).toContain('NOT alone');
});

// THE REAL GROUPS: a package's tests can sit in several groups (ferrets: four int groups and two unit groups on 2026-12-23), and a touched file of the
// package must run ALL of them. Train D head 54444fad94 was READY while `ferret-auth.test.ts` was red 6 of 6, because the preflight ran only one int group:
// for a `lib/` file it ran NO int group, and for any other file the ONE group of a probe path. The expected groups are asked of `ownersOf` over the same
// test files (the config is rebalanced often: no group name is written here), and the case must still mean something: more than one group each.
const realGroups = JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as { unit: never[]; int: never[] };
const ferretsInt = [
  'packages/core/ferrets/tests/integration/acp-harnesses.test.ts',
  'packages/core/ferrets/tests/integration/app/list-compact.visual.test.ts',
  'packages/core/ferrets/tests/integration/daemon/agent-pins/file-agent-pin-repository.test.ts',
  'packages/core/ferrets/tests/integration/daemon/ferret-auth/ferret-auth.test.ts',
];
const ferretsUnit = [
  'packages/core/ferrets/tests/unit/daemon/a.test.ts',
  'packages/core/ferrets/tests/unit/tail/data-unreadable-gap.test.ts',
  'packages/core/ferrets/tests/unit/app/a.test.ts',
];
const ferretsFinder = finder([...ferretsInt, ...ferretsUnit]);
const ownersOfAll = (tier: 'int' | 'unit', files: readonly string[]): string[] =>
  [...new Set(files.map(file => ownersOf(tier, file, realGroups[tier] as never)[0] as string))].sort();
const expectedInt = ownersOfAll('int', ferretsInt);
const expectedUnit = ownersOfAll('unit', ferretsUnit);

test('plan, real groups: the cases mean something (a package split over more than one group, each tier)', () => {
  expect(expectedInt.length).toBeGreaterThan(1);
  expect(expectedUnit.length).toBeGreaterThan(1);
});

test('plan, real groups: a changed lib file of a package runs EVERY int group of that package (cause 1: the lib file skipped them)', () => {
  const p = plan(['packages/core/ferrets/daemon/lib/session.ts'], [], ferretsFinder, realGroups as never);
  expect(groupsOf(p, 'int')).toEqual(expectedInt);
  expect(groupsOf(p, 'unit')).toEqual(expect.arrayContaining(expectedUnit));
  const why = 'changed packages/core/ferrets/daemon/lib/session.ts';
  for (const group of expectedInt) expect(p.testGroups.get('int')?.get(group)).toEqual([why]);
});

test('plan, real groups: any other changed or deleted file of a package runs EVERY group of it, both tiers (cause 2: one probe path found ONE group)', () => {
  for (const file of [
    'packages/core/ferrets/contract/types.ts',
    'packages/core/ferrets/daemon/adapters/a.ts',
    'packages/core/ferrets/tests/integration/daemon/fixture.jsonl',
    'packages/core/ferrets/config.yaml',
  ]) {
    const changed = plan([file], [], ferretsFinder, realGroups as never);
    expect({ file, int: groupsOf(changed, 'int'), unit: groupsOf(changed, 'unit') }).toEqual({
      file,
      int: expectedInt,
      unit: expect.arrayContaining(expectedUnit),
    });
  }
  const deleted = plan([], ['packages/core/ferrets/daemon/gone.ts'], ferretsFinder, realGroups as never);
  expect(groupsOf(deleted, 'int')).toEqual(expectedInt);
  expect(deleted.testGroups.get('unit')?.get(expectedUnit[0] as string)).toEqual([
    'deleted packages/core/ferrets/daemon/gone.ts',
  ]);
});

test('plan, real groups: a document, a test file of another package and a package with no test add no package group', () => {
  expect(groupsOf(plan(['packages/core/ferrets/README.md'], [], ferretsFinder, realGroups as never), 'int')).toEqual(
    [],
  );
  const other = plan(['packages/core/mailbox/daemon/a.ts'], [], ferretsFinder, realGroups as never);
  expect(groupsOf(other, 'int')).toEqual([]);
  expect(groupsOf(other, 'unit')).toEqual([]);
});

test('plan, real groups: --plan names the package groups and why', () => {
  const p = plan(
    ['packages/core/ferrets/daemon/lib/a.ts', 'packages/core/ferrets/contract/b.ts'],
    [],
    ferretsFinder,
    realGroups as never,
  );
  const line = render(p)
    .split('\n')
    .find(l => l.startsWith('package groups: packages/core/ferrets:'));
  expect(line).toContain(`int ${expectedInt.join(', ')}`);
  expect(line).toContain('because 2 file(s) of it changed or were deleted');
});

test('plan: the package groups are asked once per package, not once per file', () => {
  let asked = 0;
  const counting: Finder = {
    ...ferretsFinder,
    inPackage: (root, tier) => (asked++, ferretsFinder.inPackage(root, tier)),
  };
  plan(
    Array.from({ length: 50 }, (_, i) => `packages/core/ferrets/daemon/file${String(i)}.ts`),
    [],
    counting,
    realGroups as never,
  );
  expect(asked).toBeLessThanOrEqual(2 + 2 * 2);
});

test('plan: the repository-wide unit tests are in every plan, a docs-only diff included, and --plan says how many', () => {
  const docs = plan(['docs/x.md'], [], finder([]), groups, [
    'packages/core/asks/tests/unit/ask-reference-sigil.test.ts',
  ]);
  expect(docs.repoWide).toEqual(['packages/core/asks/tests/unit/ask-reference-sigil.test.ts']);
  expect(render(docs)).toContain(
    'repository-wide unit tests (every diff runs them): 1 file(s) of config/repo-wide-unit-tests.txt',
  );
  expect(plan(['docs/x.md'], [], finder([]), groups).repoWide).toEqual([]);
  expect(render(plan(['docs/x.md'], [], finder([]), groups))).not.toContain('repository-wide');
});

test('plan: the list file is judged by its own test, so a change to it is not "not judged"', () => {
  const p = plan(['config/repo-wide-unit-tests.txt'], [], finder([]), groups);
  expect(p.unjudged).toEqual([]);
});

test('plan: the test that keeps the repository-wide list true runs on every diff beside the list (a new, unlisted sweep is red in the preflight)', () => {
  const withList = plan(['docs/x.md'], [], finder([]), groups, ['packages/core/asks/tests/unit/a.test.ts']);
  expect(withList.scriptTests).toEqual(['scripts/ci/repo-wide-unit.test.ts']);
  expect(plan(['docs/x.md'], [], finder([]), groups).scriptTests).toEqual([]);
});
