import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { Log } from '@ferretry/kernel/contract';
import {
  BranchPullsAnswerSchema,
  MAX_BRANCH_PULLS,
  NO_SECRET_FIELDS,
  PULLS_CACHE,
  PULLS_CODES,
} from '../../contract/index.ts';
import { GithubClient } from '../../daemon/adapters/github/client.ts';
import { readBranchPulls } from '../../daemon/features/branches/service.ts';
import { PullsCache } from '../../daemon/lib/cache/store.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const quiet: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
const NOW_SEC = 1_789_990_000;
const SCOPE = {
  project: PROJECT,
  account: FAKE_ACCOUNT,
  repo: { provider: 'github', owner: 'octo', name: 'demo' },
} as const;
const SHA = (char: string) => char.repeat(40);

function world() {
  const github = new FakeGithub();
  github.rate(5000, NOW_SEC + 3000);
  const nowMs = NOW_SEC * 1000;
  const folder = new MemoryStateFolder(() => nowMs);
  const cache = new PullsCache(folder.port([PULLS_CACHE]), () => nowMs, quiet);
  const client = new GithubClient(github.accounts, cache, () => nowMs, quiet);
  return { github, client };
}

const listPath = (branch: string) =>
  `/repos/octo/demo/pulls?state=all&head=octo:${encodeURIComponent(branch)}&sort=created&direction=desc&per_page=30`;

const pr = (number: number, branch: string, over: Record<string, unknown> = {}) => ({
  number,
  title: `PR ${number}`,
  state: 'open',
  draft: false,
  html_url: `https://github.com/octo/demo/pull/${number}`,
  user: { login: 'alice' },
  created_at: `2026-11-0${number}T10:00:00Z`,
  updated_at: `2026-11-0${number}T11:00:00Z`,
  merged_at: null,
  head: { sha: SHA(String(number)), ref: branch },
  base: { ref: 'main' },
  ...over,
});

function serve(
  github: FakeGithub,
  branch: string,
  pulls: unknown[],
  ci: { status: string; conclusion: string | null }[] = [],
) {
  github.set(listPath(branch), pulls);
  for (const raw of pulls as { head?: { sha: string } }[]) {
    const sha = raw.head?.sha;
    if (sha === undefined) continue;
    github.set(`/repos/octo/demo/commits/${sha}/check-runs?per_page=100`, { check_runs: ci });
    github.set(`/repos/octo/demo/actions/runs?head_sha=${sha}&per_page=50`, { workflow_runs: [] });
  }
}

describe('branchPulls: which PR a branch had', () => {
  test('picks the NEWEST PR of a branch whatever order GitHub lists them in', async () => {
    const w = world();
    serve(w.github, 'feat/x', [
      pr(2, 'feat/x', { state: 'closed' }),
      pr(4, 'feat/x', { state: 'open' }),
      pr(3, 'feat/x', { state: 'closed', merged_at: '2026-11-03T12:00:00Z' }),
    ]);
    const [result] = await readBranchPulls(w.client, SCOPE, ['feat/x']);
    expect(result).toMatchObject({ branch: 'feat/x', outcome: 'pull', pull: { number: 4, state: 'open' } });
    // The `head` filter names the owner and the branch, percent-encoded, over every state.
    expect(w.github.seen[0]?.path).toBe(listPath('feat/x'));
  });

  test('tells merged from closed, with the merged head, the merge time, the CI word and the address', async () => {
    const w = world();
    serve(
      w.github,
      'merged',
      [pr(5, 'merged', { state: 'closed', merged_at: '2026-11-06T09:00:00Z' })],
      [{ status: 'completed', conclusion: 'success' }],
    );
    serve(w.github, 'closed', [pr(6, 'closed', { state: 'closed' })], [{ status: 'completed', conclusion: 'failure' }]);
    const results = await readBranchPulls(w.client, SCOPE, ['merged', 'closed']);
    expect(results[0]).toMatchObject({
      outcome: 'pull',
      pull: {
        number: 5,
        state: 'merged',
        mergedAt: '2026-11-06T09:00:00Z',
        headSha: SHA('5'),
        ci: 'passing',
        url: 'https://github.com/octo/demo/pull/5',
      },
    });
    const closed = results[1];
    expect(closed).toMatchObject({ outcome: 'pull', pull: { number: 6, state: 'closed', ci: 'failing' } });
    expect(closed?.outcome === 'pull' && closed.pull.mergedAt).toBeUndefined();
  });

  test('an answered empty list is `none`; the answer carries no title, author or token word', async () => {
    const w = world();
    w.github.set(listPath('lonely'), []);
    serve(w.github, 'has', [pr(1, 'has')]);
    const results = await readBranchPulls(w.client, SCOPE, ['lonely', 'has']);
    expect(results[0]).toEqual({ branch: 'lonely', outcome: 'none' });
    const answer = BranchPullsAnswerSchema.parse({
      repo: SCOPE.repo,
      branches: results,
      fetchedAt: '2026-11-26T00:00:00.000Z',
    });
    expect(JSON.stringify(answer)).not.toMatch(NO_SECRET_FIELDS);
    expect(JSON.stringify(answer)).not.toContain('PR 1');
    expect(JSON.stringify(answer)).not.toContain('alice');
  });

  test('a PR whose CI cannot be read is still answered, without a CI word', async () => {
    const w = world();
    serve(w.github, 'b', [pr(1, 'b')]);
    w.github.fail(`/repos/octo/demo/commits/${SHA('1')}/check-runs?per_page=100`, 500);
    const [result] = await readBranchPulls(w.client, SCOPE, ['b']);
    expect(result).toMatchObject({ outcome: 'pull', pull: { number: 1 } });
    expect(result?.outcome === 'pull' && 'ci' in result.pull).toBe(false);
  });

  test('a PR of another ref in the answer is never taken as the branch’s; no usable PR is `unknown`, not `none`', async () => {
    const w = world();
    w.github.set(listPath('b'), [pr(1, 'other')]);
    const [result] = await readBranchPulls(w.client, SCOPE, ['b']);
    expect(result).toEqual({ branch: 'b', outcome: 'unknown', code: PULLS_CODES.github });
  });
});

describe('branchPulls: a miss is `unknown`, never `none`', () => {
  test('a paused rate budget answers every branch unknown and asks GitHub for nothing more', async () => {
    const w = world();
    serve(w.github, 'a', [pr(1, 'a')]);
    serve(w.github, 'b', [pr(2, 'b')]);
    // 100 left of 5000: the first answer tips the budget under 10 %, so polling pauses until the reset.
    w.github.rate(100, NOW_SEC + 1200);
    const first = await readBranchPulls(w.client, SCOPE, ['a']);
    expect(first[0]?.outcome).toBe('pull');
    const spent = w.github.seen.length;
    const paused = await readBranchPulls(w.client, SCOPE, ['a', 'b']);
    expect(paused).toEqual([
      { branch: 'a', outcome: 'unknown', code: PULLS_CODES.paused },
      { branch: 'b', outcome: 'unknown', code: PULLS_CODES.paused },
    ]);
    expect(w.github.seen).toHaveLength(spent);
  });

  test('a refused or failing read is unknown with its reason, and no further batch is asked', async () => {
    const w = world();
    const names = Array.from({ length: 12 }, (_, at) => `b${at}`);
    for (const name of names) serve(w.github, name, [pr(1, name)]);
    w.github.fail(listPath('b1'), 403);
    const results = await readBranchPulls(w.client, SCOPE, names);
    expect(results).toHaveLength(12);
    expect(results[1]).toEqual({ branch: 'b1', outcome: 'unknown', code: PULLS_CODES.denied });
    // Batch two and three are never asked: only the first batch of five touched GitHub.
    expect(results.slice(5).every(result => result.outcome === 'unknown')).toBe(true);
    expect(w.github.seen.filter(seen => /\/b[5-9]|b1[01]/u.test(seen.path))).toHaveLength(0);
  });

  test('a repository GitHub cannot show is unknown (not found), not "no PR"', async () => {
    const w = world();
    const [result] = await readBranchPulls(w.client, SCOPE, ['ghost']);
    expect(result).toEqual({ branch: 'ghost', outcome: 'unknown', code: PULLS_CODES.notFound });
  });
});

describe('branchPulls: bounded and cached', () => {
  test('a branch is asked once, order is kept, names that are not usable and the ones over the bound are unknown', async () => {
    const w = world();
    const names = Array.from({ length: MAX_BRANCH_PULLS + 2 }, (_, at) => `b${at}`);
    for (const name of names) w.github.set(listPath(name), []);
    const results = await readBranchPulls(w.client, SCOPE, ['b0', 'b0', 'has space', ...names.slice(1)]);
    expect(results.map(result => result.branch)).toEqual(['b0', 'has space', ...names.slice(1)]);
    expect(results[1]).toEqual({ branch: 'has space', outcome: 'unknown', code: PULLS_CODES.refused });
    // 25 usable ones are read (b0 … b24); the last two are over the bound.
    expect(results.filter(result => result.outcome === 'none')).toHaveLength(MAX_BRANCH_PULLS);
    expect(results.slice(-2)).toEqual([
      { branch: names.at(-2) as string, outcome: 'unknown', code: PULLS_CODES.refused },
      { branch: names.at(-1) as string, outcome: 'unknown', code: PULLS_CODES.refused },
    ]);
    expect(w.github.seen).toHaveLength(MAX_BRANCH_PULLS);
  });

  test('a second read sends If-None-Match and a 304 costs no rate limit', async () => {
    const w = world();
    serve(w.github, 'b', [pr(1, 'b')]);
    await readBranchPulls(w.client, SCOPE, ['b']);
    const spent = w.github.remaining;
    const [again] = await readBranchPulls(w.client, SCOPE, ['b']);
    expect(again?.outcome).toBe('pull');
    expect(w.github.remaining).toBe(spent);
    expect(w.github.seen.slice(-3).every(seen => seen.ifNoneMatch !== undefined)).toBe(true);
  });
});

describe('branchPulls: whether a PR is a draft, and every page of its CI', () => {
  const CHECKS = (sha: string) => `/repos/octo/demo/commits/${sha}/check-runs?per_page=100`;
  const RUNS = (sha: string) => `/repos/octo/demo/actions/runs?head_sha=${sha}&per_page=50`;
  const NEXT = (path: string, page: number) =>
    `<https://api.github.com${path.split('?')[0]}?${path.split('?')[1]}&page=${page}>; rel="next"`;
  const passing = { status: 'completed', conclusion: 'success' };
  const failing = { status: 'completed', conclusion: 'failure' };

  /** One PR whose head is `SHA('1')`, its checks served by `handler`, its workflow runs empty. */
  function asking(handler: Parameters<FakeGithub['on']>[2], over: Record<string, unknown> = {}) {
    const w = world();
    w.github.set(listPath('b'), [pr(1, 'b', over)]);
    w.github.set(RUNS(SHA('1')), { workflow_runs: [] });
    w.github.on('GET', '/repos/octo/demo/commits/' + SHA('1') + '/check-runs', handler);
    return w;
  }
  const pull = async (w: ReturnType<typeof world>) => {
    const [result] = await readBranchPulls(w.client, SCOPE, ['b']);
    return result?.outcome === 'pull' ? result.pull : undefined;
  };

  test('carries GitHub’s own draft flag, and leaves it out when GitHub did not say', async () => {
    for (const [draft, expected] of [
      [true, true],
      [false, false],
      [undefined, undefined],
    ] as const) {
      const w = world();
      const raw = pr(1, 'b');
      if (draft === undefined) delete (raw as { draft?: boolean }).draft;
      else raw.draft = draft;
      serve(w.github, 'b', [raw], [passing]);
      const found = await pull(w);
      expect(found?.draft).toBe(expected);
      expect(found !== undefined && 'draft' in found).toBe(expected !== undefined);
    }
  });

  test('follows the next page of the check runs: a failing check on page two is `failing`, never `passing`', async () => {
    const w = asking(({ query }) =>
      query.get('page') === '2'
        ? { status: 200, body: { check_runs: [failing] } }
        : {
            status: 200,
            body: { check_runs: [passing, passing], total_count: 3 },
            headers: { link: NEXT(CHECKS(SHA('1')), 2) },
          },
    );
    expect((await pull(w))?.ci).toBe('failing');
  });

  test('all pages passing is `passing`', async () => {
    const w = asking(({ query }) =>
      query.get('page') === '2'
        ? { status: 200, body: { check_runs: [passing] } }
        : { status: 200, body: { check_runs: [passing] }, headers: { link: NEXT(CHECKS(SHA('1')), 2) } },
    );
    expect((await pull(w))?.ci).toBe('passing');
  });

  test('a page that cannot be read leaves the word out: not the pages read so far', async () => {
    for (const second of [
      { status: 500, body: {} },
      { status: 404, body: {} },
      { status: 200, body: { nothing: 'here' } },
      { status: 200, body: { check_runs: [passing] }, headers: { link: '<https://evil.example/x>; rel="next"' } },
    ])
      expect(
        (
          await pull(
            asking(({ query }) =>
              query.get('page') === '2'
                ? second
                : { status: 200, body: { check_runs: [passing] }, headers: { link: NEXT(CHECKS(SHA('1')), 2) } },
            ),
          )
        )?.ci,
      ).toBeUndefined();
  });

  test('a source still linking pages after the bound, an unparsable or missing first page leaves the word out', async () => {
    const endless = asking(() => ({
      status: 200,
      body: { check_runs: [passing] },
      headers: { link: NEXT(CHECKS(SHA('1')), 2) },
    }));
    expect((await pull(endless))?.ci).toBeUndefined();
    expect((await pull(asking(() => ({ status: 200, body: { check_runs: 'x' } }))))?.ci).toBeUndefined();
    expect((await pull(asking(() => ({ status: 404, body: {} }))))?.ci).toBeUndefined();
  });

  /** A first page that passes, linking page two as `link` spells it; page two FAILS and is only read when the link is followed. */
  function linking(link: string) {
    const seen: string[] = [];
    const w = asking(({ query }) => {
      seen.push(query.get('page') ?? '1');
      return query.get('page') === '2'
        ? { status: 200, body: { check_runs: [failing] } }
        : { status: 200, body: { check_runs: [passing] }, headers: { link } };
    });
    return { w, seen };
  }
  const PAGE2 = `https://api.github.com${CHECKS(SHA('1'))}&page=2`;

  test('follows a next link however RFC 8288 spells it: a failing page two is never hidden behind a passing page one', async () => {
    for (const link of [
      `<${PAGE2}>; rel = "next"`,
      `<${PAGE2}> ; rel =next`,
      `<${PAGE2}>; rel=next`,
      `<${PAGE2}>;rel="next"`,
      `<${PAGE2}>; rel="prev next"`,
      `<${PAGE2}>; rel="last  NEXT"`,
      `<${PAGE2}>; title="a, b"; rel="next"`,
      `<${PAGE2}>; rel="next"; rel="prev"`,
      `<https://api.github.com/x?page=1>; rel="prev", <${PAGE2}>; REL = "next"`,
    ]) {
      const { w, seen } = linking(link);
      expect({ link, ci: (await pull(w))?.ci }).toEqual({ link, ci: 'failing' });
      expect(seen).toEqual(['1', '2']);
    }
  });

  test('a Link header it cannot fully parse, or a next link it cannot follow, leaves the word out: page two is not guessed', async () => {
    for (const link of [
      `<${PAGE2}>; rel = "next`,
      `<${PAGE2}>; rel="next" junk`,
      `<${PAGE2}>; rel="next", nonsense`,
      `<${PAGE2}; rel="next"`,
      `<${PAGE2}>; ; rel="next"`,
      `<${PAGE2}>; rel=`,
      `<${PAGE2}>; rel="next"; =x`,
      `<${PAGE2}>; rel="next", <${PAGE2}>; rel="next"`,
      `</relative?page=2>; rel="next"`,
      `<http://api.github.com/x?page=2>; rel="next"`,
      // A link-value that is not whole: no rel, an empty rel, or an invalid URI reference, beside a good next link
      `<${PAGE2}>; rel="next", <https://api.github.com/x?page=1>`,
      `<https://api.github.com/x?page=1>; title="prev", <${PAGE2}>; rel="next"`,
      `<${PAGE2}>; rel="next", <https://api.github.com/x?page=1>; rel=""`,
      `<${PAGE2}>; rel="next", <https://api.github.com/a b>; rel="prev"`,
      `<https://api.github.com/a%zz>; rel="prev", <${PAGE2}>; rel="next"`,
    ]) {
      const { w } = linking(link);
      expect({ link, ci: (await pull(w))?.ci }).toEqual({ link, ci: undefined });
    }
  });

  test('a Link header on the branch’s own PR list that it cannot parse is not a complete list: the branch is unknown', async () => {
    const w = world();
    w.github.on('GET', '/repos/octo/demo/pulls', () => ({
      status: 200,
      body: [],
      headers: { link: '<https://api.github.com/repos/octo/demo/pulls?page=2>; rel = "next' },
    }));
    const [result] = await readBranchPulls(w.client, SCOPE, ['b']);
    expect(result?.outcome).toBe('unknown');
  });

  test('a link-value without a rel, or with an invalid URI reference, on the branch’s own PR list: the branch is unknown', async () => {
    for (const link of [
      '<https://api.github.com/repos/octo/demo/pulls?page=2>',
      '<https://api.github.com/repos/octo/demo/pulls?page=2>; title="next"',
      '<https://api.github.com/repos/octo/demo/pulls?page=2>; rel="prev", <https://api.github.com/a b>; rel="next"',
    ]) {
      const w = world();
      w.github.on('GET', '/repos/octo/demo/pulls', () => ({ status: 200, body: [], headers: { link } }));
      const [result] = await readBranchPulls(w.client, SCOPE, ['b']);
      expect({ link, outcome: result?.outcome }).toEqual({ link, outcome: 'unknown' });
    }
  });

  // Geneva's r7 values: invalid URI structure (RFC 3986 §3.2.2 brackets) and a rel that is no relation type (RFC 8288 §3.3).
  const GENEVA = [
    '<https://api.github.com/x[bad]?page=2>; rel=prev',
    '<https://[invalid]/x?page=2>; rel=prev',
    '<https://api.github.com/repos/octo/demo/pulls?page=2>; rel="?"',
  ];

  test('a malformed Link element on the branch’s own PR list is not a complete list: the branch is unknown, no pull comes from it', async () => {
    for (const link of GENEVA) {
      const w = world();
      w.github.set(`/repos/octo/demo/commits/${SHA('1')}/check-runs?per_page=100`, { check_runs: [passing] });
      w.github.set(`/repos/octo/demo/actions/runs?head_sha=${SHA('1')}&per_page=50`, { workflow_runs: [] });
      w.github.on('GET', '/repos/octo/demo/pulls', () => ({ status: 200, body: [pr(1, 'b')], headers: { link } }));
      const [result] = await readBranchPulls(w.client, SCOPE, ['b']);
      expect({ link, outcome: result?.outcome }).toEqual({ link, outcome: 'unknown' });
    }
  });

  test('a malformed Link element on a CI page leaves the word out: a passing first page is never ci=passing', async () => {
    for (const bad of GENEVA) {
      for (const link of [bad, `<${PAGE2}>; rel="next", ${bad}`]) {
        const { w } = linking(link);
        expect({ link, ci: (await pull(w))?.ci }).toEqual({ link, ci: undefined });
      }
    }
  });

  test('follows the next page of the branch’s own PR list spelled with spaces around the relation', async () => {
    const w = world();
    const first = '/repos/octo/demo/pulls';
    w.github.on('GET', first, ({ query }) =>
      query.get('page') === '2'
        ? { status: 200, body: [pr(2, 'b')] }
        : {
            status: 200,
            body: [],
            headers: {
              link: '<https://api.github.com/repos/octo/demo/pulls?state=all&head=octo:b&page=2>; rel = "next"',
            },
          },
    );
    w.github.set(`/repos/octo/demo/commits/${SHA('2')}/check-runs?per_page=100`, { check_runs: [passing] });
    w.github.set(`/repos/octo/demo/actions/runs?head_sha=${SHA('2')}&per_page=50`, { workflow_runs: [] });
    const [result] = await readBranchPulls(w.client, SCOPE, ['b']);
    expect(result?.outcome).toBe('pull');
  });

  test('follows the next page of the workflow runs too', async () => {
    const w = world();
    w.github.set(listPath('b'), [pr(1, 'b')]);
    w.github.set(CHECKS(SHA('1')), { check_runs: [passing] });
    w.github.on('GET', '/repos/octo/demo/actions/runs', ({ query }) =>
      query.get('page') === '2'
        ? { status: 200, body: { workflow_runs: [failing] } }
        : { status: 200, body: { workflow_runs: [passing] }, headers: { link: NEXT(RUNS(SHA('1')), 2) } },
    );
    expect((await pull(w))?.ci).toBe('failing');
  });
});
