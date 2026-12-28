import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import { ProjectWorktrees } from '../../../app/features/worktrees/project-worktrees.tsx';
import { projectsStoreFor } from '../../../app/views/context.ts';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { AtTab } from './support/at-tab.tsx';
import { type Call, clickEvent, emit, PROJECT, refusal, SWITCH_OFF, scripted } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';
import { ADOPT, ANSWERS, LIST, listAnswer, row } from './support/worktree-fixtures.ts';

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

  it('with 100 repositories never more than twelve lists are being read at once, so a Send always has a place', async () => {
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
    expect(most).toBeLessThanOrEqual(12);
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
