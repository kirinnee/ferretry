import { describe, expect, test } from 'bun:test';
import type { FetchPort } from '@ferretry/kernel/contract';
import { FetchGithubHttp } from '../../daemon/adapters/github-http.ts';
import type { GithubRequest } from '../../daemon/lib/github-http.ts';
import { GitAccountsService } from '../../daemon/lib/service.ts';
import { checkGhArgs } from '../../daemon/lib/gh-guard.ts';
import { GITHUB_API_RULES, type GitApiCall, START_RULES } from '../../contract/index.ts';
import { breathe } from '../support/breathe.ts';

const TOKEN = 'gho_FAKE_TOKEN_0123456789abcdefABCDEF';
const SHA = 'c'.repeat(40);

/** The adapter over a fetch that only records: nothing leaves the process. */
function adapter() {
  const sent: { method: string; url: string; body: string; authorization: string | null }[] = [];
  const network: FetchPort = {
    request: async (url, init) => {
      sent.push({
        method: init?.method ?? 'GET',
        url: url.toString(),
        body: typeof init?.body === 'string' ? init.body : '',
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return new Response(JSON.stringify({ merged: true, sha: SHA }), { status: 200 });
    },
  };
  return { http: new FetchGithubHttp(network, breathe), sent };
}

const put = (url: string): GithubRequest => ({ method: 'PUT', url, bearer: TOKEN, json: { merge_method: 'squash' } });

describe('the one PUT: a pull request’s merge', () => {
  test('the adapter sends a PUT to exactly /repos/{o}/{r}/pulls/{n}/merge', async () => {
    const { http, sent } = adapter();
    const answer = await http.request(put('https://api.github.com/repos/acme/app/pulls/12/merge'));
    expect(answer.status).toBe(200);
    expect(sent).toEqual([
      {
        method: 'PUT',
        url: 'https://api.github.com/repos/acme/app/pulls/12/merge',
        body: JSON.stringify({ merge_method: 'squash' }),
        authorization: `Bearer ${TOKEN}`,
      },
    ]);
  });

  test.each([
    'https://api.github.com/user/keys',
    'https://api.github.com/repos/acme/app',
    'https://api.github.com/repos/acme/app/pulls/12',
    'https://api.github.com/repos/acme/app/pulls/12/merge/extra',
    'https://api.github.com/repos/acme/app/pulls/12/merge?x=1',
    'https://api.github.com/repos/acme/app/pulls/0/merge',
    'https://api.github.com/repos/acme/app/pulls/abc/merge',
    'https://api.github.com/repos/acme/app/git/refs/heads/main',
    'https://api.github.com/repos/acme/app/merges',
    'https://api.github.com/repos/acme/app/pulls/12/merge/../../../issues',
    'https://api.github.com/repos/acme/app/pulls/12/update-branch',
  ])('a PUT anywhere else is refused before it is sent: %s', async url => {
    const { http, sent } = adapter();
    await expect(http.request(put(url))).rejects.toThrow(TypeError);
    expect(sent).toEqual([]);
  });

  test('api() has no PUT: the generic seam still refuses it, whatever the path', async () => {
    expect(Object.keys(GITHUB_API_RULES)).not.toContain('PUT');
    const { http, sent } = adapter();
    const service = new GitAccountsService(
      {
        find: async () => ({ id: 'github-1', provider: 'github', login: 'octo' }),
        token: async () => TOKEN,
      } as never,
      http,
      {} as never,
      {} as never,
      () => undefined,
      async () => [],
      (async () => {
        throw new Error('no gh here');
      }) as never,
      (_id, work) => work(),
      () => START_RULES,
    );
    const call = { method: 'PUT', path: '/repos/acme/app/pulls/12/merge' } as unknown as GitApiCall;
    await expect(service.api('github-1' as never, call)).rejects.toMatchObject({ status: 403 });
    expect(sent).toEqual([]);
  });

  test('mergePull sends the merge, pinned to the head it was given, and nothing else', async () => {
    const { http, sent } = adapter();
    const service = serviceOver(http);
    const answer = await service.mergePull('github-1' as never, {
      owner: 'acme',
      name: 'app',
      number: 12,
      method: 'squash',
      sha: SHA,
    });
    expect(answer).toMatchObject({ status: 200, body: { merged: true } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'PUT', url: 'https://api.github.com/repos/acme/app/pulls/12/merge' });
    expect(JSON.parse(sent[0]?.body ?? '')).toEqual({ merge_method: 'squash', sha: SHA });
  });

  test('enqueuePull sends the one fixed queue mutation, pinned to the head it was given, and nothing else', async () => {
    const { http, sent } = adapter();
    const answer = await serviceOver(http).enqueuePull('github-1' as never, {
      pullRequestId: 'PR_kwDOAbc123',
      sha: SHA,
    });
    expect(answer.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'POST', url: 'https://api.github.com/graphql' });
    const body = JSON.parse(sent[0]?.body ?? '') as { query: string; variables: unknown };
    expect(body.query).toContain('enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $sha })');
    expect(body.variables).toEqual({ id: 'PR_kwDOAbc123', sha: SHA });
  });

  test.each([
    { pullRequestId: 'PR kw', sha: SHA },
    { pullRequestId: 'x', sha: SHA },
    { pullRequestId: 'PR_kwDOAbc123"} { evil', sha: SHA },
    { pullRequestId: 'PR_kwDOAbc123', sha: 'not-a-sha' },
  ])('enqueuePull refuses a join it cannot build safely: %j', async enqueue => {
    const { http, sent } = adapter();
    await expect(serviceOver(http).enqueuePull('github-1' as never, enqueue)).rejects.toMatchObject({ status: 403 });
    expect(sent).toEqual([]);
  });

  test.each([
    { owner: '../x', name: 'app', number: 1, method: 'merge', sha: SHA },
    { owner: 'acme', name: 'app/../../user', number: 1, method: 'merge', sha: SHA },
    { owner: 'acme', name: '..', number: 1, method: 'merge', sha: SHA },
    { owner: 'acme', name: 'app', number: 0, method: 'merge', sha: SHA },
    { owner: 'acme', name: 'app', number: 1.5, method: 'merge', sha: SHA },
    { owner: 'acme', name: 'app', number: 1, method: 'fast-forward', sha: SHA },
    { owner: 'acme', name: 'app', number: 1, method: 'merge', sha: 'not-a-sha' },
  ])('mergePull refuses a merge it cannot build safely: %j', async merge => {
    const { http, sent } = adapter();
    await expect(serviceOver(http).mergePull('github-1' as never, merge as never)).rejects.toMatchObject({
      status: 403,
    });
    expect(sent).toEqual([]);
  });
});

function serviceOver(http: FetchGithubHttp): GitAccountsService {
  return new GitAccountsService(
    { find: async () => ({ id: 'github-1', provider: 'github', login: 'octo' }), token: async () => TOKEN } as never,
    http,
    {} as never,
    {} as never,
    () => undefined,
    async () => [],
    (async () => {
      throw new Error('no gh here');
    }) as never,
    (_id, work) => work(),
    () => START_RULES,
  );
}

describe('the account seam refuses every merge-shaped write but the one merge', () => {
  test.each([
    { method: 'POST', path: '/repos/acme/app/pulls/12/merge-async' },
    { method: 'PUT', path: '/repos/acme/app/pulls/12/merge-async' },
    { method: 'POST', path: '/repos/acme/app/pulls/12/auto_merge' },
    { method: 'PATCH', path: '/repos/acme/app/pulls/12/merge_queue' },
    { method: 'POST', path: '/repos/acme/app/merges' },
    { method: 'POST', path: '/repos/acme/app/merge-upstream' },
    { method: 'POST', path: '/repos/acme/app/pulls/12/merge%2Dasync' },
    { method: 'POST', path: '/repos/acme/app/pulls/12/enqueue' },
  ])('api() refuses $method $path before anything is sent', async call => {
    const { http, sent } = adapter();
    await expect(serviceOver(http).api('github-1' as never, call as unknown as GitApiCall)).rejects.toMatchObject({
      status: 403,
    });
    expect(sent).toEqual([]);
  });

  test('api() refuses a GraphQL merge mutation and still reads and writes everything else', async () => {
    const { http, sent } = adapter();
    const s = serviceOver(http);
    for (const mutation of ['mergePullRequest', 'enablePullRequestAutoMerge', 'enqueuePullRequest'])
      await expect(
        s.api(
          'github-1' as never,
          {
            method: 'POST',
            path: '/graphql',
            body: { query: `mutation { ${mutation}(input: {}) { clientMutationId } }` },
          } as GitApiCall,
        ),
      ).rejects.toMatchObject({ status: 403 });
    expect(sent).toEqual([]);
    await s.api(
      'github-1' as never,
      { method: 'POST', path: '/repos/acme/app/issues/3/comments', body: { body: 'hi' } } as GitApiCall,
    );
    await s.api(
      'github-1' as never,
      { method: 'PATCH', path: '/repos/acme/merge-tool/issues/3', body: { state: 'closed' } } as GitApiCall,
    );
    await s.api('github-1' as never, { method: 'GET', path: '/repos/acme/app/pulls/12/merge' } as GitApiCall);
    expect(sent.map(each => each.method)).toEqual(['POST', 'PATCH', 'GET']);
  });

  test('api() sends a path with a broken percent escape as it is, and still refuses a merge-shaped one', async () => {
    const { http, sent } = adapter();
    const s = serviceOver(http);
    await s.api('github-1' as never, { method: 'GET', path: '/repos/acme/app/issues/%E0%A4%A' } as GitApiCall);
    expect(sent.map(each => each.method)).toEqual(['GET']);
    await expect(
      s.api(
        'github-1' as never,
        { method: 'POST', path: '/repos/acme/app/pulls/12/merge-async%E0%A4%A' } as GitApiCall,
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(sent).toHaveLength(1);
  });

  test.each([
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/auto_merge'],
    ['api', '-X', 'POST', 'repos/acme/app/merges', '-f', 'base=main'],
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/enqueue'],
    ['api', 'repos/acme/app/pulls/12/merge-queue', '-f', 'x=y'],
    ['api', 'graphql', '-f', 'query=query { x } ', '-f', 'q=enqueuePullRequest'],
  ])('gh api %j is refused by the guard', (...cols: unknown[]) => {
    const args = cols as string[];
    expect(() => checkGhArgs(args, START_RULES, true)).toThrow();
  });

  test.each([
    [['api', 'user/keys'], /account keys are managed by the person/u],
    [['api', '-X', 'DELETE', '/user/gpg_keys/7'], /account keys are managed by the person/u],
    [['api', 'https://api.github.com/user/ssh_signing_keys'], /account keys are managed by the person/u],
    [['api', 'user%2Fkeys'], /an encoded API resource/u],
    [['api', 'graphql', '-f', 'query=mutation { addStar(input: {}) { clientMutationId } }'], /raw GraphQL mutations/u],
  ] as const)('gh api %j never runs with the account token', (args, why) => {
    expect(() => checkGhArgs([...args], START_RULES, true)).toThrow(why);
  });

  test('gh api allows the one merge resource, reads of the others and a repository named merge', () => {
    expect(() =>
      checkGhArgs(['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge', '-f', 'sha=abc'], START_RULES, true),
    ).not.toThrow();
    expect(() => checkGhArgs(['api', 'repos/acme/app/pulls/12/merge-async'], START_RULES, true)).not.toThrow();
    expect(() =>
      checkGhArgs(['api', '-X', 'PATCH', 'repos/acme/merge-tool/issues/3', '-f', 'state=closed'], START_RULES, true),
    ).not.toThrow();
  });
});

describe('removing an account whose signing key was still being registered', () => {
  test('names the key to look for on GitHub, and forgets the account and its token', async () => {
    const forgot: string[] = [];
    const { http, sent } = adapter();
    const fingerprint = 'A'.repeat(40);
    const signing = { title: 'laptop', registrationPending: true, openpgpFingerprint: fingerprint };
    const service = new GitAccountsService(
      {
        find: async () => ({ id: 'github-1', provider: 'github', login: 'octo', keys: { signing } }),
        token: async () => TOKEN,
        forget: async (id: string) => void forgot.push(id),
      } as never,
      http,
      {} as never,
      {} as never,
      () => undefined,
      async () => [],
      (async () => {
        throw new Error('no gh here');
      }) as never,
      (_id, work) => work(),
      () => START_RULES,
    );
    const removed = await service.remove('github-1' as never);
    expect(removed).toMatchObject({ removed: true, gpgUploadsToCheck: [fingerprint], keysLeftOnProvider: [] });
    expect(forgot).toEqual(['github-1']);
    expect(sent).toEqual([]); // it has no id on GitHub to delete by
  });
});
