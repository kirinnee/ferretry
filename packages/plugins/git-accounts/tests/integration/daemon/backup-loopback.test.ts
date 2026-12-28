/**
 * The backup through the REAL GitHub adapter: every call the service makes crosses a loopback socket as an HTTP request,
 * after the same allow-list the account service applies (`GITHUB_API_RULES`, the query rule) and the adapter's own address
 * check. The only fake is the host: a loopback server that keeps a `ferretry-backup` repository.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { FetchPort } from '@ferretry/kernel/contract';
import { GITHUB_API_QUERY, GITHUB_API_RULES, type GitApiAnswer, type GitApiCall } from '../../../contract/index.ts';
import { FetchGithubHttp } from '../../../daemon/adapters/github-http.ts';
import { FakeBackupGithub } from '../../support/fake-backup-github.ts';
import { PROJECT_A, project, world } from '../../support/backup-world.ts';
import { breathe } from '../../support/breathe.ts';

const TOKEN = 'ghu_FAKE_TOKEN_FOR_THE_BACKUP_TEST_0123';
const ID = 'github-4242';

const github = new FakeBackupGithub();
let server: ReturnType<typeof Bun.serve>;
const seen: { path: string; authorization: string | null }[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      seen.push({ path: url.pathname + url.search, authorization: request.headers.get('authorization') });
      const text = await request.text();
      const answer = github.handle(
        request.method,
        url.pathname + url.search,
        text === '' ? undefined : JSON.parse(text),
        request.headers.get('if-none-match') ?? undefined,
      );
      return new Response(answer.status === 304 ? null : JSON.stringify(answer.body), {
        status: answer.status,
        headers: {
          'content-type': 'application/json',
          ...(answer.headers.etag === undefined ? {} : { etag: answer.headers.etag }),
        },
      });
    },
  });
});
afterAll(() => server.stop(true));

const loopback: FetchPort = {
  request: async (url, init) => {
    const target = new URL(url);
    return await fetch(`http://127.0.0.1:${server.port}${target.pathname}${target.search}`, init);
  },
};
const http = new FetchGithubHttp(loopback, breathe);

/** What `GitAccountsService.api` does: the rules first, then the token on the request, then the answer. */
async function api(_id: string, call: GitApiCall): Promise<GitApiAnswer> {
  const at = call.path.search(/[?#]/u);
  const path = at < 0 ? call.path : call.path.slice(0, at);
  const query = at < 0 ? '' : call.path.slice(at);
  const allowed =
    GITHUB_API_RULES[call.method].some(rule => rule.test(path)) && (query === '' || GITHUB_API_QUERY.test(query));
  if (!allowed) throw new Error(`refused by the allow-list: ${call.method} ${call.path}`);
  const response = await http.request({
    method: call.method,
    url: `https://api.github.com${path}${query}`,
    bearer: TOKEN,
    ...(call.ifNoneMatch === undefined ? {} : { ifNoneMatch: call.ifNoneMatch }),
    ...(call.body === undefined ? {} : { json: call.body }),
  });
  return { status: response.status, body: response.body, headers: response.headers };
}

describe('the backup over a socket', () => {
  test('makes a private repository, commits the project, and a second run is conditional reads only', async () => {
    const w = world({ api });
    // The world's own fake is not used: the loopback server's repository is the one that matters.
    const answer = await w.service.setEnabled(ID as never, 'octo-fake', true);
    expect(answer.target.enabled).toBe(true);
    expect(github.repos.get('octo-fake')?.private).toBe(true);
    expect(github.paths('octo-fake')).toEqual(['.ferretry-backup', 'README.md', 'projects/hello-world-11111111.yaml']);
    // Every request carried the token as a bearer, and the token is in no file that was written.
    expect(seen.every(each => each.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(
      github
        .paths('octo-fake')
        .map(path => github.file('octo-fake', path))
        .join('\n'),
    ).not.toContain(TOKEN);

    const writes = github.writes().length;
    const reads = seen.length;
    const before = github.calls.length;
    await w.service.runAll();
    expect(github.writes().length).toBe(writes);
    expect(seen.length).toBeGreaterThan(reads);
    // The second run's repository, ref and tree reads were conditional: the fake answers 304 to them, so nothing is re-sent.
    expect(github.calls.slice(before).every(call => call.method === 'GET')).toBe(true);
  });

  test('a restore on another machine reads the backup back through the same adapter', async () => {
    const w = world({ api, projects: [], folders: ['/home/octo/work/hello'] });
    const offered = await w.service.offers(ID as never);
    expect(offered.offers.map(offer => offer.projects.map(each => [each.name, each.state]))).toEqual([
      [['Hello World', 'ready']],
    ]);
    const restored = await w.service.restore(ID as never, 'octo-fake', [PROJECT_A]);
    expect(restored.restored.map(each => each.name)).toEqual(['Hello World']);
    void project;
  });
});
