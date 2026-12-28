import { describe, expect, test } from 'bun:test';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { CallStanding, Log } from '@ferretry/kernel/contract';
import { MemoryStateFolder, testHost } from '@ferretry/kernel/testing';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  IssuePageAnswerSchema,
  IssuesAnswerSchema,
  MadeCardAnswerSchema,
  MAX_ISSUES_PER_REPO,
  NO_SECRET_FIELDS,
  PULLS_CACHE,
  PULLS_CODES,
  type IssueRepoEntry,
} from '../../contract/index.ts';
import { GithubClient } from '../../daemon/adapters/github/client.ts';
import daemon from '../../daemon/index.ts';
import { cardIndex, cardRequest, cardTitle, holderOf } from '../../daemon/features/issues/card.ts';
import { cardKey, issueUrl, mapDetail, mapSummary } from '../../daemon/features/issues/map.ts';
import { readIssues } from '../../daemon/features/issues/read.ts';
import { PullsCache } from '../../daemon/lib/cache/store.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const quiet: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
const NOW_SEC = 1_789_990_000;
const NOW_MS = NOW_SEC * 1000;
const repoOf = (name: string) => ({ provider: 'github', owner: 'octo', name }) as const;
const scopeOf = (name: string) => ({ project: P1, account: FAKE_ACCOUNT, repo: repoOf(name) });
const LIST = (name: string) => `/repos/octo/${name}/issues?state=open&sort=updated&direction=desc&per_page=100`;

const raw = (number: number, over: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  user: { login: 'someone' },
  state: 'open',
  labels: [],
  assignees: [],
  comments: 0,
  created_at: '2026-02-01T10:00:00Z',
  updated_at: '2026-02-02T10:00:00Z',
  html_url: `https://github.com/octo/demo/issues/${number}`,
  body: `Body ${number}`,
  ...over,
});

function world() {
  const github = new FakeGithub();
  github.rate(5000, NOW_SEC + 3000);
  const folder = new MemoryStateFolder(() => NOW_MS);
  const cache = new PullsCache(folder.port([PULLS_CACHE]), () => NOW_MS, quiet);
  const client = new GithubClient(github.accounts, cache, () => NOW_MS, quiet);
  return { github, client };
}

describe('mapping GitHub issues', () => {
  const repo = repoOf('demo');
  const none = new Map<string, string>();

  test('an issue keeps only the wire fields; a pull request is not an issue', () => {
    const summary = mapSummary(
      raw(4, {
        labels: ['bug', { name: 'help wanted', color: 'ff0000' }, { nope: 1 }],
        assignees: [{ login: 'a' }, { nope: 1 }],
        body_html: '<script>alert(1)</script>',
        user: { login: 'someone', avatar_url: 'https://example.com/x.png' },
      }),
      repo,
      none,
    );
    expect(summary).toEqual({
      repo,
      number: 4,
      title: 'Issue 4',
      author: { login: 'someone' },
      labels: [{ name: 'bug' }, { name: 'help wanted' }],
      assignees: ['a'],
      comments: 0,
      createdAt: '2026-02-01T10:00:00Z',
      updatedAt: '2026-02-02T10:00:00Z',
      url: 'https://github.com/octo/demo/issues/4',
    });
    expect(mapSummary(raw(5, { pull_request: { url: 'x' } }), repo, none)).toBeUndefined();
    expect(mapSummary({ number: 'x' }, repo, none)).toBeUndefined();
  });

  test('a deleted author reads ghost, an address off github.com falls back to the canonical one, a card is named', () => {
    const summary = mapSummary(
      raw(6, { user: null, html_url: 'https://evil.example/issues/6' }),
      repo,
      new Map([[issueUrl(repo, 6), 'F12']]),
    );
    expect(summary).toMatchObject({
      author: { login: 'ghost' },
      url: 'https://github.com/octo/demo/issues/6',
      card: 'F12',
    });
  });

  test('a card is found whatever the case of the owner and name in the address (GitHub does not mind)', () => {
    const cards = new Map([[cardKey('https://github.com/Octo/DEMO/issues/6'), 'F12']]);
    expect(mapSummary(raw(6), repo, cards)?.card).toBe('F12');
    expect(cardKey('https://github.com/Octo/Demo/issues/7')).toBe('https://github.com/octo/demo/issues/7');
  });

  test('labels and assignees are bounded and a long title is cut', () => {
    const summary = mapSummary(
      raw(7, {
        title: 'x'.repeat(2000),
        labels: Array.from({ length: 50 }, (_, at) => `l${at}`),
        assignees: Array.from({ length: 50 }, (_, at) => ({ login: `u${at}` })),
      }),
      repo,
      none,
    );
    expect(summary?.title).toHaveLength(1024);
    expect(summary?.labels).toHaveLength(20);
    expect(summary?.assignees).toHaveLength(10);
  });

  test('the detail adds the body, bounded; a missing body is empty', () => {
    expect(mapDetail(raw(8, { body: 'y'.repeat(70_000) }), repo, none)?.body).toHaveLength(65_536);
    expect(mapDetail(raw(9, { body: null }), repo, none)?.body).toBe('');
    expect(mapDetail(raw(10, { pull_request: {} }), repo, none)).toBeUndefined();
  });

  test('the detail says whether it is still open, and nothing for a state GitHub never named before', () => {
    const stateOf = (over: Record<string, unknown>) => mapDetail(raw(11, over), repo, none)?.state;
    expect(stateOf({ state: 'open', state_reason: 'reopened' })).toBe('open');
    expect(stateOf({ state: 'closed', state_reason: 'completed' })).toBe('closed');
    expect(stateOf({ state: 'closed', state_reason: null })).toBe('closed');
    expect(stateOf({ state: 'closed', state_reason: 'not_planned' })).toBe('not-planned');
    expect(stateOf({ state: 'closed', state_reason: 'duplicate' })).toBe('duplicate');
    expect(stateOf({ state: 'resting' })).toBeUndefined();
  });
});

describe('the open issues of repositories', () => {
  test('newest first as GitHub lists them, pull requests left out, a card marked', async () => {
    const w = world();
    w.github.set(LIST('demo'), [raw(3), raw(2, { pull_request: {} }), raw(1)]);
    const [entry] = await readIssues(
      w.client,
      [scopeOf('demo')],
      new Map([['https://github.com/octo/demo/issues/1', 'B7']]),
      () => NOW_MS,
    );
    expect(entry).toMatchObject({ state: 'read', more: false, checkedAt: new Date(NOW_MS).toISOString() });
    const issues = (entry as Extract<IssueRepoEntry, { state: 'read' }>).issues;
    expect(issues.map(issue => [issue.number, issue.card])).toEqual([
      [3, undefined],
      [1, 'B7'],
    ]);
  });

  test('more than one repository list holds is said, never silently cut', async () => {
    const w = world();
    const many = Array.from({ length: 130 }, (_, at) => raw(500 - at));
    w.github.setPaged(LIST('big'), many, 100);
    const [entry] = await readIssues(w.client, [scopeOf('big')], new Map(), () => NOW_MS);
    const read = entry as Extract<IssueRepoEntry, { state: 'read' }>;
    expect(read.issues).toHaveLength(MAX_ISSUES_PER_REPO);
    expect(read.more).toBe(true);
  });

  test('a list that runs past the pages read says there is more', async () => {
    const w = world();
    // Only pull requests on the first two pages: nothing listed, but GitHub holds more pages.
    const prs = Array.from({ length: 250 }, (_, at) => raw(900 - at, { pull_request: {} }));
    w.github.setPaged(LIST('prs'), prs, 100);
    const [entry] = await readIssues(w.client, [scopeOf('prs')], new Map(), () => NOW_MS);
    expect(entry).toMatchObject({ state: 'read', issues: [], more: true });
  });

  test('a refusal is unread with its reason, never "no issues"; a throw is unread too', async () => {
    const w = world();
    w.github.fail(LIST('denied'), 403);
    w.github.set(LIST('demo'), [raw(1)]);
    const throwing = {
      get: w.client.get.bind(w.client),
      getAll: async (reading: Parameters<GithubClient['getAll']>[0], pages?: number) => {
        if (reading.path.startsWith('/repos/octo/boom')) throw new Error('socket closed');
        return await w.client.getAll(reading, pages);
      },
    };
    const entries = await readIssues(throwing, ['denied', 'boom', 'demo'].map(scopeOf), new Map(), () => NOW_MS);
    expect(entries[0]).toEqual({ state: 'unread', repo: repoOf('denied'), code: PULLS_CODES.denied });
    expect(entries[1]).toEqual({ state: 'unread', repo: repoOf('boom'), code: PULLS_CODES.github });
    expect(entries[2]?.state).toBe('read');
  });

  test('once the account is paused no further repository is asked and the rest are unread (paused)', async () => {
    const w = world();
    const names = Array.from({ length: 9 }, (_, at) => `r${at}`);
    for (const name of names) w.github.set(LIST(name), [raw(1)]);
    w.github.rate(100, NOW_SEC + 1200);
    const entries = await readIssues(w.client, names.map(scopeOf), new Map(), () => NOW_MS);
    const unread = entries.filter(entry => entry.state === 'unread');
    expect(unread.length).toBeGreaterThan(0);
    expect(unread.every(entry => entry.state === 'unread' && entry.code === PULLS_CODES.paused)).toBe(true);
    expect(w.github.seen.filter(seen => seen.path.startsWith('/repos/octo/r8'))).toHaveLength(0);
  });

  test('a repeat of an unchanged answer sends If-None-Match and is served from the cache', async () => {
    const w = world();
    w.github.set(LIST('demo'), [raw(1)]);
    await readIssues(w.client, [scopeOf('demo')], new Map(), () => NOW_MS);
    const again = await readIssues(w.client, [scopeOf('demo')], new Map(), () => NOW_MS);
    expect(again[0]).toMatchObject({ state: 'read' });
    expect(w.github.seen[1]?.ifNoneMatch).toBeDefined();
  });
});

describe('what a card carries', () => {
  const detail = mapDetail(
    raw(12, { title: 'The export button is broken on phones when the list is long', labels: ['Bug'], comments: 3 }),
    repoOf('demo'),
    new Map(),
  );

  test('a title of at most five words, the whole title in the summary, the issue address as the one link', () => {
    expect(detail).toBeDefined();
    const request = cardRequest(detail as NonNullable<typeof detail>, P1, { id: 'ferret-1', name: 'lead' });
    expect(request).toMatchObject({
      kind: 'bug',
      title: 'The export button is broken',
      summary: 'The export button is broken on phones when the list is long',
      projectId: P1,
      assignee: 'ferret-1',
      docs: ['https://github.com/octo/demo/issues/12'],
      visibility: 'public',
      ask: { source: 'https://github.com/octo/demo/issues/12' },
    });
    expect(request.ask.text).toContain('octo/demo#12');
  });

  test('the link is the address the lookups build, not the spelling GitHub answers with', () => {
    const cased = mapDetail(raw(14, { html_url: 'https://github.com/Octo/Demo/issues/14' }), repoOf('demo'), new Map());
    expect(cased?.url).toBe('https://github.com/Octo/Demo/issues/14');
    const request = cardRequest(cased as NonNullable<typeof cased>, P1, { id: 'f', name: 'n' });
    expect(request.docs).toEqual(['https://github.com/octo/demo/issues/14']);
  });

  test('a feature unless GitHub labels it a bug; an empty title reads Issue #n', () => {
    const plain = mapDetail(raw(13, { title: '  ' }), repoOf('demo'), new Map());
    expect(cardTitle(plain as NonNullable<typeof plain>)).toBe('Issue #13');
    expect(cardRequest(plain as NonNullable<typeof plain>, P1, { id: 'f', name: 'n' }).kind).toBe('feature');
  });
});

const task = (id: string, docs: string[], dropped: object | null = null) =>
  ({ id, dropped, links: { prs: [], branch: null, commits: [], docs } }) as never;

describe('finding the cards of a project', () => {
  test('a card names its issue by its link; a dropped card frees the issue; paging follows the cursor', async () => {
    const pages = [
      {
        cards: [task('F1', ['https://github.com/octo/demo/issues/1']), task('F2', ['x'], { reason: 'no' })],
        nextCursor: 'c1',
      },
      { cards: [task('F3', ['https://github.com/octo/demo/issues/3'])], nextCursor: null },
    ];
    const seen: unknown[] = [];
    const board = {
      cardsPage: async (query: unknown) => {
        seen.push(query);
        return pages.shift() as never;
      },
    };
    const index = await cardIndex(board, P1);
    expect([...index]).toEqual([
      ['https://github.com/octo/demo/issues/1', 'F1'],
      ['https://github.com/octo/demo/issues/3', 'F3'],
    ]);
    expect(seen[0]).toMatchObject({ project: P1, state: 'all' });
    expect(seen[1]).toMatchObject({ cursor: 'c1' });
  });

  test('a link is kept lower-cased, so a card is found whatever case its address was written in', async () => {
    const board = {
      cardsPage: async () =>
        ({ cards: [task('F4', ['https://github.com/Octo/Demo/issues/4'])], nextCursor: null }) as never,
    };
    expect([...(await cardIndex(board, P1))]).toEqual([['https://github.com/octo/demo/issues/4', 'F4']]);
  });

  test('no board finds none, and a board that never ends is read a few pages only', async () => {
    expect((await cardIndex(undefined, P1)).size).toBe(0);
    let reads = 0;
    const endless = {
      cardsPage: async () => {
        reads += 1;
        return { cards: [], nextCursor: 'again' } as never;
      },
    };
    await cardIndex(endless, P1);
    expect(reads).toBe(4);
  });
});

describe('who holds a card', () => {
  const info = { id: P1, path: '/work/demo/' } as ProjectInfo;
  const ferret = (id: string, name: string, projectId?: string) =>
    ({ id, name, ...(projectId ? { projectId } : {}) }) as never;

  test('a ferret stamped with the project, the first by name', async () => {
    const holder = await holderOf(
      {
        list: async () => [ferret('b', 'zed', P1), ferret('a', 'amy', P1), ferret('c', 'other', 'p2')],
        workFolder: async () => undefined,
      } as never,
      info,
    );
    expect(holder).toEqual({ id: 'a', name: 'amy' });
  });

  test('else a ferret working inside the project folder; one outside it, or with no folder, holds nothing', async () => {
    const folders: Record<string, string | undefined> = {
      in: '/work/demo/sub',
      out: '/work/demo-two',
      exact: undefined,
    };
    const holder = await holderOf(
      {
        list: async () => [ferret('out', 'a'), ferret('exact', 'b'), ferret('in', 'c')],
        workFolder: async (id: string) => (folders[id] === undefined ? undefined : { folder: folders[id] }),
      } as never,
      info,
    );
    expect(holder).toEqual({ id: 'in', name: 'c' });
    const none = await holderOf(
      {
        list: async () => [ferret('out', 'a')],
        workFolder: async () => {
          throw new Error('gone');
        },
      } as never,
      info,
    );
    expect(none).toBeUndefined();
    expect(await holderOf(undefined, info)).toBeUndefined();
  });
});

const project = (over: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({
    id: P1,
    name: 'Widgets',
    path: '/work/demo',
    source: 'existing-folder',
    createdAt: '2026-01-01T00:00:00.000Z',
    accounts: [FAKE_ACCOUNT],
    repos: [{ path: '.', remote: 'https://github.com/octo/demo', provider: 'github' }],
    ...over,
  }) as ProjectInfo;

interface BoardFake {
  readonly created: unknown[];
  readonly api: Pick<BoardApi, 'cardsPage' | 'create'>;
}

function boardFake(cards: unknown[] = [], refuse?: string): BoardFake {
  const created: unknown[] = [];
  return {
    created,
    api: {
      cardsPage: async () => ({ cards: cards as never, nextCursor: null }),
      create: async (_by: unknown, request: unknown) => {
        created.push({ by: _by, request });
        if (refuse !== undefined) return { ok: false, error: { code: 'board-off', message: refuse } } as never;
        const id = `F${100 + created.length}`;
        cards.push(task(id, (request as { docs: string[] }).docs));
        return { ok: true, value: { id } } as never;
      },
    },
  };
}

async function boot(
  options: {
    found?: ProjectInfo | null;
    /** The project answers this many finds and is gone after (removed in the middle of a request). */
    vanishAfter?: number;
    board?: BoardFake | null;
    ferrets?: unknown;
    gate?: FakeGate | null;
    github?: FakeGithub;
  } = {},
) {
  const github = options.github ?? new FakeGithub();
  const board = options.board === undefined ? boardFake() : options.board;
  const gate = options.gate === undefined ? new FakeGate() : options.gate;
  const found = options.found === undefined ? project() : options.found;
  let standing: CallStanding = ownerStanding();
  let finds = 0;
  const ferrets = options.ferrets ?? {
    list: async () => [{ id: 'ferret-1', name: 'lead', projectId: P1 }],
    workFolder: async () => undefined,
  };
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => standing),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: {
        list: async () => (found === null ? [] : [found]),
        find: async () => {
          finds += 1;
          return options.vanishAfter !== undefined && finds > options.vanishAfter ? undefined : (found ?? undefined);
        },
      },
    },
    uses: {
      ...(gate === null ? {} : { gate }),
      ...(board === null ? {} : { board: board.api }),
      ferrets: ferrets as never,
    } as never,
  });
  return {
    host,
    github,
    board,
    gate,
    as: (next: CallStanding) => {
      standing = next;
    },
    card: async (id = 'req-aaaaaaaaaaaaaaaa', number = 7) =>
      await host.request('POST', `/v1/pulls/${P1}/octo~demo/issues/${number}/task`, {
        body: {},
        headers: { 'x-fy-request-id': id },
      }),
  };
}

const serveIssue = (github: FakeGithub, number = 7, over: Record<string, unknown> = {}) =>
  github.set(`/repos/octo/demo/issues/${number}`, raw(number, over));

describe('GET /v1/pulls/:project/issues', () => {
  test('one entry per GitHub repository, in the project’s order, read as its account, cards marked', async () => {
    const github = new FakeGithub();
    github.set(LIST('demo'), [raw(2), raw(1)]);
    github.set(LIST('other'), []);
    const board = boardFake([task('F9', ['https://github.com/octo/demo/issues/2'])]);
    const w = await boot({
      github,
      board,
      found: project({
        repos: [
          { path: 'a', remote: 'https://github.com/octo/demo.git', provider: 'github' },
          { path: 'b', remote: 'https://github.com/octo/other', provider: 'github' },
          { path: 'c', remote: 'https://gitlab.com/octo/elsewhere', provider: 'gitlab' },
        ] as ProjectInfo['repos'],
      }),
    });
    const response = await w.host.request('GET', `/v1/pulls/${P1}/issues`);
    expect(response.status).toBe(200);
    const answer = IssuesAnswerSchema.parse(response.json());
    expect(answer.repos.map(entry => entry.repo.name)).toEqual(['demo', 'other']);
    const demo = answer.repos[0] as Extract<IssueRepoEntry, { state: 'read' }>;
    expect(demo.issues.map(issue => [issue.number, issue.card])).toEqual([
      [2, 'F9'],
      [1, undefined],
    ]);
    expect(github.seen.every(seen => seen.account === FAKE_ACCOUNT)).toBe(true);
    expect(JSON.stringify(response.json())).not.toMatch(NO_SECRET_FIELDS);
  });

  test('a project of more than fifty repositories reads fifty and says how many were left out', async () => {
    const repos = Array.from({ length: 53 }, (_, at) => ({
      path: `r${at}`,
      remote: `https://github.com/octo/r${at}`,
      provider: 'github',
    }));
    const w = await boot({ found: project({ repos: repos as unknown as ProjectInfo['repos'] }) });
    const response = await w.host.request('GET', `/v1/pulls/${P1}/issues`);
    expect(response.status).toBe(200);
    const answer = IssuesAnswerSchema.parse(response.json());
    expect(answer.repos).toHaveLength(50);
    expect(answer.repos[49]?.repo.name).toBe('r49');
    expect(answer.notListed).toBe(3);
    const small = IssuesAnswerSchema.parse((await (await boot()).host.request('GET', `/v1/pulls/${P1}/issues`)).json());
    expect(small.notListed).toBeUndefined();
  });

  test('a card whose address is spelled in another case is still named on its issue', async () => {
    const github = new FakeGithub();
    github.set(LIST('demo'), [raw(7)]);
    const board = boardFake([task('F9', ['https://github.com/Octo/Demo/issues/7'])]);
    const w = await boot({ github, board });
    const answer = IssuesAnswerSchema.parse((await w.host.request('GET', `/v1/pulls/${P1}/issues`)).json());
    const demo = answer.repos[0] as Extract<IssueRepoEntry, { state: 'read' }>;
    expect(demo.issues[0]?.card).toBe('F9');
  });

  test('without Board (or when it fails) issues are still read, with no card named', async () => {
    const github = new FakeGithub();
    github.set(LIST('demo'), [raw(1)]);
    const without = await boot({ github, board: null });
    const answer = IssuesAnswerSchema.parse((await without.host.request('GET', `/v1/pulls/${P1}/issues`)).json());
    expect(answer.repos[0]).toMatchObject({ state: 'read' });
    const broken = boardFake();
    broken.api.cardsPage = async () => {
      throw new Error('board down');
    };
    const failing = await boot({ github, board: broken });
    expect((await failing.host.request('GET', `/v1/pulls/${P1}/issues`)).status).toBe(200);
  });

  test('a repository with no account is unread (no account) and nothing is asked of GitHub for it', async () => {
    const w = await boot({ found: project({ accounts: [] }) });
    const answer = IssuesAnswerSchema.parse((await w.host.request('GET', `/v1/pulls/${P1}/issues`)).json());
    expect(answer.repos).toEqual([{ state: 'unread', repo: repoOf('demo'), code: PULLS_CODES.noAccount }]);
    expect(w.github.seen).toHaveLength(0);
  });

  test('an unknown project is 404, a bad project id is 400, a query is refused', async () => {
    const missing = await boot({ found: null });
    expect((await missing.host.request('GET', `/v1/pulls/${P1}/issues`)).status).toBe(404);
    const w = await boot();
    expect((await w.host.request('GET', '/v1/pulls/not%20a%20project/issues')).status).toBe(400);
    expect((await w.host.request('GET', `/v1/pulls/${P1}/issues`, { query: { extra: '1' } })).status).toBe(400);
  });
});

describe('GET /v1/pulls/:project/:repo/issues/:number', () => {
  const at = (number: string | number) => `/v1/pulls/${P1}/octo~demo/issues/${number}`;

  test('the issue with its body and comments, oldest first, with its card', async () => {
    const github = new FakeGithub();
    serveIssue(github, 7, { labels: ['bug'], comments: 2 });
    github.set('/repos/octo/demo/issues/7/comments?per_page=100', [
      {
        id: 2,
        user: { login: 'b' },
        body: 'second',
        created_at: '2026-02-03T10:00:00Z',
        html_url: 'https://github.com/octo/demo/issues/7#c2',
      },
      { id: 1, user: { login: 'a' }, body: 'first', created_at: '2026-02-02T10:00:00Z' },
    ]);
    const w = await boot({ github, board: boardFake([task('F4', ['https://github.com/octo/demo/issues/7'])]) });
    const response = await w.host.request('GET', at(7));
    expect(response.status).toBe(200);
    const page = IssuePageAnswerSchema.parse(response.json());
    expect(page).toMatchObject({ kind: 'page', truncated: false, issue: { number: 7, body: 'Body 7', card: 'F4' } });
    expect(page.kind === 'page' && page.comments.map(comment => comment.body)).toEqual(['first', 'second']);
    expect(page.kind === 'page' && page.comments[0]?.url).toBe('https://github.com/octo/demo/issues/7');
  });

  test('the page is still read when the board cannot say which issues have cards', async () => {
    const github = new FakeGithub();
    serveIssue(github, 7);
    github.set('/repos/octo/demo/issues/7/comments?per_page=100', []);
    const broken = boardFake();
    broken.api.cardsPage = async () => {
      throw new Error('board down');
    };
    const w = await boot({ github, board: broken });
    const response = await w.host.request('GET', at(7));
    expect(response.status).toBe(200);
    expect(IssuePageAnswerSchema.parse(response.json())).toMatchObject({ kind: 'page', issue: { number: 7 } });
  });

  test('a pull request is not an issue page (404); unknown numbers, repositories and projects are refused', async () => {
    const github = new FakeGithub();
    serveIssue(github, 8, { pull_request: {} });
    const w = await boot({ github });
    expect((await w.host.request('GET', at(8))).status).toBe(404);
    expect((await w.host.request('GET', at(99))).status).toBe(404);
    expect((await w.host.request('GET', at('0'))).status).toBe(400);
    expect((await w.host.request('GET', at('x'))).status).toBe(400);
    expect((await w.host.request('GET', `/v1/pulls/${P1}/octo~nope/issues/7`)).status).toBe(404);
    expect((await w.host.request('GET', `/v1/pulls/${P1}/not-a-repo/issues/7`)).status).toBe(400);
    expect((await w.host.request('GET', `/v1/pulls/bad/octo~demo/issues/7`)).status).toBe(400);
  });

  test('a project with no account answers 409; a paused account answers with the pause (200, kind paused)', async () => {
    const none = await boot({ found: project({ accounts: [] }) });
    expect((await none.host.request('GET', at(7))).status).toBe(409);
    const github = new FakeGithub();
    github.rate(0, NOW_SEC + 3000);
    const paused = await boot({ github });
    const answer = await paused.host.request('GET', at(7));
    expect(answer.status).toBe(200);
    expect(IssuePageAnswerSchema.parse(answer.json()).kind).toBe('paused');
  });
});

describe('POST …/issues/:number/task', () => {
  test('makes one card on the project’s board, linked to the issue, held by a ferret of the project, as the person', async () => {
    const github = new FakeGithub();
    serveIssue(github, 7, { title: 'Export is broken', labels: ['bug'] });
    const w = await boot({ github });
    const response = await w.card();
    expect(response.status).toBe(201);
    expect(MadeCardAnswerSchema.parse(response.json())).toEqual({
      kind: 'card',
      id: 'F101',
      existing: false,
      replayed: false,
      holder: 'lead',
    });
    expect(w.board?.created).toHaveLength(1);
    expect(w.board?.created[0]).toMatchObject({
      by: 'owner',
      request: {
        kind: 'bug',
        title: 'Export is broken',
        projectId: P1,
        assignee: 'ferret-1',
        docs: ['https://github.com/octo/demo/issues/7'],
      },
    });
    // Nothing is written to GitHub.
    expect(github.seen.filter(seen => seen.method !== 'GET')).toEqual([]);
  });

  test('the same request id answers the first card again, and the issue is never carded twice under a new id', async () => {
    const github = new FakeGithub();
    serveIssue(github);
    const w = await boot({ github });
    const first = await w.card();
    const again = await w.card();
    expect(again.status).toBe(201);
    expect(MadeCardAnswerSchema.parse(again.json())).toEqual({
      ...MadeCardAnswerSchema.parse(first.json()),
      replayed: true,
    });
    const other = await w.card('req-bbbbbbbbbbbbbbbb');
    expect(other.status).toBe(200);
    expect(MadeCardAnswerSchema.parse(other.json())).toEqual({
      kind: 'card',
      id: 'F101',
      existing: true,
      replayed: false,
    });
    expect(w.board?.created).toHaveLength(1);
  });

  test('a repository spelled differently by the project, the path and GitHub still gets one card, shown on its issue', async () => {
    const github = new FakeGithub();
    const answered = { html_url: 'https://github.com/Octo/Demo/issues/7' };
    serveIssue(github, 7, answered);
    github.set('/repos/Octo/Demo/issues?state=open&sort=updated&direction=desc&per_page=100', [raw(7, answered)]);
    const w = await boot({
      github,
      found: project({ repos: [{ path: '.', remote: 'https://github.com/Octo/Demo', provider: 'github' }] as never }),
    });
    expect((await w.card('req-gggggggggggggggg')).status).toBe(201);
    const again = await w.card('req-hhhhhhhhhhhhhhhh');
    expect(again.status).toBe(200);
    expect(MadeCardAnswerSchema.parse(again.json())).toMatchObject({ id: 'F101', existing: true });
    expect(w.board?.created).toHaveLength(1);
    const listed = IssuesAnswerSchema.parse((await w.host.request('GET', `/v1/pulls/${P1}/issues`)).json());
    const entry = listed.repos[0] as Extract<IssueRepoEntry, { state: 'read' }>;
    expect(entry.issues[0]?.card).toBe('F101');
  });

  test('a card already linked under GitHub’s own spelling is found: no second card', async () => {
    const github = new FakeGithub();
    serveIssue(github, 7, { html_url: 'https://github.com/Octo/Demo/issues/7' });
    const w = await boot({ github, board: boardFake([task('F5', ['https://github.com/Octo/Demo/issues/7'])]) });
    const response = await w.card();
    expect(response.status).toBe(200);
    expect(MadeCardAnswerSchema.parse(response.json())).toMatchObject({ id: 'F5', existing: true });
    expect(w.board?.created).toHaveLength(0);
  });

  test('a project removed in the middle of the request is 404 and makes no card', async () => {
    const github = new FakeGithub();
    serveIssue(github);
    const w = await boot({ github, vanishAfter: 1 });
    const response = await w.card();
    expect(response.status).toBe(404);
    expect((response.json() as { code: string }).code).toBe(PULLS_CODES.notFound);
    expect(w.board?.created).toHaveLength(0);
  });

  test('two request ids at the same moment make one card', async () => {
    const github = new FakeGithub();
    serveIssue(github);
    const w = await boot({ github });
    const both = await Promise.all([w.card('req-cccccccccccccccc'), w.card('req-dddddddddddddddd')]);
    expect(both.map(answer => answer.status).sort()).toEqual([200, 201]);
    expect(w.board?.created).toHaveLength(1);
  });

  test('two issues make two cards', async () => {
    const github = new FakeGithub();
    serveIssue(github, 7);
    serveIssue(github, 8);
    const w = await boot({ github });
    await w.card('req-eeeeeeeeeeeeeeee', 7);
    await w.card('req-ffffffffffffffff', 8);
    expect(w.board?.created).toHaveLength(2);
  });

  test('the audit lines name ids only: an intent before, the card after, never the issue’s words', async () => {
    const github = new FakeGithub();
    serveIssue(github, 7, { title: 'Secret roadmap item' });
    const w = await boot({ github });
    await w.card();
    const lines = (w.gate?.audits ?? []).filter(line => (line.event as string) === 'pulls.issue.card');
    expect(lines.map(line => line.detail)).toEqual([
      expect.objectContaining({ repo: 'octo/demo', number: 7, phase: 'intent', requestId: 'req-aaaaaaaaaaaaaaaa' }),
      expect.objectContaining({ phase: 'made', card: 'F101' }),
    ]);
    expect(JSON.stringify(lines)).not.toContain('Secret roadmap');
  });

  test('a ferret is refused (person only) and nothing is read or made', async () => {
    const github = new FakeGithub();
    serveIssue(github);
    const w = await boot({ github });
    w.as(ferretStanding('ferret-1' as never));
    const response = await w.card();
    expect(response.status).toBe(403);
    expect(w.board?.created).toHaveLength(0);
    expect(github.seen).toHaveLength(0);
  });

  test('no Gate to record it, or no Board to put it on, and no card is made', async () => {
    const github = new FakeGithub();
    serveIssue(github);
    const noGate = await boot({ github, gate: null });
    expect((await noGate.card()).status).toBe(503);
    expect(noGate.board?.created).toHaveLength(0);
    const noBoard = await boot({ github, board: null });
    const refused = await noBoard.card();
    expect(refused.status).toBe(503);
    expect((refused.json() as { code: string }).code).toBe('pulls_no_board');
  });

  test('an audit door that fails to write the intent stops the card; a failing outcome line is said in the log, not hidden', async () => {
    const github = new FakeGithub();
    serveIssue(github);
    const gate = new FakeGate();
    let calls = 0;
    gate.audit = (async () => {
      calls += 1;
      throw new Error('disk full');
    }) as never;
    const stopped = await boot({ github, gate });
    const response = await stopped.card();
    expect(response.status).toBe(503);
    expect((response.json() as { code: string }).code).toBe('pulls_card_not_recorded');
    expect(stopped.board?.created).toHaveLength(0);
    expect(calls).toBe(1);

    const outcome = new FakeGate();
    const first = outcome.audit.bind(outcome);
    let seen = 0;
    outcome.audit = (async (draft: Parameters<typeof first>[0]) => {
      seen += 1;
      if (seen > 1) throw new Error('disk full');
      return await first(draft);
    }) as never;
    const made = await boot({ github, gate: outcome });
    expect((await made.card()).status).toBe(201);
    expect(seen).toBe(4);
    expect(made.host.logs.some(line => JSON.stringify(line).includes('audit line could not be written'))).toBe(true);
  });

  test('no ferret of the project to hold it is 409 and says why; the refusal is on the log', async () => {
    const github = new FakeGithub();
    serveIssue(github);
    const w = await boot({ github, ferrets: { list: async () => [], workFolder: async () => undefined } });
    const response = await w.card();
    expect(response.status).toBe(409);
    expect((response.json() as { code: string }).code).toBe('pulls_no_holder');
    expect(w.board?.created).toHaveLength(0);
    expect((w.gate?.audits ?? []).some(line => line.outcome === 'refused')).toBe(true);
  });

  test('Board refusing the card is 409 with Board’s own words, and is audited as refused', async () => {
    const github = new FakeGithub();
    serveIssue(github);
    const w = await boot({ github, board: boardFake([], 'The board is off for this project.') });
    const response = await w.card();
    expect(response.status).toBe(409);
    expect(JSON.stringify(response.json())).toContain('The board is off for this project.');
    expect((w.gate?.audits ?? []).some(line => line.outcome === 'refused')).toBe(true);
  });

  test('an issue GitHub does not have, or a pull request, makes no card', async () => {
    const github = new FakeGithub();
    serveIssue(github, 8, { pull_request: {} });
    const w = await boot({ github });
    expect((await w.card('req-gggggggggggggggg', 99)).status).toBe(404);
    expect((await w.card('req-hhhhhhhhhhhhhhhh', 8)).status).toBe(404);
    expect(w.board?.created).toHaveLength(0);
  });

  test('a body is not taken, and a bad address is refused before anything is read', async () => {
    const github = new FakeGithub();
    serveIssue(github);
    const w = await boot({ github });
    const extra = await w.host.request('POST', `/v1/pulls/${P1}/octo~demo/issues/7/task`, {
      body: { ferret: 'x' },
      headers: { 'x-fy-request-id': 'req-iiiiiiiiiiiiiiii' },
    });
    expect(extra.status).toBe(400);
    expect((await w.card('req-jjjjjjjjjjjjjjjj', 0)).status).toBe(400);
    expect(w.board?.created).toHaveLength(0);
  });
});
