import { describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { PullsClient } from '../../../app/lib/client.ts';
import { ProjectChecksSource, ProjectRuns } from '../../../app/features/list/project-ci.tsx';
import { pullsWithCi } from '../../../app/features/list/project-ci-model.ts';
import type { WatchOverview } from '../../../contract/index.ts';
import { mixed, OTHER, overview, PROJECT, pull, REPO, view } from '../../fixtures/pulls-list-views.ts';

const fake = (current: () => WatchOverview | Error): PullsClient => ({
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/watch') {
      const answer = current();
      if (answer instanceof Error) throw answer;
      return answer;
    }
    if (route === 'GET /v1/projects') return [];
    throw new Error(`unexpected ${route}`);
  }) as PullsClient['call'],
});

const href = (_daemon: string, _plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/box/${screen}/${params.number ?? ''}`;

const shown = async (mounted: Mounted, selector: string): Promise<void> =>
  await settleUntil(() => mounted.container.querySelector(selector) !== null, selector, interact);

const runs = (client: PullsClient, navigated: string[] = []) => (
  <RouterProvider>
    <ScreenHrefProvider href={href}>
      <ProjectRuns client={client} daemon="box" project={PROJECT} onNavigate={to => navigated.push(to)} />
    </ScreenHrefProvider>
  </RouterProvider>
);

const withRepo = (...pulls: ReturnType<typeof pull>[]) =>
  view({ repos: [{ repo: REPO, account: 'github-1', login: 'me', checkedAt: '2026-02-03T11:59:00Z', pulls }] });

describe('the PRs a project page reads for CI', () => {
  const one = mixed().projects[0];

  it('lists every open PR that has CI, newest update first, a tie on the higher number', () => {
    const rows = pullsWithCi(must(one, 'the project'));
    expect(rows.map(each => each.pull.number)).toEqual([4, 2, 1, 3]);
    const none = overview(withRepo(pull(7, { ci: 'none' }), pull(8, { ci: 'passing' }))).projects[0];
    expect(pullsWithCi(must(none, 'the project')).map(each => each.pull.number)).toEqual([8]);
  });

  it('breaks an equal update time on the PR number, so the order never flickers', () => {
    const same = overview(withRepo(pull(5), pull(6))).projects[0];
    expect(pullsWithCi(must(same, 'the project')).map(each => each.pull.number)).toEqual([6, 5]);
  });

  it('counts only the owner’s own PRs that are red', () => {
    expect(redChecks(must(one, 'the project')).map(each => each.pull.number)).toEqual([1]);
    const theirs = overview(withRepo(pull(9, { ci: 'failing', mine: false }))).projects[0];
    expect(redChecks(must(theirs, 'the project'))).toEqual([]);
  });
});

describe('the Runs tab', () => {
  it('draws a row per PR with its CI word, each opening that PR’s CI', async () => {
    const navigated: string[] = [];
    const mounted = await mount(
      runs(
        fake(() => mixed()),
        navigated,
      ),
    );
    await shown(mounted, '[data-project-runs]');
    expect(
      [...mounted.container.querySelectorAll('[data-run-ci]')].map(each => each.getAttribute('data-run-ci')),
    ).toEqual(['passing', 'running', 'failing', 'queued']);
    const first = must(mounted.container.querySelector('[data-run-row] a'), 'the first row link');
    expect(first.getAttribute('href')).toBe('/d/box/pull-ci/4');
    await mounted.unmount();
  });

  it('says so when no PR has CI, and when the project is not in the overview', async () => {
    const quiet = await mount(runs(fake(() => overview(withRepo(pull(1, { ci: 'none' }))))));
    await shown(quiet, '[data-runs-empty]');
    await quiet.unmount();
    const unknown = await mount(runs(fake(() => overview(view({ project: OTHER })))));
    await shown(unknown, '[data-runs-empty]');
    await unknown.unmount();
  });

  it('keeps the last good rows across a tab change and a failed refresh, and says it could not refresh', async () => {
    let answer: WatchOverview | Error = mixed();
    let wake: (() => void) | undefined;
    const client: PullsClient = {
      ...fake(() => answer),
      subscribe: ((_event: unknown, handler: () => void) => {
        wake = handler;
        return () => undefined;
      }) as never,
    };
    const first = await mount(runs(client));
    await shown(first, '[data-project-runs]');
    await first.unmount();
    // The tab is opened again: the rows kept from the last read are drawn at once, before any new read lands.
    answer = new Error('daemon is offline');
    const again = await mount(runs(client));
    expect(again.container.querySelector('[data-project-runs]')).not.toBeNull();
    await interact(() => wake?.());
    await settleUntil(
      () => again.container.textContent?.includes('Couldn’t refresh') === true,
      'the refresh line',
      interact,
    );
    expect(again.container.querySelector('[data-project-runs]')).not.toBeNull();
    await again.unmount();
  });

  it('names a failed read', async () => {
    const mounted = await mount(runs(fake(() => new Error('daemon is offline'))));
    await shown(mounted, '[role="status"]');
    expect(mounted.container.textContent).toContain('Could not read CI runs: daemon is offline');
    await mounted.unmount();
  });
});

describe('the needs source (what needs the person in this project)', () => {
  interface Read {
    readonly route: string;
    readonly query?: Record<string, string>;
  }
  const record = (client: PullsClient, reads: Read[]): PullsClient => ({
    ...client,
    call: (async (route: string, init?: { query?: Record<string, string> }) => {
      reads.push({ route, ...(init?.query === undefined ? {} : { query: init.query }) });
      return await client.call(route as never, init as never);
    }) as PullsClient['call'],
  });
  const source = (client: PullsClient, seen: unknown[]) => (
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        <ProjectChecksSource client={client} daemon="box" project={PROJECT} report={need => seen.push(need)} />
      </ScreenHrefProvider>
    </RouterProvider>
  );
  const lastState = (seen: unknown[]): string => (seen.at(-1) as { state: string } | undefined)?.state ?? 'none';
  const refused = Object.assign(new Error('forbidden'), { status: 403 });

  const NEED_TO = `/d/box/projects/${PROJECT}?tab=prs`;
  const withMain = (ci: string, ...pulls: ReturnType<typeof pull>[]) =>
    view({
      repos: [
        {
          repo: REPO,
          account: 'github-1',
          login: 'me',
          checkedAt: '2026-02-03T11:59:00Z',
          pulls,
          main: {
            branch: 'main',
            commits: [{ sha: 'a'.repeat(7), line: 'Fix it', at: '2026-02-03T11:00:00Z' }],
            ci,
            lookedAt: '2026-02-03T11:59:00Z',
          },
        },
      ],
    });
  const NEEDS = [
    { id: 'main-octo/demo', words: 'demo: CI fails on main', to: `/d/box/projects/${PROJECT}?tab=ci` },
    { id: 'yes-octo/demo#1', words: '#1 needs your Yes to merge', to: '/d/box/pull/1' },
  ];

  it('starts as loading, then NAMES what needs the person: CI of main failing and a PR waiting for their Yes', async () => {
    const seen: unknown[] = [];
    const answer = overview(withMain('failing', pull(1, { requestedMe: true, ci: 'passing' })));
    const mounted = await mount(
      source(
        fake(() => answer),
        seen,
      ),
    );
    await settleUntil(() => lastState(seen) === 'ready', 'a report', interact);
    expect(seen[0]).toEqual({ state: 'loading' });
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 2, to: NEED_TO, items: NEEDS } });
    await mounted.unmount();
  });

  it('leaves out what a press would not solve: a red PR check, a draft, a PR whose CI is red or running', async () => {
    const seen: unknown[] = [];
    const answer = overview(
      withMain(
        'passing',
        pull(1, { mine: true, ci: 'failing', requestedMe: true }),
        pull(2, { ci: 'running', requestedMe: true }),
        pull(3, { draft: true, ci: 'passing', requestedMe: true }),
      ),
    );
    const mounted = await mount(
      source(
        fake(() => answer),
        seen,
      ),
    );
    await settleUntil(() => lastState(seen) === 'ready', 'a report', interact);
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 0, to: NEED_TO, items: [] } });
    await mounted.unmount();
  });

  it('says failed, never ready and zero, when the first read fails; and hidden when this device is refused', async () => {
    const seen: unknown[] = [];
    let mounted = await mount(
      source(
        fake(() => new Error('daemon unreachable')),
        seen,
      ),
    );
    await settleUntil(() => lastState(seen) === 'failed', 'a failure', interact);
    expect(seen.at(-1)).toEqual({ state: 'failed' });
    await mounted.unmount();

    const denied: unknown[] = [];
    mounted = await mount(
      source(
        fake(() => refused as never),
        denied,
      ),
    );
    await settleUntil(() => lastState(denied) === 'hidden', 'hidden', interact);
    await mounted.unmount();
  });

  it('keeps the last things beside "failed" when a later read fails, and never speeds up the watcher', async () => {
    const seen: unknown[] = [];
    const reads: Read[] = [];
    let answer: WatchOverview | Error = overview(withMain('failing', pull(1, { requestedMe: true, ci: 'passing' })));
    let wake: (() => void) | undefined;
    const client: PullsClient = {
      ...record(
        fake(() => answer),
        reads,
      ),
      subscribe: ((_event: unknown, handler: () => void) => {
        wake = handler;
        return () => undefined;
      }) as never,
    };
    const mounted = await mount(source(client, seen));
    await settleUntil(() => lastState(seen) === 'ready', 'a report', interact);
    answer = new Error('daemon unreachable');
    await interact(() => wake?.());
    await settleUntil(() => lastState(seen) === 'failed', 'the failure', interact);
    expect(seen.at(-1)).toEqual({ state: 'failed', last: { count: 2, to: NEED_TO, items: NEEDS } });
    const overviews = reads.filter(read => read.route === 'GET /v1/pulls/watch');
    expect(overviews.length).toBeGreaterThanOrEqual(2);
    expect(overviews.every(read => read.query?.passive === '1')).toBe(true);
    await mounted.unmount();
  });
});
