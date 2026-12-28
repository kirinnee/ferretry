import { describe, expect, test } from 'bun:test';
import { LINK_NAMES_ROUTE, linkNames, LinkNamesSchema, MAX_LINK_NAMES } from '../../contract/index.ts';
import { watchRoutes } from '../../daemon/features/watch/routes.ts';
import { overview, PROJECT, pull, REPO, view } from '../fixtures/pulls-list-views.ts';

const RUN = {
  id: 52,
  name: 'Garden checks',
  title: 'Water the beds',
  branch: 'main',
  event: 'push',
  ci: 'running',
  startedAt: '2026-02-03T11:00:00Z',
  updatedAt: '2026-02-03T11:10:00Z',
};
const watched = (over: Record<string, unknown> = {}) =>
  overview(
    view({
      repos: [
        {
          repo: REPO,
          account: 'github-1',
          login: 'me',
          checkedAt: '2026-02-03T11:59:00Z',
          pulls: [pull(7, { title: 'Water the roses', ci: 'failing' })],
          ...over,
        },
      ],
    }),
  );

describe('the names of a project’s pull requests and runs', () => {
  test('are a title and a word each, out of the watch', () => {
    expect(linkNames(watched({ runs: [RUN] }).projects[0])).toEqual({
      pulls: [{ repo: { owner: 'octo', name: 'demo' }, number: 7, title: 'Water the roses', ci: 'failing' }],
      runs: [{ repo: { owner: 'octo', name: 'demo' }, id: 52, name: 'Garden checks', ci: 'running' }],
    });
    expect(linkNames(undefined)).toEqual({ pulls: [], runs: [] });
  });

  test('a long title is cut between letters, and the answer is bounded', () => {
    const [named] = linkNames(watched({ pulls: [pull(7, { title: `${'a'.repeat(99)}🌹🌹` })] }).projects[0]).pulls;
    expect(named?.title).toBe(`${'a'.repeat(99)}🌹`);
    const [one] = watched().projects;
    const many = { ...one, repos: Array.from({ length: MAX_LINK_NAMES + 5 }, () => one?.repos[0]) } as typeof one;
    expect(LinkNamesSchema.parse(linkNames(many)).pulls).toHaveLength(MAX_LINK_NAMES);
  });

  test('the route answers one project’s, and looks as nobody’s open screen', async () => {
    const asked: unknown[] = [];
    const routes = watchRoutes({
      service: {
        overview: async (options: unknown) => {
          asked.push(options);
          return watched();
        },
      } as never,
      door: undefined,
      config: () => undefined,
      projects: async () => [],
      accounts: async () => [],
    });
    const ask = async (project: string) => {
      const request = new Request('http://daemon/v1/pulls/names/x');
      const answer = await routes[LINK_NAMES_ROUTE]({ request, params: new Map([['project', project]]) } as never);
      return LinkNamesSchema.parse(JSON.parse(String(answer.body)));
    };
    expect((await ask(PROJECT)).pulls.map(each => each.number)).toEqual([7]);
    expect(await ask('22222222-2222-4222-8222-222222222222')).toEqual({ pulls: [], runs: [] });
    expect(asked).toEqual([{ passive: true }, { passive: true }]);
  });
});
