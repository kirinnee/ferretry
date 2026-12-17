/**
 * P4 at the daemon tier: the REAL `GET /v1/pulls/:project/releases` route over a loopback HTTP server that plays GitHub (fake
 * data, 127.0.0.1 only, no real token and no real GitHub). The server's own request log is what is asserted: what GitHub was
 * asked (the repository, the latest release, the compare since its tag with the dots written `%2E`), and that an unchanged
 * answer is asked for again with `If-None-Match` (a `304`, which costs no rate limit).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { GitAccountId, GitApiAnswer, GitApiCall } from '@ferretry/plugin-git-accounts/contract';
import { PULLS_CODES, ReleasesAnswerSchema } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const COMPARE = '/repos/octo/widgets/compare/v1%2E2%2E0%2E%2E%2Emain?per_page=100';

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

async function boot(found: unknown = project()) {
  const loopback = new Loopback();
  loopbacks.push(loopback);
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
      projects: { list: async () => [], find: async (id: string) => (id === P1 ? found : undefined) },
    },
  });
  return { host, loopback };
}

const commit = (message: string) => ({ sha: 'a'.repeat(40), commit: { message } });

describe('GET /v1/pulls/:project/releases over a loopback GitHub', () => {
  test('answers the latest release and the merged PRs since its tag; an unchanged repeat is a 304', async () => {
    const { host, loopback } = await boot();
    loopback.github.set('/repos/octo/widgets', { default_branch: 'main' });
    loopback.github.set('/repos/octo/widgets/releases/latest', {
      tag_name: 'v1.2.0',
      name: 'Spring release',
      published_at: '2026-02-01T10:00:00Z',
      html_url: 'https://github.com/octo/widgets/releases/tag/v1.2.0',
    });
    loopback.github.set(COMPARE, {
      ahead_by: 2,
      commits: [commit('Add the export button (#11)'), commit('Merge pull request #12 from octo/fix\n\nFix the retry')],
    });

    const first = await host.request('GET', `/v1/pulls/${P1}/releases`);
    expect(first.status).toBe(200);
    const answer = ReleasesAnswerSchema.parse(first.json());
    expect(answer.repos).toEqual([
      expect.objectContaining({
        state: 'read',
        latest: expect.objectContaining({ tag: 'v1.2.0', name: 'Spring release' }),
        ready: {
          branch: 'main',
          commits: 2,
          pulls: [
            { number: 12, title: 'Fix the retry' },
            { number: 11, title: 'Add the export button' },
          ],
          morePulls: 0,
          capped: false,
        },
      }),
    ]);
    // The compare went out from the tag to the default branch, the dots written as `%2E`.
    expect(loopback.requests.map(each => each.path)).toContain(COMPARE);

    const before = loopback.requests.length;
    const again = await host.request('GET', `/v1/pulls/${P1}/releases`);
    expect(ReleasesAnswerSchema.parse(again.json()).repos[0]).toMatchObject({ ready: { commits: 2 } });
    const second = loopback.requests.slice(before);
    expect(second).toHaveLength(before);
    expect(second.every(each => each.ifNoneMatch !== null)).toBe(true);
  });

  test('a repository with no release answers "read" with no release; one GitHub cannot show is unread', async () => {
    const { host, loopback } = await boot(
      project({
        repos: [
          { path: 'a', provider: 'github', remote: 'https://github.com/octo/widgets' },
          { path: 'b', provider: 'github', remote: 'https://github.com/octo/ghost' },
        ],
      }),
    );
    loopback.github.set('/repos/octo/widgets', { default_branch: 'main' });
    const response = await host.request('GET', `/v1/pulls/${P1}/releases`);
    const { repos } = ReleasesAnswerSchema.parse(response.json());
    expect(repos[0]).toMatchObject({ state: 'read', repo: { name: 'widgets' } });
    expect(repos[0]?.state === 'read' && repos[0].latest).toBeUndefined();
    expect(repos[1]).toEqual({
      state: 'unread',
      repo: { provider: 'github', owner: 'octo', name: 'ghost' },
      code: PULLS_CODES.notFound,
    });
  });

  test('a project it does not hold is a 404', async () => {
    const { host } = await boot();
    expect((await host.request('GET', '/v1/pulls/22222222-2222-4222-8222-222222222222/releases')).status).toBe(404);
  });
});
