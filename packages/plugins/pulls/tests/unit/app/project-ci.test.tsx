import { describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { ListClient } from '../../../app/features/list/api.ts';
import { ProjectChecksSource } from '../../../app/features/list/project-ci.tsx';
import { redChecks } from '../../../app/features/list/project-ci-model.ts';
import type { WatchOverview } from '../../../contract/index.ts';
import { mixed, overview, PROJECT, pull, REPO, view } from '../../fixtures/pulls-list-views.ts';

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

const withRepo = (...pulls: ReturnType<typeof pull>[]) =>
  view({ repos: [{ repo: REPO, account: 'github-1', login: 'me', checkedAt: '2026-02-03T11:59:00Z', pulls }] });

describe('the red checks a project page reads', () => {
  const one = mixed().projects[0];

  it('puts the newest update first, and the higher number first on a tie', () => {
    const red = overview(
      withRepo(
        pull(5, { mine: true, ci: 'failing' }),
        pull(6, { mine: true, ci: 'failing' }),
        pull(2, { mine: true, ci: 'failing', updatedAt: '2026-02-03T11:59:00Z' }),
      ),
    ).projects[0];
    expect(redChecks(must(red, 'the project')).map(each => each.pull.number)).toEqual([2, 6, 5]);
  });

  it('counts only the owner’s own PRs that are red', () => {
    expect(redChecks(must(one, 'the project')).map(each => each.pull.number)).toEqual([1]);
    const theirs = overview(withRepo(pull(9, { ci: 'failing', mine: false }))).projects[0];
    expect(redChecks(must(theirs, 'the project'))).toEqual([]);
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

  it('sends a tap to the project’s page when several are red', async () => {
    const seen: unknown[] = [];
    const two = overview(withRepo(pull(1, { mine: true, ci: 'failing' }), pull(2, { mine: true, ci: 'failing' })));
    const mounted = await mount(
      source(
        fake(() => two),
        seen,
      ),
    );
    await settleUntil(() => seen.some(each => each !== null), 'a report', interact);
    expect(seen.at(-1)).toEqual({ count: 2, to: `/d/box/projects/${PROJECT}` });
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
