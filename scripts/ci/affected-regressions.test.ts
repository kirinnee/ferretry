import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixture, type Fixture } from '../gen/tests/fixture.ts';
import { loadWorkspace } from '../gen/lib/workspace.ts';
import { selectAffected, readTestFacts, decideAffected, type TestFacts } from './affected.ts';

const fixtures: Fixture[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const fx of fixtures.splice(0)) fx.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const facts = (file: string, tier: TestFacts['tier'] = 'unit', visited: string[] = []): TestFacts => ({
  file,
  tier,
  visited: new Set([file, ...visited]),
  declaredFiles: new Set(),
  declaredFolders: new Set(),
});
const unrelated = facts('packages/plugins/unrelated/tests/unit/alone.test.ts');
const selected = (changed: string, tests: TestFacts[], consumer: string): boolean => {
  const result = selectAffected({ changed: [changed], tests: [...tests, unrelated] });
  return result.mode === 'full' || result.run.some(test => test.file === consumer);
};

test.each([
  [
    'packages/plugins/conversation/tests/fixtures/hypermedia-bundle-entry.ts',
    'packages/app/tests/integration/durian-bundle.test.ts',
    'int',
  ],
  ['packages/plugins/dsh/tests/sit/bin/dsh.ts', 'packages/core/kernel/tests/sit/dsh-launch.sit.test.ts', 'sit'],
  [
    'packages/plugins/acp/tests/fixtures/fake-acp-agent.ts',
    'packages/core/kernel/tests/sit/dsh-launch.sit.test.ts',
    'sit',
  ],
  [
    'packages/core/ferrets/daemon/workers/lineage.worker.ts',
    'packages/core/ferrets/tests/integration/daemon/lineage-page.test.ts',
    'int',
  ],
] as const)('R1.1: runtime input %s keeps its %s consumer without import edges', (input, consumer, tier) => {
  expect(selected(input, [facts(consumer, tier)], consumer)).toBe(true);
});

test.each(['registry', 'trusted-types-release'])('R1.2: inline self cannot silence the %s source reader', name => {
  const fx = fixture([
    {
      id: 'reader',
      files: {
        [`tests/unit/${name}.test.ts`]:
          name === 'registry'
            ? `import { readdirSync } from 'node:fs';
readdirSync(import.meta.dir + '/scenarios');
async function load(file: string) {
  // scope-deps: self
  return import(file);
}
`
            : `import { build } from 'vite';
const entry = import.meta.dir + '/../../src/security/trusted-types.ts';
async function load(file: string) {
  // scope-deps: self
  await import(file);
  return build({ build: { lib: { entry } } });
}
`,
        'tests/unit/scenarios/screens-6.test.ts': 'export const scenario = 1;',
      },
    },
  ]);
  fixtures.push(fx);
  const tests = readTestFacts(loadWorkspace(fx.root), fx.root);
  const consumer = `packages/plugins/reader/tests/unit/${name}.test.ts`;
  // Deleted and renamed members are absent in the new checkout, so checking only current matches is insufficient.
  const paths =
    name === 'registry'
      ? [
          'tests/unit/scenarios/screens-6.test.ts',
          'tests/unit/scenarios/deleted.test.ts',
          'tests/unit/scenarios/renamed.test.ts',
        ]
      : ['src/security/trusted-types.ts'];
  for (const changed of paths) expect(selected(`packages/plugins/reader/${changed}`, tests, consumer)).toBe(true);
});

test.each([
  'scripts/gen/lib/hosted-registry.ts',
  'packages/plugins/conversation/tail/hosted.ts',
  'packages/plugins/conversation/tail/index.ts',
  'packages/plugins/conversation/tail/launch.ts',
  'packages/plugins/conversation/tail/runner.ts',
  'packages/plugins/conversation/tail/link-relay.ts',
  'packages/plugins/conversation/daemon/features/deleted.feature.ts',
  'packages/core/ferrets/contract/hooks/deleted.ts',
  'packages/plugins/conversation/cli/verbs/deleted.verb.ts',
])('R1.3: generated discovery input %s keeps a registry consumer even after its import edge disappears', input => {
  const consumer = 'packages/core/kernel/tests/unit/hosted.test.ts';
  expect(selected(input, [facts(consumer, 'unit', ['packages/core/kernel/src/generated/hosted.ts'])], consumer)).toBe(
    true,
  );
});

test.each([
  '.github/workflows/relay-hosted.yaml',
  'packages/app/tsconfig.json',
  'packages/app/webpack.config.ts',
  'packages/plugins/connections/unknown.runtime-data',
  'scripts/test/swept.sh',
])('R1.4: unknown runner or package input %s fails closed', input => {
  expect(
    selectAffected({
      changed: [input],
      tests: [facts('packages/plugins/connections/tests/unit/worker/hosted-deploy-seed.test.ts'), unrelated],
    }).mode,
  ).toBe('full');
});

test('R1.4: inert paths preserve reader and import uncertainty', () => {
  for (const doubt of [{ reader: 'reads a source file' }, { always: 'an opaque import' }]) {
    const consumer = { ...facts('packages/plugins/a/tests/unit/reader.test.ts'), ...doubt };
    expect(selected('docs/notes.md', [consumer], consumer.file)).toBe(true);
  }
});

test('R1.4: test runner preload imports reach tests that never import the preload', () => {
  const fx = fixture([
    {
      id: 'reader',
      files: {
        'tests/unit/alone.test.ts': 'export const x = 1;',
        'tests/support/offline-guard.ts': "import './offline-policy.ts';",
        'tests/support/offline-policy.ts': 'export const offline = true;',
      },
    },
  ]);
  fixtures.push(fx);
  fx.write('bunfig.unit.toml', '[test]\npreload = ["./packages/plugins/reader/tests/support/offline-guard.ts"]\n');
  const tests = readTestFacts(loadWorkspace(fx.root), fx.root);
  for (const input of ['offline-guard.ts', 'offline-policy.ts'])
    expect(
      selected(
        `packages/plugins/reader/tests/support/${input}`,
        tests,
        'packages/plugins/reader/tests/unit/alone.test.ts',
      ),
    ).toBe(true);
});

function proofRepo(): { root: string; old: string; head: string } {
  const root = mkdtempSync(join(tmpdir(), 'node-proof-r1-'));
  dirs.push(root);
  const git = (...args: string[]): string => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.email', 'probe@example.test');
  git('config', 'user.name', 'Probe');
  git('config', 'core.hooksPath', '/dev/null');
  writeFileSync(join(root, 'tracked.ts'), 'export const value = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'initial');
  const old = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'tracked.ts'), 'export const value = 2;\n');
  git('commit', '-qam', 'next');
  return { root, old, head: git('rev-parse', 'HEAD') };
}

test.each(['other-head', 'unstaged', 'staged'] as const)(
  'R1.5: node proof refuses %s before invoking the selector or tests',
  kind => {
    const { root, old, head } = proofRepo();
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const marker = join(root, 'bun-was-invoked');
    writeFileSync(join(bin, 'bun'), `#!/usr/bin/env bash\ntouch '${marker}'\nexit 17\n`, { mode: 0o755 });
    if (kind !== 'other-head') {
      writeFileSync(join(root, 'tracked.ts'), 'export const value = 3;\n');
      if (kind === 'staged') spawnSync('git', ['add', 'tracked.ts'], { cwd: root });
    }
    const result = spawnSync(
      'bash',
      [
        join(import.meta.dir, 'node-proof.sh'),
        '--base',
        old,
        '--head',
        kind === 'other-head' ? old : head,
        '--dry-run',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(kind === 'other-head' ? 'head tree does not match' : 'tracked changes');
    expect(existsSync(marker)).toBe(false);
  },
);

test('R1.5: a clean checkout accepts a head alias with the same tree', () => {
  const { root, old } = proofRepo();
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const marker = join(root, 'bun-was-invoked');
  writeFileSync(
    join(bin, 'bun'),
    `#!/usr/bin/env bash
touch '${marker}'
mkdir -p "$3"
echo 'Affected: FULL - probe' > "$3/summary"
for tier in unit int sit scripts; do : > "$3/$tier.list"; done
`,
    { mode: 0o755 },
  );
  const result = spawnSync(
    'bash',
    [join(import.meta.dir, 'node-proof.sh'), '--base', old, '--head', 'HEAD^0', '--dry-run'],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    },
  );
  expect(result.status).toBe(0);
  expect(existsSync(marker)).toBe(true);
});

test('R1.5: direct selector use refuses facts from another head tree', async () => {
  const { root, old } = proofRepo();
  const result = await decideAffected(root, old, old);
  expect(result.decision.mode === 'full' && result.decision.reason).toContain('head tree does not match');
});
