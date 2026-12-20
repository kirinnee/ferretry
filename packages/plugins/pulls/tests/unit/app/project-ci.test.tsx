import { describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { ListClient } from '../../../app/features/list/api.ts';
import { ProjectChecksSource, ProjectRuns } from '../../../app/features/list/project-ci.tsx';
import { pullsWithCi, redChecks } from '../../../app/features/list/project-ci-model.ts';
import type { WatchOverview } from '../../../contract/index.ts';
import { mixed, OTHER, overview, PROJECT, pull, REPO, view } from '../../fixtures/pulls-list-views.ts';

const fake = (current: () => WatchOverview | Error): ListClient => ({
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/watch') {
      const answer = current();
      if (answer instanceof Error) throw answer;
      return answer;
    }
    if (route === 'GET /v1/projects') return [];
    throw new Error(`unexpected ${route}`);
  }) as ListClient['call'],
});

const href = (_daemon: string, _plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/box/${screen}/${params.number ?? ''}`;

const shown = async (mounted: Mounted, selector: string): Promise<void> =>
  await settleUntil(() => mounted.container.querySelector(selector) !== null, selector, interact);

const runs = (client: ListClient, navigated: string[] = []) => (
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

  it('names a failed read', async () => {
    const mounted = await mount(runs(fake(() => new Error('daemon is offline'))));
    await shown(mounted, '[role="status"]');
    expect(mounted.container.textContent).toContain('Could not read CI runs: daemon is offline');
    await mounted.unmount();
  });
});

describe('the red-checks source', () => {
  const source = (client: ListClient, seen: unknown[]) => (
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        <ProjectChecksSource client={client} daemon="box" project={PROJECT} report={need => seen.push(need)} />
      </ScreenHrefProvider>
    </RouterProvider>
  );

  it('reports the count, and the PR itself when there is exactly one', async () => {
    const seen: unknown[] = [];
    const mounted = await mount(
      source(
        fake(() => mixed()),
        seen,
      ),
    );
    await settleUntil(() => seen.some(each => each !== null), 'a report', interact);
    expect(seen.at(-1)).toEqual({ count: 1, to: '/d/box/pull-ci/1' });
    await mounted.unmount();
  });

  it('sends a tap to the project’s Runs tab when several are red', async () => {
    const seen: unknown[] = [];
    const two = overview(withRepo(pull(1, { mine: true, ci: 'failing' }), pull(2, { mine: true, ci: 'failing' })));
    const mounted = await mount(
      source(
        fake(() => two),
        seen,
      ),
    );
    await settleUntil(() => seen.some(each => each !== null), 'a report', interact);
    expect(seen.at(-1)).toEqual({ count: 2, to: `/d/box/projects/${PROJECT}?tab=runs` });
    await mounted.unmount();
  });

  it('reports nothing when nothing is red, and before the overview is read', async () => {
    const seen: unknown[] = [];
    const mounted = await mount(
      source(
        fake(() => overview(withRepo(pull(1, { ci: 'passing' })))),
        seen,
      ),
    );
    await settleUntil(() => seen.length > 0, 'a report', interact);
    expect(seen.every(each => each === null)).toBe(true);
    await mounted.unmount();
  });
});
