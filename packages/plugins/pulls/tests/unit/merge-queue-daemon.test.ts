import { describe, expect, test } from 'bun:test';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { ApiError } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import type { GitAccountsApi, GitApiAnswer, GitPullEnqueue } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { MERGE_CODES, MergeStateSchema, NO_SECRET_FIELDS, POST_CODES } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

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
const SHA = 'd'.repeat(40);
const NODE = 'PR_kwDOFakeNode7';
const BASE = `/v1/pulls/${P1}/octo~demo/7`;

const answered = (status: number, body: unknown = {}): GitApiAnswer => ({ status, body, headers: {} });
const queued = (position: unknown) =>
  answered(200, { data: { enqueuePullRequest: { mergeQueueEntry: { position, state: 'QUEUED' } } } });

interface Pull {
  readonly id?: string;
  readonly headRefOid?: string;
  readonly isMergeQueueEnabled?: boolean | null;
  readonly mergeQueueEntry?: { position?: number | null; state?: string | null } | null;
  readonly reviewDecision?: string | null;
  readonly viewerDidAuthor?: boolean | null;
  readonly viewerCanMergeAsAdmin?: boolean | null;
}

const pullOf = (extra: Pull = {}) => ({
  id: NODE,
  headRefOid: SHA,
  isMergeQueueEnabled: true,
  mergeQueueEntry: null,
  reviewDecision: null,
  viewerDidAuthor: false,
  viewerCanMergeAsAdmin: false,
  ...extra,
});

async function boot(
  options: {
    read?: () => { status: number; body: unknown };
    enqueue?: (enqueue: GitPullEnqueue) => Promise<GitApiAnswer>;
    gate?: FakeGate | null;
    /** An api seam that answers with nothing a client can read, so the read itself throws (a malformed answer). */
    unreadable?: boolean;
  } = {},
) {
  const github = new FakeGithub();
  const gate = options.gate === undefined ? new FakeGate() : options.gate;
  const enqueues: GitPullEnqueue[] = [];
  const reads: unknown[] = [];
  github.on('POST', '/graphql', request => {
    reads.push(request.body);
    return options.read?.() ?? { status: 200, body: { data: { repository: { pullRequest: pullOf() } } } };
  });
  let standing = ownerStanding();
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => standing),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        ...(options.unreadable === true
          ? { api: async () => ({ status: 200, body: {} }) as unknown as GitApiAnswer }
          : {}),
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
        enqueuePull: async (_account, call) => {
          enqueues.push(call);
          return await (options.enqueue ?? (async () => queued(3)))(call);
        },
      } as Partial<GitAccountsApi>,
      projects: { list: async () => [project()], find: async (id: string) => (id === P1 ? project() : undefined) },
    },
    ...(gate === null ? {} : { uses: { gate } }),
  });
  const send = async (given: object = {}, headers: Record<string, string> = {}) =>
    await host.request('POST', `${BASE}/enqueue`, {
      body: { sha: SHA, account: SHOWN, ...given },
      headers: { 'x-fy-request-id': ID, ...headers },
    });
  const state = async () => await host.request('GET', `${BASE}/merge-state`);
  return {
    host,
    github,
    gate,
    enqueues,
    reads,
    send,
    state,
    as: (next: typeof standing) => {
      standing = next;
    },
  };
}

const withPull = (extra: Pull) => ({ status: 200, body: { data: { repository: { pullRequest: pullOf(extra) } } } });
const lines = (w: { gate: FakeGate | null }, event: string) =>
  (w.gate?.audits ?? []).filter(line => (line.event as string) === event);

describe('GET …/merge-state', () => {
  test('says there is a queue, and no spot while the pull request is not in it', async () => {
    const w = await boot();
    const answer = await w.state();
    expect(answer.status).toBe(200);
    const body = MergeStateSchema.parse(answer.json());
    expect(body.queue).toEqual({ enabled: true });
    expect(body.approval).toEqual({ decision: 'none', viewerIsAuthor: false, canBypass: false });
    expect(Object.keys(body).some(key => NO_SECRET_FIELDS.test(key))).toBe(false);
    // The read names only what the page needs: never a body, a title or a comment.
    expect(JSON.stringify(w.reads[0])).not.toContain('bodyHTML');
    expect(w.reads[0]).toMatchObject({ variables: { owner: 'octo', name: 'demo', number: 7 } });
  });

  test('shows the queue spot and its state once the pull request is in the queue', async () => {
    const w = await boot({
      read: () => withPull({ mergeQueueEntry: { position: 2, state: 'AWAITING_CHECKS' }, isMergeQueueEnabled: false }),
    });
    expect(MergeStateSchema.parse((await w.state()).json()).queue).toEqual({
      enabled: true,
      entry: { position: 2, state: 'awaiting_checks' },
    });
  });

  test.each([
    ['a state GitHub added later', { position: 1, state: 'SOMETHING_NEW' }, { position: 1, state: 'queued' as const }],
    ['no state at all', { position: 4, state: null }, { position: 4, state: 'queued' as const }],
  ])('%s reads as queued', async (_name, entry, expected) => {
    const w = await boot({ read: () => withPull({ mergeQueueEntry: entry }) });
    expect(MergeStateSchema.parse((await w.state()).json()).queue.entry).toEqual(expected);
  });

  test.each([
    ['no spot number', { position: null, state: 'QUEUED' }],
    ['a spot below one', { position: 0, state: 'QUEUED' }],
  ])('an entry with %s is still "in the queue", with no spot shown', async (_name, entry) => {
    const w = await boot({ read: () => withPull({ mergeQueueEntry: entry }) });
    expect(MergeStateSchema.parse((await w.state()).json()).queue).toEqual({ enabled: true });
  });

  test('a branch with no queue says so', async () => {
    const w = await boot({ read: () => withPull({ isMergeQueueEnabled: false }) });
    expect(MergeStateSchema.parse((await w.state()).json()).queue).toEqual({ enabled: false });
    const missing = await boot({ read: () => withPull({ isMergeQueueEnabled: null }) });
    expect(MergeStateSchema.parse((await missing.state()).json()).queue.enabled).toBe(false);
  });

  test.each([
    ['APPROVED', 'approved' as const],
    ['CHANGES_REQUESTED', 'changes_requested' as const],
    ['REVIEW_REQUIRED', 'review_required' as const],
    [null, 'none' as const],
    ['SOMETHING_NEW', 'none' as const],
  ])('the review decision %s reads as %s', async (said, word) => {
    const w = await boot({ read: () => withPull({ reviewDecision: said }) });
    expect(MergeStateSchema.parse((await w.state()).json()).approval.decision).toBe(word);
  });

  test('says whether the account wrote the pull request and whether it may bypass the rule', async () => {
    const w = await boot({
      read: () => withPull({ reviewDecision: 'REVIEW_REQUIRED', viewerDidAuthor: true, viewerCanMergeAsAdmin: true }),
    });
    expect(MergeStateSchema.parse((await w.state()).json()).approval).toEqual({
      decision: 'review_required',
      viewerIsAuthor: true,
      canBypass: true,
    });
  });

  test.each([
    [
      'a pull request GitHub does not have',
      { status: 200, body: { data: { repository: { pullRequest: null } } } },
      404,
    ],
    ['a repository GitHub does not have', { status: 200, body: { data: { repository: null } } }, 404],
    ['an answer in a shape that is not understood', { status: 200, body: { data: { repository: 5 } } }, 404],
    ['GitHub answering with an error', { status: 500, body: {} }, 502],
    ['GitHub answering 200 with errors', { status: 200, body: { errors: [{ message: 'nope' }] } }, 502],
    ['GitHub asking for a pause', { status: 429, body: {} }, 503],
  ])('%s is %i, in our words', async (_name, answer, status) => {
    const w = await boot({ read: () => answer });
    const got = await w.state();
    expect(got.status).toBe(status);
    expect(got.body).not.toContain('nope');
  });
});

describe('POST …/enqueue', () => {
  test('joins the queue through the seam, pinned to the head GitHub has, and says the spot GitHub gave', async () => {
    const w = await boot();
    const answer = await w.send();
    expect(answer.status).toBe(200);
    expect(answer.json()).toEqual({ kind: 'queued', position: 3, replayed: false });
    expect(w.enqueues).toEqual([{ pullRequestId: NODE, sha: SHA }]);
  });

  test('a queue answer with no usable spot is still "queued"', async () => {
    for (const position of [undefined, 0, 1.5, 'first']) {
      const w = await boot({ enqueue: async () => queued(position) });
      const answer = await w.send();
      expect(answer.status).toBe(200);
      expect(answer.json()).toEqual({ kind: 'queued', replayed: false });
    }
  });

  test('the same request id joins once; a repeat is the first answer again', async () => {
    const w = await boot();
    const first = await w.send();
    const again = await w.send();
    expect(again.json()).toEqual({ ...(first.json() as object), replayed: true });
    expect(w.enqueues).toHaveLength(1);
    expect(lines(w, 'pulls.merge.merged')).toHaveLength(1);
  });

  test('a pull request already in the queue is answered with its spot and nothing is sent', async () => {
    const w = await boot({ read: () => withPull({ mergeQueueEntry: { position: 5, state: 'QUEUED' } }) });
    const answer = await w.send();
    expect(answer.json()).toEqual({ kind: 'queued', position: 5, replayed: false });
    expect(w.enqueues).toEqual([]);
  });

  test('a read of the pull request that throws sends nothing, and says so (never "may have merged")', async () => {
    const w = await boot({ unreadable: true });
    const answer = await w.send();
    expect(answer.status).toBe(502);
    expect(answer.json()).toMatchObject({ code: 'pulls_github_error' });
    expect(answer.body).toContain('nothing was sent');
    expect(w.enqueues).toEqual([]);
    expect(lines(w, 'pulls.merge.merged').map(line => line.outcome)).toEqual(['refused']);
  });

  test('a branch with no queue is refused and nothing is sent', async () => {
    const w = await boot({ read: () => withPull({ isMergeQueueEnabled: false }) });
    const answer = await w.send();
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: MERGE_CODES.noQueue });
    expect(w.enqueues).toEqual([]);
    expect(lines(w, 'pulls.merge.merged').map(line => line.outcome)).toEqual(['refused']);
  });

  test('a head that moved after the page was read is refused and nothing is sent', async () => {
    const w = await boot({ read: () => withPull({ headRefOid: 'e'.repeat(40) }) });
    const answer = await w.send();
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: MERGE_CODES.staleHead });
    expect(w.enqueues).toEqual([]);
  });

  test('a head the page showed in short form still matches', async () => {
    const w = await boot();
    expect((await w.send({ sha: SHA.slice(0, 12) })).status).toBe(200);
    expect(w.enqueues).toEqual([{ pullRequestId: NODE, sha: SHA }]);
  });

  test('a pull request GitHub cannot read sends nothing', async () => {
    const w = await boot({ read: () => ({ status: 500, body: {} }) });
    const answer = await w.send();
    expect(answer.status).toBe(502);
    expect(w.enqueues).toEqual([]);
  });

  test('the audit says it BEFORE it is sent and again with the outcome: ids only, saying it was a queue join', async () => {
    const w = await boot();
    await w.send();
    expect(w.gate?.audits.map(line => line.event as string)).toEqual(['pulls.merge.intent', 'pulls.merge.merged']);
    const intent = lines(w, 'pulls.merge.intent')[0] as { subject?: string; outcome: string; detail?: object };
    const done = lines(w, 'pulls.merge.merged')[0] as typeof intent;
    const shared = {
      repo: 'octo/demo',
      number: 7,
      queue: true,
      sha: SHA.slice(0, 12),
      requestId: ID,
      account: 'github-4242',
    };
    expect([intent.subject, intent.outcome, intent.detail]).toEqual([P1, 'succeeded', shared]);
    expect(done.detail).toEqual({ ...shared, queuePosition: 3 });
  });

  test('nothing is sent when it cannot be recorded', async () => {
    const w = await boot({ gate: null });
    const answer = await w.send();
    expect(answer.status).toBe(503);
    expect(answer.json()).toMatchObject({ code: POST_CODES.notRecorded });
    expect(w.enqueues).toEqual([]);
    expect(w.reads).toEqual([]);
  });

  test('the account the person was shown must still be the one the project uses', async () => {
    const w = await boot();
    const answer = await w.send({ account: { id: 'github-4242', login: 'someone-else' } });
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: POST_CODES.accountChanged });
    expect(w.enqueues).toEqual([]);
  });

  test('a ferret is refused: it never joins a queue for the person', async () => {
    const { ferretStanding } = await import('@ferretry/core-gate/contract/testing');
    const w = await boot();
    w.as(ferretStanding('lead' as never));
    const answer = await w.send();
    expect(answer.status).toBe(403);
    expect(w.enqueues).toEqual([]);
  });

  test.each([
    [{ errors: [{ message: 'Expected head OID does not match' }] }, 409, MERGE_CODES.staleHead],
    [{ errors: [{ message: 'At least 1 approving review is required' }] }, 405, MERGE_CODES.needsReviewer],
    [{ errors: [{ message: 'Required status checks are expected' }] }, 405, MERGE_CODES.checksPending],
    [{ errors: [{ message: 'Merge queue is not enabled for this branch' }] }, 405, MERGE_CODES.noQueue],
    [{ errors: [{ message: 'Something else GitHub-secret-words' }] }, 405, MERGE_CODES.notMergeable],
    [{ errors: [{ nope: true }, 5] }, 405, MERGE_CODES.notMergeable],
    [
      { data: { enqueuePullRequest: { mergeQueueEntry: null } }, errors: [{ message: 'conflict' }] },
      405,
      MERGE_CODES.notMergeable,
    ],
  ])('a GraphQL refusal %j is %i with our own sentence', async (body, status, code) => {
    const w = await boot({ enqueue: async () => answered(200, body) });
    const answer = await w.send();
    expect(answer.status).toBe(status);
    expect(answer.json()).toMatchObject({ code });
    expect(answer.body).not.toContain('secret-words');
    expect(lines(w, 'pulls.merge.merged').map(line => line.outcome)).toEqual(['refused']);
  });

  test('GitHub saying it is already in the merge queue is a yes (no spot), never "no merge queue to join"', async () => {
    const w = await boot({
      enqueue: async () => answered(200, { errors: [{ message: 'Pull request is already in the merge queue' }] }),
    });
    const answer = await w.send();
    expect(answer.status).toBe(200);
    expect(answer.json()).toEqual({ kind: 'queued', replayed: false });
    expect(answer.body).not.toContain('no merge queue');
  });

  test.each([
    [401, 403, 'pulls_signed_out'],
    [403, 403, 'pulls_denied'],
    [404, 404, 'pulls_not_found'],
    [429, 429, 'pulls_paused'],
    [500, 502, 'pulls_github_error'],
  ])('GitHub answering %i is refused as %i', async (status, expected, code) => {
    const w = await boot({ enqueue: async () => answered(status, {}) });
    const answer = await w.send();
    expect(answer.status).toBe(expected);
    expect(answer.json()).toMatchObject({ code });
  });

  test('a 403 that names the organization\u2019s own rule says the organization has not allowed Ferretry', async () => {
    const w = await boot({
      enqueue: async () =>
        answered(403, {
          message:
            'The org has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.',
        }),
    });
    const answer = await w.send();
    expect(answer.status).toBe(403);
    expect(answer.json()).toMatchObject({ code: 'pulls_org_blocked' });
  });

  test('an answer that says neither yes nor no is "unknown" (202), never "not queued"', async () => {
    for (const body of [{}, null, { data: { enqueuePullRequest: null } }]) {
      const w = await boot({ enqueue: async () => answered(200, body) });
      const answer = await w.send();
      expect(answer.status).toBe(202);
      expect(answer.json()).toEqual({ kind: 'unknown' });
      expect(lines(w, 'pulls.merge.merged').map(line => line.outcome)).toEqual(['failed']);
    }
  });

  test('a call that may have reached GitHub is "unknown"; one that certainly did not is a refusal', async () => {
    const dropped = await boot({
      enqueue: async () => {
        throw new ApiError(502, 'GitHub could not be reached (TIMEOUT)', 'provider_unreachable');
      },
    });
    expect((await dropped.send()).status).toBe(202);
    const unsent = await boot({
      enqueue: async () => {
        throw new ApiError(409, 'this Git account has no token on this machine', 'unknown_account');
      },
    });
    const answer = await unsent.send();
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: MERGE_CODES.notMergeable });
  });

  test('a bad head is refused before any request', async () => {
    const w = await boot();
    for (const bad of [{ sha: 'nope' }, { sha: '' }, { extra: 1 }, { method: 'squash' }]) {
      const answer = await w.send(bad, { 'x-fy-request-id': `req-${JSON.stringify(bad).length}-bbbbbbbbbbbbbb` });
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
    }
    expect(w.enqueues).toEqual([]);
  });

  test('a queue join brings the next look at the repository forward', async () => {
    const w = await boot();
    await w.send();
    await w.host.runJob('pulls-watch');
    expect(w.github.seen.filter(call => call.path.startsWith('/repos/octo/demo/pulls?state=open')).length).toBe(1);
  });
});

/** A Gate whose audit door fails for the lines `fails` says, and counts every try. */
class FlakyGate extends FakeGate {
  tries = 0;
  constructor(private readonly fails: (event: string) => boolean) {
    super();
  }
  override async audit(draft: Parameters<FakeGate['audit']>[0]): Promise<void> {
    this.tries += 1;
    if (this.fails(draft.event as string)) throw new Error('the log is not there');
    await super.audit(draft);
  }
}

describe('a join that cannot be written down', () => {
  test('is not made when its intent line cannot be recorded', async () => {
    const w = await boot({ gate: new FlakyGate(event => event === 'pulls.merge.intent') });
    const answer = await w.send();
    expect(answer.status).toBe(503);
    expect(answer.json()).toMatchObject({ code: POST_CODES.notRecorded });
    expect(w.enqueues).toEqual([]);
  });

  test('still answers what GitHub said when its outcome line cannot be written, after trying three times', async () => {
    const gate = new FlakyGate(event => event === 'pulls.merge.merged');
    const w = await boot({ gate });
    const answer = await w.send();
    expect(answer.status).toBe(200);
    expect(answer.json()).toMatchObject({ kind: 'queued' });
    // The intent line, then three tries at the outcome line.
    expect(gate.tries).toBe(4);
  });
});
