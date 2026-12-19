import { describe, expect, test } from 'bun:test';
import {
  deviceStanding,
  FakeGate,
  ferretStanding,
  ownerStanding,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import { ApiError, type CallStanding } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  FerretChoicesAnswerSchema,
  MAX_REVIEW_COMMENTS,
  NO_SECRET_FIELDS,
  OWN_PULL_SENTENCE,
  POST_CODES,
  REVIEW_CODES,
  ResolveThreadRequestSchema,
  SubmitReviewRequestSchema,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FakeGithub, servePosts } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const project = (): ProjectInfo =>
  ({
    id: P1,
    path: '/work/demo',
    name: 'demo',
    accounts: ['github-4242'],
    repos: [{ path: '.', remote: 'https://github.com/octo/demo', provider: 'github' }],
  }) as ProjectInfo;

const ID = 'req-aaaaaaaaaaaaaaaa';
const SHOWN = { id: 'github-4242', login: 'octo-fake' };
const BASE = `/v1/pulls/${P1}/octo~demo/7`;

/** A row of the repository's worktree list: who stands in a checkout of which branch. */
interface FakeRow {
  readonly branch: string;
  readonly ferrets: readonly { id: string; active: boolean; activity: 'working' | 'idle' }[];
}
interface FakeFerret {
  readonly id: string;
  readonly name: string;
  readonly projectId?: string;
  /** Where it works (the fleet's own record, which the stamp above does not always carry). */
  readonly folder?: string;
}

async function boot(
  options: {
    author?: string;
    headRef?: string;
    /** The repository the head branch lives in: the base one when absent; `null` for a deleted fork. */
    headRepo?: string | null;
    api?: GitAccountsApi['api'];
    rows?: readonly FakeRow[];
    live?: readonly FakeFerret[];
    ferrets?: 'absent';
    gate?: FakeGate;
  } = {},
) {
  const github = new FakeGithub();
  const posts = servePosts(github);
  github.set('/repos/octo/demo/pulls/7', {
    number: 7,
    user: { login: options.author ?? 'someone-else' },
    head: {
      ref: options.headRef ?? 'feat/review',
      sha: 'abc1234def5678',
      repo:
        options.headRepo === null
          ? null
          : {
              name: (options.headRepo ?? 'octo/demo').split('/')[1],
              owner: { login: (options.headRepo ?? 'octo/demo').split('/')[0] },
            },
    },
  });
  const gate = options.gate ?? new FakeGate();
  let standing: CallStanding = ownerStanding();
  const ferrets = {
    list: async () => (options.live ?? []).map(({ folder: _folder, ...each }) => ({ ...each })),
    workFolder: async (id: string) => {
      const folder = (options.live ?? []).find(each => each.id === id)?.folder;
      return folder === undefined ? undefined : { folder };
    },
    repoWorktrees: async (commonDirectory: string) => ({
      commonDirectory,
      total: (options.rows ?? []).length,
      truncated: false,
      worktrees: (options.rows ?? []).map((row, index) => ({
        path: `/work/demo-wt/${String(index)}`,
        main: false,
        bare: false,
        tracked: 'managed',
        live: { branch: row.branch, detached: false, undetermined: [] },
        ferrets: row.ferrets,
      })),
    }),
  };
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => standing),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        ...(options.api === undefined ? {} : { api: options.api }),
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [project()], find: async (id: string) => (id === P1 ? project() : undefined) },
    },
    uses: { gate, ...(options.ferrets === 'absent' ? {} : { ferrets }) },
  });
  const post = async (leaf: string, given: object) => {
    const { requestId = ID, ...body } = given as { requestId?: string };
    return await host.request('POST', `${BASE}/${leaf}`, { body, headers: { 'x-fy-request-id': requestId } });
  };
  return {
    host,
    github,
    posts,
    gate,
    post,
    as: (next: CallStanding) => {
      standing = next;
    },
  };
}

const review = (extra: object = {}) => ({
  account: SHOWN,
  event: 'APPROVE',
  body: '',
  commitId: 'abc1234def5678',
  ...extra,
});
const sent = (w: { github: FakeGithub }) => w.github.seen.filter(call => call.method === 'POST');

describe('POST …/review', () => {
  test('an approval goes to the reviews endpoint with the commit and the event, and answers the id and address', async () => {
    const w = await boot();
    const answer = await w.post('review', review());
    expect(answer.status).toBe(201);
    expect(answer.json()).toEqual({
      kind: 'posted',
      id: '9001',
      url: 'https://github.com/octo/demo/pull/7#pullrequestreview-9001',
      replayed: false,
    });
    expect(sent(w).map(call => [call.path, call.body, call.account])).toEqual([
      ['/repos/octo/demo/pulls/7/reviews', { commit_id: 'abc1234def5678', event: 'APPROVE' }, 'github-4242'],
    ]);
  });

  test('a change request carries its words and the saved-up line comments, each with its place', async () => {
    const w = await boot();
    const answer = await w.post(
      'review',
      review({
        event: 'REQUEST_CHANGES',
        body: 'Please look at these.',
        comments: [
          { path: 'src/a.ts', side: 'right', line: 12, startLine: 10, body: 'rename this' },
          { path: 'src/b.ts', side: 'left', line: 3, body: 'why removed?' },
        ],
      }),
    );
    expect(answer.status).toBe(201);
    expect(sent(w)[0]?.body).toEqual({
      commit_id: 'abc1234def5678',
      event: 'REQUEST_CHANGES',
      body: 'Please look at these.',
      comments: [
        { path: 'src/a.ts', body: 'rename this', line: 12, side: 'RIGHT', start_line: 10, start_side: 'RIGHT' },
        { path: 'src/b.ts', body: 'why removed?', line: 3, side: 'LEFT' },
      ],
    });
  });

  test('a comment or a change request needs a summary, even with line comments; an approval does not; a bad commit or too many comments is refused', async () => {
    const w = await boot();
    const comments = Array.from({ length: MAX_REVIEW_COMMENTS + 1 }, (_, index) => ({
      path: 'a.ts',
      side: 'right',
      line: index + 1,
      body: 'x',
    }));
    for (const bad of [
      { event: 'REQUEST_CHANGES' },
      { event: 'COMMENT', body: '  ' },
      { commitId: 'main' },
      { comments },
      { event: 'MERGE' },
      { comments: [{ path: 'a.ts', side: 'right', line: 5, startLine: 5, body: 'x' }] },
    ])
      expect((await w.post('review', review({ requestId: 'req-bbbbbbbbbbbbbbbb', ...bad }))).status).toBe(400);
    expect(w.github.seen).toHaveLength(0);
    // GitHub requires the summary for these two events: line comments alone are refused here, before GitHub is asked.
    for (const event of ['COMMENT', 'REQUEST_CHANGES'])
      expect(
        (
          await w.post(
            'review',
            review({
              requestId: 'req-cccccccccccccccc',
              event,
              comments: [{ path: 'a.ts', side: 'right', line: 5, body: 'x' }],
            }),
          )
        ).status,
      ).toBe(400);
    expect(w.github.seen).toHaveLength(0);
    const approveWithLines = await w.post(
      'review',
      review({
        requestId: 'req-dddddddddddddddd',
        comments: [{ path: 'a.ts', side: 'right', line: 5, body: 'x' }],
      }),
    );
    expect(approveWithLines.status).toBe(201);
  });

  test('a ferret is refused owner_only, and nothing reaches GitHub or the log', async () => {
    const w = await boot();
    w.as(ferretStanding('lead' as never));
    const answer = await w.post('review', review());
    expect(answer.status).toBe(403);
    expect(answer.json()).toMatchObject({ code: 'owner_only' });
    expect(w.github.seen).toHaveLength(0);
    expect(w.gate.audits).toHaveLength(0);
  });

  test('the author of a pull request cannot approve or request changes on it, in our words, and nothing is sent', async () => {
    const w = await boot({ author: 'Octo-Fake' });
    for (const event of ['APPROVE', 'REQUEST_CHANGES']) {
      const refused = await w.post('review', review({ event, body: 'fine', requestId: `req-own-${event}-aaaaaa` }));
      expect(refused.status).toBe(409);
      expect(refused.json()).toMatchObject({ code: REVIEW_CODES.ownPull, error: OWN_PULL_SENTENCE });
    }
    expect(sent(w)).toHaveLength(0);
    // The refusal is on the log, as a refusal, and there is no intent line (nothing was going to be sent).
    const lines = w.gate.audits as readonly { event: string; outcome: string; detail?: Record<string, unknown> }[];
    expect(lines.map(line => [line.event, line.outcome, line.detail?.reason])).toEqual([
      ['pulls.comment.posted', 'refused', 'own-pull'],
      ['pulls.comment.posted', 'refused', 'own-pull'],
    ]);
  });

  test('the author can still leave a comment review on their own pull request', async () => {
    const w = await boot({ author: 'octo-fake' });
    const answer = await w.post('review', review({ event: 'COMMENT', body: 'a note to self' }));
    expect(answer.status).toBe(201);
    expect(sent(w)).toHaveLength(1);
  });

  test('the same request id reviews once; the same id for other words is refused (422)', async () => {
    const w = await boot();
    const first = await w.post('review', review());
    const again = await w.post('review', review());
    expect(again.status).toBe(201);
    expect(again.json()).toEqual({ ...(first.json() as object), replayed: true });
    expect(w.posts.posted).toHaveLength(1);
    const other = await w.post('review', review({ event: 'COMMENT', body: 'something else' }));
    expect(other.status).toBe(422);
    expect(other.json()).toMatchObject({ code: 'request_id_reused' });
    expect(w.posts.posted).toHaveLength(1);
  });

  test('a secret in the body or in a line comment needs a second, explicit tap', async () => {
    const w = await boot();
    const key = 'ghp_0123456789abcdefghijklmnopqrstuvwxyzAB';
    for (const extra of [
      { body: `my key is ${key}` },
      { comments: [{ path: 'a.ts', side: 'right', line: 5, body: `token ${key}` }] },
    ]) {
      const stopped = await w.post('review', review({ event: 'COMMENT', body: 'ok', ...extra }));
      expect(stopped.status).toBe(409);
      expect(stopped.json()).toMatchObject({ code: POST_CODES.secretShaped });
    }
    expect(w.github.seen.filter(call => call.method === 'POST')).toHaveLength(0);
    expect(JSON.stringify(w.gate.audits)).not.toContain('ghp_');
    const anyway = await w.post('review', review({ event: 'COMMENT', body: `key ${key}`, postAnyway: true }));
    expect(anyway.status).toBe(201);
  });

  test('the account the person was shown is the one that reviews, or nothing is sent', async () => {
    const w = await boot();
    const refused = await w.post('review', review({ account: { id: 'github-4242', login: 'someone-else' } }));
    expect(refused.status).toBe(409);
    expect(refused.json()).toMatchObject({ code: POST_CODES.accountChanged });
    expect(w.github.seen).toHaveLength(0);
  });

  test('GitHub refusing it is worded by us and may be tried again; a call that may have arrived is "unknown" and never repeated', async () => {
    const w = await boot();
    w.posts.status = 422;
    const refused = await w.post('review', review());
    expect(refused.status).toBe(422);
    expect(refused.body).not.toContain('fake refusal with GitHub words');
    expect(refused.json()).toMatchObject({ error: expect.stringContaining('review') });
    w.posts.status = 201;
    expect((await w.post('review', review())).status).toBe(201);

    let calls = 0;
    const lost = await boot({
      api: async (_account, call) => {
        // Only the post counts: the look a post brings forward (the edge) reads the repository through the same door.
        if (call.method === 'POST') calls += 1;
        throw new ApiError(502, 'GitHub could not be reached (timeout)', 'provider_unreachable');
      },
    });
    const first = await lost.post('review', review({ event: 'COMMENT', body: 'hi' }));
    expect(first.status).toBe(202);
    expect((await lost.post('review', review({ event: 'COMMENT', body: 'hi' }))).status).toBe(202);
    expect(calls).toBe(1);
  });

  test('the log names the project, repository and number, never the words', async () => {
    const w = await boot();
    await w.post(
      'review',
      review({
        event: 'COMMENT',
        body: 'a private sentence about the release',
        comments: [{ path: 'a.ts', side: 'right', line: 5, body: 'second private line' }],
      }),
    );
    const lines = w.gate.audits as readonly { subject?: string; detail?: Record<string, unknown> }[];
    expect(lines).toHaveLength(2);
    expect(lines[1]?.subject).toBe(P1);
    expect(lines[1]?.detail).toMatchObject({ repo: 'octo/demo', number: 7, kind: 'review', commentId: '9001' });
    expect(JSON.stringify(lines)).not.toContain('private');
  });
});

describe('POST …/resolve', () => {
  const resolve = (extra: object = {}) => ({
    requestId: ID,
    account: SHOWN,
    threadId: 'PRRT_abc123',
    resolved: true,
    ...extra,
  });

  test('asks which pull request the thread is on, then resolves it, and says which thread', async () => {
    const w = await boot();
    const answer = await w.post('resolve', resolve());
    expect(answer.status).toBe(201);
    expect(answer.json()).toEqual({ kind: 'posted', id: 'PRRT_abc123', replayed: false });
    const calls = sent(w);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1]?.body)).toContain('resolveReviewThread');
    expect((calls[1]?.body as { variables: unknown } | undefined)?.variables).toEqual({ thread: 'PRRT_abc123' });
    expect(w.posts.posted.map(each => each.kind)).toEqual(['resolve']);
  });

  test('a thread can be opened again', async () => {
    const w = await boot();
    const answer = await w.post('resolve', resolve({ resolved: false }));
    expect(answer.status).toBe(201);
    expect(JSON.stringify(sent(w)[1]?.body)).toContain('unresolveReviewThread');
  });

  test('a thread of another pull request or repository is never touched from here', async () => {
    const w = await boot();
    w.posts.threadHome = { number: 99, nameWithOwner: 'octo/demo' };
    expect((await w.post('resolve', resolve())).status).toBe(404);
    w.posts.threadHome = { number: 7, nameWithOwner: 'someone/else' };
    expect((await w.post('resolve', resolve({ requestId: 'req-dddddddddddddddd' }))).status).toBe(404);
    expect(w.posts.posted).toHaveLength(0);
  });

  test('a ferret is refused, a thread id that is not a plain node id is refused, the same id resolves once', async () => {
    const w = await boot();
    expect((await w.post('resolve', resolve({ threadId: 'x" } ){ y' }))).status).toBe(400);
    expect(w.github.seen).toHaveLength(0);
    const first = await w.post('resolve', resolve());
    const again = await w.post('resolve', resolve());
    expect(again.json()).toEqual({ ...(first.json() as object), replayed: true });
    expect(w.posts.posted).toHaveLength(1);
    w.as(ferretStanding('lead' as never));
    const refused = await w.post('resolve', resolve({ requestId: 'req-eeeeeeeeeeeeeeee' }));
    expect(refused.status).toBe(403);
    expect(refused.json()).toMatchObject({ code: 'owner_only' });
  });
});

describe('GET …/ferrets', () => {
  const ids = (answer: { json: () => unknown }) => FerretChoicesAnswerSchema.parse(answer.json());

  test('the one ferret working on the pull request’s own branch is the target', async () => {
    const w = await boot({
      headRef: 'feat/review',
      rows: [
        { branch: 'feat/review', ferrets: [{ id: 'f1', active: true, activity: 'working' }] },
        { branch: 'feat/other', ferrets: [{ id: 'f2', active: true, activity: 'idle' }] },
      ],
      live: [
        { id: 'f1', name: 'anya' },
        { id: 'f2', name: 'bo' },
      ],
    });
    const answer = ids(await w.host.request('GET', `${BASE}/ferrets`));
    expect(answer.branch).toBe('feat/review');
    expect(answer.preferred).toBe('f1');
    expect(answer.ferrets).toEqual([
      { id: 'f1', name: 'anya', onBranch: true, working: true },
      { id: 'f2', name: 'bo', onBranch: false, working: false },
    ]);
  });

  test('two ferrets on the branch, or none, name no target: the person picks', async () => {
    const two = await boot({
      rows: [
        {
          branch: 'feat/review',
          ferrets: [
            { id: 'f1', active: true, activity: 'working' },
            { id: 'f2', active: true, activity: 'idle' },
          ],
        },
      ],
      live: [
        { id: 'f1', name: 'anya' },
        { id: 'f2', name: 'bo' },
      ],
    });
    const many = ids(await two.host.request('GET', `${BASE}/ferrets`));
    expect(many.preferred).toBeUndefined();
    expect(many.ferrets.map(each => each.id)).toEqual(['f1', 'f2']);

    const none = await boot({
      rows: [{ branch: 'feat/elsewhere', ferrets: [{ id: 'f3', active: true, activity: 'idle' }] }],
      live: [
        { id: 'f3', name: 'cy' },
        { id: 'f4', name: 'di', projectId: P1 },
        { id: 'f5', name: 'someone elses' },
      ],
    });
    const picked = ids(await none.host.request('GET', `${BASE}/ferrets`));
    expect(picked.preferred).toBeUndefined();
    // The project's own live ferret is offered even though it stands in no listed checkout; another project's is not.
    expect(picked.ferrets.map(each => each.id).sort()).toEqual(['f3', 'f4']);
  });

  test('a finished ferret is never offered, and with no fleet there is an empty list, not a failure', async () => {
    const w = await boot({
      rows: [{ branch: 'feat/review', ferrets: [{ id: 'f1', active: false, activity: 'idle' }] }],
      live: [],
    });
    expect(ids(await w.host.request('GET', `${BASE}/ferrets`)).ferrets).toEqual([]);
    const bare = await boot({ ferrets: 'absent' });
    expect(ids(await bare.host.request('GET', `${BASE}/ferrets`))).toEqual({ branch: 'feat/review', ferrets: [] });
  });

  test('a device that may not read the project’s code cannot ask, even with the fleet grant', async () => {
    let filesystem = false;
    const w = await boot({
      rows: [{ branch: 'feat/review', ferrets: [{ id: 'f1', active: true, activity: 'working' }] }],
      live: [{ id: 'f1', name: 'anya' }],
    });
    w.as({
      ...deviceStanding('phone', undefined, true),
      governance: {
        governed: true,
        decide: demand => ({
          allowed: demand.capability !== 'filesystem' || filesystem,
          refusal: filesystem ? 'granted' : 'device-not-granted',
        }),
      },
    } as CallStanding);
    const refused = await w.host.request('GET', `${BASE}/ferrets`);
    expect(refused.status).toBe(403);
    // Not a word of the branch or a ferret leaves with the refusal.
    expect(JSON.stringify(refused.json())).not.toContain('feat/review');
    expect(JSON.stringify(refused.json())).not.toContain('anya');
    // The pull request itself was never asked of GitHub.
    expect(w.github.seen).toHaveLength(0);
    filesystem = true;
    expect(ids(await w.host.request('GET', `${BASE}/ferrets`)).preferred).toBe('f1');
  });

  test('a branch of a fork never picks the base repository’s checkout of the same name', async () => {
    const rows = [{ branch: 'patch-1', ferrets: [{ id: 'f1', active: true, activity: 'working' as const }] }];
    const live = [{ id: 'f1', name: 'anya' }];
    const fork = await boot({ headRef: 'patch-1', headRepo: 'stranger/demo', rows, live });
    const answer = ids(await fork.host.request('GET', `${BASE}/ferrets`));
    expect(answer.branch).toBe('patch-1');
    expect(answer.preferred).toBeUndefined();
    expect(answer.ferrets).toEqual([{ id: 'f1', name: 'anya', onBranch: false, working: true }]);
    // A deleted fork cannot be proved either; a head in the repository itself can (case does not matter).
    const gone = await boot({ headRef: 'patch-1', headRepo: null, rows, live });
    expect(ids(await gone.host.request('GET', `${BASE}/ferrets`)).preferred).toBeUndefined();
    const own = await boot({ headRef: 'patch-1', headRepo: 'Octo/Demo', rows, live });
    expect(ids(await own.host.request('GET', `${BASE}/ferrets`)).preferred).toBe('f1');
  });

  test('a ferret that works in the project’s folder, above its repositories, is offered though nothing stamped it', async () => {
    const w = await boot({
      rows: [],
      live: [
        { id: 'f1', name: 'anya', folder: '/work/demo' },
        { id: 'f2', name: 'bo', folder: '/work/demo/sub/dir' },
        { id: 'f3', name: 'cy', folder: '/work/demo-other' },
        { id: 'f4', name: 'di', folder: '/work/elsewhere' },
        { id: 'f5', name: 'ed' },
      ],
    });
    const answer = ids(await w.host.request('GET', `${BASE}/ferrets`));
    expect(answer.preferred).toBeUndefined();
    expect(answer.ferrets.map(each => each.id)).toEqual(['f1', 'f2']);
  });

  test('a ferret may not ask, and a project without the repository is a 404', async () => {
    const w = await boot();
    w.as(ferretStanding('lead' as never));
    expect((await w.host.request('GET', `${BASE}/ferrets`)).status).toBe(403);
    w.as(ownerStanding());
    expect((await w.host.request('GET', `/v1/pulls/${P1}/octo~other/7/ferrets`)).status).toBe(404);
  });
});

describe('the wire shapes', () => {
  test('no field of a review request or answer is named like a credential', () => {
    for (const schema of [SubmitReviewRequestSchema, ResolveThreadRequestSchema, FerretChoicesAnswerSchema]) {
      const shape = (schema as unknown as { def: { shape?: Record<string, unknown> } }).def.shape ?? {};
      for (const key of Object.keys(shape)) expect(NO_SECRET_FIELDS.test(key)).toBe(false);
    }
  });
});

describe('a review and a resolved thread bring the next look forward', () => {
  const looked = (w: { github: FakeGithub }) =>
    w.github.seen.filter(call => call.path.startsWith('/repos/octo/demo/pulls?state=open')).length;

  test('a review posted looks at the repository right after (the edge), with no wait for the timer', async () => {
    const w = await boot();
    expect(looked(w)).toBe(0);
    expect((await w.post('review', review({ event: 'COMMENT', body: 'a note' }))).status).toBe(201);
    await w.host.runJob('pulls-watch');
    expect(looked(w)).toBe(1);
  });

  test('a thread resolved looks at the repository right after', async () => {
    const w = await boot();
    const answer = await w.post('resolve', {
      account: SHOWN,
      threadId: 'PRRT_abc123',
      resolved: true,
    });
    expect(answer.status).toBe(201);
    await w.host.runJob('pulls-watch');
    expect(looked(w)).toBe(1);
  });

  test('a refused review pokes nothing', async () => {
    const w = await boot();
    expect((await w.post('review', review({ account: { id: 'github-9', login: 'someone-else' } }))).status).toBe(409);
    expect(looked(w)).toBe(0);
  });
});
