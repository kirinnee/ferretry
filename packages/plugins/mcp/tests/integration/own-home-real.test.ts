import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { ownHomeCheck } from '../../daemon/adapters/own-home.ts';

/**
 * Which folder is the person's own home (docs/repo-trust.md › Your own home folder), on real folders and a real `git`: only
 * the home by identity, no link in its path and no checkout in or above it. Every other shape is a "no".
 */

let scratch = '';
/** The kernel's spawn port for these tests: a real `git`, exactly as called, with its exit code and its message. */
const spawn = {
  run: async (
    program: string,
    args: readonly string[],
    options?: { readonly env?: Readonly<Record<string, string>> },
  ) => {
    const child = Bun.spawn([program, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '', ...options?.env },
    });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { stdout, stderr, exitCode: await child.exited, signal: null } as never;
  },
};
const git = async (cwd: string, ...args: string[]): Promise<void> => {
  const child = Bun.spawn(['git', ...args], {
    cwd,
    stdout: 'ignore',
    stderr: 'ignore',
    env: { PATH: process.env.PATH ?? '', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  if ((await child.exited) !== 0) throw new Error(`git ${args.join(' ')} failed`);
};

beforeAll(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'fy-own-home-')));
  for (const name of [
    'home',
    'other',
    'home/work',
    'dotfiles-home',
    'in-checkout/home',
    'sub',
    'home/.ferretry/state/vault',
  ])
    await mkdir(join(scratch, name), { recursive: true });
  // The daemon's own home sits INSIDE the person's home (as `~/.ferretry` does); the kernel's fence needs its key file.
  await writeFile(join(scratch, 'home', '.ferretry', 'state', 'vault', 'vault.key'), 'protected-fixture');
  await git(join(scratch, 'dotfiles-home'), 'init', '-b', 'main');
  await git(join(scratch, 'in-checkout'), 'init', '-b', 'main');
  await symlink(join(scratch, 'home'), join(scratch, 'link-to-home'));
  await symlink(scratch, join(scratch, 'sub', 'up'));
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** A read-only root scoped to one folder, as the daemon wires it (`kernel.roots.root('imports', { subfolder, within })`). */
const roots = (folder: string) =>
  rootsPortFor(
    nodeFs(() => 'x'),
    { home: join(scratch, 'home', '.ferretry'), plugin: 'mcp', worktrees: join(scratch, 'kernel-worktrees') },
    ['imports'],
    () => undefined,
  ).root('imports', { subfolder: folder, within: folder });
const homeAt = (name: string) => ownHomeCheck(spawn, roots, () => join(scratch, name));

describe('the person’s own home folder, by identity', () => {
  test('the home itself, with or without a trailing slash, with no checkout in or above it', async () => {
    expect(await homeAt('home')(join(scratch, 'home'))).toBe(true);
    expect(await homeAt('home')(`${join(scratch, 'home')}/`)).toBe(true);
  });

  test('a folder below the home, another folder and another user’s home are not it', async () => {
    expect(await homeAt('home')(join(scratch, 'home', 'work'))).toBe(false);
    expect(await homeAt('home')(join(scratch, 'other'))).toBe(false);
    expect(await homeAt('other')(join(scratch, 'home'))).toBe(false);
  });

  test('a link to the home, and a path that goes through a link, are not it', async () => {
    expect(await homeAt('home')(join(scratch, 'link-to-home'))).toBe(false);
    expect(await homeAt('home')(join(scratch, 'sub', 'up', 'home'))).toBe(false);
  });

  test('a home that is itself a git checkout (a dotfiles repository), or sits inside one, is not it', async () => {
    expect(await homeAt('dotfiles-home')(join(scratch, 'dotfiles-home'))).toBe(false);
    expect(await homeAt('in-checkout/home')(join(scratch, 'in-checkout', 'home'))).toBe(false);
  });

  test('a home that cannot be identified, a missing folder and a relative path are not it', async () => {
    expect(
      await ownHomeCheck(spawn, roots, () => {
        throw new Error('no entry');
      })(join(scratch, 'home')),
    ).toBe(false);
    expect(await homeAt('missing')(join(scratch, 'home'))).toBe(false);
    expect(await homeAt('home')(join(scratch, 'missing'))).toBe(false);
    expect(await homeAt('home')('home')).toBe(false);
    expect(await ownHomeCheck(spawn, roots, () => '')(join(scratch, 'home'))).toBe(false);
  });

  test('git that cannot tell “no checkout” from “could not ask” is not a yes', async () => {
    const answer = (exitCode: number | null, stderr: string) =>
      ownHomeCheck({ run: async () => ({ exitCode, signal: null, stdout: '', stderr }) as never }, roots, () =>
        join(scratch, 'home'),
      );
    const folder = join(scratch, 'home');
    expect(await answer(128, 'fatal: not a git repository (or any of the parent directories): .git')(folder)).toBe(
      true,
    );
    expect(await answer(128, 'fatal: detected dubious ownership in repository')(folder)).toBe(false);
    expect(await answer(0, '')(folder)).toBe(false);
    expect(await answer(127, 'git: not found')(folder)).toBe(false);
    expect(await answer(null, '')(folder)).toBe(false);
    const throwing = ownHomeCheck(
      {
        run: async () => {
          throw new Error('no git');
        },
      },
      roots,
      () => folder,
    );
    expect(await throwing(folder)).toBe(false);
  });
});
