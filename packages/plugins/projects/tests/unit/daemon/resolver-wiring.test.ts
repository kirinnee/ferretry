import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { type ProjectId, type ProjectInfo } from '../../../contract/index.ts';
import { rescanJob, rescanSetUpProjects, REPO_RESCAN_JOB } from '../../../daemon/features/repos/boot-rescan.ts';
import { launchRepository } from '../../../daemon/features/repos/launch-repository.ts';
import { heldRepositories, registeredCommons } from '../../../daemon/features/suggestions/suggestible.ts';
import { fakeMachine, registryOver } from './support.ts';

const AT = '2026-12-19T09:00:00.000Z' as Instant;
const ID = '11111111-1111-4111-8111-111111111111' as ProjectId;
const project = (extra: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: ID,
  name: 'nitroso',
  path: '/work/nitroso',
  source: 'existing-folder',
  createdAt: AT,
  git: { commonDirectory: '/work/nitroso/.git' },
  repos: [
    { path: 'argon', checkouts: 2, checkoutPaths: ['argon', 'argon-2'] },
    { path: 'zinc', commonDirectories: ['/main/zinc/.git'] },
  ],
  extraRepos: [{ path: '/elsewhere/tool', commonDirectory: '/real/tool/.git', addedAt: AT }],
  ...extra,
});

describe('the repository launch hook', () => {
  const found = project();
  test('the project’s own repository answers when no directory is asked for, and none when it has no git', () => {
    expect(launchRepository(found, undefined)).toEqual({
      folder: '/work/nitroso',
      commonDirectory: '/work/nitroso/.git',
      worktreeGroup: ID,
    });
    expect(launchRepository(project({ git: undefined }), undefined)).toBeUndefined();
    expect(launchRepository(found, '/work/nitroso/.git')?.folder).toBe('/work/nitroso');
  });
  test('a repository from elsewhere is matched on the common directory it was added with, not on its folder’s .git', () => {
    expect(launchRepository(found, '/real/tool/.git')).toEqual({
      folder: '/elsewhere/tool',
      commonDirectory: '/real/tool/.git',
      worktreeGroup: ID,
    });
    expect(launchRepository(found, '/elsewhere/tool/.git')).toBeUndefined();
  });
  test('a SECOND clone of a grouped repository gets its own folder, so a managed work tree is made from it', () => {
    expect(launchRepository(found, '/work/nitroso/argon-2/.git')).toEqual({
      folder: '/work/nitroso/argon-2',
      commonDirectory: '/work/nitroso/argon-2/.git',
      worktreeGroup: ID,
    });
    expect(launchRepository(found, '/work/nitroso/argon/.git/')?.folder).toBe('/work/nitroso/argon');
  });
  test('a work tree whose main checkout is outside the folder falls back to the row’s first checkout', () => {
    expect(launchRepository(found, '/main/zinc/.git')).toEqual({
      folder: '/main/zinc',
      commonDirectory: '/main/zinc/.git',
      worktreeGroup: ID,
    });
    expect(launchRepository(found, '/nowhere/.git')).toBeUndefined();
    const odd = project({ repos: [{ path: 'zinc', commonDirectories: ['/main/zinc/gitdir'] }] });
    expect(launchRepository(odd, '/main/zinc/gitdir')?.folder).toBe('/work/nitroso/zinc');
  });
});

describe('suggestions and the clash check read the real common directories', () => {
  test('every clone and recorded directory is held, so a linked checkout of any is never suggested', () => {
    const commons = registeredCommons([project()]);
    for (const dir of [
      '/work/nitroso/.git',
      '/work/nitroso/argon/.git',
      '/work/nitroso/argon-2/.git',
      '/main/zinc/.git',
      '/real/tool/.git',
      '/elsewhere/tool/.git',
    ])
      expect(commons.has(dir)).toBe(true);
    const held = heldRepositories([project()]);
    expect(held.filter(each => each.path === '/work/nitroso/argon').map(each => each.commonDirectory)).toEqual([
      '/work/nitroso/argon/.git',
      '/work/nitroso/argon-2/.git',
    ]);
    expect(held.filter(each => each.path === '/work/nitroso/zinc').map(each => each.commonDirectory)).toEqual([
      '/work/nitroso/zinc/.git',
      '/main/zinc/.git',
    ]);
  });

  test('a second project cannot claim a repository whose only checkout in the first is a work tree of it', async () => {
    const machine = fakeMachine(['/work/a', '/work/b', '/srv/zinc'], {
      '/work/a': '/work/a/.git',
      '/work/b': '/work/b/.git',
      '/srv/zinc': '/main/zinc/.git',
    });
    const { registry } = registryOver(machine);
    const a = await registry.register({ kind: 'existing-folder', path: '/work/a' });
    const b = await registry.register({ kind: 'existing-folder', path: '/work/b' });
    if (!a.ok || !b.ok) throw new Error('setup');
    // The first project's row is a linked work tree whose main checkout is /main/zinc: only the recorded directory says so.
    await registry.recordRepos(a.value.id, [{ path: 'zinc', commonDirectories: ['/main/zinc/.git'] }], true);
    const clash = await registry.addExtraRepo(b.value.id, '/srv/zinc');
    expect(clash.ok).toBe(false);
    expect(!clash.ok && clash.error.message).toContain(a.value.name);
  });
});

describe('a project set up before the records held every clone', () => {
  const scanOf = (calls: string[]) => ({
    browser: {
      home: async () => '/home/owner',
      holdsSignIn: async () => false,
      leaf: async (path: string) => {
        calls.push(path);
        return 'missing' as const;
      },
      realPaths: async () => [],
      open: async () => ({ ok: false as const, reason: 'refused' as const }),
    },
  });
  test('is rescanned once, in the background, one project at a time, archived ones and ones never scanned left alone', async () => {
    const machine = fakeMachine(['/home/owner/a', '/home/owner/b', '/work/c', '/home/owner/d'], {
      '/home/owner/a': '/home/owner/a/.git',
      '/home/owner/b': '/home/owner/b/.git',
      '/work/c': '/work/c/.git',
      '/home/owner/d': '/home/owner/d/.git',
    });
    const { registry } = registryOver(machine);
    const ids: ProjectId[] = [];
    for (const path of ['/home/owner/a', '/home/owner/b', '/work/c', '/home/owner/d']) {
      const added = await registry.register({ kind: 'existing-folder', path });
      if (!added.ok) throw new Error('setup');
      ids.push(added.value.id);
    }
    await registry.recordRepos(ids[0]!, [{ path: 'x' }], false);
    await registry.recordRepos(ids[1]!, [{ path: 'y' }], false);
    await registry.archive(ids[1]!);
    await registry.recordRepos(ids[2]!, [{ path: 'z' }], false);
    const seen: string[] = [];
    const walked = await rescanSetUpProjects({
      registry,
      scan: scanOf(seen) as never,
      listChanged: () => undefined,
      aborted: () => false,
      now: () => 0,
    });
    // a is set up and live: scanned (it cannot be read here, which leaves its record as it was). b is archived and d was never scanned.
    // c is outside the home: nobody is there to decide that, so it is left as it was, never walked.
    expect(walked).toBe(2);
    expect(seen).toEqual(['/home/owner/a']);
    expect((await registry.find(ids[0]!))?.repos).toEqual([{ path: 'x' }]);
  });
  test('stops when told to, and a project that fails is skipped, not fatal', async () => {
    const machine = fakeMachine(['/work/a'], { '/work/a': '/work/a/.git' });
    const { registry } = registryOver(machine);
    const added = await registry.register({ kind: 'existing-folder', path: '/work/a' });
    if (!added.ok) throw new Error('setup');
    await registry.recordRepos(added.value.id, [{ path: 'x' }], false);
    expect(
      await rescanSetUpProjects({
        registry,
        scan: scanOf([]) as never,
        listChanged: () => undefined,
        aborted: () => true,
        now: () => 0,
      }),
    ).toBe(0);
    const broken = {
      browser: {
        home: async () => {
          throw new Error('disk gone');
        },
      },
    };
    expect(
      await rescanSetUpProjects({
        registry,
        scan: broken as never,
        listChanged: () => undefined,
        aborted: () => false,
        now: () => 0,
      }),
    ).toBe(0);
  });
  test('is registered as one kernel job that runs once after start and survives a failing run', async () => {
    const machine = fakeMachine([]);
    const { registry } = registryOver(machine);
    const added: { id: string; run: (signal: AbortSignal) => Promise<void>; schedule: unknown }[] = [];
    const warned: string[] = [];
    const kernel = {
      jobs: { add: (job: (typeof added)[number]) => added.push(job) },
      log: { warn: (message: string) => warned.push(message) },
    };
    const broken = {
      browser: {
        home: async () => {
          throw new Error('x');
        },
      },
    };
    rescanJob(kernel as unknown as Pick<KernelPorts, 'jobs' | 'log'>, registry, broken as never, () => undefined);
    expect(added.map(job => job.id)).toEqual([REPO_RESCAN_JOB]);
    expect(added[0]?.schedule).toEqual({ onceAfterStart: true });
    await added[0]?.run(new AbortController().signal);
    expect(warned).toEqual([]);
    // A registry that cannot be read is the one failure that reaches the job: it is logged, never thrown.
    const damaged = { list: async () => Promise.reject(new Error('damaged')) };
    rescanJob(
      kernel as unknown as Pick<KernelPorts, 'jobs' | 'log'>,
      damaged as never,
      broken as never,
      () => undefined,
    );
    await added[1]?.run(new AbortController().signal);
    expect(warned).toHaveLength(1);
  });
});
