import { describe, expect, test } from 'bun:test';
import { isAmbientRoot, noteStartedFolder } from '../../../daemon/lib/discover.ts';
import { fakeMachine, registryOver } from './support.ts';

const machine = () =>
  fakeMachine(['/work/alpha', '/work/alpha/src', '/work/alpha-wt', '/work/plain', '/work/bare', '/work/sub'], {
    '/work/alpha': '/work/alpha/.git',
    '/work/alpha/src': '/work/alpha/.git',
    '/work/alpha-wt': '/work/alpha/.git',
    '/work/bare': '/work/bare.git',
    '/work/sub': '/work/super/.git/modules/sub',
  });

/** A stand-in for the suggestions: it only writes down which folders were marked. */
const marks = () => {
  const marked: string[] = [];
  return { marked, seen: { markSeen: async (root: string) => void marked.push(root) } };
};
const note = async (over: ReturnType<typeof registryOver>, folder: string, into = marks()) => {
  await noteStartedFolder({ folder }, over.machine, over.registry, into.seen);
  return into.marked;
};

describe('noteStartedFolder (W-42, P3)', () => {
  test('an unregistered repository is marked as the main checkout, whichever folder the ferret stands in, and never registered', async () => {
    const over = registryOver(machine());
    const into = marks();
    for (const folder of ['/work/alpha/src', '/work/alpha-wt', '/work/alpha']) await note(over, folder, into);
    expect(into.marked).toEqual(['/work/alpha', '/work/alpha', '/work/alpha']);
    expect(over.store.file.projects).toEqual([]);
    expect(over.said).toEqual([]);
  });

  test('a registered repository is not marked and left exactly as it is, by folder or by git directory', async () => {
    const over = registryOver(machine());
    await over.registry.register({ kind: 'existing-folder', path: '/work/alpha', name: 'Mine' });
    const before = structuredClone(over.store.file);
    expect([...(await note(over, '/work/alpha')), ...(await note(over, '/work/alpha-wt'))]).toEqual([]);
    expect(over.store.file).toEqual(before);
  });

  test('a folder that is no repository, a bare repository and a submodule mark nothing', async () => {
    const over = registryOver(machine());
    const into = marks();
    for (const folder of ['/work/plain', '/work/bare', '/work/sub']) await note(over, folder, into);
    expect(into.marked).toEqual([]);
    expect(over.store.file.projects).toEqual([]);
  });
});

describe('noteStartedFolder with a project at the home folder', () => {
  test('a ferret starting in a repository under the home still marks it (a home project holds nothing)', async () => {
    const over = registryOver(
      fakeMachine(['/home/owner', '/home/owner/repo'], { '/home/owner/repo': '/home/owner/repo/.git' }),
    );
    over.store.file = {
      ...over.store.file,
      projects: [
        {
          id: '00000000-0000-4000-8000-0000000000aa' as never,
          name: 'owner',
          path: '/home/owner',
          source: 'existing-folder',
          createdAt: '2026-11-07T09:00:00.000Z' as never,
        },
      ],
    };
    expect(await note(over, '/home/owner/repo')).toEqual(['/home/owner/repo']);
    expect(over.store.file.projects.map(project => project.path)).toEqual(['/home/owner']);
  });
});

describe('isAmbientRoot (V-B1 MUST 1)', () => {
  const home = '/home/owner';
  test.each([
    ['the home itself', '/home/owner'],
    ['a folder above the home', '/home'],
    ['the disk root', '/'],
    ['the OS temp folder', '/tmp/scratch/tool'],
    ['a macOS temp folder', '/private/var/folders/ab/cd/T/tool'],
    ['a worktrees folder', '/home/owner/work/.worktrees/clone'],
    ['a harness home inside the home', '/home/owner/.claude/plugins'],
    ['a key folder inside the home', '/home/owner/.ssh/repo'],
  ])('%s is not a project', (_name, root) => {
    expect(isAmbientRoot(root, home)).toBe(true);
  });
  test.each([
    ['a repository under the home', '/home/owner/work/alpha'],
    ['a repository outside the home', '/srv/code/alpha'],
    ['a repository under a home that itself sits in a temp folder', '/tmp/h/work/alpha'],
  ])('%s is one', (_name, root) => {
    expect(isAmbientRoot(root, root.startsWith('/tmp/h') ? '/tmp/h' : home)).toBe(false);
  });
});

describe("isAmbientRoot: the daemon's temp folder, scratchpads and worktrees (P3b)", () => {
  const home = '/home/owner';
  test.each([
    ["the daemon's own temp folder", '/run/user/1000/tmp123', ['/run/user/1000']],
    ['its resolved spelling too', '/data/tmp/job', ['/run/user/1000', '/data/tmp']],
    ['a scratchpad segment', '/home/owner/work/scratchpad/repo', []],
    ['a scratchpad segment, any case', '/srv/Scratchpad/repo', []],
    ['an agent scratchpad outside the home', '/tmp/claude-1000/-home-o-ws/abc/scratchpad', []],
    ['a .worktrees folder', '/srv/code/.worktrees/feature', []],
  ])('%s is not a project', (_name, root, temp) => {
    expect(isAmbientRoot(root, home, temp)).toBe(true);
  });
  test.each([
    ["a folder beside the daemon's temp folder", '/run/user/1000-other/repo', ['/run/user/1000']],
    ['a name that only contains the word', '/home/owner/work/scratchpads/repo', []],
    ['a worktrees-named folder that is not .worktrees', '/home/owner/worktrees/repo', []],
    ['a repository when the temp folder is the home or above it', '/home/owner/work/alpha', ['/home']],
  ])('%s is one', (_name, root, temp) => {
    expect(isAmbientRoot(root, home, temp)).toBe(false);
  });
  test("a ferret started in the daemon's temp folder marks nothing", async () => {
    const over = registryOver(
      fakeMachine(['/run/user/1000/job'], { '/run/user/1000/job': '/run/user/1000/job/.git' }, [], {
        temp: ['/run/user/1000'],
      }),
    );
    expect(await note(over, '/run/user/1000/job')).toEqual([]);
  });
});

describe('noteStartedFolder refuses what git does not call a checkout, and Ferretry’s own home (V-B1)', () => {
  test('a root git does not name as the checkout of that repository marks nothing (MUST 2)', async () => {
    const over = registryOver(
      fakeMachine(['/work/odd'], { '/work/odd': '/work/odd/.git' }, [], { notCheckouts: ['/work/odd'] }),
    );
    expect(await note(over, '/work/odd')).toEqual([]);
  });
  test('a repository inside the imports fence (Ferretry’s own home) marks nothing', async () => {
    const over = registryOver(fakeMachine(['/fy/state/x'], { '/fy/state/x': '/fy/state/x/.git' }, ['/fy']));
    expect(await note(over, '/fy/state/x')).toEqual([]);
  });
  test('the owner’s tracked home and a repository in a temp folder mark nothing', async () => {
    const over = registryOver(
      fakeMachine(['/home/owner', '/tmp/tool'], { '/home/owner': '/home/owner/.git', '/tmp/tool': '/tmp/tool/.git' }),
    );
    const into = marks();
    for (const folder of ['/home/owner', '/tmp/tool']) await note(over, folder, into);
    expect(into.marked).toEqual([]);
  });
});
