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
  interface Read {
    readonly route: string;
    readonly query?: Record<string, string>;
  }
  const record = (client: ListClient, reads: Read[]): ListClient => ({
    ...client,
    call: (async (route: string, init?: { query?: Record<string, string> }) => {
      reads.push({ route, ...(init?.query === undefined ? {} : { query: init.query }) });
      return await client.call(route as never, init as never);
    }) as ListClient['call'],
  });
  const source = (client: ListClient, seen: unknown[]) => (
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

  it('sends a tap to this project’s PRs in the daemon’s PR list when several are red', async () => {
    const seen: unknown[] = [];
    const two = overview(withRepo(pull(1, { mine: true, ci: 'failing' }), pull(2, { mine: true, ci: 'failing' })));
    const mounted = await mount(
      source(
        fake(() => two),
        seen,
      ),
    );
    await settleUntil(() => lastState(seen) === 'ready', 'a report', interact);
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 2, to: `/d/box/pulls/?project=${PROJECT}` } });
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
    const client: ListClient = {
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
