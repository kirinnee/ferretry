import { describe, expect, test } from 'bun:test';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { ApiError, type CallStanding } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import type { GitAccountsApi, GitApiAnswer, GitPullMerge } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { MERGE_CODES, NO_SECRET_FIELDS, POST_CODES } from '../../contract/index.ts';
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
const MERGE_SHA = 'e'.repeat(40);
const URL_PATH = `/v1/pulls/${P1}/octo~demo/7/merge`;

const answered = (status: number, body: unknown = {}): GitApiAnswer => ({ status, body, headers: {} });

async function boot(options: { merge?: (merge: GitPullMerge) => Promise<GitApiAnswer>; gate?: FakeGate | null } = {}) {
  const github = new FakeGithub();
  const gate = options.gate === undefined ? new FakeGate() : options.gate;
  const merges: GitPullMerge[] = [];
  const merge =
    options.merge ??
    (async () => answered(200, { merged: true, sha: MERGE_SHA, message: 'Pull Request successfully merged' }));
  let standing: CallStanding = ownerStanding();
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => standing),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
        mergePull: async (_account, call) => {
          merges.push(call);
          return await merge(call);
        },
      } as Partial<GitAccountsApi>,
      projects: { list: async () => [project()], find: async (id: string) => (id === P1 ? project() : undefined) },
    },
    ...(gate === null ? {} : { uses: { gate } }),
  });
  const send = async (given: object = {}, headers: Record<string, string> = {}) =>
    await host.request('POST', URL_PATH, {
      body: { method: 'squash', sha: SHA, account: SHOWN, ...given },
      headers: { 'x-fy-request-id': ID, ...headers },
    });
  return {
    host,
    github,
    gate,
    merges,
    send,
    as: (next: CallStanding) => {
      standing = next;
    },
  };
}

const lines = (w: { gate: FakeGate | null }, event: string) =>
  (w.gate?.audits ?? []).filter(line => (line.event as string) === event);

describe('POST …/merge', () => {
  test('merges through the seam, pinned to the head the person saw, and says what GitHub said', async () => {
    const w = await boot();
    const answer = await w.send();
    expect(answer.status).toBe(200);
    expect(answer.json()).toEqual({ kind: 'merged', sha: MERGE_SHA, replayed: false });
    expect(w.merges).toEqual([{ owner: 'octo', name: 'demo', number: 7, method: 'squash', sha: SHA }]);
    expect(Object.keys(answer.json() as object).some(key => NO_SECRET_FIELDS.test(key))).toBe(false);
  });

  test('the same request id merges once; a repeat is the first answer again', async () => {
    const w = await boot();
    const first = await w.send();
    const again = await w.send();
    expect(again.status).toBe(200);
    expect(again.json()).toEqual({ ...(first.json() as object), replayed: true });
    expect(w.merges).toHaveLength(1);
    expect(lines(w, 'pulls.merge.merged')).toHaveLength(1);
  });

  test('a request id used for another merge is refused and sends nothing', async () => {
    const w = await boot();
    await w.send();
    const other = await w.send({ method: 'rebase' });
    expect(other.status).toBe(422);
    expect(w.merges).toHaveLength(1);
  });

  test('a ferret is refused owner_only: it merges through its own gh, which asks for consent', async () => {
    const w = await boot();
    w.as(ferretStanding('lead' as never));
    const answer = await w.send();
    expect(answer.status).toBe(403);
    expect(answer.json()).toMatchObject({ code: 'owner_only' });
    expect(w.merges).toEqual([]);
    expect(w.gate?.audits).toHaveLength(0);
  });

  test('the audit says it BEFORE it is sent and again with the outcome: ids only', async () => {
    const w = await boot();
    await w.send();
    const intent = lines(w, 'pulls.merge.intent')[0] as { subject?: string; outcome: string; detail?: object };
    const done = lines(w, 'pulls.merge.merged')[0] as typeof intent;
    expect(w.gate?.audits.map(line => line.event as string)).toEqual(['pulls.merge.intent', 'pulls.merge.merged']);
    const shared = {
      repo: 'octo/demo',
      number: 7,
      method: 'squash',
      sha: SHA.slice(0, 12),
      requestId: ID,
      account: 'github-4242',
    };
    expect([intent.subject, intent.outcome, intent.detail]).toEqual([P1, 'succeeded', shared]);
    expect(done.detail).toEqual({ ...shared, mergeCommit: MERGE_SHA.slice(0, 12) });
  });

  test('nothing is sent when it cannot be recorded', async () => {
    const w = await boot({ gate: null });
    const answer = await w.send();
    expect(answer.status).toBe(503);
    expect(answer.json()).toMatchObject({ code: POST_CODES.notRecorded });
    expect(w.merges).toEqual([]);
  });

  test('the account the person was shown must still be the one the project merges as', async () => {
    const w = await boot();
    const answer = await w.send({ account: { id: 'github-4242', login: 'someone-else' } });
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: POST_CODES.accountChanged });
    expect(w.merges).toEqual([]);
  });

  test.each([
    [409, {}, MERGE_CODES.staleHead, 'changed after you opened it'],
    [
      405,
      { message: 'At least 1 approving review is required by reviewers with write access.' },
      MERGE_CODES.needsReviewer,
      'another reviewer',
    ],
    [
      405,
      { message: '3 of 3 required status checks are expected.' },
      MERGE_CODES.checksPending,
      'checks have not passed',
    ],
    [405, { message: 'Changes must be made through the merge queue' }, MERGE_CODES.useGitHub, 'GitHub'],
    [405, { message: 'Pull Request is not mergeable' }, MERGE_CODES.notMergeable, 'cannot be merged'],
    [422, { message: 'Merge method squash is not allowed' }, MERGE_CODES.methodNotAllowed, 'another method'],
  ])(
    'GitHub says %i: our own sentence, never GitHub’s, and nothing counts as merged',
    async (status, body, code, phrase) => {
      const w = await boot({
        merge: async () => answered(status, { ...body, documentation_url: 'https://docs.github.com/secret-words' }),
      });
      const answer = await w.send();
      expect(answer.status).toBe(status);
      expect(answer.json()).toMatchObject({ code });
      expect(answer.body).toContain(phrase);
      expect(answer.body).not.toContain('secret-words');
      expect(lines(w, 'pulls.merge.merged').map(line => line.outcome)).toEqual(['refused']);
      // A refusal that certainly merged nothing keeps no receipt: the person can fix it and send the same id again.
      expect(answer.json()).not.toHaveProperty('kind', 'merged');
    },
  );

  test('a 200 that does not say merged, or a call that may have reached GitHub, is "unknown" (202), never "not merged"', async () => {
    const odd = await boot({ merge: async () => answered(200, { merged: false }) });
    expect((await odd.send()).status).toBe(202);
    const dropped = await boot({
      merge: async () => {
        throw new ApiError(502, 'GitHub could not be reached (TIMEOUT)', 'provider_unreachable');
      },
    });
    const answer = await dropped.send();
    expect(answer.status).toBe(202);
    expect(answer.json()).toEqual({ kind: 'unknown' });
    expect(lines(dropped, 'pulls.merge.merged').map(line => line.outcome)).toEqual(['failed']);
  });

  test('an error raised before anything left is a refusal, not "unknown"', async () => {
    const w = await boot({
      merge: async () => {
        throw new ApiError(409, 'this Git account has no token on this machine', 'unknown_account');
      },
    });
    const answer = await w.send();
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: MERGE_CODES.notMergeable });
  });

  test('a bad method or head is refused before any request', async () => {
    const w = await boot();
    for (const bad of [{ method: 'fast-forward' }, { sha: 'nope' }, { sha: '' }, { extra: 1 }]) {
      const answer = await w.send(bad, { 'x-fy-request-id': `req-${JSON.stringify(bad).length}-bbbbbbbbbbbbbb` });
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
    }
    expect(w.merges).toEqual([]);
  });
});

describe('a merge brings the next look forward (P10)', () => {
  const looks = (w: { github: FakeGithub }) =>
    w.github.seen.filter(call => call.path.startsWith('/repos/octo/demo/pulls?state=open')).length;

  test('the repository is looked at right after a merge, with no wait for the timer', async () => {
    const w = await boot();
    expect(looks(w)).toBe(0);
    expect((await w.send()).status).toBe(200);
    await w.host.runJob('pulls-watch');
    expect(looks(w)).toBe(1);
  });

  test('a refused merge pokes nothing', async () => {
    const w = await boot();
    expect((await w.send({ account: { id: 'github-9', login: 'someone-else' } })).status).toBe(409);
    expect(looks(w)).toBe(0);
  });
});
