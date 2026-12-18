/**
 * P6 at the daemon tier: the REAL issue routes over a loopback HTTP server that plays GitHub (fake data, 127.0.0.1 only, no
 * real token and no real GitHub). The server's own request log is what is asserted: what GitHub was asked (the open issues
 * of the repository, one issue and its comments, and nothing but GETs even when a card is made), and that an unchanged answer
 * is asked for again with `If-None-Match` (a `304`, which costs no rate limit).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { GitAccountId, GitApiAnswer, GitApiCall } from '@ferretry/plugin-git-accounts/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { IssuePageAnswerSchema, IssuesAnswerSchema, MadeCardAnswerSchema } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const LIST = '/repos/octo/widgets/issues?state=open&sort=updated&direction=desc&per_page=100';

const project = (over: Record<string, unknown> = {}) => ({
  id: P1,
  name: 'widgets',
  path: '/work/widgets',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-4242'],
  repos: [{ path: '.', provider: 'github', remote: 'https://github.com/octo/widgets' }],
  ...over,
});

class Loopback {
  readonly requests: { path: string; ifNoneMatch: string | null }[] = [];
  readonly github = new FakeGithub();
  readonly #server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const url = new URL(request.url);
      this.requests.push({ path: `${url.pathname}${url.search}`, ifNoneMatch: request.headers.get('if-none-match') });
      return await this.github.fetch(url, { method: request.method, headers: request.headers });
    },
  });

  readonly api = async (id: GitAccountId, call: GitApiCall): Promise<GitApiAnswer> => {
    const response = await fetch(`http://127.0.0.1:${this.#server.port}${call.path}`, {
      method: call.method,
      headers: {
        accept: 'application/vnd.github+json',
        ...(call.ifNoneMatch === undefined ? {} : { 'if-none-match': call.ifNoneMatch }),
        'x-fake-account': id,
      },
    });
    const header = (name: string) => response.headers.get(name) ?? undefined;
    const pairs = {
      etag: header('etag'),
      link: header('link'),
      rateLimitRemaining: header('x-ratelimit-remaining'),
      rateLimitReset: header('x-ratelimit-reset'),
    };
    const text = await response.text();
    return {
      status: response.status,
      body: response.status === 304 || text === '' ? undefined : (JSON.parse(text) as unknown),
      headers: Object.fromEntries(Object.entries(pairs).filter(([, value]) => value !== undefined)),
    };
  };

  stop(): void {
    void this.#server.stop(true);
  }
}

const loopbacks: Loopback[] = [];
afterEach(() => {
  for (const each of loopbacks.splice(0)) each.stop();
});

async function boot() {
  const loopback = new Loopback();
  loopbacks.push(loopback);
  const cards: unknown[] = [];
  const created: unknown[] = [];
  const gate = new FakeGate();
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gitAccounts: {
        ...loopback.github.accounts,
        api: loopback.api as never,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [], find: async (id: string) => (id === P1 ? project() : undefined) },
    },
    uses: {
      gate,
      board: {
        cardsPage: async () => ({ cards, nextCursor: null }),
        create: async (_by: string, request: { docs: string[] }) => {
          created.push(request);
          cards.push({ id: 'F77', dropped: null, links: { prs: [], branch: null, commits: [], docs: request.docs } });
          return { ok: true, value: { id: 'F77' } };
        },
      },
      ferrets: {
        list: async () => [{ id: 'ferret-1', name: 'lead', projectId: P1 }],
        workFolder: async () => undefined,
      },
    } as never,
  });
  return { host, loopback, created, gate };
}

const issue = (number: number, over: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  user: { login: 'someone' },
  state: 'open',
  labels: [{ name: 'bug' }],
  assignees: [],
  comments: 1,
  created_at: '2026-02-01T10:00:00Z',
  updated_at: '2026-02-02T10:00:00Z',
  html_url: `https://github.com/octo/widgets/issues/${number}`,
  body: 'It breaks.',
  ...over,
});

describe('the issue routes over a loopback GitHub', () => {
  test('lists the open issues without the pull requests; an unchanged repeat is a 304', async () => {
    const { host, loopback } = await boot();
    loopback.github.set(LIST, [issue(3), issue(2, { pull_request: {} }), issue(1)]);
    const first = await host.request('GET', `/v1/pulls/${P1}/issues`);
    expect(first.status).toBe(200);
    const answer = IssuesAnswerSchema.parse(first.json());
    expect(answer.repos[0]).toMatchObject({ state: 'read', more: false });
    expect(answer.repos[0]?.state === 'read' && answer.repos[0].issues.map(each => each.number)).toEqual([3, 1]);
    expect(loopback.requests.map(each => each.path)).toContain(LIST);
    const before = loopback.requests.length;
    await host.request('GET', `/v1/pulls/${P1}/issues`);
    const second = loopback.requests.slice(before);
    expect(second.length).toBeGreaterThan(0);
    expect(second.every(each => each.ifNoneMatch !== null)).toBe(true);
  });

  test('one issue with its comments, then a card made once, and nothing is ever written to GitHub', async () => {
    const { host, loopback, created, gate } = await boot();
    loopback.github.set('/repos/octo/widgets/issues/5', issue(5));
    loopback.github.set('/repos/octo/widgets/issues/5/comments?per_page=100', [
      { id: 1, user: { login: 'helper' }, body: 'Same here.', created_at: '2026-02-03T10:00:00Z' },
    ]);
    const page = IssuePageAnswerSchema.parse(
      (await host.request('GET', `/v1/pulls/${P1}/octo~widgets/issues/5`)).json(),
    );
    expect(page).toMatchObject({ kind: 'page', issue: { number: 5, body: 'It breaks.' } });
    expect(page.kind === 'page' && page.comments.map(each => each.body)).toEqual(['Same here.']);

    const make = async (id: string) =>
      await host.request('POST', `/v1/pulls/${P1}/octo~widgets/issues/5/task`, {
        body: {},
        headers: { 'x-fy-request-id': id },
      });
    const made = await make('req-aaaaaaaaaaaaaaaa');
    expect(made.status).toBe(201);
    expect(MadeCardAnswerSchema.parse(made.json())).toMatchObject({ id: 'F77', existing: false, holder: 'lead' });
    const again = await make('req-bbbbbbbbbbbbbbbb');
    expect(MadeCardAnswerSchema.parse(again.json())).toMatchObject({ id: 'F77', existing: true });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ docs: ['https://github.com/octo/widgets/issues/5'] });
    expect(gate.audits.filter(line => (line.event as string) === 'pulls.issue.card')).toHaveLength(2);
    expect(loopback.github.seen.every(seen => seen.method === 'GET')).toBe(true);
  });

  test('a project it does not hold is a 404', async () => {
    const { host } = await boot();
    expect((await host.request('GET', '/v1/pulls/22222222-2222-4222-8222-222222222222/issues')).status).toBe(404);
  });
});
