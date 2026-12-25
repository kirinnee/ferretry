/**
 * Tries in git over the kernel's REAL spawn and real repositories: what the loop's folder does to the lead's repository (nothing),
 * what is kept when a try ends, what a hook or a signing setting of the lead's cannot do to it, and how a restart goes on.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { lstat, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { err, ok } from '@ferretry/std';
import type { TryFolder, TryRun } from '../../daemon/lib/rebuild/ports.ts';
import { triesAdapter } from '../../daemon/lib/rebuild/tries-adapter.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const PATH = process.env.PATH ?? '/usr/bin:/bin';

const git = (cwd: string, ...args: string[]): string => {
  const answer = Bun.spawnSync(['git', ...args], {
    cwd,
    env: {
      PATH,
      HOME: cwd,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'lead',
      GIT_AUTHOR_EMAIL: 'lead@example.invalid',
      GIT_COMMITTER_NAME: 'lead',
      GIT_COMMITTER_EMAIL: 'lead@example.invalid',
    },
  });
  if (answer.exitCode !== 0) throw new Error(new TextDecoder().decode(answer.stderr));
  return new TextDecoder().decode(answer.stdout).trim();
};

/** The path a root names is the path: the fixture's root is a plain folder, with the few calls the adapter makes. */
const rootOf = (folder: string): RootHandle =>
  ({
    resolve: (name: string) => (name.includes('..') ? err('outside') : ok(name === '' ? folder : join(folder, name))),
    stat: async (path: string) => await stat(path).catch(() => undefined),
    lstat: async (path: string) => await lstat(path).catch(() => undefined),
    list: async (path: string) => await readdir(path),
    makeDirectory: async (path: string) => void mkdirSync(path),
    writeText: async (path: string, text: string) => void writeFileSync(path, text),
    remove: async (path: string) => await rm(path, { recursive: true }),
  }) as unknown as RootHandle;

const NOW = 1_800_000_000_000;

function fixture(
  files: Record<string, string> = { 'a.txt': 'a\n', 'src/b.txt': 'b\n', '.gitignore': 'node_modules\n' },
  broken?: { readonly worktrees?: RootHandle; readonly spawn?: SpawnPort },
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fy-tries-')));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const folder = join(home, 'lead');
  mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'main');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(folder, name, '..'), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  git(folder, 'add', '.');
  git(folder, 'commit', '-q', '-m', 'base');
  const base = git(folder, 'rev-parse', 'HEAD');
  const root = rootOf(folder);
  const wt = join(home, 'wt');
  mkdirSync(wt);
  const worktrees = rootOf(wt);
  const tries = triesAdapter({
    spawn: broken?.spawn ?? bunSpawn({ PATH, HOME: home }, () => undefined, {}, { PATH, HOME: home }),
    clock: { ...systemClock(), nowMs: () => NOW },
    work: () => root,
    worktrees: () => broken?.worktrees ?? worktrees,
    placement: () => ({ place: async (_ferret: string, argv: readonly string[]) => ok(argv) }) as never,
  });
  const run: TryRun = { task: 'F12', generation: 1, lead: 'fy-lead', folder };
  return { home, wt, folder, base, tries, run };
}

const opened = async (f: ReturnType<typeof fixture>, run: TryRun = f.run): Promise<TryFolder> => {
  const folder = await f.tries.open(run, f.base);
  if (!folder.ok) throw new Error(folder.error);
  return folder.value;
};

/** What the lead's repository holds that a loop must never change. */
const leadSnapshot = (folder: string) => ({
  head: git(folder, 'rev-parse', 'HEAD'),
  branch: git(folder, 'branch', '--show-current'),
  index: git(folder, 'ls-files', '-s'),
  status: git(folder, 'status', '--porcelain=v1', '--untracked-files=all', '--ignored=no'),
  files: readdirSync(folder).sort(),
});

const refs = (folder: string, prefix: string): string[] =>
  git(folder, 'for-each-ref', '--format=%(refname)', prefix).split('\n').filter(Boolean);

/** Every blob path kept by any ref of the run. */
const keptPaths = (folder: string): string[] =>
  refs(folder, 'refs/ferretry/loops/F12').flatMap(ref => git(folder, 'ls-tree', '-r', '--name-only', ref).split('\n'));

describe('reader: what a run may lose', () => {
  test('R1 a run that ends while its builder works keeps what stood in the folder', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'half.txt'), 'ninety minutes of work\n');
    git(folder.path, 'add', 'half.txt');
    git(folder.path, 'commit', '-q', '-m', 'half');
    writeFileSync(join(folder.path, 'open.txt'), 'not committed\n');
    await f.tries.close(f.run);
    expect(existsSync(folder.path)).toBe(false);
    expect(keptPaths(f.folder)).toContain('half.txt');
    expect(keptPaths(f.folder)).toContain('open.txt');
  });

  test('R1b the next run of the task leaves the older folder, and its own close keeps what it held', async () => {
    const f = fixture();
    const old = await opened(f);
    writeFileSync(join(old.path, 'half.txt'), 'work\n');
    await opened(f, { ...f.run, generation: 2 });
    expect(existsSync(join(old.path, 'half.txt'))).toBe(true);
    await f.tries.close(f.run);
    expect(existsSync(old.path)).toBe(false);
    expect(keptPaths(f.folder)).toContain('half.txt');
  });

  test('R2 a file the builder committed although a rule ignores it is in the one commit', async () => {
    const f = fixture({ 'a.txt': 'a\n', '.gitignore': '*.gen\n' });
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'table.gen'), 'needed\n');
    git(folder.path, 'add', '-f', 'table.gen');
    git(folder.path, 'commit', '-q', '-m', 'table');
    const one = await folder.squash('Build F12');
    expect(one.ok && one.value.kind).toBe('commit');
    expect((await folder.reset(2)).ok).toBe(true);
    expect(keptPaths(f.folder)).toContain('table.gen');
  });

  test('R3 a reset never moves a branch the builder switched to', async () => {
    const f = fixture();
    const tree = git(f.folder, 'rev-parse', `${f.base}^{tree}`);
    const mine = git(f.folder, 'commit-tree', tree, '-p', f.base, '-m', 'the lead has this only here');
    git(f.folder, 'branch', 'feature', mine);
    const folder = await opened(f);
    git(folder.path, 'switch', '-q', 'feature');
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    expect((await folder.reset(2)).ok).toBe(true);
    expect(git(f.folder, 'rev-parse', 'refs/heads/feature')).toBe(mine);
  });

  test('R4 another worktree of the project whose folder is away for a moment is still one afterwards', async () => {
    const f = fixture();
    const other = join(f.home, 'other');
    const away = join(f.home, 'away');
    git(f.folder, 'worktree', 'add', '-q', '--detach', other, f.base);
    writeFileSync(join(other, 'y.txt'), 'y\n');
    git(other, 'add', 'y.txt');
    git(other, 'commit', '-q', '-m', 'only here');
    const mine = git(other, 'rev-parse', 'HEAD');
    renameSync(other, away);
    await opened(f);
    renameSync(away, other);
    expect(git(other, 'rev-parse', 'HEAD')).toBe(mine);
  });

  test('R5 a folder the loop refused as not its own is still there after the end', async () => {
    const f = fixture();
    const taken = join(f.wt, 'loops', 'F12-g1');
    mkdirSync(taken, { recursive: true });
    writeFileSync(join(taken, 'note.txt'), 'not ours\n');
    expect((await f.tries.open(f.run, f.base)).ok).toBe(false);
    await f.tries.close(f.run);
    expect(existsSync(join(taken, 'note.txt'))).toBe(true);
  });

  test('R6 an index.lock left by a killed git does not stand in the way for ever', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    const lock = join(git(folder.path, 'rev-parse', '--absolute-git-dir'), 'index.lock');
    writeFileSync(lock, '');
    const old = Date.now() / 1000 - 300;
    utimesSync(lock, old, old);
    expect(await folder.reset(2)).toEqual({ ok: true, value: undefined });
  });
});

/** Small things the cures left or brought: a red row here is a note, not a block. */
describe('reader: notes', () => {
  test('N1 an ignored file the builder only staged (add -f, no commit) is in the build', async () => {
    const f = fixture({ 'a.txt': 'a\n', '.gitignore': '*.gen\n' });
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'table.gen'), 'needed\n');
    git(folder.path, 'add', '-f', 'table.gen');
    expect((await folder.reset(2)).ok).toBe(true);
    expect(keptPaths(f.folder)).toContain('table.gen');
  });

  test('N2 a merge the builder left half done does not stop the next round', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'a.txt'), 'one\n');
    git(folder.path, 'stash');
    writeFileSync(join(folder.path, 'a.txt'), 'two\n');
    git(folder.path, 'commit', '-q', '-a', '-m', 'two');
    expect(() => git(folder.path, 'stash', 'apply')).toThrow();
    expect(git(folder.path, 'ls-files', '--unmerged')).not.toBe('');
    expect(await folder.reset(2)).toEqual({ ok: true, value: undefined });
  });

  test('N3 a repository an earlier builder cloned into the folder is not in the next build', async () => {
    const f = fixture();
    const folder = await opened(f);
    const nested = join(folder.path, 'vendor-copy');
    mkdirSync(nested);
    git(nested, 'init', '-q', '-b', 'main');
    writeFileSync(join(nested, 'z.txt'), 'z\n');
    git(nested, 'add', '.');
    git(nested, 'commit', '-q', '-m', 'z');
    expect((await folder.reset(2)).ok).toBe(true);
    const next = await folder.squash('Round 2 changed nothing');
    expect(next.ok && next.value.kind).toBe('nothing-changed');
  });
});
