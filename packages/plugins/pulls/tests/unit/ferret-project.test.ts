/** A ferret's own project: the facts (contract), the two routes that answer them, and the words `fy` prints. */
import { afterAll, describe, expect, test } from 'bun:test';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { prVerbs } from '../../cli/index.ts';
import { mainLine, projectLines } from '../../cli/project-lines.ts';
import { statusLines } from '../../cli/render.ts';
import {
  FERRET_PROJECT_ROUTE,
  FERRET_PULL_ROUTE,
  FerretProjectSchema,
  FerretPullSchema,
  ferretProjectStatus,
  ferretRepoStatus,
  type WatchedRepo,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { ferretPullRoutes } from '../../daemon/features/ferret/index.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const AT = '2026-12-26T20:10:00.000Z';
const SHA = 'ab12cd3'.padEnd(40, '0');

const watched = (name: string, extra: Partial<WatchedRepo> = {}): WatchedRepo => ({
  repo: { provider: 'github', owner: 'acme', name },
  account: FAKE_ACCOUNT,
  login: 'octo',
  pulls: [],
  checkedAt: AT,
  main: { branch: 'main', commits: [{ sha: SHA, line: 'a line of a stranger', at: AT }], ci: 'passing', lookedAt: AT },
  ...extra,
});
const pull = (number: number, ci: 'failing' | 'passing') =>
  ({ number, ci, title: 'a title of a stranger' }) as unknown as WatchedRepo['pulls'][number];

const project = {
  id: PROJECT,
  name: 'shop',
  path: '/work/shop',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: [FAKE_ACCOUNT],
  repos: [
    { path: 'web', remote: 'https://github.com/acme/web.git', provider: 'github' },
    { path: 'api', remote: 'https://github.com/Acme/API', provider: 'github' },
    { path: 'notes' },
    { path: 'web-2', remote: 'https://github.com/acme/web', provider: 'github' },
  ],
  extraRepos: [
    { path: '/srv/tool', remote: 'https://github.com/acme/tool', commonDirectory: '/srv/tool/.git', addedAt: AT },
  ],
} as unknown as ProjectInfo;

describe('the facts of a project', () => {
  test('every repository once, in the order of the folder, with what the watch holds, and no stranger’s text', () => {
    const failing = Array.from({ length: 12 }, (_, at) => pull(at + 1, 'failing'));
    const answer = ferretProjectStatus(project, {
      watch: true,
      repos: [
        watched('api', { pulls: [...failing, pull(40, 'passing')], morePulls: true }),
        watched('web', { main: { branch: 'trunk', commits: [], lookedAt: AT } }),
      ],
      needsAccount: [{ provider: 'github', owner: 'acme', name: 'tool' }],
    });
    expect(FerretProjectSchema.parse(answer)).toEqual(answer);
    expect(answer.repos.map(({ repo, folder, ci, word }) => [repo.name, folder, ci, word])).toEqual([
      ['web', 'web', 'not-read', 'No commits yet'],
      ['api', 'api', 'passing', 'CI passes'],
      ['tool', '/srv/tool', 'not-read', 'CI not read'],
    ]);
    expect(answer.repos[1]).toMatchObject({
      sha: SHA,
      lookedAt: AT,
      pulls: { open: 13, more: true, failing: 12, numbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    });
    // Never looked at is not "none".
    expect(answer.repos[2]).toMatchObject({ needsAccount: true });
    expect(answer.repos[2]?.pulls).toBeUndefined();
    expect(answer.elsewhere).toEqual(['notes']);
    expect(JSON.stringify(answer)).not.toContain('stranger');
  });

  test('a look that did not answer says since when, and a project the watch does not know is said to be unwatched', () => {
    const old = { ...watched('web'), problem: 'pulls_paused' };
    expect(ferretRepoStatus(old)).toMatchObject({ word: 'CI passes', notReadSince: AT });
    expect(ferretProjectStatus({ ...project, repos: undefined, extraRepos: undefined }, undefined)).toEqual({
      outcome: 'project',
      project: PROJECT,
      name: 'shop',
      watch: false,
      repos: [],
      elsewhere: [],
    });
  });
});

describe('the routes', () => {
  const stops: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const stop of stops) await stop();
  });
  const accounts = { list: async () => [{ id: FAKE_ACCOUNT }] as never };
  const reads: boolean[] = [];
  const routes = (github: FakeGithub, where = '/work/shop/web', projects: readonly ProjectInfo[] = [project]) =>
    ferretPullRoutes({
      github: {
        get: async () => ({ ok: false, error: { code: 'pulls_paused' } }),
        getAll: github.accounts as never,
      } as never,
      projects: {
        list: async () => projects,
        ownershipOfFolder: async () => ({ project: undefined, commonDirectory: undefined }),
      },
      accounts,
      ferrets: () => ({ workFolder: async (id: string) => (id === 'nobody' ? undefined : { folder: where }) }) as never,
      nowMs: () => Date.parse(AT),
      watched: async () => {
        reads.push(true);
        const other = { project: '22222222-2222-4222-8222-222222222222', watch: false, repos: [], needsAccount: [] };
        return {
          projects: [other, { project: PROJECT, watch: true, repos: [watched('web')], needsAccount: [] }],
        } as never;
      },
    });
  const call = (query: Record<string, string>, ferretId = 'f1', caller?: string) =>
    ({
      request: { query: new Map(Object.entries(query).map(([name, value]) => [name, [value]])) },
      params: new Map([['ferret', ferretId]]),
      credential: caller === undefined ? { tokenClass: 'admin' } : { tokenClass: 'ferret', ferret: caller },
    }) as never;
  const body = async (answer: unknown): Promise<unknown> =>
    JSON.parse(((await answer) as { readonly body: string }).body);

  test('the project of the ferret’s own folder, wherever in it the ferret stands; none, or no folder, is said', async () => {
    const answer = async (id: string, where?: string, projects?: readonly ProjectInfo[]) =>
      FerretProjectSchema.parse(
        await body(routes(new FakeGithub(), where, projects)[FERRET_PROJECT_ROUTE]?.(call({}, id))),
      );
    expect(await answer('f1')).toMatchObject({ outcome: 'project', name: 'shop', watch: true });
    expect(await answer('f1', '/work/shop')).toMatchObject({ outcome: 'project', name: 'shop' });
    expect(await answer('nobody')).toMatchObject({ outcome: 'unavailable', why: 'no-folder' });
    expect(await answer('f1', '/elsewhere')).toMatchObject({ outcome: 'unavailable', why: 'no-project' });
  });

  test('on the default branch the answer carries how it stands, for a caller that names its folder only', async () => {
    const answer = async (query: Record<string, string>) =>
      FerretPullSchema.parse(await body(routes(new FakeGithub())[FERRET_PULL_ROUTE]?.(call(query))));
    const folder = '/work/shop/web';
    expect(await answer({ branch: 'main', folder })).toMatchObject({ main: { word: 'CI passes', sha: SHA } });
    expect(Object.keys(await answer({ branch: 'main' }))).not.toContain('main');
    expect(Object.keys(await answer({ branch: 'feat/x', folder }))).not.toContain('main');
  });

  test('a ferret asks about itself alone', async () => {
    const route = routes(new FakeGithub())[FERRET_PROJECT_ROUTE];
    await expect(route(call({}, 'f2', 'f1'))).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    expect(FerretProjectSchema.parse(await body(route(call({}, 'f1', 'f1'))))).toMatchObject({ outcome: 'project' });
  });

  test('over the whole plugin it answers and asks GitHub nothing', async () => {
    const github = new FakeGithub();
    const host = await testHost({
      plugins: [daemon],
      gate: new StandInAdmission(() => ownerStanding()),
      clock: fixedClock(AT),
      fakes: {
        gitAccounts: {
          ...github.accounts,
          run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
          recordKeys: async () => undefined,
        },
        projects: {
          list: async () => [project],
          find: async () => project,
          ownershipOfFolder: async () => ({ project: undefined, commonDirectory: undefined }),
        },
      },
      uses: { ferrets: { workFolder: async () => ({ folder: '/work/shop' }), managedWorktrees: async () => [] } },
    });
    stops.push(async () => await host.stop());
    const path = (id: string) => FERRET_PROJECT_ROUTE.replace('GET ', '').replace(':ferret', id);
    const answer = await host.request('GET', path('f1'), { as: owner() });
    expect(FerretProjectSchema.parse(answer.json())).toMatchObject({ outcome: 'project', name: 'shop' });
    expect((await host.request('GET', path('f1'), { as: owner(), query: { all: '1' } })).status).toBe(400);
    expect(github.seen).toEqual([]);
  });
});

describe('the words', () => {
  const status = ferretRepoStatus(watched('web'), 'web');

  test('a repository: its main, its commit, when it was looked at, and its open PRs', () => {
    const lines = (repos: (typeof status)[], more: object = {}) =>
      projectLines({
        outcome: 'project',
        project: PROJECT,
        name: 'shop',
        watch: true,
        repos,
        elsewhere: [],
        ...more,
      } as never);
    expect(lines([status]).join('\n')).toMatch(
      /^shop: 1 GitHub repository\n\nacme\/web {3}in web\n {2}main: CI passes \(ab12cd3\), looked at Dec 26, .+\n {2}no open PR$/u,
    );
    const red = lines([
      { ...status, ci: 'failing', word: 'CI fails', pulls: { open: 30, more: true, failing: 12, numbers: [4, 9] } },
      { ...status, pulls: { open: 1, failing: 1, numbers: [7] }, notReadSince: AT },
      { ...status, pulls: { open: 2, failing: 0, numbers: [] } },
    ]).join('\n');
    expect(red).toStartWith('shop: 3 GitHub repositories');
    expect(red).toContain('30+ open PRs, CI fails on #4, #9 and 10 more');
    expect(red).toContain('gh run list --branch main -R acme/web');
    expect(red).toContain('gh run view <id> --log-failed -R acme/web');
    // A name from GitHub that a shell would run is left out of the command.
    for (const branch of ['x;id', 'x$(id)', '-x', 'a&b', 'a|b', "a'b"]) {
      const said = lines([{ ...status, branch, ci: 'failing', word: 'CI fails' }]).join('\n');
      expect(said).toContain('gh run list -R acme/web');
      expect(said).not.toContain('--branch');
    }
    expect(red).toMatch(/CI passes \(ab12cd3\), not read since Dec 26, .+\n {2}1 open PR, CI fails on #7/u);
    expect(red).toContain('2 open PRs');
  });

  test('the commit named is the one the word is about, not a newer one that has no run', () => {
    const [newest, older] = ['a'.repeat(40), 'b'.repeat(40)];
    const said = ferretRepoStatus(
      watched('web', {
        main: {
          branch: 'main',
          commits: [
            { sha: newest, line: 'x', at: AT },
            { sha: older, line: 'y', at: AT },
          ],
          ci: 'none',
          lookedAt: AT,
        },
        runs: [{ id: 1, headSha: older, ci: 'failing' } as never],
      }),
    );
    expect(said).toMatchObject({ word: 'CI fails, 1 commit ago', sha: older });
  });

  test('a green out of a run list that was cut is no green for a ferret: CI not read, and no commit beside it', () => {
    const [newest, older] = ['a'.repeat(40), 'b'.repeat(40)];
    const later = new Date(Date.parse(AT) + 60_000).toISOString();
    const held = (runsFull: boolean) =>
      ferretRepoStatus(
        watched('web', {
          main: {
            branch: 'main',
            commits: [
              { sha: newest, line: 'x', at: AT },
              { sha: older, line: 'y', at: AT },
            ],
            ci: 'none',
            lookedAt: AT,
          },
          runs: [{ id: 1, headSha: older, ci: 'passing', startedAt: later } as never],
          runsFull,
        }),
      );
    expect(held(false)).toMatchObject({ ci: 'passing', word: 'CI passes, 1 commit ago', sha: older });
    const cut = held(true);
    expect(cut).toMatchObject({ ci: 'not-read', word: 'CI not read' });
    expect(cut.sha).toBeUndefined();
    expect(mainLine(cut)).toStartWith('main: CI not read, looked at');
  });

  test('never looked at, with no account, not on GitHub and not watched are each said', () => {
    const bare = { repo: status.repo, ci: 'not-read', word: 'CI not read' } as const;
    expect(mainLine(bare)).toBe('default branch: CI not read');
    const text = projectLines({
      outcome: 'project',
      project: PROJECT,
      name: 'shop',
      watch: false,
      repos: [bare, { ...bare, needsAccount: true }, { ...bare, notReadSince: AT }],
      elsewhere: ['notes'],
    }).join('\n');
    expect(text.split('default branch: CI not read\n')).toHaveLength(3);
    expect(text).toContain('no connected GitHub account reads it');
    expect(text).toContain('not on GitHub: notes');
    expect(text).toContain('does not look at this project by itself');
    expect(projectLines({ outcome: 'unavailable', why: 'no-project', message: 'No project.' })).toEqual([
      'No project.',
    ]);
  });

  test('fy pr status on main says main’s CI and no "open a PR"; with GitHub paused it still says it', () => {
    const where = { project: PROJECT, repo: status.repo, branch: 'main', fetchedAt: AT, main: status } as const;
    const none = statusLines({ outcome: 'none', ...where }).join('\n');
    expect(none).toContain('acme/web is on main, its default branch');
    expect(none).toContain('main: CI passes (ab12cd3)');
    expect(none).not.toContain('gh pr create');
    expect(statusLines({ outcome: 'unknown', code: 'pulls_paused', ...where }).join('\n')).toContain('main: CI passes');
  });

  test('fy project status asks for this ferret, prints words or JSON, and outside a ferret asks nothing', async () => {
    const run = async (answer: unknown, env: Record<string, string>, json = false) => {
      const said = { out: '', err: '', calls: [] as unknown[] };
      const verbs = prVerbs({
        client: { call: async (route: string, init: unknown) => (said.calls.push([route, init]), answer) },
        io: { out: (text: string) => (said.out += text), err: (text: string) => (said.err += text), isTty: false },
        env,
      } as never);
      return { code: await verbs['project status']({ args: [], options: json ? { json: true } : {} }), ...said };
    };
    const answer = { outcome: 'project', project: PROJECT, name: 'shop', watch: true, repos: [status], elsewhere: [] };
    const words = await run(answer, { FY_SESSION_ID: 'f1' });
    expect([words.code, words.calls]).toEqual([0, [[FERRET_PROJECT_ROUTE, { params: { ferret: 'f1' } }]]]);
    expect(words.out).toContain('acme/web');
    expect(JSON.parse((await run(answer, { FY_SESSION_ID: 'f1' }, true)).out)).toEqual(answer);
    expect(
      (await run({ outcome: 'unavailable', why: 'no-project', message: 'No.' }, { FY_SESSION_ID: 'f1' })).code,
    ).toBe(1);
    const outside = await run(answer, {});
    expect([outside.code, outside.calls]).toEqual([1, []]);
    expect(outside.err).toContain('inside a ferret');
  });
});
