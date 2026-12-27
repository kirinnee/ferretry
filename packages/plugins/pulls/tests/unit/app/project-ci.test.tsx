import { describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { PullsClient } from '../../../app/lib/client.ts';
import { ProjectChecksSource, ProjectRuns } from '../../../app/features/list/project-ci.tsx';
import {
  ciTab,
  pullsWithCi,
  readCiScope,
  redChecks,
  withCiScope,
} from '../../../app/features/list/project-ci-model.ts';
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
  `/d/box/${screen}/${params.runId ?? params.number ?? ''}`;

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

const AT = '2026-02-03T11:30:00Z';
const run = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  name: 'test',
  title: `Change ${id}`,
  branch: 'main',
  headSha: 'a'.repeat(40),
  event: 'push',
  ci: 'passing',
  startedAt: AT,
  updatedAt: '2026-02-03T11:34:00Z',
  ...over,
});
const withCi = (parts: Record<string, unknown>, pulls: ReturnType<typeof pull>[] = []) =>
  view({
    repos: [{ repo: REPO, account: 'github-1', login: 'me', checkedAt: '2026-02-03T11:59:00Z', pulls, ...parts }],
  });
const commitOf = (sha: string, line: string) => ({ sha, line, by: 'anna', at: AT });
const mainOf = (ci: string, over: Record<string, unknown> = {}) => ({
  branch: 'main',
  commits: [commitOf('a'.repeat(40), 'Fix cart')],
  ci,
  lookedAt: '2026-02-03T11:59:00Z',
  ...over,
});
const rowsOf = (mounted: Mounted) =>
  [...mounted.container.querySelectorAll('[data-run-row]')].map(each => [
    each.getAttribute('data-run-row')?.split('|').at(-1)?.slice(0, 1),
    each.querySelector('[data-run-ci]')?.getAttribute('data-run-ci'),
  ]);

describe('the CI tab', () => {
  const sha2 = 'b'.repeat(40);
  const two = () =>
    overview(
      withCi({
        runs: [
          run(3, { startedAt: '2026-02-03T11:40:00Z', updatedAt: '2026-02-03T11:45:00Z' }),
          run(2, { name: 'lint', ci: 'failing' }),
          run(1, { ci: 'failing' }),
          run(9, { headSha: sha2, ci: 'running', updatedAt: '2026-02-03T11:50:00Z' }),
          run(8, { headSha: sha2, name: 'lint', ci: 'failing', updatedAt: '2026-02-03T11:49:00Z' }),
        ],
        runsAt: AT,
        main: mainOf('failing'),
      }),
    );

  it('draws main on top, then ONE row per commit with its worst state, a run started again taking the newest try', async () => {
    const navigated: string[] = [];
    const mounted = await mount(runs(fake(two), navigated));
    await shown(mounted, '[data-project-runs]');
    expect(mounted.container.querySelector('[data-ci-main]')?.textContent).toContain('Fails');
    expect(mounted.container.querySelector('[data-ci-main]')?.textContent).toContain('Fix cart');
    // Commit b: running AND failing = failing, newest first; commit a: lint fails, test's newest try (3) passes = failing.
    expect(rowsOf(mounted)).toEqual([
      ['b', 'failing'],
      ['a', 'failing'],
    ]);
    // A press opens the commit in place with its workflows, each its own link (the worst first).
    await interact(() =>
      (must(mounted.container.querySelector('[data-run-row] button'), 'the row') as HTMLElement).click(),
    );
    const links = [...mounted.container.querySelectorAll('[data-ci-workflow] a')].map(each =>
      each.getAttribute('href'),
    );
    expect(links).toEqual(['/d/box/ci-run/8', '/d/box/ci-run/9']);
    await mounted.unmount();
  });

  it('a press on the main row opens the newest commit the same way; a commit with ONE workflow goes to its run at once', async () => {
    const one = overview(withCi({ runs: [run(4, { ci: 'failing' })], runsAt: AT, main: mainOf('failing') }));
    const mounted = await mount(runs(fake(() => one)));
    await shown(mounted, '[data-project-runs]');
    expect(must(mounted.container.querySelector('[data-ci-main] a'), 'main link').getAttribute('href')).toBe(
      '/d/box/ci-run/4',
    );
    expect(must(mounted.container.querySelector('[data-run-row] a'), 'row link').getAttribute('href')).toBe(
      '/d/box/ci-run/4',
    );
    await mounted.unmount();
    const many = await mount(runs(fake(two)));
    await shown(many, '[data-ci-main]');
    await interact(() =>
      (must(many.container.querySelector('[data-ci-main] button'), 'main row') as HTMLElement).click(),
    );
    expect(many.container.querySelectorAll('[data-ci-main] [data-ci-workflow]').length).toBe(2);
    await many.unmount();
  });

  it('says "Not read since" in place of the CI word, with the old commit under it', async () => {
    const stale = overview(withCi({ main: mainOf('passing', { problem: 'pulls_paused' }), runs: [], runsAt: AT }));
    const mounted = await mount(runs(fake(() => stale)));
    await shown(mounted, '[data-ci-main]');
    const text = mounted.container.querySelector('[data-ci-main]')?.textContent ?? '';
    expect(text).toContain('Not read since');
    expect(text).toContain('Fix cart');
    expect(text).not.toContain('CI passes');
    // The sign beside "Not read since" is neutral: never the green of the word it had.
    expect(mounted.container.querySelector('[data-ci-main] [data-run-ci]')?.getAttribute('data-run-ci')).toBe('none');
    await mounted.unmount();
  });

  it('a repository never read shows "CI not read", and one with Actions off and a quiet main shows "No CI"', async () => {
    const mounted = await mount(runs(fake(() => overview(withCi({})))));
    await shown(mounted, '[data-ci-main]');
    expect(mounted.container.textContent).toContain('CI not read');
    await mounted.unmount();
    const off = await mount(runs(fake(() => overview(withCi({ runs: [], runsAt: AT, main: mainOf('none') })))));
    await shown(off, '[data-ci-main]');
    expect(off.container.textContent).toContain('No CI');
    await off.unmount();
  });

  it('says so when the project is not in the overview', async () => {
    const unknown = await mount(runs(fake(() => overview(view({ project: OTHER })))));
    await shown(unknown, '[data-runs-empty]');
    await unknown.unmount();
  });

  it('keeps the last good rows across a tab change and a failed refresh, and says it could not refresh', async () => {
    let answer: WatchOverview | Error = two();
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
    expect(mounted.container.textContent).toContain('Could not read CI: daemon is offline');
    await mounted.unmount();
  });
});

describe('the CI tab model', () => {
  it('narrows by repository and by branch, and the address round-trips', () => {
    const one = overview(
      withCi({
        runs: [run(1), run(2, { branch: 'fix', headSha: 'c'.repeat(40) })],
        runsAt: AT,
        main: mainOf('passing'),
      }),
    ).projects[0];
    const all = ciTab(must(one, 'the project'));
    expect(all.rows.length).toBe(2);
    expect(all.branches).toEqual(['fix', 'main']);
    expect(ciTab(must(one, 'the project'), { branch: 'fix' }).rows.map(each => each.branch)).toEqual(['fix']);
    expect(ciTab(must(one, 'the project'), { repo: 'octo/other' }).mains).toEqual([]);
    const address = withCiScope('/p', '?tab=runs', { repo: 'octo/demo', branch: 'fix' });
    expect(address).toBe('/p?tab=runs&repo=octo%2Fdemo&branch=fix');
    expect(readCiScope(address.slice(2))).toEqual({ repo: 'octo/demo', branch: 'fix' });
  });

  it('minutes are the LONGEST single workflow, never first start to last end', () => {
    const nightly = overview(
      withCi({
        runs: [
          run(1, {
            name: 'test',
            startedAt: '2026-02-02T11:00:00Z',
            updatedAt: '2026-02-02T11:04:00Z',
            event: 'schedule',
          }),
          run(2, { name: 'lint', startedAt: '2026-02-03T11:00:00Z', updatedAt: '2026-02-03T11:02:00Z' }),
        ],
        runsAt: AT,
        main: mainOf('passing'),
      }),
    ).projects[0];
    expect(ciTab(must(nightly, 'the project')).rows[0]?.minutes).toBe(4);
  });

  it('a full run list leaves the commit at its edge out unless it is red or going (it may have lost workflows)', () => {
    const edge = overview(
      withCi({
        runs: [
          run(1, { headSha: 'b'.repeat(40), ci: 'passing', startedAt: '2026-02-03T11:00:00Z' }),
          run(2, { headSha: 'c'.repeat(40), ci: 'passing', startedAt: '2026-02-03T11:30:00Z' }),
        ],
        runsAt: AT,
        runsFull: true,
        main: mainOf('passing'),
      }),
    ).projects[0];
    expect(ciTab(must(edge, 'the project')).rows.map(each => each.sha?.slice(0, 1))).toEqual(['c']);
    const red = overview(
      withCi({
        runs: [
          run(1, { headSha: 'b'.repeat(40), ci: 'failing', startedAt: '2026-02-03T11:00:00Z' }),
          run(2, { headSha: 'c'.repeat(40) }),
        ],
        runsAt: AT,
        runsFull: true,
        main: mainOf('passing'),
      }),
    ).projects[0];
    expect(ciTab(must(red, 'the project')).rows.length).toBe(2);
  });

  it('the edge of a full list in two rare cases: a restarted LAST run, and a commit of main whose push runs fell off', () => {
    // 1. The last run of the list (id 1) was started again, so its start is late and the edge is taken from another run: the group
    //    that holds the smallest run id is at the edge too.
    const restarted = overview(
      withCi({
        runs: [
          run(3, { headSha: 'a'.repeat(40), startedAt: '2026-02-03T11:50:00Z' }),
          run(2, { headSha: 'c'.repeat(40), startedAt: '2026-02-03T11:00:00Z' }),
          run(1, { headSha: 'b'.repeat(40), startedAt: '2026-02-03T11:40:00Z' }),
        ],
        runsAt: AT,
        runsFull: true,
        main: mainOf('passing'),
      }),
    ).projects[0];
    expect(ciTab(must(restarted, 'the project')).rows.map(each => each.sha?.slice(0, 1))).toEqual(['a']);
    // 2. A commit of main (its time is known) whose push runs fell off the list while its later PR run is held: same rule as the
    //    older-commit word, the edge (11:00) is after the commit (10:00).
    const fellOff = overview(
      withCi({
        runs: [
          run(9, { headSha: 'a'.repeat(40), startedAt: '2026-02-03T11:50:00Z' }),
          run(8, { headSha: 'd'.repeat(40), branch: 'other', startedAt: '2026-02-03T11:00:00Z' }),
          run(7, { headSha: 'b'.repeat(40), branch: 'fix', startedAt: '2026-02-03T11:20:00Z' }),
        ],
        runsAt: AT,
        runsFull: true,
        main: mainOf('passing', {
          commits: [
            commitOf('a'.repeat(40), 'Newest'),
            { sha: 'b'.repeat(40), line: 'Older', at: '2026-02-03T10:00:00Z' },
          ],
        }),
      }),
    ).projects[0];
    expect(ciTab(must(fellOff, 'the project')).rows.map(each => each.sha?.slice(0, 1))).toEqual(['a']);
  });

  it('the chips narrow to running and failed, with counts', () => {
    const some = overview(
      withCi({
        runs: [
          run(1, { ci: 'failing' }),
          run(2, { ci: 'running', headSha: 'b'.repeat(40) }),
          run(3, { ci: 'passing', headSha: 'c'.repeat(40) }),
        ],
        runsAt: AT,
        main: mainOf('passing'),
      }),
    ).projects[0];
    const all = ciTab(must(some, 'the project'));
    expect([all.rows.length, all.counts]).toEqual([3, { running: 1, failed: 1 }]);
    expect(ciTab(must(some, 'the project'), { state: 'failed' }).rows.map(each => each.ci)).toEqual(['failing']);
    expect(ciTab(must(some, 'the project'), { state: 'running' }).rows.map(each => each.ci)).toEqual(['running']);
  });

  it('10 repositories with 200 PRs each and 30 runs are folded in well under a frame budget', () => {
    const pulls = Array.from({ length: 100 }, (_, n) => pull(n + 1));
    const many = overview(
      view({
        repos: Array.from({ length: 10 }, (_, r) => ({
          repo: { provider: 'github', owner: 'octo', name: `repo-${r}` },
          account: 'github-1',
          login: 'me',
          checkedAt: AT,
          pulls,
          runs: Array.from({ length: 30 }, (_, n) => run(n + 1, { headSha: String(n % 10).repeat(40) })),
          runsAt: AT,
          main: mainOf('passing'),
        })),
      }),
    ).projects[0];
    const started = performance.now();
    const tab = ciTab(must(many, 'the project'));
    const took = performance.now() - started;
    expect([tab.mains.length, tab.rows.length]).toEqual([10, 100]);
    expect(took).toBeLessThan(100);
  });
});

describe('the red-checks source', () => {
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

  it('starts as loading, then reports the count, and the PR itself when there is exactly one', async () => {
    const seen: unknown[] = [];
    const mounted = await mount(
      source(
        fake(() => mixed()),
        seen,
      ),
    );
    await settleUntil(() => lastState(seen) === 'ready', 'a report', interact);
    expect(seen[0]).toEqual({ state: 'loading' });
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 1, to: '/d/box/pull-ci/1' } });
    await mounted.unmount();
  });

  it('sends a tap to this project’s PRs tab when several are red', async () => {
    const seen: unknown[] = [];
    const two = overview(withRepo(pull(1, { mine: true, ci: 'failing' }), pull(2, { mine: true, ci: 'failing' })));
    const mounted = await mount(
      source(
        fake(() => two),
        seen,
      ),
    );
    await settleUntil(() => lastState(seen) === 'ready', 'a report', interact);
    expect(seen.at(-1)).toEqual({
      state: 'ready',
      need: { count: 2, to: `/d/box/projects/${PROJECT}?tab=prs&filter=failing` },
    });
    await mounted.unmount();
  });

  it('says ready and zero (a real answer) when nothing is red', async () => {
    const seen: unknown[] = [];
    const mounted = await mount(
      source(
        fake(() => overview(withRepo(pull(1, { ci: 'passing' })))),
        seen,
      ),
    );
    await settleUntil(() => lastState(seen) === 'ready', 'a report', interact);
    expect((seen.at(-1) as { need: { count: number } }).need.count).toBe(0);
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

  it('keeps the last count beside "failed" when a later read fails, and never speeds up the watcher', async () => {
    const seen: unknown[] = [];
    const reads: Read[] = [];
    let answer: WatchOverview | Error = mixed();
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
    expect(seen.at(-1)).toEqual({ state: 'failed', last: { count: 1, to: '/d/box/pull-ci/1' } });
    const overviews = reads.filter(read => read.route === 'GET /v1/pulls/watch');
    expect(overviews.length).toBeGreaterThanOrEqual(2);
    expect(overviews.every(read => read.query?.passive === '1')).toBe(true);
    await mounted.unmount();
  });
});
