/**
 * Which account a folder pushes as (`accountForFolder`), read over REAL git repositories: linked work trees outside the
 * project folder, nested and foreign checkouts, a symlink to a work tree, a repository two projects claim, and a
 * checkout whose configured fsmonitor must never run. The pure cases over a scripted checkout table are
 * tests/unit/launch.test.ts.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { checkoutCommonDirectory } from '../../../daemon/adapters/checkout.ts';
import { readOnce } from '../../../daemon/lib/account-for-folder.ts';
import { accountForFolder } from '../../support/account-for-folder.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const git = Bun.which('git') as string;
const run = (...args: string[]) => {
  const answer = Bun.spawnSync([git, ...args], {
    env: { PATH: process.env.PATH ?? '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (answer.exitCode !== 0) throw new Error(new TextDecoder().decode(answer.stderr));
};
const identity = readOnce(
  checkoutCommonDirectory(
    {
      run: async (program, args, options) => {
        const answer = Bun.spawnSync([program, ...args], { env: options?.env as Record<string, string> });
        return {
          exitCode: answer.exitCode,
          signal: null,
          stdout: new TextDecoder().decode(answer.stdout),
          stderr: new TextDecoder().decode(answer.stderr),
        };
      },
    },
    async () => ({ program: git, path: process.env.PATH ?? '' }),
    async path => realpath(path).catch(() => undefined),
  ),
);
const project = (id: string, path: string, account: string, repos?: ProjectInfo['repos']): ProjectInfo => ({
  id: id as ProjectInfo['id'],
  path,
  name: id,
  source: 'existing-folder',
  createdAt: '2026-12-01T00:00:00.000Z' as ProjectInfo['createdAt'],
  accounts: [account],
  repos,
});

test('Git common directory verifies outside worktrees, nested foreign checkouts, symlinks, repo accounts and ambiguous ownership', async () => {
  const root = mkdtempSync(join(tmpdir(), 'p7-checkout-'));
  roots.push(root);
  const app = join(root, 'app');
  const other = join(root, 'other');
  const api = join(app, 'api');
  mkdirSync(app);
  mkdirSync(other);
  mkdirSync(api);
  for (const repo of [app, other, api]) {
    run('init', '-q', repo);
    run(
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'initial',
    );
  }
  const outside = join(root, 'anywhere');
  const underOther = join(other, 'checkout');
  run('-C', api, 'worktree', 'add', '-q', '--detach', outside);
  run('-C', api, 'worktree', 'add', '-q', '--detach', underOther);
  const alias = join(root, 'alias');
  symlinkSync(outside, alias);
  const projects = [
    project('a', app, 'github-1', [
      { path: '.', remote: 'https://github.com/a/app' },
      { path: 'api', account: 'github-3', remote: 'https://github.com/a/api' },
    ]),
    project('b', other, 'github-2'),
  ];
  for (const folder of [api, outside, underOther, alias])
    expect(await accountForFolder(folder, projects, () => true, identity)).toMatchObject({
      project: 'a',
      account: 'github-3',
      repo: { path: 'api' },
    });
  const shaped = join(root, 'fake-worktrees', 'app-aaaaaaaa', 'feature');
  mkdirSync(shaped, { recursive: true });
  expect(await accountForFolder(shaped, projects, () => true, identity)).toBeUndefined();
  writeFileSync(join(shaped, '.git'), `gitdir: ${app}/.git\n`);
  expect(await accountForFolder(shaped, projects, () => true, identity)).toBeUndefined();
  const nested = join(app, 'unregistered');
  run('init', '-q', nested);
  expect(await accountForFolder(nested, projects, () => true, identity)).toBeUndefined();
  // A project rooted at the repository itself owns it by the shared ownership rule (the deeper folder), not by listing order.
  expect(
    await accountForFolder(
      outside,
      [...projects, { ...project('c', api, 'github-4'), git: { commonDirectory: join(api, '.git') } }],
      () => true,
      identity,
    ),
  ).toMatchObject({ project: 'c', account: 'github-4' });
  // rev-parse must never run a checkout's configured fsmonitor command.
  const marker = join(root, 'ran');
  const script = join(root, 'monitor');
  writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  run('-C', app, 'config', 'core.fsmonitor', script);
  expect(await identity(app)).toBeDefined();
  expect(await Bun.file(marker).exists()).toBe(false);
});

test('a repository from elsewhere, and a work tree of it anywhere on disk, resolve to its project by Git identity alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'p7-extra-'));
  roots.push(root);
  const app = join(root, 'app');
  const lib = join(root, 'srv', 'lib');
  const stranger = join(root, 'srv', 'stranger');
  for (const repo of [app, lib, stranger]) {
    mkdirSync(repo, { recursive: true });
    run('init', '-q', repo);
    run(
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'initial',
    );
  }
  const tree = join(root, 'anywhere', 'lib-feature');
  run('-C', lib, 'worktree', 'add', '-q', '--detach', tree);
  const extra = { path: lib, commonDirectory: join(lib, '.git'), addedAt: '2026-12-14T00:00:00.000Z' as never };
  const projects = [{ ...project('a', app, 'github-1'), extraRepos: [extra] }];
  const inside = join(lib, 'src');
  mkdirSync(inside);
  for (const folder of [lib, inside, tree])
    expect(await accountForFolder(folder, projects, () => true, identity)).toMatchObject({
      project: 'a',
      account: 'github-1',
      available: true,
    });
  // Not a verified checkout of the extra repository: a plain folder in a work-tree group's shape, a `.git` file that points
  // somewhere else, a repository nobody registered, and a folder that is not a repository at all.
  const shaped = join(root, 'fake-worktrees', 'app-aaaaaaaa', 'lib');
  mkdirSync(shaped, { recursive: true });
  expect(await accountForFolder(shaped, projects, () => true, identity)).toBeUndefined();
  writeFileSync(join(shaped, '.git'), `gitdir: ${stranger}/.git\n`);
  expect(await accountForFolder(shaped, projects, () => true, identity)).toBeUndefined();
  expect(await accountForFolder(stranger, projects, () => true, identity)).toBeUndefined();
  expect(await accountForFolder(join(root, 'srv'), projects, () => true, identity)).toBeUndefined();
  // A project with no account gives its extra repository nothing; a repository claimed by two projects is nobody's.
  expect(
    await accountForFolder(
      tree,
      [{ ...project('a', app, 'github-1'), accounts: [], extraRepos: [extra] }],
      () => true,
      identity,
    ),
  ).toBeUndefined();
  expect(
    await accountForFolder(
      tree,
      [...projects, { ...project('b', stranger, 'github-2'), extraRepos: [extra] }],
      () => true,
      identity,
    ),
  ).toBeUndefined();
});
