import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallContext, KernelPorts } from '@ferretry/kernel/contract';
import { kernelFolders } from '../../../daemon/adapters/folders.ts';
import { moveRoute } from '../../../daemon/features/repos/move.ts';
import { fakeMachine, listingBrowser, registryOver } from '../../unit/daemon/support.ts';

const git = (args: readonly string[]) => {
  const done = Bun.spawnSync(['git', ...args], {
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  return { exitCode: done.exitCode, stdout: done.stdout.toString(), stderr: done.stderr.toString(), signal: null };
};
const init = (path: string) => {
  for (const args of [
    ['init', path],
    [
      '-C',
      path,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'Start',
    ],
  ]) {
    expect(git(args).exitCode).toBe(0);
  }
};
const machine = () => {
  const calls: readonly string[][] = [];
  const folders = kernelFolders({
    spawn: {
      run: async (_program: string, args: string[]) => {
        (calls as string[][]).push(args);
        return git(args);
      },
    },
    roots: {
      root: (_name: string, scope: { subfolder: string }) => ({
        resolve: (rel: string) => ({ ok: true, value: join(scope.subfolder, rel) }),
        readText: async (path: string) => readFile(path, 'utf8'),
      }),
    },
    paths: { home: () => '/home/test' },
  } as unknown as Pick<KernelPorts, 'roots' | 'spawn' | 'paths'>);
  return { folders, calls };
};

describe('folder moves report real Git worktrees without changing links', () => {
  test('the move reports real worktrees of both clones when the scan groups their remote', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'project-report-'));
    try {
      const old = join(temp, 'old');
      const next = join(temp, 'next');
      const first = join(old, 'first');
      const second = join(old, 'second');
      init(first);
      expect(git(['clone', first, second]).exitCode).toBe(0);
      expect(git(['-C', second, 'remote', 'remove', 'origin']).exitCode).toBe(0);
      const worktrees = [join(temp, 'first-linked'), join(temp, 'second-linked')];
      for (const [index, root] of [first, second].entries()) {
        expect(git(['-C', root, 'remote', 'add', 'origin', 'https://github.com/o/shared']).exitCode).toBe(0);
        expect(git(['-C', root, 'worktree', 'add', '-b', 'feature', worktrees[index] as string]).exitCode).toBe(0);
      }
      const links = await Promise.all(worktrees.map(path => readFile(join(path, '.git'), 'utf8')));
      const over = registryOver(fakeMachine([old, next], {}, [], { home: temp }));
      const registered = await over.registry.register({ kind: 'existing-folder', path: old });
      if (!registered.ok) throw new Error('registration failed');
      const id = registered.value.id;
      await over.registry.recordRepos(
        id,
        [{ path: 'first', remote: 'https://github.com/o/shared', checkouts: 2 }],
        true,
      );
      await rename(old, next);
      const browser = listingBrowser(next, () => ['first', 'second']);
      const scan = {
        browser: {
          ...browser,
          home: async () => temp,
          open: async (...args: Parameters<typeof browser.open>) => {
            const opened = await browser.open(...args);
            return opened.ok
              ? {
                  ...opened,
                  folder: {
                    ...opened.folder,
                    readText: async (path: string, limit: number) =>
                      (await opened.folder.readText(path, limit))?.replace(/\/o\/(first|second)/gu, '/o/shared'),
                  },
                }
              : opened;
          },
        },
      };
      const { folders, calls } = machine();
      const response = await moveRoute(
        over.registry,
        scan,
        folders,
      )({
        params: new Map([['id', id]]),
        request: { text: async () => JSON.stringify({ folder: next }) },
      } as unknown as CallContext);
      const answer = JSON.parse(String(response.body));
      expect(answer.repos).toHaveLength(1);
      expect(answer.worktrees).toMatchObject({ repaired: 0, left: 2 });
      expect(answer.worktrees.reports.map((report: { path: string }) => report.path).sort()).toEqual(worktrees.sort());
      expect(await Promise.all(worktrees.map(path => readFile(join(path, '.git'), 'utf8')))).toEqual(links);
      expect(calls.some(args => args.includes('repair'))).toBe(false);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
  test('moving both checkouts maps the old common directory and linked path without writing either link', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'project-report-'));
    try {
      const old = join(temp, 'old');
      const next = join(temp, 'next');
      const main = join(old, 'main');
      const linked = join(old, 'linked');
      init(main);
      expect(git(['-C', main, 'worktree', 'add', '-b', 'feature', linked]).exitCode).toBe(0);
      await rename(old, next);
      const file = join(next, 'linked', '.git');
      const before = await readFile(file, 'utf8');
      const { folders } = machine();
      expect(await folders.repairWorktrees(join(next, 'linked'), { from: old, to: next })).toMatchObject({
        repaired: 0,
        left: 1,
        reports: [
          { path: join(next, 'linked'), command: `git --git-dir '${next}/main/.git' worktree repair '${next}/linked'` },
        ],
      });
      expect(await readFile(file, 'utf8')).toBe(before);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
  test('an unrelated checkout occupying a stale path retains its own git file and staged work', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'project-report-'));
    try {
      const main = join(temp, 'main');
      const linked = join(temp, 'linked');
      const moved = join(temp, 'new-main');
      init(main);
      expect(git(['-C', main, 'worktree', 'add', '-b', 'feature', linked]).exitCode).toBe(0);
      await rename(linked, join(temp, 'saved-linked'));
      init(linked);
      await Bun.write(join(linked, 'draft.txt'), 'Keep this staged work');
      expect(git(['-C', linked, 'add', 'draft.txt']).exitCode).toBe(0);
      await rename(main, moved);
      const head = await readFile(join(linked, '.git', 'HEAD'), 'utf8');
      const before = git(['-C', linked, 'diff', '--cached']).stdout;
      const { folders, calls } = machine();
      const report = await folders.repairWorktrees(moved, { from: main, to: moved });
      expect(report).toMatchObject({
        repaired: 0,
        left: 2,
        reports: [
          { path: moved, reason: expect.stringContaining('another inventory entry is uncertain') },
          { path: linked, reason: expect.stringContaining('belongs to another repository') },
        ],
      });
      expect(report.reports?.every(entry => !('command' in entry))).toBe(true);
      expect(await readFile(join(linked, '.git', 'HEAD'), 'utf8')).toBe(head);
      expect(git(['-C', linked, 'diff', '--cached']).stdout).toBe(before);
      expect(calls.some(args => args.includes('repair'))).toBe(false);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  test('a moved linked checkout is reported at its new path, with a usable command', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'project-report-'));
    try {
      const main = join(temp, 'main');
      const old = join(temp, 'old-linked');
      const next = join(temp, 'new-linked');
      init(main);
      expect(git(['-C', main, 'worktree', 'add', '-b', 'feature', old]).exitCode).toBe(0);
      await rename(old, next);
      const before = await readFile(join(next, '.git'), 'utf8');
      const { folders } = machine();
      expect(await folders.repairWorktrees(next, { from: old, to: next })).toMatchObject({
        repaired: 0,
        left: 1,
        reports: [{ path: next, command: `git --git-dir '${main}/.git' worktree repair '${next}'` }],
      });
      expect(await readFile(join(next, '.git'), 'utf8')).toBe(before);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  test('one unrelated inventory entry suppresses commands even for a verified moved worktree', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'project-report-'));
    try {
      const old = join(temp, 'old');
      const next = join(temp, 'next');
      const main = join(old, 'main');
      const linked = join(old, 'linked');
      const occupied = join(temp, 'occupied');
      init(main);
      expect(git(['-C', main, 'worktree', 'add', '-b', 'linked', linked]).exitCode).toBe(0);
      expect(git(['-C', main, 'worktree', 'add', '-b', 'other', occupied]).exitCode).toBe(0);
      await rename(occupied, join(temp, 'saved'));
      init(occupied);
      await rename(old, next);
      const file = join(next, 'linked', '.git');
      const before = await readFile(file, 'utf8');
      const { folders, calls } = machine();
      const report = await folders.repairWorktrees(join(next, 'main'), { from: old, to: next });
      expect(report).toMatchObject({ repaired: 0, left: 3 });
      expect(report.reports).toEqual(
        expect.arrayContaining([
          { path: occupied, reason: expect.stringContaining('belongs to another repository') },
          { path: join(next, 'linked'), reason: expect.stringContaining('another inventory entry is uncertain') },
        ]),
      );
      expect(report.reports?.every(entry => !('command' in entry))).toBe(true);
      expect(await readFile(file, 'utf8')).toBe(before);
      expect(calls.some(args => args.includes('repair'))).toBe(false);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  test('an inventory path that is missing cannot authorize a repair command', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'project-report-'));
    try {
      const main = join(temp, 'main');
      const linked = join(temp, 'linked');
      init(main);
      expect(git(['-C', main, 'worktree', 'add', '-b', 'linked', linked]).exitCode).toBe(0);
      await rename(linked, join(temp, 'saved'));
      const { folders, calls } = machine();
      const report = await folders.repairWorktrees(main);
      expect(report.reports).toMatchObject([
        { path: main, reason: expect.stringContaining('another inventory entry is uncertain') },
        { path: linked, reason: expect.stringContaining('Cannot verify') },
      ]);
      expect(report.reports?.every(entry => !('command' in entry))).toBe(true);
      expect(calls.some(args => args.includes('repair'))).toBe(false);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});
