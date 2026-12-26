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
  symlinkSync,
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
import { triesAdapter } from '../../daemon/adapters/rebuild/tries-adapter.ts';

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
    expect((await one.reset(2)).ok).toBe(true);
    await f.tries.close(f.run);
    await f.tries.close(f.run);
    expect(existsSync(one.path)).toBe(false);
    expect(existsSync(other.path)).toBe(true);
    await f.tries.close({ ...f.run, task: 'F13' });
    expect(leadSnapshot(f.folder)).toEqual(before);
    expect(git(f.folder, 'worktree', 'list', '--porcelain')).not.toContain(f.wt);
    expect(refs(f.folder, 'refs/ferretry/loops/F12')).toEqual([
      'refs/ferretry/loops/F12/g1/base',
      'refs/ferretry/loops/F12/g1/try-1',
    ]);
  });

  test('the next run of the task leaves the older folder as it is; its own close saves what it holds and then takes it away', async () => {
    const f = fixture();
    const old = await opened(f);
    writeFileSync(join(old.path, 'half.txt'), 'work\n');
    const next = await opened(f, { ...f.run, generation: 2 });
    expect(readFileSync(join(old.path, 'half.txt'), 'utf8')).toBe('work\n');
    expect(await f.tries.stands(f.run)).toBe(true);

    expect((await f.tries.close(f.run)).ok).toBe(true);

    expect(await f.tries.stands(f.run)).toBe(false);
    expect(existsSync(next.path)).toBe(true);
    expect(git(f.folder, 'show', 'refs/ferretry/loops/F12/g1/try-end:half.txt')).toBe('work');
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
    expect((await folder.reset(2)).ok).toBe(true);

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
    expect((await folder.reset(2)).ok).toBe(true);
    const saved = git(f.folder, 'rev-parse', 'refs/ferretry/loops/F12/g1/try-1');
    // The crash left the same files standing: the same try is saved again.
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    expect((await folder.reset(2)).ok).toBe(true);
    expect(git(f.folder, 'rev-parse', 'refs/ferretry/loops/F12/g1/try-1')).toBe(saved);
    // Other files under the same number are kept beside it, never over it.
    writeFileSync(join(folder.path, 'y.txt'), 'y\n');
    expect((await folder.reset(2)).ok).toBe(true);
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
    expect(git(f.folder, 'rev-parse', `refs/ferretry/loops/F12/g1/commit/${one}`)).toBe(one);
    expect(git(f.folder, 'rev-parse', branch)).toBe(one);
    expect((await f.tries.land(f.run, two)).ok).toBe(true);
    expect(git(f.folder, 'rev-parse', branch)).toBe(two);
    expect((await f.tries.land(f.run, two)).ok).toBe(true);
    // The branch is already PAST this commit: it is left, and the answer says it stands elsewhere and where the commit is kept.
    expect(await f.tries.land(f.run, one)).toEqual({
      ok: true,
      value: { branch: 'loop/F12', standsElsewhere: { ref: `refs/ferretry/loops/F12/g1/commit/${one}` } },
    });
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
    // It cannot even look at the folder, so it cannot say it was saved: the answer is a sentence and nothing was removed.
    expect((await f.tries.close(f.run)).ok).toBe(false);
    expect(await f.tries.stands(f.run)).toBe(true);
    expect(await f.tries.stands({ ...f.run, task: '../x' })).toBe(false);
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

describe('nothing may be lost in git', () => {
  /** Every blob path kept by any ref of the run. */
  const keptPaths = (folder: string): string[] =>
    refs(folder, 'refs/ferretry/loops/F12').flatMap(ref =>
      git(folder, 'ls-tree', '-r', '--name-only', ref).split('\n'),
    );

  test('a run that ends while its builder works keeps what stood in the folder, and says where', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'half.txt'), 'ninety minutes of work\n');
    git(folder.path, 'add', 'half.txt');
    git(folder.path, 'commit', '-q', '-m', 'half');
    writeFileSync(join(folder.path, 'open.txt'), 'not committed\n');
    const closed = await f.tries.close(f.run);
    expect(closed).toEqual({ ok: true, value: { kept: 'refs/ferretry/loops/F12/g1/try-end' } });
    expect(existsSync(folder.path)).toBe(false);
    expect(keptPaths(f.folder)).toContain('half.txt');
    expect(keptPaths(f.folder)).toContain('open.txt');
    expect(git(f.folder, 'rev-parse', 'refs/ferretry/loops/F12/g1/try-end^')).toBe(f.base);
    // After a crash between the removal and the lead's line the same call answers the same ref.
    expect(await f.tries.close(f.run)).toEqual(closed);
  });

  test('a close with nothing standing there keeps nothing and answers the newest earlier try', async () => {
    const f = fixture();
    const folder = await opened(f);
    expect(await f.tries.close(f.run)).toEqual({ ok: true, value: {} });
    const again = await opened(f);
    writeFileSync(join(again.path, 'x.txt'), 'x\n');
    expect((await again.reset(2)).ok).toBe(true);
    expect(await f.tries.close(f.run)).toEqual({ ok: true, value: { kept: 'refs/ferretry/loops/F12/g1/try-1' } });
    expect(existsSync(folder.path)).toBe(false);
  });

  test('when the save fails the folder stays with all its files, and the answer says why', async () => {
    const real = bunSpawn({ PATH, HOME: '/nonexistent' }, () => undefined, {}, { PATH, HOME: '/nonexistent' });
    const failing = {
      ...real,
      run: async (program: string, args: readonly string[], options?: never) =>
        args.includes('commit-tree')
          ? { exitCode: 1, stdout: '', stderr: 'disk full', timedOut: false }
          : await real.run(program, args, options),
    } as unknown as SpawnPort;
    const f = fixture(undefined, { spawn: failing });
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'half.txt'), 'work\n');
    const closed = await f.tries.close(f.run);
    expect(!closed.ok && closed.error).toContain('the folder stays');
    expect(readFileSync(join(folder.path, 'half.txt'), 'utf8')).toBe('work\n');
  });

  test('a file committed although a rule ignores it is in the one commit', async () => {
    const f = fixture({ 'a.txt': 'a\n', '.gitignore': '*.gen\n' });
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'table.gen'), 'needed\n');
    git(folder.path, 'add', '-f', 'table.gen');
    git(folder.path, 'commit', '-q', '-m', 'table');
    const one = await folder.squash('Build F12');
    const sha = one.ok && one.value.kind === 'commit' ? one.value.sha : '';
    expect(sha).not.toBe('');
    expect(git(f.folder, 'ls-tree', '-r', '--name-only', sha)).toContain('table.gen');
    expect((await folder.reset(2)).ok).toBe(true);
    expect(keptPaths(f.folder)).toContain('table.gen');
  });

  test('a file that was only staged with add -f is in the one commit and is kept, also with a strange name', async () => {
    const f = fixture({ 'a.txt': 'a\n', '.gitignore': '*.gen\n' });
    const folder = await opened(f);
    for (const name of ['table.gen', 'two words é.gen', 'gone.gen']) writeFileSync(join(folder.path, name), 'needed\n');
    git(folder.path, 'add', '-f', 'table.gen', 'two words é.gen', 'gone.gen');
    rmSync(join(folder.path, 'gone.gen'));
    writeFileSync(join(folder.path, 'never-staged.gen'), 'made by a tool\n');
    const one = await folder.squash('Build F12');
    const sha = one.ok && one.value.kind === 'commit' ? one.value.sha : '';
    const names = git(f.folder, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', sha).split('\n');
    expect(names).toEqual(['.gitignore', 'a.txt', 'table.gen', 'two words é.gen']);
    expect((await folder.reset(2)).ok).toBe(true);
    expect(keptPaths(f.folder)).toContain('table.gen');
  });

  test('a merge the builder left half done is saved and does not stop the next round', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'a.txt'), 'one\n');
    git(folder.path, 'stash');
    writeFileSync(join(folder.path, 'a.txt'), 'two\n');
    git(folder.path, 'commit', '-q', '-a', '-m', 'two');
    expect(() => git(folder.path, 'stash', 'apply')).toThrow();
    expect(git(folder.path, 'ls-files', '--unmerged')).not.toBe('');
    expect(await folder.reset(2)).toEqual({ ok: true, value: undefined });
    expect(git(f.folder, 'show', 'refs/ferretry/loops/F12/g1/try-1:a.txt')).toContain('two');
    expect(await folder.leftovers()).toEqual([]);
  });

  test('a reset and a squash never move a branch the builder switched to', async () => {
    const f = fixture();
    const tree = git(f.folder, 'rev-parse', `${f.base}^{tree}`);
    const mine = git(f.folder, 'commit-tree', tree, '-p', f.base, '-m', 'the lead has this only here');
    git(f.folder, 'branch', 'feature', mine);
    const folder = await opened(f);
    git(folder.path, 'switch', '-q', 'feature');
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    expect((await folder.squash('Build F12')).ok).toBe(true);
    expect(git(folder.path, 'branch', '--show-current')).toBe('');
    git(folder.path, 'switch', '-q', 'feature');
    expect((await folder.reset(2)).ok).toBe(true);
    expect(git(f.folder, 'rev-parse', 'refs/heads/feature')).toBe(mine);
    expect(git(folder.path, 'rev-parse', 'HEAD')).toBe(f.base);
  });

  test('another worktree of the project whose folder is away for a moment is still one afterwards', async () => {
    const f = fixture();
    const other = join(f.home, 'other');
    const away = join(f.home, 'away');
    git(f.folder, 'worktree', 'add', '-q', '--detach', other, f.base);
    writeFileSync(join(other, 'y.txt'), 'y\n');
    git(other, 'add', 'y.txt');
    git(other, 'commit', '-q', '-m', 'only here');
    const mine = git(other, 'rev-parse', 'HEAD');
    renameSync(other, away);
    const folder = await opened(f);
    await f.tries.close(f.run);
    await opened(f, { ...f.run, generation: 2 });
    await f.tries.close({ ...f.run, generation: 2 });
    renameSync(away, other);
    expect(existsSync(folder.path)).toBe(false);
    expect(git(other, 'rev-parse', 'HEAD')).toBe(mine);
    expect(git(f.folder, 'worktree', 'list', '--porcelain')).toContain(other);
  });

  test('a folder the loop refused as not its own is still there after the end, and the answer says so', async () => {
    const f = fixture();
    const taken = join(f.wt, 'loops', 'F12-g1');
    mkdirSync(taken, { recursive: true });
    writeFileSync(join(taken, 'note.txt'), 'not ours\n');
    expect((await f.tries.open(f.run, f.base)).ok).toBe(false);
    const closed = await f.tries.close(f.run);
    expect(!closed.ok && closed.error).toContain('left as it is');
    expect(existsSync(join(taken, 'note.txt'))).toBe(true);
  });

  test('an index.lock a killed git left goes when it is older than a minute; a fresh one stays, and nothing is lost', async () => {
    const f = fixture();
    const folder = await opened(f);
    const lock = join(git(folder.path, 'rev-parse', '--absolute-git-dir'), 'index.lock');
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    writeFileSync(lock, '');
    const early = await folder.reset(2);
    expect(!early.ok && early.error).toContain('index.lock');
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(join(folder.path, 'x.txt'))).toBe(true);

    const old = Date.now() / 1000 - 180;
    utimesSync(lock, old, old);
    expect(await folder.reset(2)).toEqual({ ok: true, value: undefined });
    expect(git(f.folder, 'show', 'refs/ferretry/loops/F12/g1/try-1:x.txt')).toBe('x');
    writeFileSync(join(folder.path, 'y.txt'), 'y\n');
    writeFileSync(lock, '');
    const closed = await f.tries.close(f.run);
    expect(closed.ok).toBe(true);
    expect(existsSync(folder.path)).toBe(false);
  });

  test('the try is named after the round it was built in', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    expect((await folder.reset(3)).ok).toBe(true);
    expect(refs(f.folder, 'refs/ferretry/loops/F12/g1/try-*')).toEqual(['refs/ferretry/loops/F12/g1/try-2']);
  });

  test('a run with no folder is closed as done even when the lead’s folder cannot be reached any more', async () => {
    const f = fixture();
    expect(await f.tries.close({ ...f.run, folder: join(f.home, 'archived-lead') })).toEqual({ ok: true, value: {} });
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    expect((await folder.reset(2)).ok).toBe(true);
    await f.tries.close(f.run);
    // The folder is gone, the lead is not reachable: still done, and the repository is not read.
    expect(await f.tries.close({ ...f.run, folder: join(f.home, 'archived-lead') })).toEqual({ ok: true, value: {} });
    // The same folder that stands and cannot be reached is NOT done: nothing could be saved.
    const standing = await opened(f);
    const lost = await f.tries.close({ ...f.run, folder: join(f.home, 'archived-lead') });
    expect(lost.ok).toBe(false);
    expect(existsSync(standing.path)).toBe(true);
  });

  // ── a repository inside the folder: a generator's own `git init`, a clone ────────────────────────────────────────────

  /** A repository of its own at `place`, as a generator leaves one: committed or not, with a file written after that. */
  const generated = (folder: string, place: string, isCommitted: boolean): void => {
    const inner = join(folder, place);
    mkdirSync(join(inner, 'src'), { recursive: true });
    mkdirSync(join(inner, 'node_modules'));
    git(inner, 'init', '-q', '-b', 'main');
    writeFileSync(join(inner, 'page.txt'), 'made\n');
    // Ignored by the project's own rule, and by the generator's: neither is part of a build.
    writeFileSync(join(inner, 'node_modules', 'big.txt'), 'big\n');
    writeFileSync(join(inner, '.gitignore'), '*.local\n');
    writeFileSync(join(inner, 'keys.local'), 'nobody else sees this\n');
    if (isCommitted) {
      git(inner, 'add', 'page.txt');
      git(inner, 'commit', '-q', '-m', 'from the generator');
      writeFileSync(join(inner, 'page.txt'), 'made, then changed\n');
    }
    writeFileSync(join(inner, 'src', 'new.txt'), 'by the builder\n');
  };
  const filesOf = (repo: string, name: string): readonly string[] =>
    git(repo, 'ls-tree', '-r', '--format=%(objecttype) %(path)', name).split('\n');

  test.each([
    ['with a commit of its own', 'app', true],
    ['without any commit', 'app', false],
    ['two folders deep', 'app/site', true],
  ])(
    'the files of a repository started inside the folder are in the one commit, not the ignored ones: %s',
    async (_name, place, isCommitted) => {
      const f = fixture();
      const folder = await opened(f);
      generated(folder.path, place, isCommitted);

      const made = await folder.squash('The page');

      if (!made.ok || made.value.kind !== 'commit') throw new Error(JSON.stringify(made));
      expect(filesOf(f.folder, made.value.sha)).toEqual([
        'blob .gitignore',
        'blob a.txt',
        `blob ${place}/.gitignore`,
        `blob ${place}/page.txt`,
        `blob ${place}/src/new.txt`,
        'blob src/b.txt',
      ]);
      expect(git(f.folder, 'show', `${made.value.sha}:${place}/page.txt`)).toBe(
        isCommitted ? 'made, then changed' : 'made',
      );
      // Asked again it is the same commit, and nothing of ours is left behind in the folder's git.
      expect(await folder.squash('The page')).toEqual(made);
      const dir = git(folder.path, 'rev-parse', '--absolute-git-dir');
      expect(readdirSync(dir).filter(name => name.startsWith('fy-loop-index-'))).toEqual([]);
    },
  );

  test('they are in it too when the builder committed the link itself, and when one repository stands in another', async () => {
    const f = fixture();
    const folder = await opened(f);
    generated(folder.path, 'app', true);
    git(folder.path, 'add', 'app');
    git(folder.path, 'commit', '-q', '-m', 'the builder commits a link');
    generated(folder.path, 'app/packages/ui', false);

    const made = await folder.squash('The page');

    if (!made.ok || made.value.kind !== 'commit') throw new Error(JSON.stringify(made));
    expect(filesOf(f.folder, made.value.sha)).toEqual([
      'blob .gitignore',
      'blob a.txt',
      'blob app/.gitignore',
      'blob app/packages/ui/.gitignore',
      'blob app/packages/ui/page.txt',
      'blob app/packages/ui/src/new.txt',
      'blob app/page.txt',
      'blob app/src/new.txt',
      'blob src/b.txt',
    ]);
  });

  test('a run that ends keeps them before its folder goes', async () => {
    const f = fixture();
    const folder = await opened(f);
    generated(folder.path, 'app', true);

    const closed = await f.tries.close(f.run);

    if (!closed.ok) throw new Error(closed.error);
    expect(existsSync(folder.path)).toBe(false);
    expect(git(f.folder, 'show', `${closed.value.kept ?? ''}:app/src/new.txt`)).toBe('by the builder');
  });

  test('a reset keeps them in the saved try and takes them out of the next build', async () => {
    const f = fixture();
    const folder = await opened(f);
    generated(folder.path, 'app', true);

    expect((await folder.reset(2)).ok).toBe(true);

    expect(git(f.folder, 'show', 'refs/ferretry/loops/F12/g1/try-1:app/src/new.txt')).toBe('by the builder');
    expect(await folder.squash('Round 2 changed nothing')).toEqual({ ok: true, value: { kind: 'nothing-changed' } });
  });

  test('a sub-module the project declares stays the link it is', async () => {
    const f = fixture();
    const library = join(f.home, 'library');
    mkdirSync(library);
    git(library, 'init', '-q', '-b', 'main');
    writeFileSync(join(library, 'lib.txt'), 'lib\n');
    git(library, 'add', '.');
    git(library, 'commit', '-q', '-m', 'lib');
    git(f.folder, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'lib');
    git(f.folder, 'commit', '-q', '-m', 'with a sub-module');
    const base = git(f.folder, 'rev-parse', 'HEAD');
    const opening = await f.tries.open(f.run, base);
    if (!opening.ok) throw new Error(opening.error);
    git(opening.value.path, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init');
    writeFileSync(join(opening.value.path, 'x.txt'), 'x\n');

    const made = await opening.value.squash('One file');

    if (!made.ok || made.value.kind !== 'commit') throw new Error(JSON.stringify(made));
    expect(filesOf(f.folder, made.value.sha)).toEqual([
      'blob .gitignore',
      'blob .gitmodules',
      'blob a.txt',
      'commit lib',
      'blob src/b.txt',
      'blob x.txt',
    ]);
  });

  /** `base` with a sub-module of its own at `lib`, fetched in the loop's folder. */
  const withModule = async () => {
    const f = fixture();
    const library = join(f.home, 'library');
    mkdirSync(library);
    git(library, 'init', '-q', '-b', 'main');
    writeFileSync(join(library, 'lib.txt'), 'lib\n');
    git(library, 'add', '.');
    git(library, 'commit', '-q', '-m', 'lib');
    git(f.folder, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'lib');
    git(f.folder, 'commit', '-q', '-m', 'with a sub-module');
    const base = git(f.folder, 'rev-parse', 'HEAD');
    const folder = await opened({ ...f, base });
    git(folder.path, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init');
    return { f, base, library, folder, lib: join(folder.path, 'lib') };
  };

  test.each([
    ['a changed file', (lib: string) => writeFileSync(join(lib, 'lib.txt'), 'work\n'), 'were changed'],
    ['a new file', (lib: string) => writeFileSync(join(lib, 'new.txt'), 'work\n'), 'were changed'],
    [
      'a commit nobody else has',
      (lib: string) => {
        writeFileSync(join(lib, 'new.txt'), 'work\n');
        git(lib, 'add', '.');
        git(lib, 'commit', '-q', '-m', 'work');
      },
      'a commit that is only here',
    ],
    ['its git deleted', (lib: string) => rmSync(join(lib, '.git')), 'no git of its own'],
  ])('work inside a sub-module is never lost in silence, and the folder stays: %s', async (_name, change, why) => {
    const { f, folder, lib } = await withModule();
    change(lib);

    for (const answer of [await folder.squash('Work'), await folder.reset(2), await f.tries.close(f.run)]) {
      if (answer.ok) throw new Error(JSON.stringify(answer));
      expect(answer.error).toContain('the sub-module lib');
      expect(answer.error).toContain(why);
      expect(answer.error).toContain('push that work to its own project');
    }
    expect(existsSync(lib)).toBe(true);
  });

  test('a sub-module moved to a newer commit of its project is a change of the link, and a reset puts it back', async () => {
    const { f, base, library, folder, lib } = await withModule();
    writeFileSync(join(library, 'two.txt'), 'two\n');
    git(library, 'add', '.');
    git(library, 'commit', '-q', '-m', 'two');
    git(lib, '-c', 'protocol.file.allow=always', 'fetch', '-q');
    git(lib, 'checkout', '-q', '--detach', 'origin/main');

    const made = await folder.squash('Newer');

    if (!made.ok || made.value.kind !== 'commit') throw new Error(JSON.stringify(made));
    expect(git(f.folder, 'rev-parse', `${made.value.sha}:lib`)).toBe(git(library, 'rev-parse', 'HEAD'));
    expect((await folder.reset(2)).ok).toBe(true);
    expect(git(lib, 'rev-parse', 'HEAD')).toBe(git(f.folder, 'rev-parse', `${base}:lib`));
    expect(await folder.squash('Nothing')).toEqual({ ok: true, value: { kind: 'nothing-changed' } });
  });

  /** A project, and a folder the builder makes in it: with a git of its own, or as an ordinary one. */
  const builtWith = async (own: boolean, project: Record<string, string>, place: string, rules?: string) => {
    const f = fixture(project);
    if (rules !== undefined) {
      mkdirSync(join(f.home, '.config', 'git'), { recursive: true });
      writeFileSync(join(f.home, '.config', 'git', 'ignore'), rules);
    }
    const folder = await opened(f);
    const at = join(folder.path, place);
    for (const name of ['page.txt', '.env', 'lib/work.ts', 'node_modules/big.js', 'dist/out.js', 'keys.local']) {
      mkdirSync(join(at, name, '..'), { recursive: true });
      writeFileSync(join(at, name), name);
    }
    writeFileSync(join(at, '.gitignore'), '*.local\ndist\n');
    if (own) git(at, 'init', '-q', '-b', 'main');
    return { f, folder };
  };

  test.each([
    [
      'a rule for the top only',
      { '.gitignore': '/lib\nnode_modules\n' },
      'app',
      undefined,
      'app/lib/work.ts',
      undefined,
    ],
    ['a rule with a path', { '.gitignore': 'app/.env\nnode_modules\n' }, 'app', undefined, undefined, 'app/.env'],
    ['a rule file on the way', { 'apps/.gitignore': '.env\n' }, 'apps/site', undefined, undefined, 'apps/site/.env'],
    ['the rules of the owner', { 'a.txt': 'a\n' }, 'app', '.env\n', undefined, 'app/.env'],
  ])(
    'a repository inside is ignored and taken like an ordinary folder: %s',
    async (_name, project, place, rules, isIn, isOut) => {
      const files = async (own: boolean): Promise<readonly string[]> => {
        const { f, folder } = await builtWith(own, project, place, rules);
        const made = await folder.squash('The page');
        if (!made.ok || made.value.kind !== 'commit') throw new Error(JSON.stringify(made));
        return filesOf(f.folder, made.value.sha);
      };

      const own = await files(true);

      expect(own).toEqual(await files(false));
      expect(own).toContain(`blob ${place}/page.txt`);
      if (isIn !== undefined) expect(own).toContain(`blob ${isIn}`);
      if (isOut !== undefined) expect(own).not.toContain(`blob ${isOut}`);
    },
  );

  test('a reset leaves the same with and without a git inside, and nothing only a new rule hid is in the next build', async () => {
    const left = async (own: boolean): Promise<readonly string[]> => {
      const { folder } = await builtWith(own, { '.gitignore': 'node_modules\n' }, 'app');
      expect((await folder.reset(2)).ok).toBe(true);
      expect(await folder.squash('Nothing')).toEqual({ ok: true, value: { kind: 'nothing-changed' } });
      return (await readdir(folder.path, { recursive: true })).toSorted();
    };

    const own = await left(true);

    expect(own).toEqual(await left(false));
    expect(own).toContain('app/node_modules/big.js');
  });

  test('the files are in it when the builder committed the link and then deleted the inner git', async () => {
    const f = fixture();
    const folder = await opened(f);
    generated(folder.path, 'app', true);
    git(folder.path, 'add', 'app');
    git(folder.path, 'commit', '-q', '-m', 'the builder commits a link');
    rmSync(join(folder.path, 'app', '.git'), { recursive: true });
    // Git itself says that nothing is left to commit.
    expect(git(folder.path, 'status', '--porcelain')).toBe('');

    const made = await folder.squash('The page');

    if (!made.ok || made.value.kind !== 'commit') throw new Error(JSON.stringify(made));
    expect(filesOf(f.folder, made.value.sha)).toContain('blob app/src/new.txt');
    expect(filesOf(f.folder, made.value.sha)).not.toContain('commit app');
  });

  test('a link that became a symlink to a repository elsewhere brings no file from there', async () => {
    const f = fixture();
    const folder = await opened(f);
    generated(folder.path, 'app', true);
    git(folder.path, 'add', 'app');
    git(folder.path, 'commit', '-q', '-m', 'the builder commits a link');
    rmSync(join(folder.path, 'app'), { recursive: true });
    generated(f.home, 'elsewhere', true);
    symlinkSync(join(f.home, 'elsewhere'), join(folder.path, 'app'));

    const made = await folder.squash('The page');

    if (!made.ok || made.value.kind !== 'commit') throw new Error(JSON.stringify(made));
    expect(filesOf(f.folder, made.value.sha)).toEqual(['blob .gitignore', 'blob a.txt', 'blob app', 'blob src/b.txt']);
  });

  test('the commit says which folder was a repository, and that its history is not kept', async () => {
    const f = fixture();
    const folder = await opened(f);
    generated(folder.path, 'app', true);

    const made = await folder.squash('The page');

    if (!made.ok || made.value.kind !== 'commit') throw new Error(JSON.stringify(made));
    expect(git(f.folder, 'log', '-1', '--format=%B', made.value.sha)).toBe(
      'The page\n\nThe files of app, a git repository of its own, are here as files; its history is not kept.',
    );
  });
});
