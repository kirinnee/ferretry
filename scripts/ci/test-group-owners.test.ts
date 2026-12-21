import { afterEach, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultGroups, hashedGroup, ownersOf, type TestGroup } from './test-group-owners.ts';

const SCRIPT = join(import.meta.dir, 'test-group-owners.ts');
const REAL_CONFIG = join(import.meta.dir, '..', '..', 'config', 'test-groups.json');

const groups: TestGroup[] = [
  { name: 'b', prefixes: ['packages/plugins/pinned/'], folderDefault: true },
  { name: 'a', prefixes: ['packages/app/tests/integration/a'], folderDefault: true },
  { name: 'solo', prefixes: ['packages/app/tests/integration/round-safe-'] },
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The CLI in a scratch working directory holding the REAL config (the CLI reads config/test-groups.json from there). */
const run = (tier: string, files: string[], ...args: string[]): { out: string; status: number | null } => {
  const cwd = mkdtempSync(join(tmpdir(), 'owners-'));
  dirs.push(cwd);
  mkdirSync(join(cwd, 'config'));
  copyFileSync(REAL_CONFIG, join(cwd, 'config', 'test-groups.json'));
  const result = Bun.spawnSync(['bun', SCRIPT, tier, ...args], { cwd, stdin: Buffer.from(files.join('\n')) });
  return { out: result.stdout.toString(), status: result.exitCode };
};

test('a pin wins; a folder no pin claims is hashed whole into a folderDefault group, never the solo one', () => {
  expect(ownersOf('int', 'packages/plugins/pinned/tests/integration/x.test.ts', groups)).toEqual(['b']);
  const fresh = ownersOf('int', 'packages/plugins/fresh/tests/integration/x.test.ts', groups);
  expect(fresh).toHaveLength(1);
  expect(['a', 'b']).toContain(fresh[0]!);
  // the same folder always lands in the same group, whichever file of it asks
  expect(ownersOf('int', 'packages/plugins/fresh/tests/integration/deep/y.test.ts', groups)).toEqual(fresh);
  expect(ownersOf('int', 'packages/core/fresh/tests/integration/x.test.ts', groups)).toHaveLength(1);
});

test('the hash depends on the sorted group names, not on their order in the file', () => {
  expect(defaultGroups(groups)).toEqual(['a', 'b']);
  expect(defaultGroups([...groups].reverse())).toEqual(['a', 'b']);
  expect(hashedGroup('packages/plugins/x', [])).toBeUndefined();
  const spread = new Set(
    Array.from({ length: 64 }, (_, i) => hashedGroup(`packages/plugins/p${i}`, ['a', 'b', 'c', 'd'])),
  );
  expect(spread.size).toBe(4);
});

test('a file outside every pin and outside the plugin and core folders has no owner; two pins give two', () => {
  expect(ownersOf('int', 'packages/app/tests/integration/y-late.test.ts', groups)).toEqual([]);
  expect(ownersOf('int', 'packages/std/tests/integration/x.test.ts', groups)).toEqual([]);
  const twice: TestGroup[] = [
    { name: 'one', prefixes: ['packages/plugins/p/'] },
    { name: 'two', prefixes: ['packages/plugins/p/'] },
  ];
  expect(ownersOf('int', 'packages/plugins/p/tests/integration/x.test.ts', twice)).toEqual(['one', 'two']);
});

test('int: the LONGEST matching prefix owns a file, so one slow file can be placed by name inside a folder pin', () => {
  const nested: TestGroup[] = [
    { name: 'home', prefixes: ['packages/plugins/p/'] },
    { name: 'moved', prefixes: ['packages/plugins/p/tests/integration/app/slow.visual.test.ts'] },
  ];
  expect(ownersOf('int', 'packages/plugins/p/tests/integration/app/slow.visual.test.ts', nested)).toEqual(['moved']);
  expect(ownersOf('int', 'packages/plugins/p/tests/integration/app/other.visual.test.ts', nested)).toEqual(['home']);
  // the unit tier still nests: every claim is listed, the first wins
  expect(ownersOf('unit', 'packages/plugins/p/tests/integration/app/slow.visual.test.ts', nested)).toEqual([
    'home',
    'moved',
  ]);
});

test('the unit tier never hashes: nested groups, first owner wins, an unclaimed file stays unowned', () => {
  expect(ownersOf('unit', 'packages/plugins/fresh/tests/unit/x.test.ts', groups)).toEqual([]);
  const nested: TestGroup[] = [
    { name: 'kernel', prefixes: ['packages/core/kernel/'] },
    { name: 'rest', prefixes: ['packages/'] },
  ];
  expect(ownersOf('unit', 'packages/core/kernel/tests/unit/x.test.ts', nested)).toEqual(['kernel', 'rest']);
});

test('ACCEPTANCE: a fixture plugin with int tests is owned by one real int group with NO edit to config/test-groups.json', () => {
  const real = JSON.parse(readFileSync(REAL_CONFIG, 'utf8')) as { int: TestGroup[] };
  const fixture = 'packages/plugins/zz-fixture-plugin/tests/integration/x.test.ts';
  const { out, status } = run('int', [fixture, 'packages/plugins/zz-fixture-plugin/tests/integration/y.test.ts']);
  expect(status).toBe(0);
  const rows = out
    .trim()
    .split('\n')
    .map(line => line.split('\t'));
  expect(rows).toHaveLength(2);
  const owners = new Set(rows.map(row => row[1]));
  expect(owners.size).toBe(1); // a plugin stays whole in one group
  const [owner] = [...owners];
  expect(real.int.filter(group => group.folderDefault).map(group => group.name)).toContain(owner!);
  // and the runner's view agrees: that group runs the file, the others run nothing
  expect(run('int', [fixture], owner!).out.trim()).toBe(`./${fixture}`);
  const other = real.int.find(group => group.name !== owner)!.name;
  expect(run('int', [fixture], other).out).toBe('');
});

test('the real config still fails a file in no group (an unpinned packages/app letter) and keeps every pin', () => {
  const { out } = run('int', [
    'packages/app/tests/integration/y-unpinned.test.ts',
    'packages/app/tests/integration/round-safe-x.test.ts',
    'packages/plugins/board/tests/integration/x.test.ts',
  ]);
  // The pin is whatever the config says today: a re-balance moves plugin folders between shards, and this test is about the pin being kept.
  const config = JSON.parse(readFileSync(REAL_CONFIG, 'utf8')) as { int: TestGroup[] };
  const boardPin = config.int.find(group => group.prefixes.includes('packages/plugins/board/'))!.name;
  const roundSafePin = config.int.find(group =>
    group.prefixes.includes('packages/app/tests/integration/round-safe-'),
  )!.name;
  expect(out.trim().split('\n')).toEqual([
    'packages/app/tests/integration/y-unpinned.test.ts\t',
    `packages/app/tests/integration/round-safe-x.test.ts\t${roundSafePin}`,
    `packages/plugins/board/tests/integration/x.test.ts\t${boardPin}`,
  ]);
});

// Four test files bind the SAME fixed port (7488 and 7489; a connector file picks one of the two by pid) and two more
// bind 7490 and 7491. The ten shards of one job run side by side on one runner, so files that share a port must sit in
// ONE shard (run one after another) or be a job apart (another machine). Dispatch run 48645910011: inbox-second-refusal
// died with EADDRINUSE on 7489 while move-machine, in another shard of the same job, held it.
test('the files that bind the same fixed port run in one shard, so no two of them run side by side', () => {
  const sharing = [
    [
      'packages/plugins/relocate/tests/integration/app/move-machine.visual.test.ts',
      'packages/plugins/access/tests/integration/app/pair-replaced.visual.test.ts',
      'packages/plugins/agenda/tests/integration/app/inbox-second-refusal.visual.test.ts',
      'packages/plugins/agenda/tests/integration/app/pending-answer-history.visual.test.ts',
      'packages/plugins/connector/tests/integration/real-daemon-app.test.ts',
      'packages/app/tests/integration/durian-worker-dev.test.ts',
    ],
    [
      'packages/plugins/connections/tests/integration/app/pair-again-card.visual.test.ts',
      'packages/plugins/browsers/tests/integration/worker/capture-context-chrome.test.ts',
      'packages/plugins/browsers/tests/integration/worker/capture-secrets-chrome.test.ts',
    ],
  ];
  const config = JSON.parse(readFileSync(REAL_CONFIG, 'utf8')) as { int: TestGroup[] };
  for (const files of sharing) {
    const owners = files.map(file => ownersOf('int', file, config.int).join(','));
    expect(new Set(owners).size, `${files.join(' ')} -> ${owners.join(' ')}`).toBe(1);
    expect(owners[0]).not.toBe('');
  }
});
