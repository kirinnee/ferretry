/** The folder of an own account on a REAL disk, through the kernel's real roots: whose file is lent, and what makes it refuse. */
import { afterEach, expect, test } from 'bun:test';
import { chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureInternalRootBases, nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { ToolLoginFolders } from '../../../daemon/adapters/credentials/tool-login-folder.ts';
import manifest from '../../../manifest.ts';

const made: string[] = [];
afterEach(async () => {
  for (const home of made.splice(0)) await rm(home, { recursive: true, force: true });
});

async function world() {
  const parent = await mkdtemp(join(tmpdir(), 'tool-login-'));
  made.push(parent);
  const home = join(parent, 'home');
  await mkdir(home, { mode: 0o700 });
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: 'logins' }, ['credentials']);
  const roots = rootsPortFor(
    fs,
    { home, plugin: 'logins', worktrees: join(parent, 'worktrees') },
    ['credentials'],
    () => undefined,
    // Exactly what the manifest declares: a file name that is not in it is never lent.
    { shareCredentials: manifest.permissions?.shareCredentials ?? [] },
  );
  const base = join(home, 'state', 'logins', 'credentials');
  return { folders: new ToolLoginFolders(roots.root('credentials'), roots), base, parent };
}

test('the two files stand in the manifest by their names, no pattern among them', () => {
  const names = manifest.permissions?.shareCredentials ?? [];
  expect(names).toContain('data.sqlite3');
  expect(names).toContain('.refresh.lock');
  expect(names.filter(name => /[*?]/u.test(name))).toEqual([]);
});

test('a new account is an empty folder of its own, for the owner alone, whatever an earlier one of the name left', async () => {
  const w = await world();
  await w.folders.make('kiro', 'work');
  await writeFile(join(w.base, 'kiro.work', 'data.sqlite3'), 'an earlier sign-in', { mode: 0o600 });
  await w.folders.make('kiro', 'work');
  expect(await readdir(join(w.base, 'kiro.work'))).toEqual([]);
  expect((await lstat(join(w.base, 'kiro.work'))).mode & 0o777).toBe(0o700);
});

test('lent: the sign-in and its lock, made empty where there is none, and a sign-in that is there stays word for word', async () => {
  const w = await world();
  const at = join(w.base, 'kiro.work');
  // A copied setup, or a file written by hand, brings a name only: the folder is made at the first asking.
  const first = await w.folders.lend('kiro', 'work');
  expect(Object.keys(first?.files ?? {})).toEqual(['.refresh.lock']);
  expect((await readdir(at)).toSorted()).toEqual(['.refresh.lock', 'data.sqlite3']);
  expect((await lstat(join(at, 'data.sqlite3'))).mode & 0o777).toBe(0o600);
  await writeFile(join(at, 'data.sqlite3'), 'signed in');
  await writeFile(join(at, 'data.sqlite3-journal'), '', { mode: 0o600 });
  expect(await w.folders.lend('kiro', 'work')).toBeDefined();
  expect(await readFile(join(at, 'data.sqlite3'), 'utf8')).toBe('signed in');
});

for (const [what, plant] of [
  [
    'the sign-in is a link to another account’s',
    async (at: string, other: string) => await symlink(join(other, 'data.sqlite3'), join(at, 'data.sqlite3')),
  ],
  [
    'the sign-in has a second name on the disk',
    async (at: string, other: string) => await link(join(other, 'data.sqlite3'), join(at, 'data.sqlite3')),
  ],
  [
    'the lock is a link',
    async (at: string, other: string) => await symlink(join(other, 'data.sqlite3'), join(at, '.refresh.lock')),
  ],
  [
    'a link stands beside the sign-in',
    async (at: string, other: string) => await symlink(join(other, 'data.sqlite3'), join(at, 'data.sqlite3-wal')),
  ],
  ['a folder stands at its name', async (at: string) => await mkdir(join(at, 'data.sqlite3'))],
] as const)
  test(`refused, and nothing is touched: ${what}`, async () => {
    const w = await world();
    await w.folders.lend('kiro', 'other');
    const other = join(w.base, 'kiro.other');
    await writeFile(join(other, 'data.sqlite3'), 'the other sign-in');
    await w.folders.make('kiro', 'work');
    await plant(join(w.base, 'kiro.work'), other);
    expect(await w.folders.lend('kiro', 'work')).toBeUndefined();
    expect(await readFile(join(other, 'data.sqlite3'), 'utf8')).toBe('the other sign-in');
  });

test('the account’s whole folder a link to another one: never lent, and only the link goes, never what it leads to', async () => {
  const w = await world();
  await w.folders.lend('kiro', 'other');
  await writeFile(join(w.base, 'kiro.other', 'data.sqlite3'), 'the other sign-in');
  const plant = async () => await symlink(join(w.base, 'kiro.other'), join(w.base, 'kiro.work'));
  await plant();
  expect(await w.folders.lend('kiro', 'work')).toBeUndefined();
  expect(await w.folders.clear('kiro', 'work')).toBe(true);
  expect(await readdir(w.base)).not.toContain('kiro.work');
  await plant();
  await w.folders.make('kiro', 'work');
  expect((await lstat(join(w.base, 'kiro.work'))).isDirectory()).toBe(true);
  expect(await readdir(join(w.base, 'kiro.work'))).toEqual([]);
  expect(await readFile(join(w.base, 'kiro.other', 'data.sqlite3'), 'utf8')).toBe('the other sign-in');
});

test('removed: exactly its own folder; a link inside goes as a link, and a neighbour stays', async () => {
  const w = await world();
  const outside = join(w.parent, 'outside');
  await writeFile(outside, 'keep me');
  for (const id of ['work', 'work-2']) await w.folders.lend('kiro', id);
  await symlink(outside, join(w.base, 'kiro.work', 'a-link'));
  expect(await w.folders.clear('kiro', 'work')).toBe(true);
  expect((await readdir(w.base)).filter(name => name.startsWith('kiro.'))).toEqual(['kiro.work-2']);
  expect(await readFile(outside, 'utf8')).toBe('keep me');
  expect(await w.folders.clear('kiro', 'work')).toBe(true);
});

test('a folder that cannot be taken away is said to be still there, and it is', async () => {
  const w = await world();
  await w.folders.lend('kiro', 'work');
  await chmod(w.base, 0o500);
  try {
    expect(await w.folders.clear('kiro', 'work')).toBe(false);
  } finally {
    await chmod(w.base, 0o700);
  }
  expect(await readdir(w.base)).toContain('kiro.work');
});

test('a tool that takes no own accounts, and a name that is no plain id, get nothing', async () => {
  const w = await world();
  expect(await w.folders.lend('codex', 'work')).toBeUndefined();
  for (const id of ['../work', 'a.b', 'A', '']) {
    expect(await w.folders.lend('kiro', id)).toBeUndefined();
    expect(await w.folders.clear('kiro', id)).toBe(false);
    await expect(w.folders.make('kiro', id)).rejects.toThrow('plain tool and id');
  }
});
