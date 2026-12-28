import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import { ProjectWorktrees } from '../../../app/features/worktrees/project-worktrees.tsx';
import { projectsStoreFor } from '../../../app/views/context.ts';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { AtTab } from './support/at-tab.tsx';
import { type Call, clickEvent, emit, PROJECT, refusal, SWITCH_OFF, scripted } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';
import { Screen, using } from './support/on-screen.ts';
import { ADOPT, ANSWERS, LIST, listAnswer, row } from './support/worktree-fixtures.ts';

// Nothing watches the screen here, so every repository counts as on it (whether the test DOM has a watcher varies by suite group).
let restore: () => void = () => undefined;
beforeEach(() => {
  restore = using(undefined);
});
afterEach(() => restore());

const TWO: ProjectInfo = ProjectInfoSchema.parse({
  ...PROJECT,
  repos: ['site', 'docs'].map(path => ({ path, remote: `https://github.com/fake-org/${path}`, provider: 'github' })),
});

const page = (extra: Record<string, unknown>, calls: Call[], project: ProjectInfo = TWO) =>
  scripted(
    {
      'GET /v1/projects': () => [project],
      'GET /v1/ferrets': [],
      'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
      [FILES]: (call: Call) => answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
      [LIST]: (call: Call) => listAnswer(call.query?.commonDir ?? '', ANSWERS[call.query?.commonDir ?? ''] ?? []),
      ...extra,
    },
    calls,
  );

const open = async (client: ReturnType<typeof scripted>): Promise<Mounted> => {
  const mounted = await mount(
    <AtTab project={PROJECT.id} tab="ferrets">
      <RouterProvider>
        <ProjectDetailPage client={client} daemon="workstation" projectId={PROJECT.id} />
      </RouterProvider>
    </AtTab>,
  );
  await settleUntil(
    () => mounted.container.querySelector('[data-project-worktrees]') !== null,
    'the branches and worktrees section',
    interact,
  );
  return mounted;
};

const ready = async (mounted: Mounted): Promise<void> =>
  await settleUntil(
    () => mounted.container.querySelectorAll('[data-project-worktree-state="ready"]').length === 2,
    'both repositories read',
    interact,
  );

/** A project of `count` repositories, r0 to r<count - 1>. */
const many = (count: number): ProjectInfo =>
  ProjectInfoSchema.parse({
    ...PROJECT,
    repos: Array.from({ length: count }, (_, n) => ({
      path: `r${String(n)}`,
      remote: `https://github.com/fake-org/r${String(n)}`,
      provider: 'github',
    })),
  });

/** The repository a list was asked for, as the page names it. */
const repoOf = (call: Call): string =>
  (call.query?.commonDir ?? '').replace('/work/ferretry/', '').replace('/.git', '');
const asked = (calls: readonly Call[]): string[] => calls.filter(call => call.route === LIST).map(repoOf);
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20));

describe('a project of a hundred repositories asks only for what is on the screen', () => {
  const lists = (ferrets: Readonly<Record<string, readonly string[]>> = {}) => ({
    [LIST]: (call: Call) =>
      listAnswer(call.query?.commonDir ?? '', [
        row(`/work/ferretry/${repoOf(call)}`, 'main', {
          main: true,
          tracked: 'none',
          ferrets: (ferrets[repoOf(call)] ?? []).map(id => ({ id, active: true, activity: 'idle' as const })),
        }),
      ]),
  });
  const showing =
    (...names: readonly string[]) =>
    (element: Element): boolean =>
      names.includes(element.getAttribute('data-project-worktree-repo') ?? '');
  const draw = async (client: ReturnType<typeof scripted>, project: ProjectInfo): Promise<Mounted> =>
    await mount(
      <RouterProvider>
        <main data-project-detail={project.id}>
          <ProjectWorktrees client={client} project={project} />
        </main>
      </RouterProvider>,
    );

  it('reads the repositories near the screen, then the ones scrolled to, and none of them twice', async () => {
    const screen = new Screen();
    restore();
    restore = using(screen.watcher());
    const calls: Call[] = [];
    const project = many(100);
    const mounted = await draw(page(lists(), calls, project), project);
    expect(asked(calls)).toEqual([]);
    expect(screen.asked[0]?.root?.getAttribute('data-project-detail')).toBe(project.id);
    expect(screen.asked[0]?.rootMargin).toBe('400px');

    await interact(() => screen.show(showing('r0', 'r1', 'r2')));
    await settleUntil(() => asked(calls).length === 3, 'the three on the screen', interact);
    await interact(() => screen.show(showing('r2', 'r3')));
    await settleUntil(() => asked(calls).length === 4, 'the one scrolled to', interact);
    await interact(() => screen.show(showing('r0', 'r1', 'r2')));
    await interact(pause);
    expect(asked(calls)).toEqual(['r0', 'r1', 'r2', 'r3']);
    await mounted.unmount();
  });

  it('leaving the page takes every read that still waits out of the line, and none of them is a failure', async () => {
    const calls: Call[] = [];
    const project = many(40);
    const held: (() => void)[] = [];
    const client = page(
      {
        [LIST]: async (call: Call) => {
          await new Promise<void>(resolve => held.push(resolve));
          return listAnswer(call.query?.commonDir ?? '', []);
        },
      },
      calls,
      project,
    );
    const mounted = await draw(client, project);
    await settleUntil(() => held.length === 10, 'the first ten', interact);
    await mounted.unmount();
    for (const go of held.splice(0)) go();
    await pause();
    expect(asked(calls)).toHaveLength(10);
  });

  /** A machine that holds every list until `answerAll`, which goes on until no read is left waiting. */
  const holding = (calls: Call[], project: ProjectInfo) => {
    const held: (() => void)[] = [];
    const client = page(
      {
        [LIST]: async (call: Call) => {
          await new Promise<void>(resolve => held.push(resolve));
          return listAnswer(call.query?.commonDir ?? '/work/main/.git', []);
        },
      },
      calls,
      project,
    );
    const answerAll = async (): Promise<void> => {
      while (held.length > 0)
        await interact(async () => {
          for (const go of held.splice(0)) go();
          await pause();
        });
    };
    return { client, held, answerAll };
  };
  const readyIn = (mounted: Mounted): number =>
    mounted.container.querySelectorAll('[data-project-worktree-state="ready"]').length;
  const drawnAs = (client: ReturnType<typeof scripted>, project: ProjectInfo) => (
    <RouterProvider>
      <main data-project-detail={project.id}>
        <ProjectWorktrees client={client} project={project} />
      </main>
    </RouterProvider>
  );

  it.each([
    ['the name', 20, { ...many(20), name: 'other' }],
    ['one repository more', 21, many(21)],
  ] as const)(
    'a record that changes (%s) while reads wait leaves no repository unread, and reads none twice',
    async (_, count, changed) => {
      const calls: Call[] = [];
      const { client, held, answerAll } = holding(calls, many(20));
      const mounted = await mount(drawnAs(client, many(20)));
      await settleUntil(() => held.length === 10, 'the first ten', interact);
      await interact(async () => await mounted.render(drawnAs(client, changed)));
      await answerAll();
      expect(readyIn(mounted)).toBe(count);
      expect(asked(calls).toSorted()).toEqual(Array.from({ length: count }, (_, n) => `r${String(n)}`).toSorted());
      await mounted.unmount();
    },
  );

  it('a repository whose own place changes while its read waits is asked for at the new one', async () => {
    const screen = new Screen();
    restore();
    restore = using(screen.watcher());
    const calls: Call[] = [];
    const own = (path: string): ProjectInfo =>
      ProjectInfoSchema.parse({ ...many(10), path, git: { commonDirectory: '/work/main/.git' } });
    const { client, held, answerAll } = holding(calls, own('/work/ferretry'));
    const mounted = await mount(drawnAs(client, own('/work/ferretry')));
    await interact(() => screen.show(element => element.getAttribute('data-project-worktree-repo') !== 'ferretry'));
    await settleUntil(() => held.length === 10, 'ten others are being read', interact);
    await interact(() => screen.show(() => true));
    await interact(async () => await mounted.render(drawnAs(client, own('/work/moved'))));
    await interact(() => screen.show(() => true));
    await answerAll();
    expect(
      mounted.container
        .querySelector('[data-project-worktree-repo="moved"]')
        ?.getAttribute('data-project-worktree-state'),
    ).toBe('ready');
    expect(calls.filter(call => call.query?.project !== undefined)).toHaveLength(1);
    await mounted.unmount();
  });

  it('a repository scrolled away before its turn stays unread, says no failure, and is read when it is back', async () => {
    const screen = new Screen();
    restore();
    restore = using(screen.watcher());
    const calls: Call[] = [];
    const project = many(11);
    const held: (() => void)[] = [];
    const client = page(
      {
        [LIST]: async (call: Call) => {
          await new Promise<void>(resolve => held.push(resolve));
          return listAnswer(call.query?.commonDir ?? '', []);
        },
      },
      calls,
      project,
    );
    const mounted = await draw(client, project);
    const state = (): string | null | undefined =>
      mounted.container
        .querySelector('[data-project-worktree-repo="r10"]')
        ?.getAttribute('data-project-worktree-state');
    await interact(() => screen.show(() => true));
    await settleUntil(() => held.length === 10, 'the first ten', interact);
    await interact(() => screen.show(() => false));
    await interact(async () => {
      for (const go of held.splice(0)) go();
      await pause();
    });
    expect(asked(calls)).not.toContain('r10');
    expect(state()).toBe('unread');
    await interact(() => screen.show(showing('r10')));
    await settleUntil(() => held.length === 1, 'the one that is back', interact);
    await interact(() => held.splice(0)[0]?.());
    await settleUntil(() => state() === 'ready', 'its rows', interact);
    await mounted.unmount();
  });

  it('a page opened again draws the last lists at once, and reads them again behind that', async () => {
    const calls: Call[] = [];
    let release: () => void = () => undefined;
    let wait: Promise<void> = Promise.resolve();
    const client = page(
      {
        [LIST]: async (call: Call) => {
          await wait;
          return listAnswer(call.query?.commonDir ?? '', ANSWERS[call.query?.commonDir ?? ''] ?? []);
        },
      },
      calls,
    );
    const first = await draw(client, TWO);
    await ready(first);
    await first.unmount();
    wait = new Promise(resolve => {
      release = resolve;
    });
    const second = await draw(client, TWO);
    expect(second.container.querySelectorAll('[data-project-worktree-state="ready"]')).toHaveLength(2);
    expect(second.container.textContent).toContain('feat/nav');
    await settleUntil(() => asked(calls).length === 4, 'the second reads', interact);
    release();
    await interact(pause);
    await second.unmount();
  });

  it('a repository that is gone since the page was open says why, and its old rows are not drawn again', async () => {
    const calls: Call[] = [];
    let gone = false;
    const client = page(
      {
        [LIST]: (call: Call) =>
          gone && repoOf(call) === 'site'
            ? refusal(422, 'The folder of this repository is gone.', 'invalid_common_directory')
            : listAnswer(call.query?.commonDir ?? '', ANSWERS[call.query?.commonDir ?? ''] ?? []),
      },
      calls,
    );
    const state = (mounted: Mounted): string | null | undefined =>
      mounted.container
        .querySelector('[data-project-worktree-repo="site"]')
        ?.getAttribute('data-project-worktree-state');
    const first = await draw(client, TWO);
    await ready(first);
    await first.unmount();
    gone = true;
    const second = await draw(client, TWO);
    await settleUntil(() => state(second) === 'failed', 'the reason in place of the old rows', interact);
    expect(second.container.textContent).toContain('The folder of this repository is gone.');
    expect(second.container.querySelectorAll('[data-project-worktree-state="ready"]')).toHaveLength(1);
    await second.unmount();
    // Not kept either: opened once more, it never shows the old rows.
    const third = await draw(client, TWO);
    expect(state(third)).not.toBe('ready');
    await settleUntil(() => state(third) === 'failed', 'the reason again', interact);
    await third.unmount();
  });

  it('a linked checkout whose repository is still far down says so, never that it failed, and is gone once that one is read', async () => {
    const screen = new Screen();
    restore();
    restore = using(screen.watcher());
    const calls: Call[] = [];
    const project = many(3);
    const client = page(
      {
        [LIST]: (call: Call) =>
          repoOf(call) === 'r0'
            ? refusal(422, 'this is a linked checkout; its repository lists it', 'linked_checkout')
            : listAnswer(
                call.query?.commonDir ?? '',
                (repoOf(call) === 'r2' ? ['r2', 'r0'] : ['r1']).map(name =>
                  row(`/work/ferretry/${name}`, 'main', { main: name === repoOf(call), tracked: 'none' }),
                ),
              ),
      },
      calls,
      project,
    );
    const mounted = await draw(client, project);
    const group = () => mounted.container.querySelector('[data-project-worktree-repo="r0"]');
    await interact(() => screen.show(showing('r0', 'r1')));
    await settleUntil(() => group()?.getAttribute('data-project-worktree-state') === 'linked', 'what it is', interact);
    expect(group()?.textContent).toContain('A linked checkout. Its own repository lists it.');
    expect(mounted.container.textContent).not.toContain('Could not read');
    await interact(() => screen.show(showing('r2')));
    await settleUntil(() => group() === null, 'it is folded into its repository', interact);
    await mounted.unmount();
  });

  it('rows read since the page opened stay when a later read of them fails', async () => {
    const calls: Call[] = [];
    let down = false;
    const client = page(
      {
        [LIST]: (call: Call) =>
          down
            ? refusal(503, 'Not now.', 'busy')
            : listAnswer(call.query?.commonDir ?? '', ANSWERS[call.query?.commonDir ?? ''] ?? []),
      },
      calls,
    );
    const mounted = await draw(client, TWO);
    await ready(mounted);
    down = true;
    await interact(() => emit(client, { ferret: 'new', generation: 1, state: 'starting' }));
    await settleUntil(() => asked(calls).length === 4, 'the later reads', interact);
    await interact(pause);
    expect(mounted.container.querySelectorAll('[data-project-worktree-state="ready"]')).toHaveLength(2);
    await mounted.unmount();
  });

  it('a group that hid itself and is back is watched again', async () => {
    const screen = new Screen();
    restore();
    restore = using(screen.watcher());
    const calls: Call[] = [];
    let broken = true;
    const project = many(2);
    const client = page(
      {
        [LIST]: (call: Call) => {
          if (repoOf(call) === 'r1' && broken) return refusal(422, 'Not a repository.', 'invalid_common_directory');
          const folders = repoOf(call) === 'r0' ? ['r0', 'r1'] : ['r1'];
          return listAnswer(
            call.query?.commonDir ?? '',
            folders.map(name =>
              row(`/work/ferretry/${name}`, 'main', { main: name === repoOf(call), tracked: 'none', ferrets: [] }),
            ),
          );
        },
      },
      calls,
      project,
    );
    const mounted = await draw(client, project);
    const drawn = (): number => mounted.container.querySelectorAll('[data-project-worktree-repo="r1"]').length;
    await interact(() => screen.show(() => true));
    await settleUntil(() => asked(calls).length === 2 && drawn() === 0, 'the group that hid itself', interact);
    broken = false;
    await interact(() => emit(client, { ferret: 'new', generation: 1, state: 'starting' }));
    await settleUntil(() => drawn() === 1, 'the group is back', interact);
    await interact(() => screen.show(showing('r0')));
    calls.length = 0;
    await interact(async () => {
      emit(client, { ferret: 'other', generation: 2, state: 'starting' });
      await pause();
    });
    expect(asked(calls)).toEqual(['r0']);
    await mounted.unmount();
  });

  it('a change of one ferret reads the repositories it stands in, and one off the screen only when it is scrolled to', async () => {
    const screen = new Screen();
    restore();
    restore = using(screen.watcher());
    const calls: Call[] = [];
    const project = many(4);
    const client = page(lists({ r1: ['anna'], r3: ['bert'] }), calls, project);
    const mounted = await draw(client, project);
    await interact(() => screen.show(() => true));
    await settleUntil(() => asked(calls).length === 4, 'all four', interact);
    // The first change of each ferret settles where it stands.
    await interact(async () => {
      emit(client, { ferret: 'anna', generation: 1, state: 'working' });
      emit(client, { ferret: 'bert', generation: 2, state: 'working' });
      await pause();
    });
    calls.length = 0;
    await interact(async () => {
      emit(client, { ferret: 'anna', generation: 3, state: 'idle' });
      await pause();
    });
    expect(asked(calls)).toEqual(['r1']);
    calls.length = 0;
    await interact(() => screen.show(showing('r0')));
    await interact(async () => {
      emit(client, { ferret: 'bert', generation: 4, state: 'idle' });
      await pause();
    });
    expect(asked(calls)).toEqual([]);
    await interact(() => screen.show(showing('r3')));
    await settleUntil(() => asked(calls).length === 1, 'the one with a change that waited', interact);
    expect(asked(calls)).toEqual(['r3']);
    await mounted.unmount();
  });
});

describe('the project page: Branches & worktrees (F-120, F-121)', () => {
  it('reads each repository once however often the page is drawn or the same record is read again; a changed record is read anew', async () => {
    const calls: Call[] = [];
    let record: ProjectInfo = TWO;
    // The daemon's answer is new objects every time, as over the wire.
    const client = page({ 'GET /v1/projects': () => [structuredClone(record)] }, calls);
    const mounted = await open(client);
    await ready(mounted);
    const again = async (): Promise<void> => {
      await interact(async () => void (await projectsStoreFor(client).refresh()));
      await interact(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
    };
    const asked = (): (string | undefined)[] =>
      calls.filter(call => call.route === LIST).map(call => call.query?.commonDir);
    for (let drawing = 0; drawing < 3; drawing += 1) await again();
    expect(calls.filter(call => call.route === 'GET /v1/projects').length).toBeGreaterThanOrEqual(4);
    expect(asked()).toEqual(['/work/ferretry/site/.git', '/work/ferretry/docs/.git']);

    // A repository that was added shows, and is read.
    record = ProjectInfoSchema.parse({
      ...TWO,
      repos: [...(TWO.repos ?? []), { path: 'tools', remote: 'https://github.com/fake-org/tools', provider: 'github' }],
    });
    await again();
    await settleUntil(
      () => mounted.container.querySelectorAll('[data-project-worktree-state="ready"]').length === 3,
      'the added repository',
      interact,
    );
    expect(asked()).toContain('/work/ferretry/tools/.git');

    // The project's folder moved: every repository is asked for at its new place.
    record = ProjectInfoSchema.parse({ ...TWO, path: '/work/moved' });
    await again();
    await settleUntil(() => asked().includes('/work/moved/docs/.git'), 'the new place', interact);
    expect(asked()).toContain('/work/moved/site/.git');
    await mounted.unmount();
  });

  it('with 100 repositories never more than ten lists are being read at once, so a Send always has a place', async () => {
    let live = 0;
    let most = 0;
    const calls: Call[] = [];
    const many = ProjectInfoSchema.parse({
      ...PROJECT,
      repos: Array.from({ length: 100 }, (_, n) => ({
        path: `r${String(n)}`,
        remote: `https://github.com/fake-org/r${String(n)}`,
        provider: 'github',
      })),
    });
    const client = page(
      {
        [LIST]: async (call: Call) => {
          live += 1;
          most = Math.max(most, live);
          await new Promise<void>(resolve => setTimeout(resolve, 2));
          live -= 1;
          return listAnswer(call.query?.commonDir ?? '', []);
        },
      },
      calls,
      many,
    );
    const mounted = await mount(
      <RouterProvider>
        <ProjectWorktrees client={client} project={many} />
      </RouterProvider>,
    );
    await settleUntil(
      () => mounted.container.querySelectorAll('[data-project-worktree-state="ready"]').length === 100,
      'all 100 read',
      interact,
    );
    expect(calls.filter(call => call.route === LIST)).toHaveLength(100);
    expect(most).toBeLessThanOrEqual(10);
    expect(most).toBeGreaterThan(1);
    await mounted.unmount();
  });

  it('a ferret list that fails does not hold the worktree reads, and one that never answers holds them only for the hold', async () => {
    const failed: Call[] = [];
    const first = await open(page({ 'GET /v1/ferrets': refusal(500, 'the daemon is away', 'away') }, failed));
    await ready(first);
    expect(failed.filter(call => call.route === LIST)).toHaveLength(2);
    await first.unmount();

    const silent: Call[] = [];
    const never = await mount(
      <RouterProvider>
        <ProjectWorktrees
          client={page({ 'GET /v1/ferrets': () => new Promise(() => undefined) }, silent)}
          project={TWO}
          start={false}
          holdMs={30}
        />
      </RouterProvider>,
    );
    expect(silent.filter(call => call.route === LIST)).toHaveLength(0);
    await settleUntil(
      () => silent.filter(call => call.route === LIST).length === 2,
      'the reads after the hold',
      interact,
    );
    await never.unmount();
  });

  it('asks for the ferret list first: no worktree list is read until it has answered, then every repository at once', async () => {
    const calls: Call[] = [];
    let release: (() => void) | undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const mounted = await open(
      page(
        {
          'GET /v1/ferrets': async () => {
            await held;
            return [];
          },
        },
        calls,
      ),
    );
    await interact(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
    expect(calls.filter(call => call.route === LIST)).toHaveLength(0);
    release?.();
    await ready(mounted);
    expect(calls.filter(call => call.route === LIST)).toHaveLength(2);
    await mounted.unmount();
  });

  it('F-120: lists the branches and worktrees of every repository the project holds', async () => {
    const calls: Call[] = [];
    const mounted = await open(page({}, calls));
    await ready(mounted);
    const rows = [...mounted.container.querySelectorAll('[data-project-worktree]')].map(node =>
      node.getAttribute('data-project-worktree'),
    );
    expect(rows).toEqual([
      '/work/ferretry/site',
      '/work/trees/site-nav',
      '/work/ferretry/docs',
      '/home/fake/old-docs-checkout',
    ]);
    const text = mounted.container.textContent ?? '';
    for (const branch of ['main', 'feat/nav', 'trunk', 'docs/old-fix']) expect(text).toContain(branch);
    expect(text).toContain('uncommitted changes');
    expect(text).toContain('2 ahead');
    expect(text).toContain('5 behind');
    expect(calls.filter(call => call.route === LIST).map(call => call.query)).toEqual([
      { commonDir: '/work/ferretry/site/.git', moveProject: PROJECT.id },
      { commonDir: '/work/ferretry/docs/.git', moveProject: PROJECT.id },
    ]);
    await mounted.unmount();
  });

  it('counts only ferrets that are working, and names the others by what they are doing', async () => {
    const calls: Call[] = [];
    const ferrets = (...state: ('working' | 'starting' | 'idle' | 'unknown')[]) =>
      state.map((activity, index) => ({ id: `f${index}`, active: true, activity }));
    const mounted = await open(
      page(
        {
          [LIST]: (call: Call) => {
            const dir = call.query?.commonDir ?? '';
            return listAnswer(
              dir,
              (ANSWERS[dir] ?? []).map(r =>
                r.path === '/work/ferretry/site'
                  ? { ...r, ferrets: ferrets('working', 'idle', 'idle', 'idle', 'starting', 'unknown') }
                  : r.path === '/work/trees/site-nav'
                    ? {
                        ...r,
                        ferrets: [...ferrets('idle'), { id: 'gone', active: false, activity: 'unknown' as const }],
                      }
                    : r,
              ),
            );
          },
        },
        calls,
      ),
    );
    await ready(mounted);
    const line = (path: string) =>
      mounted.container.querySelector(`[data-project-worktree="${path}"]`)?.textContent ?? '';
    for (const words of ['1 ferret working', '3 ferrets idle', '1 ferret starting', '1 ferret present'])
      expect(line('/work/ferretry/site')).toContain(words);
    expect(line('/work/trees/site-nav')).toContain('1 ferret idle');
    expect(line('/work/trees/site-nav')).not.toContain('working');
    await mounted.unmount();
  });

  it('reads the checkouts again when a ferret changes state, so working and idle follow `fy ps`', async () => {
    const calls: Call[] = [];
    let activity: 'working' | 'idle' = 'working';
    const client = page(
      {
        [LIST]: (call: Call) => {
          const dir = call.query?.commonDir ?? '';
          return listAnswer(
            dir,
            (ANSWERS[dir] ?? []).map(r =>
              r.path === '/work/ferretry/site' ? { ...r, ferrets: [{ id: 'f0', active: true, activity }] } : r,
            ),
          );
        },
      },
      calls,
    );
    const mounted = await open(client);
    await ready(mounted);
    const line = () =>
      mounted.container.querySelector('[data-project-worktree="/work/ferretry/site"]')?.textContent ?? '';
    expect(line()).toContain('1 ferret working');
    const reads = () => calls.filter(call => call.route === LIST).length;
    const before = reads();

    activity = 'idle';
    emit(client, { ferret: 'f0', generation: 2, state: 'idle' });
    await settleUntil(() => line().includes('1 ferret idle'), 'the idle ferret', interact);
    expect(line()).not.toContain('working');
    expect(reads()).toBeGreaterThan(before);

    activity = 'working';
    emit(client, { ferret: 'f0', generation: 3, state: 'working' });
    await settleUntil(() => line().includes('1 ferret working'), 'the working ferret', interact);
    expect(line()).not.toContain('idle');
    await mounted.unmount();
  });

  it('drops a delayed older reply: an idle event reply is never reverted by the slow mount read', async () => {
    const calls: Call[] = [];
    const withActivity = (dir: string, activity: 'working' | 'idle') =>
      listAnswer(
        dir,
        (ANSWERS[dir] ?? []).map(r =>
          r.path === '/work/ferretry/site' ? { ...r, ferrets: [{ id: 'f0', active: true, activity }] } : r,
        ),
      );
    // The mount read is sent first but answers last; the read an event sends answers at once.
    let releaseMount: () => void = () => undefined;
    const mountReply = new Promise<void>(resolve => {
      releaseMount = resolve;
    });
    let siteReads = 0;
    const client = page(
      {
        [LIST]: async (call: Call) => {
          const dir = call.query?.commonDir ?? '';
          if (!(ANSWERS[dir] ?? []).some(r => r.path === '/work/ferretry/site')) return withActivity(dir, 'idle');
          siteReads += 1;
          if (siteReads > 1) return withActivity(dir, 'idle');
          await mountReply;
          return withActivity(dir, 'working');
        },
      },
      calls,
    );
    const mounted = await open(client);
    const line = () =>
      mounted.container.querySelector('[data-project-worktree="/work/ferretry/site"]')?.textContent ?? '';
    await settleUntil(() => calls.filter(c => c.route === LIST).length > 0, 'the mount read', interact);

    emit(client, { ferret: 'f0', generation: 2, state: 'idle' });
    await settleUntil(() => line().includes('1 ferret idle'), 'the idle reply', interact);

    releaseMount();
    await interact(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(line()).toContain('1 ferret idle');
    expect(line()).not.toContain('working');
    await mounted.unmount();
  });

  it('F-121: offers to adopt only a stray checkout, never a tracked one or the main checkout', async () => {
    const mounted = await open(page({}, []));
    await ready(mounted);
    const offers = [...mounted.container.querySelectorAll('[data-project-worktree-offer]')].map(node =>
      node.getAttribute('data-project-worktree-offer'),
    );
    expect(offers).toEqual(['/home/fake/old-docs-checkout']);
    expect(mounted.container.textContent).toContain('exactly where it is');
    await mounted.unmount();
  });

  it('F-121: adopting sends the checkout’s path, then reads the repository again', async () => {
    const calls: Call[] = [];
    const adopted = new Set<string>();
    const mounted = await open(
      page(
        {
          [ADOPT]: (call: Call) => {
            adopted.add((call.body as { path: string }).path);
            return {};
          },
          [LIST]: (call: Call) => {
            const dir = call.query?.commonDir ?? '';
            return listAnswer(
              dir,
              (ANSWERS[dir] ?? []).map(r =>
                adopted.has(r.path) ? row(r.path, r.live.branch ?? '', { tracked: 'adopted' }) : r,
              ),
            );
          },
        },
        calls,
      ),
    );
    await ready(mounted);
    await interact(() =>
      must(mounted.container.querySelector('[data-project-worktree-adopt]'), 'the adopt button').dispatchEvent(
        clickEvent(),
      ),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-project-worktree-offer]') === null,
      'the offer gone after adoption',
      interact,
    );
    expect(calls.filter(call => call.route === ADOPT).map(call => call.body)).toEqual([
      { path: '/home/fake/old-docs-checkout' },
    ]);
    expect(
      mounted.container
        .querySelector('[data-project-worktree="/home/fake/old-docs-checkout"]')
        ?.getAttribute('data-project-worktree-tracked'),
    ).toBe('adopted');
    await mounted.unmount();
  });

  it('quotes the daemon’s refusal of an adoption and keeps the offer', async () => {
    const mounted = await open(page({ [ADOPT]: refusal(409, 'that checkout is in use.', 'worktree_busy') }, []));
    await ready(mounted);
    await interact(() =>
      must(mounted.container.querySelector('[data-project-worktree-adopt]'), 'the adopt button').dispatchEvent(
        clickEvent(),
      ),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-project-worktree-refused]') !== null,
      'the refusal',
      interact,
    );
    expect(mounted.container.querySelector('[data-project-worktree-refused]')?.textContent).toContain(
      'that checkout is in use.',
    );
    expect(mounted.container.querySelector('[data-project-worktree-offer]')).not.toBeNull();
    await mounted.unmount();
  });

  it('says a repository could not be read instead of calling it empty, and still draws the other one', async () => {
    const mounted = await open(
      page(
        {
          [LIST]: (call: Call) => {
            if (call.query?.commonDir === '/work/ferretry/docs/.git') throw refusal(422, 'not a git common directory.');
            return listAnswer(call.query?.commonDir ?? '', ANSWERS[call.query?.commonDir ?? ''] ?? []);
          },
        },
        [],
      ),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-project-worktree-state="failed"]') !== null,
      'the failed repository',
      interact,
    );
    expect(mounted.container.querySelector('[data-project-worktree-state="failed"]')?.textContent).toContain(
      'not a git common directory.',
    );
    expect(mounted.container.querySelector('[data-project-worktree="/work/trees/site-nav"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('MUST 1: lists a project whose record has a common directory but no saved repositories (repos absent)', async () => {
    const calls: Call[] = [];
    const own = ProjectInfoSchema.parse({ ...PROJECT, git: { commonDirectory: '/work/ferretry/.git' } });
    const mounted = await mount(
      <AtTab project={PROJECT.id} tab="ferrets">
        <RouterProvider>
          <ProjectDetailPage
            client={page(
              {
                [LIST]: () =>
                  listAnswer('/work/ferretry/.git', [
                    row('/work/ferretry', 'main', { main: true, tracked: 'none' }),
                    row('/work/trees/nav', 'feat/nav'),
                  ]),
              },
              calls,
              own,
            )}
            daemon="workstation"
            projectId={PROJECT.id}
          />
        </RouterProvider>
      </AtTab>,
    );
    await settleUntil(
      () => mounted.container.querySelectorAll('[data-project-worktree]').length === 2,
      'both worktrees listed',
      interact,
    );
    expect(mounted.container.querySelector('[data-project-worktrees="none"]')).toBeNull();
    // R2-1: the project's own repository is asked about by the project's id; the daemon owns the directory.
    expect(calls.filter(call => call.route === LIST).map(call => call.query)).toEqual([{ project: PROJECT.id }]);
    await mounted.unmount();
  });

  it('MUST 2: a project that is itself a linked checkout asks its recorded common directory, never its own .git file', async () => {
    const calls: Call[] = [];
    const linked = ProjectInfoSchema.parse({
      ...PROJECT,
      git: { commonDirectory: '/work/main/.git' },
      repos: [{ path: '.' }],
    });
    const mounted = await mount(
      <AtTab project={PROJECT.id} tab="ferrets">
        <RouterProvider>
          <ProjectDetailPage
            client={page(
              {
                [LIST]: (call: Call) =>
                  call.query?.project === PROJECT.id
                    ? listAnswer('/work/main/.git', [
                        row('/work/main', 'main', { main: true, tracked: 'none' }),
                        row('/work/ferretry', 'feat/this'),
                      ])
                    : refusal(422, 'not a git common directory.'),
              },
              calls,
              linked,
            )}
            daemon="workstation"
            projectId={PROJECT.id}
          />
        </RouterProvider>
      </AtTab>,
    );
    await settleUntil(
      () => mounted.container.querySelectorAll('[data-project-worktree]').length === 2,
      'main and linked branches listed',
      interact,
    );
    expect(mounted.container.querySelector('[data-project-worktree-state="failed"]')).toBeNull();
    expect(calls.filter(call => call.route === LIST).map(call => call.query)).toEqual([{ project: PROJECT.id }]);
    await mounted.unmount();
  });

  it('MUST 2: a repository found inside the folder that is a linked checkout of a listed one is folded into it, not drawn as failed', async () => {
    const nested = ProjectInfoSchema.parse({ ...PROJECT, repos: [{ path: 'site' }, { path: 'site-wt' }] });
    const mounted = await open(
      page(
        {
          [LIST]: (call: Call) =>
            call.query?.commonDir === '/work/ferretry/site/.git'
              ? listAnswer('/work/ferretry/site/.git', [
                  row('/work/ferretry/site', 'main', { main: true, tracked: 'none' }),
                  row('/work/ferretry/site-wt', 'feat/wt'),
                ])
              : refusal(422, 'not a git common directory.'),
        },
        [],
        nested,
      ),
    );
    await settleUntil(
      () => mounted.container.querySelectorAll('[data-project-worktree]').length === 2,
      'the listed repository',
      interact,
    );
    await settleUntil(
      () => mounted.container.querySelectorAll('[data-project-worktree-repo]').length === 1,
      'the folded repository gone',
      interact,
    );
    expect(mounted.container.querySelector('[data-project-worktree-state="failed"]')).toBeNull();
    await mounted.unmount();
  });

  it('SHOULD 3: a detached or missing stray checkout gets the reason instead of an Adopt button the daemon would refuse', async () => {
    const mounted = await open(
      page(
        {
          [LIST]: (call: Call) =>
            listAnswer(call.query?.commonDir ?? '', [
              row('/work/a/main', 'main', { main: true, tracked: 'none' }),
              row('/work/a/detached', '', { tracked: 'none', live: { branch: undefined, detached: true } }),
              row('/work/a/gone', 'old', {
                tracked: 'none',
                live: { prunable: 'gitdir file points to non-existent location' },
              }),
              row('/work/a/fine', 'fine', { tracked: 'none' }),
            ]),
        },
        [],
      ),
    );
    await ready(mounted);
    const offers = [...mounted.container.querySelectorAll('[data-project-worktree-adopt]')].map(node =>
      node.getAttribute('data-project-worktree-adopt'),
    );
    expect(offers).toEqual(['/work/a/fine', '/work/a/fine']);
    const reasons = [...mounted.container.querySelectorAll('[data-project-worktree-no-adopt]')].map(node => [
      node.getAttribute('data-project-worktree-no-adopt'),
      node.textContent,
    ]);
    expect(reasons).toHaveLength(4);
    expect(String(reasons[0]?.[1])).toContain('detached HEAD');
    expect(String(reasons[1]?.[1])).toContain('missing on disk');
    await mounted.unmount();
  });

  it('says so when the project holds no repository', async () => {
    const mounted = await open(page({}, [], PROJECT));
    expect(mounted.container.querySelector('[data-project-worktrees="none"]')).not.toBeNull();
    await mounted.unmount();
  });
});
