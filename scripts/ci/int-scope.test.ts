import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Fixture, fixture } from '../gen/tests/fixture.ts';
import {
  type Decision,
  decide,
  describe as describeScope,
  filterFiles,
  gate,
  type IntWeights,
  intShape,
  type PackageNode,
  SCOPED_BASE_REF,
  SINGLE_JOB_MAX_SECONDS,
  type ScopeInput,
  selectScope,
} from './scope.ts';

// THE INTEGRATION SCOPE (docs/standards/ci-cd, "Integration scope"): the unit tier's decision applied to the integration tier of
// a pull request that carries `full-ci`. Pure pieces first, then the shell scripts over a real git repository.
const REAL_SCRIPTS = join(import.meta.dir, '..');
const WEIGHTS = JSON.parse(readFileSync(join(import.meta.dir, 'int-weights.json'), 'utf8')) as IntWeights;

const plugin = (id: string): PackageNode => ({ name: `@ferretry/plugin-${id}`, rel: `packages/plugins/${id}` });
const PLUGINS = ['a', 'b', 'c', 'd', 'conversation'].map(plugin);
const PLATFORM: PackageNode[] = [
  { name: '@ferretry/kernel', rel: 'packages/core/kernel' },
  { name: '@ferretry/app', rel: 'packages/app' },
];
const DEPENDS = new Map(
  [...PLUGINS, ...PLATFORM].map(
    pkg => [pkg.name, new Set(pkg.name === '@ferretry/plugin-b' ? ['@ferretry/plugin-a'] : [])] as const,
  ),
);
const input = (changed: string[] | undefined, over: Partial<ScopeInput> = {}): ScopeInput => ({
  event: 'pull_request',
  baseRef: SCOPED_BASE_REF,
  labels: ['full-ci'],
  changed,
  packages: [...PLATFORM, ...PLUGINS],
  dependsOn: DEPENDS,
  ...over,
});
const scoped = (decision: Decision) => {
  if (decision.mode !== 'scoped') throw new Error(`expected SCOPED, got FULL (${decision.reason})`);
  return decision;
};
const reason = (decision: Decision): string => {
  if (decision.mode !== 'full') throw new Error('expected FULL, got SCOPED');
  return decision.reason;
};

test('the full-ci label turns the integration tier on, so it is no reason for FULL there; the unit tier still is', () => {
  const change = ['packages/plugins/d/daemon/adapters/x.ts'];
  expect(scoped(selectScope(input(change), 'int')).selected.map(pkg => pkg.rel)).toEqual(['packages/plugins/d']);
  expect(reason(selectScope(input(change), 'unit'))).toContain('full-ci');
  expect(reason(selectScope(input(change)))).toContain('full-ci');
  expect(gate(input(change), 'int')).toBeUndefined();
});

test('every other rule of the unit scope holds for the integration tier: event, base, diff, allowlist, hubs', () => {
  const change = ['packages/plugins/d/daemon/adapters/x.ts'];
  expect(reason(selectScope(input(change, { event: 'push' }), 'int'))).toContain('"push"');
  expect(reason(selectScope(input(change, { event: undefined }), 'int'))).toContain('not a CI event');
  expect(reason(selectScope(input(change, { baseRef: 'main' }), 'int'))).toContain('only rebuild/5.0-after is scoped');
  expect(reason(selectScope(input(undefined, { changedError: 'no merge-base' }), 'int'))).toContain('no merge-base');
  expect(reason(selectScope(input([]), 'int'))).toContain('empty');
  expect(reason(selectScope(input(['packages/core/kernel/x.ts']), 'int'))).toContain('outside the plugin packages');
  expect(reason(selectScope(input(['docs/a.md', 'packages/plugins/d/x.ts']), 'int'))).toContain('docs/a.md');
  expect(reason(selectScope(input(['packages/plugins/d/manifest.ts']), 'int'))).toContain('manifest');
  expect(reason(selectScope(input(['packages/plugins/d/package.json']), 'int'))).toContain('dependency declaration');
  const hub = new Map(DEPENDS);
  hub.set('@ferretry/app', new Set(['@ferretry/plugin-d']));
  expect(reason(selectScope(input(['packages/plugins/d/x.ts'], { dependsOn: hub }), 'int'))).toContain(
    'platform package',
  );
  // A plugin and its dependent are both selected; the rest are skipped.
  const decision = scoped(selectScope(input(['packages/plugins/a/daemon/adapters/x.ts']), 'int'));
  expect(decision.selected.map(pkg => pkg.rel)).toEqual(['packages/plugins/a', 'packages/plugins/b']);
});

test('the integration lines say SCOPED or FULL with the integration wording, never the unit sentence or the complete one', () => {
  const decision = selectScope(input(['packages/plugins/d/daemon/adapters/x.ts']), 'int');
  const lines = describeScope(decision, 5, 'int');
  expect(lines[0]).toBe(
    'Integration scope: SCOPED - 1 of 5 plugins run, 4 skipped; the platform integration tests (core, app, cli, std) always run in full.',
  );
  expect(lines[1]).toContain('NOT the full integration set');
  expect(lines[1]).toContain('NOT the complete integration production ledger');
  expect(lines.join('\n')).not.toContain('CI scope:');
  expect(lines).toContain('  run  packages/plugins/d (changed)');
  expect(lines).toContain('  skip packages/plugins/a');
  const full = describeScope(selectScope(input(['docs/a.md']), 'int'), 5, 'int');
  expect(full).toEqual([
    'Integration scope: FULL - docs/a.md is outside the plugin packages (only packages/plugins/<one>/... may be scoped). Every integration test runs.',
  ]);
});

test('the kept source-tree readers are listed under the tier they belong to, and only that tier', () => {
  const decision = selectScope(
    input(['packages/plugins/d/x.ts'], {
      readers: new Map([
        ['packages/plugins/a/tests/unit/u.test.ts', 'reads the source tree: u'],
        ['packages/plugins/a/tests/integration/i.test.ts', 'reads the source tree: i'],
      ]),
    }),
    'int',
  );
  const integration = describeScope(decision, 5, 'int').join('\n');
  const unit = describeScope(decision, 5, 'unit').join('\n');
  expect(integration).toContain('keep packages/plugins/a/tests/integration/i.test.ts');
  expect(integration).not.toContain('tests/unit/u.test.ts');
  expect(unit).toContain('keep packages/plugins/a/tests/unit/u.test.ts');
  expect(unit).not.toContain('tests/integration/i.test.ts');
  // And both stay in the decision the filter reads, so a kept reader of either tier is never dropped.
  expect(
    filterFiles(decision, [
      './packages/plugins/a/tests/integration/i.test.ts',
      './packages/plugins/a/tests/integration/j.test.ts',
    ]),
  ).toEqual(['./packages/plugins/a/tests/integration/i.test.ts']);
});

test('the shape: a small scoped set is ONE job, a big one and every FULL run keep the full set two jobs', () => {
  const small = intShape(selectScope(input(['packages/plugins/d/x.ts']), 'int'), WEIGHTS);
  expect(small.parts).toEqual(['all']);
  // An unlisted plugin counts at the largest small one, so it is never under-counted: platform + 151 s.
  expect(small.estimateSeconds).toBe(WEIGHTS.platformSeconds + WEIGHTS.unlistedPluginSeconds);
  expect(small.reason).toContain('one job runs every group');
  const heavy = intShape(selectScope(input(['packages/plugins/conversation/x.ts', 'packages/plugins/a/x.ts']), 'int'), {
    ...WEIGHTS,
    plugins: { ...WEIGHTS.plugins, conversation: SINGLE_JOB_MAX_SECONDS, a: 1 },
  });
  expect(heavy.parts).toEqual(['a', 'b']);
  expect(heavy.reason).toContain('the two jobs of the full set');
  // The boundary is inclusive: exactly the limit is one job, one second over is two.
  const at = (seconds: number) =>
    intShape(selectScope(input(['packages/plugins/c/x.ts']), 'int'), {
      ...WEIGHTS,
      platformSeconds: 0,
      plugins: { c: seconds },
    }).parts;
  expect(at(SINGLE_JOB_MAX_SECONDS)).toEqual(['all']);
  expect(at(SINGLE_JOB_MAX_SECONDS + 1)).toEqual(['a', 'b']);
  const fullShape = intShape(selectScope(input(['docs/a.md']), 'int'), WEIGHTS);
  expect(fullShape.parts).toEqual(['a', 'b']);
  expect(fullShape.estimateSeconds).toBeUndefined();
});

test('the measured table is the one the docs quote: platform + every plugin = the whole set, and a one-plugin change is about half', () => {
  const plugins = Object.values(WEIGHTS.plugins).reduce((sum, seconds) => sum + seconds, 0);
  // The sums are of rounded per-package seconds, so they may differ from the run's total by a few seconds only.
  expect(Math.abs(WEIGHTS.platformSeconds + plugins - WEIGHTS.totalSeconds)).toBeLessThan(10);
  expect(WEIGHTS.platformSeconds / WEIGHTS.totalSeconds).toBeGreaterThan(0.49);
  expect(WEIGHTS.platformSeconds / WEIGHTS.totalSeconds).toBeLessThan(0.5);
});

// ─── the scripts, over a real git repository ──────────────────────────────────────────────────────────────────────

const fixtures: Fixture[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) f.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const git = (cwd: string, ...args: string[]): string => {
  const run = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.trim();
};
const TEST = "import { test } from 'bun:test';\ntest('x', () => {});\n";
const READER =
  "import { readFileSync } from 'node:fs';\nimport { join } from 'node:path';\nreadFileSync(join(import.meta.dir, '../../../a/daemon/lib/x.ts'), 'utf8');\n";
const both = (extra: Record<string, string> = {}) => ({
  files: { 'tests/unit/x.test.ts': TEST, 'tests/integration/i.test.ts': TEST, ...extra },
});

/** Plugins a, b (imports a), c, d, a reader plugin r and a core package; three int groups, `three` holding only c's. */
const workspace = (): { fx: Fixture; base: string } => {
  const fx = fixture([
    { id: 'a', ...both({ 'daemon/lib/x.ts': 'export const x = 1;\n' }) },
    { id: 'b', ...both({ 'daemon/lib/uses-a.ts': "import '@ferretry/plugin-a/contract';\n" }) },
    { id: 'c', ...both() },
    { id: 'd', ...both() },
    { id: 'r', ...both({ 'tests/integration/reads.test.ts': READER }) },
    { id: 'kern', core: true, ...both() },
  ]);
  fixtures.push(fx);
  fx.write(
    'config/test-groups.json',
    JSON.stringify({
      unit: [{ name: 'all', prefixes: ['packages/'] }],
      int: [
        { name: 'one', job: 'a', prefixes: ['packages/plugins/a/', 'packages/plugins/b/', 'packages/core/'] },
        { name: 'two', job: 'a', prefixes: ['packages/plugins/d/', 'packages/plugins/r/'] },
        { name: 'three', job: 'b', prefixes: ['packages/plugins/c/'] },
      ],
    }),
  );
  fx.write('docs/note.md', 'x\n');
  git(fx.root, 'init', '--quiet', '--initial-branch=main');
  symlinkSync(REAL_SCRIPTS, join(fx.root, 'scripts'));
  appendFileSync(join(fx.root, '.git/info/exclude'), 'scripts\ncoverage\n');
  git(fx.root, 'add', '--all');
  git(fx.root, 'commit', '--quiet', '-m', 'base');
  return { fx, base: git(fx.root, 'rev-parse', 'HEAD') };
};
const change = (fx: Fixture, path: string): string => {
  git(fx.root, 'checkout', '--quiet', '-b', `feature-${path.replace(/\W/g, '-')}`);
  mkdirSync(dirname(join(fx.root, path)), { recursive: true });
  writeFileSync(join(fx.root, path), `export const changed = '${path}';\n`);
  git(fx.root, 'add', '--all');
  git(fx.root, 'commit', '--quiet', '-m', 'change');
  return git(fx.root, 'rev-parse', 'HEAD');
};
/** This test runs inside a CI job whose environment may carry a real decision: drop it. */
const cleanEnvironment = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !/^(FY_SCOPE_|FY_CI_|FY_INT_|CI$|GITHUB_(STEP_SUMMARY|ENV|OUTPUT)$)/.test(entry[0]),
    ),
  );
const pr = (base: string, head: string, over: Record<string, string> = {}): Record<string, string> => ({
  FY_SCOPE_EVENT: 'pull_request',
  FY_SCOPE_BASE_REF: SCOPED_BASE_REF,
  FY_SCOPE_BASE_SHA: base,
  FY_SCOPE_HEAD_SHA: head,
  FY_SCOPE_LABELS: '["full-ci"]',
  ...over,
});
/** int-scope.sh: the decision file, the job outputs and the summary. */
const intScope = (fx: Fixture, env: Record<string, string>) => {
  const output = join(fx.root, 'github-output');
  const summary = join(fx.root, 'github-summary');
  writeFileSync(output, '');
  writeFileSync(summary, '');
  const run = spawnSync('bash', ['./scripts/ci/int-scope.sh'], {
    cwd: fx.root,
    encoding: 'utf8',
    env: { ...cleanEnvironment(), FY_CI_SETUP_DONE: '1', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...env },
  });
  const outputs = Object.fromEntries(
    readFileSync(output, 'utf8')
      .split('\n')
      .filter(line => line.includes('='))
      .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
  return {
    status: run.status,
    text: `${run.stdout}${run.stderr}`,
    summary: readFileSync(summary, 'utf8'),
    outputs,
    file: join(fx.root, 'coverage/ci/scope-int.json'),
  };
};

test('int-scope.sh: a labelled pull request into rebuild/5.0-after is SCOPED to one plugin and runs it in ONE job', () => {
  const { fx, base } = workspace();
  const head = change(fx, 'packages/plugins/d/daemon/adapters/new.ts');
  const run = intScope(fx, pr(base, head));
  expect(run.status).toBe(0);
  expect(run.outputs).toEqual({ mode: 'scoped', parts: '["all"]' });
  expect(run.text).toContain('Integration scope: SCOPED - 1 of 5 plugins run, 4 skipped');
  expect(run.summary).toContain('Integration scope: SCOPED - 1 of 5 plugins run');
  expect(run.summary).toContain('Integration shape: ["all"]');
  const decision = JSON.parse(readFileSync(run.file, 'utf8')) as Extract<Decision, { mode: 'scoped' }>;
  expect(decision.mode).toBe('scoped');
  expect(decision.selected.map(pkg => pkg.rel)).toEqual(['packages/plugins/d']);
  // The unit tier's own decision (Quick) reads the same environment and stays FULL under the label.
  expect(run.text).not.toContain('CI scope:');
});

test('int-scope.sh: a plugin and what imports it are both run', () => {
  const { fx, base } = workspace();
  const head = change(fx, 'packages/plugins/a/daemon/lib/new.ts');
  const run = intScope(fx, pr(base, head));
  expect(run.outputs.mode).toBe('scoped');
  const decision = JSON.parse(readFileSync(run.file, 'utf8')) as Extract<Decision, { mode: 'scoped' }>;
  expect(decision.selected.map(pkg => pkg.rel)).toEqual(['packages/plugins/a', 'packages/plugins/b']);
});

test('int-scope.sh: a push, another base, a file outside the plugins or no merge-base is FULL and the full set two jobs', () => {
  const { fx, base } = workspace();
  const head = change(fx, 'packages/plugins/d/daemon/adapters/new.ts');
  const outside = (() => {
    const second = workspace();
    return { fx: second.fx, base: second.base, head: change(second.fx, 'docs/other.md') };
  })();
  for (const [name, target, env, why] of [
    ['a push', fx, pr(base, head, { FY_SCOPE_EVENT: 'push' }), 'the event is "push"'],
    ['another base', fx, pr(base, head, { FY_SCOPE_BASE_REF: 'main' }), 'only rebuild/5.0-after is scoped'],
    ['no merge-base', fx, pr('0'.repeat(40), head), 'the changed files could not be computed'],
    ['no sha', fx, pr('', ''), 'the changed files could not be computed'],
    ['outside the plugins', outside.fx, pr(outside.base, outside.head), 'docs/other.md is outside the plugin packages'],
  ] as const) {
    const run = intScope(target, env);
    expect(run.status, name).toBe(0);
    expect(run.outputs, name).toEqual({ mode: 'full', parts: '["a","b"]' });
    expect(run.text, name).toContain(`Integration scope: FULL - `);
    expect(run.text, name).toContain(why);
    expect(JSON.parse(readFileSync(run.file, 'utf8')).mode, name).toBe('full');
  }
});

test('int-scope.sh: a scope that crashes is FULL and writes a readable decision anyway', () => {
  const { fx, base } = workspace();
  const head = change(fx, 'packages/plugins/d/daemon/adapters/new.ts');
  // A labels value that is not JSON makes `decide` write FULL; a broken workspace makes the graph fail the same way.
  const run = intScope(fx, pr(base, head, { FY_SCOPE_LABELS: 'not json' }));
  expect(run.outputs).toEqual({ mode: 'full', parts: '["a","b"]' });
  expect(run.text).toContain('Integration scope: FULL');
  expect(JSON.parse(readFileSync(run.file, 'utf8')).mode).toBe('full');
});

test('an integration test that reads the source tree is kept inside a skipped plugin; a unit one is not listed for int', async () => {
  const { fx, base } = workspace();
  const head = change(fx, 'packages/plugins/d/daemon/adapters/new.ts');
  const decision = scoped(
    await decide(
      fx.root,
      { ...pr(base, head), FY_SCOPE_TIER: 'int', GITHUB_STEP_SUMMARY: join(fx.root, 'summary.md') },
      join(fx.root, 'scope.json'),
    ),
  );
  expect(decision.alwaysRun.map(test => test.file)).toEqual(['packages/plugins/r/tests/integration/reads.test.ts']);
  expect(readFileSync(join(fx.root, 'summary.md'), 'utf8')).toContain('### Integration scope');
});

/** group-files.sh for one int group, with an optional scope decision. */
const groupFiles = (fx: Fixture, group: string, scopeFile: string | undefined) => {
  const env = { ...cleanEnvironment(), GITHUB_STEP_SUMMARY: join(fx.root, 'group-summary') };
  const run = spawnSync('bash', ['./scripts/ci/group-files.sh', 'int', group], {
    cwd: fx.root,
    encoding: 'utf8',
    env: scopeFile === undefined ? env : { ...env, FY_CI_SCOPE_FILE: scopeFile },
  });
  return { status: run.status, files: run.stdout.split('\n').filter(Boolean), text: run.stderr };
};

test('group-files.sh narrows the INTEGRATION groups to the selected plugins, the platform and the kept readers', () => {
  const { fx, base } = workspace();
  const head = change(fx, 'packages/plugins/d/daemon/adapters/new.ts');
  const run = intScope(fx, pr(base, head));
  expect(run.outputs.mode).toBe('scoped');
  // The FULL set of group `two`: d's file, r's two files.
  expect(groupFiles(fx, 'two', undefined).files).toEqual([
    './packages/plugins/d/tests/integration/i.test.ts',
    './packages/plugins/r/tests/integration/i.test.ts',
    './packages/plugins/r/tests/integration/reads.test.ts',
  ]);
  // SCOPED to d: d's, and r's reader (it reads by path, so it always runs) - not r's ordinary file.
  const two = groupFiles(fx, 'two', run.file);
  expect(two.files).toEqual([
    './packages/plugins/d/tests/integration/i.test.ts',
    './packages/plugins/r/tests/integration/reads.test.ts',
  ]);
  expect(two.text).toContain(
    'SCOPED int run, group two: 2 of 3 int test files (1 belong to plugins the scope skipped)',
  );
  // Group `one` keeps the platform's integration test and drops a and b.
  expect(groupFiles(fx, 'one', run.file).files).toEqual(['./packages/core/kern/tests/integration/i.test.ts']);
  // Group `three` holds only c's: nothing is left, which is the scope's decision and no failure.
  const three = groupFiles(fx, 'three', run.file);
  expect(three.status).toBe(0);
  expect(three.files).toEqual([]);
  expect(three.text).toContain('SCOPED: int group three has no test file left');
});

test('a group that held no file BEFORE the scope still fails, scoped or not; a FULL decision file narrows nothing', () => {
  const { fx, base } = workspace();
  fx.write(
    'config/test-groups.json',
    JSON.stringify({ unit: [], int: [{ name: 'empty', job: 'a', prefixes: ['packages/nowhere/'] }] }),
  );
  const head = change(fx, 'packages/plugins/d/daemon/adapters/new.ts');
  const run = intScope(fx, pr(base, head));
  expect(groupFiles(fx, 'empty', run.file).status).toBe(1);
  expect(groupFiles(fx, 'empty', undefined).status).toBe(1);
});

// coverage-ledger.sh int over a tiny tree: a platform package (kern), a selected plugin (x) and a skipped plugin (y).
const SOURCE = 'export const value = 1;\n';
const record = (root: string, rel: string, found: number, hit: number): string =>
  `SF:${join(root, rel)}\nLF:${found}\nLH:${hit}\nend_of_record\n`;
const KERN = 'packages/core/kern/adapters/a.ts';
const X = 'packages/plugins/x/daemon/adapters/b.ts';
const Y = 'packages/plugins/y/daemon/adapters/c.ts';
const PLAT = 'packages/app/src/ui/adapters/p.ts';
const ledger = (lcov: (root: string) => string, scope: unknown, tests: Record<string, string>, mode = 'int') => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-int-scope-'));
  dirs.push(root);
  const report = lcov(root);
  for (const [rel, text] of Object.entries({
    [KERN]: SOURCE,
    [X]: SOURCE,
    [Y]: SOURCE,
    ...(report.includes(PLAT) ? { [PLAT]: SOURCE } : {}),
    ...tests,
  })) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  spawnSync('git', ['init', '--quiet'], { cwd: root });
  symlinkSync(REAL_SCRIPTS, join(root, 'scripts'));
  mkdirSync(join(root, `coverage/${mode}`), { recursive: true });
  writeFileSync(join(root, `coverage/${mode}/lcov.info`), report);
  const scopeFile = join(root, 'scope.json');
  writeFileSync(scopeFile, JSON.stringify(scope));
  return (file: string | undefined) => {
    const env = { ...cleanEnvironment(), GITHUB_STEP_SUMMARY: '/dev/null' } as Record<string, string>;
    if (file !== undefined) env.FY_CI_SCOPE_FILE = file;
    const run = spawnSync('bash', ['./scripts/ci/coverage-ledger.sh', mode, `coverage/${mode}/lcov.info`], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    return { status: run.status, text: `${run.stdout}${run.stderr}`, scopeFile };
  };
};
const SCOPED = {
  mode: 'scoped',
  skipped: [{ name: '@ferretry/plugin-y', rel: 'packages/plugins/y' }],
  alwaysRun: [] as { file: string; why: string }[],
};
const partlyY = (root: string): string => record(root, KERN, 4, 4) + record(root, X, 3, 3) + record(root, Y, 5, 2);
const KERN_INT = { 'packages/core/kern/tests/integration/a.test.ts': "import '../../adapters/a';\n" };

/** The ledger run WITH the decision file the helper wrote. */
function ledgerWithScope(lcov: (root: string) => string, scope: unknown, tests: Record<string, string>) {
  const run = ledger(lcov, scope, tests);
  const root = dirs[dirs.length - 1] as string;
  return run(join(root, 'scope.json'));
}

test('a SCOPED integration ledger leaves the skipped plugin out and never says the complete-ledger sentence', () => {
  const withScope = ledgerWithScope(partlyY, SCOPED, KERN_INT);
  expect(withScope.status).toBe(0);
  expect(withScope.text).toContain('SCOPED coverage ledger');
  expect(withScope.text).toContain('NOT the complete int production ledger');
  expect(withScope.text).not.toContain('matches the complete');
  // The same ledger without the decision is red: the skipped plugin is judged like any other.
  const without = ledger(partlyY, SCOPED, KERN_INT)(undefined);
  expect(without.status).toBe(1);
  expect(without.text).toContain('coverage is not 100%');
});

test('a scope file that is not a SCOPED decision is refused, so a FULL run cannot be judged as a scoped one', () => {
  const run = ledgerWithScope(partlyY, { mode: 'full', reason: 'x' }, KERN_INT);
  expect(run.status).toBe(1);
  expect(run.text).toContain('is not a SCOPED decision');
});

test('a SCOPED integration ledger still judges the platform and the selected plugins', () => {
  expect(
    ledgerWithScope(root => record(root, KERN, 4, 4) + record(root, X, 3, 2) + record(root, Y, 5, 5), SCOPED, KERN_INT)
      .status,
  ).toBe(1);
  expect(
    ledgerWithScope(root => record(root, KERN, 4, 3) + record(root, X, 3, 3) + record(root, Y, 5, 5), SCOPED, KERN_INT)
      .status,
  ).toBe(1);
});

const partlyPlat = (root: string): string =>
  record(root, KERN, 4, 4) + record(root, X, 3, 3) + record(root, Y, 5, 5) + record(root, PLAT, 14, 2);
const SKIPPED_ONLY = {
  ...KERN_INT,
  'packages/plugins/y/tests/integration/c.test.ts': "import '../../../../app/src/ui/adapters/p';\n",
};

test('a SCOPED integration ledger does not judge a platform adapter only a skipped plugin integration test imports', () => {
  const run = ledgerWithScope(partlyPlat, SCOPED, SKIPPED_ONLY);
  expect(run.text).not.toContain('reaches 100%');
  expect(run.status).toBe(0);
  expect(run.text).toContain('1 platform files');
});

test('...but a platform UNIT test importing it does not count: the integration tier judges it against integration tests', () => {
  const unitOnly = { ...SKIPPED_ONLY, 'packages/app/tests/unit/p.test.ts': "import '../../src/ui/adapters/p';\n" };
  expect(ledgerWithScope(partlyPlat, SCOPED, unitOnly).status).toBe(0);
  const integration = {
    ...SKIPPED_ONLY,
    'packages/app/tests/integration/p.test.ts': "import '../../src/ui/adapters/p';\n",
  };
  expect(ledgerWithScope(partlyPlat, SCOPED, integration).status).toBe(1);
});

test('a kept reader of the integration tier counts as an integration test that ran, the unit tier ones do not', () => {
  const keptInt = { ...SCOPED, alwaysRun: [{ file: 'packages/plugins/y/tests/integration/c.test.ts', why: 'reads' }] };
  expect(ledgerWithScope(partlyPlat, keptInt, SKIPPED_ONLY).status).toBe(1);
  const keptUnit = { ...SCOPED, alwaysRun: [{ file: 'packages/plugins/y/tests/unit/c.test.ts', why: 'reads' }] };
  expect(ledgerWithScope(partlyPlat, keptUnit, SKIPPED_ONLY).status).toBe(0);
});

test('the FULL integration run judges everything: red on the skipped plugin, no exemption', () => {
  const run = ledger(partlyPlat, SCOPED, SKIPPED_ONLY);
  const full = run(undefined);
  expect(full.status).toBe(1);
  expect(full.text).toContain('coverage is not 100%');
});

test('the unit ledger is unchanged by an integration reader in the decision', () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-unit-int-reader-'));
  dirs.push(root);
  const unitLib = 'packages/app/src/ui/lib/p.ts';
  const kernLib = 'packages/core/kern/lib/a.ts';
  for (const [rel, text] of Object.entries({
    [unitLib]: SOURCE,
    [kernLib]: SOURCE,
    'packages/plugins/y/tests/integration/c.test.ts': "import '../../../../app/src/ui/lib/p';\n",
    'packages/core/kern/tests/unit/a.test.ts': "import '../../lib/a';\n",
  })) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  spawnSync('git', ['init', '--quiet'], { cwd: root });
  symlinkSync(REAL_SCRIPTS, join(root, 'scripts'));
  mkdirSync(join(root, 'coverage/unit'), { recursive: true });
  writeFileSync(join(root, 'coverage/unit/lcov.info'), record(root, kernLib, 4, 4) + record(root, unitLib, 14, 2));
  writeFileSync(
    join(root, 'scope.json'),
    JSON.stringify({
      ...SCOPED,
      alwaysRun: [{ file: 'packages/plugins/y/tests/integration/c.test.ts', why: 'reads' }],
    }),
  );
  const run = spawnSync('bash', ['./scripts/ci/coverage-ledger.sh', 'unit', 'coverage/unit/lcov.info'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...cleanEnvironment(), FY_CI_SCOPE_FILE: join(root, 'scope.json'), GITHUB_STEP_SUMMARY: '/dev/null' },
  });
  // The integration file names p, but it never ran in the unit tier: the platform file stays exempt there.
  expect(run.status).toBe(0);
  expect(existsSync(join(root, 'coverage/unit/lcov.info'))).toBe(true);
});

// integration.sh ledger (the judge): the decision is printed first, and a SCOPED one is judged by existence only and says SCOPED.
// The two validators read the whole repository (seconds each); a `bun` shim records what the judge ASKED of them instead.
const judge = (fx: Fixture, env: Record<string, string>) => {
  const shim = join(fx.root, 'shim');
  mkdirSync(shim, { recursive: true });
  writeFileSync(
    join(shim, 'bun'),
    `#!/usr/bin/env bash\ncase "$1" in scripts/validate/*) echo "validator: $*"; exit 0 ;; esac\nexec "${process.execPath}" "$@"\n`,
    { mode: 0o755 },
  );
  for (const group of ['one', 'two', 'three']) {
    mkdirSync(join(fx.root, `coverage/int/groups/${group}`), { recursive: true });
    writeFileSync(join(fx.root, `coverage/int/groups/${group}/lcov.info`), '');
  }
  const summary = join(fx.root, 'judge-summary');
  writeFileSync(summary, '');
  const run = spawnSync('bash', ['./scripts/ci/integration.sh', 'ledger'], {
    cwd: fx.root,
    encoding: 'utf8',
    env: {
      ...cleanEnvironment(),
      PATH: `${shim}:${process.env.PATH}`,
      FY_CI_SETUP_DONE: '1',
      GITHUB_STEP_SUMMARY: summary,
      ...env,
    },
  });
  return { status: run.status, text: `${run.stdout}${run.stderr}`, summary: readFileSync(summary, 'utf8') };
};

test('integration.sh ledger: SCOPED prints the decision first, says SCOPED, and never claims the complete proof', () => {
  const { fx, base } = workspace();
  const head = change(fx, 'packages/plugins/d/daemon/adapters/new.ts');
  const scope = intScope(fx, pr(base, head));
  const run = judge(fx, { FY_INT_SCOPE_FILE: scope.file });
  const decision = run.text.indexOf('Integration scope: SCOPED - 1 of 5 plugins run');
  expect(decision).toBeGreaterThanOrEqual(0);
  expect(decision).toBeLessThan(run.text.indexOf('guarantees: SCOPED integration run'));
  expect(run.text).toContain('rows are proved by test EXISTENCE only (--existence-only)');
  expect(run.text).toContain('the complete proof is int-after on the base');
  expect(run.text).not.toContain('Coverage artifact matches the complete');
  expect(run.summary).toContain('Integration scope: SCOPED');
  // What the validators were asked: existence only, no JUnit results (the skipped plugins' tests did not run).
  expect(run.text).toContain('validator: scripts/validate/guarantees.ts --strict --tier int --existence-only');
  expect(run.text).toContain('validator: scripts/validate/parity-ticks.ts --tier int\n');
  expect(run.text).not.toContain('--results');
});

test('integration.sh ledger: FULL, or no decision at all, judges the complete set and says FULL', () => {
  const { fx, base } = workspace();
  const head = change(fx, 'docs/other.md');
  const scope = intScope(fx, pr(base, head));
  const full = judge(fx, { FY_INT_SCOPE_FILE: scope.file });
  expect(full.text).toContain('Integration scope: FULL - docs/other.md is outside the plugin packages');
  expect(full.text).not.toContain('guarantees: SCOPED');
  expect(full.text).toContain('validator: scripts/validate/guarantees.ts --strict --tier int --results coverage/int');
  expect(full.text).toContain('validator: scripts/validate/parity-ticks.ts --tier int --results coverage/int');
  expect(full.text).not.toContain('--existence-only');
  const none = judge(fx, {});
  expect(none.text).toContain('Integration scope: FULL - no scope decision was given');
  expect(none.text).not.toContain('guarantees: SCOPED');
});

test('integration.sh: a decision that is named but unreadable is a failure, never a quiet FULL', () => {
  const { fx } = workspace();
  const missing = judge(fx, { FY_INT_SCOPE_FILE: join(fx.root, 'nowhere.json') });
  expect(missing.status).toBe(1);
  expect(missing.text).toContain('is not a readable scope decision');
  writeFileSync(join(fx.root, 'bad.json'), '{"mode":"maybe"}');
  const bad = judge(fx, { FY_INT_SCOPE_FILE: join(fx.root, 'bad.json') });
  expect(bad.status).toBe(1);
  expect(bad.text).toContain('is not a readable scope decision');
});
