import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnResult } from '@ferretry/kernel/contract';
import { diskRoot } from '@ferretry/kernel/testing';
import { GitChangeRead, parseNumstat } from '../../../daemon/adapters/change-read.ts';

/** What was really changed in a folder since a moment, over a real git and a real disk. The task began at T; "before" and "after" are an hour away. */
const BEFORE = '2026-12-24T17:00:00Z';
const T = '2026-12-24T18:00:00.000Z';
const AFTER = '2026-12-24T19:00:00Z';

let parent = '';
beforeAll(async () => {
  parent = await realpath(await mkdtemp(join(tmpdir(), 'fy-change-read-')));
});
afterAll(async () => {
  await rm(parent, { recursive: true, force: true });
});

const run = async (
  program: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<SpawnResult> => {
  const child = Bun.spawn([program, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '', ...env },
  });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { stdout, stderr, exitCode: await child.exited, signal: null };
};
const spawn = {
  run: async (
    program: string,
    args: readonly string[],
    options?: { readonly env?: Readonly<Record<string, string>> },
  ) => await run(program, args, options?.env),
};

let made = 0;
/** A folder of its own with a repository in it, one commit older than the task, and the reader over it. */
const folderWith = async (options: { readonly git?: boolean; readonly first?: boolean } = {}) => {
  made += 1;
  const { root, folder } = await diskRoot(join(parent, String(made)));
  const git = async (at: string, ...args: readonly string[]): Promise<string> => {
    const done = await run('git', ['-C', folder, ...args], {
      HOME: parent,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.test',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.test',
      GIT_AUTHOR_DATE: at,
      GIT_COMMITTER_DATE: at,
    });
    if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${done.stderr}`);
    return done.stdout.trim();
  };
  const write = async (path: string, text: string, at = AFTER): Promise<void> => {
    await mkdir(join(folder, path, '..'), { recursive: true });
    await writeFile(join(folder, path), text);
    await utimes(join(folder, path), new Date(at), new Date(at));
  };
  const commit = async (at: string, message: string): Promise<string> => {
    await git(at, 'add', '-A');
    await git(at, 'commit', '-q', '-m', message);
    return await git(at, 'rev-parse', 'HEAD');
  };
  if (options.git !== false) {
    await git(BEFORE, 'init', '-q', '-b', 'main');
    if (options.first !== false) {
      await write('src/badge.ts', 'one\ntwo\nthree\n', BEFORE);
      await commit(BEFORE, 'before the task');
    }
  }
  const read = async (linked: readonly string[] = [], counted = false) =>
    await new GitChangeRead(spawn as never).read(folder, T, linked, root, counted);
  return { folder, git, write, commit, read };
};

describe('the real change of a folder since a task began', () => {
  test('counts the commits made since, together, and never the older ones', async () => {
    const world = await folderWith();
    expect(await world.read()).toEqual({ kind: 'read', commits: [], files: [], uncommitted: [], others: [] });
    await world.write('src/badge.ts', 'one\nTWO\nthree\n');
    const first = await world.commit(AFTER, 'one line');
    await world.write('src/new name.ts', 'a\nb\n');
    const second = await world.commit(AFTER, 'a new file');
    expect(await world.read()).toEqual({
      kind: 'read',
      commits: [first, second],
      files: [
        { path: 'src/badge.ts', lines: 2 },
        { path: 'src/new name.ts', lines: 2 },
      ],
      uncommitted: [],
      others: [],
    });
  });

  test('counts the lines of what is not committed only when asked: changed, staged, new, and never an older edit', async () => {
    const world = await folderWith();
    await world.write('src/old.ts', 'x\n'.repeat(50), BEFORE);
    await world.write('src/badge.ts', 'one\nTWO\nthree\n');
    await world.write('src/new name.ts', 'a\nb\n');
    await world.write('src/staged.ts', 'a\nb\nc\n');
    await world.git(AFTER, 'add', 'src/staged.ts');
    await world.write('src/empty.ts', '');
    expect(await world.read()).not.toHaveProperty('loose');
    const change = await world.read([], true);
    if (change.kind !== 'read') throw new Error(change.kind);
    expect([...(change.loose ?? [])].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'src/badge.ts', lines: 2 },
      { path: 'src/empty.ts', lines: 0 },
      { path: 'src/new name.ts', lines: 2 },
      { path: 'src/staged.ts', lines: 3 },
    ]);
  });

  test('counts a file that was deleted since and is not committed, and never one that was gone before', async () => {
    const world = await folderWith();
    await world.write('kept/a.ts', 'a\nb\n', BEFORE);
    await world.write('old/b.ts', 'a\n', BEFORE);
    await world.write('old/c.ts', 'a\n', BEFORE);
    await world.write('all/d.ts', 'a\nb\nc\n', BEFORE);
    await world.commit(BEFORE, 'more files');
    await rm(join(world.folder, 'kept/a.ts'));
    await utimes(join(world.folder, 'kept'), new Date(AFTER), new Date(AFTER));
    await rm(join(world.folder, 'old/b.ts'));
    await utimes(join(world.folder, 'old'), new Date(BEFORE), new Date(BEFORE));
    await rm(join(world.folder, 'all'), { recursive: true });
    const change = await world.read([], true);
    if (change.kind !== 'read') throw new Error(change.kind);
    expect([...(change.loose ?? [])].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'all/d.ts', lines: 3 },
      { path: 'kept/a.ts', lines: 2 },
    ]);
    expect([...(change.gone ?? [])].sort()).toEqual(['all/d.ts', 'kept/a.ts']);
  });

  test('names a file its commits deleted, and none that was renamed or put back', async () => {
    const world = await folderWith();
    for (const name of ['gone', 'moved', 'back']) await world.write(`src/${name}.ts`, `${name}\n`.repeat(9), BEFORE);
    await world.commit(BEFORE, 'more files');
    await rm(join(world.folder, 'src/gone.ts'));
    await rm(join(world.folder, 'src/back.ts'));
    await rename(join(world.folder, 'src/moved.ts'), join(world.folder, 'src/new-place.ts'));
    await world.commit(AFTER, 'away with them');
    await world.write('src/back.ts', 'back\n');
    await world.commit(AFTER, 'and back');
    const change = await world.read([], true);
    if (change.kind !== 'read') throw new Error(change.kind);
    expect(change.gone).toEqual(['src/gone.ts']);
  });

  test('counts new files in a repository with no commit yet, and names every one of very many', async () => {
    const world = await folderWith({ first: false });
    for (let at = 0; at < 22; at += 1) await world.write(`src/f${String(at).padStart(2, '0')}.ts`, 'a\n');
    const change = await world.read([], true);
    if (change.kind !== 'read') throw new Error(change.kind);
    expect(change.loose).toHaveLength(22);
    expect(change.loose?.reduce((sum, file) => sum + file.lines, 0)).toBe(20);
  });

  test('does not count what a pull brought in between, and still counts the work on both sides of it', async () => {
    const world = await folderWith();
    const other = join(parent, `${String(made)}-other`);
    await run('git', ['clone', '-q', world.folder, other]);
    await writeFile(join(other, 'theirs.ts'), 'x\n'.repeat(40));
    await world.git(AFTER, '-C', other, 'add', '-A');
    await world.git(AFTER, '-C', other, 'commit', '-q', '-m', 'theirs');
    await world.write('src/badge.ts', 'one\nTWO\nthree\n');
    const mine = await world.commit(AFTER, 'mine');
    await world.git(AFTER, 'pull', '-q', '--no-rebase', '--no-edit', other, 'main');
    await world.write('src/badge.ts', 'one\nTWO\nthree and more\n');
    const again = await world.commit(AFTER, 'mine again');
    const change = await world.read();
    expect(change).toMatchObject({
      kind: 'read',
      commits: [mine, again],
      files: [{ path: 'src/badge.ts', lines: 4 }],
    });
  });

  test('takes an amended commit once, a reverted pair as two, and a renamed file by both names', async () => {
    const world = await folderWith();
    await world.write('a.ts', 'a\n');
    await world.commit(AFTER, 'first try');
    await world.write('a.ts', 'a\nb\n');
    await world.git(AFTER, 'add', '-A');
    await world.git(AFTER, 'commit', '-q', '--amend', '--no-edit');
    const amended = await world.git(AFTER, 'rev-parse', 'HEAD');
    expect(await world.read()).toMatchObject({ commits: [amended], files: [{ path: 'a.ts', lines: 2 }] });

    await rename(join(world.folder, 'src/badge.ts'), join(world.folder, 'src/label.ts'));
    await world.commit(AFTER, 'rename');
    const renamed = await world.read();
    expect(renamed.kind === 'read' ? renamed.files : []).toContainEqual({
      path: 'src/label.ts',
      from: 'src/badge.ts',
      lines: 0,
    });
    await world.git(AFTER, 'revert', '--no-edit', 'HEAD');
    const reverted = await world.read();
    expect(reverted.kind === 'read' ? reverted.commits.length : 0).toBe(3);
  });

  test('counts work made on a branch and merged here by hand', async () => {
    const world = await folderWith();
    await world.git(AFTER, 'checkout', '-q', '-b', 'side');
    await world.write('b.ts', 'b\n');
    const side = await world.commit(AFTER, 'on the side');
    await world.git(AFTER, 'checkout', '-q', 'main');
    await world.git(AFTER, 'merge', '-q', '--no-ff', '--no-edit', 'side');
    expect(await world.read()).toMatchObject({ commits: [side], files: [{ path: 'b.ts', lines: 1 }] });
  });

  test('leaves out a merge with conflicts that brought other people’s work, and counts one of a side branch', async () => {
    const world = await folderWith();
    const other = join(parent, `${String(made)}-theirs`);
    await run('git', ['clone', '-q', world.folder, other]);
    await writeFile(join(other, 'src/badge.ts'), 'THEIRS\ntwo\nthree\n');
    await world.git(AFTER, '-C', other, 'commit', '-q', '-am', 'theirs');
    await world.write('src/badge.ts', 'MINE\ntwo\nthree\n');
    const mine = await world.commit(AFTER, 'mine');
    await expect(world.git(AFTER, 'pull', '-q', '--no-rebase', '--no-edit', other, 'main')).rejects.toThrow();
    await world.write('src/badge.ts', 'BOTH\ntwo\nthree\n');
    await world.git(AFTER, 'add', '-A');
    await world.git(AFTER, 'commit', '-q', '--no-edit');
    expect(await world.read()).toMatchObject({ commits: [mine], files: [{ path: 'src/badge.ts', lines: 2 }] });
  });

  test('counts only the linked commits when some are linked, and names the rest', async () => {
    const world = await folderWith();
    await world.write('a.ts', 'a\n');
    const mine = await world.commit(AFTER, 'mine');
    await world.write('b.ts', 'b\n');
    const other = await world.commit(AFTER, 'somebody else in this folder');
    expect(await world.read([mine.slice(0, 10), 'ffffffffff'])).toMatchObject({
      commits: [mine],
      files: [{ path: 'a.ts', lines: 1 }],
      others: [other],
    });
  });

  test('names a file edited since and not committed, never one that was already changed before the task began', async () => {
    const world = await folderWith();
    await world.write('src/badge.ts', 'old edit of somebody\n', BEFORE);
    await world.write('src/new.ts', 'x\n');
    expect(await world.read()).toMatchObject({ commits: [], uncommitted: ['src/new.ts'] });
  });

  test('names a file whose time cannot be read: not known is never "nothing changed"', async () => {
    const world = await folderWith();
    await world.write('src/new.ts', 'x\n', BEFORE);
    const blind = { resolve: () => ({ ok: false }), lstat: async () => undefined } as never;
    const read = await new GitChangeRead(spawn as never).read(world.folder, T, [], blind);
    expect(read).toMatchObject({ commits: [], uncommitted: ['src/new.ts'] });
  });

  test('says there is no git only where git says so, and reads a repository with no commit yet', async () => {
    expect(await (await folderWith({ git: false })).read()).toMatchObject({ kind: 'unread', lacks: 'git' });
    const empty = await folderWith({ first: false });
    await empty.write('a.ts', 'a\n');
    expect(await empty.read()).toMatchObject({ kind: 'read', commits: [], uncommitted: ['a.ts'] });
    const first = await empty.commit(AFTER, 'the very first');
    expect(await empty.read()).toMatchObject({ commits: [first], files: [{ path: 'a.ts', lines: 1 }] });
    const broken = await folderWith();
    await writeFile(join(broken.folder, '.git/config'), '[core\n');
    expect(await broken.read()).toMatchObject({ kind: 'unread', lacks: 'folder' });
  });

  test('says that a folder with no files of its own, or no log, shows nothing: never that nothing changed', async () => {
    const bare = await folderWith({ git: false });
    await bare.git(BEFORE, 'init', '-q', '--bare');
    expect(await bare.read()).toMatchObject({ kind: 'unread', lacks: 'log', why: 'the folder is not a working copy' });
    const silent = await folderWith();
    await rm(join(silent.folder, '.git/logs'), { recursive: true });
    expect(await silent.read()).toMatchObject({ kind: 'unread', lacks: 'log', why: 'git keeps no log of this folder' });
  });

  test('says that it cannot name the change when far too much happened, by the log or by the commits', async () => {
    const world = await folderWith();
    const sha = await world.git(AFTER, 'rev-parse', 'HEAD');
    const at = String(Date.parse(AFTER) / 1000);
    const files = { resolve: () => ({ ok: false }), lstat: async () => undefined } as never;
    const reader = (say: (args: readonly string[]) => string | undefined) =>
      new GitChangeRead({
        run: async (program: string, args: readonly string[], options: { env?: Readonly<Record<string, string>> }) => {
          const stdout = say(args);
          return stdout === undefined
            ? await run(program, args, options.env)
            : { stdout, stderr: '', exitCode: 0, signal: null };
        },
      } as never);
    const line = `${sha}\0HEAD@{${at}}\0commit: one more\0${at}\n`;
    const busy = reader(args => (args.includes('-g') ? line.repeat(400) : undefined));
    expect(await busy.read(world.folder, T, [], files)).toMatchObject({
      kind: 'unread',
      why: 'too much happened in this folder since the task began',
    });
    const names = Array.from({ length: 51 }, (_, index) => String(index).padStart(40, 'a'));
    const many = reader(args => args.at(-1)?.match(/^(a+[0-9]+)\^\{commit\}$/u)?.[1]);
    expect(await many.read(world.folder, T, names, files)).toMatchObject({
      kind: 'unread',
      lacks: 'log',
      why: '51 commits were made since the task began',
    });
  });

  test('says "not now" when git takes too long or cannot start, and nothing about the change', async () => {
    const files = { resolve: () => ({ ok: false }), lstat: async () => undefined } as never;
    const reader = (answer: () => Promise<unknown>) => new GitChangeRead({ run: answer } as never);
    const slow = reader(async () => ({ stdout: '', stderr: '', exitCode: null, signal: 'SIGTERM' }));
    expect(await slow.read('/x', T, [], files)).toEqual({ kind: 'later', why: 'git took too long' });
    const missing = reader(async () => {
      throw new Error('no git here');
    });
    expect(await missing.read('/x', T, [], files)).toMatchObject({ kind: 'later' });
  });
});

test('the size of a binary file is no lines, and its name is kept', () => {
  expect(parseNumstat('-\t-\tpicture.png\x003\t1\tb.ts\x00')).toEqual([
    { path: 'picture.png', lines: 0 },
    { path: 'b.ts', lines: 4 },
  ]);
});
