import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Fixture, fixture } from '../gen/tests/fixture.ts';
import {
  describePerf,
  isInert,
  type PerfFile,
  type PerfInput,
  perfFilesOf,
  readPerfFiles,
  selectPerf,
  withoutPlatformEdges,
  writeOutputs,
} from './perf-scope.ts';
import { type PackageNode, SCOPED_BASE_REF } from './scope.ts';

const REPO = join(import.meta.dir, '..', '..');
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});

// ─── the decision: plugins a..d beside the platform packages, one perf file each ────────────────────────────────────
const plugin = (id: string): PackageNode => ({ name: `@ferretry/plugin-${id}`, rel: `packages/plugins/${id}` });
const PLUGINS = ['a', 'b', 'c', 'd', 'e'].map(plugin);
const PLATFORM: PackageNode[] = [
  { name: '@ferretry/kernel', rel: 'packages/core/kernel' },
  { name: '@ferretry/app', rel: 'packages/app' },
  { name: '@ferretry/std', rel: 'packages/std' },
  { name: 'fy', rel: 'packages/cli' },
];
const name = (id: string) => `@ferretry/plugin-${id}`;
const DEPENDS = new Map<string, Set<string>>(
  [...PLUGINS, ...PLATFORM].map(pkg => [pkg.name, new Set<string>()] as const),
);
DEPENDS.get(name('b'))?.add(name('a')); // b imports a
DEPENDS.get(name('c'))?.add(name('b'));
DEPENDS.get('@ferretry/kernel')?.add(name('e')); // the kernel itself imports plugin e: a hub for Quick, nothing for perf

const perfFile = (file: string, owner: string, visited: string[] = [], over: Partial<PerfFile> = {}): PerfFile => ({
  file,
  owner,
  declared: new Set(),
  visited: new Set([file, ...visited]),
  ...over,
});
const FILES: PerfFile[] = [
  perfFile('packages/plugins/a/tests/perf/a.test.ts', name('a'), ['packages/plugins/a/daemon/x.ts']),
  perfFile('packages/plugins/b/tests/perf/b.test.ts', name('b'), ['packages/plugins/b/daemon/x.ts']),
  perfFile('packages/plugins/c/tests/perf/c.test.ts', name('c')),
  perfFile('packages/plugins/d/tests/perf/d.test.ts', name('d')),
  perfFile('packages/core/kernel/tests/perf/k.test.ts', '@ferretry/kernel', [
    'packages/core/kernel/host/boot.ts',
    'packages/plugins/e/daemon/index.ts',
  ]),
  perfFile('packages/std/tests/perf/s.test.ts', '@ferretry/std', ['packages/std/src/words.ts']),
];

const input = (changed: string[] | undefined, over: Partial<PerfInput> = {}): PerfInput => ({
  event: 'pull_request',
  baseRef: SCOPED_BASE_REF,
  labels: [],
  changed,
  packages: [...PLATFORM, ...PLUGINS],
  dependsOn: DEPENDS,
  files: FILES,
  ...over,
});
const reason = (decision: ReturnType<typeof selectPerf>): string => {
  if (decision.mode !== 'full') throw new Error(`expected a whole-tier run, got ${decision.mode}`);
  return decision.reason;
};
const ranOf = (decision: ReturnType<typeof selectPerf>): string[] => {
  if (decision.mode !== 'scoped') throw new Error(`expected a scoped run, got ${decision.mode}`);
  return decision.run.map(item =>
    item.file.replace(/^packages\/(plugins\/|core\/)?/, '').replace(/\/tests\/perf.*/, ''),
  );
};

test('a change to a plugin runs the perf files of that plugin and of what depends on it, and no other', () => {
  expect(ranOf(selectPerf(input(['packages/plugins/a/daemon/x.ts'])))).toEqual(['a', 'b', 'c']);
  expect(ranOf(selectPerf(input(['packages/plugins/b/daemon/y.ts'])))).toEqual(['b', 'c']);
  expect(ranOf(selectPerf(input(['packages/plugins/d/daemon/y.ts'])))).toEqual(['d']);
});

test('a plugin file that a platform perf file imports runs that file, whichever package it is in', () => {
  const decision = selectPerf(input(['packages/plugins/e/daemon/index.ts']));
  expect(ranOf(decision)).toEqual(['kernel']);
  // Plugin e has no perf file of its own and nothing depends on it, but the kernel perf file imports it.
  if (decision.mode === 'scoped')
    expect(decision.run[0]?.why).toBe('it imports the changed packages/plugins/e/daemon/index.ts');
});

test('the hub rule of the Quick scope does not apply: the kernel depending on plugin e is not everything', () => {
  // Quick calls this FULL (a platform package depends on e). Perf reads what each file reaches instead.
  expect(selectPerf(input(['packages/plugins/e/app/x.ts'])).mode).toBe('none');
});

test('a platform file runs exactly the perf files that import it', () => {
  expect(ranOf(selectPerf(input(['packages/core/kernel/host/boot.ts'])))).toEqual(['kernel']);
  expect(ranOf(selectPerf(input(['packages/std/src/words.ts'])))).toEqual(['std']);
  // Imported by no perf file (a unit test, an unrelated module): nothing is reached.
  const none = selectPerf(input(['packages/std/tests/unit/words.test.ts', 'packages/app/src/other.tsx']));
  expect(none.mode).toBe('none');
  expect(none.mode === 'none' && none.skip).toHaveLength(FILES.length);
  expect(describePerf(none, FILES.length)[0]).toStartWith(
    'Perf skipped: the change (2 platform file(s)) reaches no perf test',
  );
});

test('a plugin test or a markdown file selects nothing by itself; a source file selects the plugin', () => {
  expect(selectPerf(input(['packages/plugins/a/tests/unit/x.test.ts'])).mode).toBe('none');
  expect(selectPerf(input(['packages/plugins/a/README.md', 'docs/x.md'])).mode).toBe('none');
  expect(ranOf(selectPerf(input(['packages/plugins/a/composition.tsv'])))).toEqual(['a', 'b', 'c']);
  // A test file that a perf file imports still counts.
  const imported = selectPerf(
    input(['packages/plugins/d/tests/support/world.ts'], {
      files: [
        perfFile('packages/plugins/d/tests/perf/d.test.ts', name('d'), ['packages/plugins/d/tests/support/world.ts']),
        ...FILES.slice(0, 2),
      ],
    }),
  );
  expect(ranOf(imported)).toEqual(['d']);
});

test('only inert files: nothing runs, not even the files that always run', () => {
  const always = FILES.map((file, index) => (index === 0 ? { ...file, always: 'reads the source tree' } : file));
  const decision = selectPerf(
    input(['docs/a.md', 'README.md', 'Casks/ferretry.rb', '.github/workflows/release.yaml', 'VERSION'], {
      files: always,
    }),
  );
  expect(decision.mode).toBe('none');
  // Any real change beside them brings the always-run files back.
  const plus = selectPerf(input(['docs/a.md', 'packages/plugins/d/daemon/y.ts'], { files: always }));
  expect(ranOf(plus)).toEqual(['a', 'd']);
  if (plus.mode === 'scoped') expect(plus.run[0]?.why).toBe('always runs: reads the source tree');
});

test('a perf file that always runs does so on every non-inert change', () => {
  const always = FILES.map((file, index) => (index === 3 ? { ...file, always: 'computed import' } : file));
  expect(ranOf(selectPerf(input(['packages/plugins/a/daemon/x.ts'], { files: always })))).toEqual(['a', 'b', 'c', 'd']);
  expect(ranOf(selectPerf(input(['packages/std/tests/unit/x.test.ts'], { files: always })))).toEqual(['d']);
});

test('a declared scope-dependency selects the file with its plugin', () => {
  const declared = FILES.map((file, index) => (index === 5 ? { ...file, declared: new Set([name('d')]) } : file));
  expect(ranOf(selectPerf(input(['packages/plugins/d/daemon/y.ts'], { files: declared })))).toEqual(['d', 'std']);
});

test.each([
  ['a push', { event: 'push' }, 'not a pull request'],
  ['a dispatch', { event: 'workflow_dispatch' }, 'not a pull request'],
  ['no event', { event: undefined }, 'not a CI event'],
  ['another base', { baseRef: 'main' }, 'only rebuild/5.0-after is scoped'],
  ['no base', { baseRef: undefined }, 'unknown'],
  ['the full-ci label', { labels: ['full-ci'] }, 'full-ci label'],
] as const)('%s runs the whole perf tier', (_, over, why) => {
  expect(reason(selectPerf(input(['docs/a.md'], over)))).toContain(why);
  expect(reason(selectPerf(input(['packages/plugins/d/daemon/y.ts'], over)))).toContain(why);
});

test('any doubt about the diff runs the whole perf tier', () => {
  expect(reason(selectPerf(input(undefined, { changedError: 'no merge-base' })))).toContain('no merge-base');
  expect(reason(selectPerf(input([])))).toContain('diff against the merge-base is empty');
  expect(reason(selectPerf(input(['packages/../x.ts'])))).toContain('not a plain repository path');
  expect(reason(selectPerf(input(['/etc/x'])))).toContain('not a plain repository path');
  expect(reason(selectPerf(input(['packages/plugins/d/daemon/y.ts'], { files: [] })))).toContain(
    'no perf test file was found',
  );
});

test.each([
  'scripts/ci/test.sh',
  'scripts/ci/perf-tier.sh',
  '.github/workflows/ci.yaml',
  '.github/actions/install-nix/action.yml',
  'bunfig.perf.toml',
  'bun.lock',
  'package.json',
  'flake.nix',
  'nix/bun.nix',
  'config/test-groups.json',
  'tsconfig.json',
  'Taskfile.yaml',
  'a-top-level-path-nobody-has-seen.txt',
  'docs-but-not/docs/x.md',
  'docs.md/x',
  'packages/std/package.json',
  'packages/core/kernel/package.json',
  'packages/app/ports-pending.json',
  'packages/plugins/d/package.json',
  'packages/plugins/d/manifest.ts',
  'packages/plugins/d/manifest/actions/10-x.ts',
  'packages/plugins/d/ports-pending.json',
  'packages/plugins/zzz/x.ts',
])('%s runs the whole perf tier, even beside an inert file', path => {
  expect(selectPerf(input([path, 'docs/a.md'])).mode).toBe('full');
});

test('a change that reaches every perf file is a whole-tier run', () => {
  const all = FILES.map(file => ({ ...file, always: 'doubt' }));
  expect(reason(selectPerf(input(['packages/std/src/x.ts'], { files: all })))).toContain('nothing could be skipped');
});

test('the inert allowlist is exactly the documented paths', () => {
  for (const path of [
    'docs/a/b.md',
    'README.md',
    'Changelog.md',
    'Changelog.old.md',
    'VERSION',
    'LICENSE',
    'Casks/f.rb',
    '.github/workflows/smoke-darwin.yaml',
  ])
    expect(isInert(path)).toBe(true);
  for (const path of [
    '.github/workflows/ci.yaml',
    '.github/workflows/ci.yml.bak',
    'scripts/a.md',
    'packages/std/README.md',
    'docs',
    'a/docs/x.md',
  ])
    expect(isInert(path)).toBe(false);
});

test('withoutPlatformEdges empties the platform packages and keeps the plugins', () => {
  const graph = withoutPlatformEdges([...PLATFORM, ...PLUGINS], DEPENDS);
  expect([...(graph.get('@ferretry/kernel') ?? [])]).toEqual([]);
  expect([...(graph.get(name('b')) ?? [])]).toEqual([name('a')]);
  expect(DEPENDS.get('@ferretry/kernel')?.size).toBe(1); // the input is untouched
});

test('the job outputs: run is false only when nothing is reached, and skip lists the files left out', () => {
  const out = mkdtempSync(join(tmpdir(), 'fy-perf-out-'));
  cleanup.push(() => rmSync(out, { recursive: true, force: true }));
  const read = (decision: Parameters<typeof writeOutputs>[0]): string => {
    const file = join(out, `o${Math.random()}`);
    writeOutputs(decision, file);
    return readFileSync(file, 'utf8');
  };
  expect(read({ mode: 'full', reason: 'x' })).toBe('run=true\nskip<<FY_PERF_SKIP_EOF\nFY_PERF_SKIP_EOF\n');
  expect(read({ mode: 'scoped', run: [{ file: 'a', why: 'w' }], skip: ['b', 'c'] })).toBe(
    'run=true\nskip<<FY_PERF_SKIP_EOF\nb\nc\nFY_PERF_SKIP_EOF\n',
  );
  expect(read({ mode: 'none', reason: 'r', skip: ['b'] })).toBe(
    'run=false\nskip<<FY_PERF_SKIP_EOF\nb\nFY_PERF_SKIP_EOF\n',
  );
  writeOutputs({ mode: 'full', reason: 'x' }, undefined);
  writeOutputs({ mode: 'full', reason: 'x' }, '');
});

// ─── the gate script: every run but a scopable pull request is a whole-tier run, with no Nix ────────────────────────
const gate = (env: Record<string, string>): { out: Record<string, string>; log: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-perf-gate-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'output');
  writeFileSync(output, '');
  const result = spawnSync('bash', [join(REPO, 'scripts/ci/perf-scope-gate.sh')], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: join(dir, 'summary'),
      FY_TRAIN_PERF_BLOCKING: 'true',
      ...env,
    },
  });
  expect(result.status).toBe(0);
  const out = Object.fromEntries(
    readFileSync(output, 'utf8')
      .split('\n')
      .filter(line => line.includes('='))
      .map(line => line.split('=') as [string, string]),
  );
  return { out, log: result.stdout };
};

test.each([
  ['a push to main', { FY_SCOPE_EVENT: 'push', FY_SCOPE_BASE_REF: '', FY_SCOPE_LABELS: 'null' }],
  ['a dispatch', { FY_SCOPE_EVENT: 'workflow_dispatch', FY_SCOPE_BASE_REF: '', FY_SCOPE_LABELS: '[]' }],
  ['a pull request into main', { FY_SCOPE_EVENT: 'pull_request', FY_SCOPE_BASE_REF: 'main', FY_SCOPE_LABELS: '[]' }],
  [
    'a labelled pull request',
    { FY_SCOPE_EVENT: 'pull_request', FY_SCOPE_BASE_REF: SCOPED_BASE_REF, FY_SCOPE_LABELS: '["x","full-ci"]' },
  ],
])('the gate answers a whole-tier run at once for %s', (_, env) => {
  const { out, log } = gate(env);
  expect(out).toEqual({ scopable: 'false', run: 'true' });
  expect(log).toContain('Perf scope: FULL');
});

test.each([['false'], [''], ['TRUE']])(
  'the gate skips the perf tier on a pull request while FY_TRAIN_PERF_BLOCKING is %j (report-only)',
  blocking => {
    for (const base of [SCOPED_BASE_REF, 'main'])
      for (const labels of ['[]', '["full-ci"]']) {
        const { out, log } = gate({
          FY_SCOPE_EVENT: 'pull_request',
          FY_SCOPE_BASE_REF: base,
          FY_SCOPE_LABELS: labels,
          FY_TRAIN_PERF_BLOCKING: blocking,
        });
        expect(out).toEqual({ scopable: 'false', run: 'false' });
        expect(log).toContain('Perf skipped: the perf tier is report-only');
      }
  },
);

test('the gate never skips a push to main for the report-only switch', () => {
  const { out } = gate({
    FY_SCOPE_EVENT: 'push',
    FY_SCOPE_BASE_REF: '',
    FY_SCOPE_LABELS: 'null',
    FY_TRAIN_PERF_BLOCKING: 'false',
  });
  expect(out).toEqual({ scopable: 'false', run: 'true' });
});

test('the gate hands a pull request into rebuild/5.0-after to the deciding steps, and fails open on a doubt', () => {
  for (const labels of ['[]', '["documentation"]', '', 'not json', 'null'])
    expect(
      gate({ FY_SCOPE_EVENT: 'pull_request', FY_SCOPE_BASE_REF: SCOPED_BASE_REF, FY_SCOPE_LABELS: labels }).out,
    ).toEqual({
      scopable: 'true',
    });
  // Nothing is said about `run` there: an unset output is a whole-tier run (the perf job's own condition).
});

// ─── test.sh perf: runs everything it enumerates except the files named to skip ─────────────────────────────────────
const perfRepo = (files: string[]): { root: string; ran: () => string[] } => {
  const root = mkdtempSync(join(tmpdir(), 'fy-perf-skip-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  spawnSync('git', ['init', '--quiet'], { cwd: root });
  for (const path of ['scripts/ci/setup.sh', 'scripts/validate/pinned-toolchain.sh', 'scripts/local/gen.sh']) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(join(root, path), 0o755);
  }
  for (const path of ['scripts/ci/test.sh', 'scripts/ci/perf-tier.sh', 'scripts/ci/perf-junit.ts']) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    cpSync(join(REPO, path), join(root, path));
  }
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), '');
  }
  const log = join(root, 'ran.log');
  writeFileSync(
    join(root, 'fake-runner.sh'),
    `#!/usr/bin/env bash\nout="$1"; shift; mkdir -p "$out"\n{ echo '<testsuites>'; for f in "$@"; do f="\${f#./}"; echo "$f" >>"${log}"; echo "<testcase name=\\"t\\" classname=\\"s\\" time=\\"0.1\\" file=\\"$f\\" line=\\"0\\" />"; done; echo '</testsuites>'; } >"$out/junit.xml"\n: >"$out/console.log"\n`,
  );
  chmodSync(join(root, 'fake-runner.sh'), 0o755);
  return {
    root,
    ran: () => (spawnSync('cat', [log], { encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean).sort(),
  };
};
const runPerf = (root: string, skip: string | undefined) => {
  const env: Record<string, string | undefined> = {
    ...process.env,
    GITHUB_STEP_SUMMARY: '/dev/null',
    FY_PERF_RUN_FILES: join(root, 'fake-runner.sh'),
    FY_PERF_OUT: join(root, 'out'),
    FY_PERF_SKIP: skip,
  };
  if (skip === undefined) delete env.FY_PERF_SKIP;
  const result = spawnSync('bash', ['scripts/ci/test.sh', 'perf'], { cwd: root, encoding: 'utf8', env });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
};
const PERF: [string, string, string] = [
  'packages/a/tests/perf/a.test.ts',
  'packages/b/tests/perf/b.test.ts',
  'packages/c/tests/perf/c.test.tsx',
];

test('test.sh perf runs every file it enumerates when nothing is skipped', () => {
  for (const skip of [undefined, '', '\n\n', '  \n']) {
    const { root, ran } = perfRepo(PERF);
    expect(runPerf(root, skip).status).toBe(0);
    expect(ran()).toEqual(PERF);
  }
});

test('test.sh perf leaves out exactly the files it is told to skip', () => {
  const { root, ran } = perfRepo(PERF);
  const result = runPerf(root, `${PERF[1]}\n`);
  expect(result.status).toBe(0);
  expect(ran()).toEqual([PERF[0], PERF[2]]);
  expect(result.out).toContain('SCOPED perf run: 2 of 3 perf test files run (1 skipped: out of the change');
});

test('test.sh perf never runs less than the list says: unknown and partial names skip nothing else', () => {
  const { root, ran } = perfRepo(PERF);
  // A name this checkout does not have, a prefix, a directory and a padded name match no enumerated file.
  const skip = [
    'packages/zzz/tests/perf/gone.test.ts',
    'packages/a',
    'packages/a/tests/perf/',
    ` ${PERF[1]}`,
    `./${PERF[2]}`,
  ].join('\n');
  expect(runPerf(root, skip).status).toBe(0);
  expect(ran()).toEqual(PERF);
});

test('test.sh perf with every file skipped runs nothing and passes out loud', () => {
  const { root, ran } = perfRepo(PERF);
  const result = runPerf(root, PERF.join('\n'));
  expect(result.status).toBe(0);
  expect(ran()).toEqual([]);
  expect(result.out).toContain('every perf test file is out of the change');
});

// ─── reading real code: what a perf file reaches ────────────────────────────────────────────────────────────────────
const fixtures: Fixture[] = [];
afterEach(() => {
  for (const fx of fixtures.splice(0)) fx.dispose();
});
const LEAF_PERF = (imports: string): string => `${imports}\nimport { test } from 'bun:test';\ntest('t', () => {});\n`;

test('a perf file reaches every file it imports, through helpers and a package export, and nothing else', async () => {
  const fx = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  fixtures.push(fx);
  fx.write(
    'packages/std/package.json',
    JSON.stringify({
      name: '@ferretry/std',
      exports: { '.': './src/index.ts', './words': './src/words.ts', './glob/*': './src/g-*.ts' },
    }),
  );
  fx.write('packages/std/src/index.ts', "export * from './words.ts';\n");
  fx.write('packages/std/src/words.ts', "export { deep } from './deep.ts';\n");
  fx.write('packages/std/src/deep.ts', 'export const deep = 1;\n');
  fx.write('packages/std/src/g-one.ts', 'export const one = 1;\n');
  fx.write('packages/std/src/unrelated.ts', 'export const unrelated = 1;\n');
  fx.write(
    'packages/plugins/a/tests/support/world.ts',
    "import { b } from '@ferretry/plugin-b/contract';\nexport const w = b;\n",
  );
  fx.write('packages/plugins/b/contract/index.ts', "export { inner } from './inner.ts';\n");
  fx.write('packages/plugins/b/contract/inner.ts', 'export const inner = 1; export const b = 1;\n');
  fx.write('packages/plugins/b/contract/unused.ts', 'export const unused = 1;\n');
  fx.write(
    'packages/plugins/a/tests/perf/a.test.ts',
    LEAF_PERF(
      "import '../support/world.ts';\nimport '@ferretry/std';\nimport '@ferretry/std/glob/one';\nimport 'zod';\nimport 'node:fs';",
    ),
  );
  const { loadWorkspace } = await import('../gen/lib/workspace.ts');
  const [perf] = readPerfFiles(loadWorkspace(fx.root), fx.root);
  expect(perf?.file).toBe('packages/plugins/a/tests/perf/a.test.ts');
  expect(perf?.always).toBeUndefined();
  expect([...(perf?.visited ?? [])].sort()).toEqual([
    'packages/plugins/a/tests/perf/a.test.ts',
    'packages/plugins/a/tests/support/world.ts',
    'packages/plugins/b/contract/index.ts',
    'packages/plugins/b/contract/inner.ts',
    'packages/std/src/deep.ts',
    'packages/std/src/g-one.ts',
    'packages/std/src/index.ts',
    'packages/std/src/words.ts',
  ]);
  expect(perfFilesOf(fx.root)).toEqual(['packages/plugins/a/tests/perf/a.test.ts']);
});

test('a perf file with a computed import, an unresolvable import or a source-tree read always runs', async () => {
  const fx = fixture([{ id: 'a' }]);
  fixtures.push(fx);
  fx.write('packages/std/package.json', JSON.stringify({ name: '@ferretry/std', exports: { '.': './src/index.ts' } }));
  fx.write('packages/std/src/index.ts', 'export {};\n');
  fx.write('packages/std/src/views/one.ts', 'export {};\n');
  fx.write('packages/std/src/loader.ts', 'export const load = (name: string) => import(`./views/${name}.ts`);\n');
  fx.write('packages/std/src/dynamic.ts', 'export const load = (name: string) => import(name);\n');
  const declaredLoader = (declaration: string): string =>
    `export const load = (name: string) => {\n  ${declaration}\n  return import(name);\n};\n`;
  fx.write('packages/std/src/declared-self.ts', declaredLoader('// scope-deps: self'));
  fx.write('packages/std/src/declared-path.ts', declaredLoader('// scope-deps: packages/std/src/views/one.ts'));
  fx.write('packages/std/src/declared-all.ts', declaredLoader('// scope-deps: all'));
  fx.write('packages/std/src/declared-wrong.ts', declaredLoader('// scope-deps: packages/std/src/none.ts'));
  fx.write(
    'packages/plugins/a/tests/support/reader.ts',
    "import { readFileSync } from 'node:fs';\nexport const text = readFileSync('/etc/hostname', 'utf8');\n",
  );
  const perf = (name: string, imports: string, tail = ''): void =>
    fx.write(`packages/plugins/a/tests/perf/${name}.test.ts`, `${LEAF_PERF(imports)}${tail}`);
  perf(
    'folder',
    "import '@ferretry/std/../std/src/loader.ts';".replace(
      '@ferretry/std/../std/src/loader.ts',
      '../../../../std/src/loader.ts',
    ),
  );
  perf('computed', "import '../../../../std/src/dynamic.ts';");
  perf('missing', "import '../gone.ts';");
  fx.write('packages/std/src/typed.d.ts', 'export type T = string;\n');
  fx.write('packages/std/src/job.ts', 'export {};\n');
  perf('declaration', "import type { T } from '../../../../std/src/typed';");
  perf('vite-suffix', "import '../../../../std/src/job.ts?worker&url';");
  perf('computed-self', "import '../../../../std/src/declared-self.ts';");
  perf('computed-path', "import '../../../../std/src/declared-path.ts';");
  perf('computed-all', "import '../../../../std/src/declared-all.ts';");
  perf('computed-wrong', "import '../../../../std/src/declared-wrong.ts';");
  perf('reads', "import '../support/reader.ts';");
  perf('plain', "import '../../../../std/src/index.ts';");
  perf('declared-all', "import '../../../../std/src/index.ts';\n// scope-deps: all");
  perf('declared-platform', "import '../../../../std/src/index.ts';\n// scope-deps: @ferretry/std");
  const { loadWorkspace } = await import('../gen/lib/workspace.ts');
  const byName = new Map(
    readPerfFiles(loadWorkspace(fx.root), fx.root).map(file => [file.file.replace(/.*\/(.*)\.test\.ts$/, '$1'), file]),
  );
  // A relative-literal-prefix import lands on every file under the folder: reached, and no doubt.
  expect(byName.get('folder')?.always).toBeUndefined();
  expect(byName.get('folder')?.visited.has('packages/std/src/views/one.ts')).toBe(true);
  expect(byName.get('computed')?.always).toContain('has no literal specifier');
  expect(byName.get('missing')?.always).toContain('resolves to no file');
  // A `./x` that lands on `x.d.ts` and a Vite `?worker&url` suffix are the files they name: reached, and no doubt.
  expect(byName.get('declaration')?.always).toBeUndefined();
  expect(byName.get('declaration')?.visited.has('packages/std/src/typed.d.ts')).toBe(true);
  expect(byName.get('vite-suffix')?.always).toBeUndefined();
  expect(byName.get('vite-suffix')?.visited.has('packages/std/src/job.ts')).toBe(true);
  // A computed import that declares its inputs is no doubt: `self` reaches nothing, a path reaches the file it names;
  // `all` and a declaration that names nothing stay doubts.
  expect(byName.get('computed-self')?.always).toBeUndefined();
  expect(byName.get('computed-path')?.always).toBeUndefined();
  expect(byName.get('computed-path')?.visited.has('packages/std/src/views/one.ts')).toBe(true);
  expect(byName.get('computed-self')?.visited.has('packages/std/src/views/one.ts')).toBe(false);
  expect(byName.get('computed-all')?.always).toContain('declares scope-deps: all');
  expect(byName.get('computed-wrong')?.always).toContain('matches no file or folder');
  expect(byName.get('reads')?.always).toContain('reads the source tree');
  expect(byName.get('plain')?.always).toBeUndefined();
  expect(byName.get('declared-all')?.always).toContain('scope-deps: all');
  expect(byName.get('declared-platform')?.always).toContain('platform package @ferretry/std');
});

// ─── the real workspace ───────────────────────────────────────────────────────────────────────────────────────────

test('the real workspace: every perf file test.sh enumerates is read, and the graph has no plugin-less surprise', async () => {
  const { loadWorkspace } = await import('../gen/lib/workspace.ts');
  const ws = loadWorkspace(REPO);
  const files = readPerfFiles(ws, REPO);
  const enumerated = spawnSync(
    'bash',
    [
      '-c',
      "find packages -path '*/node_modules' -prune -o -type f \\( -name '*.test.ts' -o -name '*.test.tsx' \\) -path '*/tests/perf/*' -print | sort",
    ],
    { cwd: REPO, encoding: 'utf8' },
  )
    .stdout.split('\n')
    .filter(Boolean);
  expect(files.map(file => file.file)).toEqual(enumerated);
  for (const file of files) {
    expect(file.owner).not.toBe('');
    expect(file.visited.has(file.file)).toBe(true);
  }
}, 60_000);

test('readGraph without tests leaves out what only a plugin test imports, and keeps the rest', async () => {
  const { readGraph } = await import('./scope.ts');
  const fx = fixture([
    {
      id: 'a',
      files: {
        'tests/unit/x.test.ts': "import '@ferretry/plugin-b/contract';\n",
        'daemon/x.ts': "import '@ferretry/plugin-c/contract';\n",
      },
    },
    { id: 'b' },
    { id: 'c' },
  ]);
  fixtures.push(fx);
  const deps = async (includeTests: boolean) =>
    [...((await readGraph(fx.root, { includeTests })).dependsOn.get('@ferretry/plugin-a') ?? [])].sort();
  expect(await deps(true)).toEqual(['@ferretry/plugin-b', '@ferretry/plugin-c']);
  expect(await deps(false)).toEqual(['@ferretry/plugin-c']);
});
