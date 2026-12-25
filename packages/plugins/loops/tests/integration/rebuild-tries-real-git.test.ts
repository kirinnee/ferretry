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
  rmSync,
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

describe('the loop’s folder', () => {
  test('is a detached folder of the lead’s repository, outside the project, and the lead’s folder is the same at every step', async () => {
    const f = fixture();
    const before = leadSnapshot(f.folder);
    const tryFolder = await opened(f);
    expect(tryFolder.path).toBe(join(f.wt, 'loops', 'F12-g1'));
    expect(git(tryFolder.path, 'rev-parse', 'HEAD')).toBe(f.base);
    expect(git(tryFolder.path, 'branch', '--show-current')).toBe('');
    expect(leadSnapshot(f.folder)).toEqual(before);
    git(f.folder, 'add', '-A');
    expect(git(f.folder, 'diff', '--cached', '--name-only')).toBe('');
    writeFileSync(join(tryFolder.path, 'a.txt'), 'built\n');
    expect((await tryFolder.squash('Build F12')).ok).toBe(true);
    expect((await tryFolder.reset(1)).ok).toBe(true);
    expect(leadSnapshot(f.folder)).toEqual(before);
  });

  test('is the same folder at the next open, with its files untouched (a restart goes on in it)', async () => {
    const f = fixture();
    const first = await opened(f);
    writeFileSync(join(first.path, 'work.txt'), 'half done\n');
    const again = await opened(f);
    expect(again.path).toBe(first.path);
    expect(readFileSync(join(again.path, 'work.txt'), 'utf8')).toBe('half done\n');
  });

  test('is not made on a base that is gone, or for a folder the lead could not reach', async () => {
    const f = fixture();
    const gone = await f.tries.open(f.run, 'f'.repeat(40));
    expect(gone.ok).toBe(false);
    expect(!gone.ok && gone.error).toContain('is not in the repository');
    const away = await f.tries.open({ ...f.run, folder: f.home }, f.base);
    expect(away.ok).toBe(false);
    const named = await f.tries.open({ ...f.run, task: '../x' }, f.base);
    expect(named.ok).toBe(false);
  });

  test('close takes the folder away and nothing else; the tries stay as refs and the lead’s folder is as it was', async () => {
    const f = fixture();
    const before = leadSnapshot(f.folder);
    const one = await opened(f);
    const other = await opened(f, { ...f.run, task: 'F13' });
    writeFileSync(join(one.path, 'x.txt'), 'x\n');
    expect((await one.reset(1)).ok).toBe(true);
    await f.tries.close(f.run);
    await f.tries.close(f.run);
    expect(existsSync(one.path)).toBe(false);
    expect(existsSync(other.path)).toBe(true);
    await f.tries.close({ ...f.run, task: 'F13' });
    expect(leadSnapshot(f.folder)).toEqual(before);
    expect(git(f.folder, 'worktree', 'list', '--porcelain')).not.toContain(f.wt);
    expect(refs(f.folder, 'refs/ferretry/loops/F12')).toEqual(['refs/ferretry/loops/F12/g1/try-1']);
  });

  test('the next start takes away what an ended run of the same task left (a crash), and only a folder of this repository', async () => {
    const f = fixture();
    const old = await opened(f);
    const stranger = join(f.wt, 'loops', 'F12-g0');
    mkdirSync(stranger);
    writeFileSync(join(stranger, 'note.txt'), 'not ours\n');
    const next = await opened(f, { ...f.run, generation: 2 });
    expect(existsSync(old.path)).toBe(false);
    expect(existsSync(next.path)).toBe(true);
    expect(existsSync(join(stranger, 'note.txt'))).toBe(true);
  });

  test('the clean copy of the checks inside it is never part of a commit, also when a crash left it', async () => {
    const f = fixture();
    const folder = await opened(f);
    mkdirSync(join(folder.path, '.fy-checks', 'abc'), { recursive: true });
    writeFileSync(join(folder.path, '.fy-checks', 'abc', 'dep.txt'), 'copy\n');
    writeFileSync(join(folder.path, 'a.txt'), 'built\n');
    expect(await folder.leftovers()).toEqual(['a.txt']);
    const one = await folder.squash('Build F12');
    const sha = one.ok && one.value.kind === 'commit' ? one.value.sha : '';
    expect(git(f.folder, 'ls-tree', '-r', '--name-only', sha)).not.toContain('.fy-checks');
  });
});

describe('a try', () => {
  test('is saved before the folder goes back to the base; ignored files stay, a second try holds nothing of the first', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'a.txt'), 'changed\n');
    writeFileSync(join(folder.path, 'new.txt'), 'new\n');
    mkdirSync(join(folder.path, 'node_modules'));
    writeFileSync(join(folder.path, 'node_modules', 'dep.js'), 'dep\n');
    expect((await folder.reset(1)).ok).toBe(true);

    const saved = 'refs/ferretry/loops/F12/g1/try-1';
    expect(git(f.folder, 'show', `${saved}:a.txt`)).toBe('changed');
    expect(git(f.folder, 'show', `${saved}:new.txt`)).toBe('new');
    expect(git(f.folder, 'rev-parse', `${saved}^`)).toBe(f.base);
    expect(git(f.folder, 'ls-tree', '-r', '--name-only', saved)).not.toContain('node_modules');
    // Back on the base: the changes and the new file are gone, the ignored folder is not.
    expect(readFileSync(join(folder.path, 'a.txt'), 'utf8')).toBe('a\n');
    expect(existsSync(join(folder.path, 'new.txt'))).toBe(false);
    expect(existsSync(join(folder.path, 'node_modules', 'dep.js'))).toBe(true);
    expect(await folder.leftovers()).toEqual([]);
    expect(await folder.squash('try 2')).toEqual({ ok: true, value: { kind: 'nothing-changed' } });

    writeFileSync(join(folder.path, 'b2.txt'), 'second\n');
    const second = await folder.squash('second try');
    expect(second.ok && second.value.kind === 'commit').toBe(true);
    const sha = second.ok && second.value.kind === 'commit' ? second.value.sha : '';
    expect(git(f.folder, 'ls-tree', '-r', '--name-only', sha).split('\n')).not.toContain('new.txt');
  });

  test('asked again after a crash between the save and the reset loses nothing and keeps one copy', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    expect((await folder.reset(1)).ok).toBe(true);
    const saved = git(f.folder, 'rev-parse', 'refs/ferretry/loops/F12/g1/try-1');
    // The crash left the same files standing: the same try is saved again.
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    expect((await folder.reset(1)).ok).toBe(true);
    expect(git(f.folder, 'rev-parse', 'refs/ferretry/loops/F12/g1/try-1')).toBe(saved);
    // Other files under the same number are kept beside it, never over it.
    writeFileSync(join(folder.path, 'y.txt'), 'y\n');
    expect((await folder.reset(1)).ok).toBe(true);
    expect(refs(f.folder, 'refs/ferretry/loops/F12/g1/try-*').sort()).toEqual([
      'refs/ferretry/loops/F12/g1/try-1',
      'refs/ferretry/loops/F12/g1/try-1-2',
    ]);
  });

  test('a dirty folder is saved, never lost, when the loop asks for a tidy on another commit', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'work.txt'), 'standing\n');
    const done = await folder.tidy(f.base, [], 'tidy');
    expect(done).toEqual({ ok: true, value: { kind: 'nothing-changed' } });
    expect(refs(f.folder, 'refs/ferretry/loops/F12/g1/shelf')).toHaveLength(1);
    expect(existsSync(join(folder.path, 'work.txt'))).toBe(false);
  });
});

describe('the one commit', () => {
  test('has the base as its only parent, holds the leftovers too, and is the same commit when asked again', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'a.txt'), 'built\n');
    writeFileSync(join(folder.path, 'new.txt'), 'new\n');
    git(folder.path, 'add', 'a.txt');
    git(folder.path, '-c', 'user.name=b', '-c', 'user.email=b@example.invalid', 'commit', '-q', '-m', 'builder’s own');
    writeFileSync(join(folder.path, 'left.txt'), 'forgotten\n');
    expect(await folder.leftovers()).toEqual(['left.txt', 'new.txt']);

    const one = await folder.squash('Build F12');
    const sha = one.ok && one.value.kind === 'commit' ? one.value.sha : '';
    expect(sha).toMatch(/^[0-9a-f]{40}$/u);
    expect(git(f.folder, 'rev-list', '--parents', '-n', '1', sha)).toBe(`${sha} ${f.base}`);
    expect(git(f.folder, 'log', '-1', '--format=%B', sha)).toBe('Build F12');
    expect(git(f.folder, 'show', `${sha}:left.txt`)).toBe('forgotten');
    expect(git(f.folder, 'show', `${sha}:a.txt`)).toBe('built');
    expect(git(f.folder, 'log', '-1', '--format=%ct', sha)).toBe(String(NOW / 1000));
    expect(refs(f.folder, 'refs/ferretry/loops/F12/g1/commit')).toEqual([`refs/ferretry/loops/F12/g1/commit/${sha}`]);

    const again = await folder.squash('Build F12');
    expect(again).toEqual({ ok: true, value: { kind: 'commit', sha } });
  });

  test('the lead’s folder, branch and index are the same after a whole run', async () => {
    const f = fixture();
    const before = leadSnapshot(f.folder);
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'a.txt'), 'built\n');
    const one = await folder.squash('Build F12');
    const sha = one.ok && one.value.kind === 'commit' ? one.value.sha : '';
    expect((await f.tries.land(f.run, sha)).ok).toBe(true);
    await f.tries.close(f.run);
    expect(leadSnapshot(f.folder)).toEqual(before);
    expect(git(f.folder, 'rev-parse', 'refs/heads/loop/F12')).toBe(sha);
  });
});

describe('the quick fix', () => {
  test('a tool that changes a file makes a new commit on the same base; one that changes nothing says so', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'a.txt'), 'built\n');
    const one = await folder.squash('Build F12');
    const sha = one.ok && one.value.kind === 'commit' ? one.value.sha : '';

    const fixed = await folder.tidy(sha, ['echo tidy >> a.txt'], 'Build F12');
    const next = fixed.ok && fixed.value.kind === 'commit' ? fixed.value.sha : '';
    expect(next).not.toBe(sha);
    expect(git(f.folder, 'rev-list', '--parents', '-n', '1', next)).toBe(`${next} ${f.base}`);
    expect(git(f.folder, 'show', `${next}:a.txt`)).toBe('built\ntidy');

    expect(await folder.tidy(next, ['true'], 'Build F12')).toEqual({ ok: true, value: { kind: 'nothing-changed' } });
  });

  test('a tool that fails stops the tidy and its last words come back', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'a.txt'), 'built\n');
    const one = await folder.squash('Build F12');
    const sha = one.ok && one.value.kind === 'commit' ? one.value.sha : '';
    const red = await folder.tidy(sha, ['echo wrong format >&2; exit 3', 'echo never > never.txt'], 'Build F12');
    expect(red.ok).toBe(false);
    expect(!red.ok && red.error).toContain('ended with 3');
    expect(!red.ok && red.error).toContain('wrong format');
    expect(existsSync(join(folder.path, 'never.txt'))).toBe(false);
  });
});

describe('a hook and a signing setting of the lead’s', () => {
  test('neither runs nor stops a try, a commit or a tidy', async () => {
    const f = fixture();
    const marker = join(f.home, 'hook-ran');
    for (const name of ['pre-commit', 'post-checkout', 'post-commit', 'reference-transaction']) {
      const file = join(f.folder, '.git', 'hooks', name);
      writeFileSync(file, `#!/bin/sh\necho ${name} >> ${marker}\nexit 1\n`, { mode: 0o755 });
    }
    git(f.folder, 'config', 'commit.gpgsign', 'true');
    git(f.folder, 'config', 'gpg.program', '/bin/false');
    git(f.folder, 'config', 'core.hooksPath', join(f.folder, '.git', 'hooks'));

    const folder = await opened(f);
    writeFileSync(join(folder.path, 'a.txt'), 'built\n');
    const one = await folder.squash('Build F12');
    const sha = one.ok && one.value.kind === 'commit' ? one.value.sha : '';
    expect(sha).not.toBe('');
    expect((await folder.tidy(sha, ['echo t >> a.txt'], 'Build F12')).ok).toBe(true);
    expect((await folder.reset(1)).ok).toBe(true);
    expect((await f.tries.land(f.run, sha)).ok).toBe(true);
    expect(existsSync(marker)).toBe(false);
    expect(git(f.folder, 'cat-file', '-p', sha)).not.toContain('gpgsig');
  });
});

describe('the branch of a run', () => {
  const commitOn = (f: ReturnType<typeof fixture>, parent: string, name: string): string => {
    const tree = git(f.folder, 'rev-parse', `${parent}^{tree}`);
    return git(f.folder, 'commit-tree', tree, '-p', parent, '-m', name);
  };

  test('is made, moved forward, kept when asked again or asked for an older commit, and never put on other work', async () => {
    const f = fixture();
    const one = commitOn(f, f.base, 'one');
    const two = commitOn(f, one, 'two');
    const other = commitOn(f, f.base, 'other');
    const branch = 'refs/heads/loop/F12';
    expect(await f.tries.land(f.run, one)).toEqual({ ok: true, value: { branch: 'loop/F12' } });
    expect(git(f.folder, 'rev-parse', branch)).toBe(one);
    expect((await f.tries.land(f.run, two)).ok).toBe(true);
    expect(git(f.folder, 'rev-parse', branch)).toBe(two);
    expect((await f.tries.land(f.run, two)).ok).toBe(true);
    expect((await f.tries.land(f.run, one)).ok).toBe(true);
    expect(git(f.folder, 'rev-parse', branch)).toBe(two);
    const apart = await f.tries.land(f.run, other);
    expect(apart.ok).toBe(false);
    expect(git(f.folder, 'rev-parse', branch)).toBe(two);
    expect((await f.tries.land(f.run, 'f'.repeat(40))).ok).toBe(false);
  });

  test('is left alone when a folder has it checked out', async () => {
    const f = fixture();
    const one = commitOn(f, f.base, 'one');
    git(f.folder, 'branch', 'loop/F12', f.base);
    git(f.folder, 'checkout', '-q', 'loop/F12');
    const refused = await f.tries.land(f.run, one);
    expect(refused.ok).toBe(false);
    expect(git(f.folder, 'rev-parse', 'loop/F12')).toBe(f.base);
  });
});

describe('what goes wrong', () => {
  test('a name that something else holds is refused, and what is there is left', async () => {
    const f = fixture();
    mkdirSync(join(f.wt, 'loops', 'F12-g1'), { recursive: true });
    const taken = await f.tries.open(f.run, f.base);
    expect(!taken.ok && taken.error).toContain('is not its folder');
    expect(existsSync(join(f.wt, 'loops', 'F12-g1'))).toBe(true);
  });

  test('a worktrees root that refuses is a sentence on open and nothing at close', async () => {
    const refusing = {
      resolve: (name: string) => ok(join('/nowhere', name)),
      lstat: async () => {
        throw new Error('refused');
      },
      stat: async () => undefined,
    } as unknown as RootHandle;
    const f = fixture(undefined, { worktrees: refusing });
    const opened = await f.tries.open(f.run, f.base);
    expect(!opened.ok && opened.error).toContain('could not be made');
    await expect(f.tries.close(f.run)).resolves.toBeUndefined();
  });

  test('a git that cannot start says so instead of throwing', async () => {
    const f = fixture(undefined, {
      spawn: {
        run: async () => {
          throw new Error('no git');
        },
      } as unknown as SpawnPort,
    });
    const opened = await f.tries.open(f.run, f.base);
    expect(opened.ok).toBe(false);
    expect((await f.tries.land(f.run, f.base)).ok).toBe(false);
  });

  test('a folder somebody deleted gives git’s own words at the reset', async () => {
    const f = fixture();
    const folder = await opened(f);
    rmSync(folder.path, { recursive: true, force: true });
    const reset = await folder.reset(1);
    expect(!reset.ok && reset.error).toMatch(/^git \S+ failed/u);
  });
});
