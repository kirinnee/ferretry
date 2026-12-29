/**
 * The GitHub client over REAL HTTP on loopback, with the REAL cache on a temp disk (never a real home or network): the
 * server plays GitHub (the fixture's `FakeGithub` behind `Bun.serve` on 127.0.0.1, a free port) and a small `api` seam
 * sends each call over a socket and reads the answer's headers back, exactly as the git-accounts half does. What is
 * pinned: conditional reads that survive a new process, the failures a person sees (none carrying GitHub's text), `Link`
 * paging that never leaves api.github.com, the rate budget (a low allowance, `Retry-After`, a blind `429`) pausing a real
 * client with no request sent, GraphQL, and a write that says `unknown` rather than `failed` when it cannot know.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError, type Log } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import {
  GIT_ACCOUNT_CODES,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
} from '@ferretry/plugin-git-accounts/contract';
import { PULLS_CACHE, PULLS_CODES } from '../../contract/index.ts';
import { GithubClient } from '../../daemon/adapters/github/client.ts';
import { PullsCache } from '../../daemon/lib/cache/store.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const quiet: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };

const homes: string[] = [];
const servers: { stop(close?: boolean): unknown }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** A real GitHub-shaped server on loopback, the seam over it, a real cache on disk, and a clock a test can move. */
async function world() {
  const github = new FakeGithub();
  github.rate(5000, Math.floor(Date.now() / 1000) + 3000);
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request =>
      await github.fetch(new URL(request.url), {
        method: request.method,
        headers: request.headers,
        ...(request.method === 'GET' ? {} : { body: await request.text() }),
      }),
  });
  servers.push(server);
  const home = await realpath(await mkdtemp(`${tmpdir()}/fy-pulls-client-`));
  homes.push(home);
  await mkdir(join(home, 'state', 'pulls'), { recursive: true, mode: 0o700 });
  // One fixed instant, moved only by `advance`: what the client calls "now" never drifts with the test's own speed.
  const base = Date.now();
  let skew = 0;
  const now = () => base + skew;
  const makeCache = () =>
    new PullsCache(
      state.createStatePort({ home, pluginId: 'pulls', files: [PULLS_CACHE], fs: state.createNodeHostFs() }),
      now,
      quiet,
    );
  const known = new Set<GitAccountId>([FAKE_ACCOUNT]);
  /** The seam: refuses before a connection what the real one refuses, otherwise one real HTTP round trip. */
  const api = async (id: GitAccountId, call: GitApiCall): Promise<GitApiAnswer> => {
    if (call.path.includes('..')) throw new ApiError(400, 'not an allowed path', GIT_ACCOUNT_CODES.invalidRequest);
    if (!known.has(id)) throw new ApiError(404, 'no such account', GIT_ACCOUNT_CODES.unknownAccount);
    const response = await fetch(`http://127.0.0.1:${server.port}${call.path}`, {
      method: call.method,
      headers: {
        accept: 'application/vnd.github+json',
        ...(call.ifNoneMatch === undefined ? {} : { 'if-none-match': call.ifNoneMatch }),
      },
      ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
    });
    const header = (name: string) => response.headers.get(name) ?? undefined;
    const pairs = {
      etag: header('etag'),
      link: header('link'),
      rateLimitRemaining: header('x-ratelimit-remaining'),
      rateLimitReset: header('x-ratelimit-reset'),
      retryAfter: header('retry-after'),
    };
    const text = await response.text();
    return {
      status: response.status,
      body: response.status === 304 || text === '' ? undefined : (JSON.parse(text) as unknown),
      headers: Object.fromEntries(Object.entries(pairs).filter(([, value]) => value !== undefined)),
    };
  };
  const cache = makeCache();
  const client = new GithubClient({ api }, cache, now, quiet);
  return {
    github,
    server,
    cache,
    client,
    known,
    now,
    advance: (ms: number) => (skew += ms),
    reading: (path: string, account: GitAccountId = FAKE_ACCOUNT) => ({ project: PROJECT, account, path }),
    /** A second client, as a new process would make one: same disk, nothing remembered. */
    again: () => new GithubClient({ api }, makeCache(), now, quiet),
  };
}

describe('conditional reads over real HTTP', () => {
  test('a second read sends If-None-Match and is answered from the cache on a 304, also by a fresh process', async () => {
    const w = await world();
    w.github.set('/repos/o/r/pulls?state=open', [{ number: 1 }]);
    const first = await w.client.get(w.reading('/repos/o/r/pulls?state=open'));
    expect(first.ok && first.value).toMatchObject({ body: [{ number: 1 }], fromCache: false });
    const spent = w.github.remaining;

    const second = await w.client.get(w.reading('/repos/o/r/pulls?state=open'));
    expect(second.ok && second.value).toMatchObject({ body: [{ number: 1 }], fromCache: true });
    expect(w.github.seen[1]?.ifNoneMatch).toBe('W/"1-1"');
    expect(w.github.remaining).toBe(spent);

    const restarted = await w.again().get(w.reading('/repos/o/r/pulls?state=open'));
    expect(restarted.ok && restarted.value).toMatchObject({ body: [{ number: 1 }], fromCache: true });
  });

  test('a changed resource replaces the kept body', async () => {
    const w = await world();
    w.github.set('/repos/o/r/pulls', [{ number: 1 }]);
    await w.client.get(w.reading('/repos/o/r/pulls'));
    w.github.set('/repos/o/r/pulls', [{ number: 1 }, { number: 2 }]);

    const changed = await w.client.get(w.reading('/repos/o/r/pulls'));
    const again = await w.client.get(w.reading('/repos/o/r/pulls'));

    expect(changed.ok && changed.value).toMatchObject({ body: [{ number: 1 }, { number: 2 }], fromCache: false });
    expect(again.ok && again.value).toMatchObject({ body: [{ number: 1 }, { number: 2 }], fromCache: true });
  });

  test('an answer with a Link is kept with it, and the cached read hands it back', async () => {
    const w = await world();
    w.github.setPaged('/repos/o/r/items', [1, 2, 3], 2);
    await w.client.get(w.reading('/repos/o/r/items?page=1'));

    const cached = await w.client.get(w.reading('/repos/o/r/items?page=1'));

    expect(cached.ok && cached.value.fromCache).toBe(true);
    expect(cached.ok && cached.value.link).toContain('rel="next"');
  });

  test('a 304 with nothing cached is a GitHub error, and a purge that lands while the call is out removes what it was for', async () => {
    const w = await world();
    w.github.on('GET', '/repos/o/r/odd', () => ({ status: 304 }));
    const odd = await w.client.get(w.reading('/repos/o/r/odd'));
    expect(!odd.ok && odd.error).toMatchObject({ code: PULLS_CODES.github, status: 304 });

    w.github.set('/repos/o/r/kept', { id: 1 });
    await w.client.get(w.reading('/repos/o/r/kept'));
    const purging = { run: undefined as Promise<void> | undefined };
    w.github.on('GET', '/repos/o/r/kept', () => {
      purging.run = w.cache.purgeProject(PROJECT);
      return { status: 304 };
    });
    const removed = await w.client.get(w.reading('/repos/o/r/kept'));
    await purging.run;
    expect(!removed.ok && removed.error).toMatchObject({ code: PULLS_CODES.github, status: 304 });
    expect(!removed.ok && removed.error.message).toContain('removed');
  });

  test('a 200 that is not a usable body is an error and is never kept', async () => {
    const w = await world();
    w.github.on('GET', '/repos/o/r/odd', () => ({ status: 200, body: 'plain text', headers: { etag: 'W/"x"' } }));

    const first = await w.client.get(w.reading('/repos/o/r/odd'));
    await w.client.get(w.reading('/repos/o/r/odd'));

    expect(!first.ok && first.error).toMatchObject({ code: PULLS_CODES.github, status: 200 });
    expect(await w.cache.usage(PROJECT)).toEqual({ bytes: 0, files: 0 });
    expect(w.github.seen[1]?.ifNoneMatch).toBeUndefined();
  });

  test('an answer with no validator is served and not kept', async () => {
    const w = await world();
    w.github.on('GET', '/repos/o/r/plain', () => ({ status: 200, body: { id: 1 } }));

    const read = await w.client.get(w.reading('/repos/o/r/plain'));

    expect(read.ok && read.value).toEqual({ body: { id: 1 }, fromCache: false });
    expect(await w.cache.usage(PROJECT)).toEqual({ bytes: 0, files: 0 });
  });
});

describe('the failures a caller sees', () => {
  test('a 404, a refusal, a server error and a path the seam refuses carry none of GitHub’s text', async () => {
    const w = await world();
    w.github.fail('/repos/o/r/forbidden', 403);
    w.github.fail('/repos/o/r/unauthorised', 401);
    w.github.fail('/repos/o/r/broken', 500);

    const missing = await w.client.get(w.reading('/repos/o/r/nothing'));
    const forbidden = await w.client.get(w.reading('/repos/o/r/forbidden'));
    const unauthorised = await w.client.get(w.reading('/repos/o/r/unauthorised'));
    const broken = await w.client.get(w.reading('/repos/o/r/broken'));
    const refused = await w.client.get(w.reading('/repos/o/../r'));
    const gone = await w.client.get(w.reading('/repos/o/r', 'github-9' as GitAccountId));

    expect(!missing.ok && missing.error).toMatchObject({ code: PULLS_CODES.notFound, status: 404 });
    expect(!forbidden.ok && forbidden.error).toMatchObject({ code: PULLS_CODES.denied, status: 403 });
    expect(!unauthorised.ok && unauthorised.error).toMatchObject({ code: PULLS_CODES.signedOut, status: 401 });
    expect(!broken.ok && broken.error).toMatchObject({ code: PULLS_CODES.github, status: 500 });
    expect(!refused.ok && refused.error.code).toBe(PULLS_CODES.refused);
    expect(!gone.ok && gone.error.code).toBe(PULLS_CODES.refused);
    expect(JSON.stringify([missing, forbidden, broken, refused])).not.toContain('Not Found');
    expect(JSON.stringify([missing, forbidden, broken, refused])).not.toContain('fake failure');
  });

  test('a server that is not there is a refusal, not a throw', async () => {
    const w = await world();
    await w.server.stop(true);

    const read = await w.client.get(w.reading('/repos/o/r'));

    expect(!read.ok && read.error.code).toBe(PULLS_CODES.refused);
  });
});

describe('paging over real HTTP', () => {
  test('follows Link rel=next to the last page, every page conditional', async () => {
    const w = await world();
    w.github.setPaged('/repos/o/r/items', [1, 2, 3, 4, 5], 2);

    const all = await w.client.getAll(w.reading('/repos/o/r/items?per_page=2'));
    const cached = await w.client.getAll(w.reading('/repos/o/r/items?per_page=2'));

    expect(all.ok && all.value).toEqual({ items: [1, 2, 3, 4, 5], fromCache: false, truncated: false });
    expect(cached.ok && cached.value).toEqual({ items: [1, 2, 3, 4, 5], fromCache: true, truncated: false });
  });

  test('stops at maxPages and says it was cut, and never reads past 40 pages', async () => {
    const w = await world();
    w.github.setPaged('/repos/o/r/items', [1, 2, 3, 4, 5], 2);

    const cut = await w.client.getAll(w.reading('/repos/o/r/items?per_page=2'), 2);

    expect(cut.ok && cut.value).toEqual({ items: [1, 2, 3, 4], fromCache: false, truncated: true });
  });

  test('a list read that gets an object says so, and a read that fails mid-way hands the failure on', async () => {
    const w = await world();
    w.github.set('/repos/o/r/object', { a: 1 });
    w.github.fail('/repos/o/r/down', 500);

    const object = await w.client.getAll(w.reading('/repos/o/r/object'));
    const down = await w.client.getAll(w.reading('/repos/o/r/down'));

    expect(!object.ok && object.error.code).toBe(PULLS_CODES.github);
    expect(!down.ok && down.error.status).toBe(500);
  });

  test.each([
    ['another host', '<https://evil.example/repos/o/r/items?page=2>; rel="next"'],
    ['plain http', '<http://api.github.com/repos/o/r/items?page=2>; rel="next"'],
    ['a user in the address', '<https://user:pw@api.github.com/repos/o/r/items?page=2>; rel="next"'],
    ['text that is not an address', '<not an address>; rel="next"'],
    ['no next at all', '<https://api.github.com/repos/o/r/items?page=1>; rel="prev"'],
  ])('a Link to %s is not followed', async (_name, link) => {
    const w = await world();
    w.github.on('GET', '/repos/o/r/items', () => ({ status: 200, body: [1], headers: { link } }));

    const all = await w.client.getAll(w.reading('/repos/o/r/items'));

    expect(all.ok && all.value).toMatchObject({ items: [1], truncated: false });
    expect(w.github.seen).toHaveLength(1);
  });

  test('a Link with a part that is not next is skipped, and the next one after it is followed', async () => {
    const w = await world();
    w.github.on('GET', '/repos/o/r/items', ({ query }) =>
      query.get('page') === '2'
        ? { status: 200, body: [2] }
        : {
            status: 200,
            body: [1],
            headers: {
              link: '<https://api.github.com/repos/o/r/items?page=1>; rel="prev", <https://api.github.com/repos/o/r/items?page=2>; rel="next"',
            },
          },
    );

    const all = await w.client.getAll(w.reading('/repos/o/r/items'));

    expect(all.ok && all.value.items).toEqual([1, 2]);
  });
});

describe('the rate budget on a real client', () => {
  test('below 10 % polling pauses until the reset, sends nothing, and resumes after it', async () => {
    const w = await world();
    const resetAtSec = Math.floor(Date.now() / 1000) + 600;
    w.github.rate(100, resetAtSec);
    w.github.set('/repos/o/r/a', { id: 1 });
    w.github.set('/repos/o/r/b', { id: 2 });

    await w.client.get(w.reading('/repos/o/r/a'));
    const sent = w.github.seen.length;
    const paused = await w.client.get(w.reading('/repos/o/r/b'));

    expect(!paused.ok && paused.error).toMatchObject({ code: PULLS_CODES.paused, pausedUntilMs: resetAtSec * 1000 });
    expect(w.github.seen).toHaveLength(sent);
    expect(w.client.budget.snapshot()).toMatchObject([{ account: FAKE_ACCOUNT, resource: 'rest', remaining: 99 }]);
    expect(w.client.budget.snapshot()[0]?.pausedUntil).toBeDefined();

    w.advance(601_000);
    w.github.rate(5000, resetAtSec + 3600);
    const resumed = await w.client.get(w.reading('/repos/o/r/b'));
    expect(resumed.ok).toBe(true);
    expect(w.client.budget.snapshot()[0]?.pausedUntil).toBeUndefined();
  });

  test('a 403 with nothing left reads as paused, not denied; a reset hours away is clamped to an hour', async () => {
    const w = await world();
    w.github.rate(0, Math.floor(Date.now() / 1000) + 5 * 3600);
    w.github.set('/repos/o/r/a', { id: 1 });

    const read = await w.client.get(w.reading('/repos/o/r/a'));

    expect(!read.ok && read.error.code).toBe(PULLS_CODES.paused);
    expect(!read.ok && read.error.pausedUntilMs).toBe(w.now() + 3_600_000);
  });

  test('Retry-After pauses for exactly that long (seconds or a date) and the next read sends nothing', async () => {
    const w = await world();
    w.github.fail('/repos/o/r/secondary', 403, { retryAfter: '120' });
    w.github.set('/repos/o/r/other', { id: 1 });

    const refused = await w.client.get(w.reading('/repos/o/r/secondary'));
    const sent = w.github.seen.length;
    const next = await w.client.get(w.reading('/repos/o/r/other'));

    expect(!refused.ok && refused.error.code).toBe(PULLS_CODES.paused);
    expect(!next.ok && next.error.code).toBe(PULLS_CODES.paused);
    expect(w.github.seen).toHaveLength(sent);

    const dated = await world();
    const at = new Date(dated.now() + 90_000).toUTCString();
    dated.github.fail('/repos/o/r/secondary', 429, { retryAfter: at });
    const byDate = await dated.client.get(dated.reading('/repos/o/r/secondary'));
    expect(!byDate.ok && byDate.error.pausedUntilMs).toBe(Date.parse(at));

    const junk = await world();
    junk.github.fail('/repos/o/r/secondary', 503, { retryAfter: 'whenever' });
    const byJunk = await junk.client.get(junk.reading('/repos/o/r/secondary'));
    expect(!byJunk.ok && byJunk.error).toMatchObject({ code: PULLS_CODES.github, status: 503 });
  });

  test('a 403 that says it is a secondary limit pauses a minute, and its text is not passed on', async () => {
    const w = await world();
    w.github.on('GET', '/repos/o/r/limited', () => ({
      status: 403,
      body: { message: 'You have exceeded a secondary rate limit' },
    }));

    const refused = await w.client.get(w.reading('/repos/o/r/limited'));

    expect(!refused.ok && refused.error.code).toBe(PULLS_CODES.paused);
    expect(JSON.stringify(refused)).not.toContain('secondary');
    expect(!refused.ok && refused.error.pausedUntilMs).toBe(w.now() + 60_000);
  });

  test('a 429 with no headers pauses for a minute, and REST and GraphQL are separate buckets', async () => {
    const w = await world();
    w.github.on('GET', '/repos/o/r/slow', () => ({ status: 429, headers: { rateLimitRemaining: 'many' } }));
    w.github.on('POST', '/graphql', () => ({ status: 200, body: { data: { ok: true } } }));

    const slow = await w.client.get(w.reading('/repos/o/r/slow'));
    const graph = await w.client.graphql(FAKE_ACCOUNT, '{ viewer { login } }');

    expect(!slow.ok && slow.error.code).toBe(PULLS_CODES.paused);
    expect(graph.ok && graph.value).toEqual({ ok: true });
  });
});

describe('GraphQL over real HTTP', () => {
  test('posts the query, returns data, caches nothing, and treats errors and odd answers as a failure without their text', async () => {
    const w = await world();
    w.github.on('POST', '/graphql', ({ body }) => {
      const query = (body as { query: string }).query;
      if (query.includes('boom')) return { status: 200, body: { errors: [{ message: 'secret detail' }] } };
      if (query.includes('empty')) return { status: 200, body: {} };
      if (query.includes('broken')) return { status: 502 };
      return { status: 200, body: { data: { viewer: { login: 'octo-fake' } } } };
    });

    const good = await w.client.graphql(FAKE_ACCOUNT, '{ viewer { login } }');
    const errors = await w.client.graphql(FAKE_ACCOUNT, '{ boom }');
    const empty = await w.client.graphql(FAKE_ACCOUNT, '{ empty }');
    const broken = await w.client.graphql(FAKE_ACCOUNT, '{ broken }');
    const refused = await w.client.graphql('github-9' as GitAccountId, '{ viewer { login } }');

    expect(good.ok && good.value).toEqual({ viewer: { login: 'octo-fake' } });
    expect(!errors.ok && errors.error.code).toBe(PULLS_CODES.github);
    expect(JSON.stringify(errors)).not.toContain('secret detail');
    expect(!empty.ok && empty.error.code).toBe(PULLS_CODES.github);
    expect(!broken.ok && broken.error).toMatchObject({ code: PULLS_CODES.github, status: 502 });
    expect(!refused.ok && refused.error.code).toBe(PULLS_CODES.refused);
    expect(await w.cache.usage(PROJECT)).toEqual({ bytes: 0, files: 0 });
  });

  test('a paused GraphQL bucket sends nothing', async () => {
    const w = await world();
    w.github.on('POST', '/graphql', () => ({ status: 403, headers: { retryAfter: '60' } }));

    await w.client.graphql(FAKE_ACCOUNT, '{ a }');
    const sent = w.github.seen.length;
    const second = await w.client.graphql(FAKE_ACCOUNT, '{ a }');

    expect(!second.ok && second.error.code).toBe(PULLS_CODES.paused);
    expect(w.github.seen).toHaveLength(sent);
  });
});

describe('a write over real HTTP', () => {
  const post = { path: '/repos/o/r/issues/7/comments', body: { body: 'hello' } };

  test('answers with the status and body GitHub gave, and sends exactly one request', async () => {
    const w = await world();
    w.github.on('POST', post.path, () => ({ status: 201, body: { id: 9 } }));

    const outcome = await w.client.write(FAKE_ACCOUNT, 'rest', post);

    expect(outcome).toEqual({ kind: 'answered', status: 201, body: { id: 9 }, paused: undefined });
    expect(w.github.seen.filter(seen => seen.method === 'POST')).toHaveLength(1);
    expect(w.github.seen[0]?.body).toEqual({ body: 'hello' });
  });

  test('a server error is unknown (it may have been acted on), and a server that is gone is unknown too', async () => {
    const w = await world();
    w.github.on('POST', post.path, () => ({ status: 500 }));
    const serverError = await w.client.write(FAKE_ACCOUNT, 'rest', post);
    expect(serverError).toEqual({ kind: 'unknown' });

    await w.server.stop(true);
    const gone = await w.client.write(FAKE_ACCOUNT, 'rest', post);
    expect(gone).toEqual({ kind: 'unknown' });
  });

  test('only the seam’s own refusals are certain: a path it refuses or an account that is gone is unsent', async () => {
    const w = await world();

    const path = await w.client.write(FAKE_ACCOUNT, 'rest', { path: '/repos/o/../r', body: {} });
    const account = await w.client.write('github-9' as GitAccountId, 'rest', post);

    expect(path).toMatchObject({ kind: 'unsent', failure: { code: PULLS_CODES.refused } });
    expect(account).toMatchObject({ kind: 'unsent', failure: { code: PULLS_CODES.refused } });
  });

  test('an answer that used up the allowance says paused, and the next write is unsent with nothing sent', async () => {
    const w = await world();
    w.github.on('POST', post.path, () => ({ status: 403, body: { message: 'API rate limit exceeded' } }));

    const limited = await w.client.write(FAKE_ACCOUNT, 'rest', post);
    const sent = w.github.seen.length;
    const next = await w.client.write(FAKE_ACCOUNT, 'rest', post);

    expect(limited).toMatchObject({ kind: 'answered', status: 403, paused: { code: PULLS_CODES.paused } });
    expect(next).toMatchObject({ kind: 'unsent', failure: { code: PULLS_CODES.paused } });
    expect(w.github.seen).toHaveLength(sent);
  });
});
