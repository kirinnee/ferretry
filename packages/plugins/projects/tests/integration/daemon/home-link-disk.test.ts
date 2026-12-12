/**
 * A link to the home folder (or above it) is the home folder, so it is never registered as a project — over the real
 * kernel roots, real git and a fake home inside a temp dir. An ordinary folder and a repository still register at the
 * path they always did.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { KernelPorts, SpawnPort } from '@ferretry/kernel/contract';
import { owner, testHost } from '@ferretry/kernel/testing';
import { nodeFs } from '../../../../../core/kernel/host/adapters/node-fs.ts';
import { platformRootPinner } from '../../../../../core/kernel/host/adapters/pinned/index.ts';
import { PinRegistry } from '../../../../../core/kernel/host/pins.ts';
import { rootsPortFor } from '../../../../../core/kernel/host/roots.ts';
import type { ProjectInfo } from '../../../contract/index.ts';
import { kernelFolders } from '../../../daemon/adapters/folders.ts';
import { implementProjects } from '../../../daemon/index.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const hostSpawn: SpawnPort = {
  run: async (program, args, options) => {
    const child = Bun.spawn([program, ...args], {
      cwd: options?.cwd as string | undefined,
      env: { PATH: process.env.PATH ?? '', ...(options?.env as Record<string, string> | undefined) },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, signal: null, stdout, stderr };
  },
  runBytes: async () => {
    throw new Error('not used');
  },
  start: () => {
    throw new Error('not used');
  },
};

const git = async (cwd: string, ...args: string[]): Promise<void> => {
  const child = Bun.spawn(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', ...args],
    { cwd, env: { PATH: process.env.PATH ?? '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
  );
  if ((await child.exited) !== 0) throw new Error(`git ${args.join(' ')} failed`);
};

async function world() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-homelink-`));
  parents.push(parent);
  const home = join(parent, 'home');
  const fyHome = join(parent, 'fy-home');
  await mkdir(home, { recursive: true });
  await mkdir(join(fyHome, 'state'), { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: fyHome, plugin: 'projects', worktrees: `${fyHome}-w` },
    ['imports'],
    () => undefined,
    { pins: new PinRegistry(() => platformRootPinner()) },
  );
  const kernel = { roots, paths: { home: () => home }, spawn: hostSpawn } as unknown as Pick<
    KernelPorts,
    'roots' | 'spawn' | 'paths'
  >;
  const host = await testHost({ plugins: [implementProjects(kernelFolders(kernel))] });
  const register = async (path: string) =>
    await host.request('POST', '/v1/projects', { body: { kind: 'existing-folder', path }, as: owner() });
  const paths = async () =>
    (await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>().map(project => project.path);
  return { parent, home, register, paths };
}

describe('a link to the home folder is the home folder', () => {
  test('a link to the home, and a link to the folder above it, are refused and nothing is registered', async () => {
    const w = await world();
    await symlink(w.home, join(w.home, 'linkhome'));
    await symlink(dirname(w.home), join(w.home, 'uplink'));

    const toHome = await w.register(join(w.home, 'linkhome'));
    const toParent = await w.register(join(w.home, 'uplink'));

    expect([toHome.status, toHome.json<{ code: string }>().code]).toEqual([422, 'project_registration_failed']);
    expect([toParent.status, toParent.json<{ code: string }>().code]).toEqual([422, 'project_registration_failed']);
    expect(await w.paths()).toEqual([]);
  });

  test('a link from outside the home to the home is refused too', async () => {
    const w = await world();
    const outside = join(w.parent, 'outlink');
    await symlink(w.home, outside);

    expect((await w.register(outside)).status).toBe(422);
    expect(await w.paths()).toEqual([]);
  });

  test('an ordinary folder and a repository under the home still register at their own path', async () => {
    const w = await world();
    const plain = join(w.home, 'work', 'plain');
    const repo = join(w.home, 'work', 'repo');
    await mkdir(plain, { recursive: true });
    await mkdir(repo, { recursive: true });
    await git(repo, 'init');

    expect((await w.register(plain)).status).toBe(200);
    expect((await w.register(repo)).status).toBe(200);
    expect((await w.paths()).sort()).toEqual([plain, repo].sort());
  });
});
