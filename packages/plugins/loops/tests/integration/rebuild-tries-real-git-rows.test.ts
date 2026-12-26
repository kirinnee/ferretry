/**
 * Tries in git over the kernel's REAL spawn, the cases the long file beside this one does not reach: a run that lost the note of the
 * commit it began on, the id of what stands in a folder, git that answers with no words, and a shell that cannot do its small jobs.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { err, ok } from '@ferretry/std';
import { triesAdapter } from '../../daemon/adapters/rebuild/tries-adapter.ts';
import type { TryFolder, TryRun } from '../../daemon/lib/rebuild/ports.ts';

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

/** The real spawn, except that what `change` answers for a program and its script is made up. */
type Change = (program: string, args: readonly string[]) => Promise<unknown> | undefined;

function fixture(change?: Change) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fy-tries-rows-')));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const folder = join(home, 'lead');
  mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'main');
  writeFileSync(join(folder, 'a.txt'), 'a\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-q', '-m', 'base');
  const base = git(folder, 'rev-parse', 'HEAD');
  const wt = join(home, 'wt');
  mkdirSync(wt);
  const real = bunSpawn({ PATH, HOME: home }, () => undefined, {}, { PATH, HOME: home });
  const spawn = Object.create(real, {
    run: {
      value: async (program: string, args: readonly string[], options: never) =>
        (await change?.(program, args)) ?? (await real.run(program, args, options)),
    },
  }) as SpawnPort;
  const tries = triesAdapter({
    spawn,
    clock: { ...systemClock(), nowMs: () => 1_800_000_000_000 },
    work: () => rootOf(folder),
    worktrees: () => rootOf(wt),
    placement: () => ({ place: async (_ferret: string, argv: readonly string[]) => ok(argv) }) as never,
  });
  const run: TryRun = { task: 'F12', generation: 1, lead: 'fy-lead', folder };
  return { home, wt, folder, base, tries, run };
}

const opened = async (f: ReturnType<typeof fixture>): Promise<TryFolder> => {
  const folder = await f.tries.open(f.run, f.base);
  if (!folder.ok) throw new Error(folder.error);
  return folder.value;
};

/** A repository of its own inside the folder, as a generator leaves one. */
const generated = (folder: string): void => {
  const inner = join(folder, 'app');
  mkdirSync(inner, { recursive: true });
  git(inner, 'init', '-q', '-b', 'main');
  writeFileSync(join(inner, 'page.txt'), 'made\n');
  git(inner, 'add', 'page.txt');
  git(inner, 'commit', '-q', '-m', 'from the generator');
};

describe('a run that lost the note of the commit it began on', () => {
  test('is closed all the same: what stood in its folder is kept on the commit where it and the lead’s folder part ways', async () => {
    const f = fixture();
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    git(f.folder, 'update-ref', '-d', 'refs/ferretry/loops/F12/g1/base');

    const closed = await f.tries.close(f.run);

    if (!closed.ok) throw new Error(closed.error);
    expect(git(f.folder, 'show', `${closed.value.kept ?? ''}:x.txt`)).toBe('x');
  });
});

describe('the id of what stands in a folder', () => {
  test('is the same for the same files and another for a new change', async () => {
    const f = fixture();
    const folder = await opened(f);
    const first = await folder.snapshot();
    expect(await folder.snapshot()).toEqual(first);
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');

    const second = await folder.snapshot();

    expect(first.ok && second.ok && first.value !== second.value).toBe(true);
  });
});

describe('git that answers with no words', () => {
  test('is named as that in the sentence, not left empty', async () => {
    const f = fixture(async (program, args) =>
      program === 'git' && args.includes('worktree')
        ? { exitCode: 1, signal: null, stdout: '', stderr: '' }
        : undefined,
    );

    const made = await f.tries.open(f.run, f.base);

    expect(!made.ok && made.error).toContain('no words');
  });
});

describe('git that cannot list the new files of a folder', () => {
  test('stops the save with that sentence, and the folder keeps every file', async () => {
    let broken = false;
    const f = fixture(async (program, args) =>
      broken && program === 'git' && args.includes('--others')
        ? { exitCode: 128, signal: null, stdout: '', stderr: 'fatal: cannot read the folder\n' }
        : undefined,
    );
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');
    broken = true;

    const reset = await folder.reset(2);

    expect(reset).toEqual(err('the new files could not be listed (git: fatal: cannot read the folder)'));
    expect(await Bun.file(join(folder.path, 'x.txt')).text()).toBe('x\n');
  });
});

describe('a shell that cannot do its small jobs', () => {
  test('does not stop a snapshot because a file of its own stays (it is met again by the next look)', async () => {
    const f = fixture(async (program, args) =>
      program === 'sh' && /rm -f|find /u.test(String(args[1]))
        ? await Promise.reject(new Error('no shell'))
        : undefined,
    );
    const folder = await opened(f);
    writeFileSync(join(folder.path, 'x.txt'), 'x\n');

    expect((await folder.snapshot()).ok).toBe(true);
  });

  test('says which folder could not be read when it cannot tell whether a repository inside holds files', async () => {
    for (const how of ['throws', 'fails'] as const) {
      const f = fixture(async (program, args) => {
        if (program !== 'sh' || !String(args[1]).includes('ls -A')) return undefined;
        if (how === 'throws') throw new Error('no shell');
        return { exitCode: 2, signal: null, stdout: '', stderr: 'cannot list\n' };
      });
      const folder = await opened(f);
      generated(folder.path);
      git(folder.path, 'add', 'app');
      git(folder.path, 'commit', '-q', '-m', 'the builder commits a link');

      const made = await folder.squash('The page');

      expect(!made.ok && made.error, how).toContain('could not be read');
    }
  });

  test('says the git of a folder could not be taken away when it cannot be, and does not go on for ever', async () => {
    const f = fixture(async (program, args) =>
      program === 'sh' && String(args[1]).includes('rm -rf') ? await Promise.reject(new Error('no shell')) : undefined,
    );
    const folder = await opened(f);
    generated(folder.path);

    const reset = await folder.reset(2);

    expect(!reset.ok && reset.error).toContain('could not be taken away');
  });
});
